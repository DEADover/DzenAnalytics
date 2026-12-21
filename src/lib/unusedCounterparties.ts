import type { ZenCache } from "./zenmoneyCache";
import type { ZenTransaction } from "./zenmoney";
import type { PlanAction } from "./planActions";
import type { TransactionEdit } from "../store/useEditsStore";

export const PLAN_BLOCK = "Сначала смените контрагента в плане.";
export const PLAN_REASON = "Связан с планом";

// Проверяем полную историю и несохранённые ссылки. Фильтры аналитики
// и отображаемое название получателя из выписки здесь не участвуют.
export function counterpartyUsage(
  cache: ZenCache,
  edits: Record<string, TransactionEdit>,
  drafts: Record<string, ZenTransaction>,
  plans: Record<string, PlanAction>,
  restoring: readonly ZenTransaction[]
) {
  const usage = new Map<string, string>();
  function protect(reason: string) {
    return (row: { merchant?: string | null }) => {
      if (row.merchant) usage.set(row.merchant, reason);
    };
  }
  for (const id of plannedCounterparties(cache, plans)) usage.set(id, PLAN_REASON);
  Object.values(drafts).forEach(protect("Есть черновик"));
  restoring.forEach(protect("Восстановление операции"));
  const inHistory = protect("Есть операции");
  for (const tx of cache.transactions) if (!tx.deleted) inHistory(tx);
  // Имя из правки разрешается в id только при сборке отправки.
  const pending = new Set<string>();
  for (const edit of Object.values(edits)) {
    if (edit.brand) pending.add(edit.brand.trim());
    if (edit.payee) pending.add(edit.payee.trim());
  }
  for (const { id, title } of cache.merchants) if (pending.has(title.trim())) usage.set(id, "Есть правки операций");
  return usage;
}

export function unusedCounterparties(...args: Parameters<typeof counterpartyUsage>) {
  const usage = counterpartyUsage(...args);
  return new Map(args[0].merchants.filter(m => !usage.has(m.id)).map(m => [m.id, m.title]));
}

export function plannedCounterparties(cache: Pick<ZenCache, "reminders" | "reminderMarkers">, plans: Record<string,PlanAction>) {
  const ids = new Set<string>();
  const inPlan = (item: {merchant?: string | null}) => {
    if (item.merchant) ids.add(item.merchant);
  };
  for (const plan of cache.reminders ?? []) inPlan(plan);
  for (const marker of cache.reminderMarkers ?? []) if (marker.state === "planned") inPlan(marker);
  for (const action of Object.values(plans)) {
    if (action.kind === "create") {
      inPlan(action.reminder);
      action.markers.forEach(inPlan);
    } else if (action.kind === "edit") {
      inPlan(action.patch);
      action.schedule?.markers.forEach(inPlan);
    }
  }
  return ids;
}
