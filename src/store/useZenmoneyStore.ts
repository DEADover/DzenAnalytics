// Zenmoney sync state — token + last sync timestamp + sync action.
//
// The token never leaves IndexedDB on this machine. We never log it, never
// embed it in error messages we display, and never include it in the
// backup/restore JSON path.

import { localToday } from "../lib/period";
import { isDemoToken } from "../lib/demo/demoServer";
import { updateDemoBalances } from "../lib/demo/demoAccount";
import { create } from "zustand";
import { sentNotice, sentOperationsText } from "../lib/noticeText";
import { toast, useToastStore } from "./useToastStore";
import { usePendingReviewStore } from "./usePendingReviewStore";
import { pluralRu } from "../lib/plural";
import { changedFields, sameEntry, unchangedSince, pendingVersion, type PendingIssue } from "../lib/pushQueue";
import { zenExclusive } from "../lib/zenLock";
import { exactLink, exactMerchantIndex, type ExactLink } from "../lib/exactCounterparties";
import { dupKey } from "../lib/counterpartyMatches";
import { pushHoldLeft } from "../lib/pushHold";
import { autoSyncDue, canSkipEmptySync, isSyncBusy, pushGate, settleFailure, syncCounts, syncSummary } from "../lib/syncDecisions";
import * as db from "../lib/db";
import { fetchDiff, fetchTokenUserIds, ZenApiError } from "../lib/zenmoney";
import {
  describeFailure,
  failureDetails,
  failureNotice,
  friendlyFailure,
  explainFailure,
  rejectedTransactionReason,
  failureImpact,
  isFailureActive,
  logFailure,
  type SyncFailure,
  type SyncStage,
} from "../lib/syncDiagnostics";
import type { PushPayload, ZenDeletion, ZenDiffResponse, ZenTermUnit, ZenTransaction } from "../lib/zenmoney";
import {
  appliedChanges, mergeConcurrentChanges, canCheckEdits, isolateTransaction, splitZenPush, oversizedTransaction, reconcileEdits, sameTransaction,
} from "../lib/zenPushBatches";
import { categoryMetaOutdated, mapZenmoneyDiff } from "../lib/zenmoneyMap";
import {
  loadZenCache,
  saveZenCache,
  clearZenCache,
  onZenCacheWrite,
  cacheToDiffResponse,
  forceFetchFor,
  applyDiffWithPlans,
  isEmptyDiff,
  type ZenCache,
} from "../lib/zenmoneyCache";
import { zenUsers, type ZenUserOption } from "../lib/zenUsers";
import { onMembersVisibilityChange, useMembersStore } from "./useMembersStore";
import {
  buildPushItems,
  buildBudgetPush,
  buildDeletions,
  buildResurrections,
  buildTagPush,
  buildAccountPush,
  buildNewCategoriesPush,
  buildNewMerchantsPush,
  buildMerchantRenamePush,
  buildMerchantDeletions,
  buildMerchantMergePush,
  buildTagDeletionPush,
  buildPlannedDeletions,
  reconcilePendingEdits,
  matchesCloudDraft,
  sendPush,
  unifyPushTransactions,
  validateDrafts,
  type PushBuildResult,
} from "../lib/zenmoneyPush";
import { useTagEditsStore, loadTagEdits } from "./useTagEditsStore";
import { useAccountEditsStore, loadAccountEdits } from "./useAccountEditsStore";
import { useNewCategoriesStore, loadNewCategories } from "./useNewCategoriesStore";
import {
  useCounterpartyEditsStore,
  loadCounterpartyEdits,
  countCounterpartyPending,
} from "./useCounterpartyEditsStore";
import {
  useTagDeletionsStore,
  loadTagDeletions,
  toTagDeletions,
} from "./useTagDeletionsStore";
import {
  usePlannedDeletionsStore,
  loadPlannedDeletions,
} from "./usePlannedDeletionsStore";
import { usePlanActionsStore, loadPlanActions } from "./usePlanActionsStore";
import { planRefs, pendingPlanSources, deferredPlanIds, planVerifier, movePlans, PLAN_PENDING, PLAN_CHANGED } from "../lib/merchantPlanMerge";
import { PLAN_BLOCK, plannedCounterparties, unusedCounterparties } from "../lib/unusedCounterparties";
import { buildPlanPush } from "../lib/planActions";
import { useBudgetEditsStore, loadBudgetEdits } from "./useBudgetEditsStore";
import { useDraftsStore, loadDrafts } from "./useDraftsStore";
import { useImportBatchesStore } from "./useImportBatchesStore";
import {
  loadSnapshotIndex,
  takeSnapshot,
  DAILY_WINDOW_MS,
} from "../lib/cloudSnapshots";
import { retryTransient } from "../lib/zenRetry";
import { CONFLICT_REASON, pendingConflictIds, pinnedMerchantId } from "../lib/editBases";
import { useDataStore } from "./useDataStore";
import { useCalibrationStore } from "./useCalibrationStore";
import { useOffBalanceStore } from "./useOffBalanceStore";
import { toBase } from "../lib/csv";
import { colorIntToHex } from "../lib/categoryColor";
import { useCategoryMetaStore } from "./useCategoryMetaStore";
import { useEditsStore } from "./useEditsStore";
import { useDeletedStore } from "./useDeletedStore";
import {
  useDeletedPayloadsStore,
  loadDeletedPayloads,
  hasPendingRestores,
  pruneSpentSnapshots,
} from "./useDeletedPayloadsStore";
import { useSyncLogStore } from "./useSyncLogStore";
import { useBudgetsStore } from "./useBudgetsStore";
import {
  zenPlanList,
  zenForecastsFromBudgets,
  plannedRateDates,
  plannedOpsByTagMonth,
  fulfilledMarkerIds,
} from "../lib/zenBudgets";
import { formatNum } from "../lib/format";
import { budgetCellKey } from "../lib/budgets";
import { getZenCache } from "../lib/zenCacheMemo";
import { useReportPeriodStore } from "./useReportPeriodStore";
import { useCategoryRulesStore } from "./useCategoryRulesStore";
import { useCloudSettingsStore } from "./useCloudSettingsStore";
import { findCloudDocs, isServiceAccountTitle } from "../lib/cloudSettings";
import { refDictionaryFromCache } from "../lib/ruleRefs";
import type { ImportMeta } from "../types";

const TOKEN_KEY = "zenmoneyToken";
const TIMESTAMP_KEY = "zenmoneyServerTimestamp";
/**
 * Метка кэша, из которого лента (и всё, что строится вслед за ней) собрана
 * целиком. Кэш может уйти вперёд без ленты: отправка правок забирает свежие
 * изменения облака в кэш, а ленту не пересобирает; синхронизацию могут
 * оборвать между записью кэша и сборкой ленты. Тогда облако на следующий
 * запрос честно отвечает «ничего нового», и без этой метки изменения так и не
 * доезжали до ленты — до полной синхронизации.
 */
const FEED_STAMP_KEY = "zenmoneyFeedStamp";

/** Полный список дат планов от метки времени — для `applyDiffWithPlans`. */
const fetchPlansFrom = (token: string) => (fromTimestamp: number) =>
  fetchDiff(token, fromTimestamp, undefined, ["reminderMarker"]);
const LAST_SYNC_KEY = "zenmoneyLastSyncAt";
const PUSH_ENABLED_KEY = "zenmoneyPushEnabled";
const PUSH_MODE_KEY = "zenmoneyPushMode";
const AUTO_LINK_KEY = "zenmoneyAutoLinkCounterparties";
const LAST_PUSH_KEY = "zenmoneyLastPushAt";
const SNAPSHOT_POLICY_KEY = "zenmoneySnapshotPolicy";
const AUTO_SYNC_ENABLED_KEY = "zenmoneyAutoSyncEnabled";
const AUTO_SYNC_VALUE_KEY = "zenmoneyAutoSyncValue";
const AUTO_SYNC_UNIT_KEY = "zenmoneyAutoSyncUnit";
/** Последняя неудачная синхронизация (загрузка) — для диагностики и паузы
 *  автоповтора; переживает перезагрузку страницы. */
const PULL_FAILURE_KEY = "zenmoneyPullFailure";
/** Последняя неудачная отправка правок. */
const ISSUES_KEY = "zenmoneyPendingIssues";
const PUSH_FAILURE_KEY = "zenmoneyPushFailure";
/** Как подключён токен: кнопкой входа у провайдера или вставлен вручную. */
const LOGIN_METHOD_KEY = "zenmoneyLoginMethod";

export type LoginMethod = "oauth" | "token";

/**
 * Overlay pending tag edits onto a freshly-mapped `categoryMeta` map so
 * not-yet-pushed changes (обязательность, colour, icon, type) survive a re-map
 * (sync/push rebuild meta from the cache, which still holds the old values until
 * the edit lands in the cloud). Tag edits are keyed by tag id; meta by category
 * title — we resolve via the cache tags. Title/parent renames aren't overlaid
 * here (they'd move the meta key); the editor reflects those from the tag list
 * directly, and a sync finalises them. Mutates and returns `meta`.
 */
export function overlayTagEdits<
  M extends {
    required?: boolean | null;
    color?: string | null;
    icon?: string | null;
    showIncome?: boolean;
    showOutcome?: boolean;
    archive?: boolean;
  },
>(
  meta: Record<string, M>,
  edits: Record<string, import("./useTagEditsStore").TagEdit>,
  cacheTags: { id: string; title: string; parent: string | null; archive: boolean }[]
): Record<string, M> {
  if (Object.keys(edits).length === 0) return meta;
  // Only TOP-LEVEL tags map to a categoryMeta key. Sub-tag edits push to the
  // cloud but never feed the 50/30/20 split, so skip them here.
  const rootById = new Map(cacheTags.filter((t) => !t.parent).map((t) => [t.id, t]));
  for (const [id, edit] of Object.entries(edits)) {
    const root = rootById.get(id);
    if (!root) continue;
    const { title } = root;
    const cur = meta[title];
    // This entry may belong to an active category with the same title.
    if (!cur || !!root.archive !== !!cur.archive) continue;
    const patched = { ...cur };
    if (edit.color !== undefined) patched.color = colorIntToHex(edit.color);
    if (edit.icon !== undefined) patched.icon = edit.icon;
    if (!root.archive) {
      if (edit.required !== undefined) patched.required = edit.required;
      if (edit.showIncome !== undefined) patched.showIncome = edit.showIncome;
      if (edit.showOutcome !== undefined) patched.showOutcome = edit.showOutcome;
    }
    meta[title] = patched;
  }
  return meta;
}

/**
 * Auto-sync interval — how often the background poller wakes up to
 * pull from Zenmoney. Stored as (value, unit) so the UI can show "10
 * минут" instead of "600000 мс".
 *
 * Minimum effective interval is 1 minute regardless of the unit — we
 * don't want to hammer the API.
 */
export type AutoSyncUnit = "min" | "hour" | "day";
const AUTO_SYNC_VALUE_DEFAULT = 30;
const AUTO_SYNC_UNIT_DEFAULT: AutoSyncUnit = "min";

export function autoSyncToMs(value: number, unit: AutoSyncUnit): number {
  const v = Math.max(1, Math.floor(value));
  const base = unit === "min" ? 60_000 : unit === "hour" ? 3_600_000 : 86_400_000;
  // Hard floor of 1 minute — protects against a misconfigured "0 min"
  // turning into a tight loop.
  return Math.max(60_000, v * base);
}

/**
 * When to take a cloud safety snapshot before pushing local edits.
 *   • "always" — every push triggers a full diff (slowest, safest;
 *     used during debugging).
 *   • "daily"  — at most once per 24h. Snapshot is skipped if a fresh
 *     one already exists. Sensible default for everyday use.
 *   • "never"  — no automatic snapshots. User can still take them
 *     manually from Settings.
 */
export type SnapshotPolicy = "always" | "daily" | "never";
const SNAPSHOT_POLICY_DEFAULT: SnapshotPolicy = "daily";

export type SyncStatus = "idle" | "queued" | "checking" | "syncing" | "ok" | "error";

/**
 * How (and whether) local edits flow back to Zenmoney.
 *   • "off"      — read-only mode. Edits accumulate locally; nothing
 *                  is ever pushed. Safest default.
 *   • "manual"   — Push is enabled, but only fires when the user
 *                  clicks "Отправить N правок" in Settings.
 *   • "auto"     — Push fires automatically ~2 s after the last edit
 *                  (debounce). Closest to "wysiwyg" cloud editing.
 *   • "on-sync"  — Push is attached to every sync (pull): when the
 *                  user clicks "Синхронизировать" (or the scheduler
 *                  fires), we pull first, then push pending edits.
 *                  Lower API pressure than "auto".
 */
export type PushMode = "off" | "manual" | "auto" | "on-sync";
const PUSH_MODE_DEFAULT: PushMode = "off";

async function findExactLinks(cache: ZenCache, exclude?: ReadonlySet<string>) {
  const stores = [useEditsStore, useDraftsStore, useDeletedStore, useCounterpartyEditsStore];
  await Promise.all(stores.filter(s => !s.getState().loaded).map(s => s.getState().hydrate()));
  const index = exactMerchantIndex(cache.merchants, useCounterpartyEditsStore.getState());
  const { edits, bases } = useEditsStore.getState();
  const { deletedSet } = useDeletedStore.getState();
  const { drafts } = useDraftsStore.getState();
  const visible = new Map(useDataStore.getState().transactions.map(t => [t.id, t]));
  const links: ExactLink[] = [];
  for (const tx of cache.transactions) {
    const id = tx.id;
    if (exclude?.has(id) || drafts[id] || deletedSet.has(id)) continue;
    const row = visible.get(id);
    if (!row || row.brand || row.payee?.trim() !== tx.payee?.trim()) continue;
    const edit = edits[id];
    if (edit?.brand !== undefined || edit?.payee !== undefined || edit?.kind !== undefined || bases[id]?.conflict) continue;
    const link = exactLink(tx, index);
    if (link) links.push(link);
  }
  return links;
}

async function applyExactLinks(links: ExactLink[]) {
  if (!links.length) return 0;
  const count = await useEditsStore.getState().linkExact(links);
  if (count) await useDataStore.getState().refresh();
  return count;
}

// Первый импорт задаёт границу истории. Обновление категории или снятие
// привязки на другом устройстве не делает старую операцию новой.
async function linkNewCounterparties(previous: ZenCache | null, cache: ZenCache, own: string[] = []) {
  if (!previous || !useZenmoneyStore.getState().autoLinkCounterparties) return;
  const exclude = new Set(previous.transactions.map(t => t.id));
  for (const id of own) exclude.add(id);
  const links = await findExactLinks(cache, exclude);
  if (useZenmoneyStore.getState().autoLinkCounterparties) await applyExactLinks(links);
}

/** Не держим блокировку синхронизации, пока человек читает подтверждение. */
export async function previewCounterpartyLinks() {
  const preview = await zenExclusive(async () => {
    const cache = await loadZenCache();
    const { token, pushMode } = useZenmoneyStore.getState();
    if (!cache || !token || useDataStore.getState().importMeta?.source !== "api") return null;
    return { token, pushMode, links: await findExactLinks(cache) };
  });
  if (!preview) return null;
  const { links, pushMode, token } = preview;
  return {
    links, pushMode,
    apply: () => zenExclusive(async () => {
      const cache = await loadZenCache();
      if (!cache || useDataStore.getState().importMeta?.source !== "api") return null;
      const live = await findExactLinks(cache);
      const zen = useZenmoneyStore.getState();
      if (token !== zen.token || pushMode !== zen.pushMode || !sameEntry(links, live)) return null;
      return applyExactLinks(live);
    }),
  };
}

/** Retry cap for a budget edit that keeps getting skipped (its tag isn't in the
 *  cache). After this many consecutive skips the queue drops it, on the
 *  assumption the tag was deleted/renamed in Дзен and it can never resolve. High
 *  enough that a transient miss (tag not synced yet) always clears first. */
const MAX_BUDGET_EDIT_SKIPS = 5;

export interface LiveAccount {
  /** Zenmoney account id — the stable handle for editing / filtering by
   *  identity rather than by title (titles collide and get renamed). */
  id: string;
  /** Account title — matches Transaction.account / outcomeAccount / incomeAccount. */
  title: string;
  /** Current balance in the account's native currency. */
  balance: number;
  /** Остаток не пришёл из API: числовой ноль служит запасным значением. */
  balanceUnknown?: boolean;
  /** ISO short code of the account's native currency. */
  currency: string;
  /** Account type from Zenmoney (ccard / debit / cash / loan / deposit / …). */
  type: string;
  /** True for accounts archived in Zenmoney. We surface these last/dimmed. */
  archive: boolean;
  /** Whether Zenmoney itself includes this account in the user's net worth. */
  inBalance: boolean;
  /** True when the user marked this account as a savings account in Zenmoney.
   *  Independent of `inBalance` — a savings account can be in or out of balance. */
  savings: boolean;
  /** Opening balance (native currency) — the money on the account before any
   *  recorded transaction. Needed to reconstruct net worth over time. */
  startBalance: number;
  /** ISO date the account was opened, or null. Where the opening balance lands
   *  on the net-worth timeline (fallback: account's first transaction, else the
   *  global earliest date). */
  startDate: string | null;
  /** Bank / payment system title, resolved through Zenmoney's global `company`
   *  dictionary. Null for cash and any account with no bank attached — the
   *  account title is NOT a fallback here, guessing a bank from «И_Альфа_…»
   *  is exactly the ambiguity this field exists to remove. */
  bank: string | null;
  /** «Личный счёт» — hidden from a shared/family view in Zenmoney. */
  private: boolean;
  /**
   * Чей это личный счёт — участник общего аккаунта (#92, #95).
   *
   * `null` — общий счёт, он виден всем. Номер — личный счёт этого участника.
   * Это `ZenAccount.role`, а НЕ `private`: на живом общем аккаунте `private`
   * оказался `false` у ВСЕХ счетов, включая помеченные личными, — различает
   * участников только `role`.
   */
  member: number | null;
  /** Credit limit (native currency); 0 for accounts without one. */
  creditLimit: number;
  /** Последние цифры номера счёта или карты из банка (`syncID`) — ими
   *  различаются одноимённые счета. */
  numbers: string[];
  /** Заполнен ли полный набор параметров вклада/кредита (дата открытия, срок,
   *  ставка, капитализация, периодичность выплат). Дзен-мани отвергает такой
   *  счёт целиком, если хоть одного из них нет, — проверено на живом API. */
  hasTermParams: boolean;
  /** Годовая ставка, %. */
  percent: number | null;
  /** Капитализация процентов. */
  capitalization: boolean | null;
  /** Срок вклада/кредита. */
  endDateOffset: number | null;
  endDateOffsetInterval: ZenTermUnit | null;
  /** Периодичность начисления процентов. */
  payoffStep: number | null;
  payoffInterval: ZenTermUnit | null;
}

