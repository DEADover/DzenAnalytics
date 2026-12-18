import { afterEach, expect, it, vi } from "vitest";
import { CONFLICT_REASON } from "../lib/editBases";
import { usePendingReviewStore } from "../store/usePendingReviewStore";
import { useToastStore } from "../store/useToastStore";
import { notifyTransactionSkips, pushInBackground, useZenmoneyStore, type PushResult } from "../store/useZenmoneyStore";
import { formatSyncResult } from "./useSyncCommands";

const empty = { count: 21, full: false, delta: { transactions: 0, accounts: 0, tags: 0, deletions: 0 } };
const push: PushResult = { pushed: 0, created: 0, alreadySent: 0, skipped: [], snapshotId: null };
const notice = () => useToastStore.getState().toast;
afterEach(() => {
  vi.restoreAllMocks();
  useToastStore.setState(useToastStore.getInitialState());
  usePendingReviewStore.getState().close();
});

it("различает пустой ответ, ожидание отправки, полную загрузку и обновление справочника", () => {
  expect(formatSyncResult(empty)).toBe("Без изменений.");
  expect(formatSyncResult({ ...empty, pendingPush: true })).toBe("Новых данных из Дзен-мани нет.");
  expect(formatSyncResult({ ...empty, full: true })).toContain("21 операция");
  for (const delta of [{ accounts: 1 }, { tags: 1 }, { other: true }]) {
    expect(formatSyncResult({ ...empty, delta: { ...empty.delta, ...delta } })).toBe("Данные обновлены.");
  }
});

it("при частичной отправке показывает итог и открывает исправление без текста ответа сервера", () => {
  notifyTransactionSkips({ ...push, pushed: 1, created: 1, skipped: [
    { id: "bad", code: "transaction", reason: "Invalid object Transaction" },
  ] }, true);
  expect(notice()).toMatchObject({ tone: "err", aboveModal: true });
  expect(notice()?.text).toContain("Отправлено: 2");
  expect(notice()?.text).not.toContain("Invalid object");
  notice()?.action?.run();
  expect(usePendingReviewStore.getState().review?.editId).toBe("bad");
});

it("при конфликте предлагает сравнить версии в очереди", () => {
  notifyTransactionSkips({ ...push, skipped: [{ id: "conflict", code: "transaction", reason: CONFLICT_REASON }] });
  expect(notice()?.text).toContain("На другом устройстве операцию изменили или удалили");
  expect(notice()?.action?.label).toBe("К очереди");
  notice()?.action?.run();
  expect(usePendingReviewStore.getState().review).toEqual({ editId: undefined });
});

it("автоотправка не повторяет старый отказ, но показывает новый конфликт", async () => {
  const held = { id: "old", code: "held", reason: "Invalid" } as const;
  const send = vi.spyOn(useZenmoneyStore.getState(), "pushPendingEdits").mockResolvedValue({ ...push, skipped: [held] });
  await pushInBackground();
  expect(notice()).toBeNull();
  send.mockResolvedValueOnce({ ...push, skipped: [held, { id: "new", code: "transaction", reason: CONFLICT_REASON }] });
  await pushInBackground();
  expect(notice()?.text).toBe("Конфликт версий. Проверьте 2 операции в очереди отправки.");
});

it("автоотправка проходит тихо, явный запрос показывает подтверждённый итог, пустая очередь молчит", async () => {
  const sent = { ...push, pushed: 1, summary: "Отправлено: 1" };
  const send = vi.spyOn(useZenmoneyStore.getState(), "pushPendingEdits").mockResolvedValue(sent);
  await pushInBackground();
  expect(notice()).toBeNull();
  send.mockResolvedValueOnce(push);
  await pushInBackground(true);
  expect(notice()).toBeNull();
  await pushInBackground(true);
  expect(notice()).toMatchObject({ text: "Дзен-мани · Отправлено: 1", tone: "ok" });
});

it("называет операции только при удалении операций и учитывает смешанные ответы", () => {
  const format = (transactions: number, deletions: number, deletedTransactions: number) =>
    formatSyncResult({ ...empty, delta: { ...empty.delta, transactions, deletions, deletedTransactions } });
  expect(format(1, 0, 0)).toBe("Получена 1 операция.");
  expect(format(2, 11, 11)).toBe("Получены 2 операции. В Дзен-мани удалено 11 операций.");
  expect(format(12, 21, 20)).toBe("Получено 12 операций. В Дзен-мани удалена 21 запись.");
  expect(format(0, 3, 0)).toBe("В Дзен-мани удалены 3 записи.");
});
