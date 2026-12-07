/**
 * Единая модель данных главной страницы.
 *
 * Все варианты главной читают её и только её. Смысл в том, чтобы «сколько
 * свободно» и «трачу ли больше обычного» считались один раз и одинаково: иначе
 * два варианта одной страницы покажут разные числа, и сравнивать их будет
 * бессмысленно.
 *
 * Три вещи здесь сделаны иначе, чем на старой главной:
 *   • операции берутся через `useAnalyticsTransactions` — значит страница
 *     наконец слушает разрез данных, как остальные десять экранов;
 *   • итог по предстоящим платежам считается в базовой валюте (см.
 *     `upcomingPayments`), а не складывает доллары с рублями;
 *   • текущий месяц сравнивается с прожитой долей прошлых, а не с целым
 *     месяцем — отсюда честный «темп» вместо «↓ 58 %» восемнадцатого числа.
 */

import { useEffect, useMemo } from "react";
import { useAnalyticsTransactions } from "./useAnalyticsTransactions";
import { useDataStore } from "../store/useDataStore";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { useCategoryMetaStore } from "../store/useCategoryMetaStore";
import { useOffBalanceStore } from "../store/useOffBalanceStore";
import { useNetWorthSeries } from "./useNetWorthSeries";
import { useLiveAccounts } from "./useLiveAccounts";
import {
  groupByMonth,
  groupByCategory,
  dailyExpenseMap,
  detectRecurring,
  balancesByAccount,
  buildInsights,
  detectMonthSpikes,
  type DayCell,
  type MonthBucket,
  type MonthSpike,
  type CategoryBucket,
  type Insight,
} from "../lib/aggregations";
import { buildNeedsWants, type NeedsWantsSplit } from "../lib/needsWants";
import { useBudgetsStore } from "../store/useBudgetsStore";
import { buildNotices, type Notice } from "../lib/dashboardNotices";
import { plannedFor, planTotals } from "../lib/budgets";
import { currentPeriod, periodKey, periodRange, shiftPeriod, yearRange, localToday } from "../lib/period";
import {
  monthProgress,
  paceRatio,
  projectExpense,
  upcomingPayments,
  upcomingTotal,
  freeMoney,
  monthEnd,
  forecastMonths,
  type MonthProgress,
  type UpcomingPayment,
  type FreeMoney,
} from "../lib/dashboardModel";
import type { Currency, Transaction } from "../types";
import { accountKeyOf } from "../lib/accountKey";
import { isDebtAccountType } from "../lib/accountType";
import type { CapitalAccountScope } from "../lib/capital";
import { debtsByCounterparty, type DebtBreakdown } from "../lib/debts";
import { useAccountDirectory } from "./useAccountDirectory";
import { roundMoney, sumMoney } from "../lib/money";

export interface DashboardAccount {
  /** Ключ счёта (`lib/accountKey`) — по нему открываются операции. */
  key: string;
  /** Название, у тёзок — с уточнением. */
  title: string;
  balanceBase: number;
  nativeBalance: number;
  nativeCurrency: Currency;
  type: string;
  creditLimit: number;
  savings: boolean;
  archive: boolean;
  offBalance: boolean;
}

/** Числа одного месяца для «Итогов месяца». */
export interface HeroMonth {
  ym: string;
  month: MonthProgress;
  factIncome: number;
  factExpense: number;
  free: FreeMoney;
  pace: number | null;
  planIncome: number | null;
  planExpense: number | null;
  /** Остаток на счетах на конец месяца (у текущего — сейчас). */
  netWorth: number;
}

export interface DashboardModel {
  ready: boolean;
  base: Currency;
  /** Месяц, о котором экран, YYYY-MM: идущий или выбранный. */
  ym: string;
  /** Идущий отчётный месяц — предстоящие платежи и прогноз всегда про него. */
  nowYm: string;
  /** Первый день отчётного периода — по нему подписываются его даты. */
  monthStartDay: number;
  /** Откуда взялся этот день: подсказка к пилюле объясняет это человеку. */
  monthStartDaySource: "zen" | "own" | "calendar";
  month: MonthProgress;
  /**
   * Прошлый отчётный месяц — для переключателя в «Итогах месяца», как
   * «Сентябрь (прошлый месяц)» в Дзен-мани. Те же поля, что у текущего.
   */
  prevMonth: HeroMonth;

