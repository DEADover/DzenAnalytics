import { expect, it, vi } from "vitest";
import { usePlannedDeletionsStore } from "./usePlannedDeletionsStore";
import { useZenmoneyStore } from "./useZenmoneyStore";

const disk = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../lib/db", () => ({
  loadJSON: async (key: string) => disk.get(key) ?? null,
  saveJSON: async (key: string, value: unknown) => { disk.set(key, value); },
  updateJSON: async (key: string, update: (value: unknown) => unknown) => {
    disk.set(key, update(disk.get(key)));
  },
}));
vi.mock("../lib/zenmoney", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/zenmoney")>(),
  fetchDiff: async () => ({serverTimestamp: 2, reminderMarker: []}),
}));

it("при пустой отправке снимает удаление отсутствующей даты, сохраняя удаление отложенного плана", async () => {
  disk.set("zenmoneyCache", {
    serverTimestamp: 1, accounts: [], instruments: [], user: [], tags: [],
    merchants: [{id: "existing", title: "Тест", user: 1}],
    transactions: [], reminders: [], reminderMarkers: [],
  });
  disk.set("counterpartyEdits", {created: [{id: "new", title: "Тест"}]});
  disk.set("planActions", {
    rule: {kind: "create", markerId: "rule", reminder: {id: "rule", merchant: "new"},
      markers: [{id: "held", reminder: "rule"}]},
  });
  useZenmoneyStore.setState({token: "mock", pushEnabled: true, snapshotPolicy: "never"});
  const queue = usePlannedDeletionsStore;
  await queue.getState().hydrate();
  await queue.getState().remove({id: "gone", date: "2026-01-01", title: "Тест", wholePlan: false});
  const held = {id: "held", date: "2026-01-02", title: "Тест", wholePlan: false};
  await queue.getState().remove(held);
  const result = await useZenmoneyStore.getState().pushPendingEdits();
  expect(result.pushed).toBe(0);
  expect(queue.getState().deletions).toEqual({held});
});
