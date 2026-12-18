import { describe, expect, it } from "vitest";
import { ACCOUNTS, fullDiff, MARKERS, NOW, TAGS } from "../../e2e/fixtures/zenAccount";
import type { PushPayload } from "./zenmoney";
import { appliedChanges, mergeConcurrentChanges, canCheckEdits, reconcileEdits, splitZenPush, isolateTransaction, oversizedTransaction } from "./zenPushBatches";

const serverTimestamp = Math.floor(NOW.getTime() / 1000);
const tx = fullDiff(serverTimestamp).transaction[0];
const deps = {
  recreatedFrom: new Map<string, string>(),
  planByMarker: new Map<string, string>(),
  linkedTransactions: new Map<string, string>(),
  rescheduledMarkers: new Set<string>(),
};

function bytes(payload: PushPayload) {
  return new TextEncoder().encode(JSON.stringify({
    currentClientTimestamp: serverTimestamp,
    serverTimestamp,
    ...payload,
  })).byteLength;
}

describe("контрольное чтение после одновременной отправки", () => {
  const sent = { ...tx, comment: "Моя версия" };
  it("досылает комментарий поверх суммы и наоборот, сохраняя поля банка", () => {
    const phone = { ...tx, outcome: 12345, outcomeBankID: "abc" };
    expect(mergeConcurrentChanges(tx, sent, phone)).toMatchObject({
      outcome: 12345, outcomeBankID: "abc", comment: sent.comment,
    });
    expect(mergeConcurrentChanges(tx, { ...tx, outcome: 12345 }, sent)).toMatchObject({
      outcome: 12345, comment: sent.comment,
    });
  });
  it("не досылает спорную, удалённую или отклонённую правку", () => {
    expect(mergeConcurrentChanges(tx, sent, { ...tx, comment: "Телефон" })).toBeUndefined();
    expect(mergeConcurrentChanges(tx, sent, { ...tx, deleted: true })).toBeUndefined();
    expect(mergeConcurrentChanges(tx, sent, { ...tx, changed: tx.changed + 1 })).toBeUndefined();
  });
  it("совпадение ID, контрагента и времени не подтверждает чужой комментарий", () => {
    expect(appliedChanges(tx, sent, { ...sent, comment: "Телефон" })).toBe(false);
    expect(appliedChanges(tx, sent, tx)).toBe(false);
    expect(appliedChanges(tx, sent, { ...sent, deleted: true })).toBe(false);
  });
  it("принимает независимую правку и служебную метку сервера", () => {
    expect(appliedChanges(tx, sent, { ...sent, changed: tx.changed + 1, outcome: 123 })).toBe(true);
    expect(appliedChanges(tx, { ...sent, outcome: 124 }, { ...sent, outcome: 123 })).toBe(false);
  });
});

describe("сверка массовой правки после HTTP 500", () => {
  const before = fullDiff(serverTimestamp).transaction.slice(0, 5);
  const rows = before.map((row) => ({ ...row, comment: "Новый текст", changed: serverTimestamp }));
  const ids = new Set(rows.map((row) => row.id));

  it("досылает только неизменённые, не трогает чужие изменения, удалённые и пропавшие", () => {
    const accepted = { ...rows[0], changed: serverTimestamp + 1 };
    const cloud = [
      { ...before[3], deleted: true }, { ...before[2], outcome: 123 },
      before[1], accepted,
    ];
    const result = reconcileEdits(rows, before, cloud);
    expect(result.confirmed).toEqual([accepted]);
    expect(result.retry).toEqual([{ payload: { transaction: [rows[1]] }, planChangeIds: [], retryBase: before[1] }]);
    expect(result.conflicts).toEqual(rows.slice(2).map((t) => t.id));
  });

  it("при полном успехе не отправляет ничего повторно", () => {
    expect(reconcileEdits(rows, before, rows)).toEqual({ confirmed: rows, retry: [], conflicts: [] });
  });

  it("при сверке не считает дубли ID разными тегами, но учитывает порядок категорий", () => {
    const sent = { ...rows[0], tag: ["food", "cafe"] };
    const duplicate = { ...sent, tag: ["food", "food", "cafe"] };
    const reversed = { ...sent, tag: ["cafe", "food"] };
    expect(reconcileEdits([sent], before, [duplicate]).confirmed).toEqual([duplicate]);
    expect(reconcileEdits([sent], before, [reversed]).conflicts).toEqual([sent.id]);
  });

  it("не разделяет создание, удаление, справочники и связанные изменения", () => {
    const group = { payload: { transaction: rows }, planChangeIds: [] };
    const subset = new Set(rows.slice(1).map((row) => row.id));
    expect(canCheckEdits(group, ids, ids)).toBe(true);
    expect(canCheckEdits(group, subset, ids)).toBe(false);
    expect(canCheckEdits(group, ids, subset)).toBe(false);
    expect(canCheckEdits({ ...group, planChangeIds: ["plan"] }, ids, ids)).toBe(false);
    expect(canCheckEdits({ ...group, payload: { transaction: [rows[0]] } }, ids, ids)).toBe(false);
    expect(canCheckEdits({ ...group, payload: { transaction: rows, tag: TAGS } }, ids, ids)).toBe(false);
    expect(canCheckEdits({ ...group, payload: { transaction: rows, deletion: [
      { id: tx.id, object: "transaction", stamp: serverTimestamp, user: tx.user },
    ] } }, ids, ids)).toBe(false);
  });
});

