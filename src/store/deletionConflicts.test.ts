import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ZenTransaction } from "../lib/zenmoney";
import { useDeletedStore } from "./useDeletedStore";
import { useDeletedPayloadsStore } from "./useDeletedPayloadsStore";

const disk = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../lib/db", () => ({
  loadJSON: async (key: string) => disk.get(key),
  saveJSON: async (key: string, value: unknown) => disk.set(key, structuredClone(value)),
}));

describe("удаление на одном устройстве и правка на другом", () => {
  const state = useDeletedStore.getState;
  const saved = useDeletedPayloadsStore.getState;
  const original = { id: "x", changed: 1, comment: "До" } as ZenTransaction;
  const remote = { ...original, changed: 2, comment: "После" };
  const check = (rows: ZenTransaction[]) => state().compareWithCloud(rows, saved().payloads);

  beforeEach(async () => {
    disk.clear();
    await state().hydrate();
    await saved().hydrate();
    await saved().saveMany([original]);
    await state().remove("x");
  });

  it("различает смену метки времени, правку, повторное удаление и чужую операцию", async () => {
    await check([{ ...original, changed: 2 }, { ...remote, id: "y" }]);
    expect(state().conflicts).toEqual({});
    await check([remote]);
    await state().hydrate();
    expect(state().conflicts.x).toEqual(remote);
    await check([]);
    expect(state().conflicts).toEqual({});
    expect(state().deletedSet.has("x")).toBe(true);
  });

  it("после подтверждения сравнивает со свежей версией и отклоняет устаревшее решение", async () => {
    await check([remote]);
    expect(await state().decide(original, true)).toBe(false);
    expect(await state().decide(remote, true)).toBe(true);
    await check([remote]);
    expect(state().conflicts).toEqual({});
    expect(saved().payloads.x).toEqual(remote);
    await check([{ ...remote, outcome: 20 }]);
    expect(state().conflicts.x).toBeDefined();
    expect(await state().decide(remote, false)).toBe(false);
  });

  it("при выборе облака снимает удаление и не создаёт копию при следующей синхронизации", async () => {
    await check([remote]);
    expect(await state().decide(remote, false)).toBe(true);
    await state().hydrate();
    expect(state().deletedIds).toEqual([]);
    expect(state().conflicts).toEqual({});
    expect(saved().payloads).toEqual({});
  });

  it("без снимка ждёт решения и снимает предупреждение при отмене удаления", async () => {
    await state().compareWithCloud([remote], {});
    expect(state().conflicts.x).toEqual(remote);
    await state().restore("x");
    await state().hydrate();
    expect(state().conflicts).toEqual({});
  });
});
