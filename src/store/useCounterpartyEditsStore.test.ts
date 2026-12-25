import { describe, it, expect, beforeEach, vi } from "vitest";

// Хранилище в памяти вместо IndexedDB: проверяем и что записано, и сколько
// раз — пачка контрагентов обязана уходить одной записью.
const disk = vi.hoisted(() => new Map<string, unknown>());
const writes = vi.hoisted(() => ({ count: 0 }));
vi.mock("../lib/db", () => ({
  loadJSON: async (key: string) => disk.get(key) ?? null,
  saveJSON: async (key: string, value: unknown) => {
    writes.count++;
    disk.set(key, JSON.parse(JSON.stringify(value)));
  },
}));

import { useCounterpartyEditsStore } from "./useCounterpartyEditsStore";

const store = () => useCounterpartyEditsStore.getState();

beforeEach(async () => {
  disk.clear();
  writes.count = 0;
  useCounterpartyEditsStore.setState({
    renames: {},
    created: [],
    deleted: [],
    cleanup: {},
    merges: {},
    loaded: true,
  });
});

describe("removeManyNew — откат заведённых импортом контрагентов", () => {
  it("КЛЮЧЕВОЕ: черновики удаляются, а в облако ничего не просится", () => {
    // Записи туда ещё не уезжали: ставить ZenDeletion — значит просить
    // Дзен-мани удалить то, чего у него нет.
    return (async () => {
      await store().addManyNew([
        { id: "cp-1", title: "Ларёк" },
        { id: "cp-2", title: "Тётя Маша" },
      ]);
      await store().removeManyNew(["cp-1", "cp-2"]);
      expect(store().created).toEqual([]);
      expect(store().deleted).toEqual([]);
    })();
  });

  it("чужие записи не задевает", async () => {
    await store().addManyNew([
      { id: "cp-1", title: "Ларёк" },
      { id: "cp-2", title: "Тётя Маша" },
    ]);
    await store().removeManyNew(["cp-1", "нет-такого"]);
    expect(store().created).toEqual([{ id: "cp-2", title: "Тётя Маша" }]);
  });

  it("переименование удалённого черновика уходит вместе с ним", async () => {
    await store().addManyNew([{ id: "cp-1", title: "Ларёк" }]);
    await store().rename("cp-1", "Ларёк у дома");
    await store().removeManyNew(["cp-1"]);
    expect(store().renames).toEqual({});
  });

  it("пачка — одна запись на диск, а не по одной на контрагента", async () => {
    await store().addManyNew([
      { id: "cp-1", title: "A" },
      { id: "cp-2", title: "B" },
      { id: "cp-3", title: "C" },
    ]);
    writes.count = 0;
    await store().removeManyNew(["cp-1", "cp-2", "cp-3"]);
    expect(writes.count).toBe(1);
  });

  it("нечего удалять — на диск не ходим вовсе", async () => {
    await store().removeManyNew(["cp-1"]);
    expect(writes.count).toBe(0);
  });
});

describe("пакетные действия в справочнике", () => {
  it("переносит к третьему одной записью и позволяет отменить только одну строку", async () => {
    await store().rename("c", "Магазин");
    await store().addNew({id: "local", title: "Черновик"});
    writes.count = 0;
    await store().applyChanges({
      pairs: [{id: "a", survivorId: "c"}, {id: "b", survivorId: "c"}],
      removeIds: ["local", "old"],
    }, store());
    expect(writes.count).toBe(1);
    expect(disk.get("counterpartyEdits")).toEqual({
      merges: { a: "c", b: "c" }, renames: {c: "Магазин"}, created: [], deleted: ["old"], cleanup: {},
    });
    await store().restore("b");
    expect(store().merges).toEqual({a: "c"});
  });

  it("отвергает целиком циклы, цепочки, повторы и недоступные цели", async () => {
    await store().addNew({id: "new", title: "Черновик"});
    await store().remove("deleted");
    await store().merge("old", "keep");
    writes.count = 0;
    for (const [id, survivorId] of [["a", "a"], ["b", "c"], ["c", "a"], ["a", "b"], ["d", "new"],
      ["new", "b"], ["d", "deleted"], ["d", "old"], ["keep", "z"]]) {
      await expect(store().mergeMany([{id: "a", survivorId: "b"}, {id, survivorId}])).rejects.toThrow();
    }
    await expect(store().remove("keep")).rejects.toThrow();
    expect(writes.count).toBe(0);
    expect(store().merges).toEqual({old: "keep"});
    await store().merge("fresh", "keep");
    expect(store().merges).toEqual({old: "keep", fresh: "keep"});
  });

  it("не применяет устаревший выбор и сохраняет новую цель при ответе на прошлую отправку", async () => {
    const before = store();
    await store().merge("a", "b");
    const sent = store();
    await expect(store().applyChanges({ removeIds: ["d"] }, before)).rejects.toThrow(/изменился/);
    await store().restore("a");
    await store().merge("a", "c");
    await store().clearPushed({mergedIds: ["a"]}, sent);
    expect(store().merges).toEqual({a: "c"});
    expect(store().deleted).toEqual([]);
  });
});

