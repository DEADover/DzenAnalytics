import type { ZenCache } from "./zenmoneyCache";
import type { ZenMerchant, ZenTransaction } from "./zenmoney";

type Entry = Pick<ZenMerchant, "id" | "title">;
type Source = Pick<ZenCache, "merchants"> & Partial<Pick<ZenCache, "transactions">>;
type Changes = {
  created: Entry[];
  renames: Readonly<Record<string, string>>;
  deleted?: readonly string[];
  merges?: Readonly<Record<string, string>>;
};

/** Сравнение при ручном выборе в операции. Автопривязка требует точного имени. */
export function payeeKey(name: string) {
  const text = name.trim().toLowerCase();
  // Не объединяем между собой названия, состоящие только из знаков.
  return text.replace(/[\s.,;!?():\-"'&«»„”`*]+/g, " ").trim() || text;
}

export function payeeMatches(title: string, query: string) {
  return (" " + payeeKey(title)).includes(" " + payeeKey(query));
}

/** Для имён, совпавших после обработки, берём наиболее используемую запись.
 * При равенстве — более короткое имя, затем алфавитный порядок и ID. */
export function preferredMerchants(
  entries: readonly Entry[], transactions: readonly ZenTransaction[], keyOf: (name: string) => string
) {
  const result = new Map<string, Entry>();
  let counts: Map<string, number> | undefined;
  for (const entry of entries) {
    const key = keyOf(entry.title);
    if (!key) continue;
    const prev = result.get(key);
    if (prev) {
      if (!counts) {
        counts = new Map();
        for (const t of transactions) {
          if (!t.deleted && t.merchant) counts.set(t.merchant, (counts.get(t.merchant) ?? 0) + 1);
        }
      }
      const diff = (counts.get(entry.id) ?? 0) - (counts.get(prev.id) ?? 0)
        || prev.title.length - entry.title.length;
      if (diff < 0 || (!diff && (entry.title !== prev.title ? entry.title > prev.title : entry.id > prev.id))) continue;
    }
    result.set(key, entry);
  }
  return result;
}

export function payeeDirectory(cache: Source, changes: Changes) {
  const inactive = new Set([...(changes.deleted ?? []), ...Object.keys(changes.merges ?? {})]);
  const active = (m: Entry) => !inactive.has(m.id);
  const entries = cache.merchants.filter(active).map(({ id, title }) =>
    ({ id, title: (changes.renames[id] ?? title).trim() }));
  const index = preferredMerchants(entries, cache.transactions ?? [], payeeKey);
  for (const m of changes.created) {
    const key = payeeKey(m.title);
    if (key && active(m) && !index.has(key)) index.set(key, m);
  }
  return index;
}