  /** Совокупный баланс и его история. */
  netWorth: number;
  netWorthSeries: { date: string; net: number }[];
  capitalDebts?: Pick<DebtBreakdown, "owedToYou" | "owedByYou">;
  capitalAccountScope?: CapitalAccountScope;
  accounts: DashboardAccount[];
  /**
   * Все счета с остатком — и в балансе, и вне его (`offBalance`), независимо
   * от настройки. Для «Балансов счетов», где счета вне баланса включаются
   * своим переключателем.
   */
  accountsAll: DashboardAccount[];
  /** Настройка «Счета вне баланса»: по ней посчитаны `accounts` и `netWorth`. */
  includeOffBalance: boolean;
  /** Разложение баланса: обычные счета, накопительные, вне баланса. */
  liquid: number;
  savings: number;

  /** Факт текущего периода и прогноз до конца. */
  factIncome: number;
  factExpense: number;
  projIncome: number;
  projExpense: number;
  /** Во сколько раз темп трат отличается от обычного. `null` — не с чем сравнить. */
  pace: number | null;
  /** Средний расход за прошлые полные месяцы. */
  avgExpense: number;
  /** Сколько операций текущего периода дошло до расчёта. */
  currentCount: number;
  /**
   * В текущем периоде есть хоть одна учтённая операция.
   *
   * `false` при живой истории означает, что период вычистил фильтр — разрез
   * данных или скрытые внебалансовые счета. Варианты обязаны сказать об этом
   * прямо, а не показывать нули как факт.
   */
  hasCurrentData: boolean;
  /**
   * План месяца из раздела «Бюджет», если он у пользователя заведён.
   *
   * Показывается ОТДЕЛЬНО от факта и никогда с ним не смешивается: раньше
   * прогноз дохода подменялся средним за прошлые месяцы, и на главной стояло
   * «543,8 тыс», когда месяц принёс 159 тыс, — числа расходились с «Бюджетом»
   * без всякого объяснения. `null` — планов нет.
   */
  planIncome: number | null;
  planExpense: number | null;

  upcoming: UpcomingPayment[];
  upcomingTotalBase: number;
  free: FreeMoney;

  /** Помесячная история и прогноз для графика. */
  months: MonthBucket[];
  /** История месяцев и прогноз следом за ней. */
  forecast: { ym: string; income: number; expense: number; isForecast: boolean }[];
  /** Доходы и расходы по категориям выбранного периода. */
  categories: CategoryBucket[];
  /** Категории, которые в этом месяце заметно разогнались. */
  spikes: MonthSpike[];
  needsWants: NeedsWantsSplit | null;
  dayMap: Map<string, DayCell>;
  insights: Insight[];
  /** Ближайшие регулярные, включая уже прошедшие в этом месяце — для счётчика. */
  recurringMonthlyCount: number;
  /**
   * Отобранные и упорядоченные наблюдения для блока «Что заметно».
   *
   * Собираются в чистой функции `buildNotices`, а не в вёрстке: иначе каждая
   * раскладка решала бы сама, что показать, и четыре варианта разъехались бы
   * по содержанию, а не по виду.
   */
  notices: Notice[];
}

/** Сколько месяцев истории берём для «обычного» расхода. */
const AVG_WINDOW = 6;

/**
 * Главная с включёнными «Фильтрами и выбором месяца»: месяц выбран, операции
 * уже прошли общие фильтры, а капитал считается по счетам из фильтра.
 */