it("очистка переживает перезагрузку, отмена и отправка снимают только нужные отметки", async () => {
  await store().remove("ordinary");
  await store().applyChanges({cleanup: {a: "Первый", b: "Второй"}});
  await store().hydrate();
  expect(store().deleted).toEqual(["ordinary", "a", "b"]);
  expect(store().cleanup).toEqual({a: "Первый", b: "Второй"});
  await store().restore("a");
  expect(store().cleanup).toEqual({b: "Второй"});
  await store().clearPushed({deletedIds: ["b"]});
  expect(store().cleanup).toEqual({});
  expect(store().deleted).toEqual(["ordinary"]);
});

it("очистка не затрагивает новые, переименованные и объединяемые записи", async () => {
  await store().addNew({id: "local", title: "Новая"});
  await store().rename("rename", "Имя");
  await store().merge("a", "b");
  for (const id of ["local", "rename", "a", "b"]) {
    await expect(store().applyChanges({cleanup: {free: "Лавка", [id]: "Другая"}})).rejects.toThrow();
  }
  expect(store().deleted).toEqual([]);
  expect(store().cleanup).toEqual({});
});

it("создание цели и перенос всех записей неделимы, цель отдельно удалить нельзя", async () => {
  const newTarget = {id: "n", title: "Букеты"};
  const pairs = ["a","b"].map(id => ({id, survivorId:"n"}));
  await expect(store().applyChanges({pairs:[...pairs, {id:"n",survivorId:"n"}],newTarget})).rejects.toThrow();
  expect(writes.count).toBe(0);
  await store().applyChanges({pairs,newTarget});
  expect(writes.count).toBe(1);
  await store().hydrate();
  await expect(store().remove("n")).rejects.toThrow();
  await expect(store().removeManyNew(["n"])).rejects.toThrow();
  expect(store().created).toEqual([newTarget]);
  expect(store().merges).toEqual({a:"n",b:"n"});
});

it.each(["selectedMerchantId", "exactMerchantId"])("при отмене не оставляет тёзку вместо получателя по %s", async key => {
  const newTarget = {id: "n", title: "Букеты"};
  await store().applyChanges({pairs: [{id: "a", survivorId: "n"}], newTarget});
  disk.set("transactionEdits", {tx: {brand: newTarget.title}});
  disk.set("transactionEditBases", {tx: {brand: {[key]: "other"}}});
  await store().restore("a");
  await store().hydrate();
  expect(store().created).toEqual([]);
});

it.each([
  ["pendingTransactions", {tx: {merchant: "n"}}],
  ["deletedPayloads", {tx: {merchant: "n"}}],
  ["planActions", {plan: {kind: "edit", patch: {merchant: "n"}}}],
  ["transactionEdits", {tx: {brand: "Букеты"}}],
] as const)("отмена последнего переноса сохраняет цель со ссылкой из %s", async (key, data) => {
  const newTarget = {id: "n", title: "Букеты"};
  await store().applyChanges({pairs: [{id: "a", survivorId: "n"}], newTarget});
  disk.set(key, data);
  await store().restore("a");
  await store().hydrate();
  expect(store().merges).toEqual({});
  expect(store().created).toEqual([newTarget]);
});

it("защищает планы, активные даты и локальные правки до записи всей группы", async () => {
  disk.set("zenmoneyCache", {reminders:[{merchant:"a"}], reminderMarkers:[{merchant:"b",state:"planned"}]});
  disk.set("planActions", {local:{kind:"edit",patch:{merchant:"c"}}});
  for (const id of ["a","b","c"]) {
    await expect(store().remove(id)).rejects.toThrow("плане");
    await expect(store().mergeMany([{id:"free",survivorId:"main"},{id,survivorId:"main"}])).rejects.toThrow(/план/);
    await expect(store().applyChanges({cleanup:{[id]:"Кафе"}})).rejects.toThrow("плане");
  }
  expect(writes.count).toBe(0);
  await store().merge("free","a");
  expect(store().merges).toEqual({free:"a"});
});
