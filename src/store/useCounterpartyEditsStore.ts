// Pending changes to контрагенты (Zenmoney merchants) — the dictionary behind
// «Получатель» on an operation. A merchant is a trivial {id, user, title,
// changed} row, so the local overlay only needs three buckets:
//
//   • renames  — id → new title (existing cached merchant)
//   • created  — brand-new rows with a client-minted uuid
//   • deleted  — ids to remove (ride the generic ZenDeletion channel)
//   • merges   — duplicate id → survivor id; the operations move over first,
//                then the duplicate is deleted (see buildMerchantMergePush)
//
// Everything is persisted to IDB and flushed through the normal Push flow, then
// cleared per-id on success (the rows come back from the cloud on next sync).

import { type MergePlans, planRefs, pendingPlanSources, PLAN_PENDING, PLAN_CHANGED } from "../lib/merchantPlanMerge";
import { loadPlannedDeletions } from "./usePlannedDeletionsStore";
import { plannedCounterparties, PLAN_BLOCK } from "../lib/unusedCounterparties";
import { loadZenCache } from "../lib/zenmoneyCache";
import { loadDrafts } from "./useDraftsStore";
import { loadDeletedPayloads } from "./useDeletedPayloadsStore";
import { EDIT_STORE_KEYS, type TransactionEdit } from "./useEditsStore";
import type { EditBases } from "../lib/editBases";
import { loadPlanActions } from "./usePlanActionsStore";
import { create } from "zustand";
import * as db from "../lib/db";
import { serialQueue } from "../lib/serialQueue";
import { sameEntry, unchangedSince } from "../lib/pushQueue";

async function checkPlans(ids: string[], sources: string[] = [], approved?: MergePlans) {
  if (!ids.length && !sources.length) return;
  const [cache, actions] = await Promise.all([loadZenCache(), loadPlanActions()]);
  const linked = plannedCounterparties(cache ?? {}, actions);
  if (ids.some(id => linked.has(id))) throw new Error(PLAN_BLOCK);
  if (!sources.length) return;
  const refs = planRefs(cache ?? {}, new Set(sources));
  if (!sameEntry(refs, approved ?? {})) throw new Error(PLAN_CHANGED);
  const pending = pendingPlanSources(cache ?? {}, actions, Object.keys(await loadPlannedDeletions()), refs);
  if (sources.some(id => pending.has(id))) throw new Error(PLAN_PENDING);
}

export interface NewCounterparty {
  /** Fresh client-minted uuid — becomes the Zenmoney merchant id on push. */
  id: string;
  title: string;
}

// Цель могла понадобиться отдельной операции или плану уже после объединения.
async function hasPendingLinks(target: NewCounterparty) {
  const [drafts, deleted, plans, edits, bases] = await Promise.all([
    loadDrafts(), loadDeletedPayloads(), loadPlanActions(),
    db.loadJSON<Record<string, TransactionEdit>>(EDIT_STORE_KEYS[0]),
    db.loadJSON<EditBases>(EDIT_STORE_KEYS[2]),
  ]);
  return Object.values(drafts).some(t => t.merchant === target.id) ||
    Object.values(deleted).some(t => t.merchant === target.id) ||
    plannedCounterparties({}, plans).has(target.id) ||
    Object.entries(edits ?? {}).some(([id, edit]) => {
      const brand = bases?.[id]?.brand;
      const pin = brand?.selectedMerchantId ?? brand?.exactMerchantId;
      return pin ? pin === target.id : edit.brand?.trim() === target.title.trim();
    });
}

interface Persisted {
  mergePlans?: MergePlans;
  renames: Record<string, string>;
  created: NewCounterparty[];
  deleted: string[];
  /** Подмножество deleted из очистки. Удалять только пока запись пустая и название прежнее. */
  cleanup: Record<string, string>;
  /** Duplicate merchant id → the id that keeps the operations. */
  merges: Record<string, string>;
}

const KEY = "counterpartyEdits";

export interface CounterpartyChanges {
  mergePlans?: MergePlans;
  /** Создание и все переносы к новой записи сохраняются одной правкой очереди. */
  newTarget?: NewCounterparty;
  pairs?: { id: string; survivorId: string }[];
  removeIds?: string[];
  cleanup?: Record<string, string>;
}

