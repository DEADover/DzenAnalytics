/**
 * Данные виджета «Свободные деньги» (issue #96).
 *
 * Хук только СОБИРАЕТ; вся арифметика — в `lib/freeMoney`, под тестами. Собирать
 * приходится из сырого кэша Дзен-мани, а не из наших моделей: считаем мы по
 * правилам самого Дзен-мани (см. заголовок `lib/freeMoney`), и бюджетные строки,
 * назначенные операции и теги нужны ровно в том виде, в каком их прислал он.
 *
 * НАСТРОЙКИ ТОЖЕ ЕГО. `monthStartDay`, `planBalanceMode` и `isForecastEnabled`
 * приезжают в объекте `user` — заводить рядом свои значило бы позволить виджету
 * молча разойтись с приложением на телефоне. Своих у нас две: метод деления по
 * дням и неснижаемый остаток.
 */

import { useMemo, useSyncExternalStore } from "react";
import { peekZenCache, subscribeZenCache } from "../lib/zenCacheMemo";
import { zenPlanSettings } from "../lib/zenPlanRules";
import { plannedPlans } from "../lib/plannedPlans";
import { useZenPlanRules } from "./useZenPlanRules";
import { useZenPlanned } from "./useZenPlanned";
import { useFreeMoneyStore } from "../store/useFreeMoneyStore";
import { useDataStore } from "../store/useDataStore";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { usePlannedDeletionsStore } from "../store/usePlannedDeletionsStore";
import { periodDayCount, periodKey, periodRange } from "../lib/period";
import type { ZenCache } from "../lib/zenmoneyCache";
import type { CurrencyRates } from "../types";
import { fulfilledMarkerIds, plannedOpsByTagMonth } from "../lib/zenBudgets";
import {
  allowanceRatio,
  dailyAllowance,
  freeSpentToday,
  freeToSpend,
  incomePlanTotal,
  incomeStillToCome,
  moneyBreakdown,
  planRemainder,
  spendableAccounts,
  type BalanceMode,
  type DailyAllowance,
  type DailyMethod,
  type MoneyBreakdown,
  type PlanLeft,
  type PlanRow,
  type SpendableAccount,
} from "../lib/freeMoney";

export interface FreeMoneyModel {
  /** Есть с чем работать: подключён Дзен-мани и счета известны. */
  ready: boolean;
  money: MoneyBreakdown;
  /** Остаток плана — всего и по строкам бюджета. */
  planLeft: number;
  planRows: PlanLeft[];
  /** Потрачено мимо плана: ровно на столько свободных денег стало меньше. */
  overspent: number;
  free: number;
  /** Сколько свободных было бы, если бы ни одна статья не вышла за бюджет. */
  freeTotal: number;
  allowance: DailyAllowance;
  /** Сколько положено на сегодня: лимит плюс сэкономленное, если оно есть. */
  today: number;
  /** Сколько свободных съел сегодняшний день. Минус — сегодня их прибавилось. */
  spentToday: number;
  /** Сколько осталось на сегодня; минус — перерасход, прошлых дней тоже. */
  todayLeft: number;
  /** Доля сегодняшних денег, которая ещё не потрачена, — для кольца. */
  ratio: number;
  method: DailyMethod;
  balanceMode: BalanceMode;
  daysTotal: number;
  daysLeft: number;
  periodEnd: string;
}

/** Пустая модель — виджету нечего показывать (нет Дзен-мани). */
const EMPTY: FreeMoneyModel = {
  ready: false,
  money: { balance: 0, stillToCome: 0, excluded: 0, total: 0 },
  planLeft: 0,
  planRows: [],
  overspent: 0,
  free: 0,
  freeTotal: 0,
  allowance: { perDay: 0, saved: null },
  today: 0,
  spentToday: 0,
  todayLeft: 0,
  ratio: 0,
  method: "cumulative",
  balanceMode: "excludeOpeningBalance",
  daysTotal: 1,
  daysLeft: 1,
  periodEnd: "",
};

