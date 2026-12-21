import type { Transaction } from "../types";
import { queryMatcher } from "./keyboardLayout";

/** Поиск предлагает группы. Только совпадения исходных названий допустимы
 * для массового объединения, остальные всегда требуют выбора человеком. */
export interface MatchRow {
  id: string;
  title: string;
  count: number;
  hasPlan?: boolean;
  txIds: readonly string[];
  category?: string;
}

export interface MatchGroup<T extends MatchRow> {
  rows: T[];
  reason: string;
  total: number;
  confidence?: Confidence;
  support?: string;
}

const latin: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh",
  щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};
const generic = new Set([
  "magazin", "kafe", "cafe", "coffee", "kofe", "apteka", "azs", "restaurant",
  "restoran", "market", "supermarket", "shop", "store", "bank", "perevod",
  "oplata", "platezh", "pokupka", "sbp", "payment", "online", "terminal",
  "moskva", "moscow", "russia", "dostavka", "taksi", "taxi", "uslugi", "kontragent", "poluchatel", "perechislenie",
]);
/** Same counterparty by name: trimmed, case- and ё-insensitive. */
export function dupKey(title: string): string {
  return title.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
}

/** Названия для повторного выбора до создания записей в справочнике. */
export function pendingNames(choices: Iterable<{ title: string; id?: string; ambiguous?: boolean }>) {
  const names = new Map<string, string>();
  for (const choice of choices) {
    if (choice.id || choice.ambiguous) continue;
    const key = dupKey(choice.title);
    if (key && !names.has(key)) names.set(key, choice.title);
  }
  return names;
}

const exactKey = (s: string) => s.toLowerCase().trim().replace(/\s+/gu, " ");

function transliterate(title: string) {
  return title.toLowerCase().replace(/[а-яё]/g, c => latin[c])
    .replace(/yo/g, "e").replace(/kh/g, "h").replace(/x/g, "ks");
}

// Для поиска сохраняем цифры, чтобы запрос с номером магазина оставался точным.
export function transferMatcher(query: string) {
  const direct = queryMatcher(query);
  const compact = (s: string) => transliterate(s).replace(/[^\p{L}\d]/gu, "");
  const key = compact(query);
  return (title: string) => direct(title) || (key.length >= 4 && compact(title).includes(key));
}

// Инициалы не участвуют ни в транслитерации, ни в поиске опечаток.
// В «MIR TK» последние две буквы — одно слово, а в «Иван П.С.» — два инициала.
function personKey(title: string) {
  const match = /^(\p{L}{2,}(?:[-‑]\p{L}{2,})*)\s+(\p{L})(?:(?:\.\s*|\s+)(\p{L}))?\s*\.?$/u.exec(exactKey(title));
  return match ? match[1] + " " + match[2] + (match[3] ?? "") : "";
}

function signature(title: string) {
  title = title.replace(/^ym\s*\*\s*/i, "");
  const tokens: string[] = transliterate(title).match(/[\p{L}\d]+/gu) ?? [];
  if (/^(ooo|ip|ao|pao|llc|sbp|oplata|pokupka)$/.test(tokens[0])) tokens.shift();
  while (tokens.length > 1 && /^(ru|rus|russia|com|moskva|moscow|spb|\d+)$/.test(tokens[tokens.length - 1])) tokens.pop();
  const base = tokens.join("").replace(/(\p{L})\d{2,}$/u, "$1");
  if (base.length < 4 || !/\p{L}/u.test(base) || generic.has(base)) return "";
  // Только полные названия банка. Названия его сервисов сравниваем отдельно.
  if (base === "tinkoff" || base === "tinkoffbank") return "tbank";
  return base;
}

// По одному удалению для каждой позиции: общий ключ у вариантов с пропуском,
// заменой или перестановкой букв. Не сравниваем все пары в справочнике.
function spellings(name: string) {
  const keys = [name];
  if (name.length >= 6 && name.length <= 48 && !/\d/.test(name)) {
    for (let i = 0; i < name.length; i++) keys.push(name.slice(0, i) + name.slice(i + 1));
  }
  return keys;
}

