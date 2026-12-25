import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Хранилище в памяти вместо IndexedDB: здесь важно не что записано, а СКОЛЬКО
// раз — цена одной записи и есть предмет проверки.
const disk = vi.hoisted(() => new Map<string, unknown>());
// Считаем записи ПО КЛЮЧУ: рядом с картой правок пишется карта их
// происхождения (кто записал — правило или человек), и её запись не должна
// путаться со счётом самих правок.
const writes = vi.hoisted(() => ({ count: 0, byKey: new Map<string, number>() }));
vi.mock("../lib/db", () => ({
  loadJSON: async (key: string) => disk.get(key) ?? null,
  saveJSON: async (key: string, value: unknown) => {
    writes.count++;
    writes.byKey.set(key, (writes.byKey.get(key) ?? 0) + 1);
    disk.set(key, JSON.parse(JSON.stringify(value)));
  },
}));

import { tx } from "../test/fixtures";
import { setEditBaseSource, useEditsStore } from "./useEditsStore";

beforeEach(async () => {
  disk.clear();
  writes.count = 0;
  writes.byKey.clear();
  await useEditsStore.getState().clearAll();
  writes.count = 0;
  writes.byKey.clear();
});

describe("useEditsStore: подтверждение отправки", () => {
  const state = useEditsStore.getState;
  const original = tx({ id: "x", amount: 10, comment: "До отправки" });
  beforeEach(() => setEditBaseSource(() => () => original));
  afterEach(() => setEditBaseSource(() => () => undefined));

  it("смена привязки между тёзками в облаке требует нового выбора даже после разрешения конфликта", async () => {
    const first = { ...original, brand: "Кафе", originalMerchantId: "m1" };
    setEditBaseSource(() => () => first);
    await state().setEditEach({ x: { brand: "Лавка" } }, "user", "target");
    const other = { ...first, originalMerchantId: "m2" };
    await state().compareWithServer(() => other, true);
    const conflict = state().bases.x.conflict;
    expect(conflict?.fields).toContain("brand");
    await state().resolveConflict("x", "local", conflict!, state().edits.x);
    await state().hydrate();
    await state().compareWithServer(() => other, true);
    expect(state().bases.x.conflict).toBeUndefined();
    await state().compareWithServer(() => first, false);
    expect(state().bases.x.conflict?.fields).toContain("brand");
  });

  it.each(["Кафе", "Лавка"])("при ответе на отправку оставляет новый выбор ID для «%s»", async brand => {
    await state().setEditEach({ x: { brand: "Кафе" } }, "user", "m1");
    const sent = state();
    await state().setEditEach({ x: { brand } }, "user", "m2");
    await state().acknowledge(["x"], sent.edits, sent.bases);
    await state().hydrate();
    const server = { ...original, brand: "Кафе", originalMerchantId: "m1" };
    await state().compareWithServer(() => server, true);
    expect(state().edits.x).toEqual({ brand });
    expect(state().bases.x.brand?.selectedMerchantId).toBe("m2");
    expect(state().bases.x.conflict).toBeUndefined();
  });

  it("при совпадении имён проверяет ID и сохраняет выбор после разрешения конфликта", async () => {
    await state().setEditEach({x: {brand: "Кафе"}}, "user", "m2");
    const other = { ...original, brand: "Кафе", originalMerchantId: "other" };
    await state().compareWithServer(() => other, true);
    expect(state().edits.x).toEqual({brand: "Кафе"});
    const conflict = state().bases.x.conflict!;
    expect(conflict.cloud.brand).toBe("Кафе");
    await state().resolveConflict("x", "local", conflict, state().edits.x);
    await state().compareWithServer(() => other, true);
    expect(state().bases.x.brand?.selectedMerchantId).toBe("m2");
    expect(state().bases.x.conflict).toBeUndefined();
    await state().compareWithServer(() => ({...other, originalMerchantId: "m2"}), true);
    expect(state().edits).toEqual({});
  });

  it("после перезагрузки различает собственную отправку и следующую правку с телефона", async () => {
    await state().setEdit("x", { comment: "Первая", amount: 12 }, "rule");
    const sent = state().edits;
    await Promise.all([
      state().setEdit("x", { comment: "Вторая" }),
      state().acknowledge(["x"], sent),
    ]);
    await state().hydrate();
    const cloud = { ...original, amount: 12, comment: "Первая" };
    await state().compareWithServer(() => cloud, true);
    expect(state().edits.x).toEqual({ comment: "Вторая" });
    expect(state().origins.x).toBeUndefined();
    expect(state().bases.x.conflict).toBeUndefined();
    await state().compareWithServer(() => ({ ...cloud, comment: "Телефон" }), true);
    expect(state().bases.x.conflict?.cloud.comment).toBe("Телефон");
  });

  it("не меняет исходную версию поля, которое правили только после начала отправки", async () => {
    await state().setEdit("x", { comment: "Первая" });
    const sent = state().edits;
    await state().setEdit("x", { amount: 12 }, "rule");
    await state().acknowledge(["x"], sent);
    expect(state().origins.x).toEqual(["amount"]);
    expect(state().edits.x).toEqual({ amount: 12 });
    await state().compareWithServer(() => ({ ...original, amount: 14, comment: "Первая" }), true);
    expect(state().bases.x.conflict?.cloud.amount).toBe(14);
  });

  it("сохраняет связанные поля категории вместе и не возвращает отменённую правку", async () => {
    await state().setEditMany(["x", "y"], { category: "Еда", subcategory: "Кафе" });
    const sent = state().edits;
    await state().clearEdit("y");
    await state().setEdit("x", { subcategory: "Ресторан" });
    await state().acknowledge(["x", "y"], sent);
    expect(state().edits).toEqual({ x: { category: "Еда", subcategory: "Ресторан" } });
    expect(state().bases.x.subcategory?.base).toBe("Кафе");
  });
});

