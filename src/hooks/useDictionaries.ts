// Справочники Дзен-мани для тех, кто их не показывает, а на них ссылается:
// счётчики на вкладках настроек и список названий контрагентов для фильтров.
//
// Считается ЗДЕСЬ, а не в самих справочниках: числа нужны на обеих вкладках
// сразу (неактивная не смонтирована и посчитать себя не может), а названия
// контрагентов нужны страницам, где справочника нет вовсе. Источник тот же, из
// которого справочники строят свои списки, — кэш Дзен-мани плюс ещё не
// отправленные черновики, поэтому числа совпадают с длиной списка внутри.

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { getZenCache, peekZenCache, subscribeZenCache } from "../lib/zenCacheMemo";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { useNewCategoriesStore } from "../store/useNewCategoriesStore";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import { resolveTagPath } from "../lib/zenBudgets";
import { categoryPathKey } from "../lib/budgetYear";
import type { ZenTag } from "../lib/zenmoney";

export interface DictionaryCounts {
  /** Категорий в справочнике; `null` — кэша нет (режим CSV или до синка). */
  categories: number | null;
  /** Контрагентов в справочнике; `null` — кэша нет. */
  counterparties: number | null;
}

export function useDictionaryCounts(): DictionaryCounts {
  // Счётчики и строки должны меняться вместе, в том числе после локальной
  // записи кэша, когда метка времени на сервере осталась прежней.
  const cached = useSyncExternalStore(subscribeZenCache, peekZenCache, peekZenCache);
  const newCats = useNewCategoriesStore((s) => s.items);
  const created = useCounterpartyEditsStore((s) => s.created);
  useEffect(() => { void getZenCache(); }, []);

  if (!cached) return { categories: null, counterparties: null };
  return {
    categories: cached.tags.length + newCats.length,
    counterparties: created.length
      ? new Set([...cached.merchants, ...created].map(m => m.id)).size
      : cached.merchants.length,
  };
}

const cachedMerchants = () => peekZenCache()?.merchants;

/**
 * Названия контрагентов из справочника — чтобы страницы могли отличить
 * получателя, заведённого в Дзен-мани, от строки, которую прислал банк.
 *
 * В операции лежит НАЗВАНИЕ контрагента (`brand`), а не его id, поэтому и
 * сверяемся по названию — так же, как это делает отправка в облако.
 * Пустое множество означает «справочника нет» (режим CSV или до первой
 * синхронизации): тогда делить получателей не на что.
 */
export function useCounterpartyTitles(): Set<string> {
  const titles = useDirectoryTitles();
  return useMemo(() => titles ?? new Set<string>(), [titles]);
}

/** null — справочник Дзен-мани недоступен, например при работе с CSV. */
export function useDirectoryTitles(): Set<string> | null {
  const merchants = useSyncExternalStore(subscribeZenCache, cachedMerchants, cachedMerchants);
  const created = useCounterpartyEditsStore((s) => s.created);
  const renames = useCounterpartyEditsStore((s) => s.renames);
  const deleted = useCounterpartyEditsStore((s) => s.deleted);
  const merges = useCounterpartyEditsStore((s) => s.merges);

  useEffect(() => {
    void getZenCache();
  }, []);

  return useMemo(() => {
    if (!merchants) return null;
    const out = new Set<string>();
    const removed = new Set(deleted);
    for (const { id, title } of [...merchants, ...created]) {
      if (!removed.has(id) && !merges[id]) out.add(renames[id] ?? title);
    }
    return out;
  }, [merchants, created, renames, deleted, merges]);
}

/**
 * Пути живых категорий: «Еда» и «Еда \u0000 Кафе» — для сверки с тем, что
 * хранит текстом бюджет.
 *
 * `null` — справочника нет (режим CSV или до первой синхронизации): в этом
 * случае сверять не с чем, и вызывающий не должен ничего отсеивать.
 */
export function useLiveCategoryPaths(): Set<string> | null {
  const serverTimestamp = useZenmoneyStore((s) => s.serverTimestamp);
  const newCats = useNewCategoriesStore((s) => s.items);
  const [tags, setTags] = useState<ZenTag[] | null>(null);

  useEffect(() => {
    let alive = true;
    void getZenCache().then((cache) => {
      if (alive) setTags(cache ? cache.tags : null);
    });
    return () => {
      alive = false;
    };
  }, [serverTimestamp]);

  return useMemo(() => {
    if (!tags) return null;
    const byId = new Map(tags.map((t) => [t.id, t]));
    const out = new Set<string>();
    for (const t of tags) {
      const path = resolveTagPath(t.id, byId);
      if (path) out.add(categoryPathKey(path.category, path.subcategory));
    }
    // Категории, заведённые локально и ещё не уехавшие, для человека уже
    // существуют — их строки бюджета призраками считать нельзя. Родителя
    // ищем и среди облачных тегов, и среди таких же новых.
    const newById = new Map(newCats.map((c) => [c.id, c]));
    const titleOf = (id: string) => byId.get(id)?.title ?? newById.get(id)?.title;
    for (const c of newCats) {
      const parent = c.parent ? titleOf(c.parent) : undefined;
      out.add(parent ? categoryPathKey(parent, c.title) : categoryPathKey(c.title, null));
    }
    return out;
  }, [tags, newCats]);
}
