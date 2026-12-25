// Per-transaction local overrides. The overlay is applied AFTER all
// canonical post-processing (rates, category rules), so user
// edits "win" against everything else.
//
// In CSV mode they are the only way to fix anything. In API mode they
// survive subsequent diffs (the mapper produces a fresh Transaction
// from server data, the overlay re-applies on top). Push-to-Zenmoney
// is intentionally NOT implemented here — it's a separate feature.

import { create } from "zustand";
import * as db from "../lib/db";
import { serialQueue } from "../lib/serialQueue";
import { changedFields, sameEntry, unchangedSince } from "../lib/pushQueue";
import type { Transaction } from "../types";
import {
  forgetOrigins,
  markRuleFields,
  markUserFields,
  seedOrigins,
  type EditOrigins,
} from "../lib/editOrigins";
import { compareEdit, forgetBases, groupOf, pinnedMerchantId, recordBases, resolveEdit, type EditBases, type EditConflict } from "../lib/editBases";
import type { ExactLink } from "../lib/exactCounterparties";

// Whitelisted editable fields. Keeping it explicit avoids accidentally
// stomping derived fields like `amountBase` (we recompute that ourselves).
export type EditableField =
  | "date"
  // Operation timestamp (ISO). Edited via the «Время» field — Zenmoney has no
  // separate time column, so the time-of-day lives in `created`/`createdAt`.
  | "createdAt"
  | "category"
  | "subcategory"
  | "categoryFull"
  | "payee"
  // Zenmoney-curated brand (separate from raw payee). Lets the user
  // override or set a brand when working with API data, and provides
  // a way to attach brands manually on CSV imports.
  | "brand"
  | "comment"
  | "amount"
  | "currency"
  | "account"
  // Номера счетов к названиям выше — по ним правка уходит в Дзен-мани:
  // у двух счетов может быть одно название.
  | "accountId"
  | "outcomeAccountId"
  | "incomeAccountId"
  | "accountKey"
  | "outcomeAccountKey"
  | "incomeAccountKey"
  // Transfer-aware fields. Editing `kind` lets the user fix
  | "kind"
  // misclassified expense/income/transfer rows; the two side-fields
  | "outcomeAccount"
  // are required to keep both legs of a transfer in sync.
  | "incomeAccount"
  // Destination-leg amount/currency — only meaningful for a cross-currency
  // transfer, where the two legs hold different sums in their own currencies.
  | "incomeAmount"
  | "incomeCurrency"
  // Снятие пометки «новая»: в Дзен-мани это поле `viewed`. Держим его здесь,
  // а не отдельным хранилищем, чтобы отметка ехала в облако тем же путём, что
  // и обычная правка, и так же откатывалась построчно.
  | "unseen"
  // Вторая и следующие категории (#69). Правятся в карточке операции, когда
  // теги ведутся категориями, и уезжают в Дзен-мани следом за основной.
  | "extraCategories";

export type TransactionEdit = Partial<Pick<Transaction, EditableField>>;

/**
 * Кто пишет правку. По умолчанию — человек: руками правят из десятка мест, а
 * правила ровно из двух, и явную пометку проще требовать от них.
 */
export type EditOrigin = "user" | "rule";

interface EditsState {
  edits: Record<string, TransactionEdit>;
  /** Поля, записанные правилами (см. `lib/editOrigins`). */
  origins: EditOrigins;
  /** От какой версии облака сделана каждая правка (см. `lib/editBases`). */
  bases: EditBases;
  loaded: boolean;
  hydrate: () => Promise<void>;
  linkExact: (links: ExactLink[]) => Promise<number>;
  setEdit: (id: string, patch: TransactionEdit, origin?: EditOrigin) => Promise<void>;
  /** Apply the same patch to many transactions at once — one IDB write
   *  + one store update (so the pipeline re-runs / auto-push fires once,
   *  not N times). */
  setEditMany: (ids: string[], patch: TransactionEdit, origin?: EditOrigin) => Promise<void>;
  /** Apply a DIFFERENT patch per transaction — one IDB write + one store
   *  update. Used by bulk «Дополнить комментарий», where each row gets its
   *  own merged comment. Atomic, so no sequential-write race. */
  setEditEach: (
    patches: Record<string, TransactionEdit>,
    origin?: EditOrigin,
    selectedMerchantId?: string | ReadonlyMap<string, string>
  ) => Promise<void>;
  clearEdit: (id: string) => Promise<void>;
  /** Drop many edits at once (one IDB write). Used to prune orphaned edits —
   *  overrides whose transaction no longer exists in the dataset (e.g. after
   *  switching CSV → API, where ids change), so they can neither apply nor push. */
  clearMany: (ids: string[], snapshot?: Readonly<Record<string, TransactionEdit>>) => Promise<void>;
  acknowledge: (ids: string[], sent: Readonly<Record<string, TransactionEdit>>, sentBases?: EditBases) => Promise<void>;
  clearAll: () => Promise<void>;
  /** Снимок правок и их авторов — чтобы потом вернуть ровно как было. */
  snapshot: (ids: readonly string[]) => EditsSnapshot;
  /** Вернуть правки этих операций к снимку: была правка — она, не было — никакой. */
  restore: (snap: EditsSnapshot) => Promise<void>;
  compareWithServer: (
    serverOf: (id: string) => Transaction | undefined,
    settle: boolean, missing?: ReadonlySet<string>
  ) => Promise<Pick<EditsState, "edits" | "bases">>;
  resolveConflict: (
    id: string, choice: "local" | "cloud", shown: EditConflict, local: TransactionEdit
  ) => Promise<boolean>;
}

