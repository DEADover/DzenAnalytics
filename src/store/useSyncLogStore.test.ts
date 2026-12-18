import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSyncLogStore, type SyncLogEntry } from "./useSyncLogStore";
import * as db from "../lib/db";

vi.mock("../lib/db", () => ({ updateJSON: vi.fn(), loadJSON: vi.fn() }));
vi.mock("../lib/appErrors", () => ({ recordAppError: vi.fn() }));

const log = useSyncLogStore.getState();
const push = { kind: "push", status: "ok", title: "Отправка правок", summary: "Создано: 2" } as const;
const previous: SyncLogEntry = { ...push, id: "previous", ts: 1 };
let disk: SyncLogEntry[];

beforeEach(() => {
  disk = [previous];
  useSyncLogStore.setState({ loaded: false, entries: [] });
  vi.mocked(db.loadJSON).mockResolvedValue(disk);
  vi.mocked(db.updateJSON).mockImplementation(async <T>(_: string, update: (current: T | undefined) => T) => {
    disk = update(disk as T) as SyncLogEntry[];
  });
});

describe("сохранение журнала синхронизаций", () => {
  it("автоотправка до первого открытия настроек сохраняет прежнюю историю", async () => {
    const entry = await log.append(push);
    expect(disk).toEqual([entry, previous]);
    expect(useSyncLogStore.getState().entries).toEqual(disk);
  });

  it("поздний ответ при открытии журнала не стирает свежую отправку", async () => {
    let resolve!: (entries: SyncLogEntry[]) => void;
    const promise = new Promise<SyncLogEntry[]>(done => { resolve = done; });
    vi.mocked(db.loadJSON).mockReturnValueOnce(promise);
    const loading = log.hydrate();
    const entry = await log.append(push);
    resolve([previous]);
    await loading;
    expect(useSyncLogStore.getState().entries).toEqual([entry, previous]);
  });

  it("учитывает запись другой вкладки, даже если локальная копия устарела", async () => {
    await log.hydrate();
    const other = { ...previous, id: "other" };
    disk = [other, previous];
    const entry = await log.append(push);
    expect(disk).toEqual([entry, other, previous]);
  });

  it("сбой локального обновления уточняет итог одной отправки без второй строки", async () => {
    const entry = await log.append(push);
    await log.append({ ...push, status: "error", error: "Ошибка сохранения" }, entry.id);
    expect(disk).toEqual([expect.objectContaining({ id: entry.id, status: "error" }), previous]);
  });

  it("отмена очистки сохраняет новые записи и исключает повторяющиеся", async () => {
    await log.clear();
    const entry = await log.append(push);
    await log.restore([entry, previous]);
    expect(disk).toEqual([entry, previous]);
  });

  it("при сбое диска результат остаётся в памяти", async () => {
    await log.hydrate();
    vi.mocked(db.updateJSON).mockRejectedValueOnce(new Error("quota"));
    const entry = await log.append(push);
    expect(useSyncLogStore.getState().entries).toEqual([entry, previous]);
  });
});