/**
 * Returns the live per-account snapshot from the local Zenmoney cache, or null
 * if the cache is empty / user is in CSV mode.
 *
 * Разбор считается ОДИН раз и потом раздаётся из памяти. Чтение IndexedDB
 * асинхронное, а на счетах держится половина аналитики: остатки, стартовые
 * суммы, признак «вне баланса». Пока ответ ехал, страница успевала отрисоваться
 * без него — по одним операциям, — и через миг перерисовывалась уже с ним:
 * на главной пересчитывался совокупный баланс и перетасовывался список счетов
 * при каждом заходе. Один и тот же кэш даёт один и тот же разбор, поэтому
 * держим его в памяти и отдаём синхронно через `peekLiveAccounts`.
 *
 * Сбрасывает разбор `invalidateLiveAccounts` — её зовём там же, где пишем кэш.
 */
/** Поля, без которых Дзен-мани не принимает вклад или кредит. */
const TERM_FIELDS = [
  "startDate",
  "endDateOffset",
  "endDateOffsetInterval",
  "capitalization",
  "percent",
  "payoffStep",
];

/** Последний разбор. `undefined` — кэш ещё ни разу не читали. */
let liveAccountsMemo: LiveAccount[] | null | undefined;
/** Кэш переписали, разбор устарел — но показывать его можно, пока едет новый. */
let liveAccountsStale = false;
/** Чтение уже идёт — вторая копия не нужна, все ждут одну. */
let liveAccountsInFlight: Promise<LiveAccount[] | null> | null = null;
const liveAccountsListeners = new Set<() => void>();

/** Готовый разбор без ожидания. `undefined` — ещё не читали, зовите `getLiveAccountsFromCache`. */
export function peekLiveAccounts(): LiveAccount[] | null | undefined {
  return liveAccountsMemo;
}

/** Подписка на смену разбора — под `useSyncExternalStore`. */
export function subscribeLiveAccounts(listener: () => void): () => void {
  liveAccountsListeners.add(listener);
  return () => liveAccountsListeners.delete(listener);
}

/**
 * Кэш изменился — разбор устарел. Зовём после каждой записи кэша.
 *
 * Прежний разбор при этом НЕ выбрасываем, а перечитываем и подменяем готовым.
 * Обнулять было бы тем же мерцанием, только после синхронизации: экран на
 * пару кадров остался бы без остатков. Тем, кто ждёт ответа
 * (`getLiveAccountsFromCache`), устаревший не достаётся — они получают новое
 * чтение; синхронно из памяти его отдаём только экрану.
 */
export function invalidateLiveAccounts(): void {
  liveAccountsStale = true;
  liveAccountsInFlight = null;
  if (liveAccountsMemo !== undefined) void getLiveAccountsFromCache();
}

// Сменилось, чьё видно, — список счетов из кэша собирается заново (раньше
// операций: см. `onMembersVisibilityChange`).
onMembersVisibilityChange(invalidateLiveAccounts, 0);
// Любая запись кэша в этой вкладке (синхронизация, отправка, отключение).
onZenCacheWrite(invalidateLiveAccounts);

export function getLiveAccountsFromCache(): Promise<LiveAccount[] | null> {
  if (liveAccountsMemo !== undefined && !liveAccountsStale) {
    return Promise.resolve(liveAccountsMemo);
  }
  liveAccountsInFlight ??= readLiveAccounts().then(
    (fresh) => {
      // Состав не изменился (обычное дело после синхронизации) — оставляем
      // прежний массив и подписчиков не будим: иначе вся аналитика, что
      // зависит от счетов, пересчитывается впустую.
      const same = liveAccountsMemo !== undefined && sameEntry(liveAccountsMemo, fresh);
      const data = same ? (liveAccountsMemo as LiveAccount[] | null) : fresh;
      liveAccountsMemo = data;
      liveAccountsStale = false;
      liveAccountsInFlight = null;
      if (!same) for (const listener of liveAccountsListeners) listener();
      return data;
    },
    (err) => {
      liveAccountsInFlight = null;
      throw err;
    }
  );
  return liveAccountsInFlight;
}

async function readLiveAccounts(): Promise<LiveAccount[] | null> {
  const cache = await loadZenCache();
  if (!cache) return null;
  const instrumentsById = new Map(cache.instruments.map((i) => [i.id, i]));
  const companiesById = new Map((cache.companies || []).map((c) => [c.id, c]));
  // Чужие личные счета не показываем НИГДЕ, где показываются счета: иначе из
  // списков и фильтров видны их названия и балансы, даже когда операции по ним
  // уже скрыты (#95). Условия те же, что у операций: знаем, кто мы, и режим
  // включён. Общие счета (`role: null`) остаются всегда.
  const { ownerId, hideForeignPrivate } = useMembersStore.getState();
  // Служебные счета — наш для переноса настроек и Zerro — не деньги
  // пользователя: ни в списках, ни в фильтрах их быть не должно.
  const serviceId = findCloudDocs(cache).accountId;
  const own = cache.accounts.filter((a) => a.id !== serviceId && !isServiceAccountTitle(a.title));
  const visible =
    ownerId != null && hideForeignPrivate
      ? own.filter((a) => a.role == null || a.role === ownerId)
      : own;
  return visible.map((a) => ({
    id: a.id,
    title: a.title,
    balance: a.balance || 0,
    ...(!Number.isFinite(a.balance) ? { balanceUnknown: true } : {}),
    currency: instrumentsById.get(a.instrument)?.shortTitle || "RUB",
    type: a.type,
    archive: a.archive,
    inBalance: a.inBalance,
    savings: a.savings,
    startBalance: a.startBalance || 0,
    startDate: a.startDate ?? null,
    bank: a.company != null ? companiesById.get(a.company)?.title ?? null : null,
    percent: a.percent ?? null,
    capitalization: a.capitalization ?? null,
    endDateOffset: a.endDateOffset ?? null,
    endDateOffsetInterval: a.endDateOffsetInterval ?? null,
    payoffStep: a.payoffStep ?? null,
    payoffInterval: a.payoffInterval ?? null,
    hasTermParams: TERM_FIELDS.every(
      (f) => (a as unknown as Record<string, unknown>)[f] != null
    ),
    private: a.private ?? false,
    member: a.role ?? null,
    creditLimit: a.creditLimit || 0,
    numbers: (a.syncID ?? []).filter((x) => /^\*?\d{4}$/.test(x)).map((x) => x.replace("*", "")),
  }));
}

/**
 * Full brand titles list from the Zenmoney merchant dictionary.
 * That's broader than "brands that appear in the user's transactions" —
 * it includes brands the user has set up but never charged through,
 * brands attached only to deleted operations, etc. Returns null when
 * there's no Zenmoney cache (CSV-only users).
 */
export async function getBrandTitlesFromCache(): Promise<string[] | null> {
  const cache = await loadZenCache();
  if (!cache) return null;
  const { renames } = await loadCounterpartyEdits();
  return cache.merchants
    .map((m) => (renames[m.id] ?? m.title).trim())
    .filter((t) => t.length > 0)
    .sort((a, b) => a.localeCompare(b, "ru"));
}

/** A counterparty (Zenmoney merchant) row for the Справочники editor. */
export interface Counterparty {
  id: string;
  title: string;
  /** How many non-deleted operations reference this merchant. */
  count: number;
  /** Ids of those operations — lets the editor drill into them precisely
   *  (by id, not by title, which collides across same-named merchants). */
  txIds: string[];
}

/**
 * Контрагенты from the Zenmoney cache, with their operations each. Matching
 * goes by the RAW `ZenTransaction.merchant` id — the mapped `Transaction` keeps
 * only the brand TITLE, which collides across same-named merchants. Returns
 * null in CSV mode (no cache). Sorted by title (ru).
 */
export async function getCounterpartiesFromCache(): Promise<Counterparty[] | null> {
  const cache = await loadZenCache();
  return cache ? counterpartiesFromCache(cache) : null;
}

export function counterpartiesFromCache(cache: ZenCache): Counterparty[] {
  const byMerchant = new Map<string, string[]>();
  for (const t of cache.transactions) {
    if (t.deleted || !t.merchant) continue;
    const arr = byMerchant.get(t.merchant);
    if (arr) arr.push(t.id);
    else byMerchant.set(t.merchant, [t.id]);
  }
  return cache.merchants
    .map((m) => {
      const txIds = byMerchant.get(m.id) ?? [];
      return { id: m.id, title: m.title, count: txIds.length, txIds };
    })
    .sort((a, b) => a.title.localeCompare(b.title, "ru"));
}

/** A category tag (root or sub-tag) for the category editor. */
export interface CategoryTag {
  id: string;
  title: string;
  archive: boolean;
  /** Parent tag id, or null for a top-level category. */
  parent: string | null;
  /** Zenmoney «обязательная» flag (null = not set). */
  required: boolean | null;
  /** Tag accepts income transactions. */
  showIncome: boolean;
  /** Tag accepts expense transactions. */
  showOutcome: boolean;
  /** Raw Zenmoney icon id (e.g. "5001_coat"), or null. */
  icon: string | null;
  /** Raw Zenmoney packed-RGB colour int, or null. */
  color: number | null;
}

/**
 * Люди на аккаунте из кэша Дзен-мани (#92).
 *
 * Нужен только для подписей: сам список тех, кого показывать, собирается по
 * операциям — на общем аккаунте человек мог не завести ни одной, и пустая
 * строка в фильтре только мешала бы. `null` в режиме CSV.
 */
export async function getZenUsersFromCache(): Promise<ZenUserOption[] | null> {
  const cache = await loadZenCache();
  if (!cache) return null;
  return zenUsers(cache.user);
}

/**
 * Есть ли в очередях хоть что-то для отправки — всё, что уносит
 * `pushPendingEdits`. Одна проверка на «При синке», включение «Авто» и
 * автоотправку: свои списки в каждом месте расходились, и правка, которой в
 * списке не было, не уходила, пока не появится другая (issue #113).
 */
function missingEdits(rows: ZenTransaction[]) {
  const { drafts } = useDraftsStore.getState();
  const ids = new Set(Object.keys(useEditsStore.getState().edits).filter(id => !drafts[id]));
  if (ids.size) for (const row of rows) if (!row.deleted) ids.delete(row.id);
  return ids;
}

function localRemovals() {
  const { deletedSet } = useDeletedStore.getState();
  return deletedSet.size ? useDataStore.getState().transactionsRaw.filter(t => deletedSet.has(t.id)) : [];
}

export function hasPendingPush(cache?: Pick<ZenCache, "transactions">): boolean {
  const { edits, bases } = useEditsStore.getState();
  const { deletedSet, conflicts } = useDeletedStore.getState();
  // При сверке с облаком не считаем уже удалённые операции: их отметки
  // остаются локально, чтобы они не вернулись в ленту из старого кэша.
  const pendingDeletion = deletedSet.size > 0 && (
    cache ? cache.transactions.some(t => !t.deleted && deletedSet.has(t.id) && !conflicts[t.id])
      : localRemovals().some(t => !conflicts[t.id])
  );
  return (
    Object.keys(edits).some(id => !bases[id]?.conflict) ||
    pendingDeletion ||
    hasPendingRestores() ||
    Object.keys(useDraftsStore.getState().drafts).length > 0 ||
    Object.keys(useTagEditsStore.getState().edits).length > 0 ||
    Object.keys(useAccountEditsStore.getState().edits).length > 0 ||
    Object.keys(useBudgetEditsStore.getState().edits).length > 0 ||
    useNewCategoriesStore.getState().items.length > 0 ||
    Object.keys(useTagDeletionsStore.getState().deletions).length > 0 ||
    countCounterpartyPending(useCounterpartyEditsStore.getState()) > 0 ||
    Object.keys(usePlannedDeletionsStore.getState().deletions).length > 0 ||
    Object.keys(usePlanActionsStore.getState().actions).length > 0
  );
}

async function settlePushFailure() {
  const previous = useZenmoneyStore.getState().pushFailure;
  const pushFailure = settleFailure(previous);
  if (pushFailure === previous) return;
  useZenmoneyStore.setState({ pushFailure, pushStatus: "ok", pushError: null });
  await db.saveJSON(PUSH_FAILURE_KEY, pushFailure).catch(() => {});
}

/** Подтвердить пустую очередь, в том числе при первом запуске после перезагрузки. */
async function settlePushFailureIfQueueEmpty(cache: Pick<ZenCache, "transactions">) {
  if (!isFailureActive(useZenmoneyStore.getState().pushFailure)) return;
  const queues = [
    useEditsStore, useDeletedStore, useDeletedPayloadsStore, useDraftsStore,
    useTagEditsStore, useAccountEditsStore, useBudgetEditsStore, useNewCategoriesStore,
    useTagDeletionsStore, useCounterpartyEditsStore, usePlannedDeletionsStore, usePlanActionsStore,
  ];
  const unloaded = queues.filter((queue) => !queue.getState().loaded);
  await Promise.allSettled(unloaded.map((queue) => queue.getState().hydrate()));
  if (queues.some((queue) => !queue.getState().loaded) || hasPendingPush(cache)) return;
  await settlePushFailure();
}

async function settleDrafts(ids: string[], snapshot: Record<string, ZenTransaction>) {
  const draftIds = ids.filter((id) => id in snapshot);
  if (draftIds.length === 0) return;
  const batches = useImportBatchesStore.getState();
  if (!batches.loaded) await batches.hydrate();
  await batches.markPushedByDrafts(draftIds, new Date().toISOString());
  await useDraftsStore.getState().settleSent(draftIds, snapshot);
}

// Потерянный ответ не должен приводить к повторному созданию или удалению.
// Исчезновения источника недостаточно, если на него ещё ссылаются операции.
function confirmedDirectoryChanges(cache: ZenCache, queue: Awaited<ReturnType<typeof loadCounterpartyEdits>>) {
  const names = new Map(cache.merchants.map(m => [m.id, m.title]));
  const missing = Object.keys(queue.merges).filter(id => !names.has(id));
  const links = new Set<string>();
  if (missing.length) {
    for (const t of cache.transactions) if (!t.deleted && t.merchant) links.add(t.merchant);
  }
  return {
    createdIds: queue.created.filter(m => m.title.trim() && names.get(m.id) === m.title.trim()).map(m => m.id),
    deletedIds: queue.deleted.filter(id => !names.has(id)),
    mergedIds: missing.filter(id => names.has(queue.merges[id]) && !links.has(id)),
  };
}

/** Reconcile the queue against a full cloud snapshot without sending it. */
async function settleConfirmedQueue(cache: ZenCache) {
  const stores = [
    useDraftsStore, useTagEditsStore, useAccountEditsStore, useNewCategoriesStore, useCounterpartyEditsStore,
  ];
  await Promise.all(stores.filter((store) => !store.getState().loaded).map((store) => store.getState().hydrate()));
  const drafts = useDraftsStore.getState().drafts;
  const confirmedDrafts = cache.transactions.flatMap((cloud) =>
    drafts[cloud.id] && matchesCloudDraft(drafts[cloud.id], cloud) ? [cloud.id] : []
  );
  await settleDrafts(confirmedDrafts, drafts);

  const tags = useTagEditsStore.getState();
  const accounts = useAccountEditsStore.getState();
  const categories = useNewCategoriesStore.getState();
  const counterparties = useCounterpartyEditsStore.getState();
  const stamp = cache.serverTimestamp;
  const newTags = Object.fromEntries(categories.items.flatMap(({ id, title, ...fields }) =>
    title.trim() ? [[id, { ...fields, title: title.trim(), archive: false }]] : []
  ));
  await Promise.all([
    tags.clearMany(buildTagPush(tags.edits, cache.tags, stamp).satisfied, tags.edits),
    accounts.clearMany(buildAccountPush(accounts.edits, cache.accounts, stamp).satisfied, accounts.edits),
    categories.removeMany(buildTagPush(newTags, cache.tags, stamp).satisfied, categories.items),
    counterparties.clearPushed({
      renamedIds: buildMerchantRenamePush(counterparties.renames, cache.merchants, stamp).satisfied,
      ...confirmedDirectoryChanges(cache, counterparties),
    }, counterparties),
  ]);
}

