import { localToday } from "../lib/period";
import { create } from "zustand";
import type { Transaction, CurrencyRates, ImportMeta } from "../types";
import * as db from "../lib/db";
import { recordAppError } from "../lib/appErrors";
import { LEGACY_PAYEE_KEYS, restoreOriginalPayees } from "../lib/legacyPayees";
import {
  baseWithHistory,
  fetchHistoricalRubRates,
  purgeLegacyDayCache,
  rateDateMayBeStale,
  seedDayRates,
  type HistDayRates,
} from "../lib/historicalRates";
import { migrateRule, restoreRuleCategories, ruleSeesTx, type StoredRule } from "../lib/ruleEngine";
import { autoApplyPatches } from "../lib/ruleAutoApply";
import { rulesView } from "../lib/rulesView";
import { buildRulePlan } from "../lib/rulePlan";
import { userEdits } from "../lib/editOrigins";
import {
  depthCount,
  depthFrom,
  isDue,
  readRun,
  withinDepth,
  type RuleRun,
} from "../lib/ruleSchedule";
import { makeCategoryChecker, makeKindChecks } from "../lib/zenmoneyPush";

import { applyEdits } from "../lib/applyEdits";
import { setEditBaseSource, setUserEditListener, useEditsStore, type TransactionEdit } from "./useEditsStore";
import { correctionsOf } from "../lib/ruleSuggestions";
import { setQueryValueSource } from "../lib/queryValueLists";
import { useRuleHintsStore } from "./useRuleHintsStore";
import { useDeletedStore, loadDeletedSet } from "./useDeletedStore";
import { useDeletedPayloadsStore, loadDeletedPayloads } from "./useDeletedPayloadsStore";
import { loadZenCache } from "../lib/zenmoneyCache";
import { getZenCache } from "../lib/zenCacheMemo";
import { fillAccountKeys } from "../lib/accountKey";
import type { ZenTransaction } from "../lib/zenmoney";
import { loadDrafts, useDraftsStore } from "./useDraftsStore";
import { loadCounterpartyEdits } from "./useCounterpartyEditsStore";
import { draftsToTransactions } from "../lib/draftsMap";
import { onMembersVisibilityChange, useMembersStore } from "./useMembersStore";

// Rough cross-rates relative to RUB — purely a starting point so the rates UI
// is populated out of the box. Users adjust to their own actual rates.
const DEFAULT_RATES: CurrencyRates = {
  base: "RUB",
  rates: {
    RUB: 1,
    USD: 90,
    EUR: 95,
    GBP: 110,
    CNY: 12.5,
    JPY: 0.6,
    KZT: 0.18,
    BYN: 28,
    GEL: 33,
    AMD: 0.23,
    AED: 24,
    TRY: 2.4,
    THB: 2.5,
  },
};

function mergeRatesWithDefaults(saved: CurrencyRates | null): CurrencyRates {
  if (!saved) return DEFAULT_RATES;
  // Keep user's values, but add any default currencies they don't have yet.
  return {
    base: saved.base,
    rates: { ...DEFAULT_RATES.rates, ...saved.rates },
  };
}

function ensureCurrenciesInRates(rates: CurrencyRates, txs: Transaction[]): CurrencyRates {
  const known = new Set(Object.keys(rates.rates));
  const next = { ...rates.rates };
  let changed = false;
  for (const t of txs) {
    for (const c of [t.currency, t.outcomeCurrency, t.incomeCurrency]) {
      if (c && !known.has(c)) {
        next[c] = 1;
        known.add(c);
        changed = true;
      }
    }
  }
  return changed ? { ...rates, rates: next } : rates;
}

