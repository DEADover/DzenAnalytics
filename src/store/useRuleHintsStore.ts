import { create } from "zustand";
import * as db from "../lib/db";
import { serialQueue } from "../lib/serialQueue";
import { migrateRule, type StoredRule } from "../lib/ruleEngine";
import { appendCorrections, buildRuleSuggestions, SUGGEST_MIN_COUNT, type Correction } from "../lib/ruleSuggestions";

/**
 * Журнал ручных исправлений категории и контрагента — для подсказок правил
 * (`lib/ruleSuggestions`) — и список подсказок, которые человек спрятал.
 *
 * Живёт только на этом устройстве: это не настройка, а след того, что здесь
 * правили руками.
 */
const KEY = "ruleHints";

interface Saved {
  log: Correction[];
  dismissed: string[];
}

interface State extends Saved {
  loaded: boolean;
  hydrate: () => Promise<void>;
  record: (added: readonly Correction[]) => Promise<void>;
  dismiss: (id: string) => Promise<void>;
  restore: (id: string) => Promise<void>;
}

const queue = serialQueue();

function parse(raw: unknown): Saved {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Saved>;
  const log = Array.isArray(r.log)
    ? r.log.filter(
        (c): c is Correction =>
          !!c &&
          (c.field === "category" || c.field === "payee") &&
          typeof c.key === "string" &&
          typeof c.statement === "string" &&
          typeof c.to === "string" &&
          typeof c.txId === "string" &&
          typeof c.at === "number"
      )
    : [];
  const dismissed = Array.isArray(r.dismissed) ? r.dismissed.filter((x): x is string => typeof x === "string") : [];
  return { log, dismissed };
}

export const useRuleHintsStore = create<State>((set, get) => ({
  log: [],
  dismissed: [],
  loaded: false,

  hydrate: () =>
    queue(async () => {
      set({ ...parse(await db.loadJSON(KEY)), loaded: true });
    }),

  record: (added) =>
    queue(async () => {
      if (added.length === 0) return;
      // Журнал мог ещё не подняться с диска — тогда сначала читаем его, иначе
      // первая же правка затёрла бы всё накопленное.
      const base = get().loaded ? get() : parse(await db.loadJSON(KEY));
      const log = appendCorrections(base.log, added);
      await db.saveJSON(KEY, { log, dismissed: base.dismissed });
      set({ log, dismissed: base.dismissed, loaded: true });
    }),

  dismiss: (id) =>
    queue(async () => {
      if (get().dismissed.includes(id)) return;
      const dismissed = [...get().dismissed, id];
      await db.saveJSON(KEY, { log: get().log, dismissed });
      set({ dismissed });
    }),

  restore: (id) =>
    queue(async () => {
      const dismissed = get().dismissed.filter((x) => x !== id);
      await db.saveJSON(KEY, { log: get().log, dismissed });
      set({ dismissed });
    }),
}));

// Поставить снимок в очередь до записи правок и второй сразу после неё.
// Даже при массовом изменении сравниваем только два итоговых состояния.
export function beginRuleHintCheck() {
  const snapshot = () => queue(async () => {
    const state = useRuleHintsStore.getState();
    return state.loaded ? state.log : parse(await db.loadJSON(KEY)).log;
  }).catch(() => null);
  const before = snapshot();
  return () => {
    const after = snapshot();
    return {
      async suggestion() {
        const [prev, next] = await Promise.all([before, after]);
        if (!prev || !next || prev === next || next.length < SUGGEST_MIN_COUNT) return;
        const hidden = new Set(useRuleHintsStore.getState().dismissed);
        // Для уведомления статистика по всей базе операций не нужна.
        const existing = new Set(buildRuleSuggestions(prev, [], [], hidden).map(s => s.id));
        const candidates = buildRuleSuggestions(next, [], [], hidden).filter(s => !existing.has(s.id));
        if (!candidates.length) return;
        const rules = (await db.loadJSON<StoredRule[]>("categoryRules") ?? []).map(migrateRule);
        return buildRuleSuggestions(next, rules, [], hidden).find(s => !existing.has(s.id));
      },
      async undo() {
        const [prev, next] = await Promise.all([before, after]);
        if (!prev || !next || prev === next) return;
        await queue(async () => {
          const state = useRuleHintsStore.getState();
          if (state.log !== next) return;
          await db.saveJSON(KEY, { log: prev, dismissed: state.dismissed });
          useRuleHintsStore.setState({ log: prev });
        });
      },
    };
  };
}
