import { describe, it, expect } from "vitest";
import {
  buildBudgetYear,
  categoryPathKey,
  copyMonthPlans,
  rowIsLive,
  rowPlanEdits,
  yearDiff,
} from "./budgetYear";
import type { BudgetLine } from "./budgets";
import type { Transaction } from "../types";

let seq = 0;
function tx(p: Partial<Transaction>): Transaction {
  return {
    id: `t${++seq}`,
    date: "2026-01-15",
    amount: 0,
    amountBase: 0,
    currency: "RUB",
    kind: "expense",
    category: "Еда",
    subcategory: null,
    payee: "",
    comment: "",
    account: "Карта",
    ...(p as object),
  } as Transaction;
}

function line(p: Partial<BudgetLine>): BudgetLine {
  return {
    id: `l${++seq}`,
    category: "Еда",
    subcategory: null,
    kind: "expense",
    amount: 0,
    recurrence: "monthly",
    startMonth: "2026-01",
    endMonth: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...p,
  };
}

describe("yearDiff", () => {
  it("у расхода это остаток: план минус факт", () => {
    expect(yearDiff({ plan: 10_000, fact: 8000 }, "expense")).toBe(2000);
    expect(yearDiff({ plan: 10_000, fact: 12_000 }, "expense")).toBe(-2000);
  });

  it("у дохода наоборот: факт минус план", () => {
    // Перевыполнить план по доходу — хорошо, поэтому знак зеркальный.
    expect(yearDiff({ plan: 50_000, fact: 60_000 }, "income")).toBe(10_000);
    expect(yearDiff({ plan: 50_000, fact: 40_000 }, "income")).toBe(-10_000);
  });

  it("«больше нуля» в обоих разделах значит одно и то же — «хорошо»", () => {
    const goodExpense = yearDiff({ plan: 100, fact: 50 }, "expense");
    const goodIncome = yearDiff({ plan: 100, fact: 150 }, "income");
    expect(goodExpense).toBeGreaterThan(0);
    expect(goodIncome).toBeGreaterThan(0);
  });
});