function oneTypo(a: string, b: string) {
  if (Math.min(a.length, b.length) < 6 || /\d/.test(a + b)) return false;
  if (b.length > a.length) return oneTypo(b, a);
  let i = 0;
  while (i < b.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i + 1) === b.slice(i);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

type Evidence = Pick<Transaction, "comment" | "payeeRaw">;

function words(text: string): string[] {
  return transliterate(text).match(/[\p{L}\d]+/gu) ?? [];
}

// Ищем упоминание полного названия другой записи, а не одинаковые фразы
// в двух выписках. Индекс по словам ограничивает поиск длиной текста.
function mentionFinder<T extends MatchRow>(rows: T[]) {
  const index = new Map<string, T | null>();
  const starts = new Set<string>();
  const maxWords = 6;
  for (const row of rows) {
    const tokens = words(row.title);
    if (tokens.length > maxWords || !tokens.some(t => t.length >= 3 && /\p{L}/u.test(t) && !generic.has(t))) continue;
    starts.add(tokens[0]);
    const key = tokens.join(" ");
    index.set(key, index.has(key) ? null : row);
  }

  return function mentions(text: string, source?: T) {
    const found = new Set<T>();
    const tokens = words(text);
    for (let i = 0; i < tokens.length; i++) {
      if (!starts.has(tokens[i])) continue;
      let phrase = "";
      for (let j = i; j < tokens.length && j < i + maxWords; j++) {
        phrase += (j === i ? "" : " ") + tokens[j];
        const target = index.get(phrase);
        if (target && target !== source) found.add(target);
      }
    }
    return found;
  }

}

function contextMatches<T extends MatchRow>(rows: T[], transactions: ReadonlyMap<string, Evidence>) {
  const mentions = mentionFinder(rows);
  const pairs: MatchGroup<T>[] = [];
  const seen = new Set<string>();
  for (const source of rows) {
    if (source.txIds.length < 2) continue;
    const scores = new Map<T, { comments: number; statements: number }>();
    const ids = new Set(source.txIds);
    for (const id of ids) {
      const tx = transactions.get(id);
      if (!tx || (!tx.comment && !tx.payeeRaw)) continue;
      const comments = mentions(tx.comment, source);
      const statements = tx.payeeRaw ? mentions(tx.payeeRaw, source) : new Set<T>();
      const candidates = new Set([...comments, ...statements]);
      // Несколько разных названий в одной операции неоднозначны.
      if (candidates.size !== 1) continue;
      const [target] = candidates;
      const score = scores.get(target) ?? { comments: 0, statements: 0 };
      if (comments.has(target)) score.comments++;
      else score.statements++;
      scores.set(target, score);
    }
    // Одну операцию учитываем один раз. Выписка может подкрепить комментарий,
    // но никогда не создаёт предложение сама по себе.
    const likely = [...scores].filter(([, score]) => {
      const count = score.comments + score.statements;
      return score.comments > 0 && count >= 2 && count * 2 >= ids.size;
    });
    if (likely.length !== 1) continue;
    const [target, score] = likely[0];
    const pair = JSON.stringify([source.id, target.id].sort());
    if (seen.has(pair)) continue;
    seen.add(pair);
    const where = score.statements ? "в комментариях и выписке" : "в комментариях";
    pairs.push({
      rows: [target, source],
      confidence: score.comments >= 3 && score.comments * 4 >= ids.size * 3 ? "high" : "medium",
      reason: `«${target.title}» упоминается ${where} · ${score.comments + score.statements} из ${ids.size} операций «${source.title}»`,
      total: source.count + target.count,
    });
  }
  return pairs;
}

export function findCounterpartyMatches<T extends MatchRow>(
  rows: T[], transactions?: ReadonlyMap<string, Evidence>
): { exact: MatchGroup<T>[]; similar: MatchGroup<T>[] } {
  const same = new Map<string, T[]>();
  for (const row of rows) {
    const key = exactKey(row.title);
    if (!key) continue;
    const bucket = same.get(key);
    if (bucket) bucket.push(row);
    else same.set(key, [row]);
  }
  const rank = (a: T, b: T) => b.count - a.count || a.id.localeCompare(b.id);
  const group = (members: T[], reason: string) => ({
    rows: members.sort(rank), reason, total: members.reduce((n, r) => n + r.count, 0),
  });
  const exact: MatchGroup<T>[] = [];
  const people = new Map<string, T[]>();
  const names = [...same.values()].flatMap(members => {
    if (members.length > 1) exact.push(group(members, "Одинаковое название"));
    const person = personKey(members[0].title);
    if (person) {
      const existing = people.get(person);
      if (existing) existing.push(...members);
      else people.set(person, [...members]);
      return [];
    }
    return [{ members, key: signature(members[0].title) }];
  }).sort((a, b) => rank(a.members[0], b.members[0]));

  // Сопоставляем только с основой группы. Цепочка A≈Б, Б≈В не означает A≈В.
  type Cluster = { anchor: string; members: T[]; reasons: Set<string> };
  const clusters: Cluster[] = [];
  const byName = new Map<string, Cluster>();
  const bySpelling = new Map<string, Cluster[]>();
  for (const name of names) {
    const { key, members } = name;
    const variants = key ? spellings(key) : [];
    let hit = key ? byName.get(key) : undefined;
    let reason = key === "tbank" ? "Варианты названия одного банка" : "Совпадает основная часть названия";
    if (!hit && key) {
      for (const variant of variants) {
        hit = bySpelling.get(variant)?.find(c => oneTypo(key, c.anchor));
        if (hit) break;
      }
      reason = "Возможная опечатка в названии";
    }
    if (hit) {
      hit.members.push(...members);
      hit.reasons.add(reason);
      continue;
    }
    const cluster: Cluster = { anchor: key, members: [...members], reasons: new Set() };
    clusters.push(cluster);
    if (key) byName.set(key, cluster);
    for (const variant of new Set(variants)) {
      const bucket = bySpelling.get(variant);
      if (bucket) bucket.push(cluster);
      else bySpelling.set(variant, [cluster]);
    }
  }
  const similar: MatchGroup<T>[] = clusters.filter(c => c.reasons.size).map(c => ({
    ...group(c.members, [...c.reasons].join(" · ")),
    confidence: c.reasons.has("Возможная опечатка в названии") ? "low" : "high",
  }));
  for (const members of people.values()) {
    if (members.some(r => exactKey(r.title) !== exactKey(members[0].title))) {
      similar.push({...group(members, "Совпадают имя и инициалы"), confidence: "medium"});
    }
  }
  if (transactions?.size) {
    // Не присоединяем косвенные совпадения к уже сформированным группам.
    const single = clusters.filter(c => c.anchor && c.members.length === 1).map(c => c.members[0]);
    similar.push(...contextMatches(single, transactions));
  }
  for (const match of similar) {
    const categories = new Set(match.rows.map(row => row.category).filter(Boolean));
    const commonCategory = categories.size === 1 && match.rows.every(row => row.category);
    const statements = transactions && match.rows.every(row => row.txIds.length) &&
      sharedStatement(match.rows, transactions);
    const support = [];
    if (commonCategory) support.push("Общая категория «" + match.rows[0].category + "»");
    if (statements) support.push("Совпадает получатель в выписке");
    if (support.length) match.support = support.join(" · ");
    if (match.confidence === "low" && support.length) match.confidence = "medium";
    if (categories.size > 1 && match.confidence === "high") match.confidence = "medium";
  }
  const byTotal = (a: MatchGroup<T>, b: MatchGroup<T>) =>
    b.total - a.total || a.rows[0].title.localeCompare(b.rows[0].title, "ru");
  return { exact: exact.sort(byTotal), similar: similar.sort((a,b) => confidenceOrder(a) - confidenceOrder(b) || byTotal(a,b)) };
}

export type CounterpartyPair = [string, string];

export function parseCounterpartyPairs(raw: unknown): CounterpartyPair[] {
  const unique = new Map<string, CounterpartyPair>();
  if (Array.isArray(raw)) {
    for (const pair of raw) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [a, b] = pair;
      if (typeof a !== "string" || typeof b !== "string" || !a || !b || a === b) continue;
      const sorted: CounterpartyPair = a < b ? [a, b] : [b, a];
      unique.set(JSON.stringify(sorted), sorted);
    }
  }
  return [...unique.values()];
}