interface DataState {
  /** Post-rules transactions with user edits applied. This is what charts/pages render. */
  transactions: Transaction[];
  /**
   * Post-rules transactions WITHOUT user edits applied. Mirrors what's in IDB.
   * Pipeline actions always start from this so edits don't compound and so
   * `clearEdit` can correctly revert to original values.
   */
  transactionsRaw: Transaction[];
  rates: CurrencyRates;
  /** CBR rate index (op-date → currency → RUB/unit) used to reprice
   *  foreign-currency operations at their own date. Warmed in the background. */
  histDayRates: HistDayRates;
  /** Background warm progress, or null when idle/done. Drives the UI chip. */
  histWarming: { done: number; total: number } | null;
  /** Сколько дат прошлый прогрев так и не смог разрешить — сервис курсов ЦБ был
   *  недоступен. Больше нуля = в аналитике часть валютных операций посчитана по
   *  текущему курсу, а не по курсу на свою дату. Показывается пользователем
   *  предупреждением: раньше об этом можно было узнать только из консоли
   *  (issue #53). */
  histRatesUnavailable: number;
  importMeta: ImportMeta | null;
  loaded: boolean;
  hydrate: () => Promise<void>;
  /** Fetch CBR rates for every foreign-currency op date not yet resolved,
   *  then reprice. Fire-and-forget; safe to call repeatedly (only fetches the
   *  gaps). No-op when the base currency isn't RUB (CBR is RUB-centric). */
  warmHistoricalRates: () => Promise<void>;
  /**
   * Дни, курс которых нужен не операциям, а плановым операциям Дзен-мани.
   *
   * Подписка в долларах списывается с рублёвой карты: операция рублёвая, и её
   * день прогрев не берёт. А исполненный план Дзен-мани переводит в рубли по
   * курсу своего дня — без этого курса план статьи расходится с приложением.
   */
  extraRateDates: string[];
  /** Добавить дни к прогреву курсов и догрузить недостающие. */
  requestRateDates: (dates: string[]) => void;
  /** Убрать предупреждение о недогруженных курсах, ничего не перезапрашивая. */
  dismissHistRatesWarning: () => void;
  setTransactions: (
    txs: Transaction[],
    meta: ImportMeta,
    afterPersist?: () => Promise<void>
  ) => Promise<void>;
  mergeTransactions: (
    incoming: Transaction[],
    meta: ImportMeta
  ) => Promise<{ added: number; duplicates: number }>;
  clearAll: () => Promise<void>;
  setRate: (currency: string, value: number) => Promise<void>;
  setBase: (newBase: string) => Promise<void>;
  /**
   * Журнал заходов правил по расписанию: id правила → когда и сколько правок.
   *
   * Живёт в состоянии, а не только на диске, потому что об этом спрашивает
   * интерфейс: «когда работало» и «сколько изменило» — единственный ответ на
   * вопрос, работает ли «Авто» вообще.
   */
  ruleRuns: Record<string, RuleRun>;
  /** Прочитать журнал с диска — при первом показе страницы правил. */
  loadRuleRuns: () => Promise<void>;
  /** Прогнать правило прямо сейчас; возвращает число правок. */
  runRuleNow: (ruleId: string) => Promise<number>;
  /**
   * Применить правила ко ВСЕЙ истории — то же, что кнопка «Проверить и
   * применить» в разделе «Правила», но без окна со списком.
   *
   * Отдельно от `runRuleNow`: тот считается заходом ПО РАСПИСАНИЮ и потому
   * берёт только правила с автоприменением, а свежесозданное правило таким не
   * является. Нужно там, где человек просит разметить прямо сейчас, — например,
   * применяя подсказку в «Без категории».
   *
   * Возвращает число изменённых операций.
   */
  applyRulesNow: (ruleIds: readonly string[]) => Promise<number>;
  /**
   * Прогнать все правила, которым подошёл срок.
   *
   * Зовётся по таймеру, пока вкладка открыта: расписание «каждые 15 минут»
   * иначе оставалось бы обещанием — синхронизации может не быть часами.
   */
  runDueRules: () => Promise<void>;
  /** Recompute the visible list from the unchanged raw set. Cheap — used
   *  when only the overlay changed (e.g. a draft was added/removed), so we
   *  don't need to rebuild `transactionsRaw`. */
  refresh: () => Promise<void>;
  /** Hide a transaction locally (soft-delete) and recompute the
   *  visible list. Cloud-side deletion (when push is on) is handled
   *  separately by the Zenmoney store's push path. */
  deleteTransaction: (id: string) => Promise<void>;
  /** Hide many transactions at once (one recompute). */
  deleteTransactionMany: (ids: string[]) => Promise<void>;
  /** Un-hide a previously deleted transaction. */
  restoreTransaction: (id: string) => Promise<void>;
  /** Un-hide many at once (one recompute). */
  restoreTransactionMany: (ids: string[]) => Promise<void>;
  /**
   * Вернуть операции из раздела «Удалённые» — и спрятанные у нас, и удалённые
   * прямо в Дзен-мани. Удалённую в Дзен-мани снять с удаления нельзя, поэтому
   * её строка из кэша становится снимком и уходит в облако копией с новым
   * номером (`buildResurrections`) — сразу, в любом режиме двусторонней
   * синхронизации.
   */
  restoreDeleted: (ids: string[]) => Promise<void>;
  /** Передумать, пока возврат не отправлен: операция снова удалена. */
  cancelRestore: (ids: string[]) => Promise<void>;
  /** Permanently empty the local trash: drop hidden rows from storage,
   *  clear the hidden-id set and the cloud-restore snapshots. No cloud
   *  writes — irreversible locally. */
  purgeDeleted: () => Promise<void>;
}

// Key under which the resolved CBR day→currency rate index is persisted, so a
// reload reprices instantly without re-fetching (and without a sync-time flash).
const HIST_RATES_KEY = "histDayRates";
/** Версия правила «курс на дату» — по ней один раз выбрасываются записи,
 *  найденные по прежнему правилу. 2 — курс субботы действует до вторника. */
const HIST_RATES_RULE_KEY = "histDayRatesRule";
const HIST_RATES_RULE = 2;

function recalcBase(
  txs: Transaction[],
  rates: CurrencyRates,
  hist: HistDayRates
): Transaction[] {
  return txs.map((t) => ({
    ...t,
    amountBase: baseWithHistory(t.amount, t.currency, t.date, rates, hist),
  }));
}

/**
 * Убрать операции по ЧУЖИМ личным счетам (issue #95).
 *
 * Дзен-мани прячет их в своём приложении и на сайте, а по API отдаёт всё:
 * токен участника получает и личные счета остальных, и операции по ним.
 * Пометка «личный» — обещание, данное тем, кто её поставил, поэтому здесь
 * единственное место, через которое проходит весь видимый список.
 *
 * НЕ прячем, пока человек не сказал, кто он: угадать по ответу API нельзя, а
 * ошибка означала бы спрятать своё и показать чужое. Общие счета остаются
 * всегда — они на то и общие.
 */
function hideForeignMembers(txs: Transaction[]): Transaction[] {
  const { ownerId, hideForeignPrivate } = useMembersStore.getState();
  if (ownerId == null || !hideForeignPrivate) return txs;
  return txs.filter((t) => t.member == null || t.member === ownerId);
}

/**
 * The last step of the transactions pipeline: apply the user's edit
 * overlay, then drop any locally-deleted (hidden) rows. Everything that
 * sets `transactions` goes through here so the deletion filter is
 * impossible to forget at a call site.
 */