/** Планы облака по ячейкам: бюджет плюс плановые операции у ячеек без замка. */
function zenPlanSeeds(cache: ZenCache) {
  if (!cache.budgets || cache.budgets.length === 0) return [];
  const fulfilled = fulfilledMarkerIds(cache.transactions);
  // Курсы на дни исполненных валютных планов: без них план берётся по
  // сегодняшнему курсу. Когда курсы догрузятся, планы перенесутся заново
  // (см. подписку на `histDayRates` ниже).
  useDataStore
    .getState()
    .requestRateDates(plannedRateDates(cache.reminderMarkers, cache.user?.[0]?.currency, fulfilled));
  // Effective plan = stored budget + planned ops for unlocked cells.
  const planned = plannedOpsByTagMonth(
    cache.reminderMarkers,
    cache.instruments,
    cache.user?.[0]?.currency,
    undefined,
    // Исполненные плановые операции переводим по курсу ЦБ на их день —
    // тем же, каким посчитан их факт. Иначе валютная подписка даёт в
    // плане переоценку, и остаток по статье не сходится с Дзен-мани.
    (dateIso, code) => useDataStore.getState().histDayRates[dateIso]?.[code] ?? null,
    (id) => cache.instruments.find((i) => i.id === id)?.shortTitle,
    // Маркеры, за которыми стоит настоящая операция: в Дзен-мани план
    // можно связать с уже существующей операцией, и такой маркер
    // перестаёт быть `planned` — план месяца от этого проваливался
    // (issue #86).
    fulfilled,
    // С включёнными прогнозами Дзен-мани прибавляет к плану и прогнозные
    // плановые операции.
    cache.user?.[0]?.isForecastEnabled === true,
    // Плановые операции раскладываются по отчётным периодам, как и факт.
    cache.user?.[0]?.monthStartDay ?? useReportPeriodStore.getState().monthStartDay
  );
  return zenPlanList(cache.budgets, cache.tags, planned);
}

/**
 * Перенести планы заново, когда догрузились курсы на даты.
 *
 * Перенос идёт на синхронизации, а курсы ЦБ догружаются после неё, в фоне.
 * Исполненный валютный план, перенесённый раньше курсов, считался по
 * сегодняшнему курсу и таким оставался до следующей синхронизации: «Подписки»
 * показывали 22 406 ₽ против 22 897 в Дзен-мани.
 *
 * Срабатывает, только когда курсов стало БОЛЬШЕ: прогрев, который ничего не
 * нашёл, состояние тоже обновляет, и без этой проверки получилась бы петля.
 */
let ratesSeen = Object.keys(useDataStore.getState().histDayRates).length;
useDataStore.subscribe((s) => {
  if (s.histWarming) return;
  const n = Object.keys(s.histDayRates).length;
  if (n <= ratesSeen) return;
  ratesSeen = n;
  void (async () => {
    const cache = await loadZenCache();
    if (cache) await mirrorZenPlans(cache);
  })();
});

/**
 * Перенести «Планы» Дзен-мани в строки бюджета — на каждой синхронизации.
 * Неотправленные правки защищают свои ячейки, исполненные снимаются с очереди.
 */
async function mirrorZenPlans(cache: ZenCache): Promise<void> {
  const seeds = zenPlanSeeds(cache);
  if (seeds.length === 0) return;
  const bs = useBudgetsStore.getState();
  if (!bs.loaded) await bs.hydrate();
  const pendingBudgetEdits = await loadBudgetEdits();
  // A pending edit protects its cell from Zen's value ONLY while it's
  // still unpushed. Once the cloud plan equals the edit, the edit is
  // SATISFIED — the value the user set is live in Дзен — so we must:
  //   • stop protecting the cell (let the line adopt the cloud value,
  //     which equals the edit anyway), and
  //   • drop the edit from the queue.
  // Otherwise a satisfied edit freezes the cell forever: the display
  // sticks at a stale local number while Дзен moved on (this is the
  // «у нас 160000, а в Дзене 305000» bug). Cloud plans come straight
  // from `seeds` (zenPlanList = manual plans), keyed per cell.
  const cloudByCell = new Map(
    seeds.map((s) => [
      budgetCellKey(s.kind, s.category, s.subcategory, s.ym),
      s.amount,
    ])
  );
  const protectedKeys = new Set<string>();
  const satisfiedEditIds: string[] = [];
  for (const [id, e] of Object.entries(pendingBudgetEdits)) {
    const cell = budgetCellKey(e.kind, e.category, e.subcategory, e.ym);
    if (cloudByCell.get(cell) === e.amount) satisfiedEditIds.push(id);
    else protectedKeys.add(cell);
  }
  // Ячейки, где в Дзен-мани есть запись плана, — по ним сторона без плана
  // становится нулём (см. `importFromZen`).
  const knownCells = new Set<string>();
  for (const b of cache.budgets ?? []) {
    if (b.tag) knownCells.add(`${b.tag}\u0000${(b.date || "").slice(0, 7)}`);
  }
  await useBudgetsStore.getState().importFromZen(seeds, protectedKeys, knownCells);
  if (satisfiedEditIds.length > 0) {
    await useBudgetEditsStore.getState().clearMany(satisfiedEditIds, pendingBudgetEdits);
  }
}

/** Отменить неотправленные правки планов: снять их с очереди и сразу вернуть
 *  ячейкам значение из облака (из сохранённой копии Дзен-мани). Ячейка, плана
 *  которой в облаке нет, обнуляется: подхват из облака такие не трогает. */
export async function revertBudgetEdits(ids: string[]): Promise<void> {
  const queued = useBudgetEditsStore.getState().edits;
  const reverted = ids.map((id) => queued[id]).filter((e) => e !== undefined);
  await useBudgetEditsStore.getState().clearMany(ids);
  if (reverted.length === 0) return;
  const cache = await loadZenCache();
  const cloud = new Map(
    (cache ? zenPlanSeeds(cache) : []).map((s) => [
      budgetCellKey(s.kind, s.category, s.subcategory, s.ym),
      s.amount,
    ])
  );
  const bs = useBudgetsStore.getState();
  if (!bs.loaded) await bs.hydrate();
  await useBudgetsStore.getState().applyPlans(
    reverted.map((e) => ({
      kind: e.kind,
      category: e.category,
      subcategory: e.subcategory,
      ym: e.ym,
      amount: cloud.get(budgetCellKey(e.kind, e.category, e.subcategory, e.ym)) ?? 0,
    }))
  );
}

/**
 * Category tags from the Zenmoney cache for the «обязательная» editor — roots
 * AND their sub-tags (the editor nests them under their parent). Each tag's
 * own `required` is editable independently and pushes to the cloud; note the
 * 50/30/20 split classifies by the TOP-LEVEL category, so a sub-tag's flag
 * doesn't move the split. Returns null in CSV mode. Sorted by title (ru).
 */
export async function getCategoryTagsFromCache(): Promise<CategoryTag[] | null> {
  const cache = await getZenCache();
  if (!cache) return null;
  return cache.tags
    .map((t) => ({
      id: t.id,
      title: t.title,
      archive: t.archive === true,
      parent: t.parent ?? null,
      required: t.required ?? null,
      showIncome: !!t.showIncome,
      showOutcome: !!t.showOutcome,
      icon: t.icon ?? null,
      color: t.color ?? null,
    }))
    .sort((a, b) => a.title.localeCompare(b.title, "ru"));
}

export function categoryArchivePatch(archive: boolean, cachedArchive?: boolean): boolean | undefined {
  // An explicit reversal must survive an in-flight push of the previous status.
  const matchesCache = archive === (cachedArchive === true);
  return matchesCache && useZenmoneyStore.getState().pushStatus !== "syncing" ? undefined : archive;
}

/**
 * Zenmoney's OWN auto-forecast amounts («из X»), keyed by zenPlanKey — so the
 * Budgets page can show «≈»-планы that match Дзен instead of a local median.
 * Returns null in CSV mode (no cache).
 */
export async function getZenForecastsFromCache(): Promise<Map<string, number> | null> {
  const cache = await loadZenCache();
  if (!cache) return null;
  return zenForecastsFromBudgets(cache.budgets, cache.tags);
}

/**
 * Sum the current balances (in base currency) of the live accounts in cache,
 * honouring the global "include off-balance" setting. Archived accounts never
 * count. Used to anchor the net-worth calibration on sync and whenever the
 * off-balance setting changes.
 */
export async function recalcBalanceCalibration(): Promise<void> {
  const cache = await loadZenCache();
  if (!cache) return; // CSV mode — no live balances, manual calibration stays
  const include = useOffBalanceStore.getState().includeOffBalance;
  const rates = useDataStore.getState().rates;
  const instrById = new Map(cache.instruments.map((i) => [i.id, i]));
  const total = cache.accounts
    .filter((a) => !a.archive && (include || a.inBalance))
    .reduce((s, a) => {
      const cur = instrById.get(a.instrument)?.shortTitle || rates.base;
      return s + toBase(a.balance || 0, cur, rates);
    }, 0);
  const today = localToday();
  await useCalibrationStore.getState().set({ date: today, amount: Math.round(total) });
}

export interface SyncResult {
  count: number;
  conflicts?: number;
  pendingPush?: boolean;
  /** True if this was a full sync (cache was empty or {force:true} was passed). */
  full: boolean;
  /** Delta sizes — how many entities arrived this round (helpful for "Свежее: +N"). */
  delta: {
    transactions: number;
    accounts: number;
    tags: number;
    deletions: number;
    deletedTransactions?: number;
    other?: boolean;
  };
}

export interface PushResult {
  /** Итог подтверждённой отправки совпадает с записью в журнале. */
  summary?: string;
  /** Для одной разновидности операций можно точнее описать результат. */
  operationNotice?: string;
  /** How many local edits were successfully sent and acknowledged by Zenmoney. */
  pushed: number;
  /** How many newly-created operations (drafts) were sent. */
  created: number;
  /** Черновики, отправку которых подтвердила предварительная синхронизация. */
  alreadySent: number;
  /** Edits that couldn't be pushed (with reasons). They stay in the local overlay. */
  skipped: PushBuildResult["skipped"];
  /** ISO timestamp of the snapshot we took right before sending — for audit. */
  snapshotId: string | null;
}

interface ZenmoneyState {
  pendingIssues: Record<string, PendingIssue>;
  token: string | null;
  serverTimestamp: number;
  lastSyncAt: string | null;
  status: SyncStatus;
  error: string | null;
  loaded: boolean;

  // ── Phase 1: bi-directional sync (opt-in, off by default) ─────────────
  /** How edits flow back to Zenmoney. Default "off" (read-only). */
  pushMode: PushMode;
  autoLinkCounterparties: boolean;
  setAutoLinkCounterparties: (enabled: boolean) => Promise<void>;
  /** Convenience derived flag: true when pushMode !== "off". Read-only
   *  — drive via `setPushMode`. Kept so existing UI checks "is push at
   *  all enabled?" without enumerating modes. */
  pushEnabled: boolean;
  /** ISO timestamp of the last successful push, or null. */
  lastPushAt: string | null;
  /** "idle" / "syncing" while a push is in flight; mirrors regular sync. */
  pushStatus: SyncStatus;
  /** Last push error message (for inline UI display). Cleared on next push. */
  pushError: string | null;
  /** Last push result (counts of pushed / skipped). */
  lastPushResult: PushResult | null;
  /** How often to auto-snapshot before push. See `SnapshotPolicy`. */
  snapshotPolicy: SnapshotPolicy;

  // ── Auto-sync schedule ─────────────────────────────────────────────────
  /** When enabled, a background poller calls `sync()` at the chosen
   *  interval. Default off — manual sync is the safe baseline. */
  autoSyncEnabled: boolean;
  /** Numeric component of the interval, e.g. 30 for "30 минут". */
  autoSyncValue: number;
  /** Unit component of the interval — minutes / hours / days. */
  autoSyncUnit: AutoSyncUnit;
  /** Последняя неудачная синхронизация: шаг, код ответа, версия, сколько
   *  подряд. Не стирается удачей — по `at` и `lastSyncAt` видно, прошла ли. */
  pullFailure: SyncFailure | null;
  /** Последняя неудачная отправка правок. */
  pushFailure: SyncFailure | null;
  /** Как подключён токен; null — подключён до того, как это стали запоминать. */
  loginMethod: LoginMethod | null;

  hydrate: () => Promise<void>;
  saveToken: (token: string) => Promise<void>;
  /** Проверить токен и сохранить. При живом подключении — только токен того
   *  же аккаунта: так токен заменяется без потери кэша и очереди правок. */
  validateAndSaveToken: (token: string, method?: LoginMethod) => Promise<boolean>;
  removeToken: () => Promise<void>;
  /**
   * Synchronise with Zenmoney. By default uses the last `serverTimestamp`
   * for an incremental diff; pass `{force: true}` to drop the local cache
   * and re-pull everything (useful after suspected corruption / renames /
   * for support).
   */
  sync: (opts?: {
    force?: boolean;
    /**
     * Не отправлять вслед правки в режиме «При синхронизации». Для служебных
     * синхронизаций (перенос настроек): человек её не запускал, и уносить
     * заодно его неотправленные правки было бы неожиданно.
     */
    skipPush?: boolean;
    /** Пользователь сам нажал «Синхронизировать». */
    notifyPush?: boolean;
  }) => Promise<SyncResult>;

  /** Persist the push mode + recompute `pushEnabled` derived flag. */
  setPushMode: (mode: PushMode) => Promise<void>;
  setSnapshotPolicy: (policy: SnapshotPolicy) => Promise<void>;
  /**
   * Push all currently-pending local edits (`useEditsStore.edits`) to
   * Zenmoney via `POST /v8/diff/`. Side effects:
   *   • takes a fresh cloud snapshot first (Phase 0 safety net);
   *   • merges the server response into local cache + re-runs the
   *     forward mapper so the UI sees the canonical post-push state;
   *   • clears successfully-pushed entries from the local overlay
   *     (the edit is now part of cloud truth, no need to apply it again).
   *
   * Returns `PushResult` describing how many went through and what was
   * skipped (with reasons). Throws on transport / auth errors so the
   * caller can surface an inline message.
   */
  pushPendingEdits: () => Promise<PushResult>;

  /** Persist the auto-sync settings. Enable/disable + interval. */
  setAutoSync: (
    enabled: boolean,
    value: number,
    unit: AutoSyncUnit
  ) => Promise<void>;
  /** Wake-up tick from the App-level poller. Returns true if a sync
   *  fired (so logs can attribute it as auto), false otherwise.
   *  Bails out fast when disabled / no token / sync already in flight. */
  runAutoSyncIfDue: () => Promise<boolean>;
}

/**
 * Конец удачной синхронизации — общий для полного пути и раннего выхода
 * (ответ пустой): отметить время, сбросить серию ошибок, записать журнал и,
 * в режиме «При синхронизации», отправить накопившиеся правки.
 */
async function finishSync(a: {
  diff: ZenDiffResponse;
  cache: Pick<ZenCache, "transactions">;
  isFull: boolean;
  /** Сколько операций всего — для журнала и итога. */
  total: number;
  skipPush: boolean;
  notifyPush?: boolean;
  startedAt: number;
  /** Сдвигать ли метку сервера. При пустом ответе — нет: кэш с ней не менялся. */
  advanceStamp: boolean;
  /** Метка кэша, из которого лента теперь собрана целиком (`FEED_STAMP_KEY`). */
  feedStamp?: number;
}): Promise<SyncResult> {
  const { diff, isFull } = a;
  const get = useZenmoneyStore.getState;
  const now = new Date().toISOString();
  if (a.advanceStamp) await db.saveJSON(TIMESTAMP_KEY, diff.serverTimestamp);
  if (a.feedStamp !== undefined) await db.saveJSON(FEED_STAMP_KEY, a.feedStamp);
  await db.saveJSON(LAST_SYNC_KEY, now);
  // Прошла — серия ошибок закончилась: автоповтор снова по расписанию.
  // Саму запись оставляем — по времени видно, что она уже в прошлом.
  const prevFailure = get().pullFailure;
  const pullFailure = settleFailure(prevFailure);
  if (pullFailure !== prevFailure) await db.saveJSON(PULL_FAILURE_KEY, pullFailure);
  await settlePushFailureIfQueueEmpty(a.cache);
  useZenmoneyStore.setState({
    ...(a.advanceStamp ? { serverTimestamp: diff.serverTimestamp } : {}),
    lastSyncAt: now,
    status: "ok",
    error: null,
    pullFailure,
  });
  // Log the result. Full vs incremental + non-zero deltas drive
  // the human-readable summary in the log row.
  const { changed: deltaTx, deleted: deltaDel, deletedTransactions } = syncCounts(diff);
  const other = !isFull && !deltaTx && !deltaDel && !isEmptyDiff(diff);
  // Сколько операций всего — в своём столбце журнала («Всего операций»),
  // в описании его не повторяем.
  // В этом режиме проверка при загрузке может остановить всю отправку.
  // Тогда отдельной записи об отправке не будет, даже при повторной сверке.
  const sendOnSync = get().pushMode === "on-sync" && !a.skipPush;
  const { edits, bases } = useEditsStore.getState();
  const held = sendOnSync ? pendingConflictIds(edits, bases, useDeletedStore.getState().conflicts) : [];
  const summary = syncSummary(isFull, deltaTx, deltaDel, formatNum, held.length, other);
  await useSyncLogStore.getState().append({
    kind: "pull",
    status: held.length ? "partial" : "ok",
    title: isFull ? "Полная синхронизация" : "Синхронизация",
    summary,
    details: {
      ...(held.length && { skipped: held.map(id => ({ id, reason: CONFLICT_REASON })) }),
      counts: {
        transactions: deltaTx,
        deletions: deltaDel,
        total: a.total,
      },
    },
    durationMs: Date.now() - a.startedAt,
  });
  // "on-sync" push mode: piggy-back outgoing edits on every sync.
  // Fire-and-forget — the push has its own status / log entry, and
  // we don't want a failed push to taint the sync's return value.
  // Guarded by there being anything to send (edits, deletions OR
  // locally-created drafts) so the common "nothing changed locally"
  // case stays a no-op.
  const pendingPush = get().pushMode === "on-sync" && !a.skipPush && hasPendingPush(a.cache);
  if (pendingPush) {
    // После синхронизации, а не внутри неё: отправка встаёт в ту же
    // очередь (lib/zenLock) и ждёт, пока этот шаг закончится.
    // Висит плашка с «Отменить» — ждём её, как в «Авто»: отменённое не
    // должно успеть уйти в облако (см. lib/pushHold).
    const firePush = () => {
      const live = get();
      const gate = pushGate({
        want: "on-sync",
        mode: live.pushMode,
        holdLeft: pushHoldLeft(),
        pushStatus: live.pushStatus,
        pending: hasPendingPush(),
      });
      if (gate.action === "wait") {
        setTimeout(firePush, gate.ms);
        return;
      }
      if (gate.action === "drop") return;
      void pushInBackground(a.notifyPush && !held.length);
    };
    queueMicrotask(firePush);
  }
  return {
    count: a.total,
    pendingPush,
    ...(held.length && { conflicts: held.length }),
    full: isFull,
    delta: {
      transactions: deltaTx,
      accounts: diff.account?.length || 0,
      tags: diff.tag?.length || 0,
      other,
      deletions: deltaDel,
      deletedTransactions,
    },
  };
}

