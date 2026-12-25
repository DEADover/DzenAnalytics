/**
 * Reverse mapper: local `Transaction` edit → Zenmoney `ZenTransaction`.
 *
 * Phase 1 MVP scope. We push only the "safe" edit fields where the
 * inverse mapping is unambiguous:
 *
 *   • date            (direct YYYY-MM-DD)
 *   • payee           (string|null)
 *   • brand           (in dictionary → merchant id; not in dictionary →
 *                       fallback to free-text `payee` field)
 *   • comment         (string|null)
 *   • amount          (replaces the amount on the side that already has it)
 *   • currency        (replaces the instrument on the side that already has it)
 *   • category        (resolved to a single tag id by title)
 *   • subcategory     (resolved as a child tag where parent's title matches)
 *
 *   • kind change        — supported for the single-leg flips
 *                          Расход ↔ Доход ↔ Возврат: the money moves
 *                          between the income/outcome legs of the SAME
 *                          account (or, for income↔refund, stays put and
 *                          only the category flavour changes).
 *
 * Supported now: kind change expense↔income↔refund and to/from «Перевод»,
 * editing a transfer's accounts, account change for single-leg rows, AND
 * cross-currency cases — a kind flip on an FX row carries its op-amounts;
 * a transfer between accounts of different currencies takes a destination
 * amount; moving a row onto an account in another currency turns it into an
 * FX row (original sum becomes the op side).
 *
 * The only thing still NOT supported (skipped with a clear reason): moving
 * an ALREADY-FX row onto yet another different-currency account (a rare
 * triple-currency reshuffle that would need a fresh operational amount).
 *
 * Editors resolve names and queue new merchants before sending operations.
 * Existing edits without a matching dictionary record still fall back to
 * free-text payee. The push builder itself never creates merchants.
 *
 * Strategy: take the ORIGINAL `ZenTransaction` straight from cache and
 * apply only the fields the user actually touched. This preserves all
 * Zenmoney-specific fields we don't model locally (qrCode, latitude,
 * opIncome/opOutcome for FX, payeeRaw etc.) so a round-trip can't
 * accidentally blank them out.
 */

import { retryTransient } from "./zenRetry";
import { preferredMerchants } from "./payeeDirectory";
import { fetchDiff, pushDiff, ZenApiError, type PushPayload } from "./zenmoney";
import type {
  ZenAccount,
  ZenBudget,
  ZenDeletion,
  ZenDiffResponse,
  ZenMerchant,
  ZenReminderMarker,
  ZenTag,
  ZenTransaction,
} from "./zenmoney";
import type { ZenCache } from "./zenmoneyCache";
import { NO_CATEGORY, SERVICE_CATEGORIES } from "./zenmoneyMap";
import type { EditBases } from "./editBases";
import { dupKey } from "./counterpartyMatches";
import { exactLink, exactMerchantIndex } from "./exactCounterparties";
import type { TransactionEdit } from "../store/useEditsStore";
import type { TxKind } from "../types";
import { DEBT_TYPES } from "./accountType";
import { bothAccountsAreDebt, DEBT_ACCOUNT_ERROR } from "./operationValidation";
import { budgetTagPicker } from "./zenBudgets";
import { sameEntry } from "./pushQueue";
import { sameTransaction } from "./zenPushBatches";

export interface PushItem {
  id: string;
  /** Reconstructed ZenTransaction ready to send. */
  zen: ZenTransaction;
}

export interface PushBuildResult {
  /** Ready-to-send in-place updates (same id). */
  toPush: PushItem[];
  /**
   * Time-of-day edits, pushed as delete-old + create-new-id instead of an
   * in-place update. Zenmoney IGNORES a changed `created` on an existing
   * transaction (verified live + mirrors what Zerro does), so the ONLY way to
   * move a transaction's time is to recreate it under a fresh id. Same
   * `{ oldId, tx }` shape as a resurrection — the caller creates `tx` and
   * deletes `oldId` in the SAME push. See `buildResurrections` for the twin
   * "Zenmoney won't update this in place → recreate" pattern.
   */
  recreates: Resurrection[];
  /**
   * Правки операций, которых в Дзен-мани больше нет: удалены там или уже
   * пересозданы под новым id. Отправить их некуда и никогда не будет куда —
   * вызывающий снимает их с очереди, иначе счётчик «ждёт отправки» горел бы
   * вечно. Они же перечислены в `skipped` — для журнала.
   */
  gone: string[];
  /** Edits we couldn't transform — paired with a human-readable reason. */
  skipped: { id: string; reason: string; code?: "debt-pair" | "transaction" | "held" }[];
}

/** Synthetic categories minted in the forward mapper. They have no
 *  real Zenmoney tag, so pushing them is impossible. */
const SYNTHETIC_CATEGORIES = SERVICE_CATEGORIES;

/** Zenmoney account types that mark an operation as a debt/loan/credit move.
 *  Mirrors the forward mapper (`zenmoneyMap.ts`) which labels these «Долг». */
const DEBT_ACCOUNT_TYPES = DEBT_TYPES;

/**
 * Поля правки, которые не меняют структуру операции: их можно наложить прямо
 * на строку из кэша, не пересобирая ноги, счета и категории.
 *
 * `unseen` здесь потому, что отметку «просмотрено» проставляет сам `emit` —
 * отдельной обработки она не требует.
 */
const NON_STRUCTURAL_FIELDS = new Set(["comment", "date", "createdAt", "unseen"]);

/**
 * Replays the forward-mapper classification for a raw ZenTransaction so
 * we can tell what `kind` / `account` / `outcomeAccount` / `incomeAccount`
 * our local model originally derived from it. Used to decide whether an
 * overlay field is a *real* change or just an inherited copy from the
 * Edit-modal (which currently stashes every field into the patch).
 *
 * Mirrors `zenmoneyMap.ts` — including the refund heuristic: an
 * income-side movement tagged with an *expense* category
 * (`tag.showOutcome && !tag.showIncome`) is classified as `refund`.
 */
function classifyOriginal(
  zt: ZenTransaction,
  accountsById: Map<string, ZenAccount>,
  tagsById: Map<string, ZenTag>
): { kind: TxKind; account: string; outAcc: string; inAcc: string } {
  const outcome = zt.outcome || 0;
  const income = zt.income || 0;
  const outAcc = accountsById.get(zt.outcomeAccount)?.title || "";
  const inAcc = accountsById.get(zt.incomeAccount)?.title || "";
  const isTransfer =
    outcome > 0 && income > 0 && zt.outcomeAccount !== zt.incomeAccount;
  if (isTransfer) {
    return { kind: "transfer", account: outAcc, outAcc, inAcc };
  }
  if (outcome > 0) {
    return { kind: "expense", account: outAcc, outAcc, inAcc };
  }
  // Income-side. Check for the refund heuristic — same rule as the
  // forward mapper so this round-trips losslessly.
  let kind: TxKind = "income";
  const firstTag = zt.tag && zt.tag.length > 0 ? tagsById.get(zt.tag[0]) : null;
  if (firstTag && firstTag.showOutcome && !firstTag.showIncome) {
    kind = "refund";
  }
  return { kind, account: inAcc, outAcc, inAcc };
}

/**
 * Счёт для отправки: сначала по номеру, и только если номера нет — по
 * названию (правки, сохранённые до появления номеров, и импорт из файлов).
 *
 * Названия в Дзен-мани не уникальны: по одному названию нашёлся бы не тот
 * из двух «Т-Банков», и операция уехала бы на чужой счёт.
 */
export function pickAccount(
  accountsById: Map<string, ZenAccount>,
  accountsByTitle: Map<string, ZenAccount>,
  id: string | undefined,
  title: string | undefined
): ZenAccount | undefined {
  if (id) {
    const byId = accountsById.get(id);
    if (byId) return byId;
  }
  return title !== undefined ? accountsByTitle.get(title) : undefined;
}

/** Карта «название → счёт» для правок без номера: при совпадении названий —
 *  не архивный. */
export function accountsByTitleIndex(accounts: ZenAccount[]): Map<string, ZenAccount> {
  const out = new Map<string, ZenAccount>();
  for (const a of accounts) {
    const prev = out.get(a.title);
    if (!prev || (prev.archive && !a.archive)) out.set(a.title, a);
  }
  return out;
}

/** Меняет ли правка счёт: по номеру, если он в правке есть, иначе по названию. */
function accountChanged(
  editId: string | undefined,
  editTitle: string | undefined,
  origId: string,
  origTitle: string
): boolean {
  if (editId !== undefined) return editId !== origId;
  return editTitle !== undefined && editTitle !== origTitle;
}

/** Convert an edited `createdAt` (ISO) into Zenmoney's `created` (unix
 *  seconds). Zenmoney has no time column — the operation's time-of-day rides
 *  on `created`, same as Zerro. */
function applyCreatedAt(zen: ZenTransaction, edit: TransactionEdit): void {
  if (edit.createdAt === undefined) return;
  const ms = Date.parse(edit.createdAt);
  if (Number.isFinite(ms)) zen.created = Math.floor(ms / 1000);
}

/** Apply the always-safe scalar edits (date, time, comment) onto a built patch. */
function applyDateComment(zen: ZenTransaction, edit: TransactionEdit): void {
  if (edit.date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(edit.date)) {
    zen.date = edit.date;
  }
  applyCreatedAt(zen, edit);
  if (edit.comment !== undefined) {
    zen.comment = edit.comment || null;
  }
}

/**
 * Редактор передаёт в brand точное название из справочника, включая новые
 * записи в очереди. Ставим merchant и сохраняем исходный текст payee.
 * Для старых правок без записи в справочнике остаётся запасной вариант:
 * сохранить название в payee и снять merchant.
 * Пустое поле — человек стёр контрагента: снимаем и `merchant`, и `payee`
 * (иначе снова всплыл бы текст из выписки — «стереть» имеется в виду не это).
 */
export function applyBrand(
  zen: Pick<ZenTransaction, "merchant" | "payee">, edit: TransactionEdit, merchantsByTitle: ReadonlyMap<string, string>
): void {
  if (edit.payee !== undefined) zen.payee = edit.payee || null;
  if (edit.brand === undefined) return;
  const wanted = (edit.brand || "").trim();
  if (!wanted) {
    zen.merchant = null;
    zen.payee = null;
    return;
  }
  const merchantId = merchantsByTitle.get(wanted);
  if (merchantId) {
    zen.merchant = merchantId;
  } else {
    zen.merchant = null;
    zen.payee = wanted;
  }
}

/**
 * Build a TRANSFER ZenTransaction (Branch A): money leaves `outcomeAccount`
 * and lands on `incomeAccount`. Single-currency only — both accounts must
 * share an instrument (the UI offers one amount field). Returns a skip
 * reason for FX rows, missing/same accounts, or a cross-currency pair.
 * The accounts come from the edit overlay (titles) and fall back to the
 * original's legs so editing only the amount/comment of an existing
 * transfer still works.
 */
function buildTransferTarget(
  original: ZenTransaction,
  edit: TransactionEdit,
  orig: { outAcc: string; inAcc: string },
  accountsByTitle: Map<string, ZenAccount>,
  origIsTransfer: boolean,
  accountsById: Map<string, ZenAccount>
): { zen?: ZenTransaction; skip?: string; code?: "debt-pair" } {
  // Op-amounts (operation currency ≠ account currency) only matter when we're
  // EDITING an existing transfer — there they carry real per-leg FX info we
  // don't rebuild, so we still refuse. But when FLIPPING a regular operation
  // into a transfer, the op-amounts belong to the old single-leg record and
  // are irrelevant: both transfer legs live in their accounts' currencies
  // («Отправлено» / «Получено»), so we drop the op pair and build cleanly.
  if (
    origIsTransfer &&
    ((original.opIncome || 0) > 0 || (original.opOutcome || 0) > 0)
  ) {
    return {
      skip: "Перевод с операцией в другой валюте пока не поддерживается — отредактируйте его в Дзен-мани",
    };
  }
  const srcTitle = edit.outcomeAccount ?? orig.outAcc;
  const dstTitle = edit.incomeAccount ?? orig.inAcc;
  // Нога без правки — счёт исходной операции, по её номеру.
  const src =
    edit.outcomeAccountId !== undefined || edit.outcomeAccount !== undefined
      ? pickAccount(accountsById, accountsByTitle, edit.outcomeAccountId, edit.outcomeAccount)
      : accountsById.get(original.outcomeAccount);
  const dst =
    edit.incomeAccountId !== undefined || edit.incomeAccount !== undefined
      ? pickAccount(accountsById, accountsByTitle, edit.incomeAccountId, edit.incomeAccount)
      : accountsById.get(original.incomeAccount);
  if (!src) return { skip: `Счёт списания «${srcTitle}» не найден в Дзен-мани — выберите другой` };
  if (!dst) return { skip: `Счёт зачисления «${dstTitle}» не найден в Дзен-мани — выберите другой` };
  if (bothAccountsAreDebt(src, dst)) return { skip: DEBT_ACCOUNT_ERROR, code: "debt-pair" };
  if (src.id === dst.id) {
    return { skip: "Перевод на тот же счёт невозможен — выберите другой счёт зачисления" };
  }
  // Amount on the source leg (in the source account's currency).
  const outcome = edit.amount ?? (original.outcome || original.income);
  // Amount on the destination leg. Same currency → both legs equal (the UI
  // shows one amount field). Different currencies → the two legs hold
  // different sums in their own currencies, so we NEED the destination
  // amount; we never invent an exchange rate.
  let income: number;
  if (src.instrument === dst.instrument) {
    income = outcome;
  } else {
    income = edit.incomeAmount ?? original.income;
    if (!income) {
      return {
        skip: "У перевода между разными валютами нужна сумма зачисления — укажите её в Дзен-мани",
      };
    }
  }
  // A leg on the «Долги» (type debt) account makes this a «Долг» op — Zenmoney then
  // REQUIRES a non-null payee (the counterparty). This is the path for
  // converting a regular operation INTO a debt one (the original isn't a debt
  // op, so the dedicated debt branch upstream doesn't fire). Keep/require the
  // payee instead of nulling it (issue #19.7 / #19.1).
  const isDebtTransfer =
    DEBT_ACCOUNT_TYPES.has(src.type || "") || DEBT_ACCOUNT_TYPES.has(dst.type || "");
  let debtPayee: string | null = null;
  if (isDebtTransfer) {
    debtPayee = ((edit.brand ?? edit.payee ?? original.payee) || "").trim() || null;
    if (!debtPayee) {
      return { skip: "У долга обязателен контрагент — укажите, с кем он" };
    }
  }
  const zen: ZenTransaction = {
    ...original,
    outcome,
    income,
    outcomeAccount: src.id,
    incomeAccount: dst.id,
    outcomeInstrument: src.instrument,
    incomeInstrument: dst.instrument,
    opOutcome: 0,
    opIncome: 0,
    opOutcomeInstrument: null,
    opIncomeInstrument: null,
    // The source leg keeps any existing bank-reconciliation id; the
    // freshly-synthesised destination leg has none.
    outcomeBankID: original.outcome > 0 ? original.outcomeBankID : original.incomeBankID,
    incomeBankID: null,
    tag: null, // a transfer / debt op has no category tag in Zenmoney
    merchant: null,
    payee: debtPayee, // debt → counterparty; plain transfer → none
  };
  return { zen };
}