export function useFreeMoney(
  accounts: SpendableAccount[],
  today: string
): FreeMoneyModel {
  const ownStartDay = useReportPeriodStore((s) => s.monthStartDay);
  const method = useFreeMoneyStore((s) => s.method);
  const reserve = useFreeMoneyStore((s) => s.reserve);
  const rates = useDataStore((s) => s.rates);
  const histDayRates = useDataStore((s) => s.histDayRates);
  const plannedDeletions = usePlannedDeletionsStore((s) => s.deletions);
  const cache = useSyncExternalStore(subscribeZenCache, peekZenCache, peekZenCache);

  const mine = useMemo(() => spendableAccounts(accounts), [accounts]);

  return useMemo(() => {
    if (!cache || mine.length === 0) return EMPTY;
    const core = zenPeriodPlan(cache, today, ownStartDay, rates, histDayRates, plannedDeletions);
    const {
      balanceMode,
      range,
      daysTotal,
      daysLeft,
      periodBalance,
      exchangeDiff,
      untaggedSpent,
      expenseToday,
      factYesterday,
      planRows,
      aheadOut,
      parents,
      stillToCome,
      planFree,
      plan,
    } = core;
    const balance =
      balanceMode === "includeOpeningBalance"
        ? mine.reduce((s, a) => s + a.balanceBase, 0)
        : periodBalance;
    const money = moneyBreakdown({ balance, stillToCome, excluded: reserve });
    const free = freeToSpend(money, plan.total);

    // ── Сколько свободных денег съел сегодняшний день ─────────────────────
    // Тот же остаток плана на вчерашний вечер показывает, сколько сегодняшних
    // трат план впитал; остальное ушло из свободных. Назначенные операции для
    // обоих срезов берём одни и те же: исполненная сегодня остаётся в плане и
    // разницы не создаёт — она и была запланирована.
    const planBefore = planRemainder(planRows, aheadOut, factYesterday, parents);
    const spentToday = freeSpentToday({
      expenseToday,
      planLeftBefore: planBefore.total,
      planLeftNow: plan.total,
    });

    // Лимит дня считается от свободных НА НАЧАЛО ДНЯ: сегодняшняя трата не
    // должна уменьшать сегодняшний же лимит, иначе превышение недостижимо.
    const freeAtDayStart = free + spentToday;
    const allowance = dailyAllowance({
      method,
      free: freeAtDayStart,
      daysLeft,
      planFree: planFree - reserve,
      daysTotal,
    });
    const saved = allowance.saved ?? 0;
    // Положено на сегодня — лимит и сэкономленное. Перерасход прошлых дней
    // положенное не уменьшает, а вычитается из остатка: «43 935 ₽ сверх 1 370 ₽».
    const todayTotal = allowance.perDay + Math.max(0, saved);
    const todayLeft = allowance.perDay + saved - spentToday;
    // Курсовая разница — не перебор: на неё «из» и не должно отличаться.
    const overspent = Math.max(0, plan.overspent + untaggedSpent - exchangeDiff);

    return {
      ready: true,
      money,
      planLeft: plan.total,
      planRows: plan.rows,
      overspent,
      free,
      freeTotal: free + overspent,
      allowance,
      today: todayTotal,
      spentToday,
      todayLeft,
      // Кольцо показывает ОДИН день: сколько из сегодняшних денег ещё цело.
      ratio: allowanceRatio(todayLeft, todayTotal),
      method,
      balanceMode,
      daysTotal,
      daysLeft,
      periodEnd: range.to,
    };
  }, [
    cache,
    mine,
    rates,
    histDayRates,
    reserve,
    method,
    ownStartDay,
    today,
    plannedDeletions,
  ]);
}

/**
 * Сколько ещё осталось по плану текущего периода Дзен-мани — для прогноза до
 * конца месяца на графиках. Тот же расчёт, что у «Свободных денег»: расходы —
 * сумма остатков статей (назначенные операции внутри), доходы — «ещё
 * поступит». `null` — Дзен-мани не подключён.
 */