async function finalize(
  raw: Transaction[],
  rates: CurrencyRates
): Promise<Transaction[]> {
  // The historical-rate index is read from the store here (rather than
  // threaded through all ~13 finalize call sites) — it's global state that
  // never differs between simultaneous calls. Any action that just changed it
  // (warmHistoricalRates) sets it before calling finalize.
  const hist = useDataStore.getState().histDayRates;
  const withEdits = applyEdits(raw, await loadEditsFromStore(), rates, hist);
  const deleted = await loadDeletedSet();
  const visible =
    deleted.size === 0
      ? withEdits
      : withEdits.filter((t) => !deleted.has(t.id));
  // Append locally-created drafts (not-yet-pushed). Dedup by id against the
  // visible set: once a draft is pushed and echoed back into the cache, its
  // cloud row wins (and we then drop the draft from the store).
  // Исключение — черновик, который поправили, пока он ехал (`resend`): в
  // облаке прежняя версия, и до повторной отправки главный он.
  const resend = useDraftsStore.getState().resend;
  const cloud = resend.size === 0 ? visible : visible.filter((t) => !resend.has(t.id));
  const drafts = await loadDraftRows(rates, cloud);
  const withDrafts = drafts.length === 0 ? cloud : [...cloud, ...drafts];
  // Ключи счетов — тем операциям, что сохранены до их появления или
  // переписаны правкой прежних версий (см. `fillAccountKeys`).
  const keyed = fillAccountKeys(withDrafts, (await getZenCache())?.accounts);
  return hideForeignMembers(keyed);
}

/**
 * Forward-map drafts for display and recompute `amountBase` against the
 * user's effective rates (the canonical mapper uses Zenmoney's own rates;
 * we re-anchor so drafts aggregate consistently with everything else).
 * Skips any draft id already present in `existing` (post-push window).
 */
async function loadDraftRows(
  rates: CurrencyRates,
  existing: Transaction[]
): Promise<Transaction[]> {
  const drafts = await loadDrafts();
  if (Object.keys(drafts).length === 0) return [];
  const cache = await getZenCache();
  const seen = new Set(existing.map((t) => t.id));
  const hist = useDataStore.getState().histDayRates;
  const { created, renames } = await loadCounterpartyEdits();
  const localTitles = new Map(created.map(m => [m.id, m.title]));
  for (const [id, title] of Object.entries(renames)) localTitles.set(id, title);
  return draftsToTransactions(drafts, cache, localTitles)
    .filter((t) => !seen.has(t.id))
    .map((t) => ({
      ...t,
      amountBase: baseWithHistory(t.amount, t.currency, t.date, rates, hist),
    }));
}

/**
 * API mode only: stash the full Zenmoney payload of the given ids before
 * a cloud deletion purges them from cache, so a later restore can revive
 * them in the cloud. Best-effort — a snapshot failure never blocks the
 * (local) delete.
 */
async function snapshotForCloudRestore(ids: string[]): Promise<void> {
  try {
    const cache = await loadZenCache();
    if (!cache) return; // CSV mode — no cloud to restore to
    const byId = new Map(cache.transactions.map((t) => [String(t.id), t]));
    const found: ZenTransaction[] = [];
    for (const id of ids) {
      const zt = byId.get(id);
      if (zt && !zt.deleted) found.push(zt);
    }
    if (found.length > 0) {
      await useDeletedPayloadsStore.getState().saveMany(found);
    }
  } catch {
    /* best-effort */
  }
}

/**
 * After a restore, push so the resurrection reaches the cloud right away.
 * Restoring a cloud-deleted row inherently needs a cloud write (the row is
 * re-created there), and it's an explicit user action — so we push under
 * ANY two-way mode, not just "auto". A no-op when there's nothing to
 * resurrect. Dynamic import avoids a static cycle with useZenmoneyStore.
 */
async function pushAfterRestore(): Promise<void> {
  try {
    const { useZenmoneyStore } = await import("./useZenmoneyStore");
    const zen = useZenmoneyStore.getState();
    if (zen.pushMode !== "off" && zen.token && zen.pushStatus !== "syncing") {
      await zen.pushPendingEdits();
    }
  } catch {
    /* surfaced via pushError + sync log */
  }
}

/**
 * Прогнать правила с автоприменением по операциям, которых раньше не было, и
 * записать результат в слой правок — ровно так же, как это делает кнопка.
 *
 * Новыми считаем те, чьих идентификаторов не было в прошлом наборе. Если
 * прошлого набора не было вовсе (первая синхронизация, полный переимпорт),
 * автоприменение не срабатывает: «новых» там вся история, а молча переписать
 * её и отправить в Дзен-мани — не то, чего ждут от галочки.
 */
/**
 * Поднять слой правок, если он ещё не поднят.
 *
 * Запись правок сливается с тем, что лежит В ПАМЯТИ стора. Автоприменение и
 * расписание срабатывают на открытии — раньше, чем React успевает поднять
 * сторы, — и без этой проверки они слили бы свои правки с ПУСТОЙ картой,
 * стерев с диска всё, что человек правил руками.
 */
async function ensureEditsLoaded(): Promise<void> {
  if (!useEditsStore.getState().loaded) await useEditsStore.getState().hydrate();
}

/** Где лежат правила и когда каждое из них отработало по расписанию. */
const RULES_KEY = "categoryRules";
const RUNS_KEY = "ruleScheduleRuns";

