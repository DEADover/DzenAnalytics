import { describe, it, expect, vi } from "vitest";
import * as zenApi from "./zenmoney";
import { prepareNewDraft } from "./counterparties";
import { tx as mappedTx } from "../test/fixtures";
import { fullDiff } from "../../e2e/fixtures/zenAccount";
import {
  sendPush,
  buildDeletions,
  buildDraftTransaction,
  buildPushItems,
  buildResurrections,
  buildTagPush,
  buildNewCategoriesPush,
  buildNewMerchantsPush,
  buildMerchantRenamePush,
  buildMerchantDeletions,
  buildMerchantMergePush,
  buildTagDeletionPush,
  unifyPushTransactions,
  buildAccountPush,
  buildPlannedDeletions,
  reconcilePendingEdits,
  makeCategoryChecker,
  makeKindChecks,
  resurrectionId,
  validateDrafts,
  type DraftFields,
  merchantKey,
} from "./zenmoneyPush";
import { NO_CATEGORY } from "./zenmoneyMap";
import { buildRulePlan } from "./rulePlan";
import type { StoredRule } from "./ruleEngine";
import type { Transaction } from "../types";
import type { ZenCache } from "./zenmoneyCache";
import type {
  ZenAccount,
  ZenInstrument,
  ZenMerchant,
  ZenReminderMarker,
  ZenTag,
  ZenTransaction,
} from "./zenmoney";
import type { TransactionEdit } from "../store/useEditsStore";

/** Minimal ZenTransaction — buildDeletions only reads id/user/deleted. */
function zt(id: string, user: number, deleted = false): ZenTransaction {
  return { id, user, deleted } as ZenTransaction;
}

function cache(transactions: ZenTransaction[]): ZenCache {
  return {
    serverTimestamp: 0,
    instruments: [],
    accounts: [],
    tags: [],
    merchants: [],
    transactions,
    user: [],
  };
}

describe("buildDeletions", () => {
  it("emits a deletion for an id present (and live) in the cache", () => {
    const c = cache([zt("a", 42)]);
    const out = buildDeletions(["a"], c);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "a", object: "transaction", user: 42 });
    expect(typeof out[0].stamp).toBe("number");
  });

  it("skips ids that aren't in the cloud cache", () => {
    const c = cache([zt("a", 42)]);
    expect(buildDeletions(["missing"], c)).toEqual([]);
  });

  it("skips transactions already marked deleted (tombstones)", () => {
    const c = cache([zt("a", 42, true)]);
    expect(buildDeletions(["a"], c)).toEqual([]);
  });

  it("carries each transaction's own user id", () => {
    const c = cache([zt("a", 1), zt("b", 2)]);
    const out = buildDeletions(["a", "b"], c);
    expect(out.map((d) => d.user).sort()).toEqual([1, 2]);
  });

  it("returns an empty array for no deleted ids", () => {
    expect(buildDeletions([], cache([zt("a", 1)]))).toEqual([]);
  });
});

describe("buildResurrections", () => {
  const payloads = (txs: ZenTransaction[]) =>
    Object.fromEntries(txs.map((t) => [t.id, t]));
  const mint = () => "NEW";

  it("re-creates a restored, purged payload under a NEW id (deleted:false, fresh changed)", () => {
    const snap = zt("a", 7, true); // snapshot may carry deleted=true
    const out = buildResurrections(payloads([snap]), [], cache([]), 1234, mint);
    expect(out).toHaveLength(1);
    expect(out[0].oldId).toBe("a");
    expect(out[0].tx).toMatchObject({
      id: "NEW",
      user: 7,
      deleted: false,
      changed: 1234,
    });
  });

  it("skips ids still hidden locally (in deletedIds)", () => {
    const snap = zt("a", 7);
    expect(buildResurrections(payloads([snap]), ["a"], cache([]), 1, mint)).toEqual([]);
  });

  it("skips ids the cloud still has LIVE (deletion never pushed)", () => {
    const snap = zt("a", 7);
    expect(
      buildResurrections(payloads([snap]), [], cache([zt("a", 7)]), 1, mint)
    ).toEqual([]);
  });

  it("resurrects an id that's in cache only as a deleted tombstone", () => {
    const snap = zt("a", 7);
    // full sync returns the deleted row as deleted:true → must NOT count
    // as 'present' in the cloud
    const out = buildResurrections(
      payloads([snap]),
      [],
      cache([zt("a", 7, true)]),
      1,
      mint
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ oldId: "a", tx: { id: "NEW", deleted: false } });
  });

  it("returns an empty array when there are no snapshots", () => {
    expect(buildResurrections({}, [], cache([]), 1, mint)).toEqual([]);
  });

  it("mints a distinct new id per resurrection, preserving oldId", () => {
    const out = buildResurrections(
      payloads([zt("a", 1), zt("b", 1)]),
      [],
      cache([]),
      1,
      (oldId) => `new-${oldId}`
    );
    expect(out.map((r) => r.tx.id).sort()).toEqual(["new-a", "new-b"]);
    expect(out.map((r) => r.oldId).sort()).toEqual(["a", "b"]);
  });

  it("is idempotent: skips when the deterministic copy is already live", () => {
    // newId for "a" is "COPY"; it already exists live in the cloud → no dup
    const out = buildResurrections(
      payloads([zt("a", 1)]),
      [],
      cache([zt("COPY", 1)]),
      1,
      () => "COPY"
    );
    expect(out).toEqual([]);
  });

  it("default deterministic id: stable, uuid-shaped, differs from input", () => {
    const a = resurrectionId("4ae9985a-e80b-47ee-8a2b-1dcc6def84bf");
    const b = resurrectionId("4ae9985a-e80b-47ee-8a2b-1dcc6def84bf");
    expect(a).toBe(b); // deterministic
    expect(a).not.toBe("4ae9985a-e80b-47ee-8a2b-1dcc6def84bf");
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(resurrectionId("other")).not.toBe(a); // different seed → different id
  });
});

// ── Kind-flip tests (Phase 2: expense ↔ income ↔ refund) ─────────────

const ACC = "acc-1";
/** A single-account, same-currency transaction in the shape Zenmoney
 *  returns. `outcome>0` → expense; `income>0` → income/refund. */
function fullTx(p: Partial<ZenTransaction>): ZenTransaction {
  return {
    id: "t1",
    user: 1,
    deleted: false,
    changed: 100,
    outcome: 0,
    income: 0,
    outcomeAccount: ACC,
    incomeAccount: ACC,
    outcomeInstrument: 2,
    incomeInstrument: 2,
    opOutcome: 0,
    opIncome: 0,
    outcomeBankID: null,
    incomeBankID: null,
    tag: null,
    ...p,
  } as ZenTransaction;
}

function flipCache(t: ZenTransaction): ZenCache {
  return {
    serverTimestamp: 0,
    instruments: [{ id: 2, shortTitle: "RUB" } as ZenInstrument],
    accounts: [{ id: ACC, title: "Карта" } as ZenAccount],
    tags: [],
    merchants: [],
    transactions: [t],
    user: [],
  };
}

function pushOne(t: ZenTransaction, edit: TransactionEdit) {
  return buildPushItems({ [t.id]: edit }, flipCache(t));
}

describe("buildPushItems — kind flips", () => {
  it("flips expense → income: amount moves to the income leg", () => {
    const { toPush, skipped } = pushOne(fullTx({ outcome: 500 }), { kind: "income" });
    expect(skipped).toHaveLength(0);
    expect(toPush).toHaveLength(1);
    expect(toPush[0].zen.income).toBe(500);
    expect(toPush[0].zen.outcome).toBe(0);
    expect(toPush[0].zen.incomeAccount).toBe(ACC);
  });

  it("flips income → expense: amount moves to the outcome leg", () => {
    const { toPush } = pushOne(fullTx({ income: 89 }), { kind: "expense" });
    expect(toPush[0].zen.outcome).toBe(89);
    expect(toPush[0].zen.income).toBe(0);
  });

  it("flips expense → refund onto the income leg", () => {
    const { toPush, skipped } = pushOne(fullTx({ outcome: 250 }), { kind: "refund" });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.income).toBe(250);
    expect(toPush[0].zen.outcome).toBe(0);
  });

  it("does NOT touch legs when only the amount changes (no kind flip)", () => {
    const { toPush } = pushOne(fullTx({ outcome: 100 }), { amount: 150 });
    expect(toPush[0].zen.outcome).toBe(150);
    expect(toPush[0].zen.income).toBe(0);
  });

  it("refuses a flip to «transfer» with no second account (same account)", () => {
    // flipCache has a single account, so source === destination.
    const { toPush, skipped } = pushOne(fullTx({ outcome: 100 }), { kind: "transfer" });
    expect(toPush).toHaveLength(0);
    expect(skipped[0].reason).toMatch(/невозможен|тот же/i);
  });

  it("carries the op-amount when flipping an FX row (expense → income)", () => {
    // "spent $10 from a RUB card": outcome=900 RUB, opOutcome=10 USD (instr 3).
    const fx = fullTx({ outcome: 900, opOutcome: 10, opOutcomeInstrument: 3 });
    const { toPush, skipped } = pushOne(fx, { kind: "income" });
    expect(skipped).toHaveLength(0);
    const z = toPush[0].zen;
    expect(z.income).toBe(900);
    expect(z.incomeInstrument).toBe(2);
    expect(z.opIncome).toBe(10);
    expect(z.opIncomeInstrument).toBe(3);
    expect(z.outcome).toBe(0);
    expect(z.opOutcome).toBe(0);
    expect(z.opOutcomeInstrument).toBeNull();
  });

  it("carries the op-amount when flipping an FX row (income → expense)", () => {
    const fx = fullTx({ income: 900, opIncome: 10, opIncomeInstrument: 3 });
    const { toPush } = pushOne(fx, { kind: "expense" });
    const z = toPush[0].zen;
    expect(z.outcome).toBe(900);
    expect(z.opOutcome).toBe(10);
    expect(z.opOutcomeInstrument).toBe(3);
    expect(z.income).toBe(0);
    expect(z.opIncome).toBe(0);
  });

  it("does not falsely treat an ordinary expense (opOutcome: 0) as FX", () => {
    const { toPush, skipped } = pushOne(fullTx({ outcome: 100, opOutcome: 0 }), { kind: "income" });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.income).toBe(100);
    expect(toPush[0].zen.opIncome).toBe(0);
  });
});

// Multi-account / multi-currency cache: Карта & Наличные are both RUB
// (instrument 2), Долларовый is USD (instrument 3).
function multiCache(t: ZenTransaction): ZenCache {
  return {
    serverTimestamp: 0,
    instruments: [
      { id: 2, shortTitle: "RUB" } as ZenInstrument,
      { id: 3, shortTitle: "USD" } as ZenInstrument,
    ],
    accounts: [
      { id: "acc-1", title: "Карта", instrument: 2 } as ZenAccount,
      { id: "acc-2", title: "Наличные", instrument: 2 } as ZenAccount,
      { id: "acc-3", title: "Долларовый", instrument: 3 } as ZenAccount,
    ],
    tags: [{ id: "tag-eda", title: "Еда" } as ZenTag],
    merchants: [],
    transactions: [t],
    user: [],
  };
}
const pushIn = (t: ZenTransaction, edit: TransactionEdit) =>
  buildPushItems({ [t.id]: edit }, multiCache(t));

/** A single-currency transfer (acc-1 → acc-2, both RUB / instrument 2). */
function transferTx(p: Partial<ZenTransaction> = {}): ZenTransaction {
  return {
    id: "t1",
    user: 1,
    deleted: false,
    changed: 100,
    outcome: 500,
    income: 500,
    outcomeAccount: "acc-1",
    incomeAccount: "acc-2",
    outcomeInstrument: 2,
    incomeInstrument: 2,
    opOutcome: 0,
    opIncome: 0,
    outcomeBankID: null,
    incomeBankID: null,
    tag: null,
    ...p,
  } as ZenTransaction;
}

describe("buildPushItems — счета с одинаковыми названиями", () => {
  // Два счёта «Т-Банк»: правка с номером уходит на тот, что выбран, а не на
  // первый попавшийся по названию.
  function twinCache(t: ZenTransaction): ZenCache {
    return {
      ...multiCache(t),
      accounts: [
        { id: "acc-1", title: "Т-Банк", instrument: 2 } as ZenAccount,
        { id: "acc-2", title: "Т-Банк", instrument: 2 } as ZenAccount,
      ],
    };
  }

  it("перенос на второй одноимённый счёт — по номеру", () => {
    const t = fullTx({ outcome: 500, outcomeAccount: "acc-1", incomeAccount: "acc-1" });
    const { toPush, skipped } = buildPushItems(
      { [t.id]: { account: "Т-Банк", accountId: "acc-2" } },
      twinCache(t)
    );
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.outcomeAccount).toBe("acc-2");
    expect(toPush[0].zen.incomeAccount).toBe("acc-2");
  });

  it("правка без смены счёта не трогает счёт, даже если название совпадает с другим", () => {
    const t = fullTx({ outcome: 500, outcomeAccount: "acc-2", incomeAccount: "acc-2" });
    const { toPush } = buildPushItems({ [t.id]: { comment: "x" } }, twinCache(t));
    expect(toPush[0].zen.outcomeAccount).toBe("acc-2");
  });

  it("перевод между двумя одноимёнными счетами", () => {
    const t = fullTx({ outcome: 500, outcomeAccount: "acc-1", incomeAccount: "acc-1" });
    const { toPush, skipped } = buildPushItems(
      {
        [t.id]: {
          kind: "transfer",
          outcomeAccount: "Т-Банк",
          outcomeAccountId: "acc-1",
          incomeAccount: "Т-Банк",
          incomeAccountId: "acc-2",
        },
      },
      twinCache(t)
    );
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.outcomeAccount).toBe("acc-1");
    expect(toPush[0].zen.incomeAccount).toBe("acc-2");
  });
});