export interface EditsSnapshot {
  edits: Record<string, TransactionEdit | undefined>;
  origins: Record<string, EditableField[] | undefined>;
  bases: EditBases;
}

const KEY = "transactionEdits";
const ORIGINS_KEY = "transactionEditOrigins";
const BASES_KEY = "transactionEditBases";

/** Ключи, под которыми лежит очередь правок: для снимков, вкладок и бэкапа. */
export const EDIT_STORE_KEYS = [KEY, ORIGINS_KEY, BASES_KEY] as const;

/**
 * Операции, поверх которых кладутся правки, — без самих правок. Задаёт стор
 * данных (он импортирует этот, а не наоборот).
 */
let serverLookup: () => (id: string) => Transaction | undefined = () => () => undefined;
export function setEditBaseSource(fn: () => (id: string) => Transaction | undefined): void {
  serverLookup = fn;
}

/** Записать правки, карту происхождения и версии одним заходом. */
async function persist(
  edits: Record<string, TransactionEdit>,
  origins: EditOrigins,
  bases: EditBases
): Promise<void> {
  await Promise.all([db.saveJSON(KEY, edits), db.saveJSON(ORIGINS_KEY, origins), db.saveJSON(BASES_KEY, bases)]);
}

/** Разметить поля патча по автору. */
function trace(
  origins: EditOrigins,
  id: string,
  patch: TransactionEdit,
  origin: EditOrigin
): EditOrigins {
  const fields = Object.keys(patch) as EditableField[];
  return origin === "rule"
    ? markRuleFields(origins, id, fields)
    : markUserFields(origins, id, fields);
}

/**
 * Ручные исправления категории и контрагента — в журнал подсказок правил
 * (`lib/ruleSuggestions`). Правка уйдёт в Дзен-мани и исчезнет из очереди, а
 * по журналу видно, что человек делает одно и то же раз за разом.
 */
type UserEditListener = (before: Transaction, patch: TransactionEdit, at: number) => void;
/**
 * Кто слушает ручные правки. Задаёт стор данных — как `setEditBaseSource`:
 * этот стор лежит в самом низу, и прямой импорт журнала подсказок отсюда
 * замыкал круг модулей — собранная панель падала на старте (v1.29.0).
 */
let userEditListener: UserEditListener | null = null;
export function setUserEditListener(fn: UserEditListener): void {
  userEditListener = fn;
}

function noteCorrections(
  patches: Record<string, TransactionEdit>,
  prev: Record<string, TransactionEdit>,
  origin: EditOrigin,
  now: number
): void {
  if (origin !== "user" || !userEditListener) return;
  const serverOf = serverLookup();
  for (const [id, patch] of Object.entries(patches)) {
    const raw = serverOf(id);
    // Операция, какой её видели до этой правки: облако плюс прежние правки.
    if (raw) userEditListener({ ...raw, ...prev[id] }, patch, now);
  }
}

/** Действия по одному — без гонки «прочитал → записал» (lib/serialQueue). */
const queue = serialQueue();