async function autoApplyToNew(
  raw: Transaction[],
  previousIds: Set<string>
): Promise<void> {
  if (previousIds.size === 0) return;
  const fresh = raw.filter((t) => !previousIds.has(t.id));
  if (fresh.length === 0) return;
  await ensureEditsLoaded();
  const rules = await db.loadJSON<StoredRule[]>(RULES_KEY);
  if (!rules || rules.length === 0) return;

  // Справочники Дзен-мани — из кэша: без них правило может записать категорию,
  // которой в облаке нет, и правка навсегда зависнет неотправленной.
  const cache = await getZenCache();
  const categoryOk = cache?.tags ? makeCategoryChecker(cache.tags) : null;
  const kindChecks = cache ? makeKindChecks(cache) : null;
  const payeeOk = cache?.merchants
    ? (() => {
        const set = new Set(
          cache.merchants.map((m) => (m.title ?? "").trim().toLowerCase())
        );
        return (title: string) => set.has(title.trim().toLowerCase());
      })()
    : null;

  const edits = await loadEditsFromStore();
  const origins = useEditsStore.getState().origins;
  const patches = autoApplyPatches(
    // Правило смотрит на исходник плюс РУЧНЫЕ правки: поправленный человеком
    // комментарий для него такой же повод сработать, как банковский.
    rulesView(fresh, userEdits(edits, origins)),
    rules,
    edits,
    await loadDeletedSet(),
    categoryOk,
    payeeOk,
    origins,
    kindChecks
  );
  if (Object.keys(patches).length === 0) return;
  await useEditsStore.getState().setEditEach(patches, "rule");
}

/**
 * Правила с расписанием: пройти по операциям вглубь истории (issue #75).
 *
 * Обычное автоприменение трогает только то, что пришло последней
 * синхронизацией. Расписание нужно для другого случая: операция уже лежит в
 * истории, но человек поправил у неё комментарий или получателя — и теперь она
 * подходит под правило. «Новой» её никто не считает, и без расписания она ждёт,
 * пока за ней придут руками.
 *
 * Сроки календарные, а не «раз в 24 часа»: приложение живёт в браузере, и «раз
 * в день» здесь значит «при первом открытии или синхронизации в новый день».
 */
async function runScheduledRules(raw: Transaction[]): Promise<void> {
  if (raw.length === 0) return;
  const rules = await db.loadJSON<StoredRule[]>(RULES_KEY);
  if (!rules || rules.length === 0) return;
  const due = rules
    .map((r) => migrateRule(r))
    .filter((r) => r.enabled && r.autoApply === true && r.schedule);
  if (due.length === 0) return;

  await ensureEditsLoaded();
  const runs = await loadRuleRuns();
  const now = new Date();
  const pending = due.filter((r) => isDue(r.schedule, runs[r.id]?.at, now));
  if (pending.length === 0) return;

  const cache = await getZenCache();
  const categoryOk = cache?.tags ? makeCategoryChecker(cache.tags) : null;
  const kindChecks = cache ? makeKindChecks(cache) : null;
  const payeeOk = cache?.merchants
    ? (() => {
        const set = new Set(
          cache.merchants.map((m) => (m.title ?? "").trim().toLowerCase())
        );
        return (title: string) => set.has(title.trim().toLowerCase());
      })()
    : null;
  const edits = await loadEditsFromStore();
  const origins = useEditsStore.getState().origins;
  const deleted = await loadDeletedSet();
  const view = rulesView(raw, userEdits(edits, origins));

  const patches: Record<string, import("./useEditsStore").TransactionEdit> = {};
  const stamps: Record<string, RuleRun> = { ...runs };
  for (const rule of pending) {
    // Глубина у каждого правила своя, поэтому и выборка своя.
    const from = depthFrom(rule.schedule!.depth, now, depthCount(rule.schedule));
    const scope = from ? view.filter((t) => withinDepth(t.date, from)) : view;
    const found = autoApplyPatches(
      scope,
      [rule],
      edits,
      deleted,
      categoryOk,
      payeeOk,
      origins,
      kindChecks
    );
    for (const [id, patch] of Object.entries(found)) {
      patches[id] = { ...patches[id], ...patch };
    }
    // Число правок пишем ЗА КАЖДОЕ правило отдельно, до слияния: после него
    // общий список уже не отвечает на вопрос «что сделало вот это правило».
    stamps[rule.id] = { at: now.toISOString(), changed: Object.keys(found).length };
  }
  await db.saveJSON(RUNS_KEY, stamps);
  useDataStore.setState({ ruleRuns: stamps });
  if (Object.keys(patches).length === 0) return;
  await useEditsStore.getState().setEditEach(patches, "rule");
}

/**
 * Прогнать одно правило прямо сейчас, не дожидаясь срока (issue #75).
 *
 * Расписание в браузере наступает «при первом открытии в новый день», и ждать
 * этого, только что настроив глубину, незачем: человеку нужно увидеть, что
 * правило вообще делает. Заход считается настоящим — он же и отмечается в
 * журнале, поэтому по расписанию правило сегодня больше не побежит.
 */
async function runRuleNow(ruleId: string): Promise<number> {
  const raw = useDataStore.getState().transactionsRaw;
  const stored = await db.loadJSON<StoredRule[]>(RULES_KEY);
  const rule = (stored ?? []).map((r) => migrateRule(r)).find((r) => r.id === ruleId);
  if (!rule || raw.length === 0) return 0;

  await ensureEditsLoaded();
  const cache = await getZenCache();
  const categoryOk = cache?.tags ? makeCategoryChecker(cache.tags) : null;
  const kindChecks = cache ? makeKindChecks(cache) : null;
  const payeeOk = cache?.merchants
    ? (() => {
        const set = new Set(
          cache.merchants.map((m) => (m.title ?? "").trim().toLowerCase())
        );
        return (title: string) => set.has(title.trim().toLowerCase());
      })()
    : null;
  const edits = await loadEditsFromStore();
  const origins = useEditsStore.getState().origins;
  const deleted = await loadDeletedSet();
  const now = new Date();
  const view = rulesView(raw, userEdits(edits, origins));
  const from = rule.schedule
    ? depthFrom(rule.schedule.depth, now, depthCount(rule.schedule))
    : null;
  // «Только новые» и здесь не трогает историю — так же, как окно «Проверить и применить» (#121).
  const scope = from
    ? view.filter((t) => withinDepth(t.date, from))
    : view.filter((t) => ruleSeesTx(t, rule));
  const found = autoApplyPatches(
    scope,
    [rule],
    edits,
    deleted,
    categoryOk,
    payeeOk,
    origins,
    kindChecks
  );
  const changed = Object.keys(found).length;

  const runs = (await db.loadJSON<Record<string, unknown>>(RUNS_KEY)) ?? {};
  const stamps: Record<string, RuleRun> = {};
  for (const [id, value] of Object.entries(runs)) {
    const parsed = readRun(value);
    if (parsed) stamps[id] = parsed;
  }
  stamps[ruleId] = { at: now.toISOString(), changed };
  await db.saveJSON(RUNS_KEY, stamps);
  useDataStore.setState({ ruleRuns: stamps });
  if (changed > 0) await useEditsStore.getState().setEditEach(found, "rule");
  return changed;
}