/**
 * Collapse a TRANSFER onto a single account (Branch B): transfer →
 * expense keeps the outcome leg; transfer → income/refund keeps the
 * income leg. The result account comes from the edit (else the kept
 * leg's account); same-currency only. Category is resolved from the
 * edit when present, otherwise the row goes untagged (a refund without
 * an expense tag round-trips as plain income — acceptable).
 */
function collapseTransfer(
  original: ZenTransaction,
  edit: TransactionEdit,
  orig: { outAcc: string; inAcc: string },
  targetKind: TxKind,
  accountsByTitle: Map<string, ZenAccount>,
  categories: TransactionTags,
  accountsById: Map<string, ZenAccount>
): { zen?: ZenTransaction; skip?: string } {
  if ((original.opIncome || 0) > 0 || (original.opOutcome || 0) > 0) {
    return {
      skip: "Перевод с операцией в другой валюте пока не поддерживается — отредактируйте его в Дзен-мани",
    };
  }
  const keepLeg: "outcome" | "income" =
    targetKind === "expense" ? "outcome" : "income";
  const keepInstr =
    keepLeg === "outcome" ? original.outcomeInstrument : original.incomeInstrument;
  const wantTitle = edit.account ?? (keepLeg === "outcome" ? orig.outAcc : orig.inAcc);
  const acc =
    edit.accountId !== undefined || edit.account !== undefined
      ? pickAccount(accountsById, accountsByTitle, edit.accountId, edit.account)
      : accountsById.get(keepLeg === "outcome" ? original.outcomeAccount : original.incomeAccount);
  if (!acc) return { skip: `Счёт «${wantTitle}» не найден в Дзен-мани — выберите другой` };
  if (acc.instrument !== keepInstr) {
    return {
      skip: "Перенос на счёт в другой валюте пока не поддерживается — отредактируйте операцию в Дзен-мани",
    };
  }
  const amount =
    edit.amount ?? (keepLeg === "outcome" ? original.outcome : original.income);
  const zen: ZenTransaction = { ...original };
  if (keepLeg === "outcome") {
    zen.outcome = amount;
    zen.income = 0;
    zen.outcomeBankID = original.outcomeBankID;
    zen.incomeBankID = null;
  } else {
    zen.income = amount;
    zen.outcome = 0;
    zen.incomeBankID = original.incomeBankID;
    zen.outcomeBankID = null;
  }
  // Single-leg invariant: both legs name the same account & instrument.
  zen.outcomeAccount = acc.id;
  zen.incomeAccount = acc.id;
  zen.outcomeInstrument = keepInstr;
  zen.incomeInstrument = keepInstr;
  zen.opOutcome = 0;
  zen.opIncome = 0;
  zen.opOutcomeInstrument = null;
  zen.opIncomeInstrument = null;
  if (
    edit.category &&
    edit.category !== NO_CATEGORY &&
    !SYNTHETIC_CATEGORIES.has(edit.category)
  ) {
    const resolved = categories.find(edit.category, edit.subcategory);
    if ("skip" in resolved) return resolved;
    const composed = composeTags(resolved.tag.id, original, edit, categories);
    if ("skip" in composed) return { skip: composed.skip };
    zen.tag = composed.tag;
  } else {
    // No category / «Без категории» / synthetic → tag-less.
    zen.tag = null;
  }
  return { zen };
}

/**
 * Build Zenmoney `deletion` entries for locally-deleted transactions.
 *
 * Only ids that still exist in the cloud cache are emitted — once the
 * cloud no longer has the transaction (already deleted, or never
 * synced), there's nothing to delete and we silently skip it. Each
 * deletion carries the transaction's `user` (the cloud requires it)
 * and a fresh `stamp` (unix seconds).
 */
export function buildDeletions(
  deletedIds: Iterable<string>,
  cache: ZenCache
): ZenDeletion[] {
  const byId = new Map(cache.transactions.map((t) => [t.id, t]));
  const stamp = Math.floor(Date.now() / 1000);
  const out: ZenDeletion[] = [];
  for (const id of deletedIds) {
    const zt = byId.get(id);
    if (!zt) continue; // not in cloud cache — nothing to delete
    if (zt.deleted) continue; // already a tombstone
    out.push({ id, object: "transaction", user: zt.user, stamp });
  }
  return out;
}

export interface Resurrection {
  /** Original (now permanently tombstoned) id — used to drop the spent
   *  snapshot once the re-create succeeds. */
  oldId: string;
  /** A fresh transaction (NEW id) to create in the cloud. */
  tx: ZenTransaction;
}

/**
 * A DETERMINISTIC new id derived from the tombstoned old id. Using a
 * stable derived id (instead of a random one) makes resurrection
 * idempotent: re-pushing the same restored row hits the SAME new id, so
 * the server upserts it rather than creating a duplicate. This is the
 * safety net against ever spamming copies if the post-push snapshot prune
 * doesn't land. UUID-shaped (Zenmoney ids are UUIDs); FNV-1a fill — not
 * cryptographic, just stable + collision-free enough against real ids.
 */
export function resurrectionId(oldId: string): string {
  const bytes: number[] = [];
  let h = 0x811c9dc5;
  for (let i = 0; i < 16; i++) {
    h ^= i + 0x9e;
    h = Math.imul(h, 0x01000193);
    for (let j = 0; j < oldId.length; j++) {
      h ^= oldId.charCodeAt(j);
      h = Math.imul(h, 0x01000193);
    }
    bytes.push((h >>> 0) & 0xff);
  }
  // Make it a valid RFC-4122 v4-shaped UUID — Zenmoney rejects ids that
  // aren't proper UUIDs. Set the version (4) and variant (10xx) bits.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, "0"));
  return (
    `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-` +
    `${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-` +
    `${hex.slice(10, 16).join("")}`
  );
}

/**
 * Build "resurrection" re-creates for restored transactions.
 *
 * Zenmoney tombstones are sticky: re-pushing a deleted id (even with
 * `deleted:false`) is rejected — the server keeps it deleted (verified
 * against the API). So we revive a row by **creating a copy with a new
 * id**, preserving every field (payee, merchant, tags, amounts, date…).
 *
 * Derived purely from state, so it's safe to recompute each push:
 *   • id still hidden locally (in `deletedIds`) → skip (keep it deleted)
 *   • id LIVE in the cloud cache                → skip (deletion was never
 *     pushed — the original is still there)
 *   • otherwise (restored + gone/tombstoned)    → re-create under a new id
 *
 * NB: a full sync returns deleted rows as `deleted:true` tombstones, which
 * land in `cache.transactions`. A tombstone does NOT count as "present" —
 * we only treat a LIVE (deleted !== true) row as still in the cloud.
 *
 * After a successful push the caller MUST drop the snapshots for the
 * returned `oldId`s, otherwise the next push would create duplicates.
 */
export function buildResurrections(
  payloads: Record<string, ZenTransaction>,
  deletedIds: Iterable<string>,
  cache: ZenCache,
  stampSeconds: number,
  mintId: (oldId: string) => string = resurrectionId
): Resurrection[] {
  const deletedSet = new Set(deletedIds);
  const liveInCache = new Set(
    cache.transactions.filter((t) => !t.deleted).map((t) => String(t.id))
  );
  const out: Resurrection[] = [];
  for (const id of Object.keys(payloads)) {
    if (deletedSet.has(id)) continue;
    if (liveInCache.has(id)) continue; // original still live → nothing to do
    const newId = mintId(id);
    // Idempotency: if the deterministic copy is already live in the cloud,
    // the resurrection already landed — skip it (its snapshot gets pruned).
    if (liveInCache.has(newId)) continue;
    out.push({
      oldId: id,
      tx: {
        ...payloads[id],
        id: newId,
        deleted: false,
        changed: stampSeconds,
      },
    });
  }
  return out;
}

/**
 * Walk every pending edit and classify it as push-ready or skipped.
 * Pure function — no IO, no API calls; can be called from a preview UI.
 */