describe("buildBudgetYear", () => {
  it("раскладывает план и факт по месяцам года", () => {
    const r = buildBudgetYear(
      [line({ amount: 10_000 })],
      [tx({ date: "2026-03-10", amountBase: 8000 })],
      2026
    );
    const g = r.expense.groups[0];
    expect(r.months).toHaveLength(12);
    expect(g.total.cells[2]).toEqual({ plan: 10_000, fact: 8000 });
    expect(g.total.cells[3]).toEqual({ plan: 10_000, fact: 0 });
    expect(g.total.plan).toBe(120_000);
    expect(g.total.fact).toBe(8000);
  });

  it("месяцы вне окна строки плана не получают", () => {
    const r = buildBudgetYear(
      [line({ amount: 10_000, startMonth: "2026-06", endMonth: "2026-07" })],
      [],
      2026
    );
    const cells = r.expense.groups[0].total.cells;
    expect(cells.map((c) => c.plan)).toEqual([0, 0, 0, 0, 0, 10_000, 10_000, 0, 0, 0, 0, 0]);
  });

  it("операции соседних лет не попадают", () => {
    const r = buildBudgetYear(
      [],
      [
        tx({ date: "2025-12-31", amountBase: 5000 }),
        tx({ date: "2027-01-01", amountBase: 5000 }),
        tx({ date: "2026-01-01", amountBase: 1000 }),
      ],
      2026
    );
    expect(r.expense.fact).toBe(1000);
  });

  it("свод категории = родитель + подкатегории", () => {
    const r = buildBudgetYear(
      [
        line({ amount: 10_000 }),
        line({ subcategory: "Кафе", amount: 5000 }),
      ],
      [
        tx({ date: "2026-02-10", amountBase: 9000 }),
        tx({ date: "2026-02-11", amountBase: 4000, subcategory: "Кафе" }),
      ],
      2026
    );
    const g = r.expense.groups[0];
    expect(g.parent.cells[1]).toEqual({ plan: 10_000, fact: 9000 });
    expect(g.subs).toHaveLength(1);
    expect(g.total.cells[1]).toEqual({ plan: 15_000, fact: 13_000 });
  });

  it("статья без плана, но с тратами, в отчёт попадает", () => {
    // Годовой отчёт, где потраченного не видно, отчётом не является.
    const r = buildBudgetYear([], [tx({ date: "2026-05-01", amountBase: 3000, category: "Дом" })], 2026);
    expect(r.expense.groups.map((g) => g.category)).toEqual(["Дом"]);
    expect(r.expense.fact).toBe(3000);
  });

  it("статья без плана и без трат за год выпадает", () => {
    const r = buildBudgetYear(
      [line({ category: "Дом", amount: 0, overrides: { "2025-05": 1000 } })],
      [],
      2026
    );
    expect(r.expense.groups).toEqual([]);
  });

  it("переводы и «Без категории» не считаются", () => {
    const r = buildBudgetYear(
      [],
      [
        tx({ date: "2026-04-01", amountBase: 50_000, kind: "transfer" }),
        tx({ date: "2026-04-02", amountBase: 700, category: "Без категории" }),
      ],
      2026
    );
    expect(r.expense.groups).toEqual([]);
    expect(r.expense.fact).toBe(0);
  });

  it("возвраты уменьшают факт месяца", () => {
    const r = buildBudgetYear(
      [],
      [
        tx({ date: "2026-04-01", amountBase: 5000 }),
        tx({ date: "2026-04-02", amountBase: 2000, kind: "refund" }),
      ],
      2026
    );
    expect(r.expense.totals[3].fact).toBe(3000);
  });

  it("дельта считается помесячно по плану и по факту", () => {
    const r = buildBudgetYear(
      [line({ amount: 10_000 }), line({ category: "Зарплата", kind: "income", amount: 50_000 })],
      [
        tx({ date: "2026-01-10", amountBase: 12_000 }),
        tx({ date: "2026-01-11", amountBase: 60_000, kind: "income", category: "Зарплата" }),
      ],
      2026
    );
    expect(r.delta[0]).toEqual({ plan: 40_000, fact: 48_000 });
    expect(r.delta[1]).toEqual({ plan: 40_000, fact: 0 });
  });

  it("по умолчанию категории идут по алфавиту", () => {
    // Порядок по названию — тот, к которому привыкли по справочнику категорий:
    // у статьи всегда одно место, и её находят глазами, а не пересчитывают
    // заново после каждой траты (issue #68).
    const r = buildBudgetYear(
      [],
      [
        tx({ date: "2026-01-10", amountBase: 1000, category: "Еда" }),
        tx({ date: "2026-01-10", amountBase: 9000, category: "Дом" }),
      ],
      2026
    );
    expect(r.expense.groups.map((g) => g.category)).toEqual(["Дом", "Еда"]);
  });

  it("порядок «по сумме» ставит крупные статьи наверх", () => {
    const txs = [
      tx({ date: "2026-01-10", amountBase: 9000, category: "Еда" }),
      tx({ date: "2026-01-10", amountBase: 1000, category: "Дом" }),
    ];
    expect(
      buildBudgetYear([], txs, 2026, undefined, "amount").expense.groups.map((g) => g.category)
    ).toEqual(["Еда", "Дом"]);
    expect(
      buildBudgetYear([], txs, 2026, undefined, "alpha").expense.groups.map((g) => g.category)
    ).toEqual(["Дом", "Еда"]);
  });

  it("подкатегории идут тем же порядком, что и категории", () => {
    const txs = [
      tx({ date: "2026-01-10", amountBase: 1000, category: "Еда", subcategory: "Кафе" }),
      tx({ date: "2026-01-11", amountBase: 9000, category: "Еда", subcategory: "Аптека" }),
    ];
    const subs = (o: "alpha" | "amount") =>
      buildBudgetYear([], txs, 2026, undefined, o).expense.groups[0].subs.map(
        (s) => s.subcategory
      );
    expect(subs("alpha")).toEqual(["Аптека", "Кафе"]);
    expect(subs("amount")).toEqual(["Аптека", "Кафе"]); // 9000 > 1000
    const swapped = [
      tx({ date: "2026-01-10", amountBase: 9000, category: "Еда", subcategory: "Кафе" }),
      tx({ date: "2026-01-11", amountBase: 1000, category: "Еда", subcategory: "Аптека" }),
    ];
    expect(
      buildBudgetYear([], swapped, 2026, undefined, "amount").expense.groups[0].subs.map(
        (s) => s.subcategory
      )
    ).toEqual(["Кафе", "Аптека"]);
  });

  it("залоченный план категории уже включает подкатегории", () => {
    // «Животные 36 000» с замком в Дзен-мани — это ВСЯ категория: планы «Кота»
    // и «Собаки» внутри неё, и складывать их второй раз нельзя.
    const r = buildBudgetYear(
      [
        line({ category: "Животные", amount: 0, overrides: { "2026-08": 36_000 }, locks: { "2026-08": true } }),
        line({ category: "Животные", subcategory: "Кот", amount: 0, overrides: { "2026-08": 10_000 } }),
        line({ category: "Животные", subcategory: "Собака", amount: 0, overrides: { "2026-08": 25_000 } }),
      ],
      [
        tx({ date: "2026-08-05", amountBase: 4151, category: "Животные", subcategory: "Кот" }),
        tx({ date: "2026-08-06", amountBase: 7632, category: "Животные", subcategory: "Собака" }),
      ],
      2026
    );
    const g = r.expense.groups.find((x) => x.category === "Животные")!;
    expect(g.total.cells[7].plan).toBe(36_000);
    // Факт по-прежнему складывается: он про деньги, а не про замок.
    expect(g.total.cells[7].fact).toBe(11_783);
    expect(r.expense.totals[7].plan).toBe(36_000);
  });

  it("без замка план категории — своё плюс подкатегории", () => {
    const r = buildBudgetYear(
      [
        line({ category: "Еда дома", amount: 0, overrides: { "2026-08": 50_000 } }),
        line({ category: "Еда дома", subcategory: "Алкоголь", amount: 0, overrides: { "2026-08": 5000 } }),
      ],
      [],
      2026
    );
    const g = r.expense.groups.find((x) => x.category === "Еда дома")!;
    expect(g.total.cells[7].plan).toBe(55_000);
  });

  it("замок действует помесячно", () => {
    // В августе замок есть, в сентябре — нет: сентябрь снова складывается.
    const r = buildBudgetYear(
      [
        line({
          category: "Животные",
          amount: 0,
          overrides: { "2026-08": 36_000, "2026-09": 36_000 },
          locks: { "2026-08": true },
        }),
        line({ category: "Животные", subcategory: "Кот", amount: 0, overrides: { "2026-08": 10_000, "2026-09": 10_000 } }),
      ],
      [],
      2026
    );
    const g = r.expense.groups.find((x) => x.category === "Животные")!;
    expect(g.total.cells[7].plan).toBe(36_000);
    expect(g.total.cells[8].plan).toBe(46_000);
  });

  it("назначенная операция даёт план статье, у которой своего плана нет", () => {
    // Оплата назначена на 20-е, сумма известна — статья должна быть видна в
    // своде до самого списания, а не появляться задним числом.
    const r = buildBudgetYear([], [], 2026, undefined, "alpha", [
      { kind: "expense", category: "Дети", subcategory: "Садик", ym: "2026-09", amount: 12_000, ahead: 12_000, aheadOps: [] },
    ]);
    const g = r.expense.groups.find((x) => x.category === "Дети")!;
    expect(g.total.cells[8].plan).toBe(12_000); // сентябрь
    expect(g.total.cells[8].fact).toBe(0);
    expect(g.subs[0].subcategory).toBe("Садик");
    expect(r.expense.totals[8].plan).toBe(12_000);
    // Назначенная операция подстатьи отмечается и в своде категории.
    expect(g.total.scheduled).toBe(true);
  });

  it("свой план назначенной операцией не удваивается", () => {
    // Дзен-мани прибавляет запланированные операции к плану сам — если план
    // есть, второй раз их считать нельзя.
    const r = buildBudgetYear(
      [line({ category: "Дети", kind: "expense", amount: 20_000 })],
      [],
      2026,
      undefined,
      "alpha",
      [{ kind: "expense", category: "Дети", subcategory: null, ym: "2026-09", amount: 12_000, ahead: 12_000, aheadOps: [] }]
    );
    const g = r.expense.groups.find((x) => x.category === "Дети")!;
    expect(g.total.cells[8].plan).toBe(20_000);
    expect(g.total.scheduled).toBe(true);
  });

  it("периметр счетов отсекает чужие операции, а перевод наружу становится статьёй", () => {
    const txs = [
      tx({ date: "2026-03-01", amountBase: 1000, account: "Карта" }),
      tx({ date: "2026-03-02", amountBase: 5000, account: "Наличные" }),
      tx({
        date: "2026-03-03",
        kind: "transfer",
        category: "Переводы",
        account: "Карта",
        outcomeAccount: "Карта",
        incomeAccount: "Накопительный",
        amountBase: 30_000,
      }),
    ];
    const scope = { accounts: new Set(["Карта"]), perimeterTransfers: true };
    const r = buildBudgetYear([], txs, 2026, scope);
    expect(r.expense.groups.map((g) => [g.category, g.total.fact])).toEqual([
      ["Еда", 1000],
      ["Переводы", 30_000],
    ]);
  });

  it("#178: названия разных счетов не нормализуются как теги и сохраняют оба плана", () => {
    const scope = { accounts: new Set(["Карта"]), perimeterTransfers: true };
    const plans = ["Мой вклад", "Мой  вклад"].map((subcategory, i) => ({
      kind: "expense" as const, category: "Переводы", subcategory, transfer: true,
      ym: "2026-01", amount: (i + 1) * 1000, ahead: 0, aheadOps: [],
    }));
    const report = buildBudgetYear([], [], 2026, scope, "alpha", plans);
    expect(report.expense.planAll).toBe(3000);
    expect(report.expense.groups[0].subs).toHaveLength(2);
  });

  it("#178: у статьи «Переводы / Вклад» и перевода на вклад разные строки, итоги и ключи", () => {
    const scope = { accounts: new Set(["Карта"]), perimeterTransfers: true };
    const path = { category: "Переводы", subcategory: "Вклад" };
    const report = buildBudgetYear(
      [line({ ...path, amount: 200, recurrence: "once" })],
      [
        tx({ kind: "transfer", outcomeAccount: "Карта", incomeAccount: "Вклад", amountBase: 950 }),
        tx({ ...path, amountBase: 150 }),
      ],
      2026, scope, "amount",
      [{ ...path, kind: "expense", transfer: true, ym: "2026-01", amount: 1000, ahead: 0, aheadOps: [] }]
    );
    const { groups, totals, totalsAll } = report.expense;
    expect(groups.map(g => g.category)).toEqual(["Переводы", "Переводы"]);
    expect(groups.map(g => !!g.transfer)).toEqual([false, true]);
    expect(new Set(groups.flatMap(g => [g.parent.key, g.subs[0].key, g.total.key])).size).toBe(6);
    expect(totals[0]).toEqual({ plan: 200, fact: 150 });
    expect(totalsAll[0]).toEqual({ plan: 1200, fact: 1100 });
    expect(rowPlanEdits([report], groups[1], groups[1].total, 500, ["2026-01"])).toEqual([]);
  });

  it("переводы идут последней строкой, а не по величине суммы", () => {
    // Это не статья расходов в ряду прочих, а оборот по счетам: место ему в
    // конце списка, каким бы ни был порядок остальных (issue #68).
    const scope = { accounts: new Set<string>(), perimeterTransfers: true };
    const r = buildBudgetYear(
      [],
      [
        tx({ date: "2026-01-10", amountBase: 900_000, category: "Дом" }),
        tx({ date: "2026-01-11", amountBase: 500_000, category: "Еда" }),
        tx({
          date: "2026-01-12",
          kind: "transfer",
          category: "Переводы",
          account: "Карта",
          outcomeAccount: "Карта",
          incomeAccount: "Накопительный",
          amountBase: 100,
        }),
      ],
      2026,
      scope,
      "amount"
    );
    // Сумма перевода — самая маленькая, но дело не в ней: даже с порядком «по
    // сумме» переводы стоят в конце.
    expect(r.expense.groups.map((g) => g.category)).toEqual(["Дом", "Еда", "Переводы"]);
    expect(r.income.groups.map((g) => g.category)).toEqual(["Переводы"]);
    // Остальные — по убыванию факта.
    expect(r.expense.groups[0].total.fact).toBeGreaterThan(r.expense.groups[1].total.fact);
  });

  it("перевод внутри бюджета виден и в расходах, и в доходах", () => {
    const scope = { accounts: new Set<string>(), perimeterTransfers: true };
    const r = buildBudgetYear(
      [],
      [
        tx({
          date: "2026-03-03",
          kind: "transfer",
          category: "Переводы",
          account: "Карта",
          outcomeAccount: "Карта",
          incomeAccount: "Накопительный",
          amountBase: 200,
        }),
      ],
      2026,
      scope
    );
    expect(r.expense.groups.map((g) => [g.category, g.total.fact])).toEqual([["Переводы", 200]]);
    expect(r.income.groups.map((g) => [g.category, g.total.fact])).toEqual([["Переводы", 200]]);
    // Подкатегория — счёт на той стороне: видно, куда ушло и откуда пришло.
    expect(r.expense.groups[0].parent.subcategory).toBeNull();
    expect(r.expense.groups[0].subs[0].subcategory).toBe("Накопительный");
    expect(r.income.groups[0].subs[0].subcategory).toBe("Карта");
  });

  it("итог считается дважды: без переводов и вместе с ними", () => {
    const scope = { accounts: new Set<string>(), perimeterTransfers: true };
    const r = buildBudgetYear(
      [],
      [
        tx({ date: "2026-03-01", amountBase: 5000 }),
        tx({
          date: "2026-03-03",
          kind: "transfer",
          category: "Переводы",
          account: "Карта",
          outcomeAccount: "Карта",
          incomeAccount: "Накопительный",
          amountBase: 200,
        }),
      ],
      2026,
      scope
    );
    // «Сколько потрачено» и «сколько прошло по счетам» — разные вопросы.
    expect(r.expense.fact).toBe(5000);
    expect(r.expense.factAll).toBe(5200);
    expect(r.expense.totals[2].fact).toBe(5000);
    expect(r.expense.totalsAll[2].fact).toBe(5200);
    // Статья «Перевод» помечена — по ней и делится итог.
    expect(r.expense.groups.find((g) => g.category === "Переводы")?.transfer).toBe(true);
    expect(r.expense.groups.find((g) => g.category === "Еда")?.transfer).toBeUndefined();
  });

  it("перевод внутри бюджета не двигает разницу", () => {
    const scope = { accounts: new Set<string>(), perimeterTransfers: true };
    const transfer = tx({
      date: "2026-03-03",
      kind: "transfer",
      category: "Переводы",
      account: "Карта",
      outcomeAccount: "Карта",
      incomeAccount: "Накопительный",
      amountBase: 200,
    });
    const without = buildBudgetYear([], [tx({ date: "2026-03-01", amountBase: 5000 })], 2026, scope);
    const withTr = buildBudgetYear(
      [],
      [tx({ date: "2026-03-01", amountBase: 5000 }), transfer],
      2026,
      scope
    );
    // Обе ноги гасят друг друга — иначе «Разница» врала бы на каждый перевод.
    expect(withTr.delta[2].fact).toBe(without.delta[2].fact);
  });

  it("перевод наружу разницу двигает — деньги действительно ушли", () => {
    const scope = { accounts: new Set(["Карта"]), perimeterTransfers: true };
    const r = buildBudgetYear(
      [],
      [
        tx({
          date: "2026-03-03",
          kind: "transfer",
          category: "Переводы",
          account: "Карта",
          outcomeAccount: "Карта",
          incomeAccount: "Чужой",
          amountBase: 200,
        }),
      ],
      2026,
      scope
    );
    expect(r.delta[2].fact).toBe(-200);
  });

  it("без настройки оба итога совпадают", () => {
    const r = buildBudgetYear([], [tx({ date: "2026-01-10", amountBase: 1000 })], 2026);
    expect(r.expense.fact).toBe(r.expense.factAll);
    expect(r.expense.totals).toEqual(r.expense.totalsAll);
  });

  it("доходы и расходы под одним тегом идут в разные разделы", () => {
    const r = buildBudgetYear(
      [],
      [
        tx({ date: "2026-01-10", amountBase: 1000, category: "Банки" }),
        tx({ date: "2026-01-11", amountBase: 1500, category: "Банки", kind: "income" }),
      ],
      2026
    );
    expect(r.expense.fact).toBe(1000);
    expect(r.income.fact).toBe(1500);
  });
});