/**
 * Применить правила ко всей истории — сейчас, по просьбе человека.
 *
 * Отбор совпадений тот же, что показывает окно «Проверить и применить»
 * (`buildRulePlan`): правки, сделанные руками, правило не перебивает, а
 * несуществующие категории и контрагенты отсеиваются по справочникам
 * Дзен-мани.
 */
async function applyRulesNow(ruleIds: readonly string[]): Promise<number> {
  const ids = new Set(ruleIds);
  const raw = useDataStore.getState().transactionsRaw;
  if (ids.size === 0 || raw.length === 0) return 0;
  const stored = await db.loadJSON<StoredRule[]>(RULES_KEY);
  const rules = (stored ?? []).map((r) => migrateRule(r)).filter((r) => ids.has(r.id));
  if (rules.length === 0) return 0;

  await ensureEditsLoaded();
  const cache = await getZenCache();
  const categoryOk = cache?.tags ? makeCategoryChecker(cache.tags) : null;
  const kindChecks = cache ? makeKindChecks(cache) : null;
  const payeeOk = cache?.merchants
    ? (() => {
        const set = new Set(cache.merchants.map((m) => (m.title ?? "").trim().toLowerCase()));
        return (title: string) => set.has(title.trim().toLowerCase());
      })()
    : null;
  const edits = await loadEditsFromStore();
  const origins = useEditsStore.getState().origins;
  const deleted = await loadDeletedSet();
  const view = rulesView(raw, userEdits(edits, origins));
  const plan = buildRulePlan(view, rules, ids, edits, deleted, categoryOk, payeeOk, kindChecks, ruleSeesTx);
  if (plan.rows.length === 0) return 0;

  const patches: Record<string, TransactionEdit> = {};
  for (const row of plan.rows) patches[row.tx.id] = row.patch;
  // «rule» — чтобы автоприменение потом не спорило с человеком: записанное
  // правилом остаётся его, правленное руками неприкосновенно.
  await useEditsStore.getState().setEditEach(patches, "rule");
  await useDataStore.getState().refresh();
  return plan.rows.length;
}

/** Журнал заходов с диска — для подписей «работало / сколько изменило». */
async function loadRuleRuns(): Promise<Record<string, RuleRun>> {
  const raw = (await db.loadJSON<Record<string, unknown>>(RUNS_KEY)) ?? {};
  const out: Record<string, RuleRun> = {};
  for (const [id, value] of Object.entries(raw)) {
    const parsed = readRun(value);
    if (parsed) out[id] = parsed;
  }
  return out;
}

async function loadEditsFromStore(): Promise<
  Record<string, import("./useEditsStore").TransactionEdit>
> {
  // Prefer the in-memory copy (set by hydrate); fall back to disk for the
  // very first call before any store hydration ran.
  const mem = useEditsStore.getState().edits;
  if (Object.keys(mem).length > 0 || useEditsStore.getState().loaded) return mem;
  const disk = await db.loadJSON<
    Record<string, import("./useEditsStore").TransactionEdit>
  >("transactionEdits");
  return disk || {};
}


