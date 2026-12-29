import { describe, it, expect } from "vitest";
import { plannedPlans } from "./plannedPlans";
import { buildBudgetYear } from "./budgetYear";
import { pruneYearReportWithoutFact } from "./budgetTagFilter";
import { ALL_ACCOUNTS } from "./budgetScope";
import { buildZenPlanRules, zenPlanSettings } from "./zenPlanRules";
import type { PlannedOp } from "./plannedOps";

let seq = 0;
function op(p: Partial<PlannedOp>): PlannedOp {
  return {
    id: `p${++seq}`,
    reminder: "r1",
    repeating: true,
    date: "2026-08-20",
    kind: "expense",
    amountBase: 1000,
    amount: 1000,
    currency: "RUB",
    toAmount: null,
    toCurrency: null,
    account: "Карта",
    toAccount: null,
    payee: "",
    comment: "",
    category: "Дети",
    forecast: false,
    ...p,
  };
}

describe("plannedPlans", () => {
  it("сводит назначенные операции в план статьи по месяцам", () => {
    const r = plannedPlans(
      [
        op({ amountBase: 12_000, category: "Дети", date: "2026-08-20" }),
        op({ amountBase: 3000, category: "Дети", date: "2026-08-25" }),
        op({ amountBase: 12_000, category: "Дети", date: "2026-09-20" }),
      ],
      ALL_ACCOUNTS
    );
    expect(r.find((x) => x.ym === "2026-08")).toMatchObject({
      kind: "expense",
      category: "Дети",
      subcategory: null,
      amount: 15_000,
    });
    expect(r.find((x) => x.ym === "2026-09")).toMatchObject({ amount: 12_000 });
  });

  it("полное имя разбирается на категорию и подкатегорию", () => {
    const r = plannedPlans([op({ category: "Дети / Садик", amountBase: 12_000 })], ALL_ACCOUNTS);
    expect(r[0]).toMatchObject({ category: "Дети", subcategory: "Садик" });
  });

  it("прогноз Дзена планом не считается — это догадка, а не назначенная дата", () => {
    expect(plannedPlans([op({ forecast: true })], ALL_ACCOUNTS)).toEqual([]);
  });

  it("#178: порядок назначений не смешивает статью «Переводы / Вклад» с пополнением вклада", () => {
    const scope = { accounts: new Set(["Карта"]), perimeterTransfers: true };
    const expense = op({ category: "Переводы / Вклад", amountBase: 200 });
    const transfer = op({ kind: "transfer", toAccount: "Вклад" });
    for (const ops of [[expense, transfer], [transfer, expense]]) {
      const plans = plannedPlans(ops, scope);
      expect(plans).toHaveLength(2);
      expect(plans.find(p => p.transfer)).toMatchObject({ amount: 1000, aheadOps: [transfer] });
      expect(plans.find(p => !p.transfer)).toMatchObject({ amount: 200, aheadOps: [expense] });
    }
  });

  it("#178: назначенные переводы между своими счетами входят только в оборот", () => {
    const scope = { ...ALL_ACCOUNTS, perimeterTransfers: true };
    const transfer = op({kind: "transfer", category: "", toAccount: "Вклад", date: "2027-01-21"});
    const plans = plannedPlans([
      transfer, {...transfer, id: "done", done: true, amountBase: 250},
      {...transfer, id: "forecast", forecast: true},
    ], scope);
    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatchObject({kind: "expense", subcategory: "Вклад", amount: 1250, ahead: 1000});
    expect(plans[1]).toMatchObject({kind: "income", subcategory: "Карта", amount: 1250, ahead: 1000});
    const year = buildBudgetYear([], [], 2027, scope, "alpha", plans, new Set());
    for (const section of [year.expense, year.income]) {
      expect(section.groups[0]).toMatchObject({category: "Переводы", transfer: true});
      expect(section).toMatchObject({plan: 0, planAll: 1250, factAll: 0});
    }
    expect(year.delta[0]).toEqual({plan: 0, fact: 0});
  });

  it("#178: отбор счетов и тегов сохраняет одну сторону перевода и отчётный месяц", () => {
    const transfer = op({kind: "transfer", date: "2028-01-10", accountKey: "card",
      toAccount: "Вклад", toAccountKey: "save", toCurrency: "USD", toAmount: 10});
    for (const [key, delta] of [["card", -1000], ["save", 1000], ["other", 0]] as const) {
      const scope = {accounts: new Set([key]), perimeterTransfers: true, labelOf: (id: string) => id};
      const plans = plannedPlans([transfer], scope, undefined, 15);
      expect(plans).toHaveLength(delta ? 1 : 0);
      if (delta) expect(plans[0].subcategory).toBe(key === "card" ? "save" : "card");
      const year = buildBudgetYear([], [], 2027, scope, "alpha", plans, undefined, 15);
      expect(pruneYearReportWithoutFact(year).delta[11]).toEqual({plan: delta, fact: 0});
    }
  });

  it("при выключенной настройке переводы и операции без категории пропускаются", () => {
    const r = plannedPlans(
      [op({ kind: "transfer", category: "Карта → Вклад" }), op({ category: "" })],
      ALL_ACCOUNTS
    );
    expect(r).toEqual([]);
  });

  it("периметр счетов действует и на планы", () => {
    const ops = [
      op({ account: "Карта", amountBase: 1000 }),
      op({ account: "Чужой", amountBase: 5000 }),
    ];
    const scope = { accounts: new Set(["Карта"]), perimeterTransfers: false };
    const r = plannedPlans(ops, scope);
    expect(r).toHaveLength(1);
    expect(r[0].amount).toBe(1000);
  });

  it("доходы и расходы под одним тегом не смешиваются", () => {
    const r = plannedPlans(
      [
        op({ kind: "expense", category: "Банки", amountBase: 100 }),
        op({ kind: "income", category: "Банки", amountBase: 900 }),
      ],
      ALL_ACCOUNTS
    );
    expect(r).toHaveLength(2);
    expect(r.find((x) => x.kind === "income")?.amount).toBe(900);
  });
});