export const useEditsStore = create<EditsState>((set, get) => ({
  edits: {},
  origins: {},
  bases: {},
  loaded: false,

  hydrate: () => queue(async () => {
    const [data, saved, bases] = await Promise.all([
      db.loadJSON<Record<string, TransactionEdit>>(KEY),
      db.loadJSON<EditOrigins>(ORIGINS_KEY),
      db.loadJSON<EditBases>(BASES_KEY),
    ]);
    const edits = data || {};
    // Карты ещё нет — размечаем накопленное как записанное правилами: так для
    // существующих данных ничего не меняется (см. `seedOrigins`).
    const origins = saved ?? seedOrigins(edits);
    if (!saved && Object.keys(origins).length > 0) await db.saveJSON(ORIGINS_KEY, origins);
    // Правки, сделанные до меток версии, меток не имеют — они, как и раньше,
    // накладываются поверх облака.
    set({ edits, origins, bases: bases ?? {}, loaded: true });
  }),

  setEdit: (id, patch, origin = "user") => queue(async () => {
    noteCorrections({ [id]: patch }, get().edits, origin, Date.now());
    const next = { ...get().edits, [id]: { ...get().edits[id], ...patch } };
    const origins = trace(get().origins, id, patch, origin);
    const bases = recordBases(get().bases, id, patch, serverLookup()(id), Date.now());
    await persist(next, origins, bases);
    set({ edits: next, origins, bases });
  }),

  setEditMany: (ids, patch, origin = "user") => queue(async () => {
    if (ids.length === 0) return;
    const prev = get().edits;
    const next = { ...prev };
    let origins = get().origins;
    let bases = get().bases;
    const serverOf = serverLookup();
    const now = Date.now();
    noteCorrections(Object.fromEntries(ids.map((id) => [id, patch])), prev, origin, now);
    for (const id of ids) {
      next[id] = { ...prev[id], ...patch };
      origins = trace(origins, id, patch, origin);
      bases = recordBases(bases, id, patch, serverOf(id), now);
    }
    await persist(next, origins, bases);
    set({ edits: next, origins, bases });
  }),

  // Не обучаем подсказки правил на автоматических совпадениях. Все версии
  // записываем одним проходом, в том числе при разборе всей истории.
  linkExact: (links) => queue(async () => {
    const edits = { ...get().edits };
    const bases = { ...get().bases };
    const serverOf = serverLookup();
    const at = Date.now();
    let count = 0;
    for (const { id, title, merchant } of links) {
      const server = serverOf(id);
      if (!server || server.brand || server.payee?.trim() !== title) continue;
      const prev = edits[id];
      if (prev?.brand !== undefined || prev?.payee !== undefined || prev?.kind !== undefined || bases[id]?.conflict) continue;
      edits[id] = { ...prev, brand: title };
      bases[id] = {
        ...bases[id],
        payee: { base: server.payee, at },
        brand: { base: server.brand, at, exactMerchantId: merchant, baseMerchantId: server.originalMerchantId ?? null },
      };
      count++;
    }
    if (count) {
      await persist(edits, get().origins, bases);
      set({ edits, bases });
    }
    return count;
  }),

  setEditEach: (patches, origin = "user", selectedMerchantId) => queue(async () => {
    const ids = Object.keys(patches);
    if (ids.length === 0) return;
    const prev = get().edits;
    const next = { ...prev };
    let origins = get().origins;
    let bases = get().bases;
    const serverOf = serverLookup();
    const now = Date.now();
    noteCorrections(patches, prev, origin, now);
    for (const id of ids) {
      next[id] = { ...prev[id], ...patches[id] };
      origins = trace(origins, id, patches[id], origin);
      bases = recordBases(bases, id, patches[id], serverOf(id), now);
      const brand = bases[id]?.brand;
      const merchant = typeof selectedMerchantId === "string" ? selectedMerchantId : selectedMerchantId?.get(id);
      if (merchant && patches[id].brand && brand) brand.selectedMerchantId = merchant;
    }
    await persist(next, origins, bases);
    set({ edits: next, origins, bases });
  }),

  clearEdit: (id) => queue(async () => {
    const next = { ...get().edits };
    delete next[id];
    const origins = forgetOrigins(get().origins, [id]);
    const bases = forgetBases(get().bases, [id]);
    await persist(next, origins, bases);
    set({ edits: next, origins, bases });
  }),

  // Пока ждали ответ, пользователь мог ещё раз изменить ту же операцию.
  // Следующую правку сравниваем с подтверждённой версией. Поля, которых
  // в запросе не было, по-прежнему проверяем относительно их исходной версии.
  acknowledge: (ids, sent, sentBases) => queue(async () => {
    if (!ids.length) return;
    const edits = { ...get().edits };
    const bases = { ...get().bases };
    const origins = { ...get().origins };
    for (const id of ids) {
      if (!edits[id] || !sent[id]) continue;
      const changed = changedFields(sent[id], edits[id]);
      const sentMerchantId = pinnedMerchantId(sentBases?.[id]);
      if (sentBases && edits[id].brand && sentMerchantId !== pinnedMerchantId(bases[id])) {
        changed.brand = edits[id].brand;
      }
      const pending = new Set((Object.keys(changed) as EditableField[]).flatMap(groupOf));
      if (!pending.size) {
        delete edits[id];
        delete bases[id];
        delete origins[id];
        continue;
      }
      const keep = { ...edits[id] };
      const version = { ...bases[id] };
      for (const f of Object.keys(sent[id]) as EditableField[]) {
        if (pending.has(f)) version[f] = {
          ...version[f], base: sent[id][f], at: version[f]?.at ?? Date.now(),
          ...(f === "brand" && { baseMerchantId: sentMerchantId }),
        };
        else {
          delete keep[f];
          for (const key of groupOf(f)) delete version[key];
        }
      }
      const rules = origins[id]?.filter(f => pending.has(f));
      if (rules?.length) origins[id] = rules;
      else delete origins[id];
      edits[id] = keep;
      bases[id] = version;
    }
    await persist(edits, origins, bases);
    set({ edits, origins, bases });
  }),

  clearMany: (requested, snapshot) => queue(async () => {
    // Проверяем версию внутри очереди, когда предыдущая запись уже завершилась.
    const ids = snapshot ? unchangedSince(requested, snapshot, get().edits) : requested;
    if (ids.length === 0) return;
    const next = { ...get().edits };
    for (const id of ids) delete next[id];
    const origins = forgetOrigins(get().origins, ids);
    const bases = forgetBases(get().bases, ids);
    await persist(next, origins, bases);
    set({ edits: next, origins, bases });
  }),

  clearAll: () => queue(async () => {
    await persist({}, {}, {});
    set({ edits: {}, origins: {}, bases: {} });
  }),

  snapshot: (ids) => {
    const { edits, origins, bases } = get();
    const snap: EditsSnapshot = { edits: {}, origins: {}, bases: {} };
    for (const id of ids) {
      snap.edits[id] = edits[id] ? { ...edits[id] } : undefined;
      snap.origins[id] = origins[id] ? [...origins[id]] : undefined;
      if (bases[id]) snap.bases[id] = { ...bases[id] };
    }
    return snap;
  },

  restore: (snap) => queue(async () => {
    const edits = { ...get().edits };
    const origins = { ...get().origins };
    const bases = { ...get().bases };
    for (const id of Object.keys(snap.edits)) {
      const e = snap.edits[id];
      if (e) edits[id] = e;
      else delete edits[id];
      const o = snap.origins[id];
      if (o) origins[id] = o;
      else delete origins[id];
      const b = snap.bases?.[id];
      if (b) bases[id] = b;
      else delete bases[id];
    }
    await persist(edits, origins, bases);
    set({ edits, origins, bases });
  }),

  compareWithServer: (serverOf, settle, missing) => queue(async () => {
    const { edits, origins, bases } = get();
    const next = { ...edits };
    const versions = { ...bases };
    let authors = origins;
    let changed = false;
    const original = serverLookup();
    for (const [id, edit] of Object.entries(edits)) {
      const server = serverOf(id);
      if (!server) {
        // Отсутствие в частичной выборке ещё не означает удаление.
        if (missing?.has(id) && !bases[id]?.conflict?.deleted) {
          const deleted = original(id);
          if (deleted) {
            versions[id] = { ...bases[id], conflict: {
              deleted, fields: Object.keys(edit) as EditableField[], cloud: {},
            } };
            changed = true;
          }
        }
        continue;
      }
      // Для старых правок без меток берём исходную строку до обновления ленты.
      const base = bases[id] ?? recordBases({}, id, edit, original(id), Date.now())[id] ?? {};
      const { confirmed, conflict } = compareEdit(edit, base, server);
      if (sameEntry(base.conflict, conflict) && !(settle && confirmed.size)) continue;
      changed = true;
      const version = { ...base, conflict };
      versions[id] = version;
      if (!settle || !confirmed.size) continue;
      const keep = { ...edit };
      for (const f of confirmed) {
        delete keep[f];
        for (const key of groupOf(f)) delete version[key];
      }
      authors = markUserFields(authors, id, [...confirmed]);
      if (Object.keys(keep).length) next[id] = keep;
      else {
        delete next[id];
        delete versions[id];
      }
    }
    if (changed) {
      await persist(next, authors, versions);
      set({ edits: next, origins: authors, bases: versions });
    }
    return { edits: next, bases: versions };
  }),

  resolveConflict: (id, choice, shown, local) => queue(async () => {
    const current = get();
    const version = current.bases[id];
    if (!sameEntry(version?.conflict, shown) || !sameEntry(current.edits[id], local)) return false;
    if (shown.deleted && choice === "local") return false;
    const result = resolveEdit(local, version, choice);
    const edits = { ...current.edits, [id]: result.edit };
    const bases = { ...current.bases, [id]: result.base };
    if (!Object.keys(result.edit).length) {
      delete edits[id];
      delete bases[id];
    }
    const origins = markUserFields(current.origins, id, shown.fields);
    await persist(edits, origins, bases);
    set({ edits, origins, bases });
    return true;
  }),
}));