describe("buildPushItems — account change", () => {
  it("moves both legs to the new same-currency account", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), { account: "Наличные" });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.outcomeAccount).toBe("acc-2");
    expect(toPush[0].zen.incomeAccount).toBe("acc-2");
  });

  it("builds an FX row when moving to a different-currency account", () => {
    // RUB expense 500 → USD account, new sum 6 USD. Original 500 RUB becomes
    // the operational (op) side.
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), {
      account: "Долларовый",
      amount: 6,
    });
    expect(skipped).toHaveLength(0);
    const z = toPush[0].zen;
    expect(z.outcome).toBe(6);
    expect(z.outcomeInstrument).toBe(3); // USD (new account)
    expect(z.outcomeAccount).toBe("acc-3");
    expect(z.opOutcome).toBe(500); // original sum
    expect(z.opOutcomeInstrument).toBe(2); // RUB (original)
  });

  it("skips a cross-currency move with no new-currency amount", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), { account: "Долларовый" });
    expect(toPush).toHaveLength(0);
    expect(skipped[0].reason).toMatch(/сумму в валюте нового счёта|сумма в валюте нового счёта/i);
  });

  it("skips an unknown account", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), { account: "Депозит" });
    expect(toPush).toHaveLength(0);
    expect(skipped[0].reason).toMatch(/не найден/i);
  });

  it("time-of-day edit RECREATES (new id + created) instead of in-place — Zenmoney ignores a changed `created` on an existing row", () => {
    const iso = "2026-06-14T09:30:00.000Z";
    const { toPush, recreates, skipped } = pushIn(
      fullTx({ outcome: 500, created: 111 }),
      { createdAt: iso }
    );
    expect(skipped).toHaveLength(0);
    // NOT an in-place update…
    expect(toPush).toHaveLength(0);
    // …but a delete-old + create-new-id pair.
    expect(recreates).toHaveLength(1);
    expect(recreates[0].oldId).toBe("t1");
    expect(recreates[0].tx.id).not.toBe("t1");
    expect(recreates[0].tx.created).toBe(Math.floor(Date.parse(iso) / 1000));
    expect(recreates[0].tx.deleted).toBe(false);
    // Non-time fields still carried on the recreated tx.
    expect(recreates[0].tx.outcome).toBe(500);
  });

  it("a NON-time edit still updates in place (same id, no recreate)", () => {
    const { toPush, recreates, skipped } = pushIn(
      fullTx({ outcome: 500, created: 111, comment: null }),
      { comment: "новая заметка" }
    );
    expect(skipped).toHaveLength(0);
    expect(recreates).toHaveLength(0);
    expect(toPush).toHaveLength(1);
    expect(toPush[0].id).toBe("t1");
    expect(toPush[0].zen.comment).toBe("новая заметка");
    expect(toPush[0].zen.created).toBe(111); // unchanged
  });

  it("leaves created untouched when the edited createdAt is invalid", () => {
    const { toPush } = pushIn(fullTx({ outcome: 500, created: 111 }), {
      createdAt: "not-a-date",
    });
    expect(toPush[0].zen.created).toBe(111);
  });

  it("does not trigger when the account equals the original (no-op)", () => {
    // Original is on Карта (acc-1); editing account back to «Карта» is a no-op.
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), { account: "Карта" });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.outcomeAccount).toBe("acc-1");
  });

  it("handles account change + kind flip together", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), {
      kind: "income",
      account: "Наличные",
    });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.income).toBe(500);
    expect(toPush[0].zen.outcome).toBe(0);
    expect(toPush[0].zen.incomeAccount).toBe("acc-2");
    expect(toPush[0].zen.outcomeAccount).toBe("acc-2");
  });

  it("handles account change + currency change together (RUB→USD account)", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), {
      currency: "USD",
      account: "Долларовый",
    });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.outcomeInstrument).toBe(3);
    expect(toPush[0].zen.outcomeAccount).toBe("acc-3");
    expect(toPush[0].zen.incomeAccount).toBe("acc-3");
  });
});

describe("buildPushItems — flip to transfer", () => {
  it("builds both legs for a single-currency transfer (expense → transfer)", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), {
      kind: "transfer",
      account: "Карта",
      outcomeAccount: "Карта",
      incomeAccount: "Наличные",
    });
    expect(skipped).toHaveLength(0);
    const z = toPush[0].zen;
    expect(z.outcome).toBe(500);
    expect(z.income).toBe(500);
    expect(z.outcomeAccount).toBe("acc-1");
    expect(z.incomeAccount).toBe("acc-2");
    expect(z.outcomeInstrument).toBe(2);
    expect(z.incomeInstrument).toBe(2);
    expect(z.tag).toBeNull();
    expect(z.opOutcome).toBe(0);
    expect(z.opIncome).toBe(0);
  });

  it("takes the amount from the income leg (income → transfer)", () => {
    const { toPush } = pushIn(fullTx({ income: 300 }), {
      kind: "transfer",
      outcomeAccount: "Карта",
      incomeAccount: "Наличные",
    });
    expect(toPush[0].zen.outcome).toBe(300);
    expect(toPush[0].zen.income).toBe(300);
  });

  it("applies a new transfer amount to both legs", () => {
    const { toPush } = pushIn(transferTx(), { amount: 777 });
    expect(toPush[0].zen.outcome).toBe(777);
    expect(toPush[0].zen.income).toBe(777);
  });

  it("builds a cross-currency transfer when the destination amount is given", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), {
      kind: "transfer",
      outcomeAccount: "Карта",
      incomeAccount: "Долларовый",
      incomeAmount: 5,
      incomeCurrency: "USD",
    });
    expect(skipped).toHaveLength(0);
    const z = toPush[0].zen;
    expect(z.outcome).toBe(500);
    expect(z.outcomeInstrument).toBe(2); // RUB
    expect(z.income).toBe(5);
    expect(z.incomeInstrument).toBe(3); // USD
    expect(z.opOutcome).toBe(0);
    expect(z.opIncome).toBe(0);
  });

  it("skips a cross-currency transfer with no destination amount", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), {
      kind: "transfer",
      outcomeAccount: "Карта",
      incomeAccount: "Долларовый",
    });
    expect(toPush).toHaveLength(0);
    expect(skipped[0].reason).toMatch(/сумм[ау] зачисления/i);
  });

  it("skips a transfer to the same account", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), {
      kind: "transfer",
      outcomeAccount: "Карта",
      incomeAccount: "Карта",
    });
    expect(toPush).toHaveLength(0);
    expect(skipped[0].reason).toMatch(/невозможен|тот же/i);
  });

  it("skips when an account is not found", () => {
    const { toPush, skipped } = pushIn(fullTx({ outcome: 500 }), {
      kind: "transfer",
      outcomeAccount: "Карта",
      incomeAccount: "Депозит",
    });
    expect(toPush).toHaveLength(0);
    expect(skipped[0].reason).toMatch(/не найден/i);
  });

  it("flips an FX (op-amount) row to a transfer, dropping the op pair", () => {
    // The old single-leg op-amounts are irrelevant once it's a transfer —
    // both legs live in their accounts' currencies. So it builds, op = 0.
    const { toPush, skipped } = pushIn(
      fullTx({ outcome: 900, opOutcome: 10, opOutcomeInstrument: 3 }),
      {
        kind: "transfer",
        account: "Карта",
        outcomeAccount: "Карта",
        incomeAccount: "Наличные",
      }
    );
    expect(skipped).toHaveLength(0);
    const z = toPush[0].zen;
    expect(z.outcome).toBe(900);
    expect(z.income).toBe(900);
    expect(z.opOutcome).toBe(0);
    expect(z.opIncome).toBe(0);
    expect(z.opOutcomeInstrument).toBeNull();
  });

  it("still refuses editing an EXISTING transfer that carries op-amounts", () => {
    // Op-amounts on a real transfer carry per-leg FX info we don't rebuild.
    const { toPush, skipped } = pushIn(
      transferTx({ opOutcome: 5, opOutcomeInstrument: 3 }),
      { amount: 600 }
    );
    expect(toPush).toHaveLength(0);
    expect(skipped[0].reason).toMatch(/мультивалют|валют/i);
  });

  it("edits the accounts of an existing transfer (transfer → transfer)", () => {
    // Swap source/destination — both RUB, so it's allowed.
    const { toPush, skipped } = pushIn(transferTx(), {
      outcomeAccount: "Наличные",
      incomeAccount: "Карта",
    });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.outcomeAccount).toBe("acc-2");
    expect(toPush[0].zen.incomeAccount).toBe("acc-1");
  });
});

describe("buildPushItems — transfer collapse", () => {
  it("collapses transfer → expense onto the outcome leg", () => {
    const { toPush, skipped } = pushIn(transferTx(), { kind: "expense" });
    expect(skipped).toHaveLength(0);
    const z = toPush[0].zen;
    expect(z.outcome).toBe(500);
    expect(z.income).toBe(0);
    expect(z.outcomeAccount).toBe("acc-1");
    expect(z.incomeAccount).toBe("acc-1");
  });

  it("collapses transfer → income onto the income leg", () => {
    const { toPush } = pushIn(transferTx(), { kind: "income" });
    const z = toPush[0].zen;
    expect(z.income).toBe(500);
    expect(z.outcome).toBe(0);
    expect(z.outcomeAccount).toBe("acc-2");
    expect(z.incomeAccount).toBe("acc-2");
  });

  it("collapses to a chosen account (transfer → expense + account)", () => {
    const { toPush } = pushIn(transferTx(), { kind: "expense", account: "Наличные" });
    expect(toPush[0].zen.outcomeAccount).toBe("acc-2");
    expect(toPush[0].zen.incomeAccount).toBe("acc-2");
  });

  it("resolves a category when collapsing transfer → expense", () => {
    const { toPush, skipped } = pushIn(transferTx(), {
      kind: "expense",
      category: "Еда",
    });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.tag).toEqual(["tag-eda"]);
  });

  // Перевод → расход вместе с местом платежа: раньше эта ветка контрагента
  // не переносила, и он пропадал после синхронизации.
  it("carries a free-text counterparty when collapsing transfer → expense", () => {
    const { toPush, skipped } = pushIn(transferTx(), { kind: "expense", category: "Еда", brand: "Ларёк у дома" });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.payee).toBe("Ларёк у дома");
    expect(toPush[0].zen.merchant).toBeNull();
  });

  it("links a known counterparty when collapsing transfer → expense", () => {
    const t = transferTx();
    const cache = { ...multiCache(t), merchants: [{ id: "m-pyat", title: "Пятёрочка" }] as unknown as ZenCache["merchants"] };
    const { toPush, skipped } = buildPushItems({ [t.id]: { kind: "expense", category: "Еда", brand: "Пятёрочка" } }, cache);
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.merchant).toBe("m-pyat");
  });
});

describe("buildPushItems — clear category («Без категории»)", () => {
  const catCache = (t: ZenTransaction): ZenCache => ({
    serverTimestamp: 0,
    instruments: [{ id: 2, shortTitle: "RUB" } as ZenInstrument],
    accounts: [{ id: ACC, title: "Карта" } as ZenAccount],
    tags: [{ id: "t-food", title: "Еда", parent: null, archive: false } as ZenTag],
    merchants: [],
    transactions: [t],
    user: [],
  });

  it("maps a category edit to «Без категории» to a tag-less push, not a lookup", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food"] });
    const { toPush, skipped } = buildPushItems(
      { x: { category: NO_CATEGORY, subcategory: null } as TransactionEdit },
      catCache(t)
    );
    expect(skipped).toHaveLength(0);
    expect(toPush).toHaveLength(1);
    expect(toPush[0].zen.tag).toBeNull();
  });

  it("treats an empty-string category as «no tag» too", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food"] });
    const { toPush } = buildPushItems(
      { x: { category: "" } as TransactionEdit },
      catCache(t)
    );
    expect(toPush[0].zen.tag).toBeNull();
  });

  it("still resolves a real category and still skips a genuinely-missing one", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: null });
    const ok = buildPushItems({ x: { category: "Еда" } as TransactionEdit }, catCache(t));
    expect(ok.toPush[0].zen.tag).toEqual(["t-food"]);
    const miss = buildPushItems({ x: { category: "Призрак" } as TransactionEdit }, catCache(t));
    expect(miss.toPush).toHaveLength(0);
    expect(miss.skipped[0].reason).toMatch(/не найдена/);
  });
});

