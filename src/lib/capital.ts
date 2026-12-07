/**
 * Виджет «Капитал» на главной: как менялся совокупный баланс за период.
 *
 * Кривая — та же, что «Совокупный баланс» на «Счетах» (`useNetWorthSeries`):
 * счета «в балансе», каждый в своей валюте по курсу дня. Здесь только
 * арифметика над ней и разбивка текущих остатков.
 */

import { isDebtAccountType, isLoanOrCreditCard } from "./accountType";
import type { DebtBreakdown } from "./debts";
import { roundMoney } from "./money";

export type CapitalPeriod = "3m" | "6m" | "1y" | "all";
export type CapitalAccountScope = "all" | "inBalance" | "selected";

export const CAPITAL_PERIODS: { id: CapitalPeriod; label: string; months: number | null }[] = [
  { id: "3m", label: "3 мес", months: 3 },
  { id: "6m", label: "Полгода", months: 6 },
  { id: "1y", label: "Год", months: 12 },
  { id: "all", label: "Всё время", months: null },
];

export interface CapitalPoint {
  date: string;
  net: number;
}

export interface CapitalAccount {
  balanceBase: number;
  type: string;
  creditLimit: number;
  savings: boolean;
}

/** Каждый остаток входит ровно в одну строку разбивки капитала. */
export function capitalBreakdown(
  accounts: readonly CapitalAccount[],
  debts?: Pick<DebtBreakdown, "owedToYou" | "owedByYou">
) {
  let cash = 0;
  let savings = 0;
  let personalDebt = 0;
  let loans = 0;
  let negativeBalances = 0;
  for (const account of accounts) {
    const balance = account.balanceBase;
    if (isDebtAccountType(account.type)) personalDebt += balance;
    else if (balance < 0) {
      if (account.type === "credit" || isLoanOrCreditCard(account)) loans += balance;
      else negativeBalances += balance;
    } else if (account.savings) savings += balance;
    else cash += balance;
  }
  const owedToYou = roundMoney(debts?.owedToYou ?? 0);
  const owedByYou = roundMoney(debts?.owedByYou ?? 0);
  // Остаток счёта — опорное число, даже если часть долга была до начала
  // загруженной истории. Остаток без контрагента учитывается по знаку.
  const unallocated = roundMoney(personalDebt - owedToYou + owedByYou);
  return {
    cash: roundMoney(cash),
    savings: roundMoney(savings),
    owedToYou: roundMoney(owedToYou + Math.max(0, unallocated)),
    owedByYou: roundMoney(-owedByYou + Math.min(0, unallocated)),
    loans: roundMoney(loans),
    negativeBalances: roundMoney(negativeBalances),
  };
}

/** День, с которого начинается период: сегодня минус N месяцев. `null` — с начала истории. */
export function capitalPeriodStart(period: CapitalPeriod, today: string): string | null {
  const months = CAPITAL_PERIODS.find((p) => p.id === period)?.months ?? null;
  if (months == null) return null;
  const [y, m, d] = today.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1 - months, d));
  return start.toISOString().slice(0, 10);
}

/**
 * Остатки за отрезок дат — с переносом остатка через дни без операций.
 *
 * Остаток не пропадает оттого, что в периоде не было операций: в октябре без
 * единой траты баланс — это остаток на конец сентября. Поэтому:
 *
 *   • первая точка — остаток на первый день отрезка: последняя точка ДО него,
 *     перенесённая на этот день (если в сам день операции не было);
 *   • последняя — тот же остаток на конец отрезка, но не позже сегодня:
 *     будущего остатка мы не знаем, а линия должна доходить до «сейчас»;
 *   • пусто — только если весь отрезок лежит раньше начала истории.
 *
 * Раньше период без операций давал пустой график и прочерки в «Совокупном
 * балансе» и «Наибольшем балансе», хотя деньги на счетах были (01.10.2026).
 *
 * Точка переносится целиком (`{ ...p, date }`) — так переносятся и остатки
 * отдельных счетов у графика «По счетам».
 */
export function clipBalances<T extends { date: string }>(
  series: T[],
  from: string | null,
  to: string | null,
  today: string
): T[] {
  const lo = from ?? "";
  const hi = to ?? "9999-12-31";
  const out = series.filter((p) => p.date >= lo && p.date <= hi);
  if (from) {
    let before: T | undefined;
    for (const p of series) {
      if (p.date < from) before = p;
      else break;
    }
    if (before && (out.length === 0 || out[0].date > from)) {
      out.unshift({ ...before, date: from });
    }
  }
  if (out.length === 0) return out;
  const end = hi < today ? hi : today;
  const last = out[out.length - 1];
  if (last.date < end) out.push({ ...last, date: end });
  return out;
}

/** Точки периода виджета «Капитал» — см. `clipBalances`; конец — сегодня. */
export function capitalSlice(
  series: CapitalPoint[],
  from: string | null,
  today?: string
): CapitalPoint[] {
  if (!from && !today) return series;
  // Без «сегодня» линию до конца не дотягиваем — кончается последней точкой.
  const end = today ?? series[series.length - 1]?.date ?? "";
  return clipBalances(series, from, null, end);
}

export interface CapitalSummary {
  current: number;
  start: number;
  delta: number;
  /** Изменение в процентах от стартового. `null`, когда старт не положителен — процент от нуля или долга ничего не значит. */
  pct: number | null;
  max: CapitalPoint;
  min: CapitalPoint;
  /** Средний прирост за месяц периода. `null` на отрезке короче месяца. */
  perMonth: number | null;
}

/**
 * `current` — остаток «сейчас», если он известен точнее последней точки: сумма
 * остатков счетов до копейки. Последняя точка ряда — то же число, сложенное
 * через всю историю операций, и в копейках оно могло разойтись с разбивкой
 * под ним и с «Балансами счетов».
 */
export function capitalSummary(
  points: CapitalPoint[],
  current?: number | null
): CapitalSummary | null {
  if (points.length === 0) return null;
  if (current != null && Number.isFinite(current)) {
    points = [...points.slice(0, -1), { ...points[points.length - 1], net: current }];
  }
  const first = points[0];
  const last = points[points.length - 1];
  let max = first;
  let min = first;
  for (const p of points) {
    if (p.net > max.net) max = p;
    if (p.net < min.net) min = p;
  }
  const delta = last.net - first.net;
  const days = (Date.parse(last.date) - Date.parse(first.date)) / 86_400_000;
  const months = days / 30.44;
  return {
    current: last.net,
    start: first.net,
    delta,
    pct: first.net > 0 ? (delta / first.net) * 100 : null,
    max,
    min,
    perMonth: months >= 1 ? delta / months : null,
  };
}

/**
 * Прорядить кривую для графика: за несколько лет набегают тысячи дневных
 * точек, а на ширину карточки их нужно несколько сотен. Берём последнюю точку
 * каждого шага — значение на конец недели или месяца, — и всегда сохраняем
 * первую и последнюю, чтобы график начинался и кончался там же, где числа
 * рядом. Общая для всех графиков остатков: короткий ряд — тот же массив.
 */
export function thinBalances<T>(points: T[], maxPoints = 400): T[] {
  if (points.length <= maxPoints) return points;
  // Первая и последняя — свои, между ними не больше `maxPoints − 2`.
  const step = Math.ceil((points.length - 2) / Math.max(1, maxPoints - 2));
  const out: T[] = [points[0]!];
  for (let i = step; i < points.length - 1; i += step) out.push(points[i]!);
  out.push(points[points.length - 1]!);
  return out;
}