describe("useEditsStore: снятие правок пачкой", () => {
  it("оставляет более новую правку, которая ещё записывалась при подтверждении из облака", async () => {
    await useEditsStore.getState().setEditMany(["a", "b"], { comment: "Отправлено" });
    const snapshot = useEditsStore.getState().edits;
    await Promise.all([
      useEditsStore.getState().setEdit("b", { comment: "Новая правка" }),
      useEditsStore.getState().clearMany(["a", "b"], snapshot),
    ]);
    expect(useEditsStore.getState().edits).toEqual({ b: { comment: "Новая правка" } });
  });

  it("одна запись на диск и одно уведомление подписчиков вместо N", async () => {
    // Так очередь чистится после успешной отправки. Циклом по одной это
    // означало N полных копий карты, N записей и N перерисовок всего, что
    // подписано на правки: счётчика в шапке, ленты операций, окна изменений.
    // На массовом переименовании хэштега правок бывают сотни.
    const ids = Array.from({ length: 50 }, (_, i) => `t${i}`);
    await useEditsStore.getState().setEditMany(ids, { comment: "тег" });
    writes.count = 0;
    writes.byKey.clear();

    let notifications = 0;
    const unsub = useEditsStore.subscribe(() => notifications++);
    await useEditsStore.getState().clearMany(ids);
    unsub();

    expect(writes.byKey.get("transactionEdits")).toBe(1);
    expect(notifications).toBe(1);
    expect(useEditsStore.getState().edits).toEqual({});
  });

  it("после снятия всей пачки карта пуста ровно с первого уведомления", async () => {
    // От этого зависит автоотправка: подписка в App.tsx перевзводит
    // двухсекундный таймер на каждом непустом состоянии. Пока чистили по
    // одной, карта пустела лишь на последней итерации — и уже взведённый
    // таймер потом стрелял лишним пушем с полным fetchDiff.
    const ids = ["a", "b", "c"];
    await useEditsStore.getState().setEditMany(ids, { comment: "x" });

    const sizes: number[] = [];
    const unsub = useEditsStore.subscribe((s) =>
      sizes.push(Object.keys(s.edits).length)
    );
    await useEditsStore.getState().clearMany(ids);
    unsub();

    expect(sizes).toEqual([0]);
  });

  it("снимает только названные правки, остальные остаются в очереди", async () => {
    await useEditsStore.getState().setEditMany(["a", "b", "c"], { comment: "x" });
    await useEditsStore.getState().clearMany(["a", "c"]);
    expect(Object.keys(useEditsStore.getState().edits)).toEqual(["b"]);
  });

  it("пустой список ничего не пишет", async () => {
    await useEditsStore.getState().setEdit("a", { comment: "x" });
    writes.count = 0;
    await useEditsStore.getState().clearMany([]);
    expect(writes.count).toBe(0);
    expect(Object.keys(useEditsStore.getState().edits)).toEqual(["a"]);
  });
});

