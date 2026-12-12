import { describe, it, expect } from "vitest";
import { buildBudgetYear } from "./budgetYear";
import type { BudgetLine } from "./budgets";
import type { Transaction } from "../types";
import {
  budgetTagOptions,
  filterPlannedOpsByBudgetTags,
  filterTransactionsByBudgetTags,
  pruneMonthRowsWithoutFact,
  pruneYearReportWithoutFact,
  transactionMatchesBudgetTags,
} from "./budgetTagFilter";
import type { BudgetMonthRow } from "./budgetMonth";
import type { PlannedOp } from "./plannedOps";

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
    categoryFull: "Еда",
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

describe("transactionMatchesBudgetTags", () => {
  it("пустой набор — любая операция подходит", () => {
    const t = tx({ comment: "без тега" });
    expect(
      transactionMatchesBudgetTags(t, { tags: new Set(), mode: "hashtags" })
    ).toBe(true);
  });

  it("хэштег #Assets в комментарии — попадание", () => {
    const hit = tx({ comment: "покупка #Assets", category: "Еда", amountBase: 100 });
    const miss = tx({ comment: "обычная", category: "Еда", amountBase: 50, id: "miss" });
    const filter = { tags: new Set(["Assets"]), mode: "hashtags" as const };
    expect(transactionMatchesBudgetTags(hit, filter)).toBe(true);
    expect(transactionMatchesBudgetTags(miss, filter)).toBe(false);
  });

  it("режим categories смотрит вторые категории", () => {
    const hit = tx({
      category: "Еда",
      categoryFull: "Еда",
      extraCategories: ["Отпуск"],
      amountBase: 100,
    });
    const miss = tx({
      category: "Еда",
      categoryFull: "Еда",
      comment: "#Отпуск",
      amountBase: 50,
      id: "miss",
    });
    const filter = { tags: new Set(["Отпуск"]), mode: "categories" as const };
    expect(transactionMatchesBudgetTags(hit, filter)).toBe(true);
    expect(transactionMatchesBudgetTags(miss, filter)).toBe(false);
  });
});

describe("filterTransactionsByBudgetTags + year fact", () => {
  it("факт «Еда» только из операций с #Assets; план статьи полный", () => {
    const lines = [line({ amount: 1000 })];
    const txs = [
      tx({ date: "2026-01-10", amountBase: 400, comment: "еда #Assets" }),
      tx({ date: "2026-01-11", amountBase: 300, comment: "без тега", id: "plain" }),
      tx({
        date: "2026-01-12",
        amountBase: 200,
        comment: "#Assets",
        category: "Такси",
        categoryFull: "Такси",
        id: "taxi",
      }),
    ];
    const filtered = filterTransactionsByBudgetTags(txs, {
      tags: new Set(["Assets"]),
      mode: "hashtags",
    });
    expect(filtered).toHaveLength(2);

    const full = buildBudgetYear(lines, txs, 2026);
    const tagged = pruneYearReportWithoutFact(buildBudgetYear(lines, filtered, 2026));

    const foodFull = full.expense.groups.find((g) => g.category === "Еда")!;
    const foodTagged = tagged.expense.groups.find((g) => g.category === "Еда")!;
    expect(foodFull.total.fact).toBe(700);
    expect(foodTagged.total.fact).toBe(400);
    // План не режется пропорционально тегу.
    expect(foodTagged.total.plan).toBe(foodFull.total.plan);
    expect(tagged.expense.groups.some((g) => g.category === "Такси")).toBe(true);
  });

  it("статья с планом, но без факта по тегу, пропадает", () => {
    const lines = [
      line({ amount: 1000 }),
      line({ category: "Дом", amount: 5000, id: "home" }),
    ];
    const txs = [tx({ date: "2026-01-10", amountBase: 100, comment: "#Assets" })];
    const filtered = filterTransactionsByBudgetTags(txs, {
      tags: new Set(["Assets"]),
      mode: "hashtags",
    });
    const tagged = pruneYearReportWithoutFact(buildBudgetYear(lines, filtered, 2026));
    expect(tagged.expense.groups.map((g) => g.category)).toEqual(["Еда"]);
    // Итог факта = сумма отфильтрованных операций.
    expect(tagged.expense.fact).toBe(100);
  });
});

describe("budgetTagOptions", () => {
  it("собирает хэштеги из комментариев", () => {
    const opts = budgetTagOptions(
      [
        tx({ comment: "#Assets и ещё #Home" }),
        tx({ comment: "#Assets", id: "2" }),
      ],
      "hashtags"
    );
    expect(opts).toEqual(["Assets", "Home"]);
  });
});

describe("pruneMonthRowsWithoutFact", () => {
  it("оставляет строки с фактом, прячет чистый план", () => {
    const rows = [
      { fact: 100, planned: 200, line: { category: "Еда" } },
      { fact: 0, planned: 500, line: { category: "Дом" } },
      { fact: 0, planned: 0, scheduled: true, line: { category: "Связь" } },
    ] as BudgetMonthRow[];
    expect(pruneMonthRowsWithoutFact(rows).map((r) => r.line.category)).toEqual([
      "Еда",
      "Связь",
    ]);
  });
});

describe("filterPlannedOpsByBudgetTags", () => {
  function planned(p: Partial<PlannedOp>): PlannedOp {
    return {
      id: `p${++seq}`,
      reminder: "r1",
      repeating: true,
      date: "2026-10-15",
      kind: "expense",
      amountBase: 490,
      amount: 490,
      currency: "RUB",
      toAmount: null,
      toCurrency: null,
      account: "Карта",
      toAccount: null,
      payee: "",
      comment: "",
      category: "Банк",
      forecast: false,
      ...p,
    };
  }

  it("пустой отбор — все назначенные", () => {
    const ops = [planned({ comment: "обслуживание" })];
    expect(
      filterPlannedOpsByBudgetTags(ops, {
        tags: new Set(),
        mode: "hashtags",
      })
    ).toBe(ops);
  });

  it("в режиме категорий учитывает любую выбранную и настройку основной категории с #", () => {
    const primary = planned({ category: "#Дом / Ремонт" });
    const extra = planned({ extraCategories: ["Отпуск"], done: true });
    const ops = [primary, extra, planned({ comment: "#Отпуск" })];
    const filter = { mode: "categories" as const, tags: new Set(["#Дом / Ремонт", "Отпуск"]) };
    expect(filterPlannedOpsByBudgetTags(ops, filter)).toEqual([extra]);
    expect(filterPlannedOpsByBudgetTags(ops, { ...filter, includePrimaryHashCategories: true }))
      .toEqual([primary, extra]);
  });

  it("оставляет назначенную с #Assets, прячет без тега", () => {
    const withTag = planned({
      id: "assets",
      comment: "взнос #Assets",
      amountBase: 200,
      category: "Инвестиции",
    });
    const plain = planned({
      id: "bank",
      comment: "обслуживание счёта",
      amountBase: 490,
      category: "Банк",
    });
    const got = filterPlannedOpsByBudgetTags([withTag, plain], {
      tags: new Set(["Assets"]),
      mode: "hashtags",
    });
    expect(got.map((p) => p.id)).toEqual(["assets"]);
  });
});