describe("Категория операции из справочника", () => {
  const choice = { category: "Госуслуги", subcategory: "НДФЛ" };
  function withTags(tx = fullTx({ outcome: 100 })) {
    const c = multiCache(tx);
    c.tags.push(
      { id: "tax", title: " Госуслуги\u00a0", parent: null } as ZenTag,
      { id: "other", title: "НДФЛ", parent: "tag-eda" } as ZenTag,
      { id: "old", title: "НДФЛ", parent: "tax", archive: true } as ZenTag,
      { id: "child", title: "НДФЛ ", parent: "tax", showOutcome: true } as ZenTag,
    );
    return c;
  }

  it("при смене типа и суммы выбирает подкатегорию нужной ветки, как и проверка правил", () => {
    const c = withTags(fullTx({ income: 100 }));
    const result = buildPushItems({ t1: { ...choice, amount: 9, kind: "expense" } }, c);
    expect(result.skipped).toEqual([]);
    expect(result.toPush[0].zen).toMatchObject({ outcome: 9, income: 0, tag: ["child"] });
    expect(makeCategoryChecker(c.tags)(choice.category, choice.subcategory)).toBe(true);
    expect(makeKindChecks(c).categorySides(choice.category, choice.subcategory)?.outcome).toBe(true);
  });

  it("применяет тот же поиск к переводу, правке одной подкатегории и дополнительным тегам", () => {
    const transfer = buildPushItems({ t1: { ...choice, kind: "expense" } }, withTags(transferTx()));
    expect(transfer.toPush[0]?.zen.tag).toEqual(["child"]);
    const c = withTags(fullTx({ outcome: 100, tag: ["tax"] }));
    expect(buildPushItems({ t1: { subcategory: "НДФЛ" } }, c).toPush[0]?.zen.tag).toEqual(["child"]);
    expect(buildPushItems({ t1: { extraCategories: ["Госуслуги / НДФЛ"] } }, c)
      .toPush[0]?.zen.tag).toEqual(["tax", "child"]);
  });

  it("не выбирает случайный ID при совпадающих названиях", () => {
    const c = withTags();
    c.tags.push({ id: "another", title: "НДФЛ", parent: "tax" } as ZenTag);
    const result = buildPushItems({ t1: choice }, c);
    expect(result.toPush).toEqual([]);
    expect(result.skipped[0].reason).toMatch(/несколько/i);
    expect(makeCategoryChecker(c.tags)(choice.category, choice.subcategory)).toBe(false);
  });

  it("разбирает путь в одном поле, сохраняя буквальное название со слешем", () => {
    const c = withTags();
    const patch = { t1: { category: "Госуслуги / НДФЛ" } };
    expect(buildPushItems(patch, c).toPush[0]?.zen.tag).toEqual(["child"]);
    c.tags.push({ id: "literal", title: patch.t1.category, parent: null } as ZenTag);
    expect(buildPushItems(patch, c).toPush[0]?.zen.tag).toEqual(["literal"]);
  });

  it("правка только подкатегории привязана к исходному родителю", () => {
    const c = withTags(fullTx({ outcome: 100, tag: ["tax"] }));
    c.tags.push(
      { id: "twin", title: "Госуслуги", parent: null } as ZenTag,
      { id: "other-child", title: "НДФЛ", parent: "twin" } as ZenTag,
    );
    const patch = { t1: { subcategory: "НДФЛ" } };
    expect(buildPushItems(patch, c).toPush[0]?.zen.tag).toEqual(["child"]);
    c.transactions[0].tag = null;
    expect(buildPushItems(patch, c).skipped[0].reason).toContain("определить категорию");
  });

  it("не подставляет тёзку из другой ветки и не предполагает удаление или архив", () => {
    const c = withTags();
    c.tags = c.tags.filter((t) => t.id !== "child");
    const result = buildPushItems({ t1: choice }, c);
    expect(result.toPush).toEqual([]);
    expect(result.skipped[0].reason).toContain("Госуслуги / НДФЛ");
    expect(result.skipped[0].reason).toContain("справочнике");
    expect(result.skipped[0].reason).not.toMatch(/удал|архив/);
  });
});

describe("buildPushItems — вторые категории (#69)", () => {
  const tags = [
    { id: "t-food", title: "Еда", parent: null, archive: false },
    { id: "t-cafe", title: "Кафе", parent: "t-food", archive: false },
    { id: "t-home", title: "Дом", parent: null, archive: false },
    { id: "t-vac", title: "Отпуск", parent: null, archive: false },
    { id: "t-trip", title: "Путешествия", parent: null, archive: false },
    { id: "t-italy", title: "Италия", parent: "t-trip", archive: false },
  ] as ZenTag[];
  const multiCache = (t: ZenTransaction): ZenCache => ({
    serverTimestamp: 0,
    instruments: [{ id: 2, shortTitle: "RUB" } as ZenInstrument],
    accounts: [{ id: ACC, title: "Карта" } as ZenAccount],
    tags,
    merchants: [],
    transactions: [t],
    user: [],
  });
  const push = (t: ZenTransaction, edit: TransactionEdit) =>
    buildPushItems({ [t.id]: edit }, multiCache(t));

  it("смена основной категории вторые не стирает", () => {
    // Сама ошибка: раньше в облако уезжал один тег, и «Отпуск» пропадал молча.
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food", "t-vac"] });
    const { toPush, skipped } = push(t, { category: "Дом", subcategory: null });
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.tag).toEqual(["t-home", "t-vac"]);
  });

  it("смена одной подкатегории вторые тоже не стирает", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food", "t-vac"] });
    const { toPush } = push(t, { subcategory: "Кафе" });
    expect(toPush[0].zen.tag).toEqual(["t-cafe", "t-vac"]);
  });

  it("правка вторых меняет только вторые, основная остаётся", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food", "t-vac"] });
    const { toPush } = push(t, { extraCategories: ["Путешествия / Италия"] });
    expect(toPush[0].zen.tag).toEqual(["t-food", "t-italy"]);
  });

  it("пустой список вторых оставляет одну основную", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food", "t-vac"] });
    const { toPush } = push(t, { extraCategories: [] });
    expect(toPush[0].zen.tag).toEqual(["t-food"]);
  });

  it("основная среди вторых и повторы в облако не уезжают", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food"] });
    const { toPush } = push(t, { extraCategories: ["Еда", "Отпуск", "Отпуск"] });
    expect(toPush[0].zen.tag).toEqual(["t-food", "t-vac"]);
  });

  it("снять основную при вторых нельзя — иначе основной молча станет «Отпуск»", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food", "t-vac"] });
    const { toPush, skipped } = push(t, { category: NO_CATEGORY, subcategory: null });
    expect(toPush).toHaveLength(0);
    expect(skipped[0].reason).toMatch(/Отпуск/);
  });

  it("незнакомая вторая категория не отправляется", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food"] });
    const { toPush, skipped } = push(t, { extraCategories: ["Призрак"] });
    expect(toPush).toHaveLength(0);
    expect(skipped[0].reason).toMatch(/не найдена/);
  });

  it("правка без категорий теги не трогает", () => {
    const t = fullTx({ id: "x", outcome: 500, tag: ["t-food", "t-vac"] });
    const { toPush } = push(t, { comment: "ужин" });
    expect(toPush[0].zen.tag).toEqual(["t-food", "t-vac"]);
  });
});

// Правила — не отдельный канал в облако: кнопка «Применить правила» кладёт
// патчи в тот же слой правок, что и редактор операции, а отсюда их забирает
// тот же `buildPushItems`. Тест держит этот стык: патч берётся не руками, а из
// настоящего `buildRulePlan`, поэтому изменение его формы уронит проверку.
describe("buildPushItems — правки, записанные правилами", () => {
  const ruleCache = (t: ZenTransaction): ZenCache => ({
    serverTimestamp: 0,
    instruments: [{ id: 2, shortTitle: "RUB" } as ZenInstrument],
    accounts: [{ id: ACC, title: "Карта" } as ZenAccount],
    tags: [
      { id: "t-prod", title: "Продукты", parent: null, archive: false } as ZenTag,
      { id: "t-eda", title: "Еда дома", parent: null, archive: false } as ZenTag,
    ],
    merchants: [],
    transactions: [t],
    user: [],
  });

  const rule: StoredRule = {
    id: "r1",
    enabled: true,
    title: "",
    conditions: [
      { field: "payee", op: "contains", value: "Магнит", caseInsensitive: true },
    ],
    join: "and",
    actions: [
      { kind: "setCategory", value: "Еда дома" },
      { kind: "setComment", value: "по правилу" },
    ],
    createdAt: "",
  };

  /** Операция, как её отдаёт Дзен-мани: своя категория, пустой комментарий. */
  const local = {
    id: "x",
    date: "2026-07-01",
    category: "Продукты",
    subcategory: null,
    categoryFull: "Продукты",
    categoryOriginal: "Продукты",
    subcategoryOriginal: null,
    categoryFullOriginal: "Продукты",
    payee: "Магнит у дома",
    payeeOriginal: "Магнит у дома",
    comment: "",
    outcomeAccount: "Карта",
    outcomeAmount: 500,
    outcomeCurrency: "RUB",
    incomeAccount: "",
    incomeAmount: 0,
    incomeCurrency: "RUB",
    kind: "expense",
    amount: 500,
    currency: "RUB",
    account: "Карта",
    amountBase: 500,
  } as Transaction;

  it("патч из плана правил уезжает тем же путём: категория — тегом, комментарий — текстом", () => {
    const plan = buildRulePlan([local], [rule], new Set(["r1"]), {}, new Set(), null);
    expect(plan.pending).toHaveLength(1);

    const { toPush, skipped } = buildPushItems(
      { x: plan.pending[0].patch },
      ruleCache(fullTx({ id: "x", outcome: 500, tag: ["t-prod"] }))
    );

    expect(skipped).toHaveLength(0);
    expect(toPush).toHaveLength(1);
    expect(toPush[0].zen.tag).toEqual(["t-eda"]);
    expect(toPush[0].zen.comment).toBe("по правилу");
  });

  it("ссылается на контрагента, заведённого локально: он едет в этом же запросе", () => {
    const t = fullTx({ id: "x", outcome: 500 });
    const { toPush, skipped } = buildPushItems(
      { x: { brand: "Новый контрагент" } as TransactionEdit },
      ruleCache(t),
      100,
      undefined,
      [{ id: "cp-draft-1", title: "Новый контрагент" }]
    );
    expect(skipped).toHaveLength(0);
    expect(toPush[0].zen.merchant).toBe("cp-draft-1");
  });

  it("при совпадении названия предпочитает контрагента из облака, а не черновик", () => {
    const t = fullTx({ id: "x", outcome: 500 });
    const cache = ruleCache(t);
    cache.merchants = [{ id: "m-cloud", title: "Магнит" } as never];
    const { toPush } = buildPushItems(
      { x: { brand: "Магнит" } as TransactionEdit },
      cache,
      100,
      undefined,
      [{ id: "cp-draft-2", title: "Магнит" }]
    );
    expect(toPush[0].zen.merchant).toBe("m-cloud");
  });

  it("при смене регистра выбирает запись с точным написанием", () => {
    const t = fullTx({ id: "x", outcome: 500, merchant: "upper", payee: "Кофе из выписки" });
    const cache = ruleCache(t);
    cache.merchants = [
      { id: "upper", title: "TASTY COFFEE", user: t.user, changed: t.changed },
      { id: "mixed", title: "Tasty Coffee", user: t.user, changed: t.changed },
    ];
    const { toPush } = buildPushItems({ x: { brand: " Tasty Coffee " } }, cache);
    expect(toPush[0].zen).toMatchObject({ merchant: "mixed", payee: "Кофе из выписки" });
  });

  it("получателя от правила отправляет мерчантом, как и правку из редактора", () => {
    const withPayee: StoredRule = {
      ...rule,
      actions: [{ kind: "setPayee", value: "Магнит" }],
    };
    const plan = buildRulePlan([local], [withPayee], new Set(["r1"]), {}, new Set(), null);
    expect(plan.pending[0].patch.brand).toBe("Магнит");

    const cacheWithMerchant = ruleCache(fullTx({ id: "x", outcome: 500 }));
    cacheWithMerchant.merchants = [{ id: "m-1", title: "Магнит" } as never];
    const { toPush } = buildPushItems({ x: plan.pending[0].patch }, cacheWithMerchant);
    expect(toPush[0].zen.merchant).toBe("m-1");
  });
});