describe("plannedPlans — «ещё в плане»", () => {
  // Дзен-мани делит остаток на «Ещё в плане» (назначенные операции впереди) и
  // «Ещё можно потратить». Исполненная назначенная операция уже стала тратой —
  // в «ещё впереди» её быть не должно, иначе остаток уедет вдвое.
  const ops = [
    op({ date: "2026-08-03", amountBase: 300 }),
    op({ date: "2026-08-17", amountBase: 9800 }),
    op({ date: "2026-08-23", amountBase: 1690 }),
  ];

  it("впереди — только операции с сегодняшнего дня", () => {
    const r = plannedPlans(ops, ALL_ACCOUNTS, "2026-08-15");
    expect(r[0].amount).toBe(11_790);
    expect(r[0].ahead).toBe(11_490);
    expect(r[0].aheadOps.map((x) => x.date)).toEqual(["2026-08-17", "2026-08-23"]);
  });

  it("операция сегодняшним днём ещё впереди — она могла не исполниться", () => {
    const r = plannedPlans(ops, ALL_ACCOUNTS, "2026-08-17");
    expect(r[0].ahead).toBe(11_490);
  });

  it("без даты впереди считается всё — так нужно будущим месяцам", () => {
    const r = plannedPlans(ops, ALL_ACCOUNTS);
    expect(r[0].ahead).toBe(11_790);
    expect(r[0].aheadOps).toHaveLength(3);
  });
});

describe("plannedPlans: отчётный месяц", () => {
  const ops = [
    op({ date: "2026-09-10", amountBase: 1000 }),
    op({ date: "2026-09-20", amountBase: 2000 }),
    op({ date: "2026-10-05", amountBase: 3000 }),
  ];
  const by = (day: number) =>
    Object.fromEntries(
      plannedPlans(ops, ALL_ACCOUNTS, undefined, day).map((r) => [r.ym, r.amount])
    );

  it("при первом дне 15 назначенные операции ложатся в свой период", () => {
    // Назначенная оплата обязана попасть в тот же месяц, что и трата по ней:
    // иначе план статьи и её факт разъехались бы по соседним колонкам.
    expect(by(15)).toEqual({ "2026-08": 1000, "2026-09": 5000 });
  });

  it("при первом дне 1 — по календарю, как раньше", () => {
    expect(by(1)).toEqual({ "2026-09": 3000, "2026-10": 3000 });
  });
});

describe("plannedPlans — исполненные плановые операции", () => {
  it("идут в план месяца, но не во «впереди»", () => {
    const ops = [
      { ...op({ date: "2026-09-10", amountBase: 12_000, category: "Садик" }), done: true },
      op({ date: "2026-09-25", amountBase: 3_000, category: "Садик" }),
    ];
    const [p] = plannedPlans(ops, ALL_ACCOUNTS, "2026-09-20");
    expect(p.amount).toBe(15_000);
    expect(p.ahead).toBe(3_000);
  });

  it("прогнозы — только когда они включены у пользователя", () => {
    const ops = [op({ date: "2026-09-25", amountBase: 500, category: "Садик", forecast: true })];
    expect(plannedPlans(ops, ALL_ACCOUNTS)).toHaveLength(0);
    expect(plannedPlans(ops, ALL_ACCOUNTS, undefined, 1, true)[0].amount).toBe(500);
  });
});

describe("plannedPlans — назначенные переводы через границу баланса", () => {
  const zen = buildZenPlanRules(
    [
      { title: "Карта", type: "ccard", savings: false, creditLimit: 0, inBalance: true },
      { title: "Кредит", type: "loan", savings: false, creditLimit: 0, inBalance: false },
      { title: "Копилка", type: "checking", savings: true, creditLimit: 0, inBalance: false },
    ],
    zenPlanSettings({ planBalanceMode: "balance" }),
    []
  );
  const scope = { accounts: new Set<string>(), perimeterTransfers: false, zen };

  it("платёж по кредиту — «Платежи на …» строки кредитов, с копилки — поступление; плана не создают", () => {
    const r = plannedPlans(
      [
        op({ kind: "transfer", account: "Карта", toAccount: "Кредит", category: "", amountBase: 67_214, date: "2026-10-31" }),
        op({ kind: "transfer", account: "Копилка", toAccount: "Карта", category: "", amountBase: 1900, date: "2026-10-27" }),
      ],
      scope,
      "2026-10-26"
    );
    const loan = r.find((x) => x.kind === "expense")!;
    expect(loan).toMatchObject({ planGroup: true, ahead: 67_214, ym: "2026-10" });
    const back = r.find((x) => x.kind === "income")!;
    expect(back).toMatchObject({ planGroup: true, ahead: 1900 });
  });

  it("без правил Дзен-мани переводы статьями не планируются", () => {
    const r = plannedPlans([op({ kind: "transfer", account: "Карта", toAccount: "Кредит", category: "" })], ALL_ACCOUNTS);
    expect(r).toHaveLength(0);
  });
});