interface State extends Persisted {
  applyChanges: (changes: CounterpartyChanges, expected?: State) => Promise<void>;
  loaded: boolean;
  hydrate: () => Promise<void>;
  /** Rename a cached merchant. Passing the cached title clears the overlay. */
  rename: (id: string, title: string | undefined) => Promise<void>;
  addNew: (item: NewCounterparty) => Promise<void>;
  /** Завести сразу нескольких — одна запись в IDB на всю пачку, иначе разбор
   *  получателей без контрагента писал бы файл по разу на строку. */
  addManyNew: (items: NewCounterparty[]) => Promise<void>;
  /** Rename an unpushed new counterparty. */
  renameNew: (id: string, title: string) => Promise<void>;
  /** Remove a counterparty: an unpushed draft is dropped outright, a cached one
   *  is queued for cloud deletion. */
  remove: (id: string) => Promise<void>;
  /**
   * Убрать сразу несколько НЕОТПРАВЛЕННЫХ черновиков — одной записью в базу.
   *
   * Для отмены импорта: партия завела контрагентов, партию откатывают. Здесь
   * никогда не ставится ZenDeletion — удалять в облаке нечего, записи туда
   * ещё не уезжали. Чужие id молча игнорируются.
   */
  removeManyNew: (ids: string[]) => Promise<void>;
  /** Undo a queued deletion — or a queued merge — of a cached counterparty. */
  restore: (id: string) => Promise<void>;
  /** Queue folding `id` into `survivorId`: the operations move over, then `id`
   *  is deleted. Both must be cached rows (a draft has nothing to move). */
  merge: (id: string, survivorId: string) => Promise<void>;
  /** Queue many merges at once — one IDB write for a whole dedupe sweep. */
  mergeMany: (pairs: { id: string; survivorId: string }[]) => Promise<void>;
  /** Drop entries that were successfully pushed. */
  clearPushed: (opts: {
    renamedIds?: string[];
    createdIds?: string[];
    deletedIds?: string[];
    mergedIds?: string[];
  }, sent?: Pick<Persisted, "renames" | "created"> & Partial<Pick<Persisted, "merges">>) => Promise<void>;
  clearAll: () => Promise<void>;
}

const EMPTY: Persisted = { renames: {}, created: [], deleted: [], cleanup: {}, merges: {} };

/** Действия по одному — без гонки «прочитал → записал» (lib/serialQueue). */
const queue = serialQueue();