describe("reconcilePendingEdits — перезагрузка во время отправки", () => {
  const old = (id: string) => fullTx({ id, outcome: 20, viewed: true, comment: "До" });
  const changed = (id: string) => ({ ...old(id), comment: "После", changed: 200 });
  const deleted = new Set<string>();
  const disputed = { conflict: { fields: ["comment" as const], cloud: { comment: "С телефона" } } };

  it("сохраняет правку удалённой операции и отправляет независимое изменение", () => {
    const current = cache([old("a")]);
    const patch = { comment: "Новый" };
    const built = buildPushItems({ a: patch, b: patch }, current, 300);
    const conflict = { ...disputed.conflict, deleted: mappedTx({ id: "b" }) };
    const result = reconcilePendingEdits(built, { b: { conflict } }, current, deleted, {});
    expect([...result.conflicts]).toEqual(["b"]);
    expect(result.confirmed).toEqual([]);
    expect(result.pending.map(x => x.id)).toEqual(["a"]);
  });

  it("различает принятую правку, конфликт и недоставленную правку внутри одной группы", () => {
    const incoming = [changed("a"), { ...changed("b"), comment: "С телефона" }];
    const current = cache([...incoming, old("c")]);
    const patch = { comment: "После" };
    const built = buildPushItems({ a: patch, b: patch, c: patch }, current, 300);
    const result = reconcilePendingEdits(built, { b: disputed }, current, deleted, {});
    expect(result.confirmed).toEqual(["a"]);
    expect([...result.conflicts]).toEqual(["b"]);
    expect(result.pending.map(x => x.id)).toEqual(["c"]);
  });

  it("проверяет и привязку к контрагенту, и комментарий, сохраняя прочие изменения из облака", () => {
    const incoming = [
      { ...changed("a"), merchant: "new", outcome: 42 },
      { ...changed("b"), merchant: null, payee: "Кофе" },
      { ...changed("c"), merchant: "new", comment: "Другое" },
    ];
    const current = { ...flipCache(incoming[0]), transactions: incoming };
    const patch = { brand: "Кофе", comment: "После" };
    const built = buildPushItems({ a: patch, b: patch, c: patch }, current, 300, undefined,
      [{ id: "new", title: "Кофе" }]);
    const result = reconcilePendingEdits(built, { b: disputed, c: disputed }, current, deleted, {});
    expect(result.confirmed).toEqual(["a"]);
    expect([...result.conflicts]).toEqual(["b", "c"]);
  });

  it("подтверждает совпадение при пустом ответе только после успешной сверки", () => {
    const current = cache([changed("a")]);
    const built = buildPushItems({ a: { comment: "После" } }, current);
    expect(reconcilePendingEdits(built, {}, current, deleted, {}).confirmed).toEqual(["a"]);
    expect(reconcilePendingEdits(built, {}, undefined, deleted, {}).confirmed).toEqual([]);
  });

  it("не засчитывает черновики, локальные удаления и удалённые в облаке операции", () => {
    const current = cache([changed("a"), changed("b"), { ...changed("c"), deleted: true }]);
    const patch = { comment: "После" };
    const built = buildPushItems({ a: patch, b: patch, c: patch }, current);
    const result = reconcilePendingEdits(built, {}, current, new Set(["b"]), { a: old("a") });
    expect(result.confirmed).toEqual([]);
    expect(result.pending.map(x => x.id)).toEqual(["a"]);
    expect(built.gone).toEqual(["c"]);
  });
});

describe("buildTagPush", () => {
  const tags: ZenTag[] = [
    { id: "t1", title: "Аренда", required: null, color: 1 } as unknown as ZenTag,
    { id: "t2", title: "Кафе", required: false, color: 2 } as unknown as ZenTag,
  ];

  it("emits a changed tag with the new required + stamp, preserving other fields", () => {
    const { tags: out, skipped } = buildTagPush(
      { t1: { required: true } },
      tags,
      555
    );
    expect(skipped).toEqual([]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: "t1",
      title: "Аренда", // untouched fields survive
      color: 1,
      required: true,
      changed: 555,
    });
  });

  it("drops a no-op edit (value already matches cache)", () => {
    const { tags: out } = buildTagPush({ t2: { required: false } }, tags, 1);
    expect(out).toEqual([]);
  });

  it("правка, совпавшая с облаком, — в `satisfied`: с очереди её снимают, а не держат вечно", () => {
    const out = buildTagPush({ t2: { required: false }, t1: { required: true } }, tags, 1);
    expect(out.satisfied).toEqual(["t2"]);
    expect(out.tags.map((t) => t.id)).toEqual(["t1"]);
  });

  it("treats null and absent as equal (no-op)", () => {
    const { tags: out } = buildTagPush({ t1: { required: null } }, tags, 1);
    expect(out).toEqual([]);
  });

  it("reports an edit whose tag is missing from the cache as skipped", () => {
    const { tags: out, skipped } = buildTagPush(
      { ghost: { required: true } },
      tags,
      1
    );
    expect(out).toEqual([]);
    expect(skipped).toEqual([
      { id: "ghost", reason: expect.stringContaining("не найдена") },
    ]);
  });

  // ── Full editing: title / parent / type / icon / colour ──
  const richTags: ZenTag[] = [
    {
      id: "r1",
      title: "Еда",
      parent: null,
      showIncome: false,
      showOutcome: true,
      icon: "5001_food",
      color: 0x112233,
      required: null,
    } as unknown as ZenTag,
  ];

  it("архивирует категорию и восстанавливает подкатегорию, сохраняя остальные поля", () => {
    const root = { ...richTags[0]!, archive: false };
    const child = { ...root, id: "child", title: "Кафе", parent: root.id, archive: true };
    const alreadyArchived = { ...root, id: "old", archive: true };
    const result = buildTagPush(
      { [root.id]: { archive: true }, [child.id]: { archive: false }, old: { archive: true } },
      [root, child, alreadyArchived],
      123
    );
    expect(result.tags).toEqual([
      { ...root, archive: true, changed: 123 },
      { ...child, archive: false, changed: 123 },
    ]);
    expect(result.satisfied).toEqual(["old"]);
    expect(result.skipped).toEqual([]);
  });

  it("renames a tag, preserving every other field", () => {
    const { tags: out } = buildTagPush({ r1: { title: "Питание" } }, richTags, 9);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: "r1",
      title: "Питание",
      showOutcome: true,
      icon: "5001_food",
      color: 0x112233,
      changed: 9,
    });
  });

  it("changes type (showIncome/showOutcome) and colour together", () => {
    const { tags: out } = buildTagPush(
      { r1: { showIncome: true, showOutcome: false, color: 0xff0000 } },
      richTags,
      9
    );
    expect(out[0]).toMatchObject({ showIncome: true, showOutcome: false, color: 0xff0000 });
    expect(out[0].title).toBe("Еда"); // untouched
  });

  it("reparents a tag (root → sub) and sets an icon", () => {
    const { tags: out } = buildTagPush(
      { r1: { parent: "p9", icon: "3002_cars" } },
      richTags,
      9
    );
    expect(out[0]).toMatchObject({ parent: "p9", icon: "3002_cars" });
  });

  it("drops a net no-op even when several fields are present but unchanged", () => {
    const { tags: out } = buildTagPush(
      { r1: { title: "Еда", showOutcome: true, color: 0x112233 } },
      richTags,
      9
    );
    expect(out).toEqual([]);
  });

  it("pushes when at least one of several fields actually differs", () => {
    const { tags: out } = buildTagPush(
      { r1: { title: "Еда", color: 0x445566 } }, // title same, colour new
      richTags,
      9
    );
    expect(out).toHaveLength(1);
    expect(out[0].color).toBe(0x445566);
  });
});

describe("buildNewCategoriesPush", () => {
  it("emits a full new tag with the client id, user, stamp and budget flags", () => {
    const out = buildNewCategoriesPush(
      [
        {
          id: "new-1",
          title: "Подписки",
          parent: null,
          showIncome: false,
          showOutcome: true,
          icon: "5001_food",
          color: 0x223344,
          required: false,
        },
      ],
      777,
      42
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: "new-1",
      user: 777,
      title: "Подписки",
      parent: null,
      archive: false,
      showOutcome: true,
      showIncome: false,
      budgetOutcome: true, // mirrors showOutcome
      budgetIncome: false, // mirrors showIncome
      icon: "5001_food",
      color: 0x223344,
      required: false,
      picture: null,
      changed: 42,
    });
  });

  it("carries the parent id for a new subcategory", () => {
    const out = buildNewCategoriesPush(
      [
        {
          id: "sub-1",
          title: "Кофе",
          parent: "root-food",
          showIncome: false,
          showOutcome: true,
          icon: null,
          color: null,
          required: null,
        },
      ],
      1,
      5
    );
    expect(out[0].parent).toBe("root-food");
  });

  it("skips an empty-titled draft", () => {
    const out = buildNewCategoriesPush(
      [{ id: "x", title: "   ", parent: null, showIncome: false, showOutcome: true, icon: null, color: null, required: null }],
      1,
      5
    );
    expect(out).toEqual([]);
  });
});

describe("контрагенты (merchants) push builders", () => {
  const cacheMerchants = [
    { id: "m1", user: 7, title: "Пятёрочка", changed: 100 },
    { id: "m2", user: 7, title: "Ozon", changed: 100 },
  ];

  it("creates a brand-new merchant with the client id, user and stamp", () => {
    const out = buildNewMerchantsPush([{ id: "new-1", title: "Пекарня №4" }], 7, 42);
    expect(out).toEqual([{ id: "new-1", user: 7, title: "Пекарня №4", changed: 42 }]);
  });

  it("trims titles and skips empty drafts", () => {
    const out = buildNewMerchantsPush(
      [
        { id: "a", title: "  Кофейня  " },
        { id: "b", title: "   " },
      ],
      7,
      1
    );
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe("Кофейня");
  });

  it("renames a cached merchant, preserving user and bumping changed", () => {
    const { merchants, skipped } = buildMerchantRenamePush(
      { m1: "Пятёрочка у дома" },
      cacheMerchants,
      55
    );
    expect(skipped).toEqual([]);
    expect(merchants).toEqual([
      { id: "m1", user: 7, title: "Пятёрочка у дома", changed: 55 },
    ]);
  });

  it("drops a rename that matches the cached title (no-op) or is blank", () => {
    expect(
      buildMerchantRenamePush({ m1: "Пятёрочка", m2: "  " }, cacheMerchants, 1).merchants
    ).toEqual([]);
  });

  it("reports a rename whose merchant is missing from cache as skipped", () => {
    const { merchants, skipped } = buildMerchantRenamePush(
      { ghost: "Кто-то" },
      cacheMerchants,
      1
    );
    expect(merchants).toEqual([]);
    expect(skipped).toEqual([
      { id: "ghost", reason: expect.stringContaining("не найден") },
    ]);
  });

  it("builds merchant deletions with object \"merchant\"", () => {
    const out = buildMerchantDeletions(["m2"], cacheMerchants, 9);
    expect(out).toEqual([{ id: "m2", object: "merchant", user: 7, stamp: 9 }]);
  });

  it("skips deleting an id that isn't in the cache (already gone)", () => {
    expect(buildMerchantDeletions(["ghost"], cacheMerchants, 9)).toEqual([]);
  });
});

describe("buildMerchantMergePush", () => {
  /** Two merchants sharing a title — the duplicate case this exists for. */
  const merchants = [
    { id: "keep", user: 7, title: "Авито", changed: 100 },
    { id: "dup", user: 7, title: "Авито", changed: 100 },
    { id: "other", user: 7, title: "Ozon", changed: 100 },
  ];
  function mergeCache(transactions: ZenTransaction[]): ZenCache {
    return { ...cache(transactions), merchants };
  }
  function tx(id: string, merchant: string | null, deleted = false): ZenTransaction {
    return { id, user: 7, merchant, deleted, payee: "Авито" } as ZenTransaction;
  }

  it("re-points the duplicate's operations at the survivor and deletes it", () => {
    const c = mergeCache([tx("t1", "dup"), tx("t2", "keep"), tx("t3", "other")]);
    const out = buildMerchantMergePush([{ id: "dup", survivorId: "keep" }], c, 55);
    expect(out.skipped).toEqual([]);
    expect(out.transactions).toEqual([
      { id: "t1", user: 7, merchant: "keep", deleted: false, payee: "Авито", changed: 55 },
    ]);
    expect(out.deletions).toEqual([
      { id: "dup", object: "merchant", user: 7, stamp: 55 },
    ]);
  });

  it("still deletes a duplicate that has no operations", () => {
    const c = mergeCache([tx("t1", "keep")]);
    const out = buildMerchantMergePush([{ id: "dup", survivorId: "keep" }], c, 1);
    expect(out.transactions).toEqual([]);
    expect(out.deletions).toHaveLength(1);
  });

  it("leaves deleted operations alone", () => {
    const c = mergeCache([tx("t1", "dup", true)]);
    expect(
      buildMerchantMergePush([{ id: "dup", survivorId: "keep" }], c, 1).transactions
    ).toEqual([]);
  });

  it("refuses a merge whose survivor is itself being merged away", () => {
    const c = mergeCache([tx("t1", "dup")]);
    const out = buildMerchantMergePush(
      [
        { id: "dup", survivorId: "other" },
        { id: "other", survivorId: "keep" },
      ],
      c,
      1
    );
    expect(out.skipped).toEqual([
      { id: "dup", reason: expect.stringContaining("сам сейчас объединяется") },
    ]);
    // The valid half still goes through.
    expect(out.deletions.map((d) => d.id)).toEqual(["other"]);
  });

  it("reports an unknown survivor as skipped and pushes nothing for it", () => {
    const c = mergeCache([tx("t1", "dup")]);
    const out = buildMerchantMergePush([{ id: "dup", survivorId: "ghost" }], c, 1);
    expect(out.deletions).toEqual([]);
    expect(out.transactions).toEqual([]);
    expect(out.skipped).toEqual([
      { id: "dup", reason: expect.stringContaining("не найден") },
    ]);
  });

  it("ignores a duplicate that's already gone from the cache", () => {
    const c = mergeCache([]);
    const out = buildMerchantMergePush([{ id: "ghost", survivorId: "keep" }], c, 1);
    expect(out).toEqual({ transactions: [], deletions: [], skipped: [], survivors: new Map() });
  });
});

