import { describe, it, expect } from "vitest";
import {
  ALL_ACCOUNTS,
  budgetHit,
  budgetHits,
  insidePerimeter,
  transactionsForCell,
  type BudgetScope,
} from "./budgetScope";
import type { Transaction } from "../types";

let seq = 0;
function tx(p: Partial<Transaction>): Transaction {
  return {
    id: `t${++seq}`,
    date: "2026-06-10",
    amount: 0,
    amountBase: 1000,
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

function transfer(from: string, to: string, amountBase = 30_000): Transaction {
  return tx({
    kind: "transfer",
    category: "Переводы",
    account: from,
    outcomeAccount: from,
    incomeAccount: to,
    amountBase,
  });
}

const perimeter = (accounts: string[], perimeterTransfers = true): BudgetScope => ({
  accounts: new Set(accounts),
  perimeterTransfers,
});

describe("budgetHits: полный периметр", () => {
  it("берёт все счета", () => {
    expect(budgetHits(tx({ account: "Другой" }), ALL_ACCOUNTS)[0]).toMatchObject({
      kind: "expense",
      category: "Еда",
      amount: 1000,
    });
  });

  it("по умолчанию переводы не считаются", () => {
    expect(budgetHits(transfer("Карта", "Накопительный"), ALL_ACCOUNTS)).toEqual([]);
  });

  it("возврат уменьшает статью", () => {
    expect(budgetHits(tx({ kind: "refund" }), ALL_ACCOUNTS)[0].amount).toBe(-1000);
  });

  it("«Без категории» в бюджет не идёт", () => {
    expect(budgetHits(tx({ category: "Без категории" }), ALL_ACCOUNTS)).toEqual([]);
  });

  it("со включённой настройкой перевод виден ОБЕИМИ ногами", () => {
    // Списание — расход у счёта-источника, зачисление — доход у получателя.
    const scope = perimeter([]);
    expect(budgetHits(transfer("Карта", "Накопительный", 200), scope)).toEqual([
      {
        kind: "expense",
        category: "Переводы",
        subcategory: "Накопительный",
        amount: 200,
        transfer: true,
      },
      {
        kind: "income",
        category: "Переводы",
        subcategory: "Карта",
        amount: 200,
        transfer: true,
      },
    ]);
  });

  it("обе ноги равны — перевод не двигает разницу «доходы − расходы»", () => {
    const hits = budgetHits(transfer("Карта", "Накопительный", 200), perimeter([]));
    const expense = hits.filter((h) => h.kind === "expense").reduce((s, h) => s + h.amount, 0);
    const income = hits.filter((h) => h.kind === "income").reduce((s, h) => s + h.amount, 0);
    expect(income - expense).toBe(0);
  });
});

describe("budgetHits: суженный периметр", () => {
  const scope = perimeter(["Карта"]);

  it("операции внешних счетов не считаются", () => {
    expect(budgetHits(tx({ account: "Карта" }), scope)).toHaveLength(1);
    expect(budgetHits(tx({ account: "Наличные" }), scope)).toEqual([]);
  });

  it("перевод наружу — только расход: доход упал на чужой счёт", () => {
    expect(budgetHits(transfer("Карта", "Накопительный"), scope)).toEqual([
      {
        kind: "expense",
        category: "Переводы",
        subcategory: "Накопительный",
        amount: 30_000,
        transfer: true,
      },
    ]);
  });

  it("перевод внутрь — только доход", () => {
    expect(budgetHits(transfer("Накопительный", "Карта"), scope)).toEqual([
      {
        kind: "income",
        category: "Переводы",
        subcategory: "Накопительный",
        amount: 30_000,
        transfer: true,
      },
    ]);
  });

  it("перевод между двумя внутренними счетами даёт обе ноги", () => {
    const both = perimeter(["Карта", "Накопительный"]);
    expect(budgetHits(transfer("Карта", "Накопительный"), both).map((h) => h.kind)).toEqual([
      "expense",
      "income",
    ]);
  });

  it("перевод между двумя внешними счетами не считается", () => {
    expect(budgetHits(transfer("Наличные", "Накопительный"), scope)).toEqual([]);
  });

  it("с выключенной настройкой переводы не считаются вовсе", () => {
    const off = perimeter(["Карта"], false);
    expect(budgetHits(transfer("Карта", "Накопительный"), off)).toEqual([]);
    expect(budgetHits(tx({ account: "Карта" }), off)).toHaveLength(1);
  });
});

describe("budgetHit", () => {
  it("отдаёт первое попадание, а у перевода их два", () => {
    // Считать суммы через неё нельзя — вторая нога потеряется.
    const t = transfer("Карта", "Накопительный", 200);
    expect(budgetHit(t, perimeter([]))?.kind).toBe("expense");
    expect(budgetHits(t, perimeter([]))).toHaveLength(2);
  });
});

describe("transactionsForCell", () => {
  const scope = perimeter(["Карта"]);
  const txs = [
    tx({ date: "2026-06-01", account: "Карта" }),
    tx({ date: "2026-07-01", account: "Карта" }),
    tx({ date: "2026-06-02", account: "Наличные" }),
    transfer("Карта", "Накопительный"),
    transfer("Накопительный", "Карта"),
  ];

  it("возвращает операции статьи за месяц", () => {
    const got = transactionsForCell(txs, scope, { category: "Еда", subcategory: null }, "2026-06");
    expect(got.map((t) => t.account)).toEqual(["Карта"]);
  });

  it("#178: не смешивает в расшифровке перевод с одноимённой статьёй", () => {
    const cell = { category: "Переводы", subcategory: "Вклад" };
    const expense = tx(cell);
    const payment = transfer("Карта", "Вклад");
    const operations = [expense, payment];
    const accounts = perimeter(["Карта"]);
    expect(transactionsForCell(operations, accounts, { ...cell, transfer: true })).toEqual([payment]);
    expect(transactionsForCell(operations, accounts, { ...cell, transfer: false })).toEqual([expense]);
  });

  it("различает направления одной статьи «Перевод»", () => {
    const out = transactionsForCell(txs, scope, {
      kind: "expense",
      category: "Переводы",
      subcategory: "Накопительный",
    });
    const inc = transactionsForCell(txs, scope, {
      kind: "income",
      category: "Переводы",
      subcategory: "Накопительный",
    });
    expect(out).toHaveLength(1);
    expect(out[0].outcomeAccount).toBe("Карта");
    expect(inc).toHaveLength(1);
    expect(inc[0].incomeAccount).toBe("Карта");
  });

  it("без указания направления берёт обе стороны", () => {
    const both = transactionsForCell(txs, scope, {
      category: "Переводы",
      subcategory: "Накопительный",
    });
    expect(both).toHaveLength(2);
  });
});

describe("insidePerimeter", () => {
  it("при полном периметре отдаёт список как есть", () => {
    const txs = [tx({}), transfer("Карта", "Накопительный")];
    expect(insidePerimeter(txs, ALL_ACCOUNTS)).toBe(txs);
  });

  it("оставляет только доходы и расходы своих счетов", () => {
    const txs = [
      tx({ account: "Карта" }),
      tx({ account: "Наличные" }),
      transfer("Карта", "Накопительный"),
    ];
    const got = insidePerimeter(txs, perimeter(["Карта"]));
    expect(got.map((t) => t.kind)).toEqual(["expense"]);
  });
});

describe("transactionsForCell: отчётный месяц", () => {
  const scope = perimeter(["Карта"]);
  const txs = [
    tx({ date: "2026-09-10", amountBase: 1 }),
    tx({ date: "2026-09-15", amountBase: 2 }),
    tx({ date: "2026-09-18", amountBase: 3 }),
    tx({ date: "2026-10-05", amountBase: 4 }),
    tx({ date: "2026-10-20", amountBase: 5 }),
  ];
  const cell = { category: "Еда", subcategory: null };

  it("при первом дне 15 «2026-09» — это 15.09–14.10", () => {
    const got = transactionsForCell(txs, scope, cell, "2026-09", 15);
    expect(got.map((t) => t.date)).toEqual(["2026-09-15", "2026-09-18", "2026-10-05"]);
  });

  it("при первом дне 1 — по-прежнему календарный сентябрь", () => {
    expect(transactionsForCell(txs, scope, cell, "2026-09").map((t) => t.date)).toEqual([
      "2026-09-10",
      "2026-09-15",
      "2026-09-18",
    ]);
  });

  it("fromYm…ym — операции с начала года до конца месяца (#163 YTD)", () => {
    const got = transactionsForCell(txs, scope, cell, "2026-10", 1, "2026-09");
    expect(got.map((t) => t.date)).toEqual([
      "2026-09-10",
      "2026-09-15",
      "2026-09-18",
      "2026-10-05",
      "2026-10-20",
    ]);
  });
});

describe("периметр «все счета» без счетов вне баланса", () => {
  const offBalance = (accounts: string[] = [], perimeterTransfers = true): BudgetScope => ({
    accounts: new Set(accounts),
    excluded: new Set(["Накопительный"]),
    perimeterTransfers,
  });

  it("трата со счёта вне баланса в бюджет не идёт, с обычного — идёт", () => {
    expect(budgetHits(tx({ account: "Накопительный" }), offBalance())).toEqual([]);
    expect(budgetHits(tx({ account: "Карта" }), offBalance())).toHaveLength(1);
  });

  it("перевод на счёт вне баланса — отток, как через границу суженного бюджета", () => {
    const hits = budgetHits(transfer("Карта", "Накопительный", 200), offBalance());
    expect(hits).toEqual([
      { kind: "expense", category: "Переводы", subcategory: "Накопительный", amount: 200, transfer: true },
    ]);
  });

  it("явно выбранный счёт вне баланса — в бюджете", () => {
    expect(budgetHits(tx({ account: "Накопительный" }), offBalance(["Накопительный"]))).toHaveLength(1);
  });

  it("график периметра: операции счёта вне баланса не рисуются", () => {
    const txs = [tx({ id: "card", account: "Карта" }), tx({ id: "save", account: "Накопительный" })];
    expect(insidePerimeter(txs, offBalance()).map((t) => t.id)).toEqual(["card"]);
    // Без исключений — тот же массив, без копии.
    expect(insidePerimeter(txs, ALL_ACCOUNTS)).toBe(txs);
  });
});