describe("свод — невидимая разница в имени статьи", () => {
  it("хвостовой пробел в названии не разводит статью на две строки", () => {
    // Так выглядели жалобы на «задвоения»: в плане статья записана с пробелом
    // на конце, в операциях — без него, и в своде появлялись две одинаковых с
    // виду строки, а итог категории складывался из обеих.
    const lines: BudgetLine[] = [
      {
        id: "l1",
        category: "Банк",
        subcategory: "Cash back ",
        kind: "income",
        amount: 0,
        recurrence: "monthly",
        startMonth: "2026-01",
        endMonth: null,
        overrides: { "2026-08": 4000 },
        createdAt: "",
      },
    ];
    const txs = [
      {
        id: "t1",
        date: "2026-08-05",
        amount: 1000,
        amountBase: 1000,
        currency: "RUB",
        kind: "income",
        account: "Сбер",
        incomeAccount: "Сбер",
        category: "Банк",
        subcategory: "Cash back",
        categoryFull: "Банк / Cash back",
      },
    ] as unknown as Transaction[];

    const report = buildBudgetYear(lines, txs, 2026);
    const bank = report.income.groups.find((g) => g.category === "Банк")!;
    expect(bank.subs).toHaveLength(1);
    expect(bank.subs[0].cells[7]).toEqual({ plan: 4000, fact: 1000 });
  });
});

