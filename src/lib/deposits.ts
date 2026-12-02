/**
 * Планируемая доходность вкладов (issue #81).
 *
 * Дзен-мани хранит у вклада всё, что нужно для расчёта: дату открытия, срок,
 * ставку, периодичность начисления и капитализацию. Мы их и раньше выгружали —
 * они приезжают в том же обмене, что и остатки, и правятся в карточке счёта, —
 * но нигде не считали. Здесь считаем.
 *
 * Прошедшие начисления оцениваем от суммы при открытии, предстоящие — от
 * текущего остатка. Расчёт следует графику выплат и предполагает неизменные
 * условия вклада. Пополнения, снятия и налог с процентов в прогноз не входят.
 */

import { addDays, addMonths, differenceInCalendarDays, differenceInCalendarMonths, parseISO } from "date-fns";
import { toIsoDate } from "./period";
import type { ZenTermUnit } from "./zenmoney";

/** Параметры вклада — ровно те поля, что приезжают из Дзен-мани. */
export interface DepositTerms {
  /** Годовая ставка, %. */
  percent: number | null;
  /** Дата открытия, ISO. */
  startDate: string | null;
  /** Срок: сколько единиц и каких. */
  endDateOffset: number | null;
  endDateOffsetInterval: ZenTermUnit | null;
  /** Периодичность начисления процентов. */
  payoffStep: number | null;
  payoffInterval: ZenTermUnit | null;
  /** Капитализация: проценты остаются на вкладе и сами начинают работать. */
  capitalization: boolean | null;
}

export interface DepositProjection {
  /** Годовая ставка, % — та же, что задана у счёта. */
  percent: number;
  /** Конец срока, ISO. */
  endDate: string;
  /** Сколько дней осталось. Ноль — срок вышел. */
  daysLeft: number;
  /** Весь срок в днях. */
  daysTotal: number;
  /** Выплат в год. `null` — разовая выплата в конце срока или неизвестный график. */
  payoutsPerYear: number | null;
  /** Проценты за ВЕСЬ срок от текущего остатка. */
  interestTotal: number;
  /** Оценка уже начисленных процентов по графику, от суммы при открытии. */
  interestAccrued: number | null;
  /** Проценты, которые ещё ожидаются к выплате до конца срока. */
  interestLeft: number;
  /** Сумма вклада и всех процентов к концу срока. */
  atMaturity: number | null;
  /** Капитализация учтена в расчёте. */
  compounded: boolean;
}

/** Сколько дней в одной единице срока. Месяц и год — средние: банк считает по
 *  календарю, но для прогноза «сколько набежит» этой точности достаточно. */
const DAYS: Record<ZenTermUnit, number> = {
  day: 1,
  week: 7,
  month: 30.4375,
  year: 365.25,
};

/**
 * Срок в годах — из самих единиц договора, а не через дни.
 *
 * Через дни годичный вклад давал 0,9993 года: год округляется до 365 дней, а
 * делится на 365,25 — и ставка 12 % превращалась в 11,99 %. Договор оперирует
 * годами и месяцами, ими и считаем: год это год, двенадцать месяцев — тоже.
 * Дни нужны только для даты окончания и для остатка срока.
 */
function termYears(offset: number, unit: ZenTermUnit): number {
  if (unit === "year") return offset;
  if (unit === "month") return offset / 12;
  return (offset * DAYS[unit]) / 365.25;
}

/** Месячные и годовые выплаты привязаны к дню открытия вклада. */
function addTerm(from: Date, length: number, unit: ZenTermUnit): Date {
  if (unit === "month" || unit === "year") {
    return addMonths(from, length * (unit === "year" ? 12 : 1));
  }
  return addDays(from, length * DAYS[unit]);
}

function completedPayouts(from: Date, today: Date, step: number, unit: ZenTermUnit): number {
  if (unit === "day" || unit === "week") {
    return Math.max(0, Math.floor(differenceInCalendarDays(today, from) / (step * DAYS[unit])));
  }
  const stepMonths = step * (unit === "year" ? 12 : 1);
  const count = Math.floor(differenceInCalendarMonths(today, from) / stepMonths);
  if (count <= 0) return 0;
  return addMonths(from, count * stepMonths) > today ? count - 1 : count;
}

/**
 * Прогноз по одному вкладу. `null` — считать не из чего: нет ставки, даты
 * открытия или срока. Молчать в таком случае честнее, чем показать ноль:
 * ноль означал бы «вклад ничего не принесёт».
 */