function queuePull<T>(
  get: () => ZenmoneyState,
  set: (state: Partial<ZenmoneyState>) => void,
  pull: () => Promise<T>
): Promise<T> {
  // Очередь может ждать отправку правок или синхронизацию в другой вкладке.
  if (!isSyncBusy(get().status)) set({ status: "queued", error: null });
  return zenExclusive(pull);
}

export const useZenmoneyStore = create<ZenmoneyState>((set, get) => ({
  token: null,
  serverTimestamp: 0,
  lastSyncAt: null,
  status: "idle",
  error: null,
  loaded: false,
  pushMode: PUSH_MODE_DEFAULT,
  autoLinkCounterparties: false,
  pushEnabled: false,
  lastPushAt: null,
  pushStatus: "idle",
  pushError: null,
  lastPushResult: null,
  snapshotPolicy: SNAPSHOT_POLICY_DEFAULT,
  autoSyncEnabled: false,
  autoSyncValue: AUTO_SYNC_VALUE_DEFAULT,
  autoSyncUnit: AUTO_SYNC_UNIT_DEFAULT,
  pullFailure: null,
  pushFailure: null,
  pendingIssues: {},
  loginMethod: null,

  hydrate: async () => {
    const [
      token,
      ts,
      last,
      pushEnabled,
      pushMode,
      autoLinkCounterparties,
      lastPushAt,
      snapshotPolicy,
      autoSyncEnabled,
      autoSyncValue,
      autoSyncUnit,
      pullFailure,
      pushFailure,
      pendingIssues,
      loginMethod,
    ] = await Promise.all([
      db.loadJSON<string>(TOKEN_KEY),
      db.loadJSON<number>(TIMESTAMP_KEY),
      db.loadJSON<string>(LAST_SYNC_KEY),
      db.loadJSON<boolean>(PUSH_ENABLED_KEY),
      db.loadJSON<PushMode>(PUSH_MODE_KEY),
      db.loadJSON<boolean>(AUTO_LINK_KEY),
      db.loadJSON<string>(LAST_PUSH_KEY),
      db.loadJSON<SnapshotPolicy>(SNAPSHOT_POLICY_KEY),
      db.loadJSON<boolean>(AUTO_SYNC_ENABLED_KEY),
      db.loadJSON<number>(AUTO_SYNC_VALUE_KEY),
      db.loadJSON<AutoSyncUnit>(AUTO_SYNC_UNIT_KEY),
      db.loadJSON<SyncFailure>(PULL_FAILURE_KEY),
      db.loadJSON<SyncFailure>(PUSH_FAILURE_KEY),
      db.loadJSON<Record<string, PendingIssue>>(ISSUES_KEY),
      db.loadJSON<LoginMethod>(LOGIN_METHOD_KEY),
    ]);
    // Migration: callers from the boolean-toggle era stored
    // `pushEnabled: true` without a mode. Treat that as "manual" so
    // their behaviour is unchanged after the upgrade.
    const resolvedMode: PushMode =
      pushMode || (pushEnabled === true ? "manual" : PUSH_MODE_DEFAULT);
    set({
      token: token || null,
      serverTimestamp: ts || 0,
      lastSyncAt: last || null,
      pushMode: resolvedMode,
      autoLinkCounterparties: autoLinkCounterparties === true,
      pushEnabled: resolvedMode !== "off",
      lastPushAt: lastPushAt || null,
      snapshotPolicy: snapshotPolicy || SNAPSHOT_POLICY_DEFAULT,
      autoSyncEnabled: autoSyncEnabled === true,
      autoSyncValue:
        typeof autoSyncValue === "number" && autoSyncValue > 0
          ? autoSyncValue
          : AUTO_SYNC_VALUE_DEFAULT,
      autoSyncUnit: autoSyncUnit || AUTO_SYNC_UNIT_DEFAULT,
      pullFailure: pullFailure ?? null,
      pushFailure: pushFailure ?? null,
      pendingIssues: pendingIssues ?? {},
      loginMethod: loginMethod ?? null,
      loaded: true,
    });

    // Счета разбираем сразу, а не когда их впервые спросят с экрана. Читаются
    // они из того же хранилища, что и операции, и запуск здесь означает, что к
    // первой отрисовке ответ обычно уже есть — страница рисуется с остатками
    // сразу, без второго кадра «сначала по операциям, потом по кэшу».
    void getLiveAccountsFromCache().catch(() => {});
    // День начала месяца при подключённом Дзен-мани — его собственный: берём
    // из кэша сразу, не дожидаясь синхронизации.
    if (token) {
      void getZenCache()
        .then((c) => useReportPeriodStore.getState().adoptZenDay(c?.user?.[0]?.monthStartDay))
        .catch(() => {});
    }
  },

  saveToken: async (token) => {
    const trimmed = token.trim();
    await db.saveJSON(TOKEN_KEY, trimmed);
    set({ token: trimmed, error: null });
  },

  validateAndSaveToken: async (token, method = "token") => {
    const trimmed = token.trim();
    if (!trimmed) {
      set({ error: "Введите токен" });
      return false;
    }
    set({ status: "checking", error: null });
    try {
      const userIds = await fetchTokenUserIds(trimmed);
      if (userIds === null) {
        set({
          status: "error",
          error: "Дзен-мани отклонил токен. Проверьте его или получите новый.",
        });
        return false;
      }
      // Замена токена при живом подключении (старый перестал приниматься):
      // кэш, очередь правок и правила адресованы ТОМУ аккаунту. Токен другого
      // аккаунта увёз бы их туда — такой не принимаем, переход на другой
      // аккаунт — через «Отключить» или отдельный аккаунт в панели.
      // Сравниваем множества: у семейного аккаунта несколько пользователей, и
      // токен любого из них — тот же аккаунт.
      const cachedIds = new Set(((await loadZenCache())?.user ?? []).map((u) => u.id));
      if (cachedIds.size > 0 && userIds.length > 0 && !userIds.some((id) => cachedIds.has(id))) {
        set({
          status: "error",
          error:
            "Это токен другого аккаунта. Добавьте его в отдельный профиль.",
        });
        return false;
      }
      await db.saveJSON(TOKEN_KEY, trimmed);
      await db.saveJSON(LOGIN_METHOD_KEY, method);
      // Токен снова принят — прежняя ошибка «401» больше не про него.
      const { pullFailure, pushFailure } = get();
      const clear401 = (f: SyncFailure | null) => (f?.status === 401 ? null : f);
      if (pullFailure?.status === 401) await db.saveJSON(PULL_FAILURE_KEY, null);
      if (pushFailure?.status === 401) await db.saveJSON(PUSH_FAILURE_KEY, null);
      set({
        token: trimmed,
        loginMethod: method,
        status: "idle",
        error: null,
        pullFailure: clear401(pullFailure),
        pushFailure: clear401(pushFailure),
      });
      return true;
    } catch (e) {
      const failure = describeFailure(e, { kind: "pull", stage: "request", streak: 1, version: __APP_VERSION__ });
      set({
        status: "error",
        error: `Не удалось проверить токен. ${failureNotice(failure)}`,
      });
      return false;
    }
  },

  removeToken: async () => {
    await db.saveJSON(TOKEN_KEY, null);
    // Без Дзен-мани снова действует свой день начала месяца.
    useReportPeriodStore.getState().adoptZenDay(null);
    await db.saveJSON(TIMESTAMP_KEY, 0);
    await db.saveJSON(FEED_STAMP_KEY, null);
    await db.saveJSON(LAST_SYNC_KEY, null);
    await clearZenCache();
    await useCategoryMetaStore.getState().clear();
    // Очередь неотправленных правок умирает вместе с подключением: она
    // адресована идентификаторам ТОГО аккаунта, а кэш, по которому эти
    // идентификаторы разрешаются, только что стёрт. Оставить её — значит
    // показывать счётчик изменений, которые невозможно применить, и рисковать
    // тем, что они уедут в другой аккаунт после переподключения.
    await Promise.all([
      db.saveJSON(ISSUES_KEY, {}),
      db.saveJSON(AUTO_LINK_KEY, false),
      useEditsStore.getState().clearAll(),
      useDeletedStore.getState().clearAll(),
      useDeletedPayloadsStore.getState().clearAll(),
      useDraftsStore.getState().clearAll(),
      useTagEditsStore.getState().clearAll(),
      useAccountEditsStore.getState().clearAll(),
      useNewCategoriesStore.getState().clear(),
      useTagDeletionsStore.getState().clearAll(),
      usePlannedDeletionsStore.getState().clearAll(),
      usePlanActionsStore.getState().clearAll(),
      useCounterpartyEditsStore.getState().clearAll(),
      useBudgetEditsStore.getState().clearAll(),
    ]);
    set({
      token: null,
      autoLinkCounterparties: false,
      pendingIssues: {},
      serverTimestamp: 0,
      lastSyncAt: null,
      status: "idle",
      error: null,
    });
  },

  // Синхронизация и отправка — по очереди, см. lib/zenLock.
  sync: (opts = {}) => queuePull(get, set, async () => {
    const token = get().token;
    if (!token) {
      set({ status: "error", error: "Сначала подключите Дзен-мани на вкладке «Данные»" });
      throw new Error("no token");
    }
    set({ status: "syncing", error: null });
    const startedAt = Date.now();
    // На каком шаге синхронизация — чтобы при сбое сказать, где упало.
    let stage: SyncStage = "request";
    try {
      // Incremental by default. `force: true` (or no cache yet) → full sync
      // by sending serverTimestamp=0. The merged cache is then re-mapped
      // in full so renames/deletions propagate everywhere.
      const baseline = await loadZenCache();
      const prevCache = opts.force ? null : baseline;
      // Залежавшиеся снимки возвращённых операций — до свежих данных облака
      // (см. `pruneSpentSnapshots`).
      await pruneSpentSnapshots(baseline);
      const fromTs = prevCache?.serverTimestamp || 0;
      // Что дозапросить явно. При инкрементальной синхронизации это разовые
      // до-качивания по версии схемы; при полной (кэша нет) — весь список
      // сразу: `serverTimestamp = 0` возвращает операции и счета, но НЕ
      // исполненные операции планов, справочник банков и сами планы.
      const backfill = forceFetchFor(prevCache);
      const diff = await fetchDiff(
        token,
        fromTs,
        undefined,
        backfill.length > 0 ? backfill : undefined
      );
      // Перезабор планов — полный список, а не добавка: только так из кэша
      // уходят операции удалённых планов, о которых Дзен-мани сообщил
      // удалением самого плана, а не каждой операции (issue #71).
      // Состав планов поменялся — список их операций берём целиком и заменяем
      // им наш: только так уходит старая дата перенесённой операции, о которой
      // сервер в diff не сообщает (issue #99). Второй запрос идёт от новой
      // метки времени, поэтому остального почти не несёт. Упадёт — упадёт вся
      // синхронизация, и следующая повторит оба шага с прежней метки.
      // Ничего не пришло — кэш, лента, калибровка и бюджеты остаются как
      // есть: на большом аккаунте полный путь занимает секунды. Метку сервера
      // тоже не двигаем — следующий запрос с прежней вернёт то же самое, а
      // справочники не перечитают кэш впустую.
      // Rebuild a map saved by an older version even when there is no new data,
      // otherwise archived categories would stay without icons.
      const metaStore = useCategoryMetaStore.getState();
      if (!metaStore.loaded) await metaStore.hydrate();
      const metaOutdated =
        !!prevCache && categoryMetaOutdated(useCategoryMetaStore.getState().meta, prevCache.tags);
      const reuseCache = prevCache && !metaOutdated && canSkipEmptySync({
        hasCache: true,
        backfill: backfill.length,
        diffEmpty: isEmptyDiff(diff),
        haveTransactions: useDataStore.getState().transactionsRaw.length > 0,
        feedCurrent: (await db.loadJSON<number>(FEED_STAMP_KEY)) === prevCache.serverTimestamp,
      });
      stage = "plans";
      const beforeCloud = reuseCache ? prevCache : await applyDiffWithPlans(prevCache, diff, fetchPlansFrom(token), {
        replaceMarkers: backfill.includes("reminderMarker"),
      });
      // Даже при пустом ответе могли отправиться настройки. Сохраняем результат
      // этого шага, иначе повторная отправка со старым кэшем создаст дубли.
      stage = "cloud";
      const nextCache = await useCloudSettingsStore.getState().step({
        token,
        cache: beforeCloud,
        deletions: diff.deletion ?? [],
      });
      if (reuseCache && nextCache === prevCache) {
        stage = "finish";
        return await finishSync({
          diff,
          cache: prevCache,
          isFull: false,
          total: useDataStore.getState().transactionsRaw.length,
          skipPush: !!opts.skipPush,
          notifyPush: opts.notifyPush,
          startedAt,
          advanceStamp: false,
        });
      }
      stage = "save";
      await saveZenCache(nextCache);
      stage = "apply";
      useReportPeriodStore.getState().adoptZenDay(nextCache.user?.[0]?.monthStartDay);
      // Правила — вслед за справочниками: переименованная категория, счёт или
      // контрагент подтягивается в правила по id.
      await useCategoryRulesStore.getState().reconcileRefs(refDictionaryFromCache(nextCache));
      const mapped = mapZenmoneyDiff(cacheToDiffResponse(nextCache));
      const isFull = fromTs === 0;
      if (isFull) await settleConfirmedQueue(nextCache);

      // Push transactions + rates into the main data store. setTransactions
      // already runs category rules and recomputes amountBase.
      const meta: ImportMeta = {
        importedAt: new Date().toISOString(),
        fileName: `Дзен-мани API · ${mapped.accountsActive} ${pluralRu(mapped.accountsActive, ["счёт", "счёта", "счетов"])} · ${mapped.tagsTotal} ${pluralRu(mapped.tagsTotal, ["категория", "категории", "категорий"])}`,
        totalRows: nextCache.transactions.length,
        parsed: mapped.transactions.length,
        skipped: nextCache.transactions.length - mapped.transactions.length,
        source: "api",
      };
      // Per-category meta (colour / icon / picture) for UI dots, treemap, etc.
      // Keep any not-yet-pushed «обязательная» edits visible across the re-map.
      overlayTagEdits(
        mapped.categoryMeta,
        await loadTagEdits(),
        nextCache.tags
      );
      await useCategoryMetaStore.getState().setAll(mapped.categoryMeta);

      // Persist the rates that came with the diff so the next session boots
      // with up-to-date Zenmoney rates.
      await db.saveRates(mapped.rates);
      // Update store rates as well so re-aggregation uses fresh numbers.
      useDataStore.setState({ rates: mapped.rates });
      // Сохраняем исчезнувшие оригиналы до замены ленты на диске.
      const missing = missingEdits(nextCache.transactions);
      if (missing.size) await useEditsStore.getState().compareWithServer(() => undefined, false, missing);
      await useDeletedStore.getState().compareWithCloud(nextCache.transactions, await loadDeletedPayloads());
      await useDataStore.getState().setTransactions(mapped.transactions, meta, async () => {
        const queue = useEditsStore.getState();
        if (!Object.keys(queue.edits).length) return;
        const rows = new Map(mapped.transactions.map(t => [t.id, t]));
        await queue.compareWithServer(id => rows.get(id), true);
      });
      await linkNewCounterparties(baseline, nextCache);

      // Auto-calibration: the API exposes current real balance per account,
      // which CSV lacks. Anchor the "Совокупный баланс" chart/KPIs to the real
      // total (respecting the global "include off-balance" setting). Overwrites
      // any existing calibration since the API value is authoritative.
      stage = "calibrate";
      await recalcBalanceCalibration();

      // Имена статей бюджета — вслед за справочником. БЕЗУСЛОВНО, до и вне
      // блока планов: переименованная категория может не иметь плана вовсе, и
      // тогда синхронизация планов до её строки не доходит — та остаётся со
      // старым именем и висит в отчётах призраком с нулевым фактом (#77).
      stage = "budgets";
      if (nextCache.tags && nextCache.tags.length > 0) {
        const bs = useBudgetsStore.getState();
        if (!bs.loaded) await bs.hydrate();
        await useBudgetsStore.getState().adoptTags(nextCache.tags);
      }

      // Mirror Zenmoney «Планы»/budgets into local budget lines on EVERY sync
      // (not just full) so a plan changed in Дзен shows up here automatically —
      // the incremental diff carries changed budgets too. importFromZen does a
      // three-way merge: new tags are created, unchanged cells adopt Zen's
      // value, and cells the user edited locally but hasn't pushed (tracked in
      // `budgetEdits`) are preserved — see importFromZen for the rationale.
      await mirrorZenPlans(nextCache);

      stage = "finish";
      return await finishSync({
        diff,
        cache: nextCache,
        isFull,
        total: mapped.transactions.length,
        skipPush: !!opts.skipPush,
        notifyPush: opts.notifyPush,
        startedAt,
        advanceStamp: true,
        feedStamp: nextCache.serverTimestamp,
      });
    } catch (e) {
      const prev = get().pullFailure;
      const failure = describeFailure(e, {
        kind: "pull",
        stage,
        streak: (prev?.streak ?? 0) + 1,
        version: __APP_VERSION__,
      });
      logFailure(failure);
      const msg = friendlyFailure(failure);
      set({ status: "error", error: failureNotice(failure), pullFailure: failure });
      void db.saveJSON(PULL_FAILURE_KEY, failure).catch(() => {});
      await useSyncLogStore.getState().append({
        kind: "pull",
        status: "error",
        title: opts.force ? "Полная синхронизация" : "Синхронизация",
        summary: explainFailure(failure).reason,
        error: `${msg}\n${failureImpact(failure)}\n${failureDetails(failure)}`,
        durationMs: Date.now() - startedAt,
      });
      throw e;
    }
  }),

  setAutoLinkCounterparties: async (enabled) => {
    await db.saveJSON(AUTO_LINK_KEY, enabled);
    set({ autoLinkCounterparties: enabled });
  },

  setPushMode: async (mode) => {
    // Persist both the new mode key AND the legacy boolean so older
    // builds (or a downgrade) still see push as on/off correctly.
    await Promise.all([
      db.saveJSON(PUSH_MODE_KEY, mode),
      db.saveJSON(PUSH_ENABLED_KEY, mode !== "off"),
    ]);
    set({ pushMode: mode, pushEnabled: mode !== "off", pushError: null });
    // Switching to «auto» must flush whatever was queued while push was off or
    // manual. The auto-push debounce (App.tsx) only fires on a NEW edit, so
    // without this the backlog would sit until the next change — exactly the
    // «внёс правку при выключенном Push, включил Авто, ничего не ушло» case.
    // (manual → user pushes by hand; on-sync → flushes on the next sync.)
    if (mode === "auto") {
      const s = get();
      if (s.token && s.pushStatus !== "syncing" && hasPendingPush()) {
        void pushInBackground();
      }
    }
  },

  setSnapshotPolicy: async (policy) => {
    await db.saveJSON(SNAPSHOT_POLICY_KEY, policy);
    set({ snapshotPolicy: policy });
  },

  pushPendingEdits: () => zenExclusive(async () => {
    const { token, pushEnabled } = get();
    if (!token) {
      const msg = "Сначала подключите Дзен-мани на вкладке «Данные»";
      set({ pushStatus: "error", pushError: msg });
      throw new Error(msg);
    }
    if (!pushEnabled) {
      const msg = "Включите отправку правок в настройках на вкладке «Данные».";
      set({ pushStatus: "error", pushError: msg });
      throw new Error(msg);
    }
    set({ pushStatus: "syncing", pushError: null });
    const pushStartedAt = Date.now();
    const pushLogId = crypto.randomUUID();
    let stage: SyncStage = "push-prepare";
    const confirmedTxs = new Set<string>();
    let alreadySent = 0;
    let saveIssues: (() => Promise<void>) | undefined;
    try {
      // 1) Phase 0 safety net — snapshot what's in cloud right before
      //    we touch anything. Frequency depends on `snapshotPolicy`:
      //      • "always" → every push (slow but bulletproof; debug-mode)
      //      • "daily"  → only if no snapshot in the last 24h
      //      • "never"  → user opted out; they take manual snapshots
      //    If push misbehaves, the most recent snapshot is the rollback
      //    source of truth.
      let snapshotId: string | null = null;
      const policy = get().snapshotPolicy;
      let shouldSnapshot = false;
      if (policy === "always") {
        shouldSnapshot = true;
      } else if (policy === "daily") {
        const idx = await loadSnapshotIndex();
        const newest = idx[0]; // sorted newest first by loadSnapshotIndex
        shouldSnapshot =
          !newest || Date.now() - newest.createdAt >= DAILY_WINDOW_MS;
        // Surface the most-recent snapshot id even when we skipped
        // taking a new one — the UI can show "snapshot already exists"
        // rather than blank.
        if (!shouldSnapshot && newest) snapshotId = newest.id;
      }
      if (shouldSnapshot) {
        try {
          const snap = await takeSnapshot(token);
          snapshotId = snap.id;
        } catch (e) {
          // Snapshot failure shouldn't strand the user — log to console
          // but proceed with the push. The risk is bounded: Phase 1 only
          // updates existing transactions and we have the recent cache.
          console.warn("Pre-push snapshot failed:", e);
        }
      }

      // 2) Build push items from the current overlay.
      let cache = await loadZenCache();
      if (!cache) {
        const msg = "Данных из Дзен-мани ещё нет. Запустите синхронизацию.";
        set({ pushStatus: "error", pushError: msg });
        throw new Error(msg);
      }
      // Снимки возвращённых операций, которым возвращаться незачем, — убираем
      // до свежих данных облака (см. `pruneSpentSnapshots`).
      await pruneSpentSnapshots(cache);
      const baseline = cache;

      // Сверяем локальные поля со свежей версией даже при пустом diff:
      // предыдущая попытка уже могла обновить кэш, оставив конфликт в очереди.
      let verified = false;
      // Изменение существующей даты может отсутствовать в обычном diff.
      const directoryBeforeSync = await loadCounterpartyEdits();
      const checkDirectory = directoryBeforeSync.deleted.length > 0 || Object.keys(directoryBeforeSync.merges).length > 0;
      let plansVerified = true;
      const readPlans = async (from: number) => {
        try {
          return await fetchPlansFrom(token)(from);
        } catch (error) {
          // applyDiffWithPlans сохраняет частичный ответ при rewindOnError.
          // Для удаления контрагента таких данных недостаточно.
          plansVerified = false;
          throw error;
        }
      };
      try {
        // Изменение на втором устройстве могло попасть в ту же секунду.
        const removals = localRemovals();
        const overlap = checkDirectory || Object.keys(useEditsStore.getState().edits).length || removals.length ? 1 : 0;
        const from = Math.max(0, cache.serverTimestamp - overlap);
        const fresh = await retryTransient(() => fetchDiff(token, from, undefined,
          checkDirectory ? ["reminder", "reminderMarker"] : undefined));
        // adopt fresh cloud truth — с дозапросом дат, если менялись планы (#127)
        cache = await applyDiffWithPlans(cache, fresh, readPlans, {
          replaceMarkers: checkDirectory && Array.isArray(fresh.reminderMarker),
          rewindOnError: true,
        });
        // Два одновременных запроса могут прочитать один и тот же оригинал.
        // Даём правке приоритет на одну секунду (точность серверных меток).
        // Перечитываем с перекрытием ДО сборки всего пакета: в нём могут
        // быть и правки других операций. Пауза одна на всю пачку удалений.
        if (removals.some(t => !useDeletedStore.getState().conflicts[t.id])) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          const since = Math.max(0, cache.serverTimestamp - 1);
          const latest = await retryTransient(() => fetchDiff(token, since));
          cache = await applyDiffWithPlans(cache, latest, readPlans, { rewindOnError: true });
        }
        await saveZenCache(cache);
        set({ serverTimestamp: cache.serverTimestamp });
        await db.saveJSON(TIMESTAMP_KEY, cache.serverTimestamp);
        verified = plansVerified;
      } catch (error) {
        if (Object.keys(useEditsStore.getState().edits).length || localRemovals().length) throw error;
      }

      // Контрагенты нужны ДО сборки операций: заведённый локально контрагент
      // отправляется первым, и операция должна ссылаться на его id, а не
      // падать обратно в свободный текст.
      // Во время сверки пользователь мог снять правку с очереди.
      const queue = useEditsStore.getState();
      if (!verified && (Object.keys(queue.edits).length || localRemovals().length)) throw new Error("Не удалось сверить операции с Дзен-мани.");
      const previousRemovals = useDeletedStore.getState().conflicts;
      const snapshots = await loadDeletedPayloads();
      if (verified) await useDeletedStore.getState().compareWithCloud(cache.transactions, snapshots);
      const removalConflicts = useDeletedStore.getState().conflicts;
      const changedRows = cache.transactions.filter(t => t.id in queue.edits);
      const cloud = new Map(changedRows.length
        ? mapZenmoneyDiff({ ...cacheToDiffResponse(cache), transaction: changedRows }).transactions.map(t => [t.id, t])
        : []);
      const { edits, bases } = await queue.compareWithServer(id => cloud.get(id), false, missingEdits(cache.transactions));
      const queuedDirectory = await loadCounterpartyEdits();
      const planActions = await loadPlanActions();
      // За время ожидания мог появиться план. Исключаем весь перенос до
      // построения операций. У очистки пустых записей своя отмена ниже.
      const plannedQueue = Object.values(await loadPlannedDeletions());
      const protectedIds = plannedCounterparties(cache, planActions);
      const approved = queuedDirectory.mergePlans ?? {};
      const currentRefs = planRefs(cache, new Set(Object.keys(queuedDirectory.merges)));
      const pendingPlans = pendingPlanSources(cache, planActions, plannedQueue.map(p => p.id), approved);
      const verifyPlans = planVerifier(cache, new Map(Object.entries(queuedDirectory.merges)));
      const directorySkips: {id: string; reason: string}[] = [];
      const mergeTargets = new Set(Object.values(queuedDirectory.merges));
      const merchantNames = new Map(cache.merchants.map(m => [m.id, m.title]));
      const cpEdits = {
        ...queuedDirectory,
        deleted: queuedDirectory.deleted.filter(id => {
          if (Object.hasOwn(queuedDirectory.cleanup, id) || !protectedIds.has(id)) return true;
          directorySkips.push({id, reason: PLAN_BLOCK});
          return false;
        }),
        merges: Object.fromEntries(Object.entries(queuedDirectory.merges).filter(([id, target]) => {
          // Без сверки нельзя судить об изменении планов. Причину отложенного
          // объединения добавляем ниже вместе с остальными правками справочника.
          if (!verified) return false;
          const refs = approved[id];
          const live = currentRefs[id];
          const pending = pendingPlans.has(id);
          if (!pending && (!refs || verifyPlans(refs, target, id)) &&
              (!live || (refs && live.rules.every(key => refs.rules.includes(key)) &&
                live.dates.every(([key]) => refs.dates.some(([k]) => k === key))))) return true;
          directorySkips.push({id, reason: pending ? PLAN_PENDING : PLAN_CHANGED});
          return false;
        })),
      };
      // Одноимённый источник освободит имя только при переносе. Если его
      // заблокировал план, оставляем в очереди и остальные переносы в эту цель.
      const blockedCreations = new Map<string, string>();
      const proposed = new Map<string, string>();
      for (const { id, title } of queuedDirectory.created) {
        if (merchantNames.has(id)) {
          // После потери ответа повторный upsert затёр бы чужое переименование.
          if (merchantNames.get(id) !== title.trim()) {
            blockedCreations.set(id, "Название созданного контрагента изменилось в Дзен-мани. Проверьте запись перед повторной отправкой.");
          }
        } else if (verified) {
          proposed.set(dupKey(title), id);
        }
      }
      if (proposed.size) for (const m of cache.merchants) {
        const target = proposed.get(dupKey(queuedDirectory.renames[m.id] ?? m.title));
        if (target && cpEdits.merges[m.id] !== target) {
          blockedCreations.set(target, "Контрагент с таким названием уже есть. Проверьте новую запись и выберите получателя объединения заново.");
        }
      }
      for (const [id, target] of Object.entries(cpEdits.merges)) {
        const reason = blockedCreations.get(target);
        if (!reason) continue;
        directorySkips.push({id, reason});
        delete cpEdits.merges[id];
      }
      for (const [id, reason] of blockedCreations) {
        if (!mergeTargets.has(id)) directorySkips.push({id, reason});
      }
      const satisfied = verified ? confirmedDirectoryChanges(cache, cpEdits) : undefined;
      const draftsSent = await loadDrafts();
      const previous = get().pendingIssues;
      const issues: Record<string, PendingIssue> = {};
      const version = (id: string) => pendingVersion(draftsSent[id], edits[id]);
      const held: PushResult["skipped"] = [];
      const available = (id: string, tx: ZenTransaction) => {
        const old = previous[id];
        const oversized = oversizedTransaction(tx);
        if (!oversized && !(old?.rejected && old.version === version(id))) return true;
        const reason = oversized ? "Размер запроса для этой операции превышает лимит панели в 250 КБ." : old.reason;
        issues[id] = { reason, version: version(id), rejected: true };
        held.push({ id, reason, code: old?.version === version(id) ? "held" : "transaction" });
        return false;
      };
      saveIssues = async () => {
        if (sameEntry(previous, issues)) return;
        set({ pendingIssues: issues });
        await db.saveJSON(ISSUES_KEY, issues).catch(() => {});
      };
      // Новые контрагенты собираются ДО операций: операция может ссылаться на
      // запись, которой в кэше ещё нет, и проверка черновиков обязана знать её
      // id — иначе она придержала бы законную операцию.
      const cpStamp = Math.floor(Date.now() / 1000);
      // Номер пользователя берём откуда угодно из кэша: у пустого справочника
      // контрагентов и тегов он всё равно есть у счетов и у самого профиля.
      // Раньше при пустых merchants и tags запись справочника молча не
      // собиралась, и операция уезжала со ссылкой в никуда.
      const cpUser =
        cache.merchants[0]?.user ??
        cache.tags[0]?.user ??
        cache.accounts[0]?.user ??
        cache.user[0]?.id;
      const existing = new Set(satisfied?.createdIds);
      // Новая цель нужна, только если хотя бы один источник остался после
      // сверки. Обычные создания и другие группы отправляются независимо.
      const readyTargets = new Set(Object.entries(cpEdits.merges)
        .filter(([id]) => merchantNames.has(id)).map(([, target]) => target));
      const cpNew =
        cpEdits.created.length > 0 && cpUser != null
          ? buildNewMerchantsPush(cpEdits.created.filter(m =>
              !blockedCreations.has(m.id) && !merchantNames.has(m.id) && (!mergeTargets.has(m.id) || readyTargets.has(m.id))), cpUser, cpStamp)
          : [];
      const newIds = new Set(cpNew.map(m => m.id));
      const waiting = cpEdits.created.filter(m => !newIds.has(m.id) && !existing.has(m.id));
      const deferred = new Set(waiting.map(m => m.id));
      const deferredNames = new Set(waiting.map(m => m.title.trim()));
      const built = buildPushItems(
        edits,
        cache,
        Math.floor(Date.now() / 1000),
        undefined,
        cpEdits.created,
        cpEdits.renames,
        { bases, deleted: cpEdits.deleted, merges: cpEdits.merges, deferredNames, deferredIds: deferred }
      );
      const deletedIds = useDeletedStore.getState().deletedIds;
      const deletedSet = new Set(deletedIds);
      const { confirmed: recoveredEdits, pending, conflicts } = reconcilePendingEdits(
        built, bases, verified ? cache : undefined, deletedSet, draftsSent
      );
      const conflictSkips: PushResult["skipped"] = [
        ...[...conflicts].filter(id => !queue.bases[id]?.conflict),
        ...Object.keys(removalConflicts).filter(id => !previousRemovals[id]),
      ].map(id => ({
        id, reason: CONFLICT_REASON, code: "transaction",
      }));
      const toPush = pending.filter(i => available(i.id, i.zen));
      // Time-of-day edits push as delete-old + create-new-id (Zenmoney ignores
      // a changed `created` on an existing row — verified live; same trick as
      // buildResurrections). Guard against cloud-conflicts and local deletions
      // exactly like toPush.
      const recreates = built.recreates.filter(
        (r) => !conflicts.has(r.oldId) && !deletedSet.has(r.oldId) && available(r.oldId, r.tx)
      );
      const skipped: PushResult["skipped"] = [...built.skipped.filter(s => !conflicts.has(s.id)), ...conflictSkips];
      // Locally-deleted transactions → cloud `deletion` entries. Only
      // ids still present in cache produce a deletion (see buildDeletions).
      // Recreated rows ALSO delete their OLD id in the same request — but not
      // via useDeletedStore/snapshots, so buildResurrections never revives them
      // (they're superseded by a new id, not user-deleted).
      const deletions = [
        ...buildDeletions(deletedIds.filter(id => !removalConflicts[id]), cache),
        ...buildDeletions(
          recreates.map((r) => r.oldId),
          cache
        ),
      ];
      // Restored transactions whose cloud row was already deleted → revive
      // them by re-creating under a NEW id (tombstones are sticky — see
      // buildResurrections).
      const resurrections = buildResurrections(
        snapshots,
        useDeletedStore.getState().deletedIds,
        cache,
        Math.floor(Date.now() / 1000)
      );
      // Locally-created drafts (new operations not yet in the cloud). Each
      // is a complete ZenTransaction; validate references against the fresh
      // cache and re-stamp `changed`. They ride along in the same request.
      // Снимок черновиков на момент сборки: после ответа по нему видно, какие
      // успели поправить, пока шла отправка (см. lib/pushQueue).
      const draftPush = validateDrafts(
        draftsSent,
        cache,
        Math.floor(Date.now() / 1000),
        cpNew.map((m) => String(m.id)),
        useDraftsStore.getState().resend,
        deferred
      );
      const actions = Object.values(planActions);
      const waitingPlans = deferredPlanIds(cache, actions, deferred, draftsSent);
      const draftTxs = draftPush.ready.filter(tx => {
        if (tx.reminderMarker && waitingPlans.has(tx.reminderMarker)) {
          draftPush.skipped.push({id: tx.id, reason: "Сначала нужно подтвердить контрагента плана."});
          return false;
        }
        return available(tx.id, tx);
      });
      // При потере ответа свежая синхронизация может уже принести операцию.
      // Помеченные на повтор черновики содержат более новую локальную версию.
      const liveTxIds = new Set(cache.transactions.filter((t) => !t.deleted).map((t) => String(t.id)));
      alreadySent = draftPush.alreadySentIds.length + recoveredEdits.length;
      if (verified && deletedSet.size) {
        const live = new Set(cache.transactions.filter(t => !t.deleted).map(t => t.id));
        alreadySent += localRemovals().filter(t => !live.has(t.id)).length;
      }
      skipped.push(...draftPush.skipped);
      const gone = new Set(built.gone);
      for (const skip of skipped) {
        if (gone.has(skip.id) || deletedSet.has(skip.id) || conflicts.has(skip.id)) continue;
        skip.code ??= "transaction";
        issues[skip.id] = { reason: skip.reason, version: version(skip.id), rejected: false };
      }
      skipped.push(...held);
      // Pending category-tag edits. Built against
      // the fresh cache; no-ops and unresolvable ids are skipped.
      const tagEdits = await loadTagEdits();
      const tagPush = buildTagPush(
        tagEdits,
        cache.tags,
        Math.floor(Date.now() / 1000)
      );
      const tagSkips = tagPush.skipped.map((s) => ({
        id: s.id,
        reason: s.reason,
      }));
      skipped.push(...tagSkips);
      // Правки счетов: переименования, тип, признаки, лимиты. Строятся от
      // свежего кэша, поэтому «правка ради того же значения» до облака не едет.
      const accEdits = await loadAccountEdits();
      const accPush = buildAccountPush(
        accEdits,
        cache.accounts,
        Math.floor(Date.now() / 1000)
      );
      skipped.push(...accPush.skipped.map((s) => ({ id: s.id, reason: s.reason })));
      // Locally-created categories → brand-new ZenTag[]. The account's numeric
      // user id comes from any existing cached tag (there are always defaults).
      const newCats = await loadNewCategories();
      const newCatUser = cache.tags[0]?.user;
      const newCatTags =
        newCats.length > 0 && newCatUser != null
          ? buildNewCategoriesPush(newCats, newCatUser, Math.floor(Date.now() / 1000))
          : [];
      // Контрагенты (merchants): renames + creates as upserts, removals as
      // generic deletions with object "merchant".
      const cpRename = buildMerchantRenamePush(cpEdits.renames, cache.merchants, cpStamp);
      const merchantUpserts = [...cpRename.merchants, ...cpNew];
      // Удаление при очистке допустимо лишь после успешной сверки. Пока
      // правка ждала отправки, в том числе на другом устройстве, у записи
      // могла появиться операция. Обычное удаление подтверждается отдельно.
      const cleanupIds = Object.keys(cpEdits.cleanup);
      // Пропуски по контрагентам не должны становиться ошибками операций.
      skipped.push(...directorySkips);
      let removalIds = verified ? cpEdits.deleted : [];
      if (!verified) {
        for (const id of [...cpEdits.deleted, ...Object.keys(queuedDirectory.merges)]) skipped.push({
          id, reason: "Не удалось проверить операции. Изменение справочника отложено до следующей отправки.",
        });
      } else if (cleanupIds.length) {
        const unused = unusedCounterparties(cache, edits, draftsSent, planActions, resurrections.map(r => r.tx));
        const blocked = new Set(cleanupIds.filter(id => unused.get(id) !== cpEdits.cleanup[id]));
        removalIds = removalIds.filter(id => !blocked.has(id));
        if (blocked.size) {
          await useCounterpartyEditsStore.getState().clearPushed({ deletedIds: [...blocked] }, cpEdits);
        }
        for (const id of blocked) skipped.push({
          id,
          reason: "Очистка отменена для контрагента. Запись изменилась или уже используется.",
        });
      }
      const merchantDeletions = buildMerchantDeletions(
        removalIds,
        cache.merchants,
        cpStamp
      );
      skipped.push(...cpRename.skipped);
      // Удаления при объединении отправляем только после подтверждения переносов.
      const cpMerge = buildMerchantMergePush(
        Object.entries(verified ? cpEdits.merges : {}).map(([id, survivorId]) => ({
          id,
          survivorId,
        })),
        // Новая цель допустима только при отдельном подтверждении её создания ниже.
        cpNew.length ? { ...cache, merchants: [...cache.merchants, ...cpNew] } : cache,
        cpStamp
      );
      skipped.push(...cpMerge.skipped);
      if (verified && Object.keys(cpEdits.merges).length) {
        const resolved = new Set(satisfied?.mergedIds);
        for (const id of Object.keys(cpEdits.merges)) {
          if (!merchantNames.has(id) && !resolved.has(id)) skipped.push({
            id, reason: "Исходная запись отсутствует. Проверьте контрагентов и связанные операции.",
          });
        }
      }
      // Deleted categories: re-tag (or untag) their operations, then drop the
      // tags. Built against the fresh cache so «замена» resolves to a live tag.
      const tagDel = buildTagDeletionPush(
        toTagDeletions(await loadTagDeletions()),
        cache,
        Math.floor(Date.now() / 1000)
      );
      skipped.push(...tagDel.skipped);
      const deletedTagIds = new Set(tagDel.deletions.map((row) => String(row.id)));
      const tagUpdates = tagPush.tags.filter((tag) => !deletedTagIds.has(String(tag.id)));
      // Просроченные запланированные операции, снятые вручную (issue #71):
      // у разового плана удаляется сам план, у повторяющегося — одна его дата.
      // Без сверки отсутствие даты в локальном кэше не подтверждает её удаление.
      const cachedDates = verified ? undefined : new Set(cache.reminderMarkers?.map(m => m.id));
      const readyDeletions = plannedQueue.filter(p => !waitingPlans.has(p.id) && (!cachedDates || cachedDates.has(p.id)));
      const plannedDel = buildPlannedDeletions(
        readyDeletions,
        cache.reminderMarkers ?? [],
        Math.floor(Date.now() / 1000)
      );
      // Снимаем с очереди ВСЮ пачку, а не только отправленное: операция, которой
      // в кэше уже нет, удалена и без нас — намерение исполнено. Иначе такая
      // запись висела бы в списке изменений вечно. Список фиксируем здесь, до
      // отправки, чтобы не потерять то, что человек добавит по ходу.
      const plannedDoneIds = readyDeletions.map((p) => p.id);
      // Действия с планами из ленты: «Сохранить как факт», «Связать»,
      // «Изменить». Дата плана закрывается тем же запросом, что уносит её
      // факт, — иначе в облаке был бы миг, когда плана нет, а факта ещё нет.
      const planStamp = Math.floor(Date.now() / 1000);
      const accInstrument = new Map(cache.accounts.map((a) => [a.id, a.instrument]));
      const readyActions = actions.filter(action => {
        if (!waitingPlans.has(action.markerId)) return true;
        skipped.push({id: action.markerId, reason: "Сначала нужно подтвердить контрагента плана."});
        return false;
      });
      const planPush = buildPlanPush(
        readyActions,
        cache.reminderMarkers ?? [],
        cache.reminders ?? [],
        {
          liveTxIds,
          readyDraftIds: new Set(draftTxs.map((t) => String(t.id))),
          pendingDraftIds: new Set(Object.keys(await loadDrafts())),
          instrumentOf: (id) => accInstrument.get(id),
          deletedMarkers: new Map(readyDeletions.map((p) => [p.id, p.wholePlan])),
        },
        planStamp
      );
      const targetNames = new Map([...cache.merchants, ...cpNew].map(m => [m.id, cpEdits.renames[m.id] ?? m.title]));
      const movedPlans = movePlans(cache, cpMerge.survivors, targetNames, planStamp);
      planPush.reminders.push(...movedPlans.reminders);
      planPush.markers.push(...movedPlans.markers);
      // Связь с существующей операцией — ссылка в самой операции. Если у неё
      // и так едет правка, ставим ссылку в неё: две записи одной операции в
      // одном запросе спорили бы, какая главнее.
      const linkTxs: ZenTransaction[] = [];
      {
        const cachedTx = new Map(cache.transactions.map((t) => [String(t.id), t]));
        const draftById = new Map(draftTxs.map((t, i) => [String(t.id), i]));
        for (const l of planPush.links) {
          const di = draftById.get(l.txId);
          if (di !== undefined) {
            draftTxs[di] = { ...draftTxs[di], reminderMarker: l.markerId };
            continue;
          }
          const item = toPush.find((i) => i.id === l.txId);
          if (item) {
            item.zen = { ...item.zen, reminderMarker: l.markerId };
            continue;
          }
          const tx = cachedTx.get(l.txId);
          if (tx) linkTxs.push({ ...tx, reminderMarker: l.markerId, changed: planStamp });
        }
      }
      // Pending plan/budget changes → ZenBudget upserts. Built against the
      // fresh cache so the (tag, month) cell and its «other side» are current.
      const budgetEdits = await loadBudgetEdits();
      const budgetPush = buildBudgetPush(
        Object.values(budgetEdits),
        cache.budgets ?? [],
        cache.tags,
        Math.floor(Date.now() / 1000)
      );
      skipped.push(...budgetPush.skipped);
      // Budget edits that aren't skipped are satisfied — either sent below, or a
      // no-op because the cloud already matches. Either way the local intent is
      // done, so they must leave the queue (clear the «ждёт отправки» arrow) in
      // BOTH the normal push path AND the «nothing to send» early-return — else
      // a no-op edit's arrow would stick forever.
      const skippedBudgetIds = new Set(budgetPush.skipped.map((s) => s.id));
      const doneBudgetIds = Object.keys(budgetEdits).filter(
        (id) => !skippedBudgetIds.has(id)
      );
      // Auto-drop budget edits that keep getting skipped: a stale edit whose tag
      // was deleted/renamed in Дзен can never resolve and would retry on every
      // sync forever. A TRANSIENT miss (tag just not synced yet) clears well
      // before the cap because the next sync resolves the tag and pushes it.
      if (skippedBudgetIds.size > 0) {
        const dropped = await useBudgetEditsStore
          .getState()
          .bumpSkips([...skippedBudgetIds], MAX_BUDGET_EDIT_SKIPS);
        if (dropped.length > 0) {
          await useSyncLogStore.getState().append({
            kind: "push",
            status: "partial",
            title: "Планы: отброшены зависшие правки",
            summary: `${dropped.length} ${pluralRu(dropped.length, ["правка", "правки", "правок"])} бюджета не ${pluralRu(dropped.length, ["отправилась", "отправились", "отправились"])} за ${MAX_BUDGET_EDIT_SKIPS} попыток: категорию удалили или переименовали в Дзен-мани. Эти правки сняты — задайте суммы в бюджете заново`,
            durationMs: Date.now() - pushStartedAt,
          });
        }
      }
      // То, что отправлять незачем, с очереди всё равно уходит — и когда запрос
      // есть, и когда слать нечего: иначе счётчик «ждёт отправки» горел бы
      // вечно. Это правки категорий и счетов, совпавшие с облаком, и правки
      // операций, которых в Дзен-мани больше нет. Правку ещё не отправленного
      // черновика «исчезнувшей» не считаем — её операция просто ещё не доехала.
      const settleSatisfied = async () => {
        // Даже при потерянном ответе держим черновик до сохранения ленты.
        // Иначе перезагрузка при пустой очереди оставит на диске старый список.
        if (draftPush.alreadySentIds.length) await settleDrafts(draftPush.alreadySentIds, draftsSent);
        if (satisfied) await useCounterpartyEditsStore.getState().clearPushed({
          ...satisfied, renamedIds: cpRename.satisfied,
        }, cpEdits);
        const goneIds = built.gone.filter((id) => !(id in draftsSent) && !bases[id]?.conflict);
        if (goneIds.length) await useEditsStore.getState().clearMany(goneIds, edits);
        if (recoveredEdits.length) await useEditsStore.getState().acknowledge(recoveredEdits, edits, bases);
        await useTagEditsStore.getState().clearMany(tagPush.satisfied, tagEdits);
        await useAccountEditsStore.getState().clearMany(accPush.satisfied, accEdits);
      };
      const nothingToSend =
        toPush.length === 0 &&
        recreates.length === 0 &&
        deletions.length === 0 &&
        resurrections.length === 0 &&
        draftTxs.length === 0 &&
        tagUpdates.length === 0 &&
        accPush.accounts.length === 0 &&
        newCatTags.length === 0 &&
        merchantUpserts.length === 0 &&
        merchantDeletions.length === 0 &&
        cpMerge.deletions.length === 0 &&
        tagDel.deletions.length === 0 &&
        plannedDel.length === 0 &&
        planPush.markers.length === 0 &&
        planPush.reminders.length === 0 &&
        planPush.deletions.length === 0 &&
        linkTxs.length === 0 &&
        budgetPush.budgets.length === 0;
      // После потери ответа сохраняем обновлённую ленту до снятия объединений
      // с очереди, даже если серверу уже нечего отправлять.
      const recoveredMerges = satisfied?.mergedIds.length ?? 0;
      if (nothingToSend && alreadySent === 0 && !recoveredMerges && !conflictSkips.length) {
        const result: PushResult = { pushed: 0, created: 0, alreadySent, skipped, snapshotId };
        set({
          pushStatus: "ok",
          pushError: null,
          lastPushResult: result,
        });
        // После отмены очередь может уже опустеть. В журнале нужны только причины пропусков.
        if (skipped.length > 0) {
          await useSyncLogStore.getState().append({
            kind: "push",
            status: "partial",
            title: "Отправка правок",
            summary: `Пропущено изменений: ${formatNum(skipped.length)}`,
            details: {
              counts: {
                accepted: 0,
                skipped: skipped.length,
                total: cache.transactions.length,
              },
              skipped,
            },
            durationMs: Date.now() - pushStartedAt,
          });
        }
        // Drop no-op budget edits even though we sent nothing — their cloud
        // value already matches, so the «ждёт отправки» arrow should clear.
        const doneBudgetNow = unchangedSince(
          doneBudgetIds,
          budgetEdits,
          useBudgetEditsStore.getState().edits
        );
        if (doneBudgetNow.length > 0) {
          await useBudgetEditsStore.getState().clearMany(doneBudgetNow);
        }
        // Действия с планами, которым отправлять нечего (дату уже закрыли или
        // правка ничего не меняет), тоже не должны висеть в очереди.
        await usePlanActionsStore.getState().clearPushed(planPush.doneIds);
        if (verified && plannedDoneIds.length) {
          await usePlannedDeletionsStore.getState().clearPushed(plannedDoneIds);
        }
        await settleSatisfied();
        await saveIssues();
        await settlePushFailureIfQueueEmpty(cache);
        return result;
      }

      const payload: PushPayload = {
        transaction: unifyPushTransactions({
          cache,
          edits: toPush.map((i) => i.zen),
          repoints: [...cpMerge.transactions, ...tagDel.transactions, ...linkTxs],
          created: [...resurrections.map((r) => r.tx), ...recreates.map((r) => r.tx), ...draftTxs],
          deletedIds: new Set(
            deletions.filter((d) => d.object === "transaction").map((d) => String(d.id))
          ),
          tagReplacements: tagDel.replacements,
          merchantSurvivors: cpMerge.survivors,
        }),
        tag: [...tagUpdates, ...newCatTags],
        budget: budgetPush.budgets,
        merchant: merchantUpserts,
        account: accPush.accounts,
        reminder: planPush.reminders,
        reminderMarker: planPush.markers,
        deletion: [
          ...deletions,
          ...merchantDeletions,
          ...tagDel.deletions,
          ...plannedDel,
          ...planPush.deletions,
        ],
      };
      const planByMarker = new Map(
        [...(cache.reminderMarkers ?? []), ...planPush.markers].map((m) => [m.id, m.reminder])
      );
      // Если всё нашлось при сверке, обновляем ленту из кэша без отправки.
      const dependencies = {
        recreatedFrom: new Map(recreates.map((r) => [String(r.tx.id), r.oldId])),
        planByMarker,
        rescheduledMarkers: new Set(planPush.deletions.map((d) => d.id)),
        linkedTransactions: new Map(planPush.links.map((link) => [link.txId, link.markerId])),
      };
      // Отдельно проверяем новые записи перед отправкой зависящих от них
      // операций. Иначе после частичного ответа останется ссылка в никуда.
      const usesDeferred = (t: {merchant?: string | null}) => !!t.merchant && deferred.has(t.merchant);
      if (deferred.size && (payload.transaction?.some(usesDeferred) ||
          payload.reminder?.some(usesDeferred) || payload.reminderMarker?.some(usesDeferred))) {
        throw new Error("Сначала нужно подтвердить создание контрагента. Повторите отправку после синхронизации.");
      }
      const usesNew = (t: {merchant?: string | null}) => !!t.merchant && newIds.has(t.merchant);
      const needsNew = newIds.size > 0 && (cpNew.some(m => mergeTargets.has(m.id)) ||
        payload.transaction?.some(usesNew) ||
        payload.reminder?.some(usesNew) || payload.reminderMarker?.some(usesNew));
      let directoryBlocked = false;
      const batches = needsNew ? splitZenPush({ merchant: cpNew }, dependencies) : [];
      if (needsNew) payload.merchant = cpRename.merchants;
      if (Object.values(payload).some(rows => rows.length)) batches.push(...splitZenPush(payload, dependencies));
      const mergeBatches = new Set(cpMerge.deletions.length
        ? splitZenPush({ deletion: cpMerge.deletions }, dependencies) : []);
      batches.push(...mergeBatches);
      const beforePush = new Map(changedRows.map(row => [row.id, row]));
      const sourceByTx = new Map<string, string>();
      if (cpMerge.survivors.size) {
        for (const t of cache.transactions) {
          if (!t.deleted && t.merchant && cpMerge.survivors.has(t.merchant)) {
            sourceByTx.set(t.id, t.merchant);
            beforePush.set(t.id, t);
          }
        }
      }
      const unconfirmed = new Set<string>();

      const sentTags = new Set<string>();
      const sentAccounts = new Set<string>();
      const sentMerchants = new Set<string>();
      const sentDeletions = new Set<string>();
      const sentPlans = new Set<string>();
      const editedIds = new Set(toPush.map((row) => row.id));
      const editUnchanged = (id: string) => {
        const current = useEditsStore.getState();
        return sameEntry(edits[id], current.edits[id]) &&
          pinnedMerchantId(bases[id]) === pinnedMerchantId(current.bases[id]);
      };
      const recreatedIds = new Map(recreates.map((row) => [String(row.tx.id), row.oldId]));
      let sentBudgetCount = 0;
      let nextCache = cache;
      let sendFailure: { error: unknown } | null = null;
      const deletionKey = (row: ZenDeletion) => `${row.object}:${row.id}`;
      const deletionSent = (row: ZenDeletion) => sentDeletions.has(deletionKey(row));

      const independent = new Set([...editedIds, ...recreatedIds.keys(), ...draftTxs.map((tx) => tx.id)]);
      for (const tx of [...cpMerge.transactions, ...tagDel.transactions, ...linkTxs]) independent.delete(tx.id);
      for (const link of planPush.links) independent.delete(link.txId);
      // Уже существующая связь с планом не делает правку комментария
      // зависимой. Новые привязки исключены выше, изменения самих планов
      // отсеивает canCheckEdits. Для 400/422 без сверки оставляем прежнее правило.
      const checkable = new Set(independent);
      for (const tx of payload.transaction ?? []) if (tx.reminderMarker) independent.delete(tx.id);
      const reject = (id: string, reason: string, rejected: boolean) => {
        skipped.push({ id, reason, code: "transaction" });
        issues[id] = { reason, version: version(id), rejected };
      };

      // Предыдущие пакеты снимаем с очереди сразу, даже если следующий
      // запрос завершится ошибкой. Для последнего сначала сохраняем итог:
      // когда счётчик обнулится, страницу уже можно перезагрузить.
      let lastConfirmed: string[] = [];
      const settleBatch = async (confirmed: string[]) => {
        await settleDrafts(confirmed, draftsSent);
        const editsNow = useEditsStore.getState().edits;
        const sentEdits = confirmed.filter((id) => editedIds.has(id));
        const sentRecreates = confirmed.flatMap((id) => {
          const oldId = recreatedIds.get(id);
          return oldId && sentDeletions.has(`transaction:${oldId}`) ? [{ id, oldId }] : [];
        });
        // Пересозданная операция теперь живёт под новым ID. Переносим на
        // него только поля, которые изменили после начала отправки.
        const carried = sentRecreates.flatMap(({ id, oldId }) => {
          if (!editsNow[oldId]) return [];
          const patch = changedFields(edits[oldId], editsNow[oldId]);
          return Object.keys(patch).length > 0 ? [{ id, patch }] : [];
        });
        await useEditsStore.getState().acknowledge(sentEdits, edits, bases);
        await useEditsStore.getState().clearMany(sentRecreates.map((r) => r.oldId));
        for (const { id, patch } of carried) await useEditsStore.getState().setEdit(id, patch);
      };

      const rebased = new Set<string>();
      let failedSingles = 0;
      const conflictReason = "После HTTP 500 не удалось подтвердить правку. Сверьте операцию с Дзен-мани.";
      for (let index = 0; index < batches.length; index++) {
        const { payload: batch, planChangeIds, retryBase } = batches[index];
        // Ответ на запись может не содержать принятых дат. Проверяем именно
        // заново прочитанные записи сервера, а не локальную копию пакета.
        if (mergeBatches.has(batches[index]) && batch.deletion?.some(d => approved[d.id])) {
          try {
            const fresh = await retryTransient(() => fetchDiff(token, nextCache.serverTimestamp, undefined,
              ["reminder", "reminderMarker"]));
            const confirmedPlans = planVerifier({reminders: fresh.reminder, reminderMarkers: fresh.reminderMarker}, cpMerge.survivors);
            nextCache = await applyDiffWithPlans(nextCache, fresh, readPlans, {
              replaceMarkers: Array.isArray(fresh.reminderMarker),
            });
            await saveZenCache(nextCache);
            set({ serverTimestamp: nextCache.serverTimestamp });
            batch.deletion = batch.deletion.filter(({id}) => {
              if (!approved[id] || confirmedPlans(approved[id], cpMerge.survivors.get(id)!)) return true;
              skipped.push({id, reason: "Перенос планов не подтверждён. Контрагент не удалён."});
              return false;
            });
          } catch (error) {
            sendFailure = { error };
            break;
          }
        }
        // Между пакетами могли прийти новые планы или локальные правки.
        if (batch.deletion?.some(d => d.object === "merchant")) {
          const linked = plannedCounterparties(nextCache, await loadPlanActions());
          batch.deletion = batch.deletion.filter(({ object, id }) => {
            if (object !== "merchant" || (plansVerified && !linked.has(id))) return true;
            skipped.push({ id, reason: plansVerified ? PLAN_BLOCK : "Не удалось проверить планы. Удаление отложено." });
            return false;
          });
          if (!Object.values(batch).some(rows => rows.length)) continue;
        }
        if (mergeBatches.has(batches[index])) {
          // Проверяем и операции, пришедшие с другого устройства уже в ответе
          // на отправку. Независимые группы можно завершить по отдельности.
          const names = new Set(nextCache.merchants.map(m => m.id));
          const used = new Set(nextCache.transactions.filter(t => !t.deleted).map(t => t.merchant));
          batch.deletion = batch.deletion?.filter(({ id }) => {
            if (!unconfirmed.has(id) && !used.has(id) && names.has(cpMerge.survivors.get(id)!)) return names.has(id);
            skipped.push({ id, reason: "Перенос операций не подтверждён полностью. Контрагент не удалён." });
            return false;
          });
          if (!batch.deletion?.length) continue;
        }
        // Контрольное чтение прошлого пакета могло принести чужую
        // правку для ещё не отправленной строки. Не затираем её старой копией.
        if (index && !retryBase && batch.transaction?.some(row =>
          sourceByTx.has(row.id) || (checkable.has(row.id) && editedIds.has(row.id)))) {
          const live = new Map(nextCache.transactions.map(row => [row.id, row]));
          // Связанные переносы и удаления образуют одну группу. Если после
          // создания получателя исходные данные изменились, собираем её заново.
          if (batch.transaction.some(({id}) => sourceByTx.has(id) &&
              !sameTransaction(beforePush.get(id)!, live.get(id), true))) {
            sendFailure = {error: new Error("Операция изменилась во время объединения. Проверьте очередь перед повторной отправкой.")};
            break;
          }
          const deletedNow = new Set(useDeletedStore.getState().deletedIds);
          batch.transaction = batch.transaction.filter(({ id }) => {
            if (!checkable.has(id) || !editedIds.has(id)) return true;
            if (deletedNow.has(id) || !editUnchanged(id)) return false;
            const base = beforePush.get(id);
            if (base && sameTransaction(base, live.get(id), true)) return true;
            reject(id, "Операция изменилась во время отправки. Синхронизируйте данные и проверьте очередь.", false);
            return false;
          });
          if (!Object.values(batch).some(rows => rows.length)) continue;
        }
        // Повторная сверка непосредственно перед удалением, в том числе
        // если с начала отправки успели пройти другие пакеты.
        const deleting = (batch.deletion ?? []).filter(d => d.object === "transaction" && deletedSet.has(d.id));
        const guardedDeletes = new Map<string, ZenTransaction>();
        if (deleting.length) {
          if (index) await useDeletedStore.getState().compareWithCloud(nextCache.transactions, snapshots);
          const current = useDeletedStore.getState();
          const live = new Map(nextCache.transactions.filter(t => !t.deleted).map(t => [t.id, t]));
          batch.deletion = batch.deletion?.filter(({ id, object }) => {
            if (object !== "transaction" || !deletedSet.has(id)) return true;
            if (!current.deletedSet.has(id)) return false;
            const row = live.get(id);
            if (!row) {
              alreadySent++;
              return false;
            }
            if (current.conflicts[id]) {
              const skip = { id, reason: CONFLICT_REASON, code: "transaction" as const };
              conflictSkips.push(skip);
              skipped.push(skip);
              return false;
            }
            guardedDeletes.set(id, row);
            return true;
          });
          if (!Object.values(batch).some(rows => rows.length)) continue;
        }
        const beforeStamp = nextCache.serverTimestamp;
        const checkBatch = canCheckEdits(batches[index], editedIds, checkable);
        let sentRows = batch.transaction ?? [];
        if (retryBase) {
          // Пока отправляли соседние строки, могли прийти изменения с телефона
          // или пользователь мог поправить / отменить эту строку в панели.
          const id = retryBase.id;
          if (!editUnchanged(id) ||
              useDeletedStore.getState().deletedIds.includes(id)) continue;
          if (!sameTransaction(retryBase, nextCache.transactions.find((t) => t.id === id))) {
            reject(id, conflictReason, false);
            continue;
          }
        }
        stage = "push-send";
        let response: ZenDiffResponse;
        let fullRead = false;
        try {
          const ids = sentRows.filter(row => editedIds.has(row.id)).map(row => row.id);
          const guardDirectory = cpMerge.survivors.size || batch.merchant?.length;
          response = await sendPush(token, beforeStamp, batch, checkBatch || !!retryBase, ids.length || guardedDeletes.size || guardDirectory ? {
            originals: new Map([...guardedDeletes, ...ids.map(id => [id, beforePush.get(id)!] as const)]),
            stillPending: async fresh => {
              if (guardDirectory && !sameEntry(queuedDirectory, await loadCounterpartyEdits())) return false;
              if (cpMerge.survivors.size) {
                // На повторе любого этапа сверяем и сами переносы. Иначе можно
                // затереть новую сумму или удалить запись с новой операцией.
                const live = new Map(nextCache.transactions.map(t => [t.id, t]));
                const targets = new Set(cpMerge.survivors.values());
                if (fresh.transaction?.some(t => (sourceByTx.has(t.id) ||
                    (t.merchant && cpMerge.survivors.has(t.merchant))) && !sameTransaction(t, live.get(t.id), true)) ||
                    fresh.deletion?.some(d => d.object === "transaction" ? sourceByTx.has(d.id) :
                      d.object === "merchant" && (cpMerge.survivors.has(d.id) || targets.has(d.id)))) return false;
                const linked = plannedCounterparties({
                  reminders: fresh.reminder, reminderMarkers: fresh.reminderMarker,
                }, await loadPlanActions());
                if ([...cpMerge.survivors.keys()].some(id => linked.has(id))) return false;
              }
              const deleted = new Set(useDeletedStore.getState().deletedIds);
              return [...guardedDeletes.keys()].every(id => deleted.has(id)) &&
                ids.every(id => editUnchanged(id) && !deleted.has(id));
            },
          } : undefined);
          failedSingles = 0;
        } catch (error) {
          // Отказ валидации отличается от 500: отклонённое можно разделить сразу.
          if (error instanceof ZenApiError && (error.status === 400 || error.status === 422) &&
              /invalid object transaction\b|debt\s*(?:→|->)\s*debt|invalid transaction\b/i.test(error.message)) {
            const isolated = isolateTransaction(batches[index], independent, error.message, recreatedIds);
            if (isolated) {
              if (isolated.rejected) {
                const f = describeFailure(error, { kind: "push", stage, streak: 1, version: __APP_VERSION__ });
                reject(recreatedIds.get(isolated.rejected) ?? isolated.rejected, rejectedTransactionReason(f).replaceAll(token, "[скрыто]"), true);
              }
              batches.splice(index + 1, 0, ...isolated.retry);
              continue;
            }
          }
          if (error instanceof ZenApiError && error.status === 500 && retryBase) {
            reject(retryBase.id, conflictReason, false);
            sendFailure = { error };
            // Единичный сбой не мешает остальным. При серии сбоев не
            // продолжаем слать всю очередь по одной строке.
            if (++failedSingles >= 2) break;
            continue;
          }
          if (error instanceof ZenApiError && error.status === 500 && checkBatch) {
            // Отсутствие строки в обычном diff не доказывает, что запись
            // не прошла. Перед досылкой читаем полные версии операций.
            const fresh = await fetchDiff(token, 0).catch(() => null);
            if (!fresh?.transaction?.length || !fresh.account?.length ||
                !fresh.user?.some((u) => nextCache.user?.some((v) => v.id === u.id)) ||
                !(fresh.serverTimestamp >= nextCache.serverTimestamp)) {
              if (nextCache === cache) throw error;
              sendFailure = { error };
              break;
            }
            const checked = reconcileEdits(sentRows, nextCache.transactions, fresh.transaction);
            for (const id of checked.conflicts) reject(id, conflictReason, false);
            batches.splice(index + 1, 0, ...checked.retry);
            sentRows = checked.confirmed;
            response = fresh;
            fullRead = true;
          } else {
            if (nextCache === cache) throw error;
            sendFailure = { error };
            break;
          }
        }

        stage = "push-apply";
        const beforeTransactions = nextCache.transactions;
        // Удаления сервер не возвращает. Свои даты и правила плана тоже
        // вносим сразу, отдавая приоритет данным из ответа.
        nextCache = await applyDiffWithPlans(
          fullRead ? null : nextCache,
          {
            ...response,
            reminderMarker: [...(batch.reminderMarker ?? []), ...(response.reminderMarker ?? [])],
            reminder: [...(batch.reminder ?? []), ...(response.reminder ?? [])],
            deletion: [...(response.deletion ?? []), ...(batch.deletion ?? [])],
          },
          readPlans,
          { rewindOnError: true }
        );
        if (isDemoToken(token) && !fullRead && (response.transaction?.length ||
            batch.deletion?.some(d => d.object === "transaction"))) {
          nextCache.accounts = updateDemoBalances(nextCache.accounts, beforeTransactions, nextCache.transactions);
        }
        // Два клиента могут прочитать одну исходную версию и оба получить
        // успешный ответ. Перед снятием правок читаем итог с перекрытием
        // в одну секунду: метки сервера имеют секундную точность.
        const checkIds = new Set(sentRows.filter(row => editedIds.has(row.id) &&
          checkable.has(row.id) && beforePush.has(row.id)).map(row => row.id));
        if (checkIds.size && !fullRead) {
          const latest = await retryTransient(() => fetchDiff(token, Math.max(0, beforeStamp - 1)));
          nextCache = await applyDiffWithPlans(nextCache, latest, readPlans, {
            rewindOnError: true,
          });
        }
        await saveZenCache(nextCache);
        set({ serverTimestamp: nextCache.serverTimestamp });

        const returned = new Map(
          (response.transaction ?? []).filter(row => !row.deleted).map(row => [row.id, row])
        );
        const checkedRows = checkIds.size
          ? nextCache.transactions.filter(row => checkIds.has(row.id) && !row.deleted) : [];
        const latestRows = new Map(checkedRows.map(row => [row.id, row]));
        const disputed = new Set<string>();
        for (const row of sentRows) {
          if (!checkIds.has(row.id)) continue;
          const actual = latestRows.get(row.id);
          if (!actual) {
            returned.delete(row.id);
            disputed.add(row.id);
          }
          else if (!appliedChanges(beforePush.get(row.id)!, row, actual)) disputed.add(row.id);
        }
        if (disputed.size) {
          const rows = new Map(mapZenmoneyDiff({
            ...cacheToDiffResponse(nextCache), transaction: checkedRows.filter(row => disputed.has(row.id)),
          }).transactions.map(row => [row.id, row]));
          const current = await queue.compareWithServer(id => rows.get(id), false, missingEdits(nextCache.transactions));
          const retry: ZenTransaction[] = [];
          for (const id of disputed) {
            if (current.bases[id]?.conflict) {
              const skip = { id, reason: CONFLICT_REASON, code: "transaction" as const };
              conflictSkips.push(skip);
              skipped.push(skip);
              continue;
            }
            if (!editUnchanged(id) || useDeletedStore.getState().deletedIds.includes(id)) continue;
            const latest = latestRows.get(id)!;
            const merged = !retryBase && !rebased.has(id) && rows.has(id) &&
              mergeConcurrentChanges(beforePush.get(id)!, sentRows.find(row => row.id === id)!, latest);
            if (merged && !oversizedTransaction(merged)) {
              rebased.add(id);
              beforePush.set(id, latest);
              retry.push(merged);
            } else {
              reject(id, "Дзен-мани не подтвердил все изменения. Сверьте операцию после синхронизации.", false);
            }
          }
          if (retry.length) batches.splice(index + 1, 0, ...splitZenPush({ transaction: retry }, dependencies));
        }
        const confirmed: string[] = [];
        for (const row of sentRows) {
          const id = String(row.id);
          if (disputed.has(id)) continue;
          // После сбоя один ID недостаточен: сервер мог вернуть ту же
          // операцию со старым комментарием или правкой с другого устройства.
          if (retryBase && !sameTransaction(row, response.transaction?.find((t) => t.id === id), true)) {
            reject(id, conflictReason, false);
          } else if (returned.has(id) && (returned.get(id)?.merchant ?? null) === (row.merchant ?? null)) {
            confirmed.push(id);
            confirmedTxs.add(id);
          } else {
            const source = sourceByTx.get(recreatedIds.get(id) ?? id);
            if (source) unconfirmed.add(source);
            const reason = returned.has(id)
              ? "Дзен-мани вернул операцию с другим контрагентом. Проверьте привязку."
              : "Дзен-мани не подтвердил операцию. Сверьте её после синхронизации.";
            if (independent.has(id)) reject(recreatedIds.get(id) ?? id, reason, false);
            else skipped.push({ id, reason });
          }
        }

        for (const row of batch.tag ?? []) sentTags.add(String(row.id));
        for (const row of batch.account ?? []) sentAccounts.add(String(row.id));
        const returnedNames = new Map((response.merchant ?? []).map(m => [m.id, m.title]));
        for (const row of batch.merchant ?? []) {
          if (returnedNames.get(row.id) === row.title) sentMerchants.add(row.id);
          else {
            const dependent = needsNew && newIds.has(row.id);
            if (dependent) directoryBlocked = true;
            skipped.push({ id: row.id, reason: dependent
              ? "Создание контрагента не подтверждено. Остальные изменения остались в очереди."
              : "Дзен-мани не подтвердил название контрагента." });
          }
        }
        for (const row of batch.deletion ?? []) sentDeletions.add(deletionKey(row));
        for (const id of planChangeIds) sentPlans.add(id);
        sentBudgetCount += batch.budget?.length ?? 0;

        if (index === batches.length - 1 || directoryBlocked) lastConfirmed = confirmed;
        else await settleBatch(confirmed);
        if (directoryBlocked) break;
      }

      await saveIssues();
      const updatedCount = [...confirmedTxs].filter(id => {
        const oldId = recreatedIds.get(id);
        return editedIds.has(id) || (oldId && sentDeletions.has(`transaction:${oldId}`));
      }).length;
      const createdCount = draftTxs.filter((tx) => confirmedTxs.has(String(tx.id))).length;

      // Prune snapshots that are no longer needed:
      //   • the resurrected `oldId`s — re-created under a new id, so the
      //     snapshot is spent (and keeping it would dup on the next push);
      //   • ids back in the cloud + not hidden locally (deletion was never
      //     pushed, so the original is still live).
      {
        const deletedNow = new Set(useDeletedStore.getState().deletedIds);
        const liveInCacheNow = new Set(
          nextCache.transactions
            .filter((t) => !t.deleted)
            .map((t) => String(t.id))
        );
        const prune = new Set(resurrections
          .filter((r) => confirmedTxs.has(String(r.tx.id)))
          .map((r) => r.oldId));
        for (const id of Object.keys(await loadDeletedPayloads())) {
          if (liveInCacheNow.has(id) && !deletedNow.has(id)) prune.add(id);
        }
        if (prune.size > 0) {
          await useDeletedPayloadsStore.getState().removeMany([...prune]);
        }
      }
      const mapped = mapZenmoneyDiff(cacheToDiffResponse(nextCache));

      // 6) Refresh main data store. Same pattern as `sync`, minus
      //    calibration (push doesn't move account balances locally).
      const importMeta: ImportMeta = {
        importedAt: new Date().toISOString(),
        fileName: `Дзен-мани API · ${mapped.accountsActive} ${pluralRu(mapped.accountsActive, ["счёт", "счёта", "счетов"])} · ${mapped.tagsTotal} ${pluralRu(mapped.tagsTotal, ["категория", "категории", "категорий"])}`,
        totalRows: nextCache.transactions.length,
        parsed: mapped.transactions.length,
        skipped: nextCache.transactions.length - mapped.transactions.length,
        source: "api",
      };
      // An archive edit stays pending until the merged cloud data confirms it.
      const archiveByTagId = new Map(nextCache.tags.map((tag) => [String(tag.id), tag.archive]));
      const confirmedTagIds: string[] = [];
      for (const tag of tagUpdates) {
        const id = String(tag.id);
        if (!sentTags.has(id)) continue;
        const archive = tagEdits[id]?.archive;
        if (archive !== undefined && archiveByTagId.get(id) !== archive) {
          skipped.push({ id, reason: "Дзен-мани не подтвердил статус категории" });
        } else {
          confirmedTagIds.push(id);
        }
      }
      const removedMerchants = merchantDeletions.filter(deletionSent).map(d => d.id);
      const mergedMerchants = cpMerge.deletions.filter(deletionSent).map(d => d.id);
      const nowIso = new Date().toISOString();
      let summary: string | undefined;
      let operationNotice: string | undefined;
      if (!sendFailure) {
        const parts: string[] = [];
        if (updatedCount > 0)
          parts.push(`Отправлено: ${formatNum(updatedCount)}`);
        if (createdCount > 0)
          parts.push(`Создано: ${formatNum(createdCount)}`);
        if (alreadySent > 0)
          parts.push(`Уже отправлены: ${formatNum(alreadySent)}`);
        // При смене времени старый ID удаляется технически. Пользователь
        // изменил одну операцию, она уже учтена в updatedCount.
        const replaced = new Set(recreates.filter(r => confirmedTxs.has(r.tx.id)).map(r => r.oldId));
        const removedCount = deletions.filter(d => deletionSent(d) && !replaced.has(d.id)).length;
        if (removedCount > 0) parts.push(`Удалено: ${formatNum(removedCount)}`);
        if (resurrections.length > 0)
          parts.push(`Восстановлено в облаке: ${formatNum(resurrections.length)}`);
        if (confirmedTagIds.length > 0)
          parts.push(`Категорий обновлено: ${formatNum(confirmedTagIds.length)}`);
        if (newCatTags.length > 0)
          parts.push(`Категорий создано: ${formatNum(newCatTags.length)}`);
        if (accPush.accounts.length > 0)
          parts.push(`Счетов обновлено: ${formatNum(accPush.accounts.length)}`);
        if (sentMerchants.size > 0)
          parts.push(`Контрагентов обновлено: ${formatNum(sentMerchants.size)}`);
        if (removedMerchants.length > 0)
          parts.push(`Контрагентов удалено: ${formatNum(removedMerchants.length)}`);
        if (mergedMerchants.length + recoveredMerges > 0)
          parts.push(`Контрагентов объединено: ${formatNum(mergedMerchants.length + recoveredMerges)}`);
        if (tagDel.deletions.length > 0)
          parts.push(`Категорий удалено: ${formatNum(tagDel.deletions.length)}`);
        // A merge / category deletion silently rewrites operations — the widest
        // blast radius in a push, so say how many were touched.
        {
          const rewritten = new Set([...cpMerge.transactions, ...tagDel.transactions]
            .filter(t => confirmedTxs.has(t.id)).map(t => t.id)).size;
          if (rewritten > 0)
            parts.push(`Операций переназначено: ${formatNum(rewritten)}`);
        }
        if (sentBudgetCount > 0) parts.push(`Обновлено строк бюджета: ${formatNum(sentBudgetCount)}`);
        if (sentPlans.size || plannedDel.length) parts.push("Планы обновлены");
        if (skipped.length > 0)
          parts.push(
            `Пропущено: ${formatNum(skipped.length)}` +
              (conflictSkips.length > 0
                ? ` (конфликтов: ${formatNum(conflictSkips.length)})`
                : "")
          );
        summary = parts.join(", ") || "Изменения отправлены в Дзен-мани";
        if (parts.length === 1) {
          if (updatedCount) operationNotice = sentOperationsText("edit", updatedCount);
          else if (createdCount) operationNotice = sentOperationsText("create", createdCount);
          else if (removedCount) operationNotice = sentOperationsText("delete", removedCount);
          else if (resurrections.length) operationNotice = sentOperationsText("restore", resurrections.length);
        }
        await useSyncLogStore.getState().append({
          kind: "push",
          status: skipped.length > 0 ? "partial" : "ok",
          title: "Отправка правок",
          summary,
          details: {
            counts: {
              // Ранее принятые операции уже указаны отдельно в «Уже отправлены».
              accepted: confirmedTxs.size,
              skipped: skipped.length,
              total: mapped.transactions.length,
            },
            skipped,
          },
          durationMs: Date.now() - pushStartedAt,
        }, pushLogId);
        await db.saveJSON(LAST_PUSH_KEY, nowIso);
      }
      await db.saveRates(mapped.rates);
      useDataStore.setState({ rates: mapped.rates });
      await useDataStore.getState().setTransactions(mapped.transactions, importMeta, async () => {
        await db.saveJSON(TIMESTAMP_KEY, nextCache.serverTimestamp);
        if (lastConfirmed.length) await settleBatch(lastConfirmed);
        await settleSatisfied();
        const sentTagDeletions = tagDel.deletions.filter(deletionSent).map((row) => String(row.id));
        await useTagEditsStore.getState().clearMany([...confirmedTagIds, ...sentTagDeletions], tagEdits);
        // Правки счетов, доехавшие до облака, больше не нужны в накладке.
        await useAccountEditsStore.getState().clearMany([...sentAccounts], accEdits);
        // Created categories now live in the cloud + our cache — drop the local
        // drafts; they'll come back as normal tags on the next sync.
        const sentNewCatIds = newCatTags.map((t) => String(t.id)).filter((id) => sentTags.has(id));
        if (sentNewCatIds.length > 0) {
          await useNewCategoriesStore.getState().removeMany(sentNewCatIds, newCats);
        }
        await useCounterpartyEditsStore.getState().clearPushed({
          renamedIds: cpRename.merchants.map(m => m.id).filter(id => sentMerchants.has(id)),
          createdIds: cpNew.map(m => m.id).filter(id => sentMerchants.has(id)),
          deletedIds: removedMerchants,
          mergedIds: mergedMerchants,
        }, cpEdits);
        // Deleted categories that landed — drop them from the queue.
        if (sentTagDeletions.length > 0) {
          await useTagDeletionsStore.getState().clearPushed(sentTagDeletions);
        }
        // Удалённые просроченные планы — снимаем с очереди.
        if (plannedDoneIds.length > 0 && plannedDel.every(deletionSent)) {
          await usePlannedDeletionsStore.getState().clearPushed(plannedDoneIds);
        }
        const donePlanIds = sendFailure || directoryBlocked
          ? planPush.doneIds.filter((id) => sentPlans.has(id) || sentPlans.has(planByMarker.get(id) ?? id))
          : planPush.doneIds;
        await usePlanActionsStore.getState().clearPushed(
          unchangedSince(donePlanIds, planActions, usePlanActionsStore.getState().actions)
        );
        // Budget edits: clear everything that was sent OR a no-op (already in
        // cloud); keep only the ones we skipped (tag not in cache) for retry.
        // `doneBudgetIds` was computed up-front so the early-return path clears
        // the same set.
        const doneBudgetNow = unchangedSince(
          sentBudgetCount === budgetPush.budgets.length ? doneBudgetIds : [],
          budgetEdits,
          useBudgetEditsStore.getState().edits
        );
        if (doneBudgetNow.length > 0) {
          await useBudgetEditsStore.getState().clearMany(doneBudgetNow);
        }
        overlayTagEdits(
          mapped.categoryMeta,
          useTagEditsStore.getState().edits,
          nextCache.tags
        );
        await useCategoryMetaStore.getState().setAll(mapped.categoryMeta);
      });
      // В ответ на отправку тоже приходят новые операции с других устройств.
      await linkNewCounterparties(baseline, nextCache, [
        ...Object.keys(draftsSent), ...recreatedIds.keys(), ...resurrections.map(r => r.tx.id),
      ]);
      if (sendFailure) {
        stage = "push-send";
        throw sendFailure.error;
      }
      const result: PushResult = {
        // Recreates are edits from the user's POV (they changed the time), so
        // count them as pushed operations, not as brand-new `created` rows.
        summary,
        operationNotice,
        pushed: updatedCount,
        created: createdCount,
        alreadySent,
        skipped,
        snapshotId,
      };
      set({
        serverTimestamp: nextCache.serverTimestamp,
        lastPushAt: nowIso,
        pushStatus: "ok",
        pushError: null,
        lastPushResult: result,
      });
      // Отправка прошла — серия её ошибок закончилась (запись остаётся).
      await settlePushFailure();
      return result;
    } catch (e) {
      await saveIssues?.();
      const prev = get().pushFailure;
      const failure = describeFailure(e, {
        kind: "push",
        stage,
        streak: (prev?.streak ?? 0) + 1,
        version: __APP_VERSION__,
      });
      logFailure(failure);
      const parts: string[] = [];
      if (confirmedTxs.size > 0) parts.push(`Операций отправлено до сбоя: ${formatNum(confirmedTxs.size)}.`);
      if (alreadySent > 0) parts.push(`Уже в облаке: ${formatNum(alreadySent)}.`);
      const progress = parts.join(" ");
      const msg = [...parts, friendlyFailure(failure)].join(" ");
      const summary = stage === "push-apply" ? "Не удалось подтвердить отправку правок" : "Не удалось отправить правки";
      set({ pushStatus: "error", pushError: [...parts, failureNotice(failure)].join(" "), pushFailure: failure });
      void db.saveJSON(PUSH_FAILURE_KEY, failure).catch(() => {});
      await useSyncLogStore.getState().append({
        kind: "push",
        status: "error",
        title: "Отправка правок",
        summary: progress || `${summary}${failure.status ? ` (HTTP ${failure.status})` : ""}`,
        error: `${msg}\n${failureImpact(failure)}\n${failureDetails(failure)}`,
        durationMs: Date.now() - pushStartedAt,
      }, pushLogId);
      throw e;
    }
  }),

  setAutoSync: async (enabled, value, unit) => {
    const v = Math.max(1, Math.floor(value));
    await Promise.all([
      db.saveJSON(AUTO_SYNC_ENABLED_KEY, enabled),
      db.saveJSON(AUTO_SYNC_VALUE_KEY, v),
      db.saveJSON(AUTO_SYNC_UNIT_KEY, unit),
    ]);
    set({ autoSyncEnabled: enabled, autoSyncValue: v, autoSyncUnit: unit });
  },

  runAutoSyncIfDue: async () => {
    const s = get();
    // После ошибок — нарастающая пауза, а не попытка каждые 30 секунд;
    // ручная синхронизация её не ждёт.
    const due = autoSyncDue(
      {
        token: s.token,
        enabled: s.autoSyncEnabled,
        status: s.status,
        intervalMs: autoSyncToMs(s.autoSyncValue, s.autoSyncUnit),
        lastSyncAt: s.lastSyncAt,
        pullFailure: s.pullFailure,
      },
      Date.now()
    );
    if (!due) return false;
    try {
      const { edits, bases } = useEditsStore.getState();
      const before = new Set(pendingConflictIds(edits, bases, useDeletedStore.getState().conflicts));
      await get().sync();
      if (get().pushEnabled) {
        const queue = useEditsStore.getState();
        const held = pendingConflictIds(queue.edits, queue.bases, useDeletedStore.getState().conflicts);
        if (held.some(id => !before.has(id))) notifyConflicts(held.length);
      }
      return true;
    } catch {
      const { pullFailure, error } = get();
      notifyBackgroundFailure(s.pullFailure, pullFailure, error);
      return false;
    }
  },
}));