export function buildPushItems(
  edits: Record<string, TransactionEdit>,
  cache: ZenCache,
  stampSeconds: number = Math.floor(Date.now() / 1000),
  mintId: (oldId: string) => string = resurrectionId,
  /** Контрагенты, заведённые локально и ещё не уехавшие в облако. Они попадают
   *  в ТОТ ЖЕ запрос, что и операции, поэтому ссылаться на их id можно уже
   *  сейчас — иначе «завести контрагента и поставить его в операцию» до первой
   *  отправки молча превращалось бы в свободный текст. */
  newMerchants: { id: string; title: string }[] = [],
  renames: Readonly<Record<string, string>> = {},
  matches?: {
    bases: EditBases; deleted: string[]; merges: Record<string, string>;
    deferredNames?: ReadonlySet<string>; deferredIds?: ReadonlySet<string>;
  }
): PushBuildResult {
  const transactionsById = new Map(cache.transactions.map((t) => [t.id, t]));
  const categories = indexTransactionTags(cache.tags);
  const tagsById = categories.byId;
  const instrumentsBySymbol = new Map(
    cache.instruments.map((i) => [i.shortTitle, i])
  );
  const accountsById = new Map(cache.accounts.map((a) => [a.id, a]));
  // Названия — только для правок без номера счёта (см. `pickAccount`).
  const accountsByTitle = accountsByTitleIndex(cache.accounts);
  const byTitle = editedMerchantIndex(cache.merchants, newMerchants, renames, cache.transactions);
  const newById = new Map(newMerchants.map(m => [m.id, m.title.trim()]));
  let exactIndex: ReturnType<typeof exactMerchantIndex> | undefined;

  const toPush: PushItem[] = [];
  const recreates: Resurrection[] = [];
  const skipped: PushBuildResult["skipped"] = [];
  const gone: string[] = [];

  // A built patch is either an in-place update (same id) or — when the user
  // changed the time-of-day (`created`) — a recreate (new id + delete old),
  // because Zenmoney silently drops a changed `created` on an existing row.
  // The comparison is against the cache `original.created`: every branch spreads
  // `...original` and only `applyCreatedAt` touches `zen.created`, so a diff here
  // means the user actually moved the time. All other edits (payee, category,
  // amount, legs…) ride along inside the recreated `tx` unchanged.
  const emit = (id: string, zen: ZenTransaction, original: ZenTransaction) => {
    // Проверяем результат правки ДО пересоздания, чтобы не удалить исходную
    // операцию, если одновременно поменяли время и выбрали неверный счёт.
    if (bothAccountsAreDebt(accountsById.get(zen.outcomeAccount), accountsById.get(zen.incomeAccount))) {
      skipped.push({ id, reason: DEBT_ACCOUNT_ERROR, code: "debt-pair" });
      return;
    }
    // Всё, что мы отправляем, пользователь у себя открывал или правил — значит
    // операция просмотрена. Дзен-мани держит это в `viewed`, и без явной
    // установки правка уезжала бы с прежним `viewed: false`, оставляя операцию
    // «новой» навсегда.
    const seen = { ...zen, viewed: true };
    if (zen.created !== original.created) {
      recreates.push({
        oldId: id,
        tx: { ...seen, id: mintId(id), changed: stampSeconds, deleted: false },
      });
    } else {
      toPush.push({ id, zen: { ...seen, changed: stampSeconds } });
    }
  };

  for (const [id, edit] of Object.entries(edits)) {
    const original = transactionsById.get(id);
    if (!original) {
      skipped.push({ id, reason: "Операции больше нет в Дзен-мани — проверьте очередь" });
      gone.push(id);
      continue;
    }
    if (original.deleted) {
      skipped.push({ id, reason: "Операция удалена в Дзен-мани — проверьте очередь" });
      gone.push(id);
      continue;
    }

    const selected = matches?.bases[id]?.brand?.selectedMerchantId;
    // У правки без ID имя отложенного получателя нельзя заново разрешать
    // по облачному справочнику: там уже может быть его тёзка.
    const target = matches?.bases[id]?.brand?.exactMerchantId;
    const pinned = selected ?? target;
    const wanted = edit.brand?.trim();
    if (wanted && (pinned ? matches?.deferredIds?.has(pinned) : matches?.deferredNames?.has(wanted))) {
      skipped.push({ id, reason: "Создание контрагента отложено. Проверьте получателя операции." });
      continue;
    }
    // После потери ответа в облаке уже могут быть и выбранная новая
    // запись, и её тёзка. Не заменяем подтверждённый ID по частоте имени.
    const merchantsByTitle = selected && wanted && newById.get(selected) === wanted
      ? new Map([[wanted, selected]]) : byTitle;
    if (selected && wanted && merchantsByTitle.get(wanted) !== selected) {
      skipped.push({ id, reason: "Справочник изменился. Выберите контрагента заново." });
      continue;
    }
    if (matches && target && edit.brand !== undefined) {
      exactIndex ??= exactMerchantIndex(cache.merchants, {
        created: newMerchants, renames, deleted: matches.deleted, merges: matches.merges,
      });
      // Повтор после потерянного ответа: облако уже могло принять этот id.
      const link = exactLink(original.merchant === target ? { ...original, merchant: null } : original, exactIndex);
      if (link?.merchant !== target || link.title !== edit.brand || edit.payee !== undefined || edit.kind === "transfer") {
        skipped.push({ id, reason: "Точного совпадения больше нет. Проверьте контрагента в операции." });
        continue;
      }
      // Автопривязка сама по себе не означает, что пользователь видел операцию.
      if (Object.keys(edit).length === 1) {
        toPush.push({ id, zen: { ...original, merchant: target, changed: stampSeconds } });
        continue;
      }
    }

    const origIsDebt =
      DEBT_ACCOUNT_TYPES.has(accountsById.get(original.outcomeAccount)?.type || "") ||
      DEBT_ACCOUNT_TYPES.has(accountsById.get(original.incomeAccount)?.type || "");

    // ── Branch 0 (FIRST): edit with no structural change ──────────────
    // Правка тронула только комментарий, дату, время или отметку
    // «просмотрено» — пересобирать операцию незачем: патчим строку из кэша
    // на месте.
    //
    // Это не оптимизация, а сохранность данных. Ниже ветка A для перевода
    // пересобирает ОБЕ ноги через `buildTransferTarget`, а тот принудительно
    // ставит `tag: null, merchant: null, payee: debtPayee` — у обычного
    // перевода `debtPayee` равен null. То есть человек, поправивший один
    // комментарий, терял в облаке получателя и привязку к контрагенту. По той
    // же причине ветка D пересчитывала `merchant` из текста плательщика и
    // могла молча проставить бренд, которого никто не выбирал.
    //
    // Испортить тут нечего по построению: основа — та самая строка, что уже
    // лежит на сервере, и меняются в ней ровно те поля, которые правил человек.
    //
    // Признак «неструктурности» — набор ключей правки, а не сравнение
    // значений. Окно правки операции кладёт в патч ТОЛЬКО изменённые поля
    // (см. `EditTransactionModal`), поэтому любой посторонний ключ означает
    // настоящее изменение, и мы честно уходим в разбор ниже. Ошибиться в эту
    // сторону безопасно: правка просто пойдёт прежним путём.
    const editedFields = Object.keys(edit);
    const nonStructural =
      editedFields.length > 0 &&
      editedFields.every((f) => NON_STRUCTURAL_FIELDS.has(f));
    // Долговая операция без плательщика — единственное исключение: ветка D
    // ниже отказывается от неё осознанно, потому что сервер требует `payee`.
    // Менять этот отказ здесь, без возможности проверить ответ сервера, не
    // будем.
    const debtWithoutPayee = origIsDebt && !(original.payee || "").trim();
    if (nonStructural && !debtWithoutPayee) {
      const zen: ZenTransaction = { ...original };
      applyDateComment(zen, edit);
      emit(id, zen, original);
      continue;
    }

    // Hard "no" for unsupported edit fields — but ONLY when the value
    // actually differs from what the forward mapper would have derived
    // from the original. The Edit-modal only stores fields the user actually
    // changed, but a patch can accumulate across saves — comparing against
    // the original lets us treat unchanged carry-overs as no-ops.
    const orig = classifyOriginal(original, accountsById, tagsById);
    const targetKind: TxKind = (edit.kind as TxKind | undefined) ?? orig.kind;

    const origIsTransfer = orig.kind === "transfer";
    const targetIsTransfer = targetKind === "transfer";

    // ── Branch D (FIRST): debt / loan / credit operation ──────────────
    // An operation touching a loan/credit/debt account. Zenmoney models
    // these specially and REQUIRES a non-null `payee` (the counterparty).
    // The generic transfer branch rebuilds both legs and nulls
    // payee/merchant/tag → the server rejects it with «Debt transaction
    // should have "payee" field set». So we PATCH IN PLACE: keep the debt
    // structure (leg roles, amounts, tag, merchant) and only apply the
    // counterparty, account-id swaps, date and comment. Structural edits we
    // can't round-trip safely (type flip, amount, currency) are refused.
    if (origIsDebt) {
      if (targetKind !== orig.kind) {
        skipped.push({
          id,
          reason:
            "Смена типа у долга пока не поддерживается — отредактируйте операцию в Дзен-мани",
        });
        continue;
      }
      if (
        edit.amount !== undefined &&
        edit.amount !== (original.outcome || original.income)
      ) {
        skipped.push({
          id,
          reason:
            "Смена суммы у долга пока не поддерживается — отредактируйте операцию в Дзен-мани",
        });
        continue;
      }
      const zen: ZenTransaction = { ...original };
      // Account-leg swaps (titles → ids). Keep the leg roles and refuse a
      // change of the account's currency (the debt leg structure stays).
      const swapLeg = (
        accId: string | undefined,
        title: string | undefined,
        origTitle: string,
        leg: "outcome" | "income"
      ): string | null => {
        const origId = leg === "outcome" ? original.outcomeAccount : original.incomeAccount;
        if (!accountChanged(accId, title, origId, origTitle)) return null;
        const a = pickAccount(accountsById, accountsByTitle, accId, title);
        if (!a) return `Счёт «${title}» не найден в Дзен-мани`;
        const curInstr = leg === "outcome" ? original.outcomeInstrument : original.incomeInstrument;
        if (a.instrument !== curInstr) {
          return "Смена счёта на счёт в другой валюте у долговой операции пока не поддерживается — отредактируйте операцию в Дзен-мани";
        }
        if (leg === "outcome") {
          zen.outcomeAccount = a.id;
        } else {
          zen.incomeAccount = a.id;
        }
        return null;
      };
      const errOut = origIsTransfer
        ? swapLeg(edit.outcomeAccountId, edit.outcomeAccount, orig.outAcc, "outcome")
        : null;
      const errIn = origIsTransfer
        ? swapLeg(edit.incomeAccountId, edit.incomeAccount, orig.inAcc, "income")
        : null;
      // Single-leg debt op (interest paid etc.): both legs share one account.
      const errSingle =
        !origIsTransfer &&
        accountChanged(edit.accountId, edit.account, original.outcomeAccount, orig.account)
          ? (() => {
              const a = pickAccount(accountsById, accountsByTitle, edit.accountId, edit.account);
              if (!a) return `Счёт «${edit.account}» не найден в Дзен-мани`;
              if (a.instrument !== original.outcomeInstrument)
                return "Смена счёта на счёт в другой валюте у долговой операции пока не поддерживается — отредактируйте операцию в Дзен-мани";
              zen.outcomeAccount = a.id;
              zen.incomeAccount = a.id;
              return null;
            })()
          : null;
      const accErr = errOut || errIn || errSingle;
      if (accErr) {
        skipped.push({ id, reason: accErr });
        continue;
      }
      applyDateComment(zen, edit);
      // Counterparty — the editor's «Получатель» maps to `brand`. A debt op
      // MUST keep a non-null payee, so prefer the explicit edit, else the
      // original's payee.
      let payeeStr = original.payee || "";
      if (edit.brand !== undefined) payeeStr = (edit.brand || "").trim();
      if (edit.payee !== undefined) payeeStr = (edit.payee || "").trim();
      if (!payeeStr) {
        skipped.push({
          id,
          reason: "У долга обязателен контрагент — укажите, с кем он",
        });
        continue;
      }
      zen.payee = payeeStr;
      if (edit.brand !== undefined || edit.payee !== undefined) {
        zen.merchant = merchantsByTitle.get(payeeStr) ?? null;
      }
      emit(id, zen, original);
      continue;
    }

    // ── Branch A: target is a transfer ────────────────────────────────
    // Covers flip → transfer AND editing the accounts/amount of an
    // existing transfer (transfer → transfer). Both legs are rebuilt by
    // buildTransferTarget; single-currency only, FX is refused inside.
    if (targetIsTransfer) {
      const built = buildTransferTarget(
        original,
        edit,
        orig,
        accountsByTitle,
        origIsTransfer,
        accountsById
      );
      if (built.skip) {
        skipped.push({ id, reason: built.skip, code: built.code });
        continue;
      }
      const zen = built.zen!;
      applyDateComment(zen, edit);
      emit(id, zen, original);
      continue;
    }

    // ── Branch B: transfer → single-leg (expense/income/refund) ───────
    // Collapse the two legs onto one account; FX refused inside.
    if (origIsTransfer) {
      const built = collapseTransfer(
        original,
        edit,
        orig,
        targetKind,
        accountsByTitle,
        categories,
        accountsById
      );
      if (built.skip) {
        skipped.push({ id, reason: built.skip });
        continue;
      }
      const zen = built.zen!;
      applyDateComment(zen, edit);
      // У перевода контрагента нет — у расхода или дохода из него он
      // появляется только из правки. Без этого он терялся при отправке.
      applyBrand(zen, edit, merchantsByTitle);
      emit(id, zen, original);
      continue;
    }

    // ── Branch C: neither side is a transfer (expense ↔ income ↔ refund)
    // Single-leg, same-account flips: the money moves between the income
    // and outcome legs of the SAME account, or (income↔refund) stays put
    // and only the category flavour differs.
    const origLeg: "income" | "outcome" =
      orig.kind === "expense" ? "outcome" : "income";
    const targetLeg: "income" | "outcome" =
      targetKind === "expense" ? "outcome" : "income";

    // Refuse synthetic-category edits — Zen has no tag with that name.
    if (edit.category && SYNTHETIC_CATEGORIES.has(edit.category)) {
      skipped.push({
        id,
        reason: `«${edit.category}» — ярлык сервиса, а не категория Дзен-мани. Выберите категорию из Дзен-мани`,
      });
      continue;
    }

    // ── Build the patched ZenTransaction ──────────────────────────────
    const zen: ZenTransaction = { ...original };

    // Apply a kind flip by moving the money between legs of the SAME
    // account. The account ids stay as-is (both already point to the same
    // account); we move the amount, the instrument and the bank id onto the
    // target leg and zero the source leg. For an FX row we also carry the
    // operational pair (opOutcome/opOutcomeInstrument — the foreign-currency
    // side) so a "spent $10 from a RUB card" row keeps its $10 when flipped
    // to income. For a plain row the op fields are 0/null and move as no-ops.
    // income↔refund don't move legs (origLeg === targetLeg) — only the
    // category flavour differs, handled by the category edit below.
    if (targetKind !== orig.kind && origLeg !== targetLeg) {
      if (targetLeg === "income") {
        zen.income = original.outcome;
        zen.incomeInstrument = original.outcomeInstrument;
        zen.incomeBankID = original.outcomeBankID;
        zen.opIncome = original.opOutcome;
        zen.opIncomeInstrument = original.opOutcomeInstrument;
        zen.outcome = 0;
        zen.outcomeBankID = null;
        zen.opOutcome = 0;
        zen.opOutcomeInstrument = null;
      } else {
        zen.outcome = original.income;
        zen.outcomeInstrument = original.incomeInstrument;
        zen.outcomeBankID = original.incomeBankID;
        zen.opOutcome = original.opIncome;
        zen.opOutcomeInstrument = original.opIncomeInstrument;
        zen.income = 0;
        zen.incomeBankID = null;
        zen.opIncome = 0;
        zen.opIncomeInstrument = null;
      }
    }

    if (edit.date !== undefined) {
      // We only accept ISO YYYY-MM-DD here — the EditTransactionModal
      // already guards on this, but be defensive in case of stale data.
      if (/^\d{4}-\d{2}-\d{2}$/.test(edit.date)) {
        zen.date = edit.date;
      }
    }
    applyCreatedAt(zen, edit);
    if (edit.comment !== undefined) {
      zen.comment = edit.comment || null;
    }
    applyBrand(zen, edit, merchantsByTitle);

    // Amount + currency go on `targetLeg` — the leg that holds the money
    // after any kind flip (for unchanged rows targetLeg === the original
    // non-zero leg, so this matches the old behaviour). This runs AFTER
    // the leg-move above, so an edited amount overrides the moved value.
    if (edit.amount !== undefined) {
      if (targetLeg === "outcome") zen.outcome = edit.amount;
      else zen.income = edit.amount;
    }

    if (edit.currency !== undefined) {
      const instr = instrumentsBySymbol.get(edit.currency);
      if (instr) {
        if (targetLeg === "outcome") zen.outcomeInstrument = instr.id;
        else zen.incomeInstrument = instr.id;
      } else {
        skipped.push({
          id,
          reason: `Валюта «${edit.currency}» не найдена в Дзен-мани — выберите другую`,
        });
        continue;
      }
    }

    // Основная категория: `undefined` — не менялась, `null` — снята.
    let mainTag: string | null | undefined = undefined;
    if (edit.category !== undefined) {
      if (edit.category === NO_CATEGORY || edit.category === "") {
        // «Без категории» = no tag. Zenmoney has no uncategorized tag, so a
        // clear is simply `tag: null` — never a lookup (which would 404).
        mainTag = null;
      } else {
        const resolved = categories.find(edit.category, edit.subcategory);
        if ("skip" in resolved) {
          skipped.push({ id, reason: resolved.skip });
          continue;
        }
        mainTag = resolved.tag.id;
      }
    } else if (edit.subcategory !== undefined && (original.tag?.[0] || edit.subcategory)) {
      // The user changed only the subcategory. Try to find a sibling tag
      // with the same parent. If we can't, skip — better than silently
      // dropping the subcategory change.
      const originalTag = original.tag?.[0] ? tagsById.get(original.tag[0]) : undefined;
      const parent = originalTag?.parent ? tagsById.get(originalTag.parent) : originalTag;
      if (!parent || parent.archive) {
        skipped.push({ id, reason: "Не удалось определить категорию операции. Выберите категорию и подкатегорию заново." });
        continue;
      }
      const resolved = categories.find(parent.title, edit.subcategory, parent.id);
      if ("skip" in resolved) {
        skipped.push({ id, reason: resolved.skip });
        continue;
      }
      mainTag = resolved.tag.id;
    }
    // Список тегов пересобираем, только если менялась основная или вторые:
    // иначе правка суммы или комментария переписывала бы теги без нужды.
    if (mainTag !== undefined || edit.extraCategories !== undefined) {
      const main = mainTag !== undefined ? mainTag : (original.tag?.[0] ?? null);
      const composed = composeTags(main, original, edit, categories);
      if ("skip" in composed) {
        skipped.push({ id, reason: composed.skip });
        continue;
      }
      zen.tag = composed.tag;
    }

    // Account change (non-transfer rows). Runs last so the effective leg
    // instrument already reflects any kind-flip and currency edit above —
    // that keeps account+kind and account+currency combos correct.
    const origLegId = targetLeg === "outcome" ? original.outcomeAccount : original.incomeAccount;
    if (accountChanged(edit.accountId, edit.account, origLegId, orig.account)) {
      const newAcc = pickAccount(accountsById, accountsByTitle, edit.accountId, edit.account);
      if (!newAcc) {
        skipped.push({ id, reason: `Счёт «${edit.account}» не найден в Дзен-мани — выберите другой` });
        continue;
      }
      const effInstr =
        targetLeg === "outcome" ? zen.outcomeInstrument : zen.incomeInstrument;
      if (newAcc.instrument !== effInstr) {
        // Cross-currency move → the row becomes an FX operation: the sum on
        // the leg is now in the NEW account's currency (edit.amount), while
        // the ORIGINAL sum/currency becomes the operational (op) side. We
        // never invent a rate — the user must supply the new-currency amount.
        if ((original.opOutcome || 0) > 0 || (original.opIncome || 0) > 0) {
          skipped.push({
            id,
            reason:
              "Перенос валютной операции на счёт другой валюты пока не поддерживается — отредактируйте её в Дзен-мани",
          });
          continue;
        }
        if (edit.amount === undefined) {
          skipped.push({
            id,
            reason:
              "Для переноса на счёт в другой валюте нужна сумма в валюте нового счёта — укажите её в Дзен-мани",
          });
          continue;
        }
        const origAmt =
          targetLeg === "outcome" ? original.outcome : original.income;
        const origInstr =
          targetLeg === "outcome"
            ? original.outcomeInstrument
            : original.incomeInstrument;
        if (targetLeg === "outcome") {
          zen.outcomeInstrument = newAcc.instrument;
          zen.opOutcome = origAmt;
          zen.opOutcomeInstrument = origInstr;
          zen.opIncome = 0;
          zen.opIncomeInstrument = null;
        } else {
          zen.incomeInstrument = newAcc.instrument;
          zen.opIncome = origAmt;
          zen.opIncomeInstrument = origInstr;
          zen.opOutcome = 0;
          zen.opOutcomeInstrument = null;
        }
      }
      // Non-transfer invariant: both legs point at the same account.
      zen.outcomeAccount = newAcc.id;
      zen.incomeAccount = newAcc.id;
    }

    // Server uses `changed` for last-write-wins conflict resolution.
    // Setting it to "now" ensures our edit wins over anything older on
    // the server. (Conflicts where the cloud changed since our last sync
    // are checked before building the payload; see useZenmoneyStore.)
    // A time-of-day change routes to a recreate instead (see `emit`).
    emit(id, zen, original);
  }

  return { toPush, recreates, skipped, gone };
}

