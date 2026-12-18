import { describe, expect, it } from "vitest";
import { forgetBases, recordBases, compareEdit, pendingConflictIds } from "./editBases";
import { tx } from "../test/fixtures";

const T0 = 1_000_000;

describe("pendingConflictIds — очередь после синхронизации", () => {
  const held = { conflict: { fields: [], cloud: {} } };
  it("считает правки и удаления без повторов и устаревших оснований", () => {
    const edits = { a: { comment: "Здесь" }, b: { comment: "Тут" }, c: { comment: "Готово" } };
    const bases = { a: held, b: held, stale: held };
    expect(pendingConflictIds(edits, bases, { b: {}, d: {} }).sort()).toEqual(["a", "b", "d"]);
  });
  it("после отката не предупреждает повторно", () => {
    expect(pendingConflictIds({}, { a: held }, {})).toEqual([]);
  });
});

describe("recordBases — от какой версии сделана правка", () => {
  it("запоминает облачное значение и время по каждому полю", () => {
    const server = tx({ id: "a", comment: "Было", payee: "Магнит" });
    const b = recordBases({}, "a", { comment: "Стало" }, server, T0);
    expect(b).toEqual({ a: { comment: { base: "Было", at: T0 } } });
  });

  it("повторная правка поля сохраняет прежнюю версию, время — новое", () => {
    const server1 = tx({ id: "a", comment: "Было" });
    const b1 = recordBases({}, "a", { comment: "Раз" }, server1, T0);
    const server2 = tx({ id: "a", comment: "Другое" });
    const b2 = recordBases(b1, "a", { comment: "Два", payee: "X" }, server2, T0 + 5);
    expect(b2.a!.comment).toEqual({ base: "Было", at: T0 + 5 });
    expect(b2.a!.payee).toEqual({ base: server2.payee, at: T0 + 5 });
  });

  it("операции нет в данных (черновик) — версии нет", () => {
    expect(recordBases({}, "draft", { comment: "x" }, undefined, T0)).toEqual({});
  });

  it("forgetBases убирает операции и не трогает карту без них", () => {
    const b = recordBases({}, "a", { comment: "x" }, tx({ id: "a" }), T0);
    expect(forgetBases(b, ["a"])).toEqual({});
    expect(forgetBases(b, ["z"])).toBe(b);
  });
});

describe("compareEdit — конфликт версий", () => {
  const server0 = tx({ id: "a", comment: "Было", payee: "Магнит", category: "Еда", subcategory: "Хлеб", categoryFull: "Еда / Хлеб" });

  it("поле изменено в облаке — нужен выбор", () => {
    const edit = { comment: "Здесь" };
    const bases = recordBases({}, "a", edit, server0, T0).a;
    expect(compareEdit(edit, bases, { ...server0, comment: "С телефона" }).conflict?.fields).toEqual(["comment"]);
  });

  it("одинаковые значения не конфликтуют", () => {
    const edit = { comment: "Здесь" };
    const bases = recordBases({}, "a", edit, server0, T0).a;
    expect(compareEdit(edit, bases, { ...server0, comment: "Здесь" }).conflict).toBeUndefined();
  });

  it("поменяли другое поле — правка остаётся", () => {
    const edit = { comment: "Здесь" };
    const bases = recordBases({}, "a", edit, server0, T0).a;
    expect(compareEdit(edit, bases, { ...server0, payee: "Пятёрочка" }).conflict).toBeUndefined();
  });

  it("категория проверяется вместе с подкатегорией и полным путём", () => {
    const edit = { category: "Дом", subcategory: null, categoryFull: "Дом" };
    const bases = recordBases({}, "a", edit, server0, T0).a;
    const phone = { ...server0, category: "Кафе", subcategory: null, categoryFull: "Кафе" };
    expect(compareEdit(edit, bases, phone).conflict?.fields.sort()).toEqual(["category", "categoryFull", "subcategory"]);
  });

  it("пусто и null — одно и то же: пустой комментарий не считается изменением", () => {
    const s = tx({ id: "a", comment: "" });
    const edit = { comment: "Здесь" };
    const bases = recordBases({}, "a", edit, s, T0).a;
    expect(compareEdit(edit, bases, { ...s, comment: null as unknown as string }).conflict).toBeUndefined();
  });

  it("без базы нет доказательства конфликта", () => {
    expect(compareEdit({ comment: "Здесь" }, {}, { ...server0, comment: "С телефона" }).conflict).toBeUndefined();
  });
});

describe("связанные поля", () => {
  it("другая валюта требует проверки суммы", () => {
    const original = tx({ amount: 5, currency: "RUB" });
    const edit = { amount: 6 };
    const base = recordBases({}, "a", edit, original, T0).a;
    expect(compareEdit(edit, base, { ...original, currency: "USD" }).conflict?.fields).toContain("amount");
  });

  it("новая сумма не блокирует правку комментария", () => {
    const original = tx({ amount: 5, comment: "Исходный" });
    const edit = { comment: "Здесь" };
    const base = recordBases({}, "a", edit, original, T0).a;
    const result = compareEdit(edit, base, { ...original, amount: 9 });
    expect(result.conflict).toBeUndefined();
    expect(result.confirmed.size).toBe(0);
  });
});
