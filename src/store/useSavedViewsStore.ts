import { create } from "zustand";
import * as db from "../lib/db";
import { recordAppError } from "../lib/appErrors";
import { emptyFilterValues, isEmptySnapshot, restoreFilters, snapshotFilters, type FilterSnapshot } from "./filterSnapshot";
import { normalizeWindowShift, useFiltersStore, type DatePreset } from "./useFiltersStore";

const ACTIVE_KEY = "activeSavedViewId";

export interface SavedView extends PeriodCriteria, FilterCriteria {
  id: string;
  name: string;
  /** Whether this filter also captures the PERIOD (month / range). When false,
   *  applying it leaves the current period untouched and changing the period
   *  never marks the filter «изменён». Optional for back-compat: filters saved
   *  before this flag existed always carried a period → treated as `true`. */
  includePeriod?: boolean;
  createdAt: string;
}

/** The mutable part of a saved filter (everything except identity). */
export type SavedViewInput = Omit<SavedView, "id" | "createdAt">;

/** «What» dimensions of a filter — everything EXCEPT the period. */
export type FilterCriteria = Partial<FilterSnapshot>;
/** Period dimensions of a filter. */
export interface PeriodCriteria {
  preset: DatePreset;
  from: string | null;
  to: string | null;
  monthYM?: string | null;
  windowShift?: number;
}

/** Canonical signature of the «what» dimensions — order-independent for the
 *  multi-selects, trimmed search. Two states with the same signature filter
 *  identically. */
export function whatSignature(c: FilterCriteria): string {
  const snapshot = snapshotFilters(restoreFilters(c)!);
  return JSON.stringify({ ...snapshot, search: snapshot.search.trim() });
}

export function periodSignature(p: PeriodCriteria): string {
  return JSON.stringify([p.preset, p.from, p.to, p.monthYM ?? null, normalizeWindowShift(p.preset, p.windowShift)]);
}

/** True when the live state still MATCHES the saved view (i.e. NOT «изменён»).
 *  Period is compared only when the view captures it (`includePeriod`). */
export function matchesView(
  view: SavedView,
  live: FilterCriteria & PeriodCriteria
): boolean {
  if (whatSignature(view) !== whatSignature(live)) return false;
  if ((view.includePeriod ?? true) && periodSignature(view) !== periodSignature(live))
    return false;
  return true;
}

/** True when the live state has ANY «what» filter set (≠ «Без фильтрации»). */
export function hasWhatFilters(c: FilterCriteria): boolean {
  return !isEmptySnapshot(snapshotFilters(restoreFilters(c)!));
}

function applyFilters(view: SavedView | null): void {
  useFiltersStore.setState(restoreFilters(view) ?? emptyFilterValues());
  if (view && (view.includePeriod ?? true)) {
    useFiltersStore.getState().setPeriod({
      preset: view.preset,
      from: view.from,
      to: view.to,
      monthYM: view.monthYM ?? null,
      windowShift: view.windowShift,
    });
  }
}

interface SavedViewsState {
  views: SavedView[];
  loaded: boolean;
  /** Активный пресет этого локального аккаунта или null для «Без фильтрации». */
  activeId: string | null;
  hydrate: () => Promise<void>;
  /** Create a filter; returns its new id (so the caller can mark it active). */
  add: (view: SavedViewInput) => Promise<string>;
  /** Overwrite a filter's captured settings (edit in place), keeping id/name. */
  update: (id: string, patch: Partial<SavedViewInput>) => Promise<void>;
  remove: (id: string) => Promise<void>;
  rename: (id: string, name: string) => Promise<void>;
  setActiveId: (id: string | null) => void;
  /** null — «Без фильтрации», отборы сбрасываются, период сохраняется. */
  apply: (view: SavedView | null) => void;
  resetAll: () => void;
  /** Заменить список целиком — перенос настроек между устройствами. */
  replaceAll: (items: readonly SavedView[]) => Promise<void>;
}

export function activeViewWithPeriod({ views, activeId }: SavedViewsState): SavedView | undefined {
  return views.find((v) => v.id === activeId && (v.includePeriod ?? true));
}

export const useSavedViewsStore = create<SavedViewsState>((set, get) => ({
  views: [],
  loaded: false,
  activeId: null,

  hydrate: async () => {
    const [savedViews, activeId] = await Promise.all([
      db.loadJSON<SavedView[]>("savedViews"),
      db.loadJSON<string>(ACTIVE_KEY),
    ]);
    if (get().loaded) return;
    const views = savedViews ?? [];
    const active = views.find((view) => view.id === activeId);
    if (active) applyFilters(active);
    set({ views, activeId: active?.id ?? null, loaded: true });
  },

  add: async (view) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const next: SavedView = { ...view, id, createdAt: new Date().toISOString() };
    const list = [...get().views, next];
    await db.saveJSON("savedViews", list);
    set({ views: list });
    return id;
  },

  update: async (id, patch) => {
    const list = get().views.map((v) => (v.id === id ? { ...v, ...patch } : v));
    await db.saveJSON("savedViews", list);
    set({ views: list });
  },

  remove: async (id) => {
    const list = get().views.filter((v) => v.id !== id);
    await db.saveJSON("savedViews", list);
    set({ views: list });
    if (get().activeId === id) get().setActiveId(null);
  },

  rename: async (id, name) => {
    const list = get().views.map((v) => (v.id === id ? { ...v, name } : v));
    await db.saveJSON("savedViews", list);
    set({ views: list });
  },

  setActiveId: (activeId) => {
    if (get().activeId === activeId) return;
    set({ activeId });
    void db.saveJSON(ACTIVE_KEY, activeId).catch((e) => recordAppError("сохранение активного фильтра", e));
  },

  apply: (view) => {
    applyFilters(view);
    get().setActiveId(view?.id ?? null);
  },

  resetAll: () => {
    useFiltersStore.getState().reset();
    get().setActiveId(null);
  },

  replaceAll: async (items) => {
    const list = items.filter((v) => v && typeof v.id === "string").map((v) => ({ ...v }));
    await db.saveJSON("savedViews", list);
    // Применённый вид могли удалить на другом устройстве — тогда снимаем
    // пометку, иначе панель показывала бы имя несуществующего фильтра.
    const activeId = get().activeId;
    set({ views: list });
    if (activeId && !list.some((v) => v.id === activeId)) get().setActiveId(null);
  },
}));
