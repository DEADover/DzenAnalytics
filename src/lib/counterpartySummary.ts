import type { Transaction } from "../types";
import { NO_CATEGORY } from "./zenmoneyMap";

export type DirectoryColumn = "title" | "category" | "last" | "count";
export type DirectorySort = { key: DirectoryColumn; dir: "asc" | "desc" };
export type CounterpartySummary = {category: string; last: string};

export function summarizeCounterparty(ids: readonly string[], txs: ReadonlyMap<string, Pick<Transaction, "date" | "category">>): CounterpartySummary {
  const counts = new Map<string, {count: number; last: string}>();
  let last = "";
  for (const id of ids) {
    const tx = txs.get(id);
    if (!tx) continue;
    if (tx.date > last) last = tx.date;
    const name = tx.category;
    if (!name || name === NO_CATEGORY) continue;
    const entry = counts.get(name) ?? {count: 0, last: ""};
    entry.count++;
    if (tx.date > entry.last) entry.last = tx.date;
    counts.set(name, entry);
  }
  // При равенстве выбираем более свежую категорию, затем по алфавиту.
  const category = [...counts].sort(([a,x],[b,y]) => y.count - x.count ||
    y.last.localeCompare(x.last) || a.localeCompare(b, "ru"))[0]?.[0] ?? "";
  return {category, last};
}

type SortRow = CounterpartySummary & {title: string; count: number};
const compare = new Intl.Collator("ru").compare;
export function directoryOrder({key, dir}: DirectorySort) {
  return (a: SortRow, b: SortRow) => {
    if (key === "category" || key === "last") {
      const empty = Number(!a[key]) - Number(!b[key]);
      if (empty) return empty;
    }
    const result = key === "count" ? a.count - b.count : compare(a[key], b[key]);
    return (dir === "asc" ? result : -result) || compare(a.title, b.title);
  };
}
