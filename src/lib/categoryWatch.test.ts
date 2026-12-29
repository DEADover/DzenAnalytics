import { describe, expect, it } from "vitest";
import type { Transaction } from "../types";
import { buildCategoryWatch, buildTagWatch, inWatched } from "./categoryWatch";

const tx = (
  date: string,
  category: string,
  amountBase: number,
  subcategory: string | null = null,
  kind: Transaction["kind"] = "expense"
) => ({ date, kind, amountBase, category, subcategory }) as Transaction;

describe("buildCategoryWatch", () => {
  const txs = [
    tx("2026-06-20", "Дом", 1),
    tx("2026-07-03", "Еда", 300, "Кафе"),
    tx("2026-07-25", "Еда", 700),
    tx("2026-08-04", "Еда", 100),
    tx("2026-09-02", "Еда", 200, "Кафе"),
    tx("2026-09-20", "Еда", 900),
    tx("2026-10-01", "Еда", 150, "Кафе"),
    tx("2026-10-02", "Еда", 20, "Кафе", "refund"),
    tx("2026-10-03", "Дом", 500),
    tx("2026-10-04", "Еда", 9000, null, "income"),
    tx("2026-10-05", "Еда", 60),
  ];

  it("идущий месяц сравнивается с такими же началами прошлых", () => {
    const w = buildCategoryWatch(txs, "Еда", null, "2026-10", 1, "2026-10-05");
    expect(w.nowAt).toBe(190);
    // Возврат — тоже операция статьи; доход в расходы не идёт.
    expect(w.count).toBe(3);
    expect(w.running).toBe(true);
    // Сентябрь, август, июль к пятому числу: 200, 100, 300.
    expect(w.avgMonths).toBe(3);
    expect(w.avgAt).toBeCloseTo(200);
    // Июнь — первый, неполный месяц истории: столбик есть, в среднее не идёт.
    expect(w.bars.map((b) => [b.ym, b.total])).toEqual([
      ["2026-06", 0],
      ["2026-07", 1000],
      ["2026-08", 100],
      ["2026-09", 1100],
      ["2026-10", 190],
    ]);
    expect(w.bars[w.bars.length - 1].current).toBe(true);
  });

  it("дневной график подкатегории учитывает возврат и нулевой месяц общей истории", () => {
    const w = buildCategoryWatch(txs, "Еда", "Кафе", "2026-10", 1, "2026-10-05");
    const { points } = w.pace;
    expect(points.slice(0, 6).map((p) => p.now)).toEqual([150, 130, 130, 130, 130, null]);
    expect(points[4].now).toBe(w.nowAt);
    expect(points[4].prev).toBe(200);
    expect(points[4].avg).toBeCloseTo((300 + 0 + 200) / 3);
    expect(points[4].avg).toBe(w.avgAt);
    expect(points[19].prev).toBe(200);
    expect(points[30].prev).toBeNull();
    expect(points[30].avg).toBeCloseTo(500 / 3);
  });

  it("сдвинутый отчётный месяц, доходы и будущие операции", () => {
    const w = buildCategoryWatch([
      tx("2026-06-25", "Дом", 1),
      tx("2026-09-11", "Работа", 500, null, "income"),
      tx("2026-10-11", "Работа", 240.05, null, "income"),
      tx("2026-10-12", "Работа", 100, null, "refund"),
      tx("2026-10-13", "Работа", 1000, null, "income"),
    ], "Работа", null, "2026-10", 11, "2026-10-12", "income");
    expect(w.pace.points[0]).toMatchObject({ date: "2026-10-11", now: 240.05, prev: 500 });
    expect(w.pace.points[1].avg).toBeCloseTo(500 / 3);
    expect(w.pace.points[1].now).toBe(240.05);
    expect(w.pace.points[2].now).toBeNull();
    expect(w.count).toBe(1);
    expect(w.bars.at(-1)?.total).toBe(240.05);
  });

  it("сумма двух месяцев округляется до копеек до деления, среднее сохраняет полкопейки", () => {
    const w = buildCategoryWatch([
      tx("2026-07-07", "Дом", 1),
      tx("2026-08-03", "Еда", 0.01),
      tx("2026-09-03", "Еда", 0.06),
      tx("2026-10-03", "Еда", 0.04),
    ], "Еда", null, "2026-10", 1, "2026-10-04");
    expect(w.avgAt).toBe(0.035);
    expect(w.pace.points[2].avg).toBe(0.035);
  });

  it("одинаковые суммы в разные дни и за один день совпадают в шапке, линиях и столбиках", () => {
    const w = buildCategoryWatch([
      tx("2026-08-01", "Дом", 1),
      ...[0.12, 0.95, 0.43].flatMap((amount, i) => [
        tx("2026-09-01", "Еда", amount),
        tx(`2026-10-0${i + 1}`, "Еда", amount),
      ]),
    ], "Еда", null, "2026-10", 1, "2026-10-03");
    expect(w.nowAt).toBe(1.5);
    expect(w.avgAt).toBe(1.5);
    expect(w.pace.points[2]).toMatchObject({ now: 1.5, prev: 1.5, avg: 1.5 });
    expect(w.bars.slice(-2).map(b => b.total)).toEqual([1.5, 1.5]);
  });

  it("дневная линия и месячный столбик одинаково суммируют операции с долями копейки", () => {
    const w = buildCategoryWatch([
      tx("2026-08-01", "Дом", 1),
      tx("2026-09-01", "Еда", 3),
      tx("2026-09-02", "Еда", 0.11),
      tx("2026-09-02", "Еда", 1.045),
    ], "Еда", null, "2026-10", 1, "2026-10-03");
    expect(w.pace.prevAt).toBe(4.16);
    expect(w.bars.at(-2)?.total).toBe(w.pace.prevAt);
  });

  it("мелкие покупки не теряются между крупным платежом и возвратом", () => {
    const w = buildCategoryWatch([
      tx("2026-09-01", "Еда", 1e12),
      ...Array.from({ length: 100 }, () => tx("2026-09-02", "Еда", 0.06)),
      tx("2026-09-03", "Еда", 1e12 + 6, null, "refund"),
    ], "Еда", null, "2026-10", 1, "2026-10-03");
    expect(w.pace.prevAt).toBe(0);
    expect(w.bars.at(-2)?.total).toBe(0);
  });

  it("в конце марта сравнивает с итогом единственного полного февраля", () => {
    const w = buildCategoryWatch([
      tx("2026-01-21", "Дом", 1),
      tx("2026-02-28", "Еда", 120),
      tx("2026-03-31", "Еда", 100),
    ], "Еда", null, "2026-03", 1, "2026-03-31");
    expect(w.avgMonths).toBe(1);
    expect(w.pace.points[30]).toMatchObject({ now: 100, prev: null, avg: 120 });
    expect(w.avgAt).toBe(120);
  });

  it("подкатегория считается отдельно от категории", () => {
    const w = buildCategoryWatch(txs, "Еда", "Кафе", "2026-10", 1, "2026-10-05");
    expect(w.nowAt).toBe(130);
    expect(w.avgAt).toBeCloseTo((200 + 0 + 300) / 3);
  });

  it("прошедший месяц берётся целиком", () => {
    const w = buildCategoryWatch(txs, "Еда", null, "2026-09", 1, "2026-10-05");
    expect(w.running).toBe(false);
    expect(w.nowAt).toBe(1100);
    expect(w.avgMonths).toBe(2);
    expect(w.avgAt).toBeCloseTo((100 + 1000) / 2);
  });

  it("без истории сравнивать не с чем", () => {
    const w = buildCategoryWatch([tx("2026-10-03", "Еда", 70)], "Еда", null, "2026-10", 1, "2026-10-05");
    expect(w.nowAt).toBe(70);
    expect(w.avgAt).toBeNull();
    expect(w.bars).toHaveLength(1);
  });

  it("inWatched: категория целиком или одна подкатегория", () => {
    expect(inWatched(tx("2026-10-01", "Еда", 1, "Кафе"), "Еда", null)).toBe(true);
    expect(inWatched(tx("2026-10-01", "Еда", 1, "Кафе"), "Еда", "Кафе")).toBe(true);
    expect(inWatched(tx("2026-10-01", "Еда", 1), "Еда", "Кафе")).toBe(false);
    expect(inWatched(tx("2026-10-01", "Дом", 1), "Еда", null)).toBe(false);
  });

  it("доходная категория считается по доходам, расходы и возвраты в неё не идут", () => {
    const w = buildCategoryWatch(txs, "Еда", null, "2026-10", 1, "2026-10-05", "income");
    expect(w.nowAt).toBe(9000);
    expect(w.count).toBe(1);
    expect(w.avgAt).toBe(0);
  });
});