describe("buildTagDeletionPush", () => {
  const tags = [
    { id: "food", user: 7, title: "Еда", parent: null },
    { id: "cafe", user: 7, title: "Кафе", parent: "food" },
    { id: "misc", user: 7, title: "Другое", parent: null },
  ] as ZenTag[];
  function tagCache(transactions: ZenTransaction[]): ZenCache {
    return { ...cache(transactions), tags };
  }
  function tx(id: string, tag: string[] | null, deleted = false): ZenTransaction {
    return { id, user: 7, tag, deleted } as ZenTransaction;
  }

  it("swaps the deleted tag for its replacement and deletes the tag", () => {
    const c = tagCache([tx("t1", ["cafe"])]);
    const out = buildTagDeletionPush([{ id: "cafe", replacementId: "misc" }], c, 55);
    expect(out.skipped).toEqual([]);
    expect(out.transactions).toEqual([
      { id: "t1", user: 7, tag: ["misc"], deleted: false, changed: 55 },
    ]);
    expect(out.deletions).toEqual([
      { id: "cafe", object: "tag", user: 7, stamp: 55 },
    ]);
  });

  it("leaves the operation without a category when there is no replacement", () => {
    const c = tagCache([tx("t1", ["cafe"])]);
    const out = buildTagDeletionPush([{ id: "cafe", replacementId: null }], c, 1);
    expect(out.transactions[0].tag).toBeNull();
  });

  it("does not double the replacement when the operation already carries it", () => {
    const c = tagCache([tx("t1", ["cafe", "misc"])]);
    const out = buildTagDeletionPush([{ id: "cafe", replacementId: "misc" }], c, 1);
    expect(out.transactions[0].tag).toEqual(["misc"]);
  });

  it("keeps the operation's other categories untouched", () => {
    const c = tagCache([tx("t1", ["cafe", "food"])]);
    const out = buildTagDeletionPush([{ id: "cafe", replacementId: null }], c, 1);
    expect(out.transactions[0].tag).toEqual(["food"]);
  });

  it("refuses to strand subcategories when only the parent is deleted", () => {
    const c = tagCache([tx("t1", ["food"])]);
    const out = buildTagDeletionPush([{ id: "food", replacementId: "misc" }], c, 1);
    expect(out.deletions).toEqual([]);
    expect(out.transactions).toEqual([]);
    expect(out.skipped).toEqual([
      { id: "food", reason: expect.stringContaining("подкатегории") },
    ]);
  });

  it("allows deleting a parent together with its subcategories", () => {
    const c = tagCache([tx("t1", ["cafe"]), tx("t2", ["food"])]);
    const out = buildTagDeletionPush(
      [
        { id: "food", replacementId: "misc" },
        { id: "cafe", replacementId: "misc" },
      ],
      c,
      1
    );
    expect(out.skipped).toEqual([]);
    expect(out.deletions.map((d) => d.id).sort()).toEqual(["cafe", "food"]);
    expect(out.transactions.map((t) => t.tag)).toEqual([["misc"], ["misc"]]);
  });

  it("refuses a replacement that is itself being deleted", () => {
    const c = tagCache([tx("t1", ["cafe"])]);
    const out = buildTagDeletionPush(
      [
        { id: "cafe", replacementId: "misc" },
        { id: "misc", replacementId: null },
      ],
      c,
      1
    );
    expect(out.skipped).toEqual([
      { id: "cafe", reason: expect.stringContaining("сама удаляется") },
    ]);
    expect(out.deletions.map((d) => d.id)).toEqual(["misc"]);
  });

  it("leaves deleted operations and untagged ones alone", () => {
    const c = tagCache([tx("t1", ["cafe"], true), tx("t2", null), tx("t3", [])]);
    const out = buildTagDeletionPush([{ id: "cafe", replacementId: "misc" }], c, 1);
    expect(out.transactions).toEqual([]);
    expect(out.deletions).toHaveLength(1);
  });

  it("ignores a category that's already gone from the cache", () => {
    const c = tagCache([]);
    const out = buildTagDeletionPush([{ id: "ghost", replacementId: null }], c, 1);
    expect(out).toEqual({ transactions: [], deletions: [], skipped: [], replacements: new Map() });
  });
});

describe("buildDraftTransaction", () => {
  const RUB = 2;
  const USD = 1;
  // Richer cache with reference entities a draft resolves against.
  const draftCache = (): ZenCache => ({
    serverTimestamp: 0,
    instruments: [
      { id: RUB, shortTitle: "RUB", rate: 1 },
      { id: USD, shortTitle: "USD", rate: 90 },
    ] as unknown as ZenCache["instruments"],
    accounts: [
      { id: "acc-card", title: "Карта", instrument: RUB, archive: false },
      { id: "acc-usd", title: "USD-счёт", instrument: USD, archive: false },
    ] as unknown as ZenCache["accounts"],
    tags: [
      { id: "t-food", title: "Еда", parent: null, archive: false },
      { id: "t-salary", title: "Зарплата", parent: null, archive: false },
    ] as unknown as ZenCache["tags"],
    merchants: [{ id: "m-pyat", title: "Пятёрочка" }] as unknown as ZenCache["merchants"],
    transactions: [],
    user: [{ id: 99, currency: RUB }] as unknown as ZenCache["user"],
  });

  const base: DraftFields = {
    id: "new-1",
    kind: "expense",
    date: "2026-06-14",
    amount: 500,
    account: "Карта",
    category: "Еда",
  };

  it("не добавляет контрагента в очередь при ошибке создания операции", () => {
    const directory = { created: [], renames: {} };
    for (const invalid of [{ category: "" }, { account: "Нет счёта" }, { amount: 0 }]) {
      const result = prepareNewDraft({ ...base, payee: "Кафе", ...invalid }, draftCache(), directory, 1);
      expect(result.built.skip).toBeTruthy();
      expect(result.added).toBeUndefined();
    }
  });

  it("в новой операции находит запись по полному имени с другими разделителями", () => {
    const cache = draftCache();
    cache.merchants = [{ id: "mk", title: "Яндекс.Маркет", user: 1, changed: 1 }];
    const result = prepareNewDraft({ ...base, payee: "Яндекс - маркет" }, cache, { created: [], renames: {} }, 2);
    expect(result.added).toBeUndefined();
    expect(result.built.zen?.merchant).toBe("mk");
  });

  it("предлагает создать только контрагента, на которого ссылается готовая операция", () => {
    const directory = { created: [], renames: {} };
    const first = prepareNewDraft({ ...base, payee: "Кафе" }, draftCache(), directory, 1);
    expect(first.added?.title).toBe("Кафе");
    expect(first.built.zen?.merchant).toBe(first.added!.id);
    const second = prepareNewDraft({ ...base, payee: "КАФЕ" }, draftCache(), { ...directory, created: [first.added!] }, 2);
    expect(second.added).toBeUndefined();
    expect(second.built.zen?.merchant).toBe(first.added!.id);
  });

  it("новая операция находит родителя и подкатегорию с пробелами по краям", () => {
    const c = draftCache();
    c.tags[0].title = "Еда ";
    c.tags.push({ id: "cafe", title: "\u00a0Кафе ", parent: "t-food" } as ZenTag);
    expect(buildDraftTransaction({ ...base, subcategory: "Кафе" }, c, 1).zen?.tag).toEqual(["cafe"]);
  });

  it("новая операция уезжает со вторыми категориями следом за основной (#69)", () => {
    const c = draftCache();
    c.tags = [
      ...c.tags,
      { id: "t-vac", title: "Отпуск", parent: null, archive: false },
    ] as unknown as ZenCache["tags"];
    const r = buildDraftTransaction({ ...base, extraCategories: ["Отпуск"] }, c, 1000);
    expect(r.zen?.tag).toEqual(["t-food", "t-vac"]);
  });

  it("вторые без основной у новой операции не отправляются (#69)", () => {
    const c = draftCache();
    c.tags = [
      ...c.tags,
      { id: "t-vac", title: "Отпуск", parent: null, archive: false },
    ] as unknown as ZenCache["tags"];
    const r = buildDraftTransaction(
      { ...base, category: NO_CATEGORY, extraCategories: ["Отпуск"] },
      c,
      1000
    );
    expect(r.zen).toBeUndefined();
    expect(r.skip).toMatch(/основную/);
  });

  // issue #19.3 — editing a not-yet-pushed draft rebuilds it IN PLACE (same id,
  // updated fields), so it stays ONE create, not a create + separate edit.
  it("rebuilding with the same id merges the edit into the draft", () => {
    const v1 = buildDraftTransaction({ ...base, category: "Еда", amount: 500 }, draftCache(), 1000);
    const v2 = buildDraftTransaction({ ...base, category: "Зарплата", kind: "income", amount: 800 }, draftCache(), 2000);
    expect(v1.zen?.id).toBe("new-1");
    expect(v2.zen?.id).toBe("new-1"); // same draft id → replace in place
    expect(v1.zen?.outcome).toBe(500);
    expect(v2.zen).toMatchObject({ income: 800, outcome: 0, tag: ["t-salary"] });
  });

  it("builds a single-leg expense (both legs on one account, amount on outcome)", () => {
    const r = buildDraftTransaction(base, draftCache(), 1000);
    expect(r.skip).toBeUndefined();
    expect(r.zen).toMatchObject({
      id: "new-1",
      user: 99,
      outcome: 500,
      income: 0,
      outcomeAccount: "acc-card",
      incomeAccount: "acc-card",
      outcomeInstrument: RUB,
      incomeInstrument: RUB,
      tag: ["t-food"],
      deleted: false,
      changed: 1000,
      created: 1000,
    });
  });

  it("uses createdSeconds for created (the «Время» field), changed stays at the build stamp", () => {
    const r = buildDraftTransaction({ ...base, createdSeconds: 777 }, draftCache(), 1000);
    expect(r.zen).toMatchObject({ created: 777, changed: 1000 });
  });

  it("falls back to the build stamp for created when no createdSeconds given", () => {
    const r = buildDraftTransaction(base, draftCache(), 1000);
    expect(r.zen).toMatchObject({ created: 1000, changed: 1000 });
  });

  it("builds a tag-less operation for «Без категории»", () => {
    const r = buildDraftTransaction({ ...base, category: NO_CATEGORY }, draftCache(), 1);
    expect(r.skip).toBeUndefined();
    expect(r.zen?.tag).toBeNull();
  });

  it("builds a single-leg income (amount on income leg)", () => {
    const r = buildDraftTransaction(
      { ...base, kind: "income", amount: 100000, category: "Зарплата" },
      draftCache(),
      1000
    );
    expect(r.zen).toMatchObject({ income: 100000, outcome: 0, tag: ["t-salary"] });
  });

  it("resolves a known brand to a merchant id (payee stays null)", () => {
    const r = buildDraftTransaction({ ...base, payee: "Пятёрочка" }, draftCache(), 1);
    expect(r.zen).toMatchObject({ merchant: "m-pyat", payee: null });
  });

  it("stores an unknown counterparty as free-text payee", () => {
    const r = buildDraftTransaction({ ...base, payee: "Ларёк у дома" }, draftCache(), 1);
    expect(r.zen).toMatchObject({ merchant: null, payee: "Ларёк у дома" });
  });

  it("builds a same-currency transfer (income mirrors outcome, no tag)", () => {
    const r = buildDraftTransaction(
      { id: "tr-1", kind: "transfer", date: "2026-06-14", amount: 1000, account: "Карта", incomeAccount: "Карта" },
      // two distinct RUB accounts
      {
        ...draftCache(),
        accounts: [
          { id: "acc-card", title: "Карта", instrument: RUB, archive: false },
          { id: "acc-cash", title: "Наличные", instrument: RUB, archive: false },
        ] as unknown as ZenCache["accounts"],
      },
      1
    );
    // adjust dst to the second RUB account
    const r2 = buildDraftTransaction(
      { id: "tr-1", kind: "transfer", date: "2026-06-14", amount: 1000, account: "Карта", incomeAccount: "Наличные" },
      {
        ...draftCache(),
        accounts: [
          { id: "acc-card", title: "Карта", instrument: RUB, archive: false },
          { id: "acc-cash", title: "Наличные", instrument: RUB, archive: false },
        ] as unknown as ZenCache["accounts"],
      },
      1
    );
    expect(r.skip).toBeDefined(); // same account → rejected
    expect(r2.zen).toMatchObject({
      outcome: 1000,
      income: 1000,
      outcomeAccount: "acc-card",
      incomeAccount: "acc-cash",
      tag: null,
    });
  });

  it("builds a cross-currency transfer when both leg amounts are given", () => {
    const r = buildDraftTransaction(
      { id: "fx-1", kind: "transfer", date: "2026-06-14", amount: 9000, account: "Карта", incomeAccount: "USD-счёт", incomeAmount: 100 },
      draftCache(),
      1
    );
    expect(r.zen).toMatchObject({
      outcome: 9000,
      outcomeInstrument: RUB,
      income: 100,
      incomeInstrument: USD,
      outcomeAccount: "acc-card",
      incomeAccount: "acc-usd",
    });
  });

  it("skips a cross-currency transfer with no destination amount", () => {
    const r = buildDraftTransaction(
      { id: "fx-2", kind: "transfer", date: "2026-06-14", amount: 9000, account: "Карта", incomeAccount: "USD-счёт" },
      draftCache(),
      1
    );
    expect(r.zen).toBeUndefined();
    expect(r.skip).toMatch(/сумму зачисления/);
  });

  it("rejects missing/unknown account, category, synthetic category, bad amount/date", () => {
    const c = draftCache();
    expect(buildDraftTransaction({ ...base, account: "Нет" }, c, 1).skip).toMatch(/не найден/);
    expect(buildDraftTransaction({ ...base, category: "" }, c, 1).skip).toMatch(/категори/i);
    expect(buildDraftTransaction({ ...base, category: "Перевод" }, c, 1).skip).toMatch(/ярлык/);
    expect(buildDraftTransaction({ ...base, category: "Несуществующая" }, c, 1).skip).toMatch(/не найдена/);
    expect(buildDraftTransaction({ ...base, amount: 0 }, c, 1).skip).toMatch(/больше нуля/);
    expect(buildDraftTransaction({ ...base, date: "14.06.2026" }, c, 1).skip).toMatch(/дата/);
  });

  describe("validateDrafts (pre-push)", () => {
    const ok = (): ZenTransaction => {
      const r = buildDraftTransaction(base, draftCache(), 5);
      return r.zen!;
    };
    const byId = (txs: ZenTransaction[]) => Object.fromEntries(txs.map((t) => [t.id, t]));

    it("passes a valid draft and re-stamps `changed`", () => {
      const out = validateDrafts(byId([ok()]), draftCache(), 777);
      expect(out.skipped).toEqual([]);
      expect(out.ready).toHaveLength(1);
      expect(out.ready[0].changed).toBe(777);
      expect(out.ready[0].outcome).toBe(500);
    });

    it("skips a draft whose account is gone from the cache", () => {
      const d = ok();
      const out = validateDrafts(byId([d]), { ...draftCache(), accounts: [] }, 1);
      expect(out.ready).toEqual([]);
      expect(out.skipped[0].reason).toMatch(/счёт/i);
    });

    it("skips a draft whose category tag is gone", () => {
      const d = ok();
      const out = validateDrafts(byId([d]), { ...draftCache(), tags: [] }, 1);
      expect(out.skipped[0].reason).toMatch(/категори/i);
    });

    it("сверяет уже отправленный черновик по ID и содержимому без метки отправки", () => {
      const d = ok();
      const c = draftCache();
      c.transactions = [{ ...d, changed: d.changed + 1 }];
      const out = validateDrafts(byId([d]), c, 1);
      expect(out.ready).toEqual([]);
      expect(out.alreadySentIds).toEqual([d.id]);
      expect(out.skipped).toEqual([]);
    });

    it("учитывает ссылку на план, которую черновик несёт сам", () => {
      const d = ok();
      const c = draftCache();
      c.transactions = [{ ...d, reminderMarker: "marker-1" }];
      expect(validateDrafts(byId([d]), c, 900).alreadySentIds).toEqual([d.id]);
      const linked = { ...d, reminderMarker: "marker-2" };
      expect(validateDrafts(byId([linked]), c, 900).alreadySentIds).toEqual([]);
    });

    it("сохраняет правку черновика, если в облаке под тем же ID другое содержимое", () => {
      const d = ok();
      const c = draftCache();
      c.transactions = [{ ...d, comment: "предыдущая версия" }];
      const out = validateDrafts(byId([d]), c, 900);
      expect(out.alreadySentIds).toEqual([]);
      expect(out.ready).toEqual([]);
      expect(out.skipped).toEqual([{ id: d.id, reason: expect.stringContaining("другая версия операции") }]);
    });

    it("черновик поправили, пока он ехал: в облаке прежняя версия — отправляем ещё раз", () => {
      const d = { ...ok(), comment: "исправлено по ходу" };
      const c = draftCache();
      c.transactions = [{ id: d.id, deleted: false } as ZenTransaction];
      const out = validateDrafts(byId([d]), c, 900, [], new Set([d.id]));
      expect(out.alreadySentIds).toEqual([]);
      expect(out.skipped).toEqual([]);
      expect(out.ready).toHaveLength(1);
      expect(out.ready[0]).toMatchObject({ id: d.id, comment: "исправлено по ходу", changed: 900 });
    });
  });
});