/** Не повторяем плашку, пока такое же уведомление видно или стоит в очереди. */
function notifyBackgroundFailure(
  previous: SyncFailure | null,
  current: SyncFailure | null,
  message: string | null
) {
  if (!current || current === previous) return;
  const text = message || failureNotice(current);
  const { toast: visible, queued } = useToastStore.getState();
  if (visible?.text === text || queued?.text === text) return;
  toast(text, { tone: "err" });
}

export function notifyConflicts(count: number) {
  toast(`Конфликт версий. Проверьте ${formatNum(count)} ${pluralRu(count, ["операцию", "операции", "операций"])} в очереди отправки.`, {
    tone: "err",
    action: { label: "К очереди", run: () => usePendingReviewStore.getState().open() },
  });
}

/** Одинаковая подсказка для ручной и фоновой отправки. */
export function notifyTransactionSkips(result: PushResult, aboveModal = false): boolean {
  const invalid = result.skipped.filter((s) => s.code === "debt-pair" || s.code === "transaction" || s.code === "held");
  const debtOnly = invalid.every((s) => s.code === "debt-pair");
  if (!invalid.length) {
    if (!result.skipped.length) return false;
    toast(`Пропущено правок: ${formatNum(result.skipped.length)}. Причины в журнале синхронизаций.`, { tone: "err", aboveModal });
    return true;
  }
  const count = invalid.length;
  const sent = result.pushed + result.created;
  const other = result.skipped.length - count;
  const conflict = invalid.some(s => s.reason === CONFLICT_REASON);
  const review = count > 1 || conflict;
  const operations = pluralRu(count, ["операцию", "операции", "операций"]);
  let instruction = `Проверьте ${formatNum(count)} ${operations} в очереди отправки.`;
  if (debtOnly) {
    instruction = count === 1
      ? "Замените долговой счёт на обычный."
      : `В очереди ${formatNum(count)} ${pluralRu(count, ["операция", "операции", "операций"])} с ошибкой. Замените долговой счёт на обычный.`;
  } else if (conflict) {
    instruction = count === 1 ? "На другом устройстве операцию изменили или удалили. Сравните версии." : "Конфликт версий. " + instruction;
  } else if (count === 1) {
    instruction = invalid[0].code === "held"
      ? "Исправьте операцию перед повторной отправкой."
      : "Дзен-мани не подтвердил операцию. Проверьте её данные.";
  }
  const text = [
    sent && `Отправлено: ${formatNum(sent)}.`,
    result.alreadySent && `Уже в облаке: ${formatNum(result.alreadySent)}.`,
    other && `Пропущено других правок: ${formatNum(other)}.`,
    instruction,
  ].filter(Boolean).join(" ");
  toast(text, {
    tone: "err", aboveModal,
    action: {
      label: review ? "К очереди" : "Исправить",
      run: () => usePendingReviewStore.getState().open(review ? undefined : invalid[0].id),
    },
  });
  return true;
}

export async function pushInBackground(notifySuccess = false) {
  const zen = useZenmoneyStore.getState();
  try {
    const result = await zen.pushPendingEdits();
    // Уже показали отказ. Пока операцию не исправили, фоновая отправка её не повторяет.
    if (!notifySuccess && result.skipped.every(s => s.code === "held")) return;
    if (!notifyTransactionSkips(result) && notifySuccess && result.summary && !useCloudSettingsStore.getState().error) {
      toast(result.operationNotice ?? sentNotice(result.summary), { tone: "ok" });
    }
  } catch {
    const { pushFailure, pushError } = useZenmoneyStore.getState();
    notifyBackgroundFailure(zen.pushFailure, pushFailure, pushError);
  }
}
