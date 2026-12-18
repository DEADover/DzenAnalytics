// Locally-deleted (hidden) transactions.
//
// Deleting a transaction in this app is a *soft* operation on the local
// side: we record the id in a persistent set and filter it out of every
// view (charts, tables, KPIs). The underlying record stays in
// `transactionsRaw` / IDB so a delete is reversible (restore) and so we
// still have the data needed to push a deletion to the cloud.
//
// Why a dedicated, monotonic set instead of just removing from the
// transactions array:
//   • API mode re-pulls the full state on every sync. A plain removal
//     would reappear on the next sync. A persistent id-set survives
//     re-mapping — the filter re-applies and the row stays hidden.
//   • When two-way sync (push) is on, the same set tells us which ids
//     still need a cloud-side deletion pushed.
//
// The set is never auto-pruned: even after a cloud deletion + resync
// (which yields a `deleted: true` tombstone the mapper already drops),
// keeping the id here is harmless and guarantees the row stays hidden
// in the gap between push and the next pull.

import { create } from "zustand";
import * as db from "../lib/db";
import { serialQueue } from "../lib/serialQueue";

import type { ZenTransaction } from "../lib/zenmoney";
import { sameTransaction } from "../lib/zenPushBatches";
import { useDeletedPayloadsStore } from "./useDeletedPayloadsStore";

const CONFLICTS = "deletionConflicts";
type Conflicts = Record<string, ZenTransaction>;
const KEY = "deletedTransactions";
/** Когда операцию спрятали — для раздела «Удалённые», где свежие удаления
 *  идут первыми. Отдельным ключом: старый список номеров читают и пушер, и
 *  бэкапы прежних версий. */
const AT_KEY = "deletedTransactionsAt";

interface DeletedState {
  /** Ids of transactions hidden locally. */
  deletedIds: string[];
  /** Fast membership lookups — kept in sync with `deletedIds`. */
  deletedSet: Set<string>;
  /**
   * Когда операция спрятана, мс. При возврате запись остаётся: вернули и
   * снова удалили — время перезапишется, передумали возвращать — сохранится.
   */
  deletedAt: Record<string, number>;
  conflicts: Conflicts;
  compareWithCloud: (rows: ZenTransaction[], snapshots: Conflicts) => Promise<void>;
  decide: (shown: ZenTransaction, remove: boolean) => Promise<boolean>;
  loaded: boolean;
  hydrate: () => Promise<void>;
  /** Hide a transaction. No-op if already hidden. */
  remove: (id: string) => Promise<void>;
  /**
   * Hide many at once — one IDB write + one store update.
   *
   * `keepTime` — спрятать снова, не трогая время удаления: так отменяется
   * ещё не отправленный возврат. Иначе операция, удалённая месяц назад,
   * после «Вернуть» и «Отменить» числилась бы удалённой сегодня.
   */
  removeMany: (ids: string[], opts?: { keepTime?: boolean }) => Promise<void>;
  /** Un-hide a previously deleted transaction. */
  restore: (id: string) => Promise<void>;
  /** Un-hide many at once — one IDB write + one store update. */
  restoreMany: (ids: string[]) => Promise<void>;
  /** Drop the whole hidden set (used by "clear local data"). */
  clearAll: () => Promise<void>;
  isDeleted: (id: string) => boolean;
}

/** Действия по одному — без гонки «прочитал → записал» (lib/serialQueue). */
const queue = serialQueue();