// ── Debt / loan / credit operations ──────────────────────────────────────
// A debt op is a two-leg move where one leg is a debt-type account; Zenmoney
// requires a non-null `payee`. The generic transfer branch would null it, so
// the dedicated debt branch must patch in place and keep the counterparty.
function debtCache(t: ZenTransaction): ZenCache {
  return {
    serverTimestamp: 0,
    instruments: [{ id: 2, shortTitle: "RUB" } as ZenInstrument],
    accounts: [
      { id: "acc-card", title: "Карта", instrument: 2, type: "ccard" } as ZenAccount,
      { id: "acc-debt", title: "Долг", instrument: 2, type: "debt" } as ZenAccount,
      { id: "acc-card2", title: "Карта2", instrument: 2, type: "ccard" } as ZenAccount,
    ],
    tags: [],
    merchants: [],
    transactions: [t],
    user: [],
  };
}
function debtTx(p: Partial<ZenTransaction> = {}): ZenTransaction {
  return {
    id: "d1",
    user: 1,
    deleted: false,
    changed: 100,
    outcome: 1000,
    income: 1000,
    outcomeAccount: "acc-card",
    incomeAccount: "acc-debt",
    outcomeInstrument: 2,
    incomeInstrument: 2,
    opOutcome: 0,
    opIncome: 0,
    outcomeBankID: null,
    incomeBankID: null,
    tag: null,
    payee: "Иван",
    merchant: null,
    ...p,
  } as ZenTransaction;
}
const pushDebt = (t: ZenTransaction, edit: TransactionEdit) =>
  buildPushItems({ [t.id]: edit }, debtCache(t));

describe("buildPushItems — debt operations", () => {
  it("не удаляет исходную операцию при одновременной правке времени и смене реального счёта на долговой", () => {
    const result = pushDebt(debtTx({ created: 111 }), {
      outcomeAccountId: "acc-debt", outcomeAccount: "Долг", createdAt: "2026-06-14T09:30:00.000Z",
    });
    expect(result).toMatchObject({
      toPush: [], gone: [], recreates: [], skipped: [{ id: "d1", code: "debt-pair" }],
    });
  });

  it("оставляет ошибочную правку расхода в очереди и отправляет соседнюю", () => {
    const cache = debtCache(debtTx({ income: 0, incomeAccount: "acc-card" }));
    cache.transactions.push(debtTx({ id: "d2" }));
    const result = buildPushItems({ d1: { account: "Долг" }, d2: { comment: "Новый текст" } }, cache);
    expect(result.skipped).toMatchObject([{ id: "d1", code: "debt-pair" }]);
    expect(result.toPush).toMatchObject([{ id: "d2", zen: { comment: "Новый текст" } }]);
    expect(result.gone).toEqual([]);
  });

  it("проверяет типы обеих сторон у старых черновиков, даже с разными номерами счетов", () => {
    const cache = debtCache(debtTx());
    cache.accounts.push({ ...cache.accounts[1], id: "debt-2", title: "Второй долг" });
    const drafts = {
      one: debtTx({ id: "one", outcomeAccount: "acc-debt", income: 0 }),
      two: debtTx({ id: "two", outcomeAccount: "debt-2" }),
      ok: debtTx({ id: "ok" }),
    };
    const result = validateDrafts(drafts, cache, 1000);
    expect(result.ready.map((t) => t.id)).toEqual(["ok"]);
    expect(result.alreadySentIds).toEqual([]);
    expect(result.skipped).toMatchObject([
      { id: "one", code: "debt-pair" }, { id: "two", code: "debt-pair" },
    ]);
  });

  it("a time-of-day edit on a debt op recreates it (new id) and keeps the counterparty", () => {
    const t = debtTx({ created: 111 });
    const iso = "2026-06-14T09:30:00.000Z";
    const { toPush, recreates, skipped } = pushDebt(t, { createdAt: iso });
    expect(skipped).toHaveLength(0);
    expect(toPush).toHaveLength(0);
    expect(recreates).toHaveLength(1);
    expect(recreates[0].oldId).toBe("d1");
    expect(recreates[0].tx.id).not.toBe("d1");
    expect(recreates[0].tx.created).toBe(Math.floor(Date.parse(iso) / 1000));
    // Debt ops MUST keep a non-null payee — the recreated row carries it.
    expect(recreates[0].tx.payee).toBe("Иван");
    expect(recreates[0].tx.incomeAccount).toBe("acc-debt");
  });

  it("changing the counterparty keeps payee set (no «should have payee» error)", () => {
    const t = debtTx();
    // The editor maps «Получатель» to `brand`; the overlay also carries the
    // unchanged transfer legs.
    const out = pushDebt(t, {
      brand: "Пётр",
      account: "Карта",
      incomeAccount: "Долг",
    } as TransactionEdit);
    expect(out.toPush).toHaveLength(1);
    const zen = out.toPush[0].zen;
    expect(zen.payee).toBe("Пётр");
    // Debt structure preserved.
    expect(zen.outcomeAccount).toBe("acc-card");
    expect(zen.incomeAccount).toBe("acc-debt");
    expect(zen.outcome).toBe(1000);
    expect(zen.income).toBe(1000);
  });

  it("сохраняет введённый регистр контрагента у долга", () => {
    const t = debtTx({ payee: "ИВАН", merchant: "m-ivan" });
    const c = debtCache(t);
    c.merchants = [{ id: "m-ivan", title: "ИВАН", user: t.user, changed: t.changed }];
    const { toPush } = buildPushItems({ [t.id]: { brand: "Иван" } }, c);
    expect(toPush[0].zen).toMatchObject({ merchant: null, payee: "Иван" });
  });

  it("swapping one account leg keeps the payee", () => {
    const t = debtTx();
    const out = pushDebt(t, {
      outcomeAccount: "Карта2",
      incomeAccount: "Долг",
    } as TransactionEdit);
    expect(out.toPush).toHaveLength(1);
    const zen = out.toPush[0].zen;
    expect(zen.outcomeAccount).toBe("acc-card2");
    expect(zen.payee).toBe("Иван"); // preserved from original
  });

  it("refuses to clear the counterparty", () => {
    const t = debtTx({ payee: "" });
    const out = pushDebt(t, { brand: "" } as TransactionEdit);
    expect(out.toPush).toHaveLength(0);
    expect(out.skipped[0].reason).toMatch(/контрагент/i);
  });

  it("refuses an amount change on a debt op", () => {
    const t = debtTx();
    const out = pushDebt(t, { amount: 2000 } as TransactionEdit);
    expect(out.toPush).toHaveLength(0);
    expect(out.skipped[0].reason).toMatch(/сумм/i);
  });

  it("refuses a type flip on a debt op", () => {
    const t = debtTx();
    const out = pushDebt(t, { kind: "expense" } as TransactionEdit);
    expect(out.toPush).toHaveLength(0);
    expect(out.skipped[0].reason).toMatch(/тип/i);
  });

  it("a no-op overlay (unchanged legs) still pushes with payee intact", () => {
    const t = debtTx();
    const out = pushDebt(t, { account: "Карта", incomeAccount: "Долг" } as TransactionEdit);
    expect(out.toPush).toHaveLength(1);
    expect(out.toPush[0].zen.payee).toBe("Иван");
  });

  // issue #19.7 / #19.1 — converting a REGULAR op into a debt one. The original
  // isn't a debt op, so the debt branch doesn't fire; the transfer branch must
  // still keep/require the payee because the TARGET leg is a debt account.
  const plainExpense = () =>
    debtTx({ id: "x", outcome: 1000, income: 0, outcomeAccount: "acc-card", incomeAccount: "acc-card", payee: null });

  it("converting a regular expense INTO a debt op keeps the counterparty", () => {
    const out = pushDebt(plainExpense(), {
      kind: "transfer",
      outcomeAccount: "Карта",
      incomeAccount: "Долг",
      brand: "Иван",
    } as TransactionEdit);
    expect(out.skipped).toHaveLength(0);
    const zen = out.toPush[0].zen;
    expect(zen.payee).toBe("Иван");
    expect(zen.outcomeAccount).toBe("acc-card");
    expect(zen.incomeAccount).toBe("acc-debt");
  });

  it("converting to a debt op without a counterparty is refused", () => {
    const out = pushDebt(plainExpense(), {
      kind: "transfer",
      outcomeAccount: "Карта",
      incomeAccount: "Долг",
    } as TransactionEdit);
    expect(out.toPush).toHaveLength(0);
    expect(out.skipped[0].reason).toMatch(/контрагент/i);
  });
});

describe("buildDraftTransaction — часть разделения", () => {
  const cache = (): ZenCache => ({
    serverTimestamp: 0,
    instruments: [{ id: 2, shortTitle: "RUB", rate: 1 }] as unknown as ZenCache["instruments"],
    accounts: [{ id: "acc-card", title: "Карта", instrument: 2, archive: false }] as unknown as ZenCache["accounts"],
    tags: [{ id: "t-food", title: "Еда", parent: null, archive: false }] as unknown as ZenCache["tags"],
    merchants: [{ id: "m-magnit", title: "Магнит" }] as unknown as ZenCache["merchants"],
    transactions: [],
    user: [{ id: 99, currency: 2 }] as unknown as ZenCache["user"],
  });

  it("как у разделения в Дзен-мани: source «split», получатель из банка, время исходной, без банковских номеров", () => {
    const r = buildDraftTransaction(
      {
        id: "part-1",
        kind: "expense",
        date: "2026-09-29",
        amount: 200,
        account: "Карта",
        category: "Еда",
        payee: "Магнит",
        createdSeconds: 1790666719,
        source: "split",
        originalPayee: "Магнит",
      },
      cache(),
      1790700000
    );
    expect(r.zen).toMatchObject({
      source: "split",
      originalPayee: "Магнит",
      created: 1790666719,
      merchant: "m-magnit",
      outcome: 200,
      hold: null,
      outcomeBankID: null,
      incomeBankID: null,
    });
  });

  it("обычная новая операция — без источника и банковского получателя", () => {
    const r = buildDraftTransaction(
      { id: "n-1", kind: "expense", date: "2026-09-29", amount: 10, account: "Карта", category: "Еда" },
      cache(),
      1790700000
    );
    expect(r.zen?.source).toBeNull();
    expect(r.zen?.originalPayee).toBeNull();
  });
});