/** Исключения действуют после всех способов поиска, в том числе по комментариям.
 * Если А и Б разные, связь каждого с В ещё нужно проверить вручную. */
export function applyCounterpartyExclusions<T extends MatchRow>(
  matches: { exact: MatchGroup<T>[]; similar: MatchGroup<T>[] },
  rows: T[], pairs: CounterpartyPair[]
) {
  const excluded: MatchGroup<T>[] = [];
  if (!pairs.length) return { ...matches, excluded };
  const lookup = new Map(rows.map(r => [r.id, r]));
  const blocked = new Map<T, Set<T>>();
  function block(a: T, b: T) {
    if (!blocked.has(a)) blocked.set(a, new Set());
    blocked.get(a)!.add(b);
  }
  for (const [left, right] of pairs) {
    const a = lookup.get(left), b = lookup.get(right);
    if (!a || !b) continue;
    block(a, b);
    block(b, a);
    excluded.push({ rows: [a, b], reason: "", total: a.count + b.count });
  }
  const exact: MatchGroup<T>[] = [], similar: MatchGroup<T>[] = [];
  const inSimilar = new Set(matches.similar.flatMap(g => g.rows));
  const bulkNames = new Set<string>();
  for (const list of [matches.exact, matches.similar]) {
    for (const group of list) {
      const members = new Set(group.rows);
      const conflicts = group.rows.filter(r => Array.from(blocked.get(r) ?? []).some(b => members.has(b)));
      if (!conflicts.length) {
        if (list === matches.exact) {
          bulkNames.add(exactKey(group.rows[0].title));
          exact.push(group);
        } else similar.push(group);
        continue;
      }
      // Одинаковые записи, уже входящие в более широкую группу, разбираем один раз.
      if (list === matches.exact && inSimilar.has(group.rows[0])) continue;

      // В каждой подгруппе все пары совместимы. Добавляем подгруппу, только
      // если осталась ещё не показанная пара, без перебора всех комбинаций.
      const parts: T[][] = [];
      for (const row of conflicts) {
        const denied = blocked.get(row)!;
        const covered = new Set<T>();
        const extra: T[][] = [];
        for (const part of parts) {
          if (part.some(other => denied.has(other))) continue;
          for (const other of part) covered.add(other);
          part.push(row);
        }
        for (const part of parts) {
          if (part.includes(row)) continue;
          const missing = part.filter(other => !denied.has(other) && !covered.has(other));
          if (missing.length) {
            extra.push([...missing, row]);
            for (const other of missing) covered.add(other);
          }
        }
        if (!covered.size) parts.push([row]);
        parts.push(...extra);
      }
      const restricted = new Set(conflicts);
      for (const part of parts) {
        const allowed = new Set(part);
        const subset = group.rows.filter(r => !restricted.has(r) || allowed.has(r));
        if (subset.length < 2) continue;
        // Если остались только одинаковые записи, не повторяем их в двух вкладках.
        const name = exactKey(subset[0].title);
        const same = subset.every(r => exactKey(r.title) === name);
        if (same && bulkNames.has(name)) continue;
        const reason = same ? "Одинаковое название · В группе есть исключения" : group.reason;
        similar.push({ rows: subset, reason, confidence: same ? "medium" : group.confidence, total: subset.reduce((n, r) => n + r.count, 0) });
      }
    }
  }
  return { exact, similar, excluded };
}