/** После перезагрузки ответ на запись мог потеряться. Накладываемые на
 * свежие данные правки, которые уже ничего не меняют, повторять не нужно.
 * Проверяем только обновления на месте. У пересозданий меняется ID, а
 * черновики и удаления сверяются отдельно. */
export function reconcilePendingEdits(
  built: PushBuildResult,
  bases: EditBases,
  verified: ZenCache | undefined,
  deleted: ReadonlySet<string>,
  drafts: Readonly<Record<string, ZenTransaction>>
) {
  const cloud = verified && built.toPush.length
    ? new Map(verified.transactions.map(t => [t.id, t]))
    : undefined;
  const conflicts = new Set<string>();
  for (const id of [...built.toPush.map(i => i.id), ...built.recreates.map(r => r.oldId), ...built.gone]) {
    if (!deleted.has(id) && bases[id]?.conflict) conflicts.add(id);
  }
  const confirmed: string[] = [];
  const pending = built.toPush.filter(({ id, zen }) => {
    if (deleted.has(id) || conflicts.has(id)) return false;
    if (!cloud || id in drafts || !sameTransaction(zen, cloud.get(id), true)) return true;
    confirmed.push(id);
    return false;
  });
  return { confirmed, pending, conflicts };
}

/**
 * Индекс тегов Дзен-мани для проверки «а такая категория вообще существует» —
 * по тому же правилу, по которому её ищет отправка. Нужно, чтобы предупреждать
 * ДО отправки, а не показывать пропуск постфактум в логе синхронизации.
 * Возвращает готовую функцию: справочник разбирается один раз, а не на каждую
 * из тысяч проверяемых операций.
 */
export function makeCategoryChecker(
  tags: ZenTag[]
): (category: string, subcategory: string | null) => boolean {
  const categories = indexTransactionTags(tags);
  return (category, subcategory) => {
    // «Без категории» — это очистка тега, отправке ничего не мешает.
    if (!category || category === NO_CATEGORY) return true;
    // «Перевод» и «Долг» — ярлыки сервиса. Раньше проверка пропускала их как
    // «тег не нужен», а отправка ту же правку отклоняла: правило записывало её,
    // и она навсегда оставалась неотправленной.
    if (SYNTHETIC_CATEGORIES.has(category)) return false;
    return "tag" in categories.find(category, subcategory);
  };
}

/**
 * Справочники для правил, меняющих тип операции (#98): долговые счета, валюты
 * счетов и то, куда годится категория. По тем же данным, по которым отправка
 * решает, примет ли она правку.
 */
export function makeKindChecks(
  cache: Pick<ZenCache, "accounts" | "instruments" | "tags"> & Partial<Pick<ZenCache, "transactions">>
): {
  /** Счёт — номером или названием (номер в приоритете: названия не уникальны). */
  isDebtAccount: (ref: string) => boolean;
  hasOperationAmounts: (id: string) => boolean;
  accountCurrency: (ref: string) => string | null;
  categorySides: (
    category: string,
    subcategory: string | null
  ) => { income: boolean; outcome: boolean } | null;
} {
  const instruments = new Map((cache.instruments ?? []).map((i) => [i.id, i.shortTitle]));
  const accounts = accountsByTitleIndex(cache.accounts ?? []);
  const accountsById = new Map((cache.accounts ?? []).map((a) => [a.id, a]));
  const accountOf = (ref: string) => accountsById.get(ref) ?? accounts.get(ref);
  const categories = indexTransactionTags(cache.tags ?? []);
  // Операции с суммой в валюте, отличной от валюты счёта, — на любой из ног.
  // Перевод с такой суммой отправка в расход или доход не превращает.
  const withOp = new Set(
    (cache.transactions ?? [])
      .filter((t) => (t.opIncome || 0) > 0 || (t.opOutcome || 0) > 0)
      .map((t) => t.id)
  );
  return {
    isDebtAccount: (ref) => DEBT_ACCOUNT_TYPES.has(accountOf(ref)?.type || ""),
    hasOperationAmounts: (id) => withOp.has(id),
    accountCurrency: (ref) => {
      const a = accountOf(ref);
      return a ? instruments.get(a.instrument) ?? null : null;
    },
    categorySides: (category, subcategory) => {
      if (!category || category === NO_CATEGORY || SYNTHETIC_CATEGORIES.has(category)) return null;
      const result = categories.find(category, subcategory);
      if ("skip" in result) return null;
      return { income: !!result.tag.showIncome, outcome: !!result.tag.showOutcome };
    },
  };
}

type TransactionTags = ReturnType<typeof indexTransactionTags>;
type TagMatch = { tag: ZenTag } | { skip: string };

// Редактор обрезает пробелы по краям каждого поля. Применяем то же
// преобразование к справочнику, не меняя названия и ID в кэше Дзен-мани.
function categoryName(title: string): string {
  return title.trim().normalize("NFC");
}

function indexTransactionTags(tags: ZenTag[]) {
  const byId = new Map(tags.map((t) => [t.id, t]));
  const byTitle = new Map<string, ZenTag[]>();
  for (const tag of byId.values()) {
    if (tag.archive) continue;
    const parent = tag.parent ? byId.get(tag.parent) : null;
    if (tag.parent && (!parent || parent.archive)) continue;
    const name = categoryName(tag.title);
    const list = byTitle.get(name) ?? [];
    list.push(tag);
    byTitle.set(name, list);
  }

  function find(category: string, subcategory?: string | null, parentId?: string): TagMatch {
    const root = categoryName(category);
    const leaf = categoryName(subcategory ?? "");
    const candidates = byTitle.get(leaf || root) ?? [];
    // В очереди может оказаться полный путь в одном поле. Не разбиваем
    // название со слешем, если оно само есть в справочнике.
    if (!parentId && !leaf && !candidates.length && root.includes(" / ")) {
      return findFull(root);
    }
    let matches: ZenTag[];
    if (leaf) {
      // При правке одной подкатегории уже известен ID родителя.
      matches = candidates.filter((tag) => {
        if (!tag.parent) return false;
        if (parentId) return tag.parent === parentId;
        return categoryName(byId.get(tag.parent)!.title) === root;
      });
    } else if (parentId) {
      matches = candidates.filter((tag) => tag.id === parentId);
    } else {
      const roots = candidates.filter((tag) => !tag.parent);
      // Старые правки могли содержать только название дочернего тега.
      matches = roots.length ? roots : candidates;
    }
    const label = leaf ? `${root} / ${leaf}` : root;
    if (matches.length === 1) return { tag: matches[0] };
    if (matches.length > 1) {
      return { skip: `В справочнике несколько категорий «${label}». Уточните названия в Дзен-мани и выполните синхронизацию.` };
    }
    return { skip: `Категория «${label}» не найдена в локальном справочнике. Выполните полную синхронизацию и выберите категорию заново.` };
  }

  function findFull(full: string): TagMatch {
    const [category, ...rest] = full.split(/\s*\/\s*/);
    return find(category, rest.join(" / "));
  }

  return { byId, find, findFull };
}

