/**
 * Решения синхронизации и отправки — отдельно от самих запросов.
 *
 * Стор Дзен-мани делает сеть, базу и журнал; что делать дальше — ждать,
 * отправлять, пропускать — решают эти функции. Так их можно проверить
 * тестом без браузера, а два места, которые решают одно и то же (таймер
 * «Авто» и отправка «При синхронизации»), не расходятся.
 */

import type { PushMode, SyncStatus } from "../store/useZenmoneyStore";
import type { ZenDeletion, ZenTransaction } from "./zenmoney";
import { nextAutoRetryAt, type SyncFailure } from "./syncDiagnostics";

/** Как часто перепроверять, пока отправку что-то держит, мс. */
export const PUSH_RECHECK_MS = 500;

export function isSyncBusy(status: SyncStatus): boolean {
  return status === "queued" || status === "checking" || status === "syncing";
}

export type PushGate = { action: "go" } | { action: "drop" } | { action: "wait"; ms: number };

/**
 * Можно ли автоматической отправке уходить прямо сейчас.
 *
 * - Висит плашка «Отменить» — ждём: отменённое не должно успеть уйти в
 *   облако. Проверяем часто — плашку могут закрыть раньше.
 * - Режим сменили, пока ждали, — отправку бросаем.
 * - Идёт другая отправка — ждём её конца: правка, сделанная по ходу, в тот
 *   запрос не попала.
 * - Всё, что ждало, отменили, — отправлять нечего.
 */
export function pushGate(a: {
  /** Режим, ради которого отправка запланирована. */
  want: PushMode;
  mode: PushMode;
  holdLeft: number;
  pushStatus: SyncStatus;
  pending: boolean;
}): PushGate {
  if (a.holdLeft > 0) return { action: "wait", ms: Math.min(a.holdLeft, PUSH_RECHECK_MS) };
  if (a.mode !== a.want) return { action: "drop" };
  if (a.pushStatus === "syncing") return { action: "wait", ms: PUSH_RECHECK_MS };
  if (!a.pending) return { action: "drop" };
  return { action: "go" };
}

/**
 * Пора ли синхронизации по расписанию. Не пора — без токена, при выключенном
 * расписании, во время идущей синхронизации, раньше интервала и во время
 * паузы после ошибок (1 → 2 → 5 → 15 → 30 мин).
 */
export function autoSyncDue(
  s: {
    token: string | null;
    enabled: boolean;
    status: SyncStatus;
    intervalMs: number;
    lastSyncAt: string | null;
    pullFailure: SyncFailure | null;
  },
  now: number
): boolean {
  if (!s.token || !s.enabled) return false;
  if (isSyncBusy(s.status)) return false;
  const lastMs = s.lastSyncAt ? new Date(s.lastSyncAt).getTime() : 0;
  if (now - lastMs < s.intervalMs) return false;
  const retryAt = nextAutoRetryAt(s.pullFailure);
  return retryAt === null || now >= retryAt;
}

/**
 * Можно ли закончить синхронизацию сразу: облако ничего не прислало, а у нас
 * уже всё есть. Нельзя без кэша (первый заход или полная), при дозапросе по
 * новой версии схемы, пока лента пуста — её ещё надо собрать из кэша, — и
 * пока лента собрана не из нынешнего кэша: кэш ушёл вперёд (отправка правок
 * забрала изменения облака, синхронизацию оборвали), и облако их уже не
 * пришлёт.
 */
export function canSkipEmptySync(a: {
  hasCache: boolean;
  backfill: number;
  diffEmpty: boolean;
  haveTransactions: boolean;
  feedCurrent: boolean;
}): boolean {
  return a.hasCache && a.backfill === 0 && a.diffEmpty && a.haveTransactions && a.feedCurrent;
}

/** Удаление может прийти и в transaction, и в deletion. Не считаем его обновлением. */
export function syncCounts(diff: {
  deletion?: Pick<ZenDeletion, "object" | "id">[];
  transaction: Pick<ZenTransaction, "id" | "deleted">[];
}) {
  const removed = new Set((diff.deletion ?? []).map(d => d.object + ":" + d.id));
  for (const t of diff.transaction ?? []) if (t.deleted) removed.add("transaction:" + t.id);
  let changed = 0;
  for (const t of diff.transaction ?? []) if (!removed.has("transaction:" + t.id)) changed++;
  let deletedTransactions = 0;
  for (const key of removed) if (key.startsWith("transaction:")) deletedTransactions++;
  return { changed, deleted: removed.size, deletedTransactions };
}

/** Удаляться могут также счета, категории и другие записи. */
export function syncSummary(isFull: boolean, changed: number, deleted: number, fmt: (n: number) => string, conflicts = 0, other = false): string {
  if (conflicts) return `Конфликтов: ${fmt(conflicts)} · Проверьте очередь отправки`;
  if (isFull) return "Загружено заново";
  if (changed === 0 && deleted === 0) return other ? "Данные обновлены" : "Без изменений";
  return [
    changed && `Получено операций: ${fmt(changed)}`,
    deleted && `Удалено записей: ${fmt(deleted)}`,
  ].filter(Boolean).join(" · ");
}

/** Удачная синхронизация обнуляет серию ошибок, саму запись оставляет. */
export function settleFailure(prev: SyncFailure | null): SyncFailure | null {
  return prev && prev.streak > 0 ? { ...prev, streak: 0 } : prev;
}
