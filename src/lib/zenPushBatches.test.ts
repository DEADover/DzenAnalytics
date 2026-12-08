import { describe, expect, it } from "vitest";
import { ACCOUNTS, fullDiff, MARKERS, NOW, TAGS } from "../../e2e/fixtures/zenAccount";
import type { PushPayload } from "./zenmoney";
import { splitZenPush } from "./zenPushBatches";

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