export const useCounterpartyEditsStore = create<State>((set, get) => {
  async function persist(next: Persisted) {
    const refs = Object.entries(next.mergePlans ?? {}).filter(([id]) => next.merges[id]);
    if (refs.length) next.mergePlans = Object.fromEntries(refs);
    else delete next.mergePlans;
    await db.saveJSON(KEY, next);
    set({ ...next, mergePlans: next.mergePlans });
  }
  function snapshot(): Persisted {
    const s = get();
    return {
      renames: s.renames,
      created: s.created,
      deleted: s.deleted,
      cleanup: s.cleanup,
      merges: s.merges,
      mergePlans: s.mergePlans,
    };
  }

  return {
    ...EMPTY,
    loaded: false,

    hydrate: () => queue(async () => {
      const data = await db.loadJSON<Partial<Persisted>>(KEY);
      set({
        renames: data?.renames ?? {},
        created: Array.isArray(data?.created) ? data.created : [],
        cleanup: data?.cleanup ?? {},
      deleted: Array.isArray(data?.deleted) ? data.deleted : [],
        merges: data?.merges ?? {},
        mergePlans: data?.mergePlans,
        loaded: true,
      });
    }),

    rename: (id, title) => queue(async () => {
      const renames = { ...get().renames };
      if (title === undefined) delete renames[id];
      else renames[id] = title;
      await persist({ ...snapshot(), renames });
    }),

    addNew: (item) => queue(async () => {
      await persist({ ...snapshot(), created: [...get().created, item] });
    }),

    addManyNew: (items) => queue(async () => {
      if (items.length === 0) return;
      await persist({ ...snapshot(), created: [...get().created, ...items] });
    }),

    renameNew: (id, title) => queue(async () => {
      const created = get().created.map((c) => (c.id === id ? { ...c, title } : c));
      await persist({ ...snapshot(), created });
    }),

    removeManyNew: (ids) => queue(async () => {
      const drop = new Set(ids);
      const s = snapshot();
      if (Object.values(s.merges).some(id => drop.has(id))) throw new Error("Сначала отмените перенос операций");
      const created = s.created.filter((c) => !drop.has(c.id));
      if (created.length === s.created.length) return;
      await checkPlans(s.created.filter(c => drop.has(c.id)).map(c => c.id));
      const renames = { ...s.renames };
      for (const id of drop) delete renames[id];
      await persist({ ...s, renames, created });
    }),

    remove: (id) => get().applyChanges({ removeIds: [id] }),

    restore: (id) => queue(async () => {
      const s = snapshot();
      const merges = { ...s.merges };
      const wasMerged = merges[id] !== undefined;
      delete merges[id];
      if (!s.deleted.includes(id) && !wasMerged) return;
      const cleanup = { ...s.cleanup };
      delete cleanup[id];
      const target = s.created.find(c => c.id === s.merges[id]);
      if (target && !Object.values(merges).includes(target.id) && !await hasPendingLinks(target)) {
        s.created = s.created.filter(c => c.id !== target.id);
      }
      await persist({ ...s, merges, cleanup, deleted: s.deleted.filter((d) => d !== id) });
    }),

    merge: async (id, survivorId) => {
      await get().mergeMany([{ id, survivorId }]);
    },

    mergeMany: (pairs) => get().applyChanges({ pairs }),

    // Проверяем всю пачку перед единственной записью. Нельзя удалить цель
    // предыдущего объединения или построить цепочку, которую отвергнет push.
    applyChanges: ({ pairs = [], removeIds = [], cleanup = {}, newTarget, mergePlans }, expected) => queue(async () => {
      await checkPlans([...removeIds, ...Object.keys(cleanup)], pairs.map(p => p.id), mergePlans);
      if (expected && get() !== expected) throw new Error("Справочник изменился");
      const removed = new Set([...removeIds, ...Object.keys(cleanup)]);
      if (!pairs.length && !removed.size && !newTarget) return;
      const s = snapshot();
      const merges = { ...s.merges };
      const renames = { ...s.renames };
      const drafts = new Set(s.created.map(c => c.id));
      const deleted = new Set(s.deleted);
      const destinations = new Set([...Object.values(merges), ...pairs.map(p => p.survivorId)]);
      if (newTarget && (!newTarget.title.trim() || !newTarget.id || drafts.has(newTarget.id) ||
          !pairs.length || pairs.some(p => p.survivorId !== newTarget.id))) {
        throw new Error("Проверьте нового контрагента и выбранные записи");
      }
      for (const id of removed) {
        if (destinations.has(id) || merges[id]) throw new Error("Запись участвует в объединении");
        if (Object.hasOwn(cleanup, id) && (drafts.has(id) || deleted.has(id) || renames[id])) {
          throw new Error("Запись изменилась после выбора");
        }
        if (!drafts.has(id)) deleted.add(id);
        delete renames[id];
      }
      for (const { id, survivorId } of pairs) {
        if (destinations.has(id) || drafts.has(id) || drafts.has(survivorId) ||
            deleted.has(id) || deleted.has(survivorId) || merges[id] || merges[survivorId]) {
          throw new Error("Нельзя объединить выбранные записи");
        }
        merges[id] = survivorId;
        delete renames[id];
      }
      const created = removed.size ? s.created.filter(c => !removed.has(c.id)) : s.created;
      await persist({
        mergePlans: { ...s.mergePlans, ...mergePlans },
        renames, merges, deleted: [...deleted], cleanup: { ...s.cleanup, ...cleanup },
        created: newTarget ? [...created, newTarget] : created,
      });
    }),

    clearPushed: ({
      renamedIds = [],
      createdIds = [],
      deletedIds = [],
      mergedIds = [],
    }, sent) => queue(async () => {
      if (renamedIds.length + createdIds.length + deletedIds.length + mergedIds.length === 0) return;
      const s = snapshot();
      const renames = { ...s.renames };
      for (const id of sent ? unchangedSince(renamedIds, sent.renames, s.renames) : renamedIds) {
        delete renames[id];
      }
      const merges = { ...s.merges };
      for (const id of mergedIds) {
        if (!sent?.merges || sent.merges[id] === merges[id]) delete merges[id];
      }
      const createdDrop = new Set(createdIds);
      const sentCreated = sent && new Map(sent.created.map((item) => [item.id, item]));
      const deletedDrop = new Set(deletedIds);
      const cleanup = { ...s.cleanup };
      for (const id of deletedDrop) delete cleanup[id];
      await persist({
        renames,
        mergePlans: s.mergePlans,
        merges,
        created: s.created.filter((c) => !createdDrop.has(c.id) || (sentCreated && !sameEntry(c, sentCreated.get(c.id)))),
        cleanup,
        deleted: s.deleted.filter((d) => !deletedDrop.has(d)),
      });
    }),

    clearAll: () => queue(async () => {
      await persist({ ...EMPTY });
    }),
  };
});

/** How many counterparty changes are waiting to go to the cloud. Shared by the
 *  auto-push scheduler and the «В очереди» counter so both count the same way. */
export function countCounterpartyPending(s: Omit<Persisted, "cleanup">): number {
  return (
    Object.keys(s.renames).length +
    s.created.length +
    s.deleted.length +
    Object.keys(s.merges).length
  );
}

/** Read pending counterparty edits without a hook — for the push builders. */
export async function loadCounterpartyEdits(): Promise<Persisted> {
  const s = useCounterpartyEditsStore.getState();
  if (s.loaded)
    return {
      renames: s.renames,
      created: s.created,
      deleted: s.deleted,
      cleanup: s.cleanup,
      merges: s.merges,
      mergePlans: s.mergePlans,
    };
  const disk = await db.loadJSON<Partial<Persisted>>(KEY);
  return {
    renames: disk?.renames ?? {},
    created: Array.isArray(disk?.created) ? disk.created : [],
    cleanup: disk?.cleanup ?? {},
    deleted: Array.isArray(disk?.deleted) ? disk.deleted : [],
    merges: disk?.merges ?? {},
    mergePlans: disk?.mergePlans,
  };
}
