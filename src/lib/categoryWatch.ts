/**
 * «Категория под наблюдением» и «Тег под наблюдением» — одна статья или один
 * тег: сколько набралось в этом месяце, сколько обычно набирается к этому дню
 * и как было в прошлые месяцы.
 *
 * Правила те же, что у «Темпа трат»: возврат уменьшает расход, идущий месяц
 * сравнивается с такими же началами прошлых, в среднее идут только полные
 * месяцы истории. Считать можно расходы или доходы — у тега обе стороны сразу.
 */

import type { Transaction } from "../types";
import { moneyCents } from "./money";
import { periodRange, shiftPeriod } from "./period";
import { buildMonthlyPace, firstHistoryMonth, type SpendingPace } from "./spendingPace";
import { tagsOf, type TagMode } from "./operationTags";

export interface WatchBar {
  ym: string;
  /** Расход статьи за месяц; у идущего — к сегодняшнему дню. */
  total: number;
  /** Это месяц виджета. */
  current: boolean;
}

export interface CategoryWatch {
  pace: SpendingPace;
  /** Даже если возврат погасил покупку, на графике есть движение. */
  hasActivity: boolean;
  /** Потрачено с начала месяца. */
  nowAt: number;
  /** Сколько операций сложилось в это число. */
  count: number;
  /** В среднем к этому дню за прошлые месяцы; null — сравнивать не с чем. */
  avgAt: number | null;
  /** Сколько месяцев вошло в среднее. */
  avgMonths: number;
  /** Месяц ещё идёт. */
  running: boolean;
  /** Последние месяцы, старый → новый; последний — месяц виджета. */
  bars: WatchBar[];
}

/** Сколько месяцев на столбиках. */
export const WATCH_BARS = 6;

/** Относится ли операция к статье: категория целиком или одна её подкатегория. */
export function inWatched(t: Transaction, category: string, subcategory: string | null): boolean {
  if (t.category !== category) return false;
  return subcategory === null || t.subcategory === subcategory;
}

/** Что считаем: расходы (возврат их уменьшает) или доходы. */
export type WatchKind = "expense" | "income";

/** Сколько операция добавляет к наблюдаемой стороне. */
export function watchAmount(t: Transaction, kind: WatchKind): number {
  if (kind === "income") return t.kind === "income" ? t.amountBase : 0;
  return t.kind === "expense" ? t.amountBase : t.kind === "refund" ? -t.amountBase : 0;
}

/** Помечена ли операция тегом — хэштегом или второй категорией, по режиму. */
export function inTag(t: Transaction, tag: string, mode: TagMode): boolean {
  return tagsOf(t, mode).includes(tag);
}

export function buildCategoryWatch(
  txs: Transaction[],
  category: string,
  subcategory: string | null,
  ym: string,
  startDay: number,
  today: string,
  kind: WatchKind = "expense"
): CategoryWatch {
  const own = txs.filter((t) => inWatched(t, category, subcategory));
  return watchSeries(own, kind, ym, startDay, today, firstHistoryMonth(txs, startDay));
}

/** Тег с обеих сторон: один и тот же тег бывает и на расходах, и на доходах. */
export function buildTagWatch(
  txs: Transaction[],
  tag: string,
  mode: TagMode,
  ym: string,
  startDay: number,
  today: string
): { expense: CategoryWatch; income: CategoryWatch } {
  const firstYm = firstHistoryMonth(txs, startDay);
  const tagged = txs.filter((t) => inTag(t, tag, mode));
  return {
    expense: watchSeries(tagged, "expense", ym, startDay, today, firstYm),
    income: watchSeries(tagged, "income", ym, startDay, today, firstYm),
  };
}

function watchSeries(
  txs: Transaction[],
  kind: WatchKind,
  ym: string,
  startDay: number,
  today: string,
  firstYm: string
): CategoryWatch {
  const full = periodRange(ym, startDay);
  const from = periodRange(shiftPeriod(ym, 1 - WATCH_BARS), startDay).from;
  const to = today < full.to ? today : full.to;
  const own = txs.filter((t) => t.date >= from && t.date <= to && watchAmount(t, kind) !== 0);
  const pace = buildMonthlyPace(own, ym, startDay, today, { kind, firstYm });

  const bars: WatchBar[] = [];
  for (let k = WATCH_BARS - 1; k >= 0; k--) {
    const w = shiftPeriod(ym, -k);
    if (k > 0 && (!firstYm || w < firstYm)) continue;
    const r = periodRange(w, startDay);
    const total = k === 0 ? pace.nowAt : own.reduce(
      (sum, t) => t.date >= r.from && t.date <= r.to ? sum + moneyCents(watchAmount(t, kind)) : sum, 0
    ) / 100;
    bars.push({ ym: w, total, current: k === 0 });
  }

  return {
    pace,
    hasActivity: own.length > 0,
    nowAt: pace.nowAt,
    count: own.filter((t) => t.date >= full.from).length,
    avgAt: pace.nowDays > 0 ? pace.avgAt : null,
    avgMonths: pace.nowDays > 0 ? pace.avgMonths : 0,
    running: pace.nowDays > 0 && pace.running,
    bars,
  };
}