describe("buildTagWatch", () => {
  const tagged = (date: string, kind: Transaction["kind"], amountBase: number, comment: string, extra: string[] = []) =>
    ({ date, kind, amountBase, comment, category: "Разное", extraCategories: extra }) as Transaction;
  const txs = [
    tagged("2026-08-03", "expense", 1, "начало истории"),
    tagged("2026-09-02", "expense", 400, "Билеты #отпуск"),
    tagged("2026-09-03", "income", 100, "Вернули за бронь #отпуск"),
    tagged("2026-10-01", "expense", 700, "Отель #отпуск"),
    tagged("2026-10-02", "refund", 50, "Возврат #отпуск"),
    tagged("2026-10-03", "income", 300, "Скинулись #отпуск"),
    tagged("2026-10-04", "expense", 999, "Без тега"),
    tagged("2026-10-04", "expense", 80, "", ["Отпуск"]),
  ];

  it("хэштег: расходы и доходы считаются врозь", () => {
    const w = buildTagWatch(txs, "отпуск", "hashtags", "2026-10", 1, "2026-10-05");
    expect(w.expense.pace.points.slice(0, 3).map((p) => p.now)).toEqual([700, 650, 650]);
    expect(w.income.pace.points.slice(0, 3).map((p) => p.now)).toEqual([0, 0, 300]);
    expect(w.expense.nowAt).toBe(650);
    expect(w.income.nowAt).toBe(300);
    expect(w.expense.avgAt).toBe(400);
    expect(w.income.avgAt).toBe(100);
    expect(w.expense.bars.map((b) => b.total)).toEqual([0, 400, 650]);
    expect(w.income.bars.map((b) => b.total)).toEqual([0, 100, 300]);
  });

  it("полный возврат не скрывает движение, перевод не добавляет доход", () => {
    const w = buildTagWatch([
      tagged("2026-10-01", "expense", 50, "#заказ"),
      tagged("2026-10-02", "refund", 50, "#заказ"),
      tagged("2026-10-03", "transfer", 100, "#заказ"),
    ], "заказ", "hashtags", "2026-10", 1, "2026-10-05");
    expect(w.expense.hasActivity).toBe(true);
    expect(w.income.hasActivity).toBe(false);
    expect(w.expense.pace.points[0]).toMatchObject({ now: 50, prev: null, avg: null });
    expect(w.expense.pace.points[1].now).toBe(0);
  });

  it("возврат частями обнуляет расходы тега без смены знака", () => {
    const { expense } = buildTagWatch([
      tagged("2026-08-01", "expense", 1, "начало истории"),
      tagged("2026-09-01", "expense", 10, "#заказ"),
      tagged("2026-10-01", "expense", 0.30, "#заказ"),
      tagged("2026-10-02", "refund", 0.10, "#заказ"),
      tagged("2026-10-03", "refund", 0.20, "#заказ"),
    ], "заказ", "hashtags", "2026-10", 1, "2026-10-05");
    expect(expense.pace.points.slice(0, 3).map(p => p.now)).toEqual([0.3, 0.2, 0]);
    expect(expense.nowAt).toBe(0);
    expect(expense.avgAt).toBe(10);
    expect(expense.hasActivity).toBe(true);
  });

  it("вторая категория как тег — свой режим", () => {
    const w = buildTagWatch(txs, "Отпуск", "categories", "2026-10", 1, "2026-10-05");
    expect(w.expense.pace.points[3].now).toBe(80);
    expect(w.expense.nowAt).toBe(80);
    expect(w.income.nowAt).toBe(0);
  });
});
