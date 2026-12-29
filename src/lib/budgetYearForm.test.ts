import { describe, it, expect } from "vitest";
import { buildBudgetDashboard } from "./budgetDashboard";
import { filterPlannedOpsByBudgetTags, pruneYearReportWithoutFact } from "./budgetTagFilter";
import { buildBudgetYear } from "./budgetYear";
import { plannedPlans } from "./plannedPlans";
import type { PlannedOp } from "./plannedOps";
import type { BudgetLine } from "./budgets";
import type { Transaction } from "../types";
import {
  YEAR_FORM_MONTH,
  budgetYearFormFileName,
  buildBudgetYearForm,
  filterRowsByTags,
  filterZeroRows,
  rowHasYearData,
  yearFormTagOptions,
  type YearFormRow,
} from "./budgetYearForm";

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

const emptyPrev = (year: number) => buildBudgetYear([], [], year);

function dashboardFor(year: number, lines: BudgetLine[], txs: Transaction[]) {
  return buildBudgetDashboard(
    buildBudgetYear(lines, txs, year),
    emptyPrev(year - 1),
    YEAR_FORM_MONTH
  );
}

function formRow(p: Partial<YearFormRow>): YearFormRow {
  return {
    kind: "expense",
    category: "Еда",
    subcategory: null,
    label: "Еда",
    planYtd: 0,
    factYtd: 0,
    variance: 0,
    growth: null,
    prevFactYtd: 0,
    ...p,
  };
}

describe("rowHasYearData", () => {
  it("ложно, когда нет ни плана, ни факта", () => {
    expect(
      rowHasYearData({
        factByMonth: Array(12).fill(0),
        planByMonth: Array(12).fill(0),
      })
    ).toBe(false);
  });

  it("истинно при плане или факте в любом месяце", () => {
    const zeros = Array(12).fill(0);
    const plan = [...zeros];
    plan[3] = 100;
    expect(rowHasYearData({ factByMonth: zeros, planByMonth: plan })).toBe(true);
    const fact = [...zeros];
    fact[11] = 1;
    expect(rowHasYearData({ factByMonth: fact, planByMonth: zeros })).toBe(true);
  });
});

describe("filterZeroRows", () => {
  it("убирает статьи без плана и факта", () => {
    const rows = [
      formRow({ category: "Еда", label: "Еда", planYtd: 1000, factYtd: 800 }),
      formRow({ category: "Такси", label: "Такси", planYtd: 0, factYtd: 0 }),
    ];
    expect(filterZeroRows(rows).map((r) => r.category)).toEqual(["Еда"]);
  });

  it("оставляет родителя, если жива подкатегория", () => {
    const rows = [
      formRow({ category: "Еда", label: "Еда", planYtd: 0, factYtd: 0 }),
      formRow({
        category: "Еда",
        subcategory: "Кафе",
        label: "Еда · Кафе",
        planYtd: 0,
        factYtd: 200,
      }),
    ];
    expect(filterZeroRows(rows).map((r) => r.label)).toEqual(["Еда", "Еда · Кафе"]);
  });
});

describe("filterRowsByTags", () => {
  it("пустой набор не фильтрует", () => {
    const rows = [
      { category: "Еда", subcategory: null },
      { category: "Зарплата", subcategory: null },
    ] as Parameters<typeof filterRowsByTags>[0];
    expect(filterRowsByTags(rows, new Set()).map((r) => r.category)).toEqual([
      "Еда",
      "Зарплата",
    ]);
  });

  it("оставляет категорию и её подкатегории", () => {
    const rows = [
      { category: "Еда", subcategory: null },
      { category: "Еда", subcategory: "Кафе" },
      { category: "Такси", subcategory: null },
    ] as Parameters<typeof filterRowsByTags>[0];
    expect(filterRowsByTags(rows, new Set(["Еда"])).map((r) => r.subcategory)).toEqual([
      null,
      "Кафе",
    ]);
  });
});