/**
 * Итоговый список тегов операции: основная категория первой, дальше — вторые
 * (#69).
 *
 * РАНЬШЕ ВТОРЫЕ СТИРАЛИСЬ. Смена основной категории записывала в Дзен-мани
 * один-единственный тег, и «Отпуск», поставленный второй категорией, пропадал
 * из облака молча — даже у тех, кто этих категорий в сервисе и не видел.
 * Теперь вторые берутся из правки, если их меняли, а иначе — из облака как
 * есть.
 *
 * Без основной вторые не живут: Дзен-мани считает основной первую по порядку,
 * и снятая основная молча сделала бы основной «Отпуск». Такую правку не
 * отправляем, а объясняем, что мешает.
 */
function composeTags(
  main: string | null,
  original: ZenTransaction,
  edit: TransactionEdit,
  categories: TransactionTags
): { tag: string[] | null } | { skip: string } {
  let extras: string[];
  if (edit.extraCategories !== undefined) {
    extras = [];
    for (const full of edit.extraCategories) {
      const result = categories.findFull(full);
      if ("skip" in result) return result;
      extras.push(result.tag.id);
    }
  } else {
    extras = (original.tag ?? []).slice(1);
  }
  const unique = extras.filter((id, i) => id !== main && extras.indexOf(id) === i);
  if (main === null) {
    if (unique.length === 0) return { tag: null };
    const names = unique.map((id) => categories.byId.get(id)?.title ?? id).join(", ");
    return {
      skip: `У операции есть и другие категории — ${names}. Без основной Дзен-мани их не хранит: сначала уберите их или задайте основную`,
    };
  }
  return { tag: [main, ...unique] };
}

/** A fresh UUID for a locally-created transaction. Thin wrapper around
 *  `crypto.randomUUID()` so the create flow can inject a stable id in tests. */
export function newDraftId(): string {
  return crypto.randomUUID();
}

/** User-supplied fields for a brand-new transaction (create flow). Mirrors
 *  the EditTransactionModal state, but for a row that has no original. */
export interface DraftFields {
  /** В режиме долга эта сторона подбирается по валюте реального счёта. */
  debtSide?: "outcome" | "income";
  /** Справочник формы исключает скрытые личные счета других участников. */
  visibleDebtIds?: readonly string[];
  /** Pre-generated UUID (see `newDraftId`); injected for testability. */
  id: string;
  kind: TxKind;
  /** ISO YYYY-MM-DD. */
  date: string;
  /** Main-leg amount, in the source account's own currency. */
  amount: number;
  /** Primary account title: source for expense/transfer, destination for
   *  income/refund. For a transfer, `incomeAccount` names the destination. */
  account: string;
  /** Номер счёта к `account` — по нему счёт и ищется (названия не уникальны). */
  accountId?: string;
  /** Transfer destination account title (transfer only). */
  incomeAccount?: string;
  /** Номер счёта зачисления к `incomeAccount`. */
  incomeAccountId?: string;
  /** Destination-leg amount for a cross-currency transfer (in the
   *  destination account's currency). Ignored when both legs share a
   *  currency (income mirrors `amount`). */
  incomeAmount?: number;
  /** Operation timestamp (unix seconds). When set, becomes the draft's
   *  `created` (the time-of-day); otherwise the build stamp (≈ now) is used.
   *  `changed` always stays at the build stamp so sync ordering is correct. */
  createdSeconds?: number;
  /** Category / subcategory for expense/income/refund (not transfer). */
  category?: string;
  subcategory?: string | null;
  /** Brand-or-free-text counterparty. Resolved to a merchant id when it
   *  matches the dictionary, else stored as a free-text payee. */
  payee?: string;
  /** Уже выбранная запись, включая локальное переименование или дубль. */
  merchantId?: string;
  comment?: string;
  /** Вторые категории новой операции — полными названиями (#69). */
  extraCategories?: string[];
  /**
   * Откуда операция. Части разделения — `"split"`, как у разделения в самом
   * Дзен-мани; обычная новая операция — пусто.
   */
  source?: string | null;
  /** Название получателя из банка — у частей разделения его переносим с исходной. */
  originalPayee?: string | null;
  /**
   * Дата плана (`reminderMarker`), которую закрывает эта операция, — у факта,
   * сохранённого из запланированной. Сама дата уходит `processed` тем же
   * запросом (`lib/planActions`).
   */
  reminderMarker?: string | null;
}

export type DraftBuildResult =
  | { zen: ZenTransaction; skip?: undefined }
  | { zen?: undefined; skip: string };

/**
 * Build a complete `ZenTransaction` for a brand-new (draft) operation from
 * the user's form fields, resolving accounts / instruments / tags / merchants
 * against the live cache. Pure — no IO. Returns `{ skip }` with a
 * human-readable reason when a required field can't be resolved.
 *
 * Single-leg (expense/income/refund): both legs point at the same account,
 * amount in that account's own currency. Transfer: two accounts; for a
 * cross-currency transfer the user supplies both leg amounts (we never
 * invent a rate). The forward mapper re-derives kind/«Перевод»/«Долг» from
 * the legs, so we don't set a tag on transfers.
 */
export function buildDraftTransaction(
  fields: DraftFields,
  cache: Pick<ZenCache, "accounts" | "tags" | "merchants" | "user">,
  stampSeconds: number,
  /**
   * Контрагенты, заведённые локально и ещё не уехавшие в облако.
   *
   * Без них операция, созданная под свежим контрагентом, теряла бы его:
   * в кэше имени ещё нет, и оно уходило свободной строкой. Отправка такие
   * черновики уже учитывает (`buildPushItems`), а сборка операции — нет,
   * и эта асимметрия и была дырой.
   */
  newMerchants: NewCounterpartyDraft[] = []
): DraftBuildResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.date)) {
    return { skip: "Не распознана дата — выберите её заново" };
  }
  if (!(fields.amount > 0)) {
    return { skip: "Укажите сумму больше нуля" };
  }

  const accountsByTitle = accountsByTitleIndex(cache.accounts);
  const accountsById = new Map(cache.accounts.map((a) => [a.id, a]));
  const categories = indexTransactionTags(cache.tags);
  const merchantsByTitle = merchantIndex(cache.merchants, newMerchants);

  const user = cache.user[0]?.id;
  if (user == null) return { skip: "Нет данных пользователя — синхронизируйтесь с Дзен-мани" };

  // Base shell — every field present, Zenmoney-safe defaults.
  const zen: ZenTransaction = {
    id: fields.id,
    user,
    date: fields.date,
    income: 0,
    outcome: 0,
    changed: stampSeconds,
    incomeInstrument: 0,
    outcomeInstrument: 0,
    created: fields.createdSeconds ?? stampSeconds,
    originalPayee: fields.originalPayee ?? null,
    deleted: false,
    viewed: true,
    hold: null,
    qrCode: null,
    source: fields.source ?? null,
    incomeAccount: "",
    outcomeAccount: "",
    tag: null,
    comment: fields.comment ? fields.comment : null,
    payee: null,
    opIncome: null,
    opOutcome: null,
    opIncomeInstrument: null,
    opOutcomeInstrument: null,
    latitude: null,
    longitude: null,
    merchant: null,
    incomeBankID: null,
    outcomeBankID: null,
    reminderMarker: fields.reminderMarker ?? null,
  };

  if (fields.kind === "transfer") {
    let src = pickAccount(accountsById, accountsByTitle, fields.accountId, fields.account);
    let dst =
      fields.incomeAccountId || fields.incomeAccount
        ? pickAccount(accountsById, accountsByTitle, fields.incomeAccountId, fields.incomeAccount)
        : undefined;
    if (fields.debtSide) {
      // Служебные счета разных валют могут называться одинаково.
      const real = fields.debtSide === "income" ? src : dst;
      if (!real) return { skip: "Выберите счёт для долговой операции." };
      const requested = fields.debtSide === "income" ? fields.incomeAccountId : fields.accountId;
      const debts = cache.accounts.filter((a) =>
        DEBT_ACCOUNT_TYPES.has(a.type) && a.instrument === real.instrument &&
        (!fields.visibleDebtIds || fields.visibleDebtIds.includes(a.id))
      );
      if (!debts.length) {
        return { skip: "Нет долгового счёта в валюте выбранного счёта. Выберите другой счёт или синхронизируйтесь." };
      }
      const active = debts.filter(a => !a.archive);
      const candidates = active.length ? active : debts;
      const sameRole = candidates.filter(a => (a.role ?? null) === (real.role ?? null));
      const shared = candidates.filter(a => a.role == null);
      const preferred = sameRole.length ? sameRole : shared.length ? shared : candidates;
      const debt = debts.find(a => a.id === requested) ?? (preferred.length === 1 ? preferred[0] : undefined);
      if (!debt) return { skip: "В этой валюте несколько долговых счетов. Уточните участника в настройках." };
      if (fields.debtSide === "income") dst = debt;
      else src = debt;
    }
    if (!src) return { skip: `Счёт «${fields.account}» не найден в Дзен-мани — выберите другой` };
    if (!dst) {
      return { skip: `Счёт зачисления «${fields.incomeAccount ?? ""}» не найден в Дзен-мани — выберите другой` };
    }
    if (src.id === dst.id) return { skip: "Счета перевода совпадают — выберите другой счёт зачисления" };
    const sameCurrency = src.instrument === dst.instrument;
    const incomeAmount = sameCurrency ? fields.amount : fields.incomeAmount;
    if (!sameCurrency && !(incomeAmount! > 0)) {
      return { skip: "У перевода в другой валюте укажите сумму зачисления" };
    }
    zen.outcomeAccount = src.id;
    zen.outcomeInstrument = src.instrument;
    zen.outcome = fields.amount;
    zen.incomeAccount = dst.id;
    zen.incomeInstrument = dst.instrument;
    zen.income = incomeAmount!;
  } else {
    // Single-leg: expense leaves the account, income/refund lands in it.
    const acc = pickAccount(accountsById, accountsByTitle, fields.accountId, fields.account);
    if (!acc) return { skip: `Счёт «${fields.account}» не найден в Дзен-мани — выберите другой` };
    zen.outcomeAccount = acc.id;
    zen.incomeAccount = acc.id;
    zen.outcomeInstrument = acc.instrument;
    zen.incomeInstrument = acc.instrument;
    if (fields.kind === "expense") {
      zen.outcome = fields.amount;
    } else {
      zen.income = fields.amount;
    }

    // Pick a category, or «Без категории» for a tag-less operation.
    const category = (fields.category || "").trim();
    if (!category) return { skip: "Укажите категорию" };
    if (category !== NO_CATEGORY) {
      if (SYNTHETIC_CATEGORIES.has(category)) {
        return { skip: `«${category}» — ярлык сервиса, а не категория Дзен-мани. Выберите категорию из Дзен-мани` };
      }
      const result = categories.find(category, fields.subcategory);
      if ("skip" in result) return result;
      const tagId = result.tag.id;
      const extras: string[] = [];
      for (const full of fields.extraCategories ?? []) {
        const extra = categories.findFull(full);
        if ("skip" in extra) return extra;
        const id = extra.tag.id;
        if (id !== tagId && !extras.includes(id)) extras.push(id);
      }
      zen.tag = [tagId, ...extras];
    } else if ((fields.extraCategories ?? []).length > 0) {
      // Без основной вторые не живут — см. `composeTags`.
      return { skip: "Задайте основную категорию: без неё Дзен-мани вторые не хранит" };
    }
    // «Без категории» → leave zen.tag = null (an uncategorized operation).
  }

  // Counterparty. A DEBT op (one leg is a debt-type account) MUST keep a
  // non-null `payee` — Zenmoney rejects it otherwise — so we always write
  // payee (and link the merchant too when the name is known). For a normal
  // op the usual rule applies: known brand → merchant id, else free-text payee.
  const outAccount = accountsById.get(zen.outcomeAccount);
  const inAccount = accountsById.get(zen.incomeAccount);
  if (bothAccountsAreDebt(outAccount, inAccount)) return { skip: DEBT_ACCOUNT_ERROR };
  const isDebtDraft =
    DEBT_ACCOUNT_TYPES.has(outAccount?.type || "") ||
    DEBT_ACCOUNT_TYPES.has(inAccount?.type || "");
  const counterparty = (fields.payee || "").trim();
  if (isDebtDraft && !counterparty) {
    return { skip: "У долга обязателен контрагент — укажите, с кем он" };
  }
  if (counterparty) {
    const merchantId = fields.merchantId ?? merchantsByTitle.get(merchantKey(counterparty));
    if (isDebtDraft) {
      zen.payee = counterparty;
      if (merchantId) zen.merchant = merchantId;
    } else if (merchantId) {
      zen.merchant = merchantId;
    } else {
      zen.payee = counterparty;
    }
  }

  return { zen };
}

export interface DraftPushResult {
  /** Drafts whose references all resolve — ready to send. */
  ready: ZenTransaction[];
  /** Drafts whose contents are already in the cloud under the same ID. */
  alreadySentIds: string[];
  /** Drafts we couldn't send, with a reason. */
  skipped: PushBuildResult["skipped"];
}

const DRAFT_FIELDS = [
  "date", "created", "income", "outcome", "incomeAccount", "outcomeAccount",
  "incomeInstrument", "outcomeInstrument", "opIncome", "opOutcome",
  "opIncomeInstrument", "opOutcomeInstrument", "merchant",
] as const satisfies readonly (keyof ZenTransaction)[];

