import { useEffect, useMemo, useSyncExternalStore } from "react";
import { getZenCache, peekZenCache, subscribeZenCache } from "../lib/zenCacheMemo";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import { payeeDirectory, payeeKey, payeeMatches } from "../lib/payeeDirectory";
import { rankPayees } from "../lib/payeeSuggest";
import { localToday } from "../lib/period";
import type { Transaction } from "../types";

/** Одна подсказка на группу названий. Справочник имеет приоритет над историей. */
export function usePayeeOptions(transactions: Transaction[], category?: string) {
  const cache = useSyncExternalStore(subscribeZenCache, peekZenCache, peekZenCache);
  const changes = useCounterpartyEditsStore();
  useEffect(() => { void getZenCache(); }, []);
  const directory = useMemo(() => cache ? payeeDirectory(cache, changes) : null, [cache, changes]);
  const props = useMemo(() => {
    const known = new Map<string, string>();
    directory?.forEach((m, key) => known.set(key, m.title));
    const history = new Map<string, string>();
    for (const t of transactions) {
      const name = t.brand?.trim() || t.payee?.trim();
      if (!name || (directory && t.brand)) continue;
      const key = payeeKey(name);
      if (known.has(key)) continue;
      const previous = history.get(key);
      if (!previous || name.length < previous.length || (name.length === previous.length && name < previous)) {
        history.set(key, name);
      }
    }
    const groups = [];
    if (known.size + history.size > 10) {
      const popular = [];
      for (const name of rankPayees(transactions, { category: category?.trim(), today: localToday() })) {
        const key = payeeKey(name);
        const title = known.get(key) ?? history.get(key);
        if (title) popular.push(title);
        known.delete(key);
        history.delete(key);
      }
      if (popular.length) groups.push({ label: "Часто используемые", items: popular });
    }
    const compare = (a: string, b: string) => a.localeCompare(b, "ru");
    if (known.size) groups.push({ label: "Из справочника", items: [...known.values()].sort(compare) });
    if (history.size) groups.push({ label: "Из операций", items: [...history.values()].sort(compare) });
    return { groups, options: groups.flatMap(g => g.items), matches: payeeMatches };
  }, [directory, transactions, category]);
  return { directory, props };
}