export const useDataStore = create<DataState>((set, get) => ({
  transactions: [],
  transactionsRaw: [],
  rates: DEFAULT_RATES,
  histDayRates: {},
  extraRateDates: [],
  histWarming: null,
  histRatesUnavailable: 0,
  importMeta: null,
  loaded: false,

  hydrate: async () => {
    const [loadedTxs, savedRates, savedHist, meta] = await Promise.all([
      db.loadTransactions(),
      db.loadRates(),
      db.loadJSON<HistDayRates>(HIST_RATES_KEY),
      db.loadImportMeta(),
    ]);
    const restored = restoreOriginalPayees(loadedTxs);
    const txs = restored.txs;
    if (restored.changed) await db.saveTransactions(txs);
    for (const key of LEGACY_PAYEE_KEYS) void db.deleteByPrefix(key).catch(() => {});
    const rates = mergeRatesWithDefaults(savedRates);
    let hist = savedHist || {};
    // Курсы, найденные по старому правилу (суббота и праздники пропускались,
    // и воскресенье с понедельником брали курс четверга), выбрасываем один раз:
    // прогрев догрузит их заново, уже как у Дзен-мани (см. `isNoQuoteDayUTC`).
    if ((await db.loadJSON<number>(HIST_RATES_RULE_KEY)) !== HIST_RATES_RULE) {
      hist = Object.fromEntries(
        Object.entries(hist).filter(([date]) => !rateDateMayBeStale(date))
      );
      await db.saveJSON(HIST_RATES_KEY, hist);
      await db.saveJSON(HIST_RATES_RULE_KEY, HIST_RATES_RULE);
    }
    // Seed histDayRates BEFORE finalize() (which reads it from the store).
    set({ histDayRates: hist });
    // Индекс — единственное постоянное хранилище курсов: отдаём его загрузчику
    // вместо прежнего дневного кэша и выбрасываем сам кэш, оставшийся от
    // старых версий (он дублировал индекс и место занимал вдвое).
    seedDayRates(hist);
    void purgeLegacyDayCache();
    let raw = recalcBase(txs, rates, hist);
    raw = restoreRuleCategories(raw);
    // Расписание догоняет при открытии: браузерное приложение ночью не
    // работает, и «раз в день» означает первый заход в новый день.
    await runScheduledRules(raw);
    const final = await finalize(raw, rates);
    set({
      transactions: final,
      transactionsRaw: raw,
      rates,
      importMeta: meta,
      loaded: true,
    });
    // Fill any gaps (new dates / first run) in the background, then reprice.
    void get().warmHistoricalRates();
  },

  warmHistoricalRates: async () => {
    const { rates, transactionsRaw, histDayRates, histWarming } = get();
    // CBR is RUB-centric — historical repricing is only exact with a RUB base.
    // Other bases keep the sync-time conversion (handled by baseWithHistory).
    if (rates.base !== "RUB") return;
    // Don't run two warms at once (e.g. hydrate + a fast re-sync).
    if (histWarming) return;
    // Every foreign-currency op date we don't already have a resolved entry for.
    // Валютной считается операция, у которой валютная ЛЮБАЯ сторона: при
    // покупке долларов главная сторона рублёвая, а курс нужен долларовому
    // счёту, чтобы оценить его остаток в этот день.
    const missing = new Set<string>();
    let first = "";
    let anyForeign = false;
    for (const t of transactionsRaw) {
      if (!t.date) continue;
      const foreign =
        t.currency !== "RUB" ||
        (!!t.outcomeCurrency && t.outcomeCurrency !== "RUB") ||
        (!!t.incomeCurrency && t.incomeCurrency !== "RUB");
      if (!foreign) continue;
      anyForeign = true;
      if (!first || t.date < first) first = t.date;
      if (!(t.date in histDayRates)) missing.add(t.date);
    }
    // Дни плановых операций в валюте (см. `extraRateDates`).
    for (const d of get().extraRateDates) {
      if (!(d in histDayRates)) missing.add(d);
    }
    // И первые числа месяцев: остаток валютного счёта оценивается по курсу
    // своего дня, а операций на нём может не быть месяцами — без этих точек
    // доллары, пролежавшие год, весь год стояли бы по курсу одного дня.
    if (anyForeign && first >= "2000-01-01") {
      const today = localToday();
      let ym = first.slice(0, 7);
      while (`${ym}-01` <= today) {
        if (!(`${ym}-01` in histDayRates)) missing.add(`${ym}-01`);
        const [y, m] = ym.split("-").map(Number);
        ym = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
      }
    }
    if (missing.size === 0) return;

    // От свежих к старым — прогрев идёт по одному запросу в секунду (условия
    // сервиса курсов), и на большой истории это минуты. Сортируем ДО нарезки на
    // куски: сортировка внутри куска порядок между кусками не поменяет.
    const dates = Array.from(missing).sort((a, b) => b.localeCompare(a));
    const total = dates.length;
    set({ histWarming: { done: 0, total } });
    let unresolved = 0;
    try {
      // Fetch and PERSIST in chunks. Saving the resolved index after every
      // chunk (not just at the very end) means an interrupted warm — the user
      // reloads or navigates mid-download — keeps its progress: next load only
      // fetches the dates still missing, instead of starting over. Each date is
      // therefore fetched from CBR at most once, ever.
      const CHUNK = 24;
      let done = 0;
      for (let i = 0; i < dates.length; i += CHUNK) {
        const chunk = dates.slice(i, i + CHUNK);
        const fetched = await fetchHistoricalRubRates(chunk);
        // Даты, по которым не пришло ничего достоверного, остаются «пропущены»
        // и будут перезапрошены позже — но пользователю об этом надо сказать.
        unresolved += chunk.length - Object.keys(fetched).length;
        const merged = { ...get().histDayRates, ...fetched };
        // Новые даты сразу идут и в память загрузчика: тултип курса на дату
        // откроется без похода в сеть.
        seedDayRates(fetched);
        await db.saveJSON(HIST_RATES_KEY, merged);
        set({ histDayRates: merged });
        done += chunk.length;
        set({ histWarming: { done, total } });
      }
      // Reprice once, from the unchanged raw set, with the complete index.
      const merged = get().histDayRates;
      const raw = recalcBase(get().transactionsRaw, rates, merged);
      const final = await finalize(raw, rates);
      set({ transactions: final, transactionsRaw: raw });
    } catch (e) {
      // Фоновый прогрев: недогруженные даты перезапросятся в следующий раз,
      // а сама ошибка — в отчёт, а не в необработанные обещания.
      recordAppError("прогрев курсов ЦБ", e);
    } finally {
      set({ histWarming: null, histRatesUnavailable: unresolved });
    }
  },

  requestRateDates: (dates) => {
    const valid = dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    const known = new Set(get().extraRateDates);
    if (valid.some((d) => !known.has(d))) {
      set({ extraRateDates: [...new Set([...known, ...valid])].sort() });
    }
    // Догружаем, только если курса на какой-то из дней и правда нет: иначе
    // каждый перенос планов дёргал бы прогрев впустую. Идущий прогрев новые
    // дни не возьмёт — их подхватит следующий вызов после него.
    const hist = get().histDayRates;
    if (valid.some((d) => !(d in hist))) void get().warmHistoricalRates();
  },

  dismissHistRatesWarning: () => set({ histRatesUnavailable: 0 }),

  setTransactions: async (txs, meta, afterPersist) => {
    const rates = ensureCurrenciesInRates(get().rates, txs);
    if (rates !== get().rates) await db.saveRates(rates);
    // Синхронизация Дзен-мани приходит сюда ПОЛНЫМ набором, поэтому «новые»
    // определяем по прошлому составу, а не по размеру входящего.
    // Прошлый состав берём с диска, если в памяти его ещё нет. Синхронизация
    // может прийти раньше, чем стор успел подняться (автосинк на открытии), —
    // тогда «прошлого» будто бы нет вовсе, все операции считаются новыми, и
    // автоприменение молча пропускается: оно намеренно не трогает первый
    // импорт. Отсюда и жалобы «автоприменение не работает».
    const inMemory = get().transactionsRaw;
    const previousIds = new Set(
      (inMemory.length > 0 ? inMemory : await db.loadTransactions()).map((t) => t.id)
    );
    let raw = recalcBase(txs, rates, get().histDayRates);
    raw = restoreRuleCategories(raw);
    await db.saveTransactions(raw);
    await db.saveImportMeta(meta);
    // Подтверждённые правки снимаем с очереди только после записи ленты,
    // но до применения правил и оставшихся локальных правок.
    if (afterPersist) await afterPersist();
    await autoApplyToNew(raw, previousIds);
    await runScheduledRules(raw);
    const final = await finalize(raw, rates);
    set({ transactions: final, transactionsRaw: raw, rates, importMeta: meta });
    void get().warmHistoricalRates();
  },

  mergeTransactions: async (incoming, meta) => {
    const { transactionsRaw: existing } = get();
    const rates = ensureCurrenciesInRates(get().rates, incoming);
    if (rates !== get().rates) await db.saveRates(rates);
    const existingIds = new Set(existing.map((t) => t.id));
    const fresh = incoming.filter((t) => !existingIds.has(t.id));
    const combined = [...existing, ...fresh];
    let raw = recalcBase(combined, rates, get().histDayRates);
    raw = restoreRuleCategories(raw);
    await db.saveTransactions(raw);
    await autoApplyToNew(raw, existingIds);
    await runScheduledRules(raw);
    const mergedMeta: ImportMeta = {
      ...meta,
      parsed: existing.length + fresh.length,
      totalRows: meta.totalRows,
    };
    await db.saveImportMeta(mergedMeta);
    const final = await finalize(raw, rates);
    set({
      transactions: final,
      transactionsRaw: raw,
      rates,
      importMeta: mergedMeta,
    });
    void get().warmHistoricalRates();
    return { added: fresh.length, duplicates: incoming.length - fresh.length };
  },

  clearAll: async () => {
    await db.clearTransactions();
    await useDeletedStore.getState().clearAll();
    await useDeletedPayloadsStore.getState().clearAll();
    set({ transactions: [], transactionsRaw: [], importMeta: null });
  },

  setRate: async (currency, value) => {
    const rates: CurrencyRates = {
      ...get().rates,
      rates: { ...get().rates.rates, [currency]: value },
    };
    await db.saveRates(rates);
    let raw = recalcBase(get().transactionsRaw, rates, get().histDayRates);
    raw = restoreRuleCategories(raw);
    await db.saveTransactions(raw);
    const final = await finalize(raw, rates);
    set({ rates, transactions: final, transactionsRaw: raw });
  },

  setBase: async (newBase) => {
    const current = get().rates;
    if (newBase === current.base) return;
    const anchor = current.rates[newBase];
    if (!anchor || anchor <= 0) {
      throw new Error(
        `Сначала укажите курс ${newBase} больше нуля — потом её можно сделать базовой валютой`
      );
    }
    // Rates were stored as "1 X = r[X] OLD_BASE".
    // After switching base to N, "1 X = r[X] / r[N] N".
    // Round to 6 decimals to keep the UI inputs readable.
    const round = (n: number) => Math.round(n * 1e6) / 1e6;
    const nextRates: Record<string, number> = {};
    for (const [cur, val] of Object.entries(current.rates)) {
      nextRates[cur] = cur === newBase ? 1 : round(val / anchor);
    }
    const rates: CurrencyRates = { base: newBase, rates: nextRates };
    await db.saveRates(rates);
    let raw = recalcBase(get().transactionsRaw, rates, get().histDayRates);
    raw = restoreRuleCategories(raw);
    await db.saveTransactions(raw);
    const final = await finalize(raw, rates);
    set({ rates, transactions: final, transactionsRaw: raw });
  },

  ruleRuns: {},

  loadRuleRuns: async () => {
    set({ ruleRuns: await loadRuleRuns() });
  },

  runRuleNow,
  applyRulesNow,

  runDueRules: async () => {
    await runScheduledRules(get().transactionsRaw);
  },

  refresh: async () => {
    const { transactionsRaw: raw, rates } = get();
    const final = await finalize(raw, rates);
    // Пока читали правки, загрузка могла уже заменить пустой исходный набор.
    if (get().transactionsRaw === raw) set({ transactions: final });
  },

  deleteTransaction: async (id) => {
    // A not-yet-pushed draft is local-only: discard it outright. Marking it
    // "deleted" wouldn't help — `loadDraftRows` re-appends every draft
    // regardless of the deleted set, and there's no cloud row to hide, so the
    // draft would survive (and still get pushed). See issue #13.
    if (useDraftsStore.getState().drafts[id]) {
      await useDraftsStore.getState().remove(id);
    } else {
      await snapshotForCloudRestore([id]);
      await useDeletedStore.getState().remove(id);
      // Deleting wins over a pending edit: drop the edit so it doesn't
      // double-send (delete + upsert) or strand in «зависшие» (issue #19.4).
      await useEditsStore.getState().clearEdit(id);
    }
    // Recompute visible list from the unchanged raw set — the row is
    // still in `transactionsRaw` (and IDB) so a restore brings it back.
    const { transactionsRaw: raw, rates } = get();
    const final = await finalize(raw, rates);
    set({ transactions: final });
  },

  deleteTransactionMany: async (ids) => {
    if (ids.length === 0) return;
    // Split drafts (discarded outright) from synced rows (hidden + restorable).
    const draftMap = useDraftsStore.getState().drafts;
    const draftIds = ids.filter((id) => draftMap[id]);
    const syncedIds = ids.filter((id) => !draftMap[id]);
    for (const id of draftIds) await useDraftsStore.getState().remove(id);
    if (syncedIds.length > 0) {
      await snapshotForCloudRestore(syncedIds);
      await useDeletedStore.getState().removeMany(syncedIds);
      // Deleting wins over pending edits (issue #19.4).
      await useEditsStore.getState().clearMany(syncedIds);
    }
    const { transactionsRaw: raw, rates } = get();
    const final = await finalize(raw, rates);
    set({ transactions: final });
  },

  restoreTransaction: async (id) => {
    await useDeletedStore.getState().restore(id);
    const { transactionsRaw: raw, rates } = get();
    const final = await finalize(raw, rates);
    set({ transactions: final });
    void pushAfterRestore();
  },

  restoreTransactionMany: async (ids) => {
    if (ids.length === 0) return;
    await useDeletedStore.getState().restoreMany(ids);
    const { transactionsRaw: raw, rates } = get();
    const final = await finalize(raw, rates);
    set({ transactions: final });
    void pushAfterRestore();
  },

  restoreDeleted: async (ids) => {
    if (ids.length === 0) return;
    const cache = await loadZenCache();
    if (cache) {
      // Снимок нужен только тем, у кого его нет: наши удаления сняли его сами
      // в момент удаления, и он точнее — с правками, внесёнными до него.
      const have = await loadDeletedPayloads();
      const wanted = new Set(ids);
      const snaps = cache.transactions.filter(
        (t) => t.deleted && wanted.has(String(t.id)) && !have[String(t.id)]
      );
      await useDeletedPayloadsStore.getState().saveMany(snaps);
    }
    const hidden = useDeletedStore.getState().deletedSet;
    const local = ids.filter((id) => hidden.has(id));
    if (local.length > 0) {
      await useDeletedStore.getState().restoreMany(local);
      const { transactionsRaw: raw, rates } = get();
      set({ transactions: await finalize(raw, rates) });
    }
    void pushAfterRestore();
  },

  cancelRestore: async (ids) => {
    if (ids.length === 0) return;
    // Спрятать снова: `buildResurrections` пропускает спрятанные, а снимок
    // остаётся — вернуть можно будет и потом. Время удаления прежнее: человек
    // передумал возвращать, а не удалил операцию заново.
    await useDeletedStore.getState().removeMany(ids, { keepTime: true });
    const { transactionsRaw: raw, rates } = get();
    set({ transactions: await finalize(raw, rates) });
  },

  purgeDeleted: async () => {
    // Permanently empty the local trash. Drops the recoverable copies:
    //   • removes the hidden rows from `transactionsRaw` + IDB,
    //   • clears the hidden-id set (so they leave the trash),
    //   • drops the cloud-restore snapshots (no more resurrection).
    // Intentionally NO cloud writes: rows already deleted in the cloud stay
    // deleted; a row that was only hidden locally (push off / not yet
    // pushed) may return on a FULL re-sync — the confirm dialog says so.
    const ids = useDeletedStore.getState().deletedIds;
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const { transactionsRaw: raw, rates } = get();
    const nextRaw = raw.filter((t) => !idSet.has(t.id));
    await db.saveTransactions(nextRaw);
    await useDeletedStore.getState().clearAll();
    await useDeletedPayloadsStore.getState().clearAll();
    const final = await finalize(nextRaw, rates);
    set({ transactions: final, transactionsRaw: nextRaw });
  },
}));

