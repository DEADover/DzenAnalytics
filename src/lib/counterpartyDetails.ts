import type { Transaction } from "../types";
import { transferMatcher } from "./counterpartyMatches";
import { allConditions, type CategoryRuleV2 } from "./ruleEngine";
import { expenseDelta } from "./txKindStyle";

type SearchRow = { title: string; txIds: readonly string[] };
export type DirectoryHit = { label: "В выписке" | "Получатель"; text: string };

export function literalIndex(text: string, query: string) {
  const fold = (s: string) => s.toLowerCase().replace(/ё/g, "е");
  return fold(text).indexOf(fold(query));
}

/** Одна строка на запись или получателя. Поиск не меняет состав её операций.
 * Ссылки на строки общие для списка, фильтров и групп дублей. */
export function directorySearch(
  query: string, rows: SearchRow[],
  transactions: ReadonlyMap<string, Pick<Transaction, "payee" | "payeeRaw">>,
) {
  const term = query.trim();
  if (!term) return null;
  const match = transferMatcher(term);
  const hits = new Map<SearchRow, DirectoryHit | null>();
  for (const row of rows) {
    // Буквальное совпадение в выписке полезнее транслитерации названия.
    if (literalIndex(row.title, term) >= 0) {
      hits.set(row, null);
      continue;
    }
    const titleMatches = match(row.title);
    let hint: DirectoryHit | null = null;
    const seen = new Set([row.title]);
    operations: for (const id of row.txIds) {
      const tx = transactions.get(id);
      if (!tx) continue;
      for (const field of ["payeeRaw", "payee"] as const) {
        const text = tx[field]?.trim();
        if (!text || seen.has(text)) continue;
        seen.add(text);
        const label = field === "payeeRaw" ? "В выписке" : "Получатель";
        if (literalIndex(text, term) >= 0) {
          hint = {label, text};
          break operations;
        }
        if (!titleMatches && !hint && match(text)) hint = {label, text};
      }
    }
    if (titleMatches || hint) hits.set(row, hint);
  }
  return {query: term, hits, matches: (row: SearchRow) => hits.has(row)};
}

export function relatedRules(names: string[], rules: CategoryRuleV2[]) {
  const titles = new Set(names.map(s => s.trim().toLowerCase()));
  const has = (value: string) => titles.has(value.trim().toLowerCase());
  return rules.filter(rule => rule.actions.some(a => a.kind === "setPayee" && has(a.value)) ||
    allConditions(rule).some(c => {
      if (c.field !== "payee" || !c.value) return false;
      const value = c.value.toLowerCase();
      if (c.op === "contains") return names.some(n => n.toLowerCase().includes(value));
      if (c.op === "starts_with") return names.some(n => n.toLowerCase().startsWith(value));
      return c.op === "equals" && has(c.value);
    }));
}

export type DirectoryFilter = { by: "category" | "statement"; value: string };

function statementName(t: Transaction) {
  return t.payeeRaw?.trim() || t.payee?.trim();
}

export function directoryTransactions(ids: readonly string[], transactions: ReadonlyMap<string, Transaction>, filter?: DirectoryFilter) {
  const result: Transaction[] = [];
  for (const id of ids) {
    const t = transactions.get(id);
    if (!t) continue;
    if (filter && (filter.by === "category" ? t.category : statementName(t)) !== filter.value) continue;
    result.push(t);
  }
  return result;
}

export function directoryStats(txs: Transaction[]) {
  let first = "", last = "", expense = 0, income = 0;
  const categories = new Map<string, number>(), names = new Map<string,number>();
  for (const t of txs) {
    if (!first || t.date < first) first = t.date;
    if (t.date > last) last = t.date;
    expense += expenseDelta(t);
    if (t.kind === "income") income += t.amountBase;
    if (t.category) categories.set(t.category,(categories.get(t.category) ?? 0) + 1);
    const name = statementName(t);
    if (name) names.set(name, (names.get(name) ?? 0) + 1);
  }
  const rank = (map: Map<string,number>) => [...map].sort(([a,x],[b,y]) => y-x || a.localeCompare(b,"ru"));
  return {first,last,expense,income,categories:rank(categories),names:rank(names)};
}

export function yearAgo(today: Date) {
  const year = today.getFullYear() - 1, month = today.getMonth();
  const day = Math.min(today.getDate(), new Date(year, month + 1, 0).getDate());
  return [year,month + 1,day].map(v => String(v).padStart(2,"0")).join("-");
}

export type Seen = Record<string,number>;
export function recordSeen(prev: Seen | undefined, cached: string[], created: string[], now: number): Seen {
  const next = new Map<string, number>();
  for (const id of cached) next.set(id, prev?.[id] ?? (prev ? now : 0));
  for (const id of created) next.set(id, prev?.[id] ?? now);
  return Object.fromEntries(next);
}
