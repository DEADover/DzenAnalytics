import { useDeletedStore } from "../store/useDeletedStore";
import { useEditsStore } from "../store/useEditsStore";
import { usePendingReviewStore } from "../store/usePendingReviewStore";
import { notifyConflicts, notifyTransactionSkips, useZenmoneyStore, type SyncResult } from "../store/useZenmoneyStore";
import { useCloudSettingsStore } from "../store/useCloudSettingsStore";
import { pluralOps, pluralRu } from "../lib/plural";
import { sentNotice } from "../lib/noticeText";
import { toast } from "../store/useToastStore";
import { confirm } from "../store/useConfirmStore";
import { formatNum } from "../lib/format";
import { snapshotPromiseText } from "../lib/cloudSnapshots";
import { isSyncBusy } from "../lib/syncDecisions";
import { pendingConflictIds } from "../lib/editBases";

/** Итог синхронизации одной фразой — для плашки внизу по центру. */
export function formatSyncResult(r: SyncResult): string {
  if (r.full) return `Полная синхронизация: ${formatNum(r.count)} ${pluralOps(r.count)}.`;
  const { transactions, deletions, deletedTransactions, tags, accounts, other } = r.delta;
  if (!transactions && !deletions) {
    if (other || tags || accounts) return "Данные обновлены.";
    return r.pendingPush ? "Новых данных из Дзен-мани нет." : "Без изменений.";
  }
  const received = pluralRu(transactions, ["Получена", "Получены", "Получено"]);
  const removed = pluralRu(deletions, ["удалена", "удалены", "удалено"]);
  const noun = deletedTransactions === deletions ? pluralOps(deletions) : pluralRu(deletions, ["запись", "записи", "записей"]);
  return [
    transactions && `${received} ${formatNum(transactions)} ${pluralOps(transactions)}.`,
    deletions && `В Дзен-мани ${removed} ${formatNum(deletions)} ${noun}.`,
  ].filter(Boolean).join(" ");
}

function conflicts() {
  const { edits, bases } = useEditsStore.getState();
  return pendingConflictIds(edits, bases, useDeletedStore.getState().conflicts);
}

/** Один результат запроса для настроек и кнопки в шапке. */
export async function syncWithNotification(force = false) {
  const zen = useZenmoneyStore.getState();
  if (isSyncBusy(zen.status)) return;
  const previousNotice = useCloudSettingsStore.getState().notice;
  const before = new Set(conflicts());
  try {
    const result = await zen.sync({ force, notifyPush: true });
    const cloud = useCloudSettingsStore.getState();
    const held = conflicts();
    if (held.length && (result.conflicts || (zen.pushEnabled && held.some(id => !before.has(id))))) {
      notifyConflicts(held.length);
    } else if (!(cloud.enabled && cloud.error) && cloud.notice === previousNotice) {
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
  if (!aboveModal) {
    const { edits, bases } = useEditsStore.getState();
    const held = pendingConflictIds(edits, bases, useDeletedStore.getState().conflicts).length;
    if (held && held >= count) return usePendingReviewStore.getState().open();
    count -= held;
  }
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
    toast(res.operationNotice ?? (res.summary ? sentNotice(res.summary) : "Нет изменений для отправки."), { tone: "ok", aboveModal });
  } catch {
    toast(useZenmoneyStore.getState().pushError || "Не удалось подтвердить отправку. Проверьте очередь правок.", {
      tone: "err", aboveModal,
    });
  }
}