describe("splitZenPush", () => {
  it("считает размер всего запроса в UTF-8", () => {
    const transaction = Array.from({ length: 3 }, (_, i) => ({
      ...tx, id: `tx-${i}`, comment: "я".repeat(60_000),
    }));
    const batches = splitZenPush({ transaction }, deps);
    expect(batches.map(({ payload }) => payload.transaction!.length)).toEqual([2, 1]);
    expect(batches.every(({ payload }) => bytes(payload) <= 250_000)).toBe(true);
    expect(batches.flatMap(({ payload }) => payload.transaction!)).toEqual(transaction);
  });

  it("отправляет справочники до операций, а удаление старого ID — вместе с его заменой", () => {
    const transaction = Array.from({ length: 101 }, (_, i) => ({ ...tx, id: `tx-${i}` }));
    const deletion = { id: tx.id, object: "transaction" as const, stamp: serverTimestamp, user: tx.user };
    const batches = splitZenPush(
      { transaction, account: ACCOUNTS.slice(0, 1), tag: TAGS.slice(0, 1), deletion: [deletion] },
      { ...deps, recreatedFrom: new Map([[transaction[100].id, tx.id]]) }
    );
    expect(batches.map(({ payload }) => payload.transaction?.length ?? 0)).toEqual([0, 100, 1]);
    expect(batches[0].payload).toMatchObject({ account: [ACCOUNTS[0]], tag: [TAGS[0]] });
    expect(batches[2].payload).toMatchObject({ transaction: [transaction[100]], deletion: [deletion] });
  });

  it("разбивает даты одного плана на порции, сохраняя связь каждой даты с фактом", () => {
    const reminderMarker = Array.from({ length: 101 }, (_, i) => ({
      ...MARKERS[0], id: `date-${i}`, state: "processed" as const,
    }));
    const transaction = reminderMarker.map((m, i) => ({
      ...tx, id: `tx-${i}`, reminderMarker: m.id,
    }));
    const batches = splitZenPush({ reminderMarker, transaction }, {
      ...deps, planByMarker: new Map(reminderMarker.map((m) => [m.id, m.reminder])),
    });
    expect(batches.map(({ payload }) => payload.transaction!.length)).toEqual([100, 1]);
    for (const { payload } of batches) {
      expect(payload.transaction!.map((t) => t.reminderMarker)).toEqual(payload.reminderMarker!.map((m) => m.id));
    }
  });
});

describe("изолирование отклонённых операций", () => {
  const change = { ...tx, id: "replacement" };
  const sibling = { ...tx, id: "sibling" };
  const deletion = { id: "original", object: "transaction", stamp: serverTimestamp, user: tx.user };
  const batch = { payload: { transaction: [change, sibling], deletion: [deletion] }, planChangeIds: [] };
  const ids = new Set([change.id, sibling.id]);
  const recreated = new Map([[change.id, deletion.id]]);

  it("не удаляет исходную операцию при отказе в пересоздании", () => {
    const result = isolateTransaction(batch, ids, "Invalid object Transaction replacement.", recreated);
    expect(result?.rejected).toBe(change.id);
    expect(result?.retry.map((b) => b.payload)).toEqual([{ transaction: [sibling] }]);
  });

  it("при делении запроса пересоздание и удаление остаются вместе", () => {
    const result = isolateTransaction(batch, ids, "Invalid transaction", recreated);
    expect(result?.retry.map((b) => b.payload)).toEqual([
      { transaction: [change], deletion: [deletion] }, { transaction: [sibling] },
    ]);
  });

  it("не разделяет связанные операции и передаёт справочники только один раз", () => {
    const mixed = { ...batch, payload: { ...batch.payload, tag: TAGS.slice(0, 1) } };
    expect(isolateTransaction(mixed, new Set(), "Invalid transaction")).toBeNull();
    const result = isolateTransaction(mixed, ids, "Invalid transaction", recreated);
    expect(result?.retry[0].payload).toEqual({ transaction: [], tag: TAGS.slice(0, 1) });
    expect(result?.retry[1].payload).toEqual(batch.payload);
  });

  it("распознаёт превышение лимита до сборки пакета", () => {
    expect(oversizedTransaction(tx)).toBe(false);
    expect(oversizedTransaction({ ...tx, comment: "я".repeat(130_000) })).toBe(true);
  });
});