export type Confidence = "high" | "medium" | "low";
export const confidenceLabels = {high: "Высокая", medium: "Средняя", low: "Низкая"};
function confidenceOrder(group: MatchGroup<MatchRow>) {
  return group.confidence === "high" ? 0 : group.confidence === "medium" ? 1 : 2;
}

function sharedStatement(rows: MatchRow[], txs: ReadonlyMap<string, Evidence>) {
  let shared: Set<string> | undefined;
  for (const row of rows) {
    const current = new Set<string>();
    for (const id of row.txIds) {
      const value = exactKey(txs.get(id)?.payeeRaw ?? "");
      if (value && (!shared || shared.has(value))) current.add(value);
    }
    if (!current.size) return false;
    shared = current;
  }
  return true;
}

export interface PayeeSuggestion {
  id: string;
  title: string;
  reason: string;
}

// Индексы по истории, названию и словам строим один раз на всю таблицу.
// У получателя из выписки нет ссылки на контрагента. Не подставляем цель,
// если разные признаки указывают на разных получателей или есть тёзки.
export function suggestPayees(
  rows: MatchRow[], payees: Pick<MatchRow, "title" | "txIds">[],
  transactions: ReadonlyMap<string, Evidence & {payee?: string}>
) {
  const names = new Map<string, MatchRow | null>();
  const bases = new Map<string, MatchRow | null>();
  const history = new Map<string, {row: MatchRow; count: number} | null>();
  const result = new Map<string, PayeeSuggestion>();
  const compact = (s: string) => personKey(s) ? "person:" + personKey(s) : signature(s);
  for (const row of rows) {
    const title = exactKey(row.title);
    const base = compact(row.title);
    names.set(title, names.has(title) ? null : row);
    if (base) bases.set(base, bases.has(base) ? null : row);
    for (const id of row.txIds) {
      const tx = transactions.get(id);
      if (!tx) continue;
      for (const key of new Set([exactKey(tx.payeeRaw ?? ""), exactKey(tx.payee ?? "")])) {
        if (!key || !signature(key) || personKey(key)) continue;
        const old = history.get(key);
        if (!old) {
          if (old === undefined) history.set(key, {row, count: 1});
        } else if (old.row === row) old.count++;
        else history.set(key, null);
      }
    }
  }
  const mentions = mentionFinder(rows.filter(row => !personKey(row.title) && signature(row.title)));
  for (const payee of payees) {
    const title = exactKey(payee.title);
    const direct = names.get(title);
    if (direct === null) continue;
    const person = personKey(title);
    const base = bases.get(compact(title));
    const previous = history.get(title);
    const candidates = new Map<MatchRow, string>();
    if (base) candidates.set(base, person ? "Совпадают имя и инициалы" : "Похожее название");
    if (!person && payee.txIds.length > 1) {
      const counts = new Map<MatchRow, number>();
      for (const id of payee.txIds) {
        const found = mentions(transactions.get(id)?.comment ?? "");
        if (found.size !== 1) continue;
        const [row] = found;
        counts.set(row, (counts.get(row) ?? 0) + 1);
      }
      for (const [row, count] of counts) {
        if (count >= 2 && count * 2 >= payee.txIds.length) candidates.set(row, "Повторяется в комментариях");
      }
    }
    if (previous && previous.count >= 2 && !personKey(previous.row.title)) {
      candidates.set(previous.row, "Совпадает с прошлыми операциями");
    }
    if (direct) candidates.set(direct, "Совпадает название");
    if (candidates.size !== 1 || (!direct && previous === null)) continue;
    const [[row, reason]] = candidates;
    if (names.get(exactKey(row.title)) !== row) continue;
    result.set(payee.title, {id: row.id, title: row.title, reason});
  }
  return result;
}