describe("статьи переименованных категорий (#77)", () => {
  const live = (...paths: [string, string | null][]) =>
    new Set(paths.map(([c, s]) => categoryPathKey(c, s)));
  const names = (report: ReturnType<typeof buildBudgetYear>) =>
    [...report.expense.groups, ...report.income.groups].map((g) => g.category);

  it("КЛЮЧЕВОЕ: статья с планом, но с именем, которого больше нет, из отчёта уходит", () => {
    // Категорию переименовали в Дзен-мани: факт уехал на новое имя, а строка
    // со старым осталась с планом — и висела в отчёте с нулём.
    const report = buildBudgetYear(
      [line({ category: "Еда", overrides: { "2026-01": 10_000 } })],
      [],
      2026,
      undefined,
      undefined,
      [],
      live(["Питание", null])
    );
    expect(names(report)).not.toContain("Еда");
  });

  it("КЛЮЧЕВОЕ: живая статья с планом и без трат остаётся", () => {
    // В этом весь смысл плана: показать, что деньги заложены, а не потрачены.
    const report = buildBudgetYear(
      [line({ category: "Еда", overrides: { "2026-01": 10_000 } })],
      [],
      2026,
      undefined,
      undefined,
      [],
      live(["Еда", null])
    );
    expect(names(report)).toContain("Еда");
  });

  it("история удалённой категории с тратами остаётся", () => {
    // Из прошлого статьи не вычёркивают: деньги были потрачены.
    const report = buildBudgetYear(
      [],
      [tx({ category: "Хобби", amountBase: 500 })],
      2026,
      undefined,
      undefined,
      [],
      live(["Еда", null])
    );
    expect(names(report)).toContain("Хобби");
  });

  it("без справочника (режим CSV) не отсеиваем ничего", () => {
    const report = buildBudgetYear(
      [line({ category: "Еда", overrides: { "2026-01": 10_000 } })],
      [],
      2026
    );
    expect(names(report)).toContain("Еда");
  });

  it("подстатья переименованного родителя тоже уходит", () => {
    const report = buildBudgetYear(
      [line({ category: "Еда", subcategory: "Кафе", overrides: { "2026-01": 3000 } })],
      [],
      2026,
      undefined,
      undefined,
      [],
      live(["Питание", null], ["Питание", "Кафе"])
    );
    expect(names(report)).not.toContain("Еда");
  });
});