describe("buildBudgetYearForm", () => {
  const transfer: PlannedOp = {
    id: "save", reminder: "r", repeating: false, date: "2027-10-10",
    kind: "transfer", account: "Карта", toAccount: "Копилка",
    amount: 7000, amountBase: 7000, currency: "RUB", toAmount: 7000, toCurrency: "RUB",
    comment: "#Резерв", payee: "", category: "", forecast: false,
  };

  it("#178: выводит обе стороны перевода отдельно от статей и не удваивает итоги по счетам", () => {
    const scope = { accounts: new Set<string>(), perimeterTransfers: true };
    const current = buildBudgetYear([], [
      tx({ date: "2027-10-10", amountBase: 300 }),
      tx({ date: "2027-10-10", kind: "income", category: "Зарплата", amountBase: 10000 }),
      tx({ date: "2027-10-10", kind: "transfer", outcomeAccount: "Карта", incomeAccount: "Копилка", amountBase: 6500 }),
    ], 2027, scope, "alpha", plannedPlans([{ ...transfer, done: true }], scope));
    const dashboard = buildBudgetDashboard(current, emptyPrev(2026), YEAR_FORM_MONTH);
    const form = buildBudgetYearForm(dashboard);
    expect(form.sections).toMatchObject([
      { key: "expense", totals: { planYtd: 0, factYtd: 300 } },
      { key: "income", totals: { planYtd: 0, factYtd: 10000 } },
      {
        key: "transfer-expense", title: "Переводы — списания",
        rows: [{ subcategory: null }, { subcategory: "Копилка" }],
        totals: { planYtd: 7000, factYtd: 6500, variance: 500 },
      },
      {
        key: "transfer-income", title: "Переводы — зачисления",
        rows: [{ subcategory: null }, { subcategory: "Карта" }],
        totals: { planYtd: 7000, factYtd: 6500, variance: -500 },
      },
    ]);
  });

  it.each([
    ["Карта", "transfer-expense", "Копилка"],
    ["Копилка", "transfer-income", "Карта"],
  ])("#178: тег только у назначения, выбран счёт %s", (account, key, other) => {
    const scope = { accounts: new Set([account]), perimeterTransfers: true };
    const tags = new Set(["Резерв"]);
    const ops = filterPlannedOpsByBudgetTags(
      [transfer, { ...transfer, id: "other", comment: "#Отпуск" }],
      { tags, mode: "hashtags" }
    );
    const current = buildBudgetYear([], [], 2027, scope, "alpha", plannedPlans(ops, scope), new Set());
    const dashboard = buildBudgetDashboard(pruneYearReportWithoutFact(current), emptyPrev(2026), YEAR_FORM_MONTH);
    const form = buildBudgetYearForm(dashboard, { tags });
    expect(form.tags).toEqual(["Резерв"]);
    expect(form.sections).toMatchObject([{
      key, rows: [{ subcategory: null }, { subcategory: other, planYtd: 7000 }],
      totals: { planYtd: 7000, factYtd: 0 },
    }]);
  });

  it("считает YTD за весь год: план, факт, отклонение", () => {
    const form = buildBudgetYearForm(
      dashboardFor(
        2026,
        [line({ amount: 1000 })],
        [
          tx({ date: "2026-01-10", amountBase: 400 }),
          tx({ date: "2026-06-10", amountBase: 500 }),
        ]
      )
    );
    const food = form.sections
      .find((s) => s.key === "expense")!
      .rows.find((r) => r.category === "Еда" && r.subcategory === null)!;
    expect(food.planYtd).toBe(12_000);
    expect(food.factYtd).toBe(900);
    expect(food.variance).toBe(12_000 - 900);
    expect(form.year).toBe(2026);
    expect(form.hideZeros).toBe(true);
  });

  it("собирает разрезы роста к прошлому году", () => {
    const cur = buildBudgetYear(
      [],
      [tx({ date: "2026-03-10", amountBase: 1100, category: "Еда" })],
      2026
    );
    const prev = buildBudgetYear(
      [],
      [tx({ date: "2025-03-10", amountBase: 1000, category: "Еда" })],
      2025
    );
    const form = buildBudgetYearForm(buildBudgetDashboard(cur, prev, YEAR_FORM_MONTH));
    const food = form.sections
      .find((s) => s.key === "expense")!
      .rows.find((r) => r.category === "Еда")!;
    expect(food.prevFactYtd).toBe(1000);
    expect(food.growth).toBeCloseTo(0.1);
  });

  it("скрытие нулей не меняет итог раздела", () => {
    const dash = dashboardFor(
      2026,
      [line({ amount: 1000 })],
      [tx({ date: "2026-01-10", amountBase: 200 })]
    );
    // Добавим «пустую» строку вручную в модель формы через hideZeros:false —
    // дашборд сам отсекает мёртвые; проверяем контракт filterZeroRows + totals.
    const shown = buildBudgetYearForm(dash, { hideZeros: false });
    const hidden = buildBudgetYearForm(dash, { hideZeros: true });
    const expShown = shown.sections.find((s) => s.key === "expense")!;
    const expHidden = hidden.sections.find((s) => s.key === "expense")!;
    expect(expHidden.totals.factYtd).toBe(expShown.totals.factYtd);
    expect(expHidden.totals.planYtd).toBe(expShown.totals.planYtd);
  });

  it("tags в форме — метаданные, строки дашборда не режет", () => {
    const dash = dashboardFor(
      2026,
      [line({ amount: 100 }), line({ category: "Такси", amount: 50, id: "taxi" })],
      [
        tx({ date: "2026-01-10", amountBase: 80, category: "Еда" }),
        tx({ date: "2026-01-11", amountBase: 40, category: "Такси", id: "t-taxi" }),
      ]
    );
    const withMeta = buildBudgetYearForm(dash, { tags: new Set(["#Assets"]) });
    expect(withMeta.tags).toEqual(["#Assets"]);
    const exp = withMeta.sections.find((s) => s.key === "expense")!;
    expect(exp.totals.factYtd).toBe(120);
    expect(exp.rows.map((r) => r.category).sort()).toEqual(["Еда", "Такси"]);
  });

  it("filterRowsByTags оставляет ветку категории", () => {
    const dash = dashboardFor(
      2026,
      [line({ amount: 100 }), line({ category: "Такси", amount: 50, id: "taxi" })],
      [
        tx({ date: "2026-01-10", amountBase: 80, category: "Еда" }),
        tx({ date: "2026-01-11", amountBase: 40, category: "Такси", id: "t-taxi" }),
      ]
    );
    const expense = dash.sections.find((s) => s.key === "expense")!;
    const onlyFood = filterRowsByTags(expense.rows, new Set(["Еда"]));
    expect(onlyFood.every((r) => r.category === "Еда")).toBe(true);
  });

  it("yearFormTagOptions отдаёт родительские категории дашборда", () => {
    const tags = yearFormTagOptions(
      dashboardFor(2026, [line({ amount: 10 })], [tx({ date: "2026-01-10", amountBase: 10 })])
    );
    expect(tags).toContain("Еда");
  });

  it("имя файла без месяца", () => {
    expect(budgetYearFormFileName(2026)).toBe("Бюджет-форма-2026.pdf");
  });
});