describe("useEditsStore: пересекающиеся вызовы в одной вкладке", () => {
  it("две правки сразу — обе на месте, в памяти и на диске", async () => {
    const s = useEditsStore.getState();
    await Promise.all([s.setEdit("a", { comment: "раз" }), s.setEdit("b", { comment: "два" })]);
    expect(useEditsStore.getState().edits).toEqual({ a: { comment: "раз" }, b: { comment: "два" } });
    expect(disk.get("transactionEdits")).toEqual({ a: { comment: "раз" }, b: { comment: "два" } });
  });

  it("правка во время чистки после отправки не теряется", async () => {
    await useEditsStore.getState().setEdit("a", { comment: "ушло" });
    const s = useEditsStore.getState();
    await Promise.all([s.clearMany(["a"]), s.setEdit("b", { comment: "новая" })]);
    expect(useEditsStore.getState().edits).toEqual({ b: { comment: "новая" } });
  });
});

describe("разрешение конфликтов", () => {
  const local = { comment: "Моя версия" };
  const remote = { comment: "В облаке" };
  const original = tx({ id: "x", comment: "Исходный", amount: 10 });
  const state = useEditsStore.getState;
  const check = (comment: string, settle = true) =>
    state().compareWithServer(() => ({ ...original, comment }), settle);

  afterEach(() => setEditBaseSource(() => () => undefined));
  beforeEach(async () => {
    setEditBaseSource(() => () => original);
    await state().setEdit("x", local);
    await check(original.comment, false);
    await check(remote.comment, false);
  });

  it("при удалении в облаке сохраняет исходную операцию и локальную правку до явного выбора", async () => {
    await state().compareWithServer(() => undefined, false);
    expect(state().bases.x.conflict?.deleted).toBeUndefined();
    await state().compareWithServer(() => undefined, false, new Set(["x"]));
    setEditBaseSource(() => () => undefined);
    await state().hydrate();
    await state().compareWithServer(() => undefined, true, new Set(["x"]));
    const conflict = state().bases.x.conflict!;
    expect(conflict.deleted).toEqual(original);
    expect(state().edits.x).toEqual(local);
    expect(await state().resolveConflict("x", "local", conflict, local)).toBe(false);
    expect(await state().resolveConflict("x", "cloud", conflict, local)).toBe(true);
    expect(state().edits).toEqual({});
  });

  it("переживает перезагрузку, синхронизацию, повторную отправку и возврат старого значения", async () => {
    await state().hydrate();
    for (const comment of [remote.comment, original.comment, local.comment]) {
      await check(comment);
      expect(state().bases.x.conflict?.cloud.comment).toBe(comment);
      expect(state().edits.x).toEqual(local);
    }
  });

  it("после выбора моей версии повторно защищает от более свежей облачной правки", async () => {
    expect(await state().resolveConflict("x", "local", state().bases.x.conflict!, local)).toBe(true);
    await check(remote.comment);
    expect(state().bases.x.conflict).toBeUndefined();
    expect(state().edits.x).toEqual(local);
    await check("С третьего устройства");
    expect(state().bases.x.conflict?.cloud.comment).toBe("С третьего устройства");
  });

  it("выбор облака сохраняет независимую правку и удаляет только спорное поле", async () => {
    await state().setEdit("x", { amount: 12 });
    await check(remote.comment);
    expect(await state().resolveConflict("x", "cloud", state().bases.x.conflict!, state().edits.x)).toBe(true);
    expect(state().edits.x).toEqual({ amount: 12 });
    expect(state().bases.x.conflict).toBeUndefined();
  });

  it("устаревшее сравнение не решает новый конфликт", async () => {
    const shown = state().bases.x.conflict!;
    await check("Ещё одна версия");
    expect(await state().resolveConflict("x", "cloud", shown, local)).toBe(false);
    expect(state().edits.x).toEqual(local);
  });
});