describe("статья с назначенной операцией", () => {
  const planned = (over: Record<string, unknown> = {}) => ({
    kind: "expense" as const,
    category: "Госуслуги",
    subcategory: "Налог на имущество",
    ym: "2026-10",
    amount: 3000,
    ahead: 3000,
    aheadOps: [],
    ...over,
  });

  it("КЛЮЧЕВОЕ: подстатья, у которой только назначенная оплата, видна наравне с категорией", () => {
    // Жалоба пользователя: «статья не вывелась с суммой, но в общем итоге
    // есть». Подкатегории отбирались только по факту, а назначенная оплата
    // фактом ещё не стала — строка исчезала, хотя её сумма входила в план
    // категории.
    const report = buildBudgetYear([], [], 2026, undefined, undefined, [planned()]);
    const group = report.expense.groups.find((g) => g.category === "Госуслуги")!;
    const sub = group.subs.find((s) => s.subcategory === "Налог на имущество")!;
    expect(sub.plan).toBe(3000);
    expect(sub.scheduled).toBe(true);
    expect(rowIsLive(sub)).toBe(true);
    // И сама категория тоже: иначе строку негде было бы раскрыть.
    expect(rowIsLive(group.total)).toBe(true);
  });

  it("при нулевой сумме назначенной операции сохраняются подстатья и категория", () => {
    const report = buildBudgetYear([], [], 2026, undefined, undefined, [
      planned({ amount: 0, ahead: 0 }),
    ]);
    const group = report.expense.groups[0];
    expect(rowIsLive(group.total)).toBe(true);
    expect(group.subs.filter(rowIsLive)).toHaveLength(1);
  });

  it("сумма назначенной операции входит в план категории", () => {
    const report = buildBudgetYear(
      [],
      [],
      2026,
      undefined,
      undefined,
      [planned(), planned({ subcategory: "Налог самозанятого", amount: 2920, ahead: 2920 })]
    );
    const group = report.expense.groups.find((g) => g.category === "Госуслуги")!;
    expect(group.total.plan).toBe(5920);
    expect(group.subs.map((s) => s.subcategory).sort()).toEqual([
      "Налог на имущество",
      "Налог самозанятого",
    ]);
  });
});