export function matchesCloudDraft(draft: ZenTransaction, cloud: ZenTransaction): boolean {
  return !cloud.deleted && draft.id === cloud.id &&
    DRAFT_FIELDS.every((field) => (draft[field] ?? null) === (cloud[field] ?? null)) &&
    // «Связать с планом» дописывает ссылку при отправке, вне самого черновика.
    (!draft.reminderMarker || draft.reminderMarker === cloud.reminderMarker) &&
    (draft.comment ?? "") === (cloud.comment ?? "") &&
    (draft.payee ?? "") === (cloud.payee ?? "") &&
    sameEntry(draft.tag ?? [], cloud.tag ?? []);
}

/**
 * Справочник контрагентов «имя → id»: сначала облако, потом локальные
 * черновики. Порядок важен: если запись с таким именем уже есть в облаке,
 * ссылаемся на неё, а не плодим вторую.
 */
function merchantIndex(
  cached: { id: string; title: string }[],
  drafts: NewCounterpartyDraft[] = [],
  keyOf: (title: string) => string = merchantKey
): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of [...cached, ...drafts]) {
    const key = keyOf(m.title);
    // Первый выигрывает: дубли в Дзен-мани — норма, склейка только по id.
    if (key && !map.has(key)) map.set(key, m.id);
  }
  return map;
}

/** Один и тот же выбор записи при отображении локальной правки и её отправке. */
export function editedMerchantIndex(
  cached: ZenMerchant[], created: NewCounterpartyDraft[], renames: Readonly<Record<string, string>> = {},
  transactions: readonly ZenTransaction[] = []
) {
  // Новое имя доступно сразу. Старое нужно для правок, сделанных до
  // переименования, если его ещё не заняла другая запись.
  const exact = (title: string) => title.trim();
  const current = cached.map(({ id, title }) => ({ id, title: exact(renames[id] ?? title) }));
  const preferred = preferredMerchants(current, transactions, exact);
  const index = merchantIndex([...preferred.values()], created, exact);
  for (const { id, title } of cached) {
    const key = exact(title);
    if (renames[id] && key && !index.has(key)) index.set(key, id);
  }
  return index;
}

/**
 * Validate locally-created drafts against the current cache right before a
 * push. A draft is a full ZenTransaction, but the cache may have moved on
 * since it was built (an account/tag got archived elsewhere), so we re-check
 * that every referenced account / instrument / tag still exists. Reconcile
 * drafts already present in the cloud and re-stamp `changed` on those going
 * out. Pure — no IO.
 */
export function validateDrafts(
  drafts: Record<string, ZenTransaction>,
  cache: ZenCache,
  stampSeconds: number,
  /**
   * Id контрагентов, которые уедут этим же запросом.
   *
   * Операция может ссылаться на контрагента, которого в кэше ещё нет: его
   * завели локально, и он уходит той же посылкой. Всё остальное — ссылка в
   * никуда, и отправлять такую операцию нельзя: в Дзен-мани она приедет с
   * пустым получателем, а починить это уже нечем.
   */
  pendingMerchantIds: Iterable<string> = [],
  /**
   * Черновики, которые поправили, пока они ехали: в облаке лежит прежняя
   * версия под тем же id, и «уже есть в Дзен-мани» тут не повод пропустить —
   * операцию нужно обновить.
   */
  resendIds: ReadonlySet<string> = new Set(),
  deferredMerchantIds: ReadonlySet<string> = new Set()
): DraftPushResult {
  const accounts = new Map(cache.accounts.map((a) => [a.id, a]));
  const instrumentIds = new Set(cache.instruments.map((i) => i.id));
  const tagIds = new Set(cache.tags.map((t) => t.id));
  const merchantIds = new Set<string>([
    ...cache.merchants.map((m) => String(m.id)),
    ...pendingMerchantIds,
  ]);
  const liveTxs = new Map(
    cache.transactions.filter((t) => !t.deleted).map((t) => [t.id, t])
  );
  const ready: ZenTransaction[] = [];
  const alreadySentIds: string[] = [];
  const skipped: DraftPushResult["skipped"] = [];
  for (const [id, zt] of Object.entries(drafts)) {
    const cloud = liveTxs.get(id);
    if (cloud && matchesCloudDraft(zt, cloud)) {
      alreadySentIds.push(id);
      continue;
    }
    if (cloud && !resendIds.has(id)) {
      skipped.push({ id, reason: "В Дзен-мани уже есть другая версия операции — проверьте правку перед повторной отправкой" });
      continue;
    }
    const out = accounts.get(zt.outcomeAccount);
    const incoming = accounts.get(zt.incomeAccount);
    if (!out || !incoming) {
      skipped.push({ id, reason: "Счёт операции не найден в Дзен-мани — синхронизируйтесь и повторите" });
      continue;
    }
    if (bothAccountsAreDebt(out, incoming)) {
      skipped.push({ id, reason: DEBT_ACCOUNT_ERROR, code: "debt-pair" });
      continue;
    }
    if (
      !instrumentIds.has(zt.outcomeInstrument) ||
      !instrumentIds.has(zt.incomeInstrument)
    ) {
      skipped.push({ id, reason: "Валюта операции не найдена в Дзен-мани — синхронизируйтесь и повторите" });
      continue;
    }
    if (zt.tag && zt.tag.some((t) => !tagIds.has(t))) {
      skipped.push({ id, reason: "Категория операции не найдена в Дзен-мани — синхронизируйтесь и повторите" });
      continue;
    }
    if (zt.merchant && deferredMerchantIds.has(zt.merchant)) {
      skipped.push({ id, reason: "Создание контрагента отложено. Проверьте получателя операции." });
      continue;
    }
    if (zt.merchant && !merchantIds.has(String(zt.merchant))) {
      skipped.push({
        id,
        reason: "Контрагент операции ещё не заведён в Дзен-мани — синхронизируйтесь и повторите",
      });
      continue;
    }
    ready.push({ ...zt, changed: stampSeconds });
  }
  return { ready, alreadySentIds, skipped };
}

/**
 * Send the prepared push batch. Returns the server's response so the
 * caller can merge the canonical `changed` timestamps back into cache.
 */
export async function sendPush(
  token: string,
  serverTimestamp: number,
  payload: PushPayload,
  checkOn500 = false,
  retryGuard?: { originals: ReadonlyMap<string, ZenTransaction>; stillPending: (fresh: ZenDiffResponse) => boolean | Promise<boolean> },
): Promise<ZenDiffResponse> {
  // Debug aid: surface the full payload in DevTools so it's easy to
  // verify which fields actually landed in the request body. Disabled
  // automatically in production (Vite sets `import.meta.env.PROD`).
  if (!import.meta.env.PROD) {
    const sent = payload.transaction ?? [];
    console.groupCollapsed(`[Zenmoney push] sending ${sent.length} transaction(s)`);
    for (const zen of sent) {
      console.log(zen.id, {
        payee: zen.payee,
        merchant: zen.merchant,
        comment: zen.comment,
        date: zen.date,
        outcome: zen.outcome,
        income: zen.income,
        tag: zen.tag,
        changed: zen.changed,
      });
    }
    console.groupEnd();
  }
  // Существующую операцию нельзя досылать вслепую после паузы:
  // другое устройство могло изменить её уже после первой попытки.
  let retrying = false;
  return retryTransient(async () => {
    if (retrying && (retryGuard || payload.merchant?.length)) {
      const fresh = await fetchDiff(token, Math.max(0, serverTimestamp - 1));
      if (retryGuard) {
        const { originals, stillPending } = retryGuard;
        const changed = fresh.transaction?.some(row =>
          originals.has(row.id) && !sameTransaction(row, originals.get(row.id))) ||
          fresh.deletion?.some(d => d.object === "transaction" && originals.has(d.id));
        if (changed || !await stillPending(fresh)) {
          throw new Error("Во время ожидания данные изменились. Синхронизируйте данные и проверьте очередь.");
        }
      }
      if (payload.merchant?.length) {
        // Запрос мог пройти до обрыва. Повторный upsert затёр бы
        // переименование, сделанное на другом устройстве за время паузы.
        const names = new Map(payload.merchant.map(m => [m.id, m.title]));
        const titles = new Set(payload.merchant.map(m => dupKey(m.title)));
        const merchants = fresh.merchant ?? [];
        const changed = merchants.some(m => names.has(m.id)
          ? names.get(m.id) !== m.title : titles.has(dupKey(m.title))) ||
          fresh.deletion?.some(d => d.object === "merchant" && names.has(d.id));
        if (changed) throw new Error("Контрагенты изменились во время отправки. Синхронизируйте данные и проверьте очередь.");
        const confirmed = new Set(merchants.map(m => m.id));
        if (Object.entries(payload).every(([key, rows]) => key === "merchant" || !rows?.length) &&
            payload.merchant.every(m => confirmed.has(m.id))) return fresh;
      }
    }
    return pushDiff(token, serverTimestamp, payload);
  }, {
    onRetry: () => { retrying = true; },
    // У массовой правки ответ 500 мог прийти уже после записи части строк.
    shouldRetry: (e) => !(checkOn500 && e instanceof ZenApiError && e.status === 500),
  });
}

/** A pending patch onto a tag — only the touched fields are present. Mirrors
 *  `TagEdit` in useTagEditsStore without importing the store into the pure lib. */
export interface TagEditPatch {
  title?: string;
  parent?: string | null;
  showIncome?: boolean;
  showOutcome?: boolean;
  archive?: boolean;
  icon?: string | null;
  color?: number | null;
  required?: boolean | null;
}

/**
 * Build the `ZenTag[]` payload for pending category-tag edits (title, parent,
 * type, archive status, icon, colour, «обязательная»). Same strategy as transactions: take the
 * ORIGINAL tag from cache and override ONLY the fields the patch carries, so we
 * never blank out fields we don't model locally (budget*, picture…).
 *
 * Edits that map to no cached tag (needs a re-sync) or are a net no-op (every
 * present field already matches the cache) are skipped — the former reported in
 * `skipped`, the latter silently dropped.
 */
export function buildTagPush(
  edits: Record<string, TagEditPatch>,
  cacheTags: ZenTag[],
  stampSeconds: number
): {
  tags: ZenTag[];
  skipped: { id: string; reason: string }[];
  /** Правки, которым отправлять нечего: в облаке уже так. Снимаются с очереди. */
  satisfied: string[];
} {
  const byId = new Map(cacheTags.map((t) => [t.id, t]));
  const tags: ZenTag[] = [];
  const skipped: { id: string; reason: string }[] = [];
  const satisfied: string[] = [];
  for (const [id, edit] of Object.entries(edits)) {
    const orig = byId.get(id);
    if (!orig) {
      skipped.push({ id, reason: "Категория не найдена в Дзен-мани — синхронизируйтесь и повторите" });
      continue;
    }
    const next: ZenTag = { ...orig };
    let changed = false;
    // `null` is a meaningful value for required/color/parent, so compare with
    // ?? null to treat absent-vs-null as equal, and only mark changed on a real
    // difference. Fields absent from the patch are left at the cached value.
    if (edit.title !== undefined && edit.title !== orig.title) {
      next.title = edit.title;
      changed = true;
    }
    if (edit.parent !== undefined && (edit.parent ?? null) !== (orig.parent ?? null)) {
      next.parent = edit.parent;
      changed = true;
    }
    if (edit.showIncome !== undefined && edit.showIncome !== orig.showIncome) {
      next.showIncome = edit.showIncome;
      changed = true;
    }
    if (edit.showOutcome !== undefined && edit.showOutcome !== orig.showOutcome) {
      next.showOutcome = edit.showOutcome;
      changed = true;
    }
    if (edit.archive !== undefined && edit.archive !== (orig.archive === true)) {
      next.archive = edit.archive;
      changed = true;
    }
    if (edit.icon !== undefined && (edit.icon ?? null) !== (orig.icon ?? null)) {
      next.icon = edit.icon;
      changed = true;
    }
    if (edit.color !== undefined && (edit.color ?? null) !== (orig.color ?? null)) {
      next.color = edit.color;
      changed = true;
    }
    if (edit.required !== undefined && (edit.required ?? null) !== (orig.required ?? null)) {
      next.required = edit.required;
      changed = true;
    }
    if (!changed) {
      satisfied.push(id); // net no-op
      continue;
    }
    next.changed = stampSeconds;
    tags.push(next);
  }
  return { tags, skipped, satisfied };
}

/** A locally-created category to be pushed as a brand-new Zenmoney tag. */
export interface NewCategoryDraft {
  id: string;
  title: string;
  parent: string | null;
  showIncome: boolean;
  showOutcome: boolean;
  icon: string | null;
  color: number | null;
  required: boolean | null;
}

/**
 * Build the `ZenTag[]` payload for locally-created categories — full new tags
 * with the client-minted uuid. `user` is the account's numeric id (taken from
 * any cached tag). Empty-titled drafts are skipped defensively. `budgetIncome`/
 * `budgetOutcome` mirror the type so the new tag behaves like one made in Дзен.
 */
