import type { ZenCache } from "./zenmoneyCache";
import type { PlanAction } from "./planActions";
import { plannedCounterparties } from "./unusedCounterparties";

type Plans = Pick<ZenCache, "reminders" | "reminderMarkers">;
export type PlanRefs = { rules: string[]; dates: [string, string][] };
export type MergePlans = Record<string, PlanRefs>;
export const PLAN_CHANGED = "Связанные планы изменились. Снимите объединение с очереди и проверьте его заново.";
export const PLAN_PENDING = "Сначала отправьте или отмените правки связанных планов.";

// Запоминаем только одобренные ссылки. У даты может быть свой контрагент,
// отличный от правила. Закрытые даты сохраняют историю.
export function planRefs(cache: Plans, sources: Set<string>): MergePlans {
  const result: MergePlans = {};
  const refs = (id: string) => result[id] ??= { rules: [], dates: [] };
  for (const r of cache.reminders ?? []) {
    if (r.merchant && sources.has(r.merchant)) refs(r.merchant).rules.push(r.id);
  }
  for (const m of cache.reminderMarkers ?? []) {
    if (m.state === "planned" && m.merchant && sources.has(m.merchant)) refs(m.merchant).dates.push([m.id, m.reminder]);
  }
  for (const ref of Object.values(result)) {
    ref.rules.sort();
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

// Повторяем только неотправленные ссылки. Исчезновение даты или её перенос
// на третью запись требуют новой проверки пользователем.
export function planVerifier(cache: Plans) {
  const rules = new Map(cache.reminders?.map(r => [r.id, r.merchant]));
  const dates = new Map(cache.reminderMarkers?.map(m => [m.id, m]));
  return (refs: PlanRefs, target: string, source?: string) => {
    const matches = (id?: string | null) => id === target || (!!source && id === source);
    return refs.rules.every(id => matches(rules.get(id))) && refs.dates.every(([id,rule]) => {
      const m = dates.get(id);
      return m?.state === "planned" && m.reminder === rule && matches(m.merchant);
    });
  };
}

export function movePlans(cache: Plans, survivors: Map<string,string>, names: Map<string,string>, stamp: number) {
  function move<T extends { merchant?: string | null }>(rows: T[]) {
    return rows.flatMap(row => {
      const merchant = row.merchant && survivors.get(row.merchant);
      return merchant ? [{ ...row, merchant, payee: names.get(merchant), changed: stamp }] : [];
    });
  }
  return {
    reminders: move(cache.reminders ?? []),
    markers: move((cache.reminderMarkers ?? []).filter(m => m.state === "planned")),
  };
}