describe("rowIsLive — одно правило для категорий и подкатегорий", () => {
  it("для показа достаточно плана, факта или назначенной операции", () => {
    expect(rowIsLive({ plan: 0, fact: 0 })).toBe(false);
    expect(rowIsLive({ plan: 0, fact: 0, scheduled: true })).toBe(true);
    expect(rowIsLive({ plan: 0, fact: 500 })).toBe(true);
    expect(rowIsLive({ plan: 500, fact: 500 })).toBe(true);
  });

  it.each([1, -1])("для плана и факта порог равен половине копейки (знак %i)", (sign) => {
    expect(rowIsLive({ plan: sign * 0.004, fact: sign * 0.004 })).toBe(false);
    expect(rowIsLive({ plan: sign * 0.005, fact: 0 })).toBe(true);
    expect(rowIsLive({ plan: 0, fact: sign * 0.005 })).toBe(true);
  });

  it("план без факта оставляет видимыми подстатью и её категорию (#168)", () => {
    const report = buildBudgetYear(
      [line({ subcategory: "Кафе", overrides: { "2026-12": 500 } })], [], 2026
    );
    const group = report.expense.groups[0];
    expect(rowIsLive(group.total)).toBe(true);
    expect(rowIsLive(group.subs[0])).toBe(true);
  });

  it("в «Инвестициях» видны все слагаемые плана, даже если факт есть только у «Прочего» (#168)", () => {
    const investment = { category: "Инвестиции", kind: "income" as const };
    const plans = { Дивиденды: 12000, Купоны: 3000, Погашение: 5000 };
    const report = buildBudgetYear(
      Object.entries(plans).map(([subcategory, amount]) =>
        line({ ...investment, subcategory, overrides: { "2026-12": amount } })
      ),
      [tx({ ...investment, subcategory: "Прочее", date: "2026-12-05", amountBase: 500 })],
      2026
    );
    const group = report.income.groups[0];
    const visible = group.subs.filter(rowIsLive);
    expect(visible.map((row) => row.subcategory).sort()).toEqual([
      "Дивиденды", "Купоны", "Погашение", "Прочее",
    ]);
    expect(visible.reduce((sum, row) => sum + row.cells[11].plan, 0)).toBe(20000);
    expect(group.total.cells[11]).toEqual({ plan: 20000, fact: 500 });
    expect(report.income.totals[11]).toEqual(group.total.cells[11]);
  });
});