// Сменилось, чьё видно (кто вы, прятать ли чужие личные счета), — операции
// пересобираются из неизменного сырого набора. После сброса списка счетов.
onMembersVisibilityChange(() => useDataStore.getState().refresh(), 1);

/** Восстановление из истории браузера без повторного запуска правил и синхронизации. */
export async function restoreEmptyFeed(): Promise<void> {
  const before = useDataStore.getState();
  if (!before.loaded || before.transactions.length) return;
  if (before.transactionsRaw.length) return before.refresh();

  const [stored, importMeta] = await Promise.all([db.loadTransactions(), db.loadImportMeta()]);
  if (!stored.length) return;
  const raw = restoreRuleCategories(recalcBase(stored, before.rates, before.histDayRates));
  const transactions = await finalize(raw, before.rates);
  // Не перезаписываем более свежую синхронизацию, очистку или добавление операции.
  const now = useDataStore.getState();
  if (now.transactionsRaw !== before.transactionsRaw || now.transactions !== before.transactions) return;
  useDataStore.setState({ transactionsRaw: raw, transactions, importMeta });
}

/**
 * Операция по id в том виде, в каком она пришла из облака или файла, — без
 * правок поверх. Индекс строится один раз на каждый новый набор.
 */
let indexedRaw: Transaction[] | null = null;
let rawIndex = new Map<string, Transaction>();
export function rawTransactionLookup(): (id: string) => Transaction | undefined {
  const raw = useDataStore.getState().transactionsRaw;
  if (raw !== indexedRaw) {
    rawIndex = new Map(raw.map((t) => [t.id, t]));
    indexedRaw = raw;
  }
  return (id) => rawIndex.get(id);
}

// Правка запоминает, поверх какой версии операции она сделана (lib/editBases).
setEditBaseSource(rawTransactionLookup);
// Поля поиска подставляют названия счетов и категорий из нынешних операций.
setQueryValueSource(() => useDataStore.getState().transactions);
// Ручные исправления категории и контрагента — в журнал подсказок правил.
setUserEditListener((before, patch, at) => {
  const added = correctionsOf(before, patch, at);
  if (added.length > 0) void useRuleHintsStore.getState().record(added);
});