export interface DashboardModelOptions {
  /** Месяц, о котором экран, YYYY-MM. Без него — текущий отчётный. */
  ym?: string;
  /** Свои операции вместо разреза аналитики — например, после общих фильтров. */
  transactions?: Transaction[];
  /**
   * Счета, по которым считать капитал и показывать остатки. `null` — как на
   * главной: счета «в балансе» по настройке.
   */
  accountKeys?: readonly string[] | null;
  /**
   * Операции для кривой капитала. Остаток счёта не зависит от того, какие
   * статьи отмечены в фильтре, поэтому кривую считают по всем операциям.
   */
  capitalTransactions?: Transaction[];
}

export function useDashboardModel(opts: DashboardModelOptions = {}): DashboardModel {
  const analytics = useAnalyticsTransactions();
  const allTransactions = useDataStore((s) => s.transactions);
  const transactions = opts.transactions ?? analytics;
  const accountKeys = opts.accountKeys ?? null;
  const rates = useDataStore((s) => s.rates);
  const base = rates.base;
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);
  const ownDaySet = useReportPeriodStore((s) => s.ownSet);
  const zenDay = useReportPeriodStore((s) => s.zenDay);
  const monthStartDaySource: DashboardModel["monthStartDaySource"] = ownDaySet
    ? "own"
    : zenDay !== null
      ? "zen"
      : "calendar";

  const categoryMeta = useCategoryMetaStore((s) => s.meta);
  const metaHydrate = useCategoryMetaStore((s) => s.hydrate);
  const metaLoaded = useCategoryMetaStore((s) => s.loaded);
  useEffect(() => {
    if (!metaLoaded) metaHydrate();
  }, [metaLoaded, metaHydrate]);

  const includeOffBalance = useOffBalanceStore((s) => s.includeOffBalance);

  const budgetLines = useBudgetsStore((s) => s.lines);
  const budgetsHydrate = useBudgetsStore((s) => s.hydrate);
  const budgetsLoaded = useBudgetsStore((s) => s.loaded);
  useEffect(() => {
    if (!budgetsLoaded) void budgetsHydrate();
  }, [budgetsLoaded, budgetsHydrate]);

  // Счета из кэша Дзен-мани: там есть начальные остатки и признаки
  // «накопительный» / «вне баланса», которых по одним операциям не восстановить.
  const liveAccounts = useLiveAccounts();

  // Идущий отчётный месяц — от него строится прогноз, какой бы месяц ни был выбран.
  const nowYm = useMemo(() => currentPeriod(monthStartDay), [monthStartDay]);
  const ym = opts.ym ?? nowYm;
  const month = useMemo(() => monthProgress(ym, new Date(), monthStartDay), [ym, monthStartDay]);

  const months = useMemo(
    () => groupByMonth(transactions, { monthStartDay }),
    [transactions, monthStartDay]
  );
  // Прогноз строится по ЗАВЕРШЁННЫМ месяцам: текущий неполный, и в среднем он
  // занижал бы все месяцы вперёд. Сезонность добавляет различие между ними —
  // раньше на все три ставилось одно и то же число.
  const forecast = useMemo(() => {
    const history = months.map((b) => ({
      ym: b.ym,
      income: b.income,
      expense: b.expense,
      isForecast: false,
    }));
    const complete = months.filter((b) => b.ym < nowYm);
    // Прогноз начинается со следующего месяца после текущего: сам текущий уже
    // нарисован фактом, пусть и неполным.
    return [...history, ...forecastMonths(complete, 3, 6, nowYm)];
  }, [months, nowYm]);
  const netWorthSeries = useNetWorthSeries(opts.capitalTransactions ?? transactions, accountKeys);
  const dayMap = useMemo(() => dailyExpenseMap(transactions), [transactions]);
  const recurring = useMemo(() => detectRecurring(transactions), [transactions]);
  const spikes = useMemo(
    () => detectMonthSpikes(transactions, 1.5, monthStartDay),
    [transactions, monthStartDay]
  );

  const insights = useMemo(() => {
    // Год — отчётный: с первым днём не 1-го числа он сдвинут так же, как месяц,
    // иначе «в этом месяце» в наблюдениях считало бы чужой отрезок.
    const year = new Date().getFullYear();
    const { from, to } = yearRange(year, monthStartDay);
    return buildInsights(
      transactions.filter((t) => t.date >= from && t.date <= to),
      monthStartDay
    );
  }, [transactions, monthStartDay]);

  const thisMonthTxs = useMemo(
    () => transactions.filter((t) => periodKey(t.date, monthStartDay) === ym),
    [transactions, monthStartDay, ym]
  );

  const categories = useMemo(
    () => groupByCategory(thisMonthTxs, "top"),
    [thisMonthTxs]
  );

  // Обязательное / необязательное считаем по последнему ЗАВЕРШЁННОМУ месяцу:
  // в текущем половина обязательных платежей ещё не прошла, и доля вышла бы
  // заниженной просто потому, что сегодня восемнадцатое.
  const needsWants = useMemo(() => {
    const complete = months.filter((m) => m.ym < ym);
    const lastYM = complete[complete.length - 1]?.ym;
    if (!lastYM) return null;
    const txs = transactions.filter((t) => periodKey(t.date, monthStartDay) === lastYM);
    return buildNeedsWants(txs, categoryMeta);
  }, [months, ym, transactions, monthStartDay, categoryMeta]);

  const dir = useAccountDirectory();
  const accountsAll = useMemo<DashboardAccount[]>(() => {
    if (liveAccounts && liveAccounts.length > 0) {
      // Архивные остаются, пока на них есть деньги: Дзен-мани считает их
      // остаток в итогах (и в накоплениях, и в долгах), и наш итог берёт их из
      // истории остатков. Спрячь мы строку — сумма строк разошлась бы с итогом
      // ровно на этот остаток. Пустые архивные отсекает проверка остатка.
      return liveAccounts
        .filter((a) => Math.abs(a.balance) > 0.005)
        .map((a) => ({
          key: accountKeyOf(a),
          title: dir.label(accountKeyOf(a)),
          balanceBase:
            a.currency === base
              ? a.balance
              : roundMoney(a.balance * (rates.rates[a.currency] || 1)),
          nativeBalance: a.balance,
          nativeCurrency: a.currency,
          type: a.type,
          creditLimit: a.creditLimit,
          savings: a.savings,
          archive: a.archive,
          offBalance: !a.inBalance,
        }))
        // Архивные — в конце, как на «Счетах»: закрытый счёт не должен
        // оказаться первым только потому, что на нём что-то осталось.
        .sort(
          (a, b) =>
            Number(a.archive) - Number(b.archive) ||
            Math.abs(b.balanceBase) - Math.abs(a.balanceBase)
        );
    }
    return balancesByAccount(transactions)
      .filter((a) => Math.abs(a.balance) > 0.005)
      .map((a) => ({
        key: a.account,
        title: dir.label(a.account),
        balanceBase: a.balance,
        nativeBalance: a.balance,
        nativeCurrency: base,
        type: "",
        creditLimit: 0,
        savings: false,
        archive: false,
        offBalance: false,
      }))
      .sort((a, b) => Math.abs(b.balanceBase) - Math.abs(a.balanceBase));
  }, [liveAccounts, transactions, base, rates, dir]);
  const includesAccount = useMemo(() => {
    // Счета из фильтра берём как есть: отметили счёт вне баланса — значит,
    // хотят его видеть, что бы ни стояло в «Расчётах».
    const picked = accountKeys ? new Set(accountKeys) : null;
    return (key: string, offBalance: boolean) => picked ? picked.has(key) : includeOffBalance || !offBalance;
  }, [includeOffBalance, accountKeys]);
  const accounts = useMemo(
    () => accountsAll.filter((a) => includesAccount(a.key, a.offBalance)),
    [accountsAll, includesAccount]
  );
  const capitalAccountScope: CapitalAccountScope | undefined = liveAccounts?.length
    ? accountKeys !== null ? "selected" : includeOffBalance ? "all" : "inBalance"
    : undefined;
  const capitalDebts = useMemo(() => {
    // У счёта с нулевым сальдо могут остаться встречные долги. Для такой
    // разбивки нужны все проводки включённых счетов, даже вне периода.
    const includedDebts = liveAccounts?.filter((a) =>
      isDebtAccountType(a.type) && includesAccount(accountKeyOf(a), !a.inBalance)
    );
    if (!includedDebts?.length) return undefined;
    return debtsByCounterparty(allTransactions, new Set(includedDebts.map((a) => a.title)), {
      accountIds: new Set(includedDebts.map((a) => a.id)),
      rates,
    });
  }, [allTransactions, includesAccount, liveAccounts, rates]);

  // С Дзен-мани «на счетах сейчас» — ровно сумма строк «Балансов счетов»:
  // те же остатки, по тому же курсу, до копейки. Последняя точка истории
  // считает то же самое, но через тысячи операций, и могла разойтись со
  // строками на копейки. Без Дзен-мани (CSV) остатки известны только из
  // истории с поправками — её и берём.
  const netWorth =
    liveAccounts && liveAccounts.length > 0
      ? sumMoney(accounts.map((a) => a.balanceBase))
      : netWorthSeries.length
        ? netWorthSeries[netWorthSeries.length - 1].net
        : sumMoney(accounts.map((a) => a.balanceBase));

  const { liquid, savings } = useMemo(() => {
    let liq = 0;
    let sav = 0;
    for (const a of accounts) {
      if (a.savings) sav += a.balanceBase;
      else liq += a.balanceBase;
    }
    return { liquid: liq, savings: sav };
  }, [accounts]);

  const current = months.find((m) => m.ym === ym);
  const factIncome = current?.income ?? 0;
  const factExpense = current?.expense ?? 0;
  // Сколько операций текущего периода реально дошло до расчёта. Ноль при живой
  // истории — это не «месяц без трат», а фильтр: разрез данных или скрытые
  // внебалансовые счета. Показывать в таком случае бодрое «свободно 534 135 ₽»
  // нельзя, поэтому варианты обязаны проверить этот признак.
  const currentCount = current?.count ?? 0;
  const hasCurrentData = currentCount > 0;

  // «Обычный» месяц — среднее по последним завершённым, без текущего:
  // он неполный и занизил бы планку, с которой сравниваем темп.
  const avgExpense = useMemo(() => {
    const complete = months.filter((m) => m.ym < ym).slice(-AVG_WINDOW);
    if (complete.length === 0) return 0;
    return complete.reduce((s, m) => s + m.expense, 0) / complete.length;
  }, [months, ym]);


  // Темп считаем только когда в периоде вообще что-то потрачено. При нулевом
  // факте формула даёт ровно −100 %, и «темп на 100 % ниже обычного» звучит
  // как достижение, хотя означает всего лишь отсутствие данных.
  const pace = factExpense > 0 ? paceRatio(factExpense, month.progress, avgExpense) : null;
  const projExpense = month.running
    ? Math.max(factExpense, projectExpense(factExpense, month.progress))
    : factExpense;
  // Доход НЕ прогнозируем вовсе. По темпу нельзя — зарплата приходит одним
  // днём; средним за прошлые месяцы нельзя тем более — это уже не прогноз, а
  // подмена факта, из-за которой главная и «Бюджет» показывали разные числа.
  // Ожидаемый доход, если он вообще известен, — это план месяца, и он живёт
  // отдельным полем.
  const projIncome = factIncome;

  const today = localToday();
  // Комментарий берём у последней операции группы: `txIds` идут по возрастанию
  // даты, и именно свежий комментарий объясняет, что это за платёж.
  const commentFor = useMemo(() => {
    const byId = new Map(transactions.map((t) => [t.id, t]));
    return (c: { txIds: string[] }) =>
      byId.get(c.txIds[c.txIds.length - 1])?.comment?.trim() || undefined;
  }, [transactions]);

  const upcoming = useMemo(
    () => upcomingPayments(recurring, rates, today, monthEnd(nowYm, monthStartDay), commentFor),
    [recurring, rates, today, nowYm, monthStartDay, commentFor]
  );
  const upcomingTotalBase = useMemo(() => upcomingTotal(upcoming), [upcoming]);

  const free = freeMoney({ factIncome, factExpense });

  // План месяца берём из тех же строк бюджета и по тому же правилу, что и
  // раздел «Бюджет»: подстатья под «запертым» родителем в итог не идёт.
  const { planIncome, planExpense } = useMemo(() => {
    if (!budgetLines.length) return { planIncome: null, planExpense: null };
    const { income, expense } = planTotals(budgetLines, ym);
    return { planIncome: income, planExpense: expense };
  }, [budgetLines, ym]);

  // Прошлый месяц — закрытый: темп сравнивается с месяцами ДО него, план —
  // его собственный, остаток — на его последний день.
  const prevMonth = useMemo<HeroMonth>(() => {
    const prevYm = shiftPeriod(ym, -1);
    const bucket = months.find((b) => b.ym === prevYm);
    const inc = bucket?.income ?? 0;
    const exp = bucket?.expense ?? 0;
    const before = months.filter((b) => b.ym < prevYm).slice(-AVG_WINDOW);
    const avg = before.length ? before.reduce((s, b) => s + b.expense, 0) / before.length : 0;
    const end = periodRange(prevYm, monthStartDay).to;
    let nw = 0;
    for (const p of netWorthSeries) {
      if (p.date > end) break;
      nw = p.net;
    }
    const plans = budgetLines.length ? planTotals(budgetLines, prevYm) : null;
    return {
      ym: prevYm,
      month: monthProgress(prevYm, new Date(), monthStartDay),
      factIncome: inc,
      factExpense: exp,
      free: freeMoney({ factIncome: inc, factExpense: exp }),
      pace: exp > 0 ? paceRatio(exp, 1, avg) : null,
      planIncome: plans ? plans.income : null,
      planExpense: plans ? plans.expense : null,
      netWorth: nw,
    };
  }, [ym, months, monthStartDay, netWorthSeries, budgetLines]);

  // Факт по статьям за месяц — в том же виде, в каком его ждёт фильтр наблюдений.
  const factByCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of categories) {
      if (c.expense > 0) map.set(c.category, c.expense);
    }
    return map;
  }, [categories]);

  const planByCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of budgetLines) {
      if (line.kind === "income") continue;
      const p = plannedFor(line, ym);
      if (p === 0) continue;
      map.set(line.category, (map.get(line.category) ?? 0) + p);
    }
    return map;
  }, [budgetLines, ym]);

  const notices = useMemo(() => {
    const all = buildNotices({
      ym,
      base,
      today,
      spikes,
      recurring,
      planByCategory,
      factByCategory,
      insights,
    });
    // У прошедшего месяца остаётся только то, что про него самого: пробитый
    // план и разогнавшиеся статьи. Пропущенные платежи, подорожавшие подписки
    // и наблюдения за год считаются от сегодняшнего дня.
    return ym === nowYm ? all : all.filter((n) => n.kind === "plan" || n.kind === "spike");
  }, [ym, nowYm, base, today, spikes, recurring, planByCategory, factByCategory, insights]);

  const recurringMonthlyCount = useMemo(
    () => recurring.filter((r) => !r.stale && r.cadence === "monthly").length,
    [recurring]
  );

  return {
    ready: transactions.length > 0,
    base,
    ym,
    nowYm,
    monthStartDay,
    monthStartDaySource,
    month,
    prevMonth,
    netWorth,
    netWorthSeries,
    capitalDebts,
    capitalAccountScope,
    accounts,
    accountsAll,
    includeOffBalance,
    liquid,
    savings,
    factIncome,
    factExpense,
    projIncome,
    projExpense,
    pace,
    avgExpense,
    currentCount,
    hasCurrentData,
    planIncome,
    planExpense,
    upcoming,
    upcomingTotalBase,
    free,
    months,
    forecast,
    categories,
    spikes,
    needsWants,
    dayMap,
    insights,
    recurringMonthlyCount,
    notices,
  };
}