export function useZenPlanLeft(
  today: string
): { from: string; to: string; expense: number; income: number } | null {
  const ownStartDay = useReportPeriodStore((s) => s.monthStartDay);
  const rates = useDataStore((s) => s.rates);
  const histDayRates = useDataStore((s) => s.histDayRates);
  const plannedDeletions = usePlannedDeletionsStore((s) => s.deletions);
  const cache = useSyncExternalStore(subscribeZenCache, peekZenCache, peekZenCache);
  // Назначенные переводы через границу баланса — «Платежи на …» у строк
  // «Кредиты и кредитки», «Накопления» в «Планах»: входят в «Ещё в планах» и
  // «ещё поступит», как в бюджете (см. `plannedPlans`, `planGroup`).
  const rules = useZenPlanRules();
  const planned = useZenPlanned(today, "9999-12-31");
  return useMemo(() => {
    if (!cache) return null;
    const core = zenPeriodPlan(cache, today, ownStartDay, rates, histDayRates, plannedDeletions);
    const groupAhead = { income: 0, expense: 0 };
    if (rules && planned) {
      const scope = { accounts: new Set<string>(), perimeterTransfers: false, zen: rules };
      for (const p of plannedPlans(planned, scope, today, core.startDay, rules.forecasts))
        if (p.planGroup && p.ym === core.ym) groupAhead[p.kind] += p.ahead;
    }
    return {
      from: core.range.from,
      to: core.range.to,
      expense: core.plan.total + groupAhead.expense,
      income: core.stillToCome + groupAhead.income,
    };
  }, [cache, today, ownStartDay, rates, histDayRates, plannedDeletions, rules, planned]);
}

/**
 * План периода Дзен-мани на сегодня: факт по статьям, назначенные операции,
 * остаток плана расходов (сумма остатков статей) и «ещё поступит».
 *
 * Отдельно от виджета, потому что остаток плана нужен и графикам: прогноз до
 * конца месяца тянется к нему (как «План на день» в приложении). Счета виджета
 * здесь не нужны — только кэш Дзен-мани.
 */