/**
 * Годовой свод считает факт по ОТЧЁТНЫМ месяцам.
 *
 * Названия колонок («Сентябрь») и ключи месяцев остаются календарными — так их
 * нумерует и сам Дзен-мани, — а вот операции раскладываются по периодам: с
 * первым днём 15 колонка «Сентябрь» это 15.09–14.10.
 */
describe("buildBudgetYear: отчётный месяц", () => {
  const txs = [
    tx({ date: "2026-09-10", amountBase: 1000 }),
    tx({ date: "2026-09-18", amountBase: 2000 }),
    tx({ date: "2026-10-05", amountBase: 4000 }),
  ];
  const factsOf = (day: number) => {
    const r = buildBudgetYear([], txs, 2026, undefined, "alpha", [], undefined, day);
    return r.expense.groups[0].total.cells.map((c) => c.fact);
  };

  it("при первом дне 15 трата 10.09 уходит в «Август», а 05.10 — в «Сентябрь»", () => {
    const cells = factsOf(15);
    expect(cells[7]).toBe(1000); // август: 15.08–14.09
    expect(cells[8]).toBe(6000); // сентябрь: 15.09–14.10
    expect(cells[9]).toBe(0); // октябрь: 15.10–14.11
  });

  it("при первом дне 1 всё по-старому — календарные месяцы", () => {
    const cells = factsOf(1);
    expect(cells[7]).toBe(0);
    expect(cells[8]).toBe(3000);
    expect(cells[9]).toBe(4000);
  });

  it("январь следующего года до первого дня попадает в декабрь этого", () => {
    const r = buildBudgetYear(
      [],
      [tx({ date: "2027-01-05", amountBase: 700 })],
      2026,
      undefined,
      "alpha",
      [],
      undefined,
      15
    );
    // Период «2026-12» идёт с 15.12.2026 по 14.01.2027.
    expect(r.expense.groups[0].total.cells[11].fact).toBe(700);
  });
});

