/**
 * Память фильтра между сессиями (issue #79).
 *
 * Текущее состояние фильтра жило только до перезагрузки вкладки: сторонний
 * стор без диска, и в бэкап класть было нечего. Здесь появляется снимок,
 * который переживает перезагрузку и едет вместе с остальными настройками.
 *
 * Период в снимок ручных отборов не входит. Если при запуске есть активный
 * пресет, приложение применяет его после снимка. Пресет помнит период,
 * когда при сохранении был выбран флажок `includePeriod`.
 *
 * По умолчанию память ручных отборов выключена.
 */

import { create } from "zustand";
import * as db from "../lib/db";
import { useFiltersStore } from "./useFiltersStore";
import { isEmptySnapshot, restoreFilters, snapshotFilters, type FilterSnapshot } from "./filterSnapshot";

const KEY = "filterMemory";

/** Что лежит в базе под `filterMemory`. */
export interface FilterMemory {
  enabled: boolean;
  snapshot: FilterSnapshot | null;
}

/** Пауза перед записью: фильтр меняется на каждую букву в поиске. */
const SAVE_DELAY = 500;

interface FilterMemoryState {
  enabled: boolean;
  loaded: boolean;
  hydrate: () => Promise<void>;
  setEnabled: (on: boolean) => Promise<void>;
  /** Следить за фильтром и складывать его на диск. Возвращает отписку. */
  watch: () => () => void;
}

export const useFilterMemoryStore = create<FilterMemoryState>((set, get) => ({
  enabled: false,
  loaded: false,

  hydrate: async () => {
    const data = await db.loadJSON<FilterMemory>(KEY);
    const enabled = data?.enabled === true;
    set({ enabled, loaded: true });
    if (!enabled) return;
    const values = restoreFilters(data?.snapshot);
    // Период не трогаем: его согласует `resetToCurrentPeriod` в App.
    if (values) useFiltersStore.setState(values);
  },

  setEnabled: async (on) => {
    // Выключили — снимок стираем сразу, чтобы он не уехал в следующий бэкап
    // и не всплыл через полгода при восстановлении.
    const snapshot = on ? snapshotFilters(useFiltersStore.getState()) : null;
    await db.saveJSON(KEY, {
      enabled: on,
      snapshot: snapshot && !isEmptySnapshot(snapshot) ? snapshot : null,
    } satisfies FilterMemory);
    set({ enabled: on });
  },

  watch: () => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = useFiltersStore.subscribe((state) => {
      if (!get().enabled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const snapshot = snapshotFilters(state);
        void db.saveJSON(KEY, {
          enabled: true,
          snapshot: isEmptySnapshot(snapshot) ? null : snapshot,
        } satisfies FilterMemory);
      }, SAVE_DELAY);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  },
}));
