import { planVerifier } from "./merchantPlanMerge";
import type { EditsSnapshot, TransactionEdit } from "../store/useEditsStore";
import type { ZenTransaction } from "./zenmoney";
import type { ZenCache } from "./zenmoneyCache";
import type { NewCounterparty } from "../store/useCounterpartyEditsStore";


export type DirectoryQueue = {
  mergePlans?: import("./merchantPlanMerge").MergePlans;
  deleted: string[]; merges: Record<string,string>; cleanup: Record<string,string>;
  created: NewCounterparty[]; renames: Record<string,string>;
};
export type Destination = {from:string; to:string; target:string};
export type LinkChange = Destination & {ids:string[]};
export type DirectoryEvent = {
  id:string; at:number; label:string; count:number;
  links: LinkChange[];
  removed: {id:string; title:string; target?:string; rename?:string; local?:boolean}[];
  additions: NewCounterparty[];
  rename?: {id:string; before:string; after:string};
  priorEdits?: Record<string,{brand?:TransactionEdit["brand"];rule?:boolean;base?:EditsSnapshot["bases"][string]["brand"]}>;
  serverLinks?: [string,string][];
  priorDrafts?: Record<string,string|null>;
  cancelled?:boolean;
  superseded?:boolean;
};
export type DirectoryLog = {events: DirectoryEvent[]; saved: (Destination & {event:string})[]};
export const emptyLog: DirectoryLog = {events:[], saved:[]};
export const aliasKey = (name:string) => name.trim().replace(/\s+/gu," ").toLowerCase();

export function appendEvent(log:DirectoryLog, event:DirectoryEvent): DirectoryLog {
  const touched = (entry:DirectoryEvent) => [...entry.removed.map(r => r.id),
    ...entry.additions.map(r => r.id), ...(entry.rename ? [entry.rename.id] : []),
    ...entry.links.flatMap(link => link.ids)];
  const changed = new Set(touched(event));
  const previous = log.events.map(e => !e.cancelled && touched(e).some(id => changed.has(id))
    ? {...e,superseded:true} : e);
  return {...log,events:[event,...previous]};
}

export function hasUnsavedAliases(log: DirectoryLog, event: DirectoryEvent) {
  return event.links.some(l => aliasKey(l.from) !== aliasKey(l.to) &&
    !log.saved.some(a => aliasKey(a.from) === aliasKey(l.from) && a.target === l.target));
}

export function saveAliases(log:DirectoryLog, event:DirectoryEvent) {
  const saved = new Map(log.saved.map(s => [aliasKey(s.from),s]));
  for (const {from,to,target} of event.links) {
    if (!target || aliasKey(from) === aliasKey(to)) continue;
    saved.set(aliasKey(from), {from,to,target,event:event.id});
  }
  return {...log,saved:[...saved.values()]};
}

type Local = {queue:DirectoryQueue; edits: Record<string,TransactionEdit>; drafts: Record<string,ZenTransaction>};
export function directoryIndex(cache:ZenCache) {
  return {
    plansMatch: planVerifier(cache),
    names: new Map(cache.merchants.map(m => [m.id,m.title])),
    ops: new Map(cache.transactions.map(t => [t.id,t.merchant])),
  };
}