describe("buildDraftTransaction — debt", () => {
  const RUB = 2;
  const debtDraftCache = (): ZenCache => ({
    serverTimestamp: 0,
    instruments: [{ id: RUB, shortTitle: "RUB", rate: 1 }] as unknown as ZenCache["instruments"],
    accounts: [
      { id: "acc-card", title: "Карта", instrument: RUB, archive: false, type: "ccard" },
      { id: "acc-debt", title: "Долги", instrument: RUB, archive: false, type: "debt" },
    ] as unknown as ZenCache["accounts"],
    tags: [],
    merchants: [{ id: "m- renat", title: "Ренат Х." }] as unknown as ZenCache["merchants"],
    transactions: [],
    user: [{ id: 99, currency: RUB }] as unknown as ZenCache["user"],
  });

  it.each(["expense", "income", "refund"] as const)("отклоняет %s по долговому счёту даже с контрагентом", (kind) => {
    const result = buildDraftTransaction(
      { id: "bad", kind, date: "2026-06-14", amount: 100, category: NO_CATEGORY, account: "Долги", payee: "Иван" },
      debtDraftCache(), 1000
    );
    expect(result.skip).toContain("обычный счёт");
    expect(result.zen).toBeUndefined();
  });

  it("в режиме долга выбирает счёт по валюте, даже если первым идёт одноимённый архивный", () => {
    const cache = debtDraftCache();
    const [card, debt] = cache.accounts;
    cache.accounts = [
      card,
      { ...debt, id: "archive", archive: true },
      { ...debt, id: "usd", instrument: 1 },
      debt,
    ];
    const fields: DraftFields = {
      id: "loan", kind: "transfer", date: "2026-06-14", amount: 100,
      account: card.title, incomeAccount: debt.title, debtSide: "income", payee: "Анна",
    };
    expect(buildDraftTransaction(fields, cache, 1).zen?.incomeAccount).toBe(debt.id);
    card.instrument = 1;
    expect(buildDraftTransaction(fields, cache, 1).zen?.incomeAccount).toBe("usd");
    card.instrument = 3;
    expect(buildDraftTransaction(fields, cache, 1).skip).toMatch(/Нет долгового счёта/);
  });

  it.each(["income", "outcome"] as const)("сохраняет ID долговой стороны %s и исключает скрытые счета", (side) => {
    const cache = debtDraftCache();
    const [card, debt] = cache.accounts;
    const other = { ...debt, id: "other", role: 1002, private: false };
    const twin = { ...debt, id: "twin" };
    const fields: DraftFields = {
      id: "loan", kind: "transfer", date: "2026-06-14", amount: 100,
      account: side === "income" ? card.title : debt.title,
      incomeAccount: side === "income" ? debt.title : card.title,
      debtSide: side, payee: "Анна",
    };
    const key = side === "income" ? "incomeAccount" : "outcomeAccount";
    const explicit = { ...fields, [side === "income" ? "incomeAccountId" : "accountId"]: debt.id };
    for (const accounts of [[other, twin, debt, card], [card, debt, twin, other]]) {
      cache.accounts = accounts;
      expect(buildDraftTransaction(explicit, cache, 1).zen?.[key]).toBe(debt.id);
      expect(buildDraftTransaction(fields, cache, 1).skip).toContain("несколько долговых");
      expect(buildDraftTransaction({ ...fields, visibleDebtIds: [debt.id] }, cache, 1).zen?.[key]).toBe(debt.id);
      expect(buildDraftTransaction({ ...explicit, visibleDebtIds: [] }, cache, 1).zen).toBeUndefined();
    }
    cache.accounts = [other, card, debt];
    expect(buildDraftTransaction(fields, cache, 1).zen?.[key]).toBe(debt.id);
  });

  it("«дал в долг»: real → Долги, payee set, no tag", () => {
    const r = buildDraftTransaction(
      {
        id: "nd",
        kind: "transfer",
        date: "2026-06-14",
        amount: 100000,
        account: "Карта",
        incomeAccount: "Долги",
        payee: "Ренат Х.",
      },
      debtDraftCache(),
      1000
    );
    expect(r.skip).toBeUndefined();
    expect(r.zen).toMatchObject({
      outcome: 100000,
      income: 100000,
      outcomeAccount: "acc-card",
      incomeAccount: "acc-debt",
      payee: "Ренат Х.",
      tag: null,
    });
  });

  it("«вернули»: Долги → real, payee still set", () => {
    const r = buildDraftTransaction(
      {
        id: "nd2",
        kind: "transfer",
        date: "2026-06-14",
        amount: 50000,
        account: "Долги",
        incomeAccount: "Карта",
        payee: "Ренат Х.",
      },
      debtDraftCache(),
      1000
    );
    expect(r.zen?.outcomeAccount).toBe("acc-debt");
    expect(r.zen?.incomeAccount).toBe("acc-card");
    expect(r.zen?.payee).toBe("Ренат Х.");
  });

  it("refuses a debt op without a counterparty", () => {
    const r = buildDraftTransaction(
      {
        id: "nd3",
        kind: "transfer",
        date: "2026-06-14",
        amount: 100,
        account: "Карта",
        incomeAccount: "Долги",
        payee: "",
      },
      debtDraftCache(),
      1000
    );
    expect(r.zen).toBeUndefined();
    expect(r.skip).toMatch(/контрагент/i);
  });
});

describe("buildPushItems — правка без структурных изменений", () => {
  it("у перевода сохраняет получателя и контрагента", () => {
    // Разбор дефекта: правка одного лишь комментария уходила в ветку, которая
    // пересобирает обе ноги, а та ставит payee/merchant/tag в null. Человек
    // правил комментарий — и терял в облаке получателя.
    const t = transferTx({ payee: "Иванов И.И.", merchant: "m-1", comment: "перевод #налоги" });
    const res = pushIn(t, { comment: "перевод #Налоги" });

    expect(res.skipped).toEqual([]);
    expect(res.toPush).toHaveLength(1);
    const zen = res.toPush[0].zen;
    expect(zen.payee).toBe("Иванов И.И.");
    expect(zen.merchant).toBe("m-1");
    expect(zen.comment).toBe("перевод #Налоги");
    // Ноги перевода не тронуты.
    expect(zen.outcomeAccount).toBe("acc-1");
    expect(zen.incomeAccount).toBe("acc-2");
    expect(zen.outcome).toBe(500);
    expect(zen.income).toBe(500);
  });

  it("меняет ровно комментарий, отметку просмотра и метку времени", () => {
    const t = transferTx({ payee: "Иванов И.И.", merchant: "m-1", comment: "было" });
    const res = buildPushItems({ [t.id]: { comment: "стало" } }, multiCache(t), 777);
    const zen = res.toPush[0].zen;
    const changedKeys = (Object.keys(zen) as (keyof ZenTransaction)[])
      .filter((k) => zen[k] !== t[k])
      .sort();
    expect(changedKeys).toEqual(["changed", "comment", "viewed"]);
    expect(zen.changed).toBe(777);
    expect(zen.viewed).toBe(true);
  });

  it("пустой комментарий уезжает как null", () => {
    const t = transferTx({ comment: "было", payee: "Иванов И.И." });
    expect(pushIn(t, { comment: "" }).toPush[0].zen.comment).toBeNull();
  });

  it("правка даты у перевода тоже не пересобирает ноги", () => {
    const t = transferTx({ date: "2026-08-01", payee: "Иванов И.И.", merchant: "m-1" });
    const zen = pushIn(t, { date: "2026-08-09" }).toPush[0].zen;
    expect(zen.date).toBe("2026-08-09");
    expect(zen.payee).toBe("Иванов И.И.");
    expect(zen.merchant).toBe("m-1");
  });

  it("у долговой операции не подменяет контрагента по совпадению названия", () => {
    // Ветка долгов пересчитывала merchant из текста плательщика: если имя
    // совпадало со справочником, у операции появлялся бренд, которого никто
    // не выбирал.
    const t = debtTx({ payee: "Иван", merchant: null, comment: "было" });
    const withMerchant: ZenCache = {
      ...debtCache(t),
      merchants: [{ id: "m-ivan", title: "Иван" } as ZenMerchant],
    };
    const res = buildPushItems({ [t.id]: { comment: "стало" } }, withMerchant);
    expect(res.skipped).toEqual([]);
    expect(res.toPush[0].zen.merchant).toBeNull();
    expect(res.toPush[0].zen.payee).toBe("Иван");
  });

  it("долговую операцию без плательщика по-прежнему не отправляет", () => {
    // Сервер требует у долговой операции непустой payee, а проверить его ответ
    // здесь нечем — осознанный отказ ветки долгов сохраняем.
    const t = debtTx({ payee: null, comment: "было" });
    const res = pushDebt(t, { comment: "стало" });
    expect(res.toPush).toEqual([]);
    expect(res.skipped[0].reason).toMatch(/контрагент/i);
  });

  it("структурная правка идёт прежним путём", () => {
    // Смена счёта обязана пересобрать операцию — иначе правка потерялась бы.
    const t = transferTx({ payee: "Иванов И.И." });
    const zen = pushIn(t, { comment: "новый", outcomeAccount: "Наличные", incomeAccount: "Карта" })
      .toPush[0].zen;
    expect(zen.outcomeAccount).toBe("acc-2");
    expect(zen.incomeAccount).toBe("acc-1");
  });

  it("смена времени пересоздаёт операцию и сохраняет получателя", () => {
    // Дзен-мани молча игнорирует изменённый `created` у существующей строки,
    // поэтому такая правка уходит пересозданием — но данные терять нельзя.
    const t = transferTx({ created: 111, payee: "Иванов И.И.", merchant: "m-1" });
    const res = buildPushItems(
      { [t.id]: { createdAt: "2026-06-14T09:30:00.000Z" } },
      multiCache(t),
      777,
      (old) => `${old}-new`
    );
    expect(res.toPush).toEqual([]);
    expect(res.recreates).toHaveLength(1);
    expect(res.recreates[0].oldId).toBe("t1");
    expect(res.recreates[0].tx.payee).toBe("Иванов И.И.");
    expect(res.recreates[0].tx.merchant).toBe("m-1");
  });
});

describe("buildMerchantRenamePush — issue #60", () => {
  const m = (id: string, title: string) =>
    ({ id, user: 1, title, changed: 1 }) as ZenMerchant;

  it("обычное переименование уходит в облако", () => {
    const res = buildMerchantRenamePush({ "m1": "Новое" }, [m("m1", "Старое")], 777);
    expect(res.merchants.map((x) => x.title)).toEqual(["Новое"]);
    expect(res.satisfied).toEqual([]);
  });

  it("имя уже совпадает — считаем исполненным, а не молча пропускаем", () => {
    // Раньше такая запись не уезжала (отправлять нечего) и не вычищалась
    // (чистится только отправленное) — метка «есть несохранённое» висела вечно.
    const res = buildMerchantRenamePush({ "m1": "Магнит" }, [m("m1", "Магнит")], 777);
    expect(res.merchants).toEqual([]);
    expect(res.satisfied).toEqual(["m1"]);
  });

  it("пустое имя тоже закрываем, а не копим", () => {
    const res = buildMerchantRenamePush({ "m1": "   " }, [m("m1", "Магнит")], 777);
    expect(res.merchants).toEqual([]);
    expect(res.satisfied).toEqual(["m1"]);
  });

  it("контрагента нет в кэше — это по-прежнему пропуск с причиной", () => {
    const res = buildMerchantRenamePush({ "нет": "Новое" }, [m("m1", "Старое")], 777);
    expect(res.merchants).toEqual([]);
    expect(res.satisfied).toEqual([]);
    expect(res.skipped[0].reason).toMatch(/не найден/);
  });
});

describe("buildPlannedDeletions", () => {
  const marker = (id: string, reminder: string): ZenReminderMarker => ({
    id,
    user: 42,
    changed: 1,
    date: "2022-04-14",
    income: 0,
    incomeInstrument: 2,
    outcome: 574,
    outcomeInstrument: 2,
    tag: null,
    reminder,
    state: "planned",
  });
  const markers = [marker("m1", "план-1"), marker("m2", "план-1"), marker("m3", "план-2")];

  it("разовый план удаляется целиком, а не одной своей операцией", () => {
    // Иначе в Дзен-мани остался бы пустой шаблон, невидимый и там, и у нас.
    expect(buildPlannedDeletions([{ id: "m3", wholePlan: true }], markers, 9)).toEqual([
      { id: "план-2", object: "reminder", user: 42, stamp: 9 },
    ]);
  });

  it("у повторяющегося плана уходит только одна дата", () => {
    expect(buildPlannedDeletions([{ id: "m1", wholePlan: false }], markers, 9)).toEqual([
      { id: "m1", object: "reminderMarker", user: 42, stamp: 9 },
    ]);
  });

  it("две операции одного плана схлопываются в одно удаление плана", () => {
    const out = buildPlannedDeletions(
      [
        { id: "m1", wholePlan: true },
        { id: "m2", wholePlan: true },
      ],
      markers,
      9
    );
    expect(out).toEqual([{ id: "план-1", object: "reminder", user: 42, stamp: 9 }]);
  });

  it("операции нет в кэше — удалять нечего, намерение и так исполнено", () => {
    expect(buildPlannedDeletions([{ id: "призрак", wholePlan: true }], markers, 9)).toEqual(
      []
    );
  });
});