export function buildNewCategoriesPush(
  items: NewCategoryDraft[],
  user: number,
  stampSeconds: number
): ZenTag[] {
  const out: ZenTag[] = [];
  for (const c of items) {
    if (!c.title.trim()) continue;
    out.push({
      id: c.id,
      user,
      title: c.title.trim(),
      parent: c.parent,
      archive: false,
      showIncome: c.showIncome,
      showOutcome: c.showOutcome,
      budgetIncome: c.showIncome,
      budgetOutcome: c.showOutcome,
      required: c.required,
      icon: c.icon,
      picture: null,
      color: c.color,
      changed: stampSeconds,
    });
  }
  return out;
}

// ── Контрагенты (Zenmoney merchants) ─────────────────────────────────────────
// A merchant is a trivial 4-field dictionary entry {id, user, title, changed}.
// Creates mint a client-side uuid; renames take the cached row and override the
// title; deletions ride the generic `ZenDeletion` channel with object "merchant".

/** A locally-created counterparty to be pushed as a brand-new merchant. */
export interface NewCounterpartyDraft {
  id: string;
  title: string;
}

/**
 * Простой ключ для импорта и черновиков без явного выбора.
 * Ручной ввод в операциях сравниваем по payeeKey и передаём выбранный ID.
 */
export function merchantKey(title: string | null | undefined): string {
  return (title || "").trim().toLowerCase();
}

/**
 * Build the `ZenMerchant[]` payload for locally-created counterparties.
 * `user` is the account's numeric id (taken from any cached entity).
 * Empty-titled drafts are skipped defensively.
 */
export function buildNewMerchantsPush(
  items: NewCounterpartyDraft[],
  user: number,
  stampSeconds: number
): ZenMerchant[] {
  const out: ZenMerchant[] = [];
  // Разные варианты регистра могут иметь свои ID и привязанные операции.
  const seen = new Set<string>();
  for (const m of items) {
    const title = m.title.trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    out.push({ id: m.id, user, title, changed: stampSeconds });
  }
  return out;
}

/**
 * Build the `ZenMerchant[]` payload for renamed counterparties: take the
 * ORIGINAL cached merchant and override only its title, so we never blank out
 * fields we don't model. No-ops (title already matches) and unknown ids (need a
 * re-sync) are skipped — the latter reported in `skipped`.
 */
export function buildMerchantRenamePush(
  renames: Record<string, string>,
  cacheMerchants: ZenMerchant[],
  stampSeconds: number
): {
  merchants: ZenMerchant[];
  skipped: { id: string; reason: string }[];
  /**
   * Переименования, которые отправлять НЕЧЕГО: в кэше уже стоит нужное имя.
   *
   * Их обязательно надо вернуть отдельно и вычистить из очереди наравне с
   * отправленными. Раньше такая запись просто пропускалась: не уезжала, потому
   * что отправлять нечего, и не очищалась, потому что чистится только реально
   * отправленное, — метка «есть несохранённое» висела вечно (issue #60).
   */
  satisfied: string[];
} {
  const byId = new Map(cacheMerchants.map((m) => [m.id, m]));
  const merchants: ZenMerchant[] = [];
  const skipped: { id: string; reason: string }[] = [];
  const satisfied: string[] = [];
  for (const [id, rawTitle] of Object.entries(renames)) {
    const orig = byId.get(id);
    if (!orig) {
      skipped.push({ id, reason: "Контрагент не найден в Дзен-мани — синхронизируйтесь и повторите" });
      continue;
    }
    const title = rawTitle.trim();
    if (!title || title === orig.title) {
      // Пустое имя — незаполненная форма, а не команда; совпавшее — уже на
      // месте. И то и другое считаем исполненным.
      satisfied.push(id);
      continue;
    }
    merchants.push({ ...orig, title, changed: stampSeconds });
  }
  return { merchants, skipped, satisfied };
}

/**
 * Build `ZenDeletion[]` for counterparties the user removed. Mirrors the
 * transaction deletion builder but stamps `object: "merchant"` — the cache
 * merge already drops deleted merchants from `cache.merchants`.
 *
 * Ids missing from the cache are skipped: nothing to delete server-side (the
 * row is already gone), so the local intent is satisfied.
 */
export function buildMerchantDeletions(
  ids: string[],
  cacheMerchants: ZenMerchant[],
  stampSeconds: number
): ZenDeletion[] {
  const byId = new Map(cacheMerchants.map((m) => [m.id, m]));
  const out: ZenDeletion[] = [];
  for (const id of ids) {
    const m = byId.get(id);
    if (!m) continue;
    out.push({ id, object: "merchant", user: m.user, stamp: stampSeconds });
  }
  return out;
}

/** Two counterparties that are really the same one: `id` is folded into
 *  `survivorId`, which keeps the operations. */
export interface MerchantMerge {
  id: string;
  survivorId: string;
}

/**
 * Build the payload that folds duplicate counterparties into one: every
 * operation pointing at `id` is re-pointed at `survivorId`, then `id` is
 * deleted.
 *
 * Re-pointing goes by merchant ID, not by title — duplicates share a title by
 * definition, so a title lookup could not tell the survivor from the copy.
 * Each operation is rebuilt from the ORIGINAL cached row with `merchant`
 * overridden, so nothing else on it moves.
 *
 * A merge whose survivor is itself being merged away is refused rather than
 * chased through the chain: one push, one hop, no surprises.
 */
export function buildMerchantMergePush(
  items: MerchantMerge[],
  cache: ZenCache,
  stampSeconds: number
): {
  transactions: ZenTransaction[];
  deletions: ZenDeletion[];
  skipped: { id: string; reason: string }[];
  /** Объединяемый контрагент → тот, в кого он вливается (прошедшие проверку). */
  survivors: Map<string, string>;
} {
  const byId = new Map(cache.merchants.map((m) => [m.id, m]));
  const transactions: ZenTransaction[] = [];
  const deletions: ZenDeletion[] = [];
  const skipped: { id: string; reason: string }[] = [];

  const mergedAway = new Set(items.map((i) => i.id));
  /** dup id → survivor id, for the ones that passed validation. */
  const valid = new Map<string, string>();

  for (const { id, survivorId } of items) {
    const dup = byId.get(id);
    if (!dup) continue; // already gone server-side — intent satisfied
    if (id === survivorId) continue; // no-op
    if (!byId.get(survivorId)) {
      skipped.push({ id, reason: "Контрагент, в которого объединяем, не найден в Дзен-мани — синхронизируйтесь и повторите" });
      continue;
    }
    if (mergedAway.has(survivorId)) {
      skipped.push({ id, reason: "Контрагент, в которого объединяем, сам сейчас объединяется — сначала отправьте текущие правки" });
      continue;
    }
    valid.set(id, survivorId);
    deletions.push({ id, object: "merchant", user: dup.user, stamp: stampSeconds });
  }

  if (valid.size > 0) {
    for (const t of cache.transactions) {
      if (t.deleted || !t.merchant) continue;
      const survivor = valid.get(t.merchant);
      if (!survivor) continue;
      transactions.push({ ...t, merchant: survivor, changed: stampSeconds });
    }
  }

  return { transactions, deletions, skipped, survivors: valid };
}

/** A category the user removed, and what happens to its operations. */
export interface TagDeletion {
  id: string;
  /** Category that inherits the operations, or null to leave them without one. */
  replacementId: string | null;
}

/**
 * Build the payload for deleting categories: operations tagged with a removed
 * category get re-tagged (or untagged), then the tags themselves are deleted.
 *
 * Zenmoney holds `tag` as an ARRAY, so a re-tag is a per-element substitution
 * with de-duplication — an operation already carrying the replacement must not
 * end up with it twice. An operation left with no tags gets `null`, which is
 * how Zenmoney spells «без категории».
 *
 * Refused (reported in `skipped`, nothing pushed for that id):
 *  • a category with subcategories that aren't being deleted in the same batch
 *    — deleting the parent alone would orphan them;
 *  • a replacement that is missing, or is itself being deleted.
 */
export function buildTagDeletionPush(
  items: TagDeletion[],
  cache: ZenCache,
  stampSeconds: number
): {
  transactions: ZenTransaction[];
  deletions: ZenDeletion[];
  skipped: { id: string; reason: string }[];
  /** Удаляемая категория → замена (или null — просто снять), прошедшие проверку. */
  replacements: Map<string, string | null>;
} {
  const byId = new Map(cache.tags.map((t) => [t.id, t]));
  const transactions: ZenTransaction[] = [];
  const deletions: ZenDeletion[] = [];
  const skipped: { id: string; reason: string }[] = [];

  const doomed = new Set(items.map((i) => i.id));
  /** doomed tag id → replacement id (or null to just drop it). */
  const valid = new Map<string, string | null>();

  for (const { id, replacementId } of items) {
    const tag = byId.get(id);
    if (!tag) continue; // already gone server-side — intent satisfied

    const strandedChild = cache.tags.find(
      (t) => t.parent === id && !doomed.has(t.id)
    );
    if (strandedChild) {
      skipped.push({
        id,
        reason: `У категории остались подкатегории («${strandedChild.title}») — удалите или перенесите их вместе с ней`,
      });
      continue;
    }
    if (replacementId !== null) {
      if (!byId.get(replacementId)) {
        skipped.push({ id, reason: "Категория для переноса не найдена в Дзен-мани — синхронизируйтесь и повторите" });
        continue;
      }
      if (doomed.has(replacementId)) {
        skipped.push({ id, reason: "Категория для переноса сама удаляется — выберите другую" });
        continue;
      }
    }
    valid.set(id, replacementId);
    deletions.push({ id, object: "tag", user: tag.user, stamp: stampSeconds });
  }

  if (valid.size > 0) {
    for (const t of cache.transactions) {
      if (t.deleted || !t.tag || t.tag.length === 0) continue;
      if (!t.tag.some((id) => valid.has(id))) continue;
      transactions.push({
        ...t,
        tag: replaceTags(t.tag, valid),
        changed: stampSeconds,
      });
    }
  }

  return { transactions, deletions, skipped, replacements: valid };
}

/**
 * Заменить удаляемые категории в списке тегов операции: на замену или никак.
 * Повторов не оставляет; пустой список — `null`, так Дзен-мани пишет «без
 * категории».
 */
export function replaceTags(
  tags: readonly string[] | null | undefined,
  replacements: ReadonlyMap<string, string | null>
): string[] | null {
  if (!tags || tags.length === 0) return null;
  const next: string[] = [];
  for (const id of tags) {
    if (!replacements.has(id)) {
      if (!next.includes(id)) next.push(id);
      continue;
    }
    const replacement = replacements.get(id);
    if (replacement && !next.includes(replacement)) next.push(replacement);
  }
  return next.length > 0 ? next : null;
}

/**
 * Одна операция — одна запись в запросе.
 *
 * Запрос собирается из нескольких очередей, и одна и та же операция может
 * попасть в него дважды: человек поправил её категорию, а потом удалил другую
 * её категорию с заменой; или объединил контрагентов и тут же правил операцию
 * одного из них. Каждая очередь строит свою версию операции от записи в кэше,
 * про чужую не зная, — и какая из двух победит на сервере, угадать нельзя.
 *
 * Здесь версии складываются в одну: от записи в кэше берётся всё, что изменила
 * хотя бы одна очередь; спорное поле решает правка человека. Поверх результата
 * ещё раз проходят замены удаляемых категорий и объединяемых контрагентов —
 * иначе черновик или правка, ссылающиеся на них, уехали бы со ссылкой на
 * запись, которую этот же запрос удаляет. Операция, которая в этом запросе
 * удаляется, обновлением не едет вовсе.
 */
export function unifyPushTransactions(input: {
  cache: Pick<ZenCache, "transactions">;
  /** Правки человека — в споре за поле главные. */
  edits: readonly ZenTransaction[];
  /** Попутные перепривязки: слияние контрагентов, удаление категории, связь с планом. */
  repoints: readonly ZenTransaction[];
  /** Целые новые записи: черновики, пересозданные и возвращённые операции. */
  created: readonly ZenTransaction[];
  /** Операции, которые этот же запрос удаляет. */
  deletedIds: ReadonlySet<string>;
  tagReplacements: ReadonlyMap<string, string | null>;
  merchantSurvivors: ReadonlyMap<string, string>;
}): ZenTransaction[] {
  const base = new Map(
    input.cache.transactions.filter((t) => !t.deleted).map((t) => [String(t.id), t])
  );
  const out = new Map<string, ZenTransaction>();
  const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

  for (const version of [...input.repoints, ...input.edits]) {
    const id = String(version.id);
    if (input.deletedIds.has(id)) continue;
    const origin = base.get(id);
    if (!origin) {
      out.set(id, version);
      continue;
    }
    const prev = out.get(id);
    const merged: ZenTransaction = { ...(prev ?? origin) };
    for (const key of Object.keys(version) as (keyof ZenTransaction)[]) {
      if (key === "changed" || same(version[key], origin[key])) continue;
      (merged as unknown as Record<string, unknown>)[key] = version[key];
    }
    // Метка — наша, от сборки запроса, а не из кэша: по ней сервер решает,
    // чья версия новее.
    merged.changed = Math.max(prev?.changed ?? 0, version.changed ?? 0);
    out.set(id, merged);
  }
  // Новая запись — целое состояние операции, а не набор изменений.
  for (const row of input.created) {
    const id = String(row.id);
    if (!input.deletedIds.has(id)) out.set(id, row);
  }

  const { tagReplacements, merchantSurvivors } = input;
  return [...out.values()].map((t) => {
    // В исходной операции один и тот же ID категории может встретиться
    // несколько раз. Даже правка одного комментария отправляет весь массив.
    const retag = t.tag?.some((id, i, tags) => tags.indexOf(id) !== i || tagReplacements.has(id));
    const survivor = t.merchant ? merchantSurvivors.get(String(t.merchant)) : undefined;
    if (!retag && !survivor) return t;
    return {
      ...t,
      ...(retag ? { tag: replaceTags(t.tag, tagReplacements) } : {}),
      ...(survivor ? { merchant: survivor } : {}),
    };
  });
}

