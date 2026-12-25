import type { ZenCache } from "./zenmoneyCache";
import type { ZenTransaction } from "./zenmoney";
import type { PlanAction } from "./planActions";
import { plannedCounterparties } from "./unusedCounterparties";

type Plans = Pick<ZenCache, "reminders" | "reminderMarkers">;
export type PlanRefs = {
  rules: string[];
  dates: [string, string][];
  // У открытой даты может быть собственный контрагент или вообще не быть привязки.
  exceptions?: [dateId: string, ruleId: string, merchant: string | null][];
};
export type MergePlans = Record<string, PlanRefs>;
export const PLAN_CHANGED = "Связанные планы изменились. Снимите объединение с очереди и проверьте его заново.";
export const PLAN_PENDING = "Сначала отправьте или отмените правки связанных планов.";

// Запоминаем только одобренные ссылки. У даты может быть свой контрагент,
// отличный от правила. Закрытые даты сохраняют историю.
export function planRefs(cache: Plans, sources: Set<string>): MergePlans {
  const result: MergePlans = {};
  const refs = (id: string): PlanRefs => result[id] ??= { rules: [], dates: [] };
  const owners = new Map<string, string>();
  for (const r of cache.reminders ?? []) {
    if (r.merchant && sources.has(r.merchant)) {
      refs(r.merchant).rules.push(r.id);
      owners.set(r.id, r.merchant);
    }
  }
  for (const m of cache.reminderMarkers ?? []) {
    if (m.state !== "planned") continue;
    if (m.merchant && sources.has(m.merchant)) refs(m.merchant).dates.push([m.id, m.reminder]);
    const owner = owners.get(m.reminder);
    if (owner && owner !== m.merchant) {
      (refs(owner).exceptions ??= []).push([m.id, m.reminder, m.merchant ?? null]);
    }
  }
  for (const ref of Object.values(result)) {
    ref.rules.sort();
    ref.exceptions?.sort(([a],[b]) => a.localeCompare(b));
    ref.dates.sort(([a],[b]) => a.localeCompare(b));
  }
  return result;
}

export function countPlans(refs: MergePlans) {
  return new Set(Object.values(refs).flatMap(r => [...r.rules, ...r.dates.map(([,rule]) => rule)])).size;
}

export function pendingPlanSources(cache: Plans, actions: Record<string, PlanAction>, deletions: string[], refs: MergePlans) {
  const blocked = plannedCounterparties({}, actions);
  const touched = new Set([...Object.keys(actions), ...deletions]);
  for (const m of cache.reminderMarkers ?? []) if (touched.has(m.id)) touched.add(m.reminder);
  for (const [id, r] of Object.entries(refs)) {
    if (r.rules.some(k => touched.has(k)) || r.dates.some(([k,rule]) => touched.has(k) || touched.has(rule))) blocked.add(id);
  }
  return blocked;
}

// Если правило или одна из его дат ждёт контрагента, сохраняем всю
// цепочку. Иначе правка новой даты без её создания считается выполненной.
export function deferredPlanIds(
  cache: Plans, actions: PlanAction[], deferred: ReadonlySet<string>,
  drafts: Readonly<Record<string, Pick<ZenTransaction, "merchant">>> = {}
) {
  const blocked = new Set<string>();
  if (!deferred.size || !actions.length) return blocked;
  const rules = new Map((cache.reminderMarkers ?? []).map(m => [m.id, m.reminder]));
  for (const action of actions) {
    const dates = action.kind === "create" ? action.markers :
      action.kind === "edit" ? action.schedule?.markers : undefined;
    for (const m of dates ?? []) rules.set(m.id, m.reminder);
  }
  for (const action of actions) {
    // У факта и привязки получатель хранится в черновике. На сервере
    // может ещё лежать старая версия с тем же ID, по ней дату не закрываем.
    const merchant = action.kind === "fact" || action.kind === "link" ? drafts[action.txId]?.merchant : null;
    if ((merchant && deferred.has(merchant)) ||
        [...plannedCounterparties({}, {[action.markerId]: action})].some(id => deferred.has(id))) {
      blocked.add(rules.get(action.markerId) ?? action.markerId);
    }
  }
  for (const [id, rule] of rules) if (blocked.has(rule)) blocked.add(id);
  return blocked;
}

// Повторяем только неотправленные ссылки. Исчезновение даты или её перенос
// на третью запись требуют новой проверки пользователем.
export function planVerifier(cache: Plans, targets?: ReadonlyMap<string, string>) {
  const rules = new Map(cache.reminders?.map(r => [r.id, r.merchant]));
  const dates = new Map(cache.reminderMarkers?.map(m => [m.id, m]));
  return (refs: PlanRefs, target: string, source?: string) => {
    const matches = (id?: string | null) => id === target || (!!source && id === source);
    return refs.rules.every(id => matches(rules.get(id))) && refs.dates.every(([id,rule]) => {
      const m = dates.get(id);
      return m?.state === "planned" && m.reminder === rule && matches(m.merchant);
    }) && (refs.exceptions ?? []).every(([id, rule, original]) => {
      const m = dates.get(id);
      // Другая группа того же объединения может переносить и эту дату.
      const expected = original ? targets?.get(original) ?? original : null;
      return m?.state === "planned" && m.reminder === rule &&
        ((m.merchant ?? null) === expected || (!!source && (m.merchant ?? null) === original));
    });
  };
}

export function movePlans(cache: Plans, survivors: Map<string,string>, names: Map<string,string>, stamp: number) {
  function move(row: { merchant?: string | null }) {
    const merchant = row.merchant && survivors.get(row.merchant);
    return merchant ? { merchant, payee: names.get(merchant), changed: stamp } : null;
  }
  const reminders = (cache.reminders ?? []).flatMap(rule => {
    const patch = move(rule);
    return patch ? [{ ...rule, ...patch }] : [];
  });
  // При перезаписи правила API удаляет открытые даты, которых нет в пакете.
  // Отправляем всю серию вместе, сохраняя поля индивидуальных повторений.
  const rewritten = new Set(reminders.map(rule => rule.id));
  const markers = (cache.reminderMarkers ?? []).flatMap(marker => {
    if (marker.state !== "planned") return [];
    const patch = move(marker);
    if (patch) return [{ ...marker, ...patch }];
    return rewritten.has(marker.reminder) ? [{ ...marker, changed: stamp }] : [];
  });
  return { reminders, markers };
}
