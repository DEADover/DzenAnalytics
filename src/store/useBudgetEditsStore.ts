// Pending plan changes to push back to Zenmoney «Планы». Keyed by the budget
// edit id (kind, category, subcategory, month). Works like useTagEditsStore:
// the overlay is flushed to the cloud through the normal Push flow (so it obeys
// the Settings push mode), then cleared. Each entry carries the full edit so
// the push builder can resolve it without re-deriving from budget lines.

import { create } from "zustand";
import * as db from "../lib/db";
import { serialQueue } from "../lib/serialQueue";
import { unchangedSince } from "../lib/pushQueue";
import {
  budgetEditId,
  applyBudgetSkipBump,
  type BudgetEdit,
} from "../lib/zenmoneyPush";

const KEY = "budgetEdits";

interface State {
  edits: Record<string, BudgetEdit>;
  loaded: boolean;
  hydrate: () => Promise<void>;
  /** Queue (or replace) a pending plan change for one (tag, month). */
  queue: (edit: BudgetEdit) => Promise<void>;
  /** Queue several at ONE write. `queue` in a loop loses all but the last: each
   *  call reads the list before its neighbour has written it back. */
  queueMany: (edits: BudgetEdit[]) => Promise<void>;
  clearMany: (ids: string[], snapshot?: Record<string, BudgetEdit>) => Promise<void>;
  /** Increment the skip counter on each id; DROP any that reach `max` retries.
   *  Returns the dropped ids (for logging). Used to purge edits whose tag no
   *  longer exists in Дзен so they don't retry on every sync forever. */
  bumpSkips: (ids: string[], max: number) => Promise<string[]>;
  clearAll: () => Promise<void>;
}

/** Действия по одному — без гонки «прочитал → записал» (lib/serialQueue). */
const queue = serialQueue();

export const useBudgetEditsStore = create<State>((set, get) => ({
  edits: {},
  loaded: false,

  hydrate: () => queue(async () => {
    const data = await db.loadJSON<Record<string, BudgetEdit>>(KEY);
    set({ edits: data || {}, loaded: true });
  }),

  queue: (edit) => queue(async () => {
    const next = { ...get().edits, [budgetEditId(edit)]: edit };
    await db.saveJSON(KEY, next);
    set({ edits: next });
  }),

  queueMany: (edits) => queue(async () => {
    if (edits.length === 0) return;
    const next = { ...get().edits };
    for (const edit of edits) next[budgetEditId(edit)] = edit;
    await db.saveJSON(KEY, next);
    set({ edits: next });
  }),

  clearMany: (ids, snapshot) => queue(async () => {
    if (snapshot) ids = unchangedSince(ids, snapshot, get().edits);
    if (ids.length === 0) return;
    const next = { ...get().edits };
    let changed = false;
    for (const id of ids) {
      if (id in next) {
        delete next[id];
        changed = true;
      }
    }
    if (!changed) return;
    await db.saveJSON(KEY, next);
    set({ edits: next });
  }),

  bumpSkips: (ids, max) => queue(async () => {
    if (ids.length === 0) return [];
    const { edits: next, dropped, changed } = applyBudgetSkipBump(
      get().edits,
      ids,
      max
    );
    if (!changed) return [];
    await db.saveJSON(KEY, next);
    set({ edits: next });
    return dropped;
  }),

  clearAll: () => queue(async () => {
    await db.saveJSON(KEY, {});
    set({ edits: {} });
  }),
}));

/** Read budget edits without a hook — for the push builder. */
export async function loadBudgetEdits(): Promise<Record<string, BudgetEdit>> {
  const s = useBudgetEditsStore.getState();
  if (s.loaded) return s.edits;
  const disk = await db.loadJSON<Record<string, BudgetEdit>>(KEY);
  return disk || {};
}