describe("правка плана в режиме «Год» (#106)", () => {
  const year = (lines: BudgetLine[]) => buildBudgetYear(lines, [], 2026);
  const food = (lines: BudgetLine[]) => year(lines).expense.groups.find((g) => g.category === "Еда")!;

  it("строка подкатегории правит свой план в каждом выбранном месяце", () => {
    const report = year([line({ subcategory: "Кафе", amount: 5000 })]);
    const group = report.expense.groups[0];
    const edits = rowPlanEdits([report], group, group.subs[0], 7000, ["2026-10", "2026-11", "2026-12"]);
    expect(edits.map((e) => [e.subcategory, e.ym, e.amount])).toEqual([
      ["Кафе", "2026-10", 7000],
      ["Кафе", "2026-11", 7000],
      ["Кафе", "2026-12", 7000],
    ]);
  });

  it("у категории введённое — это итог строки: план подкатегорий вычитается помесячно", () => {
    const lines = [
      line({ amount: 20_000 }),
      line({ subcategory: "Кафе", amount: 0, overrides: { "2026-10": 5000, "2026-11": 8000 } }),
    ];
    const report = year(lines);
    const group = food(lines);
    const edits = rowPlanEdits([report], group, group.total, 30_000, ["2026-10", "2026-11", "2026-12"]);
    expect(edits.map((e) => [e.subcategory, e.ym, e.amount])).toEqual([
      [null, "2026-10", 25_000],
      [null, "2026-11", 22_000],
      [null, "2026-12", 30_000],
    ]);
  });

  it("в месяце с замком подкатегории уже внутри плана категории — ничего не вычитается", () => {
    const lines = [
      line({ amount: 0, overrides: { "2026-10": 36_000 }, locks: { "2026-10": true } }),
      line({ subcategory: "Кафе", amount: 0, overrides: { "2026-10": 10_000 } }),
    ];
    const report = year(lines);
    const group = food(lines);
    expect(rowPlanEdits([report], group, group.total, 40_000, ["2026-10"])[0].amount).toBe(40_000);
  });

  it("свой план не уходит в минус, если подкатегории дают больше введённого", () => {
    const lines = [line({ amount: 0 }), line({ subcategory: "Кафе", amount: 8000 })];
    const report = year(lines);
    const group = food(lines);
    expect(rowPlanEdits([report], group, group.total, 5000, ["2026-10"])[0].amount).toBe(0);
  });

  it("копия категории учитывает планы подкатегорий в целевых месяцах следующего года", () => {
    const lines = [
      line({ overrides: { "2026-12": 30_000, "2027-11": 10_000 }, locks: { "2027-11": true } }),
      line({ subcategory: "Кафе", amount: 0, overrides: { "2027-03": 5000, "2027-11": 7000 } }),
    ];
    const report = year(lines);
    const group = report.expense.groups[0];
    const next = buildBudgetYear(lines, [], 2027);
    const edits = rowPlanEdits([report, next], group, group.total, 30_000, ["2027-03", "2027-11"]);
    expect(edits.map((e) => [e.ym, e.amount])).toEqual([["2027-03", 25_000], ["2027-11", 30_000]]);
  });

  it("копия месяца повторяет свои планы всех статей и снимает лишние", () => {
    const lines = [
      line({ amount: 0, overrides: { "2026-09": 20_000, "2026-10": 15_000 } }),
      line({ category: "Дом", amount: 0, overrides: { "2026-11": 3000 } }),
      line({ category: "Зарплата", kind: "income", amount: 100_000 }),
    ];
    const edits = copyMonthPlans(lines, "2026-09", ["2026-10", "2026-11"]);
    expect(edits.map((e) => [e.category, e.ym, e.amount])).toEqual([
      ["Еда", "2026-10", 20_000],
      ["Еда", "2026-11", 20_000],
      // В сентябре у «Дома» плана нет — в ноябре его не остаётся.
      ["Дом", "2026-11", 0],
      // Зарплата и так одинакова во всех месяцах — править нечего.
    ]);
  });

  it("копия на тот же месяц ничего не делает", () => {
    expect(copyMonthPlans([line({ amount: 1000 })], "2026-09", ["2026-09"])).toEqual([]);
  });
});