export function zenPeriodPlan(
  cache: ZenCache,
  today: string,
  ownStartDay: number,
  rates: CurrencyRates,
  histDayRates: Record<string, Record<string, number>>,
  plannedDeletions: Record<string, unknown>
) {
  const me = cache.user?.[0];
  // День начала месяца берём у Дзен-мани, свой — только пока его нет.
  const startDay =
    typeof me?.monthStartDay === "number" ? me.monthStartDay : ownStartDay;
  // Значения `includeOpeningBalance` у `planBalanceMode` не бывает: входящий
  // баланс учитывается в режиме «Баланс vs Расходы» или по галочке в
  // `planSettings` (см. `zenPlanRules`).
  const settings = zenPlanSettings(me);
  const balanceMode: BalanceMode = settings.openingBalance
    ? "includeOpeningBalance"
    : "excludeOpeningBalance";

  const ym = periodKey(today, startDay);
  const range = periodRange(ym, startDay);
  // Дни — тем же счётом, что и пилюля месяца: сегодняшний считается
  // оставшимся, и лимит «на день» делится ровно на показанное число.
  const days = periodDayCount(range, today);
  const daysTotal = Math.max(1, days.days);
  const daysLeft = Math.max(1, days.left);

  const conv = converter(cache, rates, histDayRates);
  // Баланс периода и факт по статьям — по счетам «в балансе», как у
  // Дзен-мани, вместе с накопительными. Проценты, пришедшие на
  // накопительный счёт, в приложении входят в баланс и гасят доходный
  // бюджет; у нас их не было вовсе, и баланс выходил меньше ровно на них.
  // Сверено на живом аккаунте до разницы курса. Повседневные счета (`mine`)
  // остаются для режима «с остатком на начало» — его на живых данных пока
  // не сверяли.
  const ours = inBalanceIds(cache);
  const tagById = new Map((cache.tags ?? []).map((t) => [t.id, t]));
  const parents = parentLinks(tagById);

  // ── Баланс периода ────────────────────────────────────────────────────
  // «excludeOpeningBalance»: деньги, лежавшие на счетах к началу периода, в
  // расчёт не идут — только то, что пришло и ушло за него.
  //
  // БАЛАНС — ПО СЕГОДНЯШНЕМУ КУРСУ, факт по статьям — по курсу дня операции:
  // разница и есть курсовая поправка Дзен-мани. В неё же входит обмен валюты
  // между своими счетами: рубли ушли по курсу банка, доллары считаются по
  // сегодняшнему. Сверено до копейки на двух месяцах живого аккаунта.
  let periodBalance = 0;
  // Тот же баланс по курсу дня операции: разница с ним и есть курсовая.
  let balanceAtDayRates = 0;
  // Траты без категории: строки плана у них нет, они идут мимо него.
  let untaggedSpent = 0;
  const atToday = (amount: number, instrument: number) => conv(amount, instrument, today);
  // Расход за сегодня — отдельно: по нему считается, сколько свободных денег
  // съел именно сегодняшний день (см. ниже про вчерашний срез).
  let expenseToday = 0;
  const factByTag = new Map<string, number>();
  const factYesterday = new Map<string, number>();
  // Сколько дохода по каждой категории уже пришло на счета из расчёта —
  // вычитается из «ещё поступит» (см. `incomeStillToCome`).
  const receivedByTag = new Map<string, number>();
  for (const t of cache.transactions) {
    if (t.deleted) continue;
    if (t.date < range.from || t.date > today) continue;
    const out = t.outcome || 0;
    const inc = t.income || 0;
    if (out > 0 && inc > 0) {
      // Перевод между своими счетами денег не создаёт; остаётся только разница
      // курсов, если валюты у счетов разные.
      if (ours.has(t.outcomeAccount) && ours.has(t.incomeAccount)) {
        periodBalance += atToday(inc, t.incomeInstrument) - atToday(out, t.outcomeInstrument);
        balanceAtDayRates += conv(inc, t.incomeInstrument, t.date) - conv(out, t.outcomeInstrument, t.date);
      }
      continue;
    }
    const isToday = t.date === today;
    if (out > 0 && ours.has(t.outcomeAccount)) {
      const v = conv(out, t.outcomeInstrument, t.date);
      periodBalance -= atToday(out, t.outcomeInstrument);
      balanceAtDayRates -= v;
      if (isToday) expenseToday += v;
      // Без категории — мимо плана: строки бюджета у такой траты нет, и
      // приписывать её чужой значило бы съесть чужой лимит.
      const tag = firstTag(t.tag);
      if (tag) {
        factByTag.set(tag, (factByTag.get(tag) ?? 0) + v);
        if (!isToday) factYesterday.set(tag, (factYesterday.get(tag) ?? 0) + v);
      } else {
        untaggedSpent += v;
      }
    }
    if (inc > 0 && ours.has(t.incomeAccount)) {
      const v = conv(inc, t.incomeInstrument, t.date);
      periodBalance += atToday(inc, t.incomeInstrument);
      balanceAtDayRates += v;
      // Как в бюджете, возврат уменьшает расходный факт только в режиме
      // «Доходы vs Расходы» и только в чисто расходной категории.
      // В режиме «Баланс vs Расходы» он учитывается как поступление.
      const tag = firstTag(t.tag);
      if (tag) {
        const category = tagById.get(tag);
        if (settings.refunds && category?.showOutcome && !category.showIncome) {
          factByTag.set(tag, (factByTag.get(tag) ?? 0) - v);
          if (!isToday) factYesterday.set(tag, (factYesterday.get(tag) ?? 0) - v);
        } else {
          receivedByTag.set(tag, (receivedByTag.get(tag) ?? 0) + v);
        }
      }
    }
  }

  // ── Назначенные операции периода ──────────────────────────────────────
  // Считаем ровно тем же правилом, что и «Бюджеты», — своего здесь быть не
  // должно: план месяца один. Оттуда же и неочевидное: ИСПОЛНЕННЫЕ плановые
  // операции остаются в плане (план отвечает на «сколько собирались», а факт
  // вычитается отдельно), просроченные — нет, прогнозы Дзена — нет.
  // Проверено на живом аккаунте: «Квартира» — 21 000 ₽ бюджета плюс
  // исполненный платёж 4 000 минус 5 309 факта = 19 691 ₽, как на экране.
  const fulfilled = fulfilledMarkerIds(cache.transactions);
  const planned = plannedOpsByTagMonth(
    (cache.reminderMarkers ?? []).filter((m) => plannedDeletions[m.id] === undefined),
    cache.instruments,
    me?.currency,
    // План месяца — вместе с просроченными плановыми, как у Дзен-мани.
    undefined,
    (dateIso, code) => histDayRates[dateIso]?.[code] ?? null,
    (id) => cache.instruments.find((i) => i.id === id)?.shortTitle,
    fulfilled,
    false,
    startDay
  );
  // СЧЁТ У ПЛАНОВОЙ ОПЕРАЦИИ НЕ СМОТРИМ. Проценты по вкладу приходят на
  // накопительный счёт, которого нет среди повседневных, — но деньги эти
  // ваши, и Дзен-мани их считает. Проверено: без них «ещё поступит» выходило
  // 173 100 ₽ вместо 174 600.
  const aheadOut = new Map<string, number>();
  const aheadIn = new Map<string, number>();
  for (const [key, ops] of planned) {
    const sep = key.lastIndexOf("|");
    if (key.slice(sep + 1) !== ym) continue;
    const tag = key.slice(0, sep);
    if (ops.outcome > 0) aheadOut.set(tag, (aheadOut.get(tag) ?? 0) + ops.outcome);
    if (ops.income > 0) aheadIn.set(tag, (aheadIn.get(tag) ?? 0) + ops.income);
  }

  // ── Бюджет месяца ─────────────────────────────────────────────────────
  const month = `${ym}-01`;
  const planRows: PlanRow[] = [];
  const incomePlan = new Map<string, number>();
  const incomeLocked = new Set<string>();
  for (const b of cache.budgets ?? []) {
    if (b.date !== month) continue;
    // Строка без тега — это итог месяца целиком, а не категория. Дзен-мани её
    // в списке не показывает и в остаток плана не берёт; взяв, мы задваивали
    // бы весь бюджет (на живом аккаунте — лишние 120 252 ₽).
    const tag = b.tag;
    if (!tag || tag === NULL_TAG) continue;
    // Бюджет удалённой категории: категории нет, а запись бюджета на сервере
    // остаётся. Дзен-мани её не показывает и в «Ещё в планах» не считает —
    // и мы не считаем (сверено: 7 000 ₽ лишнего остатка на живом аккаунте).
    if (!tagById.has(tag)) continue;
    // Отрицательный бюджет — поправка Дзен-мани к назначенным операциям: план
    // статьи = поправка + назначенные («Покупки»: −13 000 + 19 675 = 6 675 ₽,
    // как «из 6 675 ₽» в «Планах»). Без строки поправка терялась, и остаток
    // считался от одних назначенных — на живом аккаунте +14 тыс. ₽.
    if ((b.outcome || 0) !== 0) {
      planRows.push({
        tagId: tag,
        title: tagById.get(tag)?.title ?? "Без категории",
        plan: b.outcome,
        locked: b.outcomeLock === true,
      });
    }
    if ((b.income || 0) > 0) {
      incomePlan.set(tag, b.income);
      if (b.incomeLock) incomeLocked.add(tag);
    }
  }
  // Категории, у которых бюджета нет, но есть назначенные списания: без
  // строки их обязательства просто пропали бы из остатка плана.
  for (const tag of aheadOut.keys()) {
    if (planRows.some((r) => r.tagId === tag)) continue;
    planRows.push({
      tagId: tag,
      title: tagById.get(tag)?.title ?? "Без категории",
      plan: 0,
      locked: false,
    });
  }

  // «Ещё поступит» — по каждой доходной категории большее из будущих
  // назначенных поступлений и остатка бюджета после пришедшего (issue #100).
  // Будущие — только ещё не исполненные: исполненное уже в факте.
  const upcomingIn = new Map<string, number>();
  const upcoming = plannedOpsByTagMonth(
    (cache.reminderMarkers ?? []).filter(
      (m) =>
        m.state === "planned" &&
        !fulfilled.has(m.id) &&
        plannedDeletions[m.id] === undefined
    ),
    cache.instruments,
    me?.currency,
    today,
    undefined,
    undefined,
    undefined,
    false,
    startDay
  );
  for (const [key, ops] of upcoming) {
    const sep = key.lastIndexOf("|");
    if (key.slice(sep + 1) !== ym || !(ops.income > 0)) continue;
    const tag = key.slice(0, sep);
    upcomingIn.set(tag, (upcomingIn.get(tag) ?? 0) + ops.income);
  }
  const stillToCome = incomeStillToCome(incomePlan, upcomingIn, receivedByTag, parents, incomeLocked);

  const plan = planRemainder(planRows, aheadOut, factByTag, parents);
  // Свободные деньги по плану — от них считается постоянный лимит на день.
  const planFree = incomePlanTotal(incomePlan, aheadIn, incomeLocked, parents) - plan.full;
  return {
    balanceMode,
    startDay,
    ym,
    range,
    daysTotal,
    daysLeft,
    periodBalance,
    exchangeDiff: periodBalance - balanceAtDayRates,
    untaggedSpent,
    expenseToday,
    factYesterday,
    planRows,
    aheadOut,
    parents,
    stillToCome,
    planFree,
    plan,
  };
}