describe("контрагенты при отправке", () => {
  const RUB2 = 2;
  const cpCache = (): ZenCache =>
    ({
      serverTimestamp: 0,
      instruments: [{ id: RUB2, shortTitle: "RUB", rate: 1 }],
      accounts: [{ id: "acc", title: "Карта", instrument: RUB2, archive: false }],
      tags: [{ id: "t-food", title: "Еда", parent: null, archive: false }],
      merchants: [{ id: "m-pyat", title: "Пятёрочка" }],
      transactions: [],
      user: [{ id: 99, currency: RUB2 }],
    }) as unknown as ZenCache;

  const draft = (over: Partial<Record<string, unknown>> = {}) =>
    ({
      id: "d1",
      user: 99,
      date: "2026-08-17",
      income: 0,
      outcome: 100,
      incomeAccount: "acc",
      outcomeAccount: "acc",
      incomeInstrument: RUB2,
      outcomeInstrument: RUB2,
      tag: null,
      merchant: null,
      deleted: false,
      changed: 1,
      ...over,
    }) as unknown as import("./zenmoney").ZenTransaction;

  it("merchantKey не различает регистр и пробелы, но различает «ё»", () => {
    expect(merchantKey(" Пятёрочка ")).toBe(merchantKey("пятёрочка"));
    expect(merchantKey("Пятерочка")).not.toBe(merchantKey("Пятёрочка"));
    expect(merchantKey(null)).toBe("");
  });

  it("КЛЮЧЕВОЕ: операция связывается с контрагентом, заведённым локально", () => {
    // Он ещё не в кэше — до этой правки имя уходило свободной строкой, и
    // операция приезжала в облако без получателя.
    const r = buildDraftTransaction(
      { id: "n1", kind: "expense", date: "2026-08-17", amount: 100, account: "Карта", category: "Еда", payee: "Ларёк" },
      cpCache(),
      1000,
      [{ id: "cp-1", title: "Ларёк" }]
    );
    expect(r.zen?.merchant).toBe("cp-1");
    expect(r.zen?.payee).toBeNull();
  });

  it("облачная запись важнее одноимённого черновика", () => {
    const r = buildDraftTransaction(
      { id: "n1", kind: "expense", date: "2026-08-17", amount: 100, account: "Карта", category: "Еда", payee: "пятёрочка" },
      cpCache(),
      1000,
      [{ id: "cp-1", title: "Пятёрочка" }]
    );
    expect(r.zen?.merchant).toBe("m-pyat");
  });

  it("КЛЮЧЕВОЕ: операция с висячей ссылкой на контрагента не уезжает", () => {
    // В облаке такая операция приедет с пустым получателем, и починить это
    // будет уже нечем — лучше придержать до следующей попытки.
    const out = validateDrafts({ d1: draft({ merchant: "cp-ghost" }) }, cpCache(), 2000);
    expect(out.ready).toEqual([]);
    expect(out.skipped[0].reason).toContain("Контрагент операции ещё не заведён");
  });

  it("контрагент из этой же посылки висячим не считается", () => {
    const out = validateDrafts({ d1: draft({ merchant: "cp-1" }) }, cpCache(), 2000, ["cp-1"]);
    expect(out.ready).toHaveLength(1);
    expect(out.skipped).toEqual([]);
  });

  it("отложенный ID в кэше не мешает отправить независимый черновик", () => {
    const held = draft({ id: "held", merchant: "m-pyat" });
    const ready = draft({ id: "ready", merchant: "new" });
    const out = validateDrafts({ held, ready }, cpCache(), 2000, ["new"], new Set(), new Set(["m-pyat"]));
    expect(out.ready.map(t => t.id)).toEqual(["ready"]);
    expect(out.skipped.map(t => t.id)).toEqual(["held"]);
  });

  it("операция без контрагента проверку проходит", () => {
    expect(validateDrafts({ d1: draft() }, cpCache(), 2000).ready).toHaveLength(1);
  });

  it("при отправке исключает точные дубли, но сохраняет разные варианты регистра", () => {
    const out = buildNewMerchantsPush(
      [
        { id: "cp-1", title: "Ларёк у дома" },
        { id: "cp-2", title: " ларёк у дома " },
        { id: "cp-3", title: "   " },
        { id: "cp-4", title: " Ларёк у дома " },
      ],
      99,
      1000
    );
    expect(out).toEqual([
      { id: "cp-1", user: 99, title: "Ларёк у дома", changed: 1000 },
      { id: "cp-2", user: 99, title: "ларёк у дома", changed: 1000 },
    ]);
  });
});

describe("makeCategoryChecker — ярлыки сервиса", () => {
  const ok = makeCategoryChecker([
    { id: "t-food", title: "Еда", parent: null, archive: false } as ZenTag,
  ]);

  it("«Перевод» и «Долг» записать нельзя — отправка их отклонит", () => {
    expect(ok("Перевод", null)).toBe(false);
    expect(ok("Долг", null)).toBe(false);
  });

  it("живая категория и очистка категории по-прежнему проходят", () => {
    expect(ok("Еда", null)).toBe(true);
    expect(ok("Без категории", null)).toBe(true);
    expect(ok("", null)).toBe(true);
    expect(ok("Нет такой", null)).toBe(false);
  });
});

describe("unifyPushTransactions — одна операция, одна запись в запросе", () => {
  const row = (over: Partial<ZenTransaction>): ZenTransaction =>
    ({
      id: "x",
      changed: 100,
      deleted: false,
      comment: "было",
      tag: ["cafe"],
      merchant: "m-dup",
      payee: "Кофейня",
      ...over,
    }) as ZenTransaction;
  const cacheOf = (...rows: ZenTransaction[]) => ({ transactions: rows });
  const none = {
    edits: [],
    repoints: [],
    created: [],
    deletedIds: new Set<string>(),
    tagReplacements: new Map<string, string | null>(),
    merchantSurvivors: new Map<string, string>(),
  };

  it("при правке комментария убирает дубли тегов, сохраняя порядок, связь с планом и исходный кэш", () => {
    const base = row({ tag: ["cafe", "cafe", "travel", "cafe"], reminderMarker: "marker" });
    const out = unifyPushTransactions({
      ...none,
      cache: cacheOf(base),
      edits: [{ ...base, comment: "стало", changed: 200 }],
    });
    expect(out).toEqual([{ ...base, tag: ["cafe", "travel"], comment: "стало", changed: 200 }]);
    expect(base.tag).toEqual(["cafe", "cafe", "travel", "cafe"]);
  });

  it("правка комментария и удаление категории той же операции — одна запись с обоими изменениями", () => {
    const base = row({});
    const out = unifyPushTransactions({
      ...none,
      cache: cacheOf(base),
      edits: [row({ comment: "стало", changed: 200 })],
      repoints: [row({ tag: ["misc"], changed: 201 })],
      tagReplacements: new Map([["cafe", "misc"]]),
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "x", comment: "стало", tag: ["misc"], changed: 201 });
  });

  it("спорное поле решает правка человека: категорию сменили, а её старую удалили с заменой", () => {
    const out = unifyPushTransactions({
      ...none,
      cache: cacheOf(row({})),
      edits: [row({ tag: ["home"], changed: 200 })],
      repoints: [row({ tag: ["misc"], changed: 200 })],
      tagReplacements: new Map([["cafe", "misc"]]),
    });
    expect(out).toHaveLength(1);
    expect(out[0].tag).toEqual(["home"]);
  });

  it("правка ставит категорию, которую этот же запрос удаляет, — едет замена", () => {
    const out = unifyPushTransactions({
      ...none,
      cache: cacheOf(row({ tag: ["home"] })),
      edits: [row({ tag: ["cafe"], changed: 200 })],
      tagReplacements: new Map([["cafe", "misc"]]),
    });
    expect(out[0].tag).toEqual(["misc"]);
  });

  it("слияние контрагентов и удаление категории на одной операции складываются", () => {
    const out = unifyPushTransactions({
      ...none,
      cache: cacheOf(row({})),
      repoints: [row({ merchant: "m-main", changed: 200 }), row({ tag: null, changed: 200 })],
      tagReplacements: new Map([["cafe", null]]),
      merchantSurvivors: new Map([["m-dup", "m-main"]]),
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ merchant: "m-main", tag: null });
  });

  it("черновик со ссылкой на удаляемую категорию и объединяемого контрагента — едет с заменами", () => {
    const draft = row({ id: "draft-1", tag: ["cafe", "home"], merchant: "m-dup" });
    const out = unifyPushTransactions({
      ...none,
      cache: cacheOf(),
      created: [draft],
      tagReplacements: new Map([["cafe", "home"]]),
      merchantSurvivors: new Map([["m-dup", "m-main"]]),
    });
    expect(out).toEqual([{ ...draft, tag: ["home"], merchant: "m-main" }]);
  });

  it("метка изменения — от сборки запроса, даже если в кэше она новее", () => {
    const out = unifyPushTransactions({
      ...none,
      cache: cacheOf(row({ changed: 999 })),
      edits: [row({ comment: "стало", changed: 200 })],
    });
    expect(out[0].changed).toBe(200);
  });

  it("операция, которую этот же запрос удаляет, обновлением не едет", () => {
    const out = unifyPushTransactions({
      ...none,
      cache: cacheOf(row({})),
      edits: [row({ comment: "стало" })],
      repoints: [row({ tag: ["misc"] })],
      deletedIds: new Set(["x"]),
    });
    expect(out).toEqual([]);
  });

  it("разные операции не трогают друг друга и идут как были", () => {
    const a = row({ id: "a", comment: "a2", changed: 205 });
    const b = row({ id: "b", tag: ["home"], changed: 206 });
    const out = unifyPushTransactions({
      ...none,
      cache: cacheOf(row({ id: "a" }), row({ id: "b" })),
      edits: [a],
      repoints: [b],
    });
    expect(out.map((t) => t.id).sort()).toEqual(["a", "b"]);
    expect(out.find((t) => t.id === "a")).toEqual(a);
    expect(out.find((t) => t.id === "b")).toEqual(b);
  });
});

describe("правки, которым отправляться некуда", () => {
  it("операции больше нет в Дзен-мани — правка в `gone` и в журнале пропусков", () => {
    const out = buildPushItems({ ghost: { comment: "x" } }, cache([]));
    expect(out.toPush).toEqual([]);
    expect(out.gone).toEqual(["ghost"]);
    expect(out.skipped).toEqual([{ id: "ghost", reason: expect.stringContaining("больше нет") }]);
  });

  it("операция удалена в Дзен-мани (надгробие в кэше) — тоже `gone`", () => {
    const out = buildPushItems({ a: { comment: "x" } }, cache([zt("a", 1, true)]));
    expect(out.gone).toEqual(["a"]);
    expect(out.skipped[0].reason).toMatch(/удалена/);
  });

  it("правка счёта, совпавшая с облаком, — в `satisfied`", () => {
    const acc = { id: "acc-1", title: "Карта", archive: false } as unknown as import("./zenmoney").ZenAccount;
    const out = buildAccountPush({ "acc-1": { title: "Карта" } }, [acc], 1);
    expect(out.accounts).toEqual([]);
    expect(out.satisfied).toEqual(["acc-1"]);
  });
});

describe("повторная отправка после ограничения API", () => {
  it.each(["без изменений", "чужая правка", "удалено", "отменено здесь"])("%s", async scenario => {
    vi.useFakeTimers();
    try {
      const cloud = fullDiff(100);
      const row = cloud.transaction[0];
      const push = vi.spyOn(zenApi, "pushDiff")
        .mockRejectedValueOnce(new zenApi.ZenApiError("tooManyRequests", 429, null, 3000))
        .mockResolvedValue(cloud);
      const read = vi.spyOn(zenApi, "fetchDiff").mockResolvedValue({
        ...cloud,
        transaction: scenario === "чужая правка" ? [{ ...row, comment: "Телефон" }] : [],
        deletion: scenario === "удалено" ? [{ id: row.id, object: "transaction", stamp: 102, user: row.user }] : [],
      });
      const result = sendPush("test", 100, { transaction: [{ ...row, comment: "Компьютер" }] }, false, {
        originals: new Map([[row.id, row]]),
        stillPending: () => scenario !== "отменено здесь",
      }).catch(e => e);
      await vi.advanceTimersByTimeAsync(2999);
      expect(read).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledWith("test", 99);
      if (scenario === "без изменений") {
        expect(await result).toBe(cloud);
        expect(push).toHaveBeenCalledTimes(2);
      } else {
        expect(await result).toBeInstanceOf(Error);
        expect(push).toHaveBeenCalledTimes(1);
      }
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});
