import { notifyTransactionSkips, useZenmoneyStore, type SyncResult } from "../store/useZenmoneyStore";
import { useCloudSettingsStore } from "../store/useCloudSettingsStore";
import { pluralRu } from "../lib/plural";
import { toast } from "../store/useToastStore";
import { confirm } from "../store/useConfirmStore";
import { formatNum } from "../lib/format";
import { snapshotPromiseText } from "../lib/cloudSnapshots";
import { isSyncBusy } from "../lib/syncDecisions";

/** Итог синхронизации одной фразой — для плашки внизу по центру. */
export function formatSyncResult(r: SyncResult): string {
  if (r.full) return `Полная синхронизация: ${formatNum(r.count)} ${pluralRu(r.count, ["операция", "операции", "операций"])}.`;
  if (r.delta.transactions === 0 && r.delta.deletions === 0) {
    // Число всех операций тут ничего не сообщает — оно то же, что и было.
    return "Без изменений.";
  }
  const parts: string[] = [];
  if (r.delta.transactions > 0) parts.push(`+${formatNum(r.delta.transactions)} ${pluralRu(r.delta.transactions, ["новая/изменённая", "новые/изменённые", "новых/изменённых"])}`);
  if (r.delta.deletions > 0) parts.push(`${formatNum(r.delta.deletions)} ${pluralRu(r.delta.deletions, ["удалена", "удалены", "удалено"])}`);
  // Общее число операций в итоге не пишем — оно ничего не сообщает о том,
  // что пришло; оно есть в журнале синхронизации.
  return `${parts.join(", ")}.`;
}

/** Один результат запроса для настроек и кнопки в шапке. */
export async function syncWithNotification(force = false) {
  const zen = useZenmoneyStore.getState();
  if (isSyncBusy(zen.status)) return;
  const previousNotice = useCloudSettingsStore.getState().notice;
  try {
    const result = await zen.sync({ force });
    const cloud = useCloudSettingsStore.getState();
    if (!(cloud.enabled && cloud.error) && cloud.notice === previousNotice) {
      toast(formatSyncResult(result), { tone: "ok" });
    }
  } catch {
    toast(useZenmoneyStore.getState().error || "Синхронизация не прошла. Попробуйте ещё раз", { tone: "err" });
  }
}

export function useSyncCommands() {
  const status = useZenmoneyStore((s) => s.status);

  async function runFull() {
    if (isSyncBusy(useZenmoneyStore.getState().status)) return;
    const ok = await confirm({
      title: "Полная синхронизация?",
      message:
        "Сбросит локальный кэш и заново скачает все данные. Используйте, если данные не сходятся или после массовых переименований категорий в Дзен-мани.",
      confirmLabel: "Синхронизировать всё",
      tone: "warning",
    });
    if (ok) await syncWithNotification(true);
  }

  return { busy: isSyncBusy(status), queued: status === "queued", runIncremental: () => syncWithNotification(), runFull };
}

export async function sendPendingWithNotification(count: number, aboveModal = false) {
  if (!count) return;
  // Фразу про копию облака берём из реальной политики снимков: обещать её
  // при политике «никогда» — врать пользователю.
  const snapshotText = await snapshotPromiseText(
    useZenmoneyStore.getState().snapshotPolicy
  );
  const ok = await confirm({
    title: `Отправить ${formatNum(count)} ${pluralRu(count, ["изменение", "изменения", "изменений"])} в Дзен-мани?`,
    message:
      snapshotText +
        "Проверим конфликты. Неподдерживаемые правки будут пропущены — увидите их список в журнале.",
    confirmLabel: "Отправить",
  });
  if (!ok) return;
  try {
    const res = await useZenmoneyStore.getState().pushPendingEdits();
    if (notifyTransactionSkips(res, aboveModal)) return;
    const parts: string[] = [];
    if (res.pushed > 0) parts.push(`отправлено ${formatNum(res.pushed)}`);
    if (res.created > 0) parts.push(`создано ${formatNum(res.created)}`);
    if (res.skipped.length > 0) parts.push(`пропущено ${formatNum(res.skipped.length)}`);
    const summary = parts.length ? [`Отправка: ${parts.join(", ")}`] : [];
    if (res.alreadySent > 0) summary.push(`Уже отправлены: ${formatNum(res.alreadySent)}`);
    if (res.skipped.length) summary.push("Откройте запись в журнале синхронизаций, чтобы узнать причины пропуска.");
    toast(summary.join(" · ") || "Отправка завершена", {
      tone: res.skipped.length > 0 ? "err" : "ok", aboveModal,
    });
  } catch {
    toast(useZenmoneyStore.getState().pushError || "Правки не отправились. Попробуйте ещё раз", {
      tone: "err", aboveModal,
    });
  }
}