export function directoryStatus(e:DirectoryEvent, {queue:q,edits,drafts}: Local, {names,ops,plansMatch}:ReturnType<typeof directoryIndex>) {
  if (e.cancelled) return "Отменено";
  if (e.superseded) return "Изменено позже";
  const created = new Map(q.created.map(r => [r.id,r.title]));
  const deleted = new Set(q.deleted);
  const rename = e.rename;
  if (e.removed.length && e.removed.every(r => r.local)) return "Удалено локально";
  const queued = e.removed.every(r => r.local ? !created.has(r.id)
    : r.target ? q.merges[r.id] === r.target : deleted.has(r.id)) &&
    e.additions.every(r => created.get(r.id) === r.title) &&
    (!rename || (q.renames[rename.id] ?? created.get(rename.id)) === rename.after) &&
    e.links.every(link => link.ids.every(id => Object.hasOwn(e.priorDrafts ?? {},id)
      ? drafts[id]?.merchant === link.target : edits[id]?.brand === link.to));
  if (queued) {
    if (e.removed.some(({id}) => {
      const refs = q.mergePlans?.[id];
      return refs && !plansMatch(refs, id);
    }) || e.serverLinks?.some(([id,source]) => ops.get(id) !== source) ||
      e.removed.some(r => !r.local && !names.has(r.id)) ||
      e.additions.some(a => names.has(a.id)) ||
      e.links.some(l => l.ids.some(id => ops.get(id) === l.target))) return "Данные изменились после синхронизации";
    return "В очереди";
  }
  const applied = e.removed.every(r => !names.has(r.id)) &&
    e.additions.every(r => names.get(r.id) === r.title) &&
    (!rename || names.get(rename.id) === rename.after) &&
    e.links.every(link => names.has(link.target) && link.ids.every(id => ops.get(id) === link.target));
  return applied ? "Отправлено" : "Состав очереди изменился";
}

/** Откат только своей группы. Проверяем всю группу перед записью, включая
 * черновики и предыдущие правки. Соседние операции остаются как есть. */
export function undoEvent(e:DirectoryEvent, cache:ZenCache, local:Local, meta:EditsSnapshot) {
  const {queue:q,edits,drafts} = local;
  if (e.rename || directoryStatus(e,local,directoryIndex(cache)) !== "В очереди") throw new Error("Очередь изменилась. Проверьте правки перед отменой.");
  const fresh = new Set(e.additions.map(a => a.id));
  const titles = new Set(e.additions.map(a => a.title));
  const ours = new Set(e.links.flatMap(l => l.ids));
  if (fresh.size && (cache.merchants.some(m => fresh.has(m.id)) ||
    Object.values(drafts).some(t => !ours.has(t.id) && t.merchant && fresh.has(t.merchant)) ||
    Object.entries(edits).some(([id,t]) => !ours.has(id) && t.brand && titles.has(t.brand)))) {
    throw new Error("Новые контрагенты уже используются. Отменить группу правок нельзя.");
  }
  const touched = new Set(e.removed.map(r => r.id));
  const locals = new Set(e.removed.filter(r => r.local).map(r => r.id));
  if (cache.merchants.some(m => locals.has(m.id))) throw new Error("Справочник изменился. Проверьте правки перед отменой.");
  q.deleted = q.deleted.filter(id => !touched.has(id));
  q.created = q.created.filter(r => !fresh.has(r.id));
  for (const r of e.removed) {
    delete q.merges[r.id];
    if (q.mergePlans) delete q.mergePlans[r.id];
    delete q.cleanup[r.id];
    if (r.rename) q.renames[r.id] = r.rename;
    if (r.local) q.created.push({id:r.id,title:r.title});
  }
  for (const link of e.links) for (const id of link.ids) {
    if (Object.hasOwn(e.priorDrafts ?? {},id)) {
      drafts[id] = {...drafts[id],merchant:e.priorDrafts![id]};
      continue;
    }
    // Отменяем только контрагента. Сумму, комментарий и другие поля могли
    // изменить уже после привязки, не затрагивая её.
    const before = e.priorEdits?.[id];
    if (before?.brand !== undefined) edits[id].brand = before.brand;
    else delete edits[id].brand;
    if (!Object.keys(edits[id]).length) delete edits[id];
    const fields = new Set(meta.origins[id]);
    if (before?.rule) fields.add("brand");
    else fields.delete("brand");
    if (fields.size) meta.origins[id] = [...fields];
    else delete meta.origins[id];
    const base = meta.bases[id] ?? {};
    if (before?.base) base.brand = before.base;
    else delete base.brand;
    if (Object.keys(base).length) meta.bases[id] = base;
    else delete meta.bases[id];
  }
}