export function projectDeposit(
  balance: number,
  terms: DepositTerms,
  todayIso: string,
  openingBalance = 0
): DepositProjection | null {
  const { percent, startDate, endDateOffset, endDateOffsetInterval, payoffStep, payoffInterval } = terms;
  if (!percent || percent <= 0) return null;
  if (!startDate || !endDateOffset || !endDateOffsetInterval) return null;
  if (!(balance > 0)) return null;

  const opened = parseISO(startDate);
  const today = parseISO(todayIso);
  const maturity = addTerm(opened, endDateOffset, endDateOffsetInterval);
  const daysTotal = differenceInCalendarDays(maturity, opened);
  if (!(daysTotal > 0) || Number.isNaN(today.getTime())) return null;
  const daysLeft = Math.max(0, differenceInCalendarDays(maturity, today));

  const rate = percent / 100;
  const yearsTotal = termYears(endDateOffset, endDateOffsetInterval);
  const payoffYears = payoffStep && payoffStep > 0 && payoffInterval
    ? termYears(payoffStep, payoffInterval)
    : null;
  // Дзен-мани передаёт разовую выплату парой 0/null. Редактор DzenAnalytics
  // также сохранял её как интервал длиной во весь срок вклада.
  const payoutAtMaturity = (payoffStep === 0 && payoffInterval === null) ||
    (payoffYears !== null && payoffYears >= yearsTotal);
  const payoutsPerYear = payoffYears !== null && !payoutAtMaturity ? 1 / payoffYears : null;
  const compoundPeriod = terms.capitalization === true && !payoutAtMaturity ? payoffYears : null;
  const compounded = compoundPeriod !== null;

  const grow = (years: number) => {
    if (compoundPeriod === null) return rate * years;
    // Учитываем погрешность деления на границе целого периода. В неполном
    // периоде до закрытия вклада промежуточного начисления уже нет.
    const fullPeriods = Math.floor(years / compoundPeriod + 1e-9);
    const tailYears = Math.max(0, years - fullPeriods * compoundPeriod);
    return (1 + rate * compoundPeriod) ** fullPeriods * (1 + rate * tailYears) - 1;
  };

  const interestTotal = balance * grow(yearsTotal);
  let paidYears: number | null = null;
  if (payoutAtMaturity) {
    paidYears = daysLeft === 0 ? yearsTotal : 0;
  } else if (payoffYears !== null && payoffStep && payoffInterval) {
    paidYears = daysLeft === 0
      ? yearsTotal
      : Math.min(yearsTotal, completedPayouts(opened, today, payoffStep, payoffInterval) * payoffYears);
  }
  const interestAccrued = paidYears === 0 ? 0
    : paidYears !== null && openingBalance > 0 ? openingBalance * grow(paidYears)
    : null;
  const pendingYears = daysLeft === 0 ? 0
    : paidYears === null ? daysLeft / 365.25
    : yearsTotal - paidYears;
  const interestLeft = balance * grow(pendingYears);
  // При капитализации начисленные проценты уже входят в текущий остаток.
  const accruedOutsideBalance = terms.capitalization === false ? interestAccrued : 0;
  const atMaturity = accruedOutsideBalance === null ? null : balance + accruedOutsideBalance + interestLeft;
  return {
    percent,
    endDate: toIsoDate(maturity),
    daysLeft,
    daysTotal,
    payoutsPerYear,
    interestTotal,
    interestAccrued,
    interestLeft,
    atMaturity,
    compounded,
  };
}

/** Строка свода: счёт вместе со своим прогнозом. */
export interface DepositRow<T> {
  account: T;
  balance: number;
  projection: DepositProjection;
}

/** Итог по всем вкладам — то, ради чего свод и собирают. */
export interface DepositTotals {
  balance: number;
  interestAccrued: number | null;
  interestLeft: number;
  atMaturity: number | null;
  /** Средняя ставка, взвешенная по остатку: у вклада на миллион под 20 % и
   *  вклада на тысячу под 5 % средняя «12,5 %» была бы бессмыслицей. */
  avgPercent: number;
}

export function depositTotals<T>(rows: DepositRow<T>[]): DepositTotals {
  let balance = 0;
  let interestAccrued: number | null = 0;
  let interestLeft = 0;
  let atMaturity: number | null = 0;
  let weighted = 0;
  for (const r of rows) {
    const projection = r.projection;
    balance += r.balance;
    const accrued = projection.interestAccrued;
    interestAccrued = interestAccrued !== null && accrued !== null ? interestAccrued + accrued : null;
    interestLeft += projection.interestLeft;
    atMaturity = atMaturity !== null && projection.atMaturity !== null ? atMaturity + projection.atMaturity : null;
    weighted += r.balance * projection.percent;
  }
  return {
    balance,
    interestAccrued,
    interestLeft,
    atMaturity,
    avgPercent: balance > 0 ? weighted / balance : 0,
  };
}