/**
 * Итоговая строка бюджета «весь месяц» приходит с тегом из одних нулей — это не
 * категория, а сводка, и в список категорий она не идёт.
 */
const NULL_TAG = "00000000-0000-0000-0000-000000000000";

/**
 * Тег → его родитель, только по тем родителям, которые в дереве есть.
 *
 * По этим связям остаток плана и разносит траты: у подкатегории своей строки
 * бюджета обычно нет, и её расход должен подняться до ближайшей строки выше.
 */
function parentLinks(
  tags: ReadonlyMap<string, { parent: string | null }>
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const [id, tag] of tags) {
    const parent = tag.parent;
    out.set(id, parent && tags.has(parent) ? parent : null);
  }
  return out;
}

/** Первый тег записи — по нему Дзен-мани и раскладывает суммы по категориям. */
function firstTag(tag: string[] | null | undefined): string {
  return tag && tag.length > 0 ? tag[0] : "";
}

/** Счета «в балансе» — по ним Дзен-мани считает баланс периода и факт. */
function inBalanceIds(cache: ZenCache): Set<string> {
  const out = new Set<string>();
  for (const a of cache.accounts) if (a.inBalance) out.add(a.id);
  return out;
}

/**
 * Перевод суммы в базовую валюту по коду инструмента — по курсу ДНЯ операции,
 * как у Дзен-мани и в «Бюджетах»; курса дня ещё нет — по сегодняшнему.
 * По сегодняшнему для всех факт долларовых подписок расходился с приложением
 * (на живом аккаунте — 494 ₽ остатка «Подписок»).
 */
function converter(
  cache: ZenCache,
  rates: CurrencyRates,
  hist: Record<string, Record<string, number>>
) {
  const code = new Map(cache.instruments.map((i) => [i.id, i.shortTitle]));
  return (amount: number, instrument: number, date: string) => {
    const cur = code.get(instrument);
    if (!cur || cur === rates.base) return amount;
    return amount * (hist[date]?.[cur] || rates.rates[cur] || 1);
  };
}