export const useDeletedStore = create<DeletedState>((set, get) => ({
  deletedIds: [],
  deletedSet: new Set(),
  deletedAt: {},
  conflicts: {},
  loaded: false,

  hydrate: () => queue(async () => {
    const [stored, at, conflicts] = await Promise.all([
      db.loadJSON<string[]>(KEY),
      db.loadJSON<Record<string, number>>(AT_KEY),
      db.loadJSON<Conflicts>(CONFLICTS),
    ]);
    const ids = Array.isArray(stored) ? stored : [];
    set({ deletedIds: ids, deletedSet: new Set(ids), deletedAt: at ?? {}, conflicts: conflicts ?? {}, loaded: true });
  }),

  compareWithCloud: (rows, snapshots) => queue(async () => {
    const { deletedSet, conflicts } = get();
    if (!deletedSet.size) return;
    const next: Conflicts = {};
    for (const row of rows) {
      if (row.deleted || !deletedSet.has(row.id)) continue;
      const base = snapshots[row.id];
      if (!base || !sameTransaction(base, row, true)) next[row.id] = row;
    }
    const ids = Object.keys(next);
    if (ids.length === Object.keys(conflicts).length &&
        ids.every(id => sameTransaction(next[id], conflicts[id], true))) return;
    await db.saveJSON(CONFLICTS, next);
    set({ conflicts: next });
  }),

  decide: (shown, remove) => queue(async () => {
    const { conflicts, deletedIds } = get();
    const id = shown.id;
    if (!sameTransaction(shown, conflicts[id], true)) return false;
    const next = { ...conflicts };
    delete next[id];
    const payloads = useDeletedPayloadsStore.getState();
    if (remove) {
      // Следующая отправка сверит именно ту версию, которую видел пользователь.
      await payloads.saveMany([shown]);
      await db.saveJSON(CONFLICTS, next);
      set({ conflicts: next });
    } else {
      const ids = deletedIds.filter(x => x !== id);
      await payloads.removeMany([id]);
      await Promise.all([db.saveJSON(KEY, ids), db.saveJSON(CONFLICTS, next)]);
      set({ deletedIds: ids, deletedSet: new Set(ids), conflicts: next });
    }
    return true;
  }),

  remove: async (id) => {
    await get().removeMany([id]);
  },

  removeMany: (toAdd, opts) => queue(async () => {
    const cur = get().deletedSet;
    const fresh = toAdd.filter((id) => !cur.has(id));
    if (fresh.length === 0) return;
    const ids = [...get().deletedIds, ...fresh];
    const now = Date.now();
    const deletedAt = { ...get().deletedAt };
    for (const id of fresh) {
      if (opts?.keepTime && id in deletedAt) continue;
      deletedAt[id] = now;
    }
    set({ deletedIds: ids, deletedSet: new Set(ids), deletedAt });
    await Promise.all([db.saveJSON(KEY, ids), db.saveJSON(AT_KEY, deletedAt)]);
  }),

  restore: (id) => get().restoreMany([id]),

  restoreMany: (toRestore) => queue(async () => {
    if (toRestore.length === 0) return;
    const drop = new Set(toRestore);
    const ids = get().deletedIds.filter((x) => !drop.has(x));
    if (ids.length === get().deletedIds.length) return;
    const conflicts = { ...get().conflicts };
    for (const id of drop) delete conflicts[id];
    set({ deletedIds: ids, deletedSet: new Set(ids), conflicts });
    await Promise.all([db.saveJSON(KEY, ids), db.saveJSON(CONFLICTS, conflicts)]);
  }),

  clearAll: () => queue(async () => {
    set({ deletedIds: [], deletedSet: new Set(), deletedAt: {}, conflicts: {} });
    await Promise.all([db.saveJSON(KEY, []), db.saveJSON(AT_KEY, {}), db.saveJSON(CONFLICTS, {})]);
  }),

  isDeleted: (id) => get().deletedSet.has(id),
}));

/** Read the hidden-id set without going through a hook — for the
 *  data-store pipeline and the push builder. Prefers the in-memory
 *  copy, falls back to disk before first hydrate. */
export async function loadDeletedSet(): Promise<Set<string>> {
  const s = useDeletedStore.getState();
  if (s.loaded) return s.deletedSet;
  const disk = await db.loadJSON<string[]>(KEY);
  return new Set(Array.isArray(disk) ? disk : []);
}