/** A pending budget/plan change, queued to push back to Zenmoney «Планы». */
export interface BudgetEdit {
  kind: "expense" | "income";
  category: string;
  subcategory: string | null;
  ym: string; // "YYYY-MM"
  amount: number;
  /** How many pushes in a row skipped this edit (tag missing in cache / no
   *  userId). The queue auto-drops it once this hits the retry cap so a stale
   *  edit — its tag was deleted or renamed in Дзен, so it can never resolve —
   *  doesn't linger forever. A fresh (re-queued) edit carries no `skips`, so
   *  editing the cell again gives it a clean set of retries. */
  skips?: number;
}

/**
 * Pure core of the queue's skip-retry policy. For each id in `skippedIds` that
 * still exists, increment its `skips`; DROP the ones that reach `max`. Returns
 * the updated map, the dropped ids, and whether anything changed (so the caller
 * can skip a redundant persist). Ids not present are ignored.
 */
export function applyBudgetSkipBump(
  edits: Record<string, BudgetEdit>,
  skippedIds: string[],
  max: number
): { edits: Record<string, BudgetEdit>; dropped: string[]; changed: boolean } {
  const next = { ...edits };
  const dropped: string[] = [];
  let changed = false;
  for (const id of skippedIds) {
    const e = next[id];
    if (!e) continue;
    changed = true;
    const skips = (e.skips ?? 0) + 1;
    if (skips >= max) {
      delete next[id];
      dropped.push(id);
    } else {
      next[id] = { ...e, skips };
    }
  }
  return { edits: next, dropped, changed };
}

/** Stable id for a budget edit — (kind, category, subcategory, month). */
export function budgetEditId(e: {
  kind: string;
  category: string;
  subcategory: string | null;
  ym: string;
}): string {
  return [e.kind, e.category, e.subcategory ?? "", e.ym].join("\u0000");
}

/**
 * Build the `ZenBudget[]` payload for pending plan changes. A budget sits on
 * exactly one tag and has no surface id — it's keyed by (tag, date), so we
 * resolve (category, subcategory) → tag id and upsert that cell.
 *
 * To avoid clobbering, we start from the EXISTING cached budget for that
 * (tag, month) and override only the edited side (outcome for expense / income
 * for income).
 *
 * CRITICAL — we set the edited side's *Lock to `true`. Per the Zenmoney API:
 * with `incomeLock: false` the effective budget is `income` PLUS every planned
 * («напоминания») operation's income that month, so pushing our absolute plan
 * into an unlocked cell makes Zenmoney ADD the scheduled amount on top and the
 * budget balloons (this was the «суммы стали слишком большие» bug — a 305k plan
 * showed as 450k). Locking makes `income`/`outcome` the EXACT budget.
 *
 * Edits whose tag isn't in the cache (need a re-sync) are reported in
 * `skipped`; no-ops (cloud already equals the edit AS A LOCKED value) are
 * dropped silently.
 */
export function buildBudgetPush(
  edits: BudgetEdit[],
  cacheBudgets: ZenBudget[],
  cacheTags: ZenTag[],
  stampSeconds: number
): { budgets: ZenBudget[]; skipped: { id: string; reason: string }[] } {
  const budgets: ZenBudget[] = [];
  const skipped: { id: string; reason: string }[] = [];

  const userId = cacheBudgets[0]?.user ?? cacheTags[0]?.user ?? null;
  const byId = new Map(cacheTags.map((t) => [t.id, t]));
  // Тег — тем же правилом, что при чтении планов: у тёзок (архивный двойник
  // с тем же названием) правка уходит тому тегу, чей план показан в строке.
  // Раньше брался последний по названию, и правка уходила не тому тегу.
  const picker = budgetTagPicker(cacheTags, cacheBudgets);
  const existingByKey = new Map(
    cacheBudgets.map((b) => [[b.tag, b.date].join("\u0000"), b])
  );
  /**
   * Собранные записи по (тег, месяц). У категории, которая и расходная, и
   * доходная, правки обеих сторон одного месяца — ОДНА запись `budget`. Раньше
   * каждая правка давала свою запись от кэша: вторая несла старое значение
   * чужой стороны и затирала первую (план «восстанавливался» после синка), а
   * для нового месяца сервер отвергал весь запрос из-за двух записей с одним
   * ключом.
   */
  const built = new Map<string, ZenBudget>();

  for (const e of edits) {
    const id = budgetEditId(e);
    const tagId = picker.pick(e.category, e.subcategory, e.ym);
    const tag = tagId ? byId.get(tagId) : undefined;
    if (!tag) {
      skipped.push({ id, reason: "Категория не найдена в Дзен-мани — синхронизируйтесь и повторите" });
      continue;
    }
    if (userId == null) {
      skipped.push({ id, reason: "Нет данных пользователя — синхронизируйтесь с Дзен-мани" });
      continue;
    }
    const date = `${e.ym}-01`;
    const key = [tag.id, date].join("\u0000");
    const existing = built.get(key) ?? existingByKey.get(key);
    // No-op: cloud already equals this edit AS A LOCKED (exact) budget. An
    // unlocked cell whose number matches is NOT the same effective plan — the
    // planned operations still get added — so it must be re-pushed as locked.
    if (existing) {
      const same =
        e.kind === "expense"
          ? existing.outcomeLock === true && existing.outcome === e.amount
          : existing.incomeLock === true && existing.income === e.amount;
      if (same) continue;
    }
    const base: ZenBudget = existing
      ? { ...existing }
      : {
          user: userId,
          changed: stampSeconds,
          date,
          tag: tag.id,
          income: 0,
          incomeLock: false,
          outcome: 0,
          outcomeLock: false,
          isIncomeForecast: false,
          isOutcomeForecast: false,
        };
    const next: ZenBudget = { ...base, user: userId, date, tag: tag.id, changed: stampSeconds };
    if (e.kind === "expense") {
      next.outcome = e.amount;
      next.outcomeLock = true; // exact budget — Zenmoney must NOT add planned ops
      next.isOutcomeForecast = false;
    } else {
      next.income = e.amount;
      next.incomeLock = true; // exact budget — Zenmoney must NOT add planned ops
      next.isIncomeForecast = false;
    }
    built.set(key, next);
  }
  budgets.push(...built.values());
  return { budgets, skipped };
}

/**
 * Build the `ZenAccount[]` payload for pending account edits.
 *
 * Same contract as {@link buildTagPush}: start from the CACHED account and
 * override only the fields the patch actually changes, so everything we don't
 * model — deposit schedules, correction settings, sync keys — round-trips
 * untouched. An edit that matches the cache is a no-op and never leaves.
 *
 * `balance` and `instrument` are deliberately not patchable (see
 * useAccountEditsStore): the balance is derived server-side and the currency
 * re-values the account's whole history.
 */
export function buildAccountPush(
  edits: Record<string, import("../store/useAccountEditsStore").AccountEdit>,
  cacheAccounts: ZenAccount[],
  stampSeconds: number
): {
  accounts: ZenAccount[];
  skipped: { id: string; reason: string }[];
  /** Правки, которым отправлять нечего: в облаке уже так. Снимаются с очереди. */
  satisfied: string[];
} {
  const byId = new Map(cacheAccounts.map((a) => [a.id, a]));
  const accounts: ZenAccount[] = [];
  const skipped: { id: string; reason: string }[] = [];
  const satisfied: string[] = [];
  for (const [id, edit] of Object.entries(edits)) {
    const orig = byId.get(id);
    if (!orig) {
      skipped.push({ id, reason: "Счёт не найден в Дзен-мани — синхронизируйтесь и повторите" });
      continue;
    }
    const next: ZenAccount = { ...orig };
    let changed = false;
    const setIf = <K extends keyof ZenAccount>(key: K, value: ZenAccount[K]) => {
      // ?? null on both sides: «поля нет» и «поле null» — одно и то же для
      // необязательных значений, и такая правка не должна считаться изменением.
      if ((value ?? null) === ((orig[key] as unknown) ?? null)) return;
      next[key] = value;
      changed = true;
    };
    if (edit.title !== undefined) {
      const t = edit.title.trim();
      if (!t) {
        skipped.push({ id, reason: "Пустое название — впишите его" });
        continue;
      }
      setIf("title", t);
    }
    if (edit.type !== undefined) setIf("type", edit.type);
    if (edit.inBalance !== undefined) setIf("inBalance", edit.inBalance);
    if (edit.savings !== undefined) setIf("savings", edit.savings);
    if (edit.private !== undefined) setIf("private", edit.private);
    if (edit.archive !== undefined) setIf("archive", edit.archive);
    if (edit.creditLimit !== undefined) setIf("creditLimit", edit.creditLimit);
    if (edit.startBalance !== undefined) setIf("startBalance", edit.startBalance);
    if (edit.startDate !== undefined) setIf("startDate", edit.startDate);
    if (edit.percent !== undefined) setIf("percent", edit.percent);
    if (edit.capitalization !== undefined)
      setIf("capitalization", edit.capitalization);
    if (edit.endDateOffset !== undefined)
      setIf("endDateOffset", edit.endDateOffset);
    if (edit.endDateOffsetInterval !== undefined)
      setIf("endDateOffsetInterval", edit.endDateOffsetInterval);
    if (edit.payoffStep !== undefined) setIf("payoffStep", edit.payoffStep);
    if (edit.payoffInterval !== undefined)
      setIf("payoffInterval", edit.payoffInterval);
    if (!changed) {
      satisfied.push(id); // net no-op
      continue;
    }
    // Вклад и кредит Дзен-мани принимает только с полным набором параметров
    // (ставка, срок, капитализация, периодичность выплат) — иначе отвечает
    // 400 и роняет ВЕСЬ пуш, а не одну запись. Проверено на живом API.
    if (next.type === "deposit" || next.type === "loan") {
      const raw = next as unknown as Record<string, unknown>;
      const missing = [
        "startDate",
        "endDateOffset",
        "endDateOffsetInterval",
        "capitalization",
        "percent",
        "payoffStep",
      ].filter((f) => raw[f] == null);
      if (missing.length > 0) {
        skipped.push({
          id,
          reason:
            "Дзен-мани требует у вклада и кредита параметры срока и ставки — заведите такой счёт в самом Дзен-мани",
        });
        continue;
      }
    }
    next.changed = stampSeconds;
    accounts.push(next);
  }
  return { accounts, skipped, satisfied };
}

/**
 * Удаление ПРОСРОЧЕННОЙ запланированной операции (issue #71).
 *
 * У Дзен-мани две сущности: сам план (`reminder`) и по одной операции
 * (`reminderMarker`) на каждую его дату. Что именно удалять — зависит от плана:
 *
 *   • разовый план  → удаляем ПЛАН. Убить одну его операцию мало: останется
 *     пустой шаблон, невидимый и в Дзен-мани, и у нас;
 *   • повторяющийся → удаляем только ОПЕРАЦИЮ. Удалить план значило бы снести
 *     всю серию вперёд, а просили убрать одну просроченную дату.
 *
 * Удалённый план уносит свои операции сам — за этим следит слияние кэша.
 * Поэтому два удаления одного и того же плана схлопываются в одно.
 *
 * Операции, которых уже нет в кэше, пропускаются: удалять нечего, намерение и
 * так исполнено.
 *
 * Проверено на живом API: удаление принимается для обоих типов объектов.
 * Удалённая операция не исчезает из ответа, а возвращается со
 * `state: "deleted"` — слияние кэша оставляет только `planned`, так что обратно
 * она не всплывает. Повторяющийся план и его будущие даты при удалении одной
 * просроченной остаются нетронутыми. А вот план, у которого не осталось ни
 * одной операции, Дзен-мани убирает сам.
 */
export interface PlannedDeletion {
  /** id операции (`reminderMarker`), которую человек убирает. */
  id: string;
  /** Удалять план целиком — так у разовых планов. */
  wholePlan: boolean;
}

export function buildPlannedDeletions(
  items: PlannedDeletion[],
  markers: ZenReminderMarker[],
  stampSeconds: number
): ZenDeletion[] {
  const byId = new Map(markers.map((m) => [m.id, m]));
  const out: ZenDeletion[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const m = byId.get(it.id);
    if (!m) continue;
    const object = it.wholePlan ? "reminder" : "reminderMarker";
    const id = it.wholePlan ? m.reminder : m.id;
    if (!id) continue;
    const key = `${object}\u0000${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, object, user: m.user, stamp: stampSeconds });
  }
  return out;
}
