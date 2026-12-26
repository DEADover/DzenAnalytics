import { incomeLegBase } from "./legAmount";
import { WEEKDAYS_BY_JS_DAY, WEEKDAYS_SHORT_BY_JS_DAY } from "./weekdays";
import { MONTHS_SHORT } from "./months";
import { median } from "./stats";
import type { Transaction } from "../types";
import { displayPayee, ymKey, ymdKey } from "./format";
import { calendarDayUTC, periodKey } from "./period";
import { MONTHS } from "./months";
import { affectsExpense, expenseDelta } from "./txKindStyle";
import { counterpartyOf, debtKey } from "./debtFilter";
import { txAccountKey, txInKey, txOutKey } from "./accountKey";
import { roundMoney } from "./money";
import { operationTime } from "./operationMarks";

export interface MonthBucket {
  ym: string;
  income: number;
  expense: number;
  net: number;
  count: number;
}

/**
 * Group transactions by month bucket.
 *
 * `monthStartDay` lets callers respect the user's reporting-period
 * setting — passing `11` makes every period span e.g. `11/05 → 10/06`
 * and the bucket key is `YYYY-MM` of the start month. Default `1`
 * collapses to plain calendar months (the historical behaviour).
 */
export function groupByMonth(
  txs: Transaction[],
  opts: { monthStartDay?: number } = {}
): MonthBucket[] {
  const startDay = opts.monthStartDay ?? 1;
  const map = new Map<string, MonthBucket>();
  for (const t of txs) {
    if (t.kind === "transfer") continue;
    const ym = startDay === 1 ? ymKey(t.date) : periodKey(t.date, startDay);
    if (!ym) continue;
    let b = map.get(ym);
    if (!b) {
      b = { ym, income: 0, expense: 0, net: 0, count: 0 };
      map.set(ym, b);
    }
    if (t.kind === "income") b.income += t.amountBase;
    else if (t.kind === "refund") {
      // Refund is an inflow on the account but logically a *reversal*
      // of a previous expense — so it shrinks the expense bucket
      // rather than swelling income. See `TxKind` doc in `types.ts`.
      b.expense -= t.amountBase;
    } else b.expense += t.amountBase;
    b.count++;
  }
  for (const b of map.values()) b.net = b.income - b.expense;
  return Array.from(map.values()).sort((a, b) => a.ym.localeCompare(b.ym));
}

/**
 * Только полные отчётные месяцы — без идущего. В нём зарплата могла ещё не
 * прийти, а аренда уже уйти: средние с таким месяцем гуляют от числа к числу.
 * Полных месяцев нет вовсе (первый месяц истории) — остаётся идущий.
 *
 * `months` — по возрастанию, как отдаёт `groupByMonth`.
 */
export function completeMonths<T extends { ym: string }>(
  months: readonly T[],
  monthStartDay: number,
  today: string
): T[] {
  const current = periodKey(today, monthStartDay);
  const done = months.filter((m) => m.ym < current);
  return done.length > 0 ? done : months.filter((m) => m.ym <= current);
}

export interface CategoryBucket {
  category: string;
  expense: number;
  income: number;
  net: number;
  count: number;
}

export function groupByCategory(
  txs: Transaction[],
  level: "top" | "full" = "top"
): CategoryBucket[] {
  const map = new Map<string, CategoryBucket>();
  for (const t of txs) {
    if (t.kind === "transfer") continue;
    const key = level === "top" ? t.category : t.categoryFull;
    let b = map.get(key);
    if (!b) {
      b = { category: key, expense: 0, income: 0, net: 0, count: 0 };
      map.set(key, b);
    }
    if (t.kind === "income") b.income += t.amountBase;
    else if (t.kind === "refund") {
      // Refund reduces this category's expense total — that's the
      // whole point of refunds in Zenmoney's data model.
      b.expense -= t.amountBase;
    } else b.expense += t.amountBase;
    b.count++;
  }
  for (const b of map.values()) b.net = b.income - b.expense;
  return Array.from(map.values()).sort((a, b) => b.expense - a.expense);
}

export interface AccountBalance {
  /** Ключ счёта (`lib/accountKey`): тёзки — разные строки. */
  account: string;
  /** Название счёта — для подписи, когда справочника под рукой нет. */
  title: string;
  balance: number;
  income: number;
  expense: number;
  count: number;
}

export function balancesByAccount(txs: Transaction[]): AccountBalance[] {
  const map = new Map<string, AccountBalance>();
  for (const t of txs) {
    const accs: { acc: string; title: string; delta: number }[] = [];
    if (t.kind === "expense") accs.push({ acc: txOutKey(t), title: t.outcomeAccount, delta: -t.amountBase });
    else if (t.kind === "income" || t.kind === "refund") {
      // Refund is a real cash inflow on the account (the merchant
      // gave money back to the card), so the account's running
      // balance grows just like with regular income. The semantic
      // difference vs. income only matters at the category / KPI
      // level, not at the account level.
      accs.push({ acc: txInKey(t), title: t.incomeAccount, delta: t.amountBase });
    } else if (t.kind === "transfer") {
      accs.push({ acc: txOutKey(t), title: t.outcomeAccount, delta: -t.amountBase });
      accs.push({ acc: txInKey(t), title: t.incomeAccount, delta: t.amountBase });
    }
    for (const { acc, title, delta } of accs) {
      if (!acc) continue;
      let b = map.get(acc);
      if (!b) {
        b = { account: acc, title, balance: 0, income: 0, expense: 0, count: 0 };
        map.set(acc, b);
      }
      b.balance += delta;
      if (delta > 0) b.income += delta;
      else b.expense += -delta;
      b.count++;
    }
  }
  return Array.from(map.values()).sort((a, b) => b.balance - a.balance);
}

export interface DailyPoint {
  date: string;
  balance: number;
  delta: number;
}

export function dailyBalanceSeries(
  txs: Transaction[],
  account?: string
): DailyPoint[] {
  const days = new Map<string, number>();
  for (const t of txs) {
    const d = ymdKey(t.date);
    if (!d) continue;
    let delta = 0;
    if (account) {
      // Refund is an inflow on the account-of-record, same as income.
      if (txOutKey(t) === account && (t.kind === "expense" || t.kind === "transfer")) delta -= t.amountBase;
      if (txInKey(t) === account && (t.kind === "income" || t.kind === "refund" || t.kind === "transfer")) delta += t.amountBase;
    } else {
      if (t.kind === "income" || t.kind === "refund") delta += t.amountBase;
      else if (t.kind === "expense") delta -= t.amountBase;
    }
    if (delta !== 0) days.set(d, (days.get(d) || 0) + delta);
  }
  const sorted = Array.from(days.keys()).sort();
  let bal = 0;
  return sorted.map((d) => {
    bal += days.get(d)!;
    return { date: d, balance: bal, delta: days.get(d)! };
  });
}

export interface StackedBalancePoint {
  date: string;
  total: number;
  [account: string]: number | string;
}

/**
 * Раньше этой даты у нас не бывает настоящих операций.
 *
 * Дзен-мани отдаёт операции и счета с «эпоховой» датой 1970 года — след
 * legacy-записей. Такая точка растягивает ось на полвека, и весь реальный
 * диапазон схлопывается в правый край: смена периода в фильтре перестаёт быть
 * заметной. Тот же порог уже стоит в `netWorthBasis` и в выборе первого месяца
 * для динамики (issue #35).
 */
const EARLIEST_PLAUSIBLE_DATE = "2000-01-01";

export function stackedBalanceByAccount(
  allTxs: Transaction[],
  /** Сколько счетов показать отдельными слоями; остальные — в «Прочие».
   *  Счетов меньше — слоёв меньше, «Прочих» не будет вовсе. */
  topN = 9,
  /** Real current balance per account title (base currency), API mode only.
   *  When given, each line is shifted to END at the real balance — turning the
   *  «накопленный поток с нуля» into an actual balance-over-time, so the stack
   *  sums to real net worth and funded accounts don't sink below zero. */
  realBalances?: Record<string, number | null> | null,
  /** Ids of unsynced local drafts that ARE walked in `allTxs` but are NOT yet
   *  reflected in `realBalances` (cloud truth from the API). They stay in the
   *  line SHAPE, but are excluded from the real-balance anchor reconciliation —
   *  so the line ends at the projected balance (cloud + draft) and the whole
   *  historical baseline isn't shifted down by the draft amount. Issue #18. */
  unsyncedIds?: Set<string> | null,
  /**
   * Счета, выбранные пользователем. Заданы — рисуем РОВНО их, каждый своим
   * слоем: ни автоматической восьмёрки крупнейших, ни свалки «Прочие».
   * Остальные счета в стопку не попадают вовсе, поэтому «Итого» — сумма
   * выбранных, а не совокупный баланс; подпись у графика обязана это сказать.
   *
   * Пустой список / `null` — прежнее поведение (топ-N плюс «Прочие»).
   */
  onlyAccounts?: readonly string[] | null,
  /**
   * Долговые счета, которые надо разложить по контрагентам: счёт → выбранные
   * имена. Операции таких контрагентов уходят каждая в СВОЙ слой с ключом
   * «счёт → контрагент», остальные остаются на слое самого счёта.
   *
   * Нужно потому, что в Дзен-мани долговой счёт один на всех: «сколько мне
   * должен Иван» из общего остатка не видно, а это ровно то, что спрашивают.
   * Якорь такому слою — его собственный итог по контрагенту (см. `debts`), и
   * передавать его надо в `realBalances` тем же составным ключом.
   */
  debtSplit?: ReadonlyMap<string, ReadonlySet<string>> | null,
  /**
   * Остатки по правилам Дзен-мани (режим с подключённым Дзен-мани).
   *
   * Задано — каждая линия считается в ВАЛЮТЕ СЧЁТА и пересчитывается по курсу
   * своего дня, начальный остаток выводится из текущего и действует с начала
   * истории, а `realBalances` не нужен. Не задано — прежний режим: поток в
   * базовой валюте от нуля, со сдвигом к `realBalances`, если они есть (CSV).
   */
  valuation?: BalanceValuation | null
): { series: StackedBalancePoint[]; accounts: string[] } {
  const only =
    onlyAccounts && onlyAccounts.length > 0 ? new Set(onlyAccounts) : null;
  const built = valuation
    ? valuedLines(allTxs, valuation, unsyncedIds ?? null, only, debtSplit ?? null)
    : flowLines(allTxs, realBalances ?? null, unsyncedIds ?? null, only, debtSplit ?? null);
  return assembleStack(built.lines, built.dates, built.layers, topN);
}

/** Дата «позже всех»: по ней `rateAt` отдаёт курс синхронизации. */
const LATEST_RATE_DATE = "9999-12-31";

/** Разделитель в ключе «счёт + валюта»: в названиях счетов его не бывает. */
const BALANCE_KEY_SEP = "\u0001";

/**
 * Ключ остатка «счёт + валюта». У Дзен-мани долговых счетов столько, сколько
 * валют, и все они называются «Долги»: по одному названию рубли и доллары
 * сложились бы в одно число без пересчёта.
 */
export function balanceKey(title: string, currency: string): string {
  return `${title}${BALANCE_KEY_SEP}${currency}`;
}

/** Оценка остатков по правилам Дзен-мани — см. `stackedBalanceByAccount`. */
export interface BalanceValuation {
  /** Текущий остаток каждого счёта в его валюте, по ключу `balanceKey`. */
  balances: Record<string, number>;
  /** Сколько базовой валюты стоит единица `currency` в день `date`. */
  rateAt: (currency: string, date: string) => number;
  /**
   * Счета, которые вообще участвуют без ручного выбора, — те, что «в
   * балансе». Без этого «Итого» стопки включало счета вне баланса и
   * расходилось с «Совокупным балансом». `null` — все счета.
   */
  universe?: ReadonlySet<string> | null;
}

/**
 * Движение денег по счетам операции: каждая сторона — в СВОЕЙ валюте и своей
 * суммой.
 *
 * Прежде обе стороны перевода брали одну `amountBase` — сумму списания по
 * курсу ЦБ. При покупке долларов на долларовый счёт приходили рубли по курсу
 * ЦБ, а не то, что реально зачислено, и остаток валютного счёта уплывал.
 *
 * Главная сторона берёт `amount` — в нём уже учтена локальная правка суммы.
 * Вторая сторона перевода пересчитывается в той же пропорции: без правки это
 * ровно `incomeAmount`, а правка суммы меняет обе стороны вместе.
 */
export function transactionLegs(
  t: Transaction
): { account: string; currency: string; amount: number }[] {
  if (t.kind === "expense") {
    return [{ account: txOutKey(t), currency: t.currency, amount: -t.amount }];
  }
  if (t.kind === "income" || t.kind === "refund") {
    return [{ account: txInKey(t), currency: t.currency, amount: t.amount }];
  }
  if (t.kind === "transfer") {
    const scale = t.outcomeAmount > 0 ? t.amount / t.outcomeAmount : 1;
    const incoming =
      t.incomeAmount > 0 && t.incomeCurrency
        ? { currency: t.incomeCurrency, amount: t.incomeAmount * scale }
        : { currency: t.currency, amount: t.amount };
    return [
      { account: txOutKey(t), currency: t.currency, amount: -t.amount },
      { account: txInKey(t), ...incoming },
    ];
  }
  return [];
}

/**
 * Слой, в который ложится сторона операции по счёту `acc`, или `null`, если
 * счёт не показывается. Операция долгового счёта с выделенным контрагентом
 * уходит в слой контрагента целиком — так стопка не считает деньги дважды.
 */
function layerOf(
  t: Transaction,
  acc: string,
  only: ReadonlySet<string> | null,
  debtSplit: ReadonlyMap<string, ReadonlySet<string>> | null
): string | null {
  const split = debtSplit?.get(acc);
  const payee = split ? counterpartyOf(t) : null;
  const layer = payee !== null && split!.has(payee) ? debtKey(acc, payee) : acc;
  return !only ? layer : only.has(layer) ? layer : only.has(acc) ? acc : null;
}

interface BuiltLines {
  dates: string[];
  layers: string[];
  lines: Map<string, number[]>;
}

/**
 * Остатки по правилам Дзен-мани: остаток счёта на дату — начальный остаток
 * плюс все операции до неё, в валюте счёта, и по курсу этого дня.
 *
 * Начальный остаток выводится из текущего: `остаток − все операции`. Брать
 * `startBalance` из API нельзя — у вклада там сумма по договору, а не деньги
 * на счёте (у «Озон — Нак.счёт» 100 000 при нулевом остатке без операций), и
 * она вычиталась из всей ранней истории. Выведенный остаток к тому же сам
 * сходится с текущим — сдвигать линию к правде задним числом не нужно.
 *
 * Действует он с начала истории, как в Дзен-мани: на 01.01.2023 у «ИИС» там
 * уже 1 200 000, хотя первая операция по нему — в марте. Прежде до первой
 * операции счёт считался пустым, и ранняя история выходила ниже на сумму всех
 * начальных остатков.
 */
function valuedLines(
  allTxs: Transaction[],
  valuation: BalanceValuation,
  unsyncedIds: Set<string> | null,
  only: ReadonlySet<string> | null,
  debtSplit: ReadonlyMap<string, ReadonlySet<string>> | null
): BuiltLines {
  const universe = !only ? valuation.universe ?? null : null;
  const days = new Map<string, Map<string, number>>();
  /** Поток «эпоховых» операций (1970 год): в линию входит, точки на оси не даёт. */
  const epoch = new Map<string, number>();
  /** Весь поток счёта в его валюте — без неотправленных черновиков. */
  const synced = new Map<string, number>();
  const firstDay = new Map<string, string>();
  const seen = new Set<string>();

  for (const t of allTxs) {
    const d = ymdKey(t.date);
    if (!d) continue;
    const tooOld = d < EARLIEST_PLAUSIBLE_DATE;
    if (!tooOld && !days.has(d)) days.set(d, new Map());
    const unsynced = unsyncedIds ? unsyncedIds.has(t.id) : false;
    for (const leg of transactionLegs(t)) {
      if (!leg.account || !leg.amount) continue;
      // Остаток в API не знает о неотправленных черновиках — их поток не
      // участвует в выводе начального остатка, иначе линия съехала бы на
      // сумму черновика (issue #18). В форме линии он остаётся.
      const accKey = balanceKey(leg.account, leg.currency);
      if (!unsynced) synced.set(accKey, (synced.get(accKey) || 0) + leg.amount);
      if (universe && !universe.has(leg.account)) continue;
      const layer = layerOf(t, leg.account, only, debtSplit);
      if (layer === null) continue;
      seen.add(layer);
      const sub = balanceKey(layer, leg.currency);
      if (tooOld) {
        epoch.set(sub, (epoch.get(sub) || 0) + leg.amount);
      } else {
        const dayMap = days.get(d)!;
        dayMap.set(sub, (dayMap.get(sub) || 0) + leg.amount);
        const first = firstDay.get(sub);
        if (first === undefined || d < first) firstDay.set(sub, d);
      }
    }
  }

  // Начальный остаток — счёту, а не выделенным из него контрагентам: долг
  // каждого из них складывается из его операций целиком.
  const opening = new Map<string, number>();
  const withBalance = new Set<string>();
  for (const [accKey, balance] of Object.entries(valuation.balances)) {
    const sep = accKey.indexOf(BALANCE_KEY_SEP);
    const title = accKey.slice(0, sep);
    const currency = accKey.slice(sep + 1);
    if (universe && !universe.has(title)) continue;
    const layer = !only ? title : only.has(title) ? title : null;
    if (layer === null) continue;
    const sub = balanceKey(layer, currency);
    opening.set(sub, (opening.get(sub) || 0) + balance - (synced.get(accKey) || 0));
    if (Math.abs(balance) > 0.005) withBalance.add(layer);
  }

  const layers = only ? [...only] : [...new Set([...seen, ...withBalance])];
  const layerSet = new Set(layers);
  const subs = new Set<string>([...epoch.keys(), ...opening.keys(), ...firstDay.keys()]);
  const dates = Array.from(days.keys()).sort();
  const lines = new Map<string, number[]>();
  for (const a of layers) lines.set(a, new Array(dates.length).fill(0));

  for (const sub of subs) {
    const sep = sub.indexOf(BALANCE_KEY_SEP);
    const layer = sub.slice(0, sep);
    const currency = sub.slice(sep + 1);
    if (!layerSet.has(layer)) continue;
    const out = lines.get(layer)!;
    // Счёт с известным остатком существует с начала истории. Без него (счёта
    // нет среди живых — удалён) остаток неизвестен, и линия — поток с первой
    // операции, как раньше.
    const known = opening.has(sub) || epoch.has(sub);
    const start = firstDay.get(sub);
    let running = (opening.get(sub) || 0) + (epoch.get(sub) || 0);
    for (let i = 0; i < dates.length; i++) {
      const date = dates[i];
      running += days.get(date)!.get(sub) || 0;
      if (!known && start !== undefined && date < start) continue;
      if (running === 0) continue;
      // Последняя точка — это остатки из Дзен-мани, то есть состояние на
      // момент синхронизации, и оцениваются они по её курсу, даже если
      // последняя операция была несколько дней назад: иначе «Совокупный
      // баланс» расходился бы с суммой остатков в списке на курсовую разницу.
      const rateDate = i === dates.length - 1 ? LATEST_RATE_DATE : date;
      // Каждый счёт — до копейки, как его строка в списке: иначе хвосты
      // пересчёта валюты складывались, и итог расходился со строками на копейку.
      out[i] += roundMoney(running * valuation.rateAt(currency, rateDate));
    }
  }
  return { dates, layers, lines };
}

/**
 * Прежний режим — без остатков Дзен-мани (CSV): поток в базовой валюте от нуля,
 * со сдвигом к `realBalances`, если они переданы.
 */
function flowLines(
  allTxs: Transaction[],
  realBalances: Record<string, number | null> | null,
  unsyncedIds: Set<string> | null,
  only: ReadonlySet<string> | null,
  debtSplit: ReadonlyMap<string, ReadonlySet<string>> | null
): BuiltLines {
  const days = new Map<string, Map<string, number>>();
  // Поток «эпоховых» операций (1970 год). Он НЕ выбрасывается — иначе поедут
  // остатки, — а складывается в стартовое значение линии. Точки на оси такая
  // операция при этом не создаёт.
  const opening = new Map<string, number>();
  /**
   * День первой операции слоя — раньше него счёта на графике нет.
   *
   * Без этого счёт, открытый в 2022-м, тянулся ровной полкой с самого левого
   * края оси: линия привязана к СЕГОДНЯШНЕМУ остатку, и до первой операции она
   * показывала «остаток минус весь поток» — то есть деньги, которых тогда на
   * счёте не было (а лежали они, скорее всего, на другом счёте, и в сумме
   * считались дважды).
   */
  const firstDay = new Map<string, string>();
  /** Слои с «эпоховым» потоком: у них история начинается раньше самой оси. */
  const fromEpoch = new Set<string>();
  // Per-account flow contributed by unsynced drafts, binned the same way as
  // `days`. Subtracted from the running total before anchoring so the cloud
  // balance reconciles against the synced flow only (issue #18).
  const unsyncedFlow = new Map<string, number>();
  /** Все слои, встреченные в операциях: из них потом отбираются самые крупные. */
  const seen = new Set<string>();
  for (const t of allTxs) {
    const d = ymdKey(t.date);
    if (!d) continue;
    const tooOld = d < EARLIEST_PLAUSIBLE_DATE;
    const unsynced = unsyncedIds ? unsyncedIds.has(t.id) : false;
    const apply = (acc: string, delta: number) => {
      if (!acc) return;
      // Слой считаем для КАЖДОГО счёта, а не только для отобранных: кто из них
      // крупный, а кто мелочь, видно лишь после того, как посчитаны линии.
      // Фильтр пользователя — единственное, что отсекает операцию сразу.
      const key = layerOf(t, acc, only, debtSplit);
      // День остаётся на оси, даже если операция прошла по невыбранному счёту:
      // иначе при фильтре пары счетов ось теряла бы почти все точки, а линии
      // рвались на длинные прямые между редкими днями.
      if (!tooOld && !days.has(d)) days.set(d, new Map());
      if (key === null) return;
      seen.add(key);
      if (tooOld) {
        opening.set(key, (opening.get(key) || 0) + delta);
        fromEpoch.add(key);
      } else {
        days.get(d)!.set(key, (days.get(d)!.get(key) || 0) + delta);
        const seen = firstDay.get(key);
        if (seen === undefined || d < seen) firstDay.set(key, d);
      }
      if (unsynced) unsyncedFlow.set(key, (unsyncedFlow.get(key) || 0) + delta);
    };
    if (t.kind === "expense") apply(txOutKey(t), -t.amountBase);
    else if (t.kind === "income" || t.kind === "refund") {
      // Refund is a cash inflow on the account — treat like income for
      // the running stacked-balance series.
      apply(txInKey(t), t.amountBase);
    } else if (t.kind === "transfer") {
      apply(txOutKey(t), -t.amountBase);
      apply(txInKey(t), t.amountBase);
    }
  }

  /**
   * Слои-кандидаты: всё, что встретилось в операциях, плюс счета, у которых
   * операций нет вовсе, а деньги есть. Такой счёт (вклад, куда положили один
   * раз и забыли) обязан попасть в кандидаты: раньше он молча уходил в
   * «Прочие» и утаскивал туда весь свой остаток.
   */
  const layers = only ? [...only] : [...seen];
  if (!only && realBalances) {
    const known = new Set(layers);
    for (const [acc, bal] of Object.entries(realBalances)) {
      if (bal != null && Math.abs(bal) > 0.005 && !known.has(acc)) layers.push(acc);
    }
  }

  const sortedDates = Array.from(days.keys()).sort();
  const running: Record<string, number> = {};
  // Линия стартует не с нуля, а с потока, накопленного «эпоховыми» операциями.
  for (const a of layers) running[a] = opening.get(a) || 0;

  /**
   * Счёт «уже есть» на эту дату.
   *
   * До первой операции слоя показывать нечего: остаток мы знаем только с того
   * дня, когда счёт впервые появился в данных. Счёт с «эпоховым» потоком или
   * вовсе без операций (выбран фильтром, но движения не было) считается
   * существующим всегда — других сведений о нём у нас нет.
   */
  const alive = (a: string, date: string) => {
    if (fromEpoch.has(a)) return true;
    const start = firstDay.get(a);
    return start === undefined || date >= start;
  };

  // Линия каждого слоя целиком — по всем кандидатам сразу. Фильтр «кто крупный»
  // идёт уже по готовым линиям (ниже): по одному только сегодняшнему остатку
  // его делать нельзя — счёт, на котором год назад лежал миллион, а сегодня
  // пусто, уходил в «Прочие» и делал их самым большим слоем на графике.
  const line = new Map<string, number[]>();
  for (const a of layers) line.set(a, new Array(sortedDates.length).fill(0));
  for (let i = 0; i < sortedDates.length; i++) {
    const date = sortedDates[i];
    const dayMap = days.get(date)!;
    for (const a of layers) {
      running[a] += dayMap.get(a) || 0;
      line.get(a)![i] = alive(a, date) ? running[a] : 0;
    }
  }

  // Anchor to real balances (API mode): after the loop, `running[a]` is each
  // account's cumulative flow at the last day. Shift the whole line by a
  // constant so it ends at the real balance; the day-to-day shape (real flows)
  // is preserved. Счёт без известного остатка не двигаем — у него только поток.
  if (realBalances) {
    for (const a of layers) {
      const real = realBalances[a];
      if (real == null) continue;
      // Reconcile against the SYNCED flow only: the API balance excludes unsynced
      // drafts, so strip their flow from `running` before computing the shift.
      // Otherwise the whole line slides by the draft amount (issue #18) — the
      // offset becomes the true opening balance and the line ends at cloud+draft.
      const offset = real - ((running[a] || 0) - (unsyncedFlow.get(a) || 0));
      if (!offset) continue;
      const values = line.get(a)!;
      for (let i = 0; i < values.length; i++) {
        // Сдвиг к реальному остатку — только тем дням, когда счёт уже был:
        // иначе он же и рисовал бы ту самую полку до открытия счёта.
        if (alive(a, sortedDates[i])) values[i] += offset;
      }
    }
  }

  return { dates: sortedDates, layers, lines: line };
}

/** Отбор слоёв и сборка точек стопки — общие для обоих режимов. */
function assembleStack(
  line: Map<string, number[]>,
  sortedDates: string[],
  layers: string[],
  topN: number
): { series: StackedBalancePoint[]; accounts: string[] } {
  /**
   * «Вес» слоя — САМОЕ БОЛЬШОЕ, чем он был на графике, а не то, сколько на нём
   * денег сегодня. Крупные счета идут своими слоями, а в «Прочие» сваливается
   * мелочь — и теперь это правда мелочь: слой «Прочие» по определению нигде не
   * поднимается выше любого показанного.
   */
  const peak = (a: string) => {
    let top = 0;
    for (const v of line.get(a)!) {
      const abs = Math.abs(v);
      if (abs > top) top = abs;
    }
    return top;
  };
  const weight = new Map(layers.map((a) => [a, peak(a)]));
  const ordered = [...layers].sort((a, b) => weight.get(b)! - weight.get(a)!);
  // Выбранные руками счета — по тому же правилу, что и все: крупнейшие
  // слоями, остальное в «Прочие». Раньше выбор из двадцати счетов рисовал
  // двадцать слоёв, подсказка вырастала выше окна и прыгала за мышью, а
  // цветов в палитре всего десять. `topN` 0 — слои не нужны (только итог).
  const shown = topN > 0 ? ordered.slice(0, topN) : ordered;
  const rest = topN > 0 ? ordered.slice(topN) : [];
  // «Прочие» из одного счёта ничего не обобщают — только прячут его имя под
  // безымянным слоем. Такой счёт показываем отдельно: слоёв ровно столько же,
  // а в легенде вместо «Прочие» стоит настоящее название.
  if (rest.length === 1) shown.push(rest.pop()!);
  const hasOther = rest.some((a) => line.get(a)!.some((v) => Math.abs(v) >= 0.5));
  const accountList = hasOther ? [...shown, "Прочие"] : [...shown];

  const series: StackedBalancePoint[] = sortedDates.map((date, i) => {
    const point: StackedBalancePoint = { date, total: 0 };
    let total = 0;
    for (const a of shown) {
      const v = line.get(a)![i];
      point[a] = roundMoney(v);
      total += v;
    }
    if (hasOther) {
      let other = 0;
      for (const a of rest) other += line.get(a)![i];
      point["Прочие"] = roundMoney(other);
      total += other;
    }
    // До копейки, а не до рубля: этот итог показывается числом — «Совокупный
    // баланс» на «Счетах», «Капитал» на главной. Округление до рубля давало
    // «76 270,00 ₽» над строками, сложенными в 76 269,65 ₽.
    point.total = roundMoney(total);
    return point;
  });

  return { series, accounts: accountList };
}

export interface CalibrationInput {
  date: string;
  amount: number;
}

// ============= Stream graph data =============

export interface StreamPoint {
  ym: string;
  label: string;
  [category: string]: number | string;
}

/**
 * Свои отрезки графика вместо месяцев: ключ отрезка по дате и все ключи по
 * порядку (пустые тоже — график не склеивает соседние). Нужно, когда выбран
 * один месяц: тогда отрезок — день.
 */
export interface ChartBuckets {
  keyOf: (date: string) => string;
  keys: string[];
}

export function buildStreamData(
  txs: Transaction[],
  topCategories = 10,
  kind: "expense" | "income" = "expense",
  monthStartDay: number = 1,
  buckets?: ChartBuckets
): { data: StreamPoint[]; categories: string[] } {
  const monthsSet = new Set<string>();
  const totals = new Map<string, number>();
  const byMonthCat = new Map<string, Map<string, number>>();

  for (const t of txs) {
    // For the expense view we also include refunds, but signed
    // negative — so a refunded purchase shrinks its category's
    // ribbon, matching how Zenmoney's own reports look.
    const include = kind === "expense" ? affectsExpense(t.kind) : t.kind === kind;
    if (!include) continue;
    // Тот же ключ, что у «столбцов» этого же графика: иначе переключение
    // «столбцы ↔ поток» меняло суммы за один и тот же месяц.
    const ym = buckets ? buckets.keyOf(t.date) : periodKey(t.date, monthStartDay);
    if (!ym) continue;
    monthsSet.add(ym);
    const delta = kind === "expense" ? expenseDelta(t) : t.amountBase;
    totals.set(t.category, (totals.get(t.category) || 0) + delta);
    let m = byMonthCat.get(ym);
    if (!m) {
      m = new Map();
      byMonthCat.set(ym, m);
    }
    m.set(t.category, (m.get(t.category) || 0) + delta);
  }

  const topCats = Array.from(totals.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, topCategories)
    .map(([k]) => k);
  const topSet = new Set(topCats);

  const months = buckets ? buckets.keys : Array.from(monthsSet).sort();
  const data: StreamPoint[] = months.map((ym) => {
    const m = byMonthCat.get(ym) || new Map();
    const point: StreamPoint = { ym, label: ym };
    for (const cat of topCats) point[cat] = Math.round(m.get(cat) || 0);
    let other = 0;
    for (const [cat, v] of m) if (!topSet.has(cat)) other += v;
    point["Прочие"] = Math.round(other);
    return point;
  });

  return { data, categories: [...topCats, "Прочие"] };
}

// ============= Mirror graph: доходы вверх, расходы вниз =============

/** Слой «Зеркала» — операции категории либо одной подкатегории. */
export interface MirrorLayer {
  /** Ключ ряда в точках: `i0…` — доходы, `e0…` — расходы. */
  key: string;
  name: string;
  category: string;
  subcategory?: string;
  side: "income" | "expense";
  total: number;
}

export interface MirrorPoint {
  ym: string;
  /** Доходы месяца — сумма слоёв дохода. */
  income: number;
  /** Расходы месяца — положительным числом. */
  expense: number;
  [key: string]: number | string;
}

interface MirrorSeries {
  total: number;
  amounts: Map<number, number>;
}

/**
 * Доходы стопкой вверх от оси, расходы — вниз. Операции самой категории
 * и её подкатегорий идут отдельными слоями. Возвраты учитываются по тем же
 * правилам, что в дереве категорий, отдельно в каждом отрезке графика.
 */
export function buildMirrorData(
  txs: Transaction[],
  opts: { topIncome?: number; topExpense?: number; monthStartDay?: number; buckets?: ChartBuckets } = {}
): { data: MirrorPoint[]; layers: MirrorLayer[] } {
  const { topIncome = Infinity, topExpense = Infinity, monthStartDay = 1, buckets } = opts;
  const byBucket = new Map<string, Transaction[]>();
  let minYm = "";
  let maxYm = "";
  for (const t of txs) {
    if (t.kind !== "income" && !affectsExpense(t.kind)) continue;
    const ym = buckets ? buckets.keyOf(t.date) : periodKey(t.date, monthStartDay);
    if (!ym) continue;
    if (!minYm || ym < minYm) minYm = ym;
    if (ym > maxYm) maxYm = ym;
    const transactions = byBucket.get(ym);
    if (transactions) transactions.push(t);
    else byBucket.set(ym, [t]);
  }
  if (!minYm && !buckets?.keys.length) return { data: [], layers: [] };

  // Месяцы подряд от первого до последнего: пустой месяц — ноль на графике, а
  // не склейка соседних.
  const months: string[] = buckets ? [...buckets.keys] : [];
  for (let ym = minYm; !buckets && ym <= maxYm; ) {
    months.push(ym);
    const [y, mo] = ym.split("-").map(Number);
    ym = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  }
  const data: MirrorPoint[] = months.map((ym) => ({ ym, income: 0, expense: 0 }));
  const layers = [
    ...mirrorLayers(data, byBucket, "income", topIncome),
    ...mirrorLayers(data, byBucket, "expense", topExpense),
  ];
  return { data, layers };
}

function mirrorLayers(
  data: MirrorPoint[],
  byBucket: Map<string, Transaction[]>,
  side: MirrorLayer["side"],
  top: number
): MirrorLayer[] {
  const categories = new Map<string, { combined: MirrorSeries; slices: Map<string | null, MirrorSeries> }>();
  const emptySeries = (): MirrorSeries => ({ total: 0, amounts: new Map() });
  const add = (series: MirrorSeries, index: number, amount: number) => {
    series.total += amount;
    series.amounts.set(index, (series.amounts.get(index) ?? 0) + amount);
  };
  for (const [index, point] of data.entries()) {
    for (const node of buildHierarchy(byBucket.get(point.ym) ?? [], side)) {
      const category = node.name || "Без категории";
      let group = categories.get(category);
      if (!group) {
        group = { combined: emptySeries(), slices: new Map() };
        categories.set(category, group);
      }
      add(group.combined, index, node.total);

      const slices = [
        { path: null, amount: node.own },
        ...node.subs.map((sub) => ({ path: sub.fullName || `${category} / ${sub.name}`, amount: sub.total })),
      ];
      for (const { path, amount } of slices) {
        if (amount === 0) continue;
        let series = group.slices.get(path);
        if (!series) {
          series = emptySeries();
          group.slices.set(path, series);
        }
        add(series, index, amount);
      }
    }
  }

  const layers: MirrorLayer[] = [];
  const append = (category: string, subcategory: string | null, series: MirrorSeries) => {
    const key = `${side === "income" ? "i" : "e"}${layers.length}`;
    layers.push({ key, category, subcategory: subcategory ?? undefined, name: subcategory ?? category, side, total: series.total });
    for (const [index, point] of data.entries()) {
      const amount = series.amounts.get(index) ?? 0;
      point[key] = side === "expense" && amount > 0 ? -amount : amount;
      point[side] += amount;
    }
  };
  const ranked = [...categories.entries()].sort((a, b) => b[1].combined.total - a[1].combined.total);
  for (const [category, group] of ranked.slice(0, top)) {
    const slices = [...group.slices.entries()].sort((a, b) => b[1].total - a[1].total);
    for (const [subcategory, series] of slices) append(category, subcategory, series);
  }
  const others = emptySeries();
  for (const [, group] of ranked.slice(top)) {
    for (const [index, amount] of group.combined.amounts) add(others, index, amount);
  }
  if (others.total > 0) append("Прочие", null, others);
  return layers;
}

// ============= Seasonality =============

export interface SeasonalityPoint {
  monthIdx: number;
  monthName: string;
  avgExpense: number;
  avgIncome: number;
  yearsSampled: number;
  expenseDeviationPct: number;
}

export function detectSeasonality(txs: Transaction[]): SeasonalityPoint[] {
  const monthly = new Map<string, { income: number; expense: number }>();
  for (const t of txs) {
    if (t.kind === "transfer") continue;
    const ym = t.date.slice(0, 7);
    if (!ym) continue;
    let m = monthly.get(ym);
    if (!m) {
      m = { income: 0, expense: 0 };
      monthly.set(ym, m);
    }
    if (t.kind === "income") m.income += t.amountBase;
    else if (t.kind === "refund") m.expense -= t.amountBase;
    else m.expense += t.amountBase;
  }

  const byMonth: { income: number[]; expense: number[] }[] = Array.from(
    { length: 12 },
    () => ({ income: [], expense: [] })
  );

  for (const [ym, vals] of monthly) {
    const m = Number(ym.slice(5, 7)) - 1;
    if (m < 0 || m > 11) continue;
    byMonth[m].income.push(vals.income);
    byMonth[m].expense.push(vals.expense);
  }

  const overallAvgExpense =
    Array.from(monthly.values()).reduce((s, m) => s + m.expense, 0) /
    Math.max(monthly.size, 1);

  return byMonth.map((b, i) => {
    const avgExpense =
      b.expense.length > 0
        ? b.expense.reduce((s, v) => s + v, 0) / b.expense.length
        : 0;
    const avgIncome =
      b.income.length > 0
        ? b.income.reduce((s, v) => s + v, 0) / b.income.length
        : 0;
    const dev =
      overallAvgExpense > 0
        ? (avgExpense - overallAvgExpense) / overallAvgExpense
        : 0;
    return {
      monthIdx: i,
      monthName: MONTHS[i],
      avgExpense,
      avgIncome,
      yearsSampled: b.expense.length,
      expenseDeviationPct: dev,
    };
  });
}

// ============= Word cloud =============

const RU_STOPWORDS = new Set([
  "и","в","на","с","по","для","к","от","за","до","из","о","но","а","что","это","как","или","же","бы","ли","не","ни","во","со","ко","у","над","под","при","между","через","также","ещё","еще","там","тут","где","куда","сюда","туда","когда","тогда","сейчас","потом","уже","вот","есть","будет","был","была","было","были","быть","буду","будут","можно","нужно","надо","даже","если","потому","чтобы","того","этой","этом","эта","этот","эти","всё","все","всех","весь","вся","моя","моё","наш","наша","ваш","ваша","его","её","их","чей","меня","мне","мы","нам","нас","ты","вы","вас","вам","я","он","она","оно","они","них","ним","ему","ей","им","ими","себя","сам","сама",
  "the","a","an","of","to","in","on","for","with","at","by","from","is","are","was","were","be","been","being","have","has","had","do","does","did","will","would","can","could","should","may","might","must","this","that","these","those","it","its","i","my","you","your","he","she","they","we",
  "руб","р","₽","шт","ст","оп","нет","да",
]);

export interface WordcloudWord {
  text: string;
  count: number;
  totalAmount: number;
  txIds: string[];
}

export function buildWordcloud(
  txs: Transaction[],
  minLength = 3,
  topN = 100
): WordcloudWord[] {
  const map = new Map<string, WordcloudWord>();

  for (const t of txs) {
    if (t.kind === "transfer") continue;
    if (!t.comment) continue;
    const seen = new Set<string>();
    const tokens = t.comment
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s#-]+/gu, " ")
      .split(/\s+/)
      .filter(Boolean);
    for (const raw of tokens) {
      const w = raw.replace(/^[#-]+|[#-]+$/g, "");
      if (w.length < minLength) continue;
      if (RU_STOPWORDS.has(w)) continue;
      if (/^\d+$/.test(w)) continue;
      if (seen.has(w)) continue;
      seen.add(w);
      let entry = map.get(w);
      if (!entry) {
        entry = { text: w, count: 0, totalAmount: 0, txIds: [] };
        map.set(w, entry);
      }
      entry.count++;
      entry.totalAmount += t.amountBase;
      if (entry.txIds.length < 200) entry.txIds.push(t.id);
    }
  }

  return Array.from(map.values())
    .filter((w) => w.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, topN);
}

// ============= Smart category suggestions =============

export interface CategorySuggestion {
  txId: string;
  payee: string;
  comment: string;
  amount: number;
  currency: string;
  date: string;
  suggested: string;
  confidence: number;
  /**
   * Контрагенты похожих операций, по которым и выбрана категория, — БЕЗ
   * повторов: у пяти заказов одного магазина имя одно, и «Самокат, Самокат,
   * Самокат» ничего не добавляло.
   */
  reasonExamples: string[];
  /** Сколько похожих операций проголосовало за эту категорию. */
  matched: number;
}

function tokenize(text: string): Set<string> {
  return new Set(
    (text || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !RU_STOPWORDS.has(w) && !/^\d+$/.test(w))
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export function suggestCategoriesForUncategorized(
  txs: Transaction[],
  uncategorized: Transaction[],
  k = 5
): CategorySuggestion[] {
  const corpus = txs
    .filter((t) => {
      if (t.kind === "transfer") return false;
      const cat = t.categoryFull || "";
      if (!cat) return false;
      if (/^\s*$/.test(cat)) return false;
      if (/^без катего/i.test(cat)) return false;
      return true;
    })
    .map((t) => ({
      tx: t,
      tokens: tokenize(`${t.payee} ${t.comment} ${t.categoryFull}`),
      payee: (t.payee || "").toLowerCase(),
    }));

  // Индексы вместо перебора всей истории для каждой операции: в очки идут
  // только операции с общим словом (иначе сходство ноль) и с похожим
  // получателем (надбавка). Получателей различных намного меньше, чем
  // операций, — подстроку проверяем по ним.
  const byToken = new Map<string, number[]>();
  const byPayee = new Map<string, number[]>();
  corpus.forEach((c, i) => {
    for (const tok of c.tokens) {
      const list = byToken.get(tok);
      if (list) list.push(i);
      else byToken.set(tok, [i]);
    }
    if (!c.payee) return;
    const list = byPayee.get(c.payee);
    if (list) list.push(i);
    else byPayee.set(c.payee, [i]);
  });
  // Одинаковые получатель и слова — одинаковый итог: считаем раз.
  const scoredCache = new Map<string, { tx: Transaction; score: number }[]>();

  const suggestions: CategorySuggestion[] = [];

  for (const u of uncategorized) {
    const uTokens = tokenize(`${u.payee} ${u.comment}`);
    const uPayee = (u.payee || "").toLowerCase();
    const cacheKey = `${uPayee}\u0000${[...uTokens].join(" ")}`;

    let scored = scoredCache.get(cacheKey);
    if (!scored) {
      const boosted = new Set<number>();
      if (uPayee) {
        for (const [p, ids] of byPayee) {
          if (uPayee === p || p.includes(uPayee) || uPayee.includes(p)) for (const i of ids) boosted.add(i);
        }
      }
      const seen = new Set<number>(boosted);
      for (const tok of uTokens) for (const i of byToken.get(tok) ?? []) seen.add(i);
      // Порядок истории при равных очках — как у прежнего полного перебора.
      const candidates = Int32Array.from(seen).sort();
      // Лучшие k за один проход вместо сортировки всех совпавших. Равные очки
      // не вытесняют уже взятое — раньше в истории остаётся впереди.
      const top: { tx: Transaction; score: number }[] = [];
      for (const i of candidates) {
        const c = corpus[i]!;
        const score = jaccard(uTokens, c.tokens) + (boosted.has(i) ? 0.5 : 0);
        if (score <= 0.05) continue;
        if (top.length === k && score <= top[k - 1]!.score) continue;
        let at = top.length;
        while (at > 0 && top[at - 1]!.score < score) at--;
        top.splice(at, 0, { tx: c.tx, score });
        if (top.length > k) top.pop();
      }
      scored = top;
      scoredCache.set(cacheKey, scored);
    }

    if (scored.length === 0) continue;

    const votes = new Map<string, { score: number; count: number; examples: string[] }>();
    for (const s of scored) {
      const cat = s.tx.categoryFull;
      let v = votes.get(cat);
      if (!v) {
        v = { score: 0, count: 0, examples: [] };
        votes.set(cat, v);
      }
      v.score += s.score;
      v.count += 1;
      if (v.examples.length < 3 && s.tx.payee && !v.examples.includes(s.tx.payee)) {
        v.examples.push(s.tx.payee);
      }
    }
    const winner = Array.from(votes.entries()).sort(
      (a, b) => b[1].score - a[1].score
    )[0];
    if (!winner) continue;

    const totalScore = scored.reduce((s, x) => s + x.score, 0);
    const conf = totalScore > 0 ? winner[1].score / totalScore : 0;

    suggestions.push({
      txId: u.id,
      payee: u.payee,
      comment: u.comment,
      amount: u.amount,
      currency: u.currency,
      date: u.date,
      suggested: winner[0],
      confidence: conf,
      reasonExamples: winner[1].examples,
      matched: winner[1].count,
    });
  }

  return suggestions.sort((a, b) => b.confidence - a.confidence);
}

export interface DuplicateGroup {
  signature: string;
  txs: Transaction[];
  totalAmount: number;
}

/**
 * Подозрительно похожие операции: один вид, один получатель, одна сумма, одна
 * валюта, один счёт — и рядом по времени.
 *
 * `windowDays = 0` (по умолчанию) означает «в один и тот же день». Раньше по
 * умолчанию стояло три дня, и ежедневная одинаковая покупка — кофе по дороге на
 * работу — попадала в дубли каждый день (issue #66). Задвоение платежа
 * случается в один день, поэтому строгий вариант и есть правильный по
 * умолчанию; ползунок на странице по-прежнему расширяет окно, когда банк
 * проводит копию следующим днём.
 */
/**
 * Различают ли операции комментарий или категория.
 *
 * Задвоение приходит копией: те же поля, часто пустой комментарий у одной из
 * них. А две РАЗНЫЕ покупки в одном магазине на одну сумму различаются именно
 * этим. Противоречием считаем только когда ОБА значения заполнены и различны:
 * пустое поле у одной из операций копию не исключает.
 */
function contradicts(a: Transaction, b: Transaction): boolean {
  const differ = (x?: string | null, y?: string | null) => {
    const l = (x || "").trim().toLowerCase();
    const r = (y || "").trim().toLowerCase();
    return l !== "" && r !== "" && l !== r;
  };
  // У категорий сравниваем ПОЛНЫЙ путь «Категория / Подкатегория», поэтому
  // «Орехи» и «Овощи» внутри «Продуктов» — уже противоречие. А вот «Продукты» и
  // «Продукты / Орехи» не спорят: вторая просто уточняет первую, ровно как
  // пустой комментарий не спорит с заполненным.
  const refines = (x?: string | null, y?: string | null) => {
    const l = (x || "").trim().toLowerCase();
    const r = (y || "").trim().toLowerCase();
    return l !== "" && r !== "" && (r.startsWith(l + " / ") || l.startsWith(r + " / "));
  };
  // Комментарий одной операции против получателя другой не сравниваем: у
  // операций, попавших в одну группу через `duplicateIdent`, это одна и та же
  // строка, просто записанная банком в разные поля.
  const sameText = (x?: string | null, y?: string | null) =>
    (x || "").trim().toLowerCase() === (y || "").trim().toLowerCase();
  const commentIsPayeeOfOther =
    sameText(a.comment, b.payee) || sameText(b.comment, a.payee);
  return (
    (!commentIsPayeeOfOther && differ(a.comment, b.comment)) ||
    (differ(a.categoryFull, b.categoryFull) && !refines(a.categoryFull, b.categoryFull))
  );
}

/**
 * Чем операция «представляется» при поиске копий.
 *
 * Обычно это получатель. Но банковская синхронизация кладёт одну и ту же
 * строку то в получателя, то в комментарий: у Яндекс-банка «Выплата процентов»
 * приезжала у одних операций комментарием, у других — местом. Пока получатель
 * входил в примету как есть, такие копии расходились по разным группам —
 * у одной он был пуст, у другой заполнен, — и третья одинаковая операция в
 * дубли не попадала.
 *
 * Поэтому пустого получателя подменяем комментарием: это то же самое «что за
 * операция», просто банк записал его в другое поле. Разных получателей это
 * по-прежнему разводит — две покупки в разных магазинах на одну сумму копией
 * друг друга не станут.
 */
function duplicateIdent(t: Transaction): string {
  return (t.payee || "").trim() || (t.comment || "").trim() || "?";
}

export function detectDuplicates(
  txs: Transaction[],
  windowDays = 0,
  /** Signatures the user marked «не дубликаты» — never flagged again. */
  excluded?: Set<string>
): DuplicateGroup[] {
  const groups = new Map<string, Transaction[]>();
  const legacy = new Map<string, string>();
  for (const t of txs) {
    if (t.kind === "transfer") continue;
    // Счёт — часть приметы (issue #66). Одна и та же покупка, списанная с ДВУХ
    // РАЗНЫХ карт, — это две разные операции, а не задвоение: банк не может
    // провести один платёж дважды по разным счетам.
    // Сумма — в копейках. Округление до целых рублей склеивало всё, что меньше
    // рубля: комиссии 0,22 ₽ и 0,01 ₽ обе давали ноль и попадали в одну группу.
    // Округляем всё равно — иначе дробная арифметика развела бы одинаковые
    // суммы, — но на два знака, а не на ноль.
    // Счёт — ключом: тёзки (два «Т-Банка») — разные счета.
    const head = `${t.kind}|${duplicateIdent(t)}|${Math.round(t.amount * 100)}|${t.currency}|`;
    const sig = `${head}${(t.account && txAccountKey(t)) || "?"}`;
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig)!.push(t);
    // Прежняя примета — с названием счёта: под ней хранятся старые пометки
    // «не дубликаты».
    legacy.set(sig, `${head}${t.account || "?"}`);
  }
  const out: DuplicateGroup[] = [];
  for (const [sig, list] of groups) {
    // user said these aren't duplicates
    if (excluded?.has(sig) || excluded?.has(legacy.get(sig)!)) continue;
    if (list.length < 2) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));
    const cluster: Transaction[] = [list[0]];
    for (let i = 1; i < list.length; i++) {
      const days =
        (+new Date(list[i].date) - +new Date(cluster[cluster.length - 1].date)) /
        86400000;
      // Комментарий и категория в примету не входят — иначе копия, у которой
      // импорт не проставил комментарий, перестала бы считаться копией. Но
      // если оба значения заполнены и РАЗНЫЕ, это разные покупки: «Кешью по
      // 120» и «Томаты по 200» в одном магазине на одну сумму дублями не
      // являются.
      const sameThing = !cluster.some((c) => contradicts(c, list[i]));
      if (days <= windowDays && sameThing) {
        cluster.push(list[i]);
      } else {
        if (cluster.length >= 2) {
          out.push({
            signature: sig,
            txs: [...cluster],
            totalAmount: cluster.reduce((s, x) => s + x.amountBase, 0),
          });
        }
        cluster.length = 0;
        cluster.push(list[i]);
      }
    }
    if (cluster.length >= 2) {
      out.push({
        signature: sig,
        txs: [...cluster],
        totalAmount: cluster.reduce((s, x) => s + x.amountBase, 0),
      });
    }
  }
  // Most-recent groups first — the common case is a botched recent import, so
  // the user wants the latest duplicates at the top (not the biggest by sum).
  const lastDate = (g: DuplicateGroup) =>
    g.txs.reduce((m, t) => (t.date > m ? t.date : m), "");
  return out.sort((a, b) => lastDate(b).localeCompare(lastDate(a)));
}

export function detectUncategorized(txs: Transaction[]): Transaction[] {
  // Only truly category-less operations count: an empty category or the
  // explicit «Без категории». Zenmoney has no «Прочие» concept — that label
  // only ever appears as a synthesized chart bucket, never as a real tag — so
  // we don't treat it as uncategorised.
  const empty = /^\s*$/;
  const noCategory = /^без катего/i;
  return txs.filter((t) => {
    if (t.kind === "transfer") return false;
    return empty.test(t.category) || noCategory.test(t.category);
  });
}

export interface ScenarioForecast {
  ym: string;
  income: number;
  expense: number;
  optimistic: number;
  realistic: number;
  pessimistic: number;
  isForecast: boolean;
}

export function buildScenarioForecast(
  txs: Transaction[],
  monthsAhead = 6,
  lookback = 6,
  opts: { monthStartDay?: number; categoryMeta?: ObligationMeta } = {}
): ScenarioForecast[] {
  const startDay = opts.monthStartDay ?? 1;
  const meta = opts.categoryMeta;

  // Per-month split: income · FIXED (obligatory «постоянные») expense · VARIABLE
  // (optional) expense. Постоянные траты повторяются каждый месяц с малой
  // дисперсией и не сезонны — их проецируем плоско; переменные несут сезонность
  // и волатильность. Без categoryMeta всё расходное идёт в variable (совместимо
  // со старым поведением).
  const map = new Map<string, { income: number; fixed: number; variable: number }>();
  for (const t of txs) {
    if (t.kind === "transfer") continue;
    const ym = startDay === 1 ? ymKey(t.date) : periodKey(t.date, startDay);
    if (!ym) continue;
    let b = map.get(ym);
    if (!b) {
      b = { income: 0, fixed: 0, variable: 0 };
      map.set(ym, b);
    }
    if (t.kind === "income") {
      b.income += t.amountBase;
    } else if (affectsExpense(t.kind)) {
      const d = expenseDelta(t);
      if (meta && isObligatoryTx(t, meta)) b.fixed += d;
      else b.variable += d;
    }
  }
  const months = Array.from(map.entries())
    .map(([ym, v]) => ({ ym, ...v }))
    .sort((a, b) => a.ym.localeCompare(b.ym));
  if (months.length === 0) return [];

  const cMonth = (ym: string): number => Number(ym.slice(5, 7)); // 1..12
  const std = (arr: number[], mean: number): number =>
    arr.length
      ? Math.sqrt(arr.reduce((s, v) => s + (v - mean) ** 2, 0) / arr.length)
      : 0;

  // Multiplicative seasonal factors per calendar month, from the FULL history:
  // фактор = медиана значений этого календарного месяца / общая медиана. Нужно
  // ≥18 месяцев истории и ≥2 наблюдения на месяц, иначе фактор = 1 (плоско — как
  // и было для короткой истории). Кламп 0.3…3 гасит выбросы.
  const SEASON_MIN_MONTHS = 18;
  const useSeason = months.length >= SEASON_MIN_MONTHS;
  const seasonal = (
    pick: (m: (typeof months)[number]) => number
  ): Map<number, number> => {
    const overall = median(months.map(pick));
    const f = new Map<number, number>();
    for (let c = 1; c <= 12; c++) {
      const vals = months.filter((m) => cMonth(m.ym) === c).map(pick);
      if (!useSeason || vals.length < 2 || overall <= 0) {
        f.set(c, 1);
        continue;
      }
      f.set(c, Math.max(0.3, Math.min(3, median(vals) / overall)));
    }
    return f;
  };
  const seasI = seasonal((m) => m.income);
  const seasV = seasonal((m) => m.variable);

  // Level from the recent window, DESEASONALISED so the base isn't biased by
  // which calendar months happen to be recent. Fixed part is a flat median.
  const recent = months.slice(-lookback);
  const desI = recent.map((m) => m.income / (seasI.get(cMonth(m.ym)) || 1));
  const desV = recent.map((m) => m.variable / (seasV.get(cMonth(m.ym)) || 1));
  const levelI = median(desI);
  const levelV = median(desV);
  const levelFixed = median(recent.map((m) => m.fixed));

  // Band from the VARIABLE part only (fixed ≈ constant → ~0 volatility). Combine
  // income & variable-expense std as √(σ²+σ²), not σ+σ — реалистичный
  // симметричный коридор (issue #28).
  const band = Math.hypot(std(desI, levelI), std(desV, levelV));

  const out: ScenarioForecast[] = months.map((m) => {
    const net = m.income - (m.fixed + m.variable);
    return {
      ym: m.ym,
      income: m.income,
      expense: m.fixed + m.variable,
      optimistic: net,
      realistic: net,
      pessimistic: net,
      isForecast: false,
    };
  });

  const last = months[months.length - 1].ym;
  const [ly, lm] = last.split("-").map(Number);
  for (let i = 1; i <= monthsAhead; i++) {
    const d = new Date(ly, lm - 1 + i, 1);
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const c = d.getMonth() + 1;
    const income = levelI * (seasI.get(c) || 1);
    const expense = levelFixed + levelV * (seasV.get(c) || 1);
    const net = income - expense;
    out.push({
      ym,
      income,
      expense,
      optimistic: net + band,
      realistic: net,
      pessimistic: net - band,
      isForecast: true,
    });
  }
  return out;
}

// Дата операции — календарный день YYYY-MM-DD. Локальный getDay() для
// такой строки сдвигает её накануне в часовых поясах западнее UTC.
export function operationWeekday(date: string): number {
  return calendarDayUTC(date)?.getUTCDay() ?? NaN;
}

export interface HourOfWeekCell {
  dow: number;
  hour: number;
  total: number;
  count: number;
}

export function statsByHourOfWeek(
  txs: Transaction[],
  kind: "expense" | "income" = "expense"
): HourOfWeekCell[] {
  const cells: HourOfWeekCell[] = [];
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      cells.push({ dow: d, hour: h, total: 0, count: 0 });
    }
  }
  for (const t of txs) {
    // Refund-aware, same as statsByDayOfWeek / buildHierarchy (issue #36):
    // for expenses include возвраты and net them out (negative expenseDelta).
    const include = kind === "expense" ? affectsExpense(t.kind) : t.kind === kind;
    if (!include) continue;
    // Операция может быть внесена задним числом. От момента создания
    // берём только местный час, день тот же, что на графике и в детализации.
    const dow = operationWeekday(t.date);
    const time = operationTime(t);
    if (!time || !Number.isFinite(dow)) continue;
    const hour = Number(time.slice(0, 2));
    const cell = cells[dow * 24 + hour];
    cell.total += kind === "expense" ? expenseDelta(t) : t.amountBase;
    cell.count++;
  }
  for (const cell of cells) cell.total = roundMoney(cell.total);
  return cells;
}

export function vsAverageStats(
  txs: Transaction[],
  opts: { monthStartDay?: number } = {}
): { current: { ym: string; expense: number; income: number; net: number } | null; avg: { expense: number; income: number; net: number } } {
  const months = groupByMonth(txs, { monthStartDay: opts.monthStartDay });
  if (months.length === 0) {
    return { current: null, avg: { expense: 0, income: 0, net: 0 } };
  }
  const current = months[months.length - 1];
  const previous = months.slice(0, -1);
  if (previous.length === 0) {
    return {
      current: { ym: current.ym, expense: current.expense, income: current.income, net: current.net },
      avg: { expense: 0, income: 0, net: 0 },
    };
  }
  const avgE = previous.reduce((s, m) => s + m.expense, 0) / previous.length;
  const avgI = previous.reduce((s, m) => s + m.income, 0) / previous.length;
  return {
    current: { ym: current.ym, expense: current.expense, income: current.income, net: current.net },
    avg: { expense: avgE, income: avgI, net: avgI - avgE },
  };
}

export interface YoYPoint {
  monthIdx: number;
  monthName: string;
  thisYear: number | null;
  lastYear: number | null;
}

export function yearOverYearMonthly(
  txs: Transaction[],
  year: number,
  kind: "expense" | "income" = "expense"
): YoYPoint[] {
  const months = MONTHS_SHORT;
  const totals = new Map<string, number>();
  for (const t of txs) {
    // Expense YoY nets refunds out of the same month they belong to;
    // income YoY only counts true `income` (refunds are not income).
    const include = kind === "expense" ? affectsExpense(t.kind) : t.kind === kind;
    if (!include) continue;
    const ym = t.date.slice(0, 7);
    const delta = kind === "expense" ? expenseDelta(t) : t.amountBase;
    totals.set(ym, (totals.get(ym) || 0) + delta);
  }
  const out: YoYPoint[] = [];
  for (let m = 0; m < 12; m++) {
    const thisKey = `${year}-${String(m + 1).padStart(2, "0")}`;
    const lastKey = `${year - 1}-${String(m + 1).padStart(2, "0")}`;
    out.push({
      monthIdx: m,
      monthName: months[m],
      thisYear: totals.has(thisKey) ? Math.round(totals.get(thisKey)!) : null,
      lastYear: totals.has(lastKey) ? Math.round(totals.get(lastKey)!) : null,
    });
  }
  return out;
}

export interface SankeyData {
  nodes: {
    name: string;
    kind?: "income" | "account" | "category" | "savings" | "funding";
  }[];
  links: { source: number; target: number; value: number }[];
}

export function buildSankey(txs: Transaction[]): SankeyData {
  const incomeCats = new Map<string, number>();
  const expenseCats = new Map<string, number>();
  let totalIncome = 0;
  let totalExpense = 0;
  for (const t of txs) {
    if (t.kind === "income") {
      const k = t.category || "Прочие доходы";
      incomeCats.set(k, (incomeCats.get(k) || 0) + t.amountBase);
      totalIncome += t.amountBase;
    } else if (t.kind === "expense") {
      const k = t.category || "Прочие";
      expenseCats.set(k, (expenseCats.get(k) || 0) + t.amountBase);
      totalExpense += t.amountBase;
    } else if (t.kind === "refund") {
      // Refund flows back to the source category — shrink that ribbon
      // accordingly rather than adding a new income source. Clamp at
      // zero so the Sankey doesn't try to draw negative-width ribbons
      // if a category somehow ends up net-positive after refunds.
      const k = t.category || "Прочие";
      const prev = expenseCats.get(k) || 0;
      const next = Math.max(0, prev - t.amountBase);
      expenseCats.set(k, next);
      totalExpense -= Math.min(prev, t.amountBase);
    }
  }
  const incomeArr = Array.from(incomeCats.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  const expenseArr = Array.from(expenseCats.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12);

  const incomeOther = totalIncome - incomeArr.reduce((s, x) => s + x[1], 0);
  const expenseOther = totalExpense - expenseArr.reduce((s, x) => s + x[1], 0);

  const finalIncome = [...incomeArr];
  if (incomeOther > 0) finalIncome.push(["Прочие доходы", incomeOther]);
  const finalExpense = [...expenseArr];
  if (expenseOther > 0) finalExpense.push(["Прочие траты", expenseOther]);

  // Period balance: did income cover spending? The Sankey only tracks
  // income/expense category flows (transfers are ignored), so the surplus
  // (income − expense) is what was effectively SAVED this period, and a
  // deficit is what had to be PULLED from existing balances / savings to
  // cover the spending. Round against the same per-link rounding so the
  // budget node stays visually balanced (in == out).
  const inSum = finalIncome.reduce((s, e) => s + Math.round(e[1] as number), 0);
  const outSum = finalExpense.reduce((s, e) => s + Math.round(e[1] as number), 0);
  const net = inSum - outSum;

  const nodes: SankeyData["nodes"] = [];
  const links: { source: number; target: number; value: number }[] = [];
  const POOL_NAME = "Бюджет";

  // Узел без ленты раскладке некуда деть, и она сваливает его в ПОСЛЕДНИЙ
  // столбец: «Прочие доходы» на копейку оказывались справа, среди статей
  // расхода, без суммы и с пустой строкой в списке. Ленты рисуются по
  // округлённым суммам, поэтому и фильтр идёт по ним же — иначе бакет на
  // сорок копеек породил бы узел, к которому не придёт ни одной ленты.
  const shownIncome = finalIncome.filter(([, v]) => Math.round(v as number) > 0);
  const shownExpense = finalExpense.filter(([, v]) => Math.round(v as number) > 0);

  // Deficit funding sits on the LEFT as an extra source feeding the budget —
  // и первым в своей колонке, как «Сбережения» справа. Обе строки отвечают на
  // один вопрос — хватило дохода или нет, — и стоят на одном месте, а не
  // теряются среди источников и статей.
  let fundingIdx = -1;
  if (net < 0) {
    fundingIdx = nodes.length;
    nodes.push({ name: "Из накоплений", kind: "funding" });
  }
  const incomeStart = nodes.length;
  shownIncome.forEach(([name]) => nodes.push({ name: name as string, kind: "income" }));
  const poolIdx = nodes.length;
  nodes.push({ name: POOL_NAME, kind: "account" });
  // Surplus sits on the RIGHT as an extra target drawn from the budget — и
  // ПЕРВЫМ в своей колонке. Раньше он добавлялся последним, а место ему
  // выбирала раскладка, и «Сбережения» всплывали то сверху, то посреди списка
  // статей. Это не статья расхода, а ответ на вопрос «сколько осталось», и
  // искать его каждый раз в новом месте незачем.
  let savingsIdx = -1;
  if (net > 0) {
    savingsIdx = nodes.length;
    nodes.push({ name: "Сбережения", kind: "savings" });
  }
  const expenseStart = nodes.length;
  shownExpense.forEach(([name]) => nodes.push({ name: name as string, kind: "category" }));

  shownIncome.forEach((entry, i) => {
    links.push({ source: incomeStart + i, target: poolIdx, value: Math.round(entry[1] as number) });
  });
  if (fundingIdx >= 0) links.push({ source: fundingIdx, target: poolIdx, value: -net });
  shownExpense.forEach((entry, i) => {
    links.push({ source: poolIdx, target: expenseStart + i, value: Math.round(entry[1] as number) });
  });
  if (savingsIdx >= 0) links.push({ source: poolIdx, target: savingsIdx, value: net });

  return { nodes, links };
}

/** Categories that count as «обязательная» (mandatory). Default is obligatory —
 *  only an explicit `required === false` (set in the «Обязательность расходов в
 *  категориях» editor / pulled from Zenmoney) makes a category optional. Built
 *  from the categories present in `txs`. Single source of the rule, shared by
 *  the Dashboard «Свободные деньги», Health «доля обязательных» and 50/30/20. */
export type ObligationMeta = Record<string, { required?: boolean | null }>;

/** Is this transaction's spending obligatory («обязательная»)? The
 *  SUBCATEGORY's own flag wins when it set one (keyed by the full path
 *  «Родитель / Подкатегория»); otherwise the parent category's flag; default
 *  obligatory — only an explicit `required === false` makes it optional. This
 *  lets a single «необязательная» subcategory under an obligatory parent be
 *  counted correctly (issue #5). */
export function isObligatoryTx(t: Transaction, meta: ObligationMeta): boolean {
  if (t.subcategory) {
    const sub = meta[t.categoryFull];
    if (sub && sub.required != null) return sub.required !== false;
  }
  const cat = meta[t.category];
  return cat ? cat.required !== false : true;
}

export interface ObligationData {
  obligatory: number;
  optional: number;
}

/** Split expense into obligatory vs optional buckets, per-transaction (so
 *  subcategory-level «обязательность» is respected). Refunds subtract from
 *  their bucket — `expenseDelta` already returns a negative amount there. */
export function splitByObligation(
  txs: Transaction[],
  meta: ObligationMeta
): ObligationData {
  let obligatory = 0;
  let optional = 0;
  for (const t of txs) {
    if (!affectsExpense(t.kind)) continue;
    const delta = expenseDelta(t);
    if (isObligatoryTx(t, meta)) obligatory += delta;
    else optional += delta;
  }
  return { obligatory, optional };
}

export interface FirePoint {
  ym: string;
  /** Rolling average monthly OBLIGATORY expense over the trailing window. */
  avgObligatory: number;
  /** Rolling average monthly ALL expense (obligatory + optional) over the window. */
  avgExpenseAll: number;
  /** Rolling average monthly INCOME over the trailing window. */
  avgIncome: number;
  /** Net worth at month end (from the passed series — assets on all counted
   *  accounts; enable «забалансовые» to include investment portfolios). */
  net: number;
  /** «Months of life» = net / avgObligatory — how many months of average
   *  obligatory spending the accumulated assets cover. */
  months: number;
}

/** Enumerate contiguous "YYYY-MM" keys from `from` to `to`, inclusive. */
function enumerateMonths(from: string, to: string): string[] {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  const out: string[] = [];
  let y = fy;
  let m = fm;
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/**
 * Rolling «months of life» (FIRE) series — one point per calendar month.
 *
 * At each month it takes the net worth at month end and divides it by the
 * AVERAGE monthly obligatory expense over the trailing `window` months, so the
 * denominator floats with recent spending and the ratio shows the FIRE runway
 * over time (`months` ≈ 300 → 100% FIRE on the 4%-rule). Both series the user
 * asked for come out of this: `avgObligatory` (spending dynamics) and `months`
 * (the runway). Needs the daily cumulative net-worth series plus the raw
 * transactions + obligation meta to build the trailing spend.
 */
export function fireSeries(
  netWorth: { date: string; net: number }[],
  txs: Transaction[],
  meta: ObligationMeta,
  window = 12,
  monthStartDay = 1
): FirePoint[] {
  if (netWorth.length === 0 || txs.length === 0) return [];

  // Bucket by the user's REPORTING period, not the raw calendar month, so the
  // «as-of» date of every point honours «Первый день отчётного месяца». The key
  // stays a sortable "YYYY-MM" (of the period's start month), like groupByMonth.
  const periodOf = (d: string) =>
    monthStartDay === 1 ? d.slice(0, 7) : periodKey(d, monthStartDay);

  // Obligatory expense, all expense (refunds subtract via expenseDelta) and
  // income per period.
  const oblByMonth = new Map<string, number>();
  const allExpByMonth = new Map<string, number>();
  const incByMonth = new Map<string, number>();
  let firstTxYm = "9999-99";
  for (const t of txs) {
    const ym = periodOf(t.date);
    if (!ym) continue;
    // Chart start must be the first REAL month. Ignore implausibly-old dates
    // (epoch/1970 from a legacy/corrupted op) when picking the earliest month —
    // same "2000-01-01" threshold as netWorthBasis (issue #35). The op still
    // counts in the per-month maps; it just can't drag the axis back to 1970.
    if (t.date >= "2000-01-01" && ym < firstTxYm) firstTxYm = ym;
    if (t.kind === "income") {
      incByMonth.set(ym, (incByMonth.get(ym) || 0) + t.amountBase);
      continue;
    }
    if (!affectsExpense(t.kind)) continue;
    const d = expenseDelta(t);
    allExpByMonth.set(ym, (allExpByMonth.get(ym) || 0) + d);
    if (isObligatoryTx(t, meta)) oblByMonth.set(ym, (oblByMonth.get(ym) || 0) + d);
  }

  // Net-worth basis guards its own openings against epoch dates, but a bogus
  // pre-2000 transaction can still seed a 1970 point in the series — skip to the
  // first plausible net-worth date so it can't anchor the axis (issue #35).
  const firstPlausibleNw = netWorth.find((p) => p.date >= "2000-01-01");
  const nwFirst = firstPlausibleNw ? periodOf(firstPlausibleNw.date) : firstTxYm;
  const lastYm = periodOf(netWorth[netWorth.length - 1].date);
  const firstYm = firstTxYm < nwFirst ? firstTxYm : nwFirst;
  const monthsList = enumerateMonths(firstYm, lastYm);
  if (monthsList.length === 0) return [];

  // Net worth at each period end: last known cumulative value in that period,
  // carried forward across periods with no activity.
  const netByMonth = new Map<string, number>();
  for (const p of netWorth) netByMonth.set(periodOf(p.date), p.net);
  let carried = netWorth[0].net;
  for (const ym of monthsList) {
    if (netByMonth.has(ym)) carried = netByMonth.get(ym)!;
    netByMonth.set(ym, carried);
  }

  const out: FirePoint[] = [];
  for (let i = 0; i < monthsList.length; i++) {
    const ym = monthsList[i];
    const start = Math.max(0, i - window + 1);
    const slice = monthsList.slice(start, i + 1);
    const oblSum = slice.reduce((s, m) => s + (oblByMonth.get(m) || 0), 0);
    const allSum = slice.reduce((s, m) => s + (allExpByMonth.get(m) || 0), 0);
    const incSum = slice.reduce((s, m) => s + (incByMonth.get(m) || 0), 0);
    const avgObligatory = slice.length > 0 ? oblSum / slice.length : 0;
    const avgExpenseAll = slice.length > 0 ? allSum / slice.length : 0;
    const avgIncome = slice.length > 0 ? incSum / slice.length : 0;
    const net = netByMonth.get(ym) ?? 0;
    const months = avgObligatory > 0 ? net / avgObligatory : 0;
    out.push({ ym, avgObligatory, avgExpenseAll, avgIncome, net, months });
  }
  return out;
}

const ANCHOR_PATTERNS = [
  /начальн[ыо]\s*остат/i,
  /корректировк/i,
  /initial\s*balance/i,
  /opening\s*balance/i,
  /balance\s*adjust/i,
  /starting\s*balance/i,
  /остат[ок]+\s+на\s+нач/i,
];

export interface BalanceAnchor {
  tx: Transaction;
  amount: number;
  reason: string;
}

export function detectBalanceAnchors(txs: Transaction[]): BalanceAnchor[] {
  const out: BalanceAnchor[] = [];
  for (const t of txs) {
    const text = `${t.categoryFull} ${t.payee} ${t.comment}`;
    for (const re of ANCHOR_PATTERNS) {
      if (re.test(text)) {
        out.push({
          tx: t,
          amount: t.amountBase * (t.kind === "expense" ? -1 : 1),
          reason: re.source,
        });
        break;
      }
    }
  }
  return out.sort((a, b) => b.tx.date.localeCompare(a.tx.date));
}

export function cumulativeNetAt(txs: Transaction[], date: string): number {
  let net = 0;
  for (const t of txs) {
    if (t.date > date) continue;
    // Refund is a real cash inflow on the running cumulative net,
    // same direction as income.
    if (t.kind === "income" || t.kind === "refund") net += t.amountBase;
    else if (t.kind === "expense") net -= t.amountBase;
  }
  return net;
}

export function lastTransactionDate(txs: Transaction[]): string {
  let max = "";
  for (const t of txs) if (t.date > max) max = t.date;
  return max;
}

/**
 * Капитал от нуля: накопленный поток доходов и расходов, со сдвигом к ручной
 * калибровке («на эту дату у меня было столько»).
 *
 * Это режим без остатков Дзен-мани (CSV). С подключённым Дзен-мани кривая
 * строится из остатков счетов — `stackedBalanceByAccount` с оценкой.
 */
export function netWorthSeries(
  allTxs: Transaction[],
  calibration?: CalibrationInput | null
): { date: string; net: number }[] {
  const days = new Map<string, number>();
  for (const t of allTxs) {
    const d = ymdKey(t.date);
    if (!d) continue;
    // Refund increments net worth on the day, like income.
    let delta = 0;
    if (t.kind === "income" || t.kind === "refund") delta += t.amountBase;
    else if (t.kind === "expense") delta -= t.amountBase;
    if (delta !== 0) days.set(d, (days.get(d) || 0) + delta);
  }
  const sorted = Array.from(days.keys()).sort();
  let net = 0;
  const raw = sorted.map((d) => {
    net += days.get(d)!;
    return { date: d, net };
  });
  if (!calibration) return raw;

  let rawAtCal = 0;
  for (const p of raw) {
    if (p.date <= calibration.date) rawAtCal = p.net;
    else break;
  }
  const offset = calibration.amount - rawAtCal;
  return raw.map((p) => ({ date: p.date, net: p.net + offset }));
}

export function accountMonthlyDeltas(
  txs: Transaction[],
  account: string,
  months = 12,
  monthStartDay: number = 1
): number[] {
  const map = new Map<string, number>();
  for (const t of txs) {
    const ym = periodKey(t.date, monthStartDay);
    if (!ym) continue;
    let delta = 0;
    if (txOutKey(t) === account && (t.kind === "expense" || t.kind === "transfer")) {
      delta -= t.amountBase;
    }
    // Refund lands on the account's income side (the merchant gave
    // money back) so it bumps the monthly delta upward.
    if (
      txInKey(t) === account &&
      (t.kind === "income" || t.kind === "refund" || t.kind === "transfer")
    ) {
      delta += t.amountBase;
    }
    if (delta !== 0) map.set(ym, (map.get(ym) || 0) + delta);
  }
  const sorted = Array.from(map.keys()).sort();
  const last = sorted.slice(-months);
  return last.map((ym) => Math.round(map.get(ym) || 0));
}

export interface PayeeBucket {
  payee: string;
  total: number;
  count: number;
}

/** Bucket label for transactions without a payee. Also the value the drill-down
 *  matches against, via `t.payee || NO_PAYEE_LABEL` — so clicking the row opens
 *  exactly those empty-payee operations instead of an empty drawer. */
export const NO_PAYEE_LABEL = "Без получателя";

export function topPayees(
  txs: Transaction[],
  kind: "expense" | "income" = "expense",
  limit = 20,
  /**
   * Считать по контрагентам из справочника, а не по строкам банка.
   *
   * `payee` — это то, что напечатал банк: «DOSTAVKA YOLOCHKA» и «DOSTAVKA IZ
   * YOLOCHKI» две разные строки и одна «Ёлочка». В топе они делят сумму
   * пополам и обе проваливаются вниз списка. Параметром, а не насовсем: у
   * командной палитры поиск идёт как раз по строкам банка.
   */
  byCounterparty = false
): PayeeBucket[] {
  const map = new Map<string, PayeeBucket>();
  for (const t of txs) {
    // For the expense view, a refund to the same payee should reduce
    // that payee's net spend ("I bought X then returned it" → net 0).
    const include = kind === "expense" ? affectsExpense(t.kind) : t.kind === kind;
    if (!include) continue;
    const key =
      (byCounterparty ? t.brand?.trim() || t.payee?.trim() : t.payee) || NO_PAYEE_LABEL;
    let b = map.get(key);
    if (!b) {
      b = { payee: key, total: 0, count: 0 };
      map.set(key, b);
    }
    b.total += kind === "expense" ? expenseDelta(t) : t.amountBase;
    b.count++;
  }
  // Drop fully-refunded payees (net 0) so they don't pollute the top.
  return Array.from(map.values())
    .filter((b) => b.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, limit);
}

export function topTransactions(
  txs: Transaction[],
  kind: "expense" | "income" = "expense",
  limit = 30
): Transaction[] {
  return txs
    .filter((t) => t.kind === kind)
    .sort((a, b) => b.amountBase - a.amountBase)
    .slice(0, limit);
}

/**
 * Хэштег в комментарии. Левой границы нет намеренно: «оплата#налоги» — тоже
 * тег, так его видит и Дзен-мани. Правая граница — первый символ вне класса.
 *
 * Экспортируется, потому что переименование тега ОБЯЗАНО находить ровно те же
 * вхождения, что и разбор: разойдись они — и текст комментария перестанет
 * соответствовать тому, что показано в таблице тегов.
 *
 * ⚠️ Регулярка общая и с флагом `g`, поэтому у неё есть `lastIndex`. Пользуйтесь
 * только `matchAll` — он работает с копией и `lastIndex` не двигает. Прямые
 * `.test()` / `.exec()` на ней будут через раз возвращать ложь: состояние
 * утечёт между вызовами из разных модулей. Нужен разовый матч — соберите свою
 * регулярку без `g`.
 */
export const HASHTAG_RE = /#([\p{L}\p{N}_-]+)/gu;

export function extractHashtags(text: string): string[] {
  if (!text) return [];
  // Повторы схлопываем: один и тот же тег, набранный в комментарии дважды, —
  // это одна пометка, а не две. Иначе `groupByHashtag` прибавлял сумму операции
  // за каждое вхождение, и в «Тегах» она задваивалась, хотя в «Операциях» была
  // посчитана один раз (issue #63).
  //
  // Регистр при этом НЕ схлопываем: «#еда» и «#Еда» — разные теги, так весь
  // сервис их и считает (см. окно переименования тега).
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(HASHTAG_RE)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push(m[1]);
  }
  return out;
}

export interface TagBucket {
  tag: string;
  expense: number;
  income: number;
  count: number;
  txIds: string[];
}

/**
 * Итог по тегу и его доходность.
 *
 * Тегом часто помечают затею целиком: сколько в неё вложили и сколько она
 * вернула. Разница отвечает «сколько вышло», доходность — «сколько это в долях
 * от вложенного» (issue #84).
 *
 * Без расхода доходности не существует: делить не на что. Там `null`, а не
 * ноль, — ноль означал бы «вышли ровно в ноль», а это совсем другой ответ.
 * Отрицательный расход (возвратов больше, чем трат) тоже не годится в
 * знаменатель: доходность вышла бы с перевёрнутым знаком.
 */
export function tagReturn(bucket: { expense: number; income: number }): {
  /** Доход минус расход. */
  net: number;
  /** Доля от вложенного: 0,1132 — это 11,3 %. Пусто — считать не от чего. */
  rate: number | null;
} {
  const { expense, income } = bucket;
  return {
    net: income - expense,
    rate: expense > 0 ? income / expense - 1 : null,
  };
}

/**
 * Откуда брать теги операции. По умолчанию — хэштеги из комментария; раздел
 * «Теги» подставляет сюда выбранный режим (#69, см. `lib/operationTags`).
 */
export type TagGetter = (t: Transaction) => string[];

const hashtagsOf: TagGetter = (t) => extractHashtags(t.comment);

export function groupByHashtag(txs: Transaction[], tagsOf: TagGetter = hashtagsOf): TagBucket[] {
  const map = new Map<string, TagBucket>();
  for (const t of txs) {
    if (t.kind === "transfer") continue;
    const tags = tagsOf(t);
    for (const tag of tags) {
      let b = map.get(tag);
      if (!b) {
        b = { tag, expense: 0, income: 0, count: 0, txIds: [] };
        map.set(tag, b);
      }
      if (t.kind === "income") b.income += t.amountBase;
      // Refund shrinks the hashtag's expense bucket — without this
      // it would be lumped into income (wrong: refund is reversal,
      // not earnings) or expense (wrong direction).
      else if (t.kind === "refund") b.expense -= t.amountBase;
      else b.expense += t.amountBase;
      b.count++;
      b.txIds.push(t.id);
    }
  }
  return Array.from(map.values()).sort((a, b) => b.expense + b.income - (a.expense + a.income));
}

interface TagTotals {
  expense: number;
  income: number;
  count: number;
}

interface TagPayee extends TagTotals {
  name: string;
}

interface TagPayeeBranch extends TagTotals {
  payees: TagPayee[];
}

interface TagCatSub extends TagPayeeBranch {
  name: string;
}

interface TagCatNode extends TagTotals {
  category: string;
  subs: TagCatSub[];
  own: TagPayeeBranch;
}

/**
 * Breakdown by category, optional subcategory and displayed payee.
 * Refunds shrink the expense bucket (same convention as groupByHashtag);
 * income lands in its own bucket. Sorted by expense+income, descending.
 */
export function hashtagCategoryTrees(
  txs: Transaction[],
  tagsOf: TagGetter = hashtagsOf
): Map<string, TagCatNode[]> {
  const add = (b: TagTotals, t: Transaction) => {
    if (t.kind === "income") b.income += t.amountBase;
    else if (t.kind === "refund") b.expense -= t.amountBase;
    else b.expense += t.amountBase;
    b.count++;
  };
  type Branch = TagTotals & { payees: Map<string, TagPayee> };
  type Category = TagTotals & { subs: Map<string, Branch>; own: Branch };
  const emptyBranch = (): Branch => ({ expense: 0, income: 0, count: 0, payees: new Map() });
  const byTag = new Map<string, Map<string, Category>>();
  for (const t of txs) {
    if (t.kind === "transfer") continue;
    const tags = tagsOf(t);
    if (tags.length === 0) continue;
    const name = displayPayee(t).trim();
    for (const tag of tags) {
      let cats = byTag.get(tag);
      if (!cats) {
        cats = new Map();
        byTag.set(tag, cats);
      }
      let node = cats.get(t.category);
      if (!node) {
        node = { expense: 0, income: 0, count: 0, subs: new Map(), own: emptyBranch() };
        cats.set(t.category, node);
      }
      add(node, t);
      let branch = node.own;
      if (t.subcategory) {
        const sub = node.subs.get(t.subcategory) ?? emptyBranch();
        if (!node.subs.has(t.subcategory)) {
          node.subs.set(t.subcategory, sub);
        }
        branch = sub;
      }
      add(branch, t);
      let payee = branch.payees.get(name);
      if (!payee) {
        payee = { name, expense: 0, income: 0, count: 0 };
        branch.payees.set(name, payee);
      }
      add(payee, t);
    }
  }
  const byFlow = (a: TagTotals, b: TagTotals) => b.expense + b.income - (a.expense + a.income);
  const finishBranch = ({ payees, ...totals }: Branch): TagPayeeBranch => ({
    ...totals,
    payees: [...payees.values()].sort(byFlow),
  });
  const out = new Map<string, TagCatNode[]>();
  for (const [tag, cats] of byTag) {
    out.set(tag, Array.from(cats, ([category, { subs, own, ...totals }]) => ({
      ...totals,
      category,
      own: finishBranch(own),
      subs: Array.from(subs, ([name, branch]) => ({ name, ...finishBranch(branch) })).sort(byFlow),
    })).sort(byFlow));
  }
  return out;
}

export interface DayCell {
  date: string;
  expense: number;
  income: number;
  count: number;
}

export function dailyExpenseMap(txs: Transaction[]): Map<string, DayCell> {
  const map = new Map<string, DayCell>();
  for (const t of txs) {
    if (t.kind === "transfer") continue;
    const d = ymdKey(t.date);
    if (!d) continue;
    let cell = map.get(d);
    if (!cell) {
      cell = { date: d, expense: 0, income: 0, count: 0 };
      map.set(d, cell);
    }
    if (t.kind === "income") cell.income += t.amountBase;
    // Refund nets out of the day's expense (used by Calendar
    // heat-map). Without this it would be added on top.
    else if (t.kind === "refund") cell.expense -= t.amountBase;
    else cell.expense += t.amountBase;
    cell.count++;
  }
  return map;
}

export interface RecurringCandidate {
  payee: string;
  category: string;
  avgAmount: number;
  currency: string;
  occurrences: number;
  avgIntervalDays: number;
  monthsCovered: number;
  consistency: number;
  lastDate: string;
  nextExpected: string;
  /** Whole days between `lastDate` and "now". Drives the staleness test. */
  daysSinceLast: number;
  /**
   * True when the payment has gone silent for more than ~2 cadence cycles
   * (plus a grace) — a monthly plan unpaid for 2.5+ months, a weekly one for
   * a month, etc. Such a payment is almost certainly cancelled, so the UI
   * hides it from "active" recurring payments by default and never projects
   * its "next expected" into the future. Cadence-aware, unlike a flat
   * "older than a year" cutoff, so recently-dropped subscriptions are caught
   * long before a year passes.
   */
  stale: boolean;
  totalSpent: number;
  txIds: string[];
  /**
   * Coarse interval category — derived from `avgIntervalDays`. Lets
   * the UI offer "show only monthly / weekly / yearly subscriptions"
   * pills without re-deriving from the day count.
   */
  cadence: "weekly" | "monthly" | "quarterly";
  /**
   * Price-change signal: compare the *last* observed amount vs. the
   * mean of all *earlier* occurrences. Positive `changePct` = the
   * subscription got more expensive on its most recent charge.
   * Threshold for "noteworthy" is ±10% (see `priceFlag`).
   *
   *   • `priceFlag: "up"`   — last charge > avg × 1.10
   *   • `priceFlag: "down"` — last charge < avg × 0.90
   *   • `priceFlag: "flat"` — within ±10%
   */
  priceTrend: {
    changePct: number;
    priceFlag: "up" | "down" | "flat";
    /** Последний платёж и среднее прежних — в валюте подписки (0, если их меньше двух). */
    lastAmount: number;
    baselineAmount: number;
  };
}

/** Сколько регулярный платёж стоит в месяц — в его валюте; 0, если ритм неизвестен. */
export function recurringMonthly(c: Pick<RecurringCandidate, "avgAmount" | "avgIntervalDays">): number {
  return c.avgIntervalDays > 0 ? (c.avgAmount * 30) / c.avgIntervalDays : 0;
}

export function detectRecurring(
  txs: Transaction[],
  minOccurrences = 3,
  now = Date.now()
): RecurringCandidate[] {
  const groups = new Map<string, Transaction[]>();
  for (const t of txs) {
    if (t.kind !== "expense") continue;
    if (!t.payee) continue;
    const key = `${t.payee}::${t.currency}`;
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(t);
  }

  const out: RecurringCandidate[] = [];

  for (const [, list] of groups) {
    if (list.length < minOccurrences) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));

    const amounts = list.map((t) => t.amount);
    const mean = amounts.reduce((s, a) => s + a, 0) / amounts.length;
    if (mean === 0) continue;
    const variance =
      amounts.reduce((s, a) => s + (a - mean) ** 2, 0) / amounts.length;
    const cv = Math.sqrt(variance) / mean;

    const intervals: number[] = [];
    for (let i = 1; i < list.length; i++) {
      const d = (+new Date(list[i].date) - +new Date(list[i - 1].date)) / 86400000;
      intervals.push(d);
    }
    if (intervals.length === 0) continue;
    const meanInterval = intervals.reduce((s, x) => s + x, 0) / intervals.length;
    if (meanInterval < 5 || meanInterval > 95) continue;

    const intervalVariance =
      intervals.reduce((s, x) => s + (x - meanInterval) ** 2, 0) / intervals.length;
    const intervalCv = Math.sqrt(intervalVariance) / Math.max(meanInterval, 1);

    const consistency = Math.max(0, 1 - cv * 0.5 - intervalCv * 0.5);
    if (consistency < 0.3) continue;

    const months = new Set(list.map((t) => t.date.slice(0, 7)));
    if (months.size < 2) continue;

    const last = list[list.length - 1];
    const intervalMs = Math.round(meanInterval) * 86400000;
    const lastMs = +new Date(last.date);
    const daysSinceLast = Math.floor((now - lastMs) / 86400000);
    // "Stale" = silent for more than ~2 cadence cycles (+ 2-week grace for
    // late charges). Cadence-aware: ~75 days for a monthly plan, ~4 weeks for
    // a weekly one, ~half a year for a quarterly one. Far sharper than a flat
    // "older than a year" rule, which let a monthly sub linger for months
    // after it was clearly cancelled.
    const stale = daysSinceLast > Math.round(meanInterval) * 2 + 14;
    let nextMs = lastMs + intervalMs;
    // "Next expected" should never sit in the past for a payment that's still
    // alive — project it forward by whole cycles to the first date ≥ today.
    // Stale (dead) ones keep their past projection, so they don't masquerade
    // as upcoming in the list or the "expected" feed.
    if (!stale && nextMs < now && intervalMs > 0) {
      nextMs += Math.ceil((now - nextMs) / intervalMs) * intervalMs;
    }
    const nextDate = new Date(nextMs);

    const totalSpent = list.reduce((s, t) => s + t.amount, 0);
    const cats: Record<string, number> = {};
    for (const t of list) cats[t.category] = (cats[t.category] || 0) + 1;
    const dominantCategory =
      Object.entries(cats).sort((a, b) => b[1] - a[1])[0]?.[0] || "—";

    // Cadence bucket — derived once so the UI doesn't re-classify.
    // Boundaries match the user's mental model: ~weekly = 5-9 days,
    // ~monthly = 10-45 days, anything longer reads as "quarterly".
    // (`detectRecurring` itself rejects intervals >95 days, so the
    // tail of the distribution is bounded.)
    const cadence: RecurringCandidate["cadence"] =
      meanInterval < 10 ? "weekly" : meanInterval < 46 ? "monthly" : "quarterly";

    // Price-change signal — compare the last observed amount with the
    // mean of all *earlier* occurrences. Catches subscription price
    // hikes ("Netflix went from 800 → 1100") and rare downward
    // re-pricings. Need at least 2 earlier points to draw a baseline
    // we can trust; otherwise flag as "flat".
    let priceFlag: "up" | "down" | "flat" = "flat";
    let changePct = 0;
    let lastAmt = 0;
    let earlierMean = 0;
    if (list.length >= 3) {
      const earlier = list.slice(0, -1);
      earlierMean = earlier.reduce((s, t) => s + t.amount, 0) / earlier.length;
      lastAmt = list[list.length - 1].amount;
      if (earlierMean > 0) {
        changePct = (lastAmt - earlierMean) / earlierMean;
        if (changePct > 0.1) priceFlag = "up";
        else if (changePct < -0.1) priceFlag = "down";
      }
    }

    out.push({
      payee: list[0].payee,
      category: dominantCategory,
      avgAmount: mean,
      currency: list[0].currency,
      occurrences: list.length,
      avgIntervalDays: Math.round(meanInterval),
      monthsCovered: months.size,
      consistency,
      lastDate: last.date,
      nextExpected: nextDate.toISOString().slice(0, 10),
      daysSinceLast,
      stale,
      totalSpent,
      txIds: list.map((t) => t.id),
      cadence,
      priceTrend: { changePct, priceFlag, lastAmount: lastAmt, baselineAmount: earlierMean },
    });
  }

  return out.sort((a, b) => b.totalSpent - a.totalSpent);
}

export interface Insight {
  kind: "highlight" | "trend" | "warning" | "fact";
  title: string;
  body: string;
  value?: number;
  positive?: boolean;
}

/** «19 апреля» — дата в тексте наблюдения читается словами, а не кодом. */
function humanDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
}

export function buildInsights(txs: Transaction[], monthStartDay: number = 1): Insight[] {
  const insights: Insight[] = [];
  const expenses = txs.filter((t) => t.kind === "expense");
  if (expenses.length === 0) return insights;

  const top = expenses.reduce((m, t) => (t.amountBase > m.amountBase ? t : m), expenses[0]);
  insights.push({
    kind: "highlight",
    title: "Самая крупная трата",
    body: `${top.payee || top.categoryFull} — ${top.comment || top.categoryFull}, ${humanDay(top.date)}`,
    value: top.amountBase,
  });

  const dow: number[] = [0, 0, 0, 0, 0, 0, 0];
  const dowCount: number[] = [0, 0, 0, 0, 0, 0, 0];
  for (const t of expenses) {
    const wd = operationWeekday(t.date);
    if (!Number.isFinite(wd)) continue;
    dow[wd] += t.amountBase;
    dowCount[wd]++;
  }
  const avgDow = dow.map((s, i) => (dowCount[i] ? s / dowCount[i] : 0));
  const dowNames = ["воскресенье", "понедельник", "вторник", "среду", "четверг", "пятницу", "субботу"];
  let maxIdx = 0;
  for (let i = 0; i < 7; i++) if (avgDow[i] > avgDow[maxIdx]) maxIdx = i;
  if (dowCount.some(Boolean)) insights.push({
    kind: "fact",
    title: "Самый дорогой день",
    body: `В ${dowNames[maxIdx]} средний чек выше всего`,
    value: avgDow[maxIdx],
  });

  const weekend = dow[0] + dow[6];
  const weekday = dow.slice(1, 6).reduce((s, x) => s + x, 0);
  const wkPerDay = weekend / 2;
  const wdPerDay = weekday / 5;
  if (wkPerDay > 0 && wdPerDay > 0) {
    const ratio = wkPerDay / wdPerDay;
    insights.push({
      kind: ratio > 1.3 ? "warning" : "fact",
      title: "Выходные vs будни",
      body:
        ratio > 1.3
          ? `В выходные тратите в ${ratio.toFixed(1)}× больше за день`
          : ratio < 0.8
            ? `В будни тратите в ${(1 / ratio).toFixed(1)}× больше за день`
            : "Расходы по дням недели примерно ровные",
      value: ratio,
    });
  }

  const months = groupByMonth(txs, { monthStartDay });
  if (months.length >= 2) {
    const last = months[months.length - 1];
    const prev = months[months.length - 2];
    const diff = last.expense - prev.expense;
    const pct = prev.expense > 0 ? diff / prev.expense : 0;
    if (Math.abs(pct) > 0.1) {
      insights.push({
        kind: pct > 0 ? "warning" : "trend",
        title: "Расходы к прошлому месяцу",
        body:
          pct > 0
            ? `В этом месяце расходы выше прошлого на ${(pct * 100).toFixed(0)}%`
            : `В этом месяце расходы ниже прошлого на ${(Math.abs(pct) * 100).toFixed(0)}%`,
        value: pct,
        positive: pct < 0,
      });
    }

    const cats = groupByCategory(txs, "top");
    if (cats.length > 0) {
      const lastTxs = txs.filter((t) => periodKey(t.date, monthStartDay) === last.ym);
      const prevTxs = txs.filter((t) => periodKey(t.date, monthStartDay) === prev.ym);
      const lastByCat = groupByCategory(lastTxs, "top");
      const prevByCat = new Map(groupByCategory(prevTxs, "top").map((c) => [c.category, c.expense]));
      let bestCat = "";
      let bestDelta = 0;
      for (const c of lastByCat) {
        const prevExp = prevByCat.get(c.category) || 0;
        const delta = c.expense - prevExp;
        if (Math.abs(delta) > Math.abs(bestDelta)) {
          bestDelta = delta;
          bestCat = c.category;
        }
      }
      if (bestCat && Math.abs(bestDelta) > 0) {
        insights.push({
          kind: bestDelta > 0 ? "warning" : "trend",
          title: bestDelta > 0 ? "Категория растёт" : "Категория падает",
          body: `«${bestCat}»: ${bestDelta > 0 ? "+" : "−"}${Math.round(Math.abs(bestDelta)).toLocaleString("ru-RU")} к прошлому месяцу`,
          value: bestDelta,
          positive: bestDelta < 0,
        });
      }
    }
  }

  const sr = computeKPI(txs);
  if (sr.income > 0) {
    const rate = sr.net / sr.income;
    insights.push({
      kind: rate > 0.2 ? "trend" : rate < 0 ? "warning" : "fact",
      title: "Норма сбережений",
      body:
        rate > 0.2
          ? "Сберегаете больше 20% дохода — отличный результат"
          : rate > 0
            ? `Сберегаете ${(rate * 100).toFixed(0)}% дохода`
            : "Расходы превышают доходы",
      value: rate,
      positive: rate > 0,
    });
  }

  return insights;
}

export interface Anomaly {
  tx: Transaction;
  reason: "outlier-category" | "outlier-payee" | "spike-month";
  zScore: number;
  /** Обычная сумма — средняя по категории или у получателя, в базовой валюте. */
  baseline: number;
  /** С чем сравнивали: название категории или получателя. */
  scope: string;
  /** Во сколько раз операция больше обычной. */
  ratio: number;
}

export function detectAnomalies(txs: Transaction[], threshold = 2.5): Anomaly[] {
  const anomalies: Anomaly[] = [];

  const byCategory = new Map<string, Transaction[]>();
  for (const t of txs) {
    if (t.kind !== "expense") continue;
    if (!byCategory.has(t.categoryFull)) byCategory.set(t.categoryFull, []);
    byCategory.get(t.categoryFull)!.push(t);
  }

  for (const [cat, list] of byCategory) {
    if (list.length < 5) continue;
    const amounts = list.map((t) => t.amountBase);
    const mean = amounts.reduce((s, a) => s + a, 0) / amounts.length;
    const variance = amounts.reduce((s, a) => s + (a - mean) ** 2, 0) / amounts.length;
    const std = Math.sqrt(variance);
    if (std === 0) continue;
    for (const t of list) {
      const z = (t.amountBase - mean) / std;
      if (z > threshold) {
        anomalies.push({
          tx: t,
          reason: "outlier-category",
          zScore: z,
          baseline: mean,
          scope: cat,
          ratio: t.amountBase / mean,
        });
      }
    }
  }

  const byPayee = new Map<string, Transaction[]>();
  for (const t of txs) {
    if (t.kind !== "expense" || !t.payee) continue;
    if (!byPayee.has(t.payee)) byPayee.set(t.payee, []);
    byPayee.get(t.payee)!.push(t);
  }

  for (const [payee, list] of byPayee) {
    if (list.length < 5) continue;
    const amounts = list.map((t) => t.amountBase);
    const mean = amounts.reduce((s, a) => s + a, 0) / amounts.length;
    const variance = amounts.reduce((s, a) => s + (a - mean) ** 2, 0) / amounts.length;
    const std = Math.sqrt(variance);
    if (std === 0) continue;
    for (const t of list) {
      const z = (t.amountBase - mean) / std;
      if (z > threshold) {
        const already = anomalies.some((a) => a.tx.id === t.id);
        if (!already) {
          anomalies.push({
            tx: t,
            reason: "outlier-payee",
            zScore: z,
            baseline: mean,
            scope: payee,
            ratio: t.amountBase / mean,
          });
        }
      }
    }
  }

  return anomalies.sort((a, b) => b.zScore - a.zScore);
}

export interface MonthSpike {
  ym: string;
  category: string;
  current: number;
  baseline: number;
  delta: number;
  ratio: number;
}

export function detectMonthSpikes(
  txs: Transaction[],
  minRatio = 1.5,
  monthStartDay: number = 1
): MonthSpike[] {
  const monthsCats = new Map<string, Map<string, number>>();
  for (const t of txs) {
    // Net refunds against the same-month/category total — otherwise
    // a "category jumped 2× this month" alert would fire even when
    // the user fully returned the purchases.
    if (!affectsExpense(t.kind)) continue;
    const ym = periodKey(t.date, monthStartDay);
    if (!ym) continue;
    let mc = monthsCats.get(ym);
    if (!mc) {
      mc = new Map();
      monthsCats.set(ym, mc);
    }
    mc.set(t.category, (mc.get(t.category) || 0) + expenseDelta(t));
  }

  const sortedMonths = Array.from(monthsCats.keys()).sort();
  const out: MonthSpike[] = [];

  for (let i = 1; i < sortedMonths.length; i++) {
    const ym = sortedMonths[i];
    const cur = monthsCats.get(ym)!;
    const prev3 = sortedMonths.slice(Math.max(0, i - 3), i);
    if (prev3.length === 0) continue;
    for (const [cat, amount] of cur) {
      let baseSum = 0;
      let baseCount = 0;
      for (const pym of prev3) {
        const v = monthsCats.get(pym)?.get(cat) || 0;
        baseSum += v;
        baseCount++;
      }
      const baseline = baseCount ? baseSum / baseCount : 0;
      if (baseline > 0 && amount / baseline >= minRatio && amount - baseline > 1000) {
        out.push({
          ym,
          category: cat,
          current: amount,
          baseline,
          delta: amount - baseline,
          ratio: amount / baseline,
        });
      }
    }
  }

  return out.sort((a, b) => b.delta - a.delta);
}

export interface CategoryMonthPoint {
  ym: string;
  total: number;
  count: number;
}

export function categoryMonthlySeries(
  txs: Transaction[],
  category: string,
  level: "top" | "full" = "top",
  kind: "expense" | "income" = "expense",
  monthStartDay: number = 1
): CategoryMonthPoint[] {
  const map = new Map<string, CategoryMonthPoint>();
  for (const t of txs) {
    // Expense series nets refunds against the same month; income
    // series is unaffected (refunds are not income).
    const include = kind === "expense" ? affectsExpense(t.kind) : t.kind === kind;
    if (!include) continue;
    const matches = level === "top" ? t.category === category : t.categoryFull === category;
    if (!matches) continue;
    const ym = periodKey(t.date, monthStartDay);
    if (!ym) continue;
    let p = map.get(ym);
    if (!p) {
      p = { ym, total: 0, count: 0 };
      map.set(ym, p);
    }
    p.total += kind === "expense" ? expenseDelta(t) : t.amountBase;
    p.count++;
  }
  const allMonths = new Set<string>();
  for (const t of txs) {
    // Ось ряда — теми же ключами, что и сами точки выше.
    if (t.date) allMonths.add(periodKey(t.date, monthStartDay));
  }
  const sorted = Array.from(allMonths).sort();
  for (const point of map.values()) point.total = roundMoney(point.total);
  return sorted.map((ym) => map.get(ym) || { ym, total: 0, count: 0 });
}

export interface DayOfWeekStat {
  dow: number;
  name: string;
  total: number;
  count: number;
  avg: number;
}

const DOW_NAMES = WEEKDAYS_BY_JS_DAY;
const DOW_SHORT = WEEKDAYS_SHORT_BY_JS_DAY;

export function statsByDayOfWeek(
  txs: Transaction[],
  kind: "expense" | "income" = "expense"
): DayOfWeekStat[] {
  const buckets = Array.from({ length: 7 }, (_, i) => ({
    dow: i,
    name: DOW_NAMES[i],
    short: DOW_SHORT[i],
    total: 0,
    count: 0,
    avg: 0,
  }));
  const dayCount = new Set<string>();
  for (const t of txs) {
    // Same refund-aware rule as buildHierarchy / the other stats: for expenses
    // include возвраты and net them out (expenseDelta returns a negative), so
    // the Trends total matches the Categories total (issue #36).
    const include = kind === "expense" ? affectsExpense(t.kind) : t.kind === kind;
    if (!include) continue;
    const wd = operationWeekday(t.date);
    if (!Number.isFinite(wd)) continue;
    buckets[wd].total += kind === "expense" ? expenseDelta(t) : t.amountBase;
    buckets[wd].count++;
    dayCount.add(`${wd}-${t.date}`);
  }
  for (const b of buckets) {
    const days = Array.from(dayCount).filter((k) => k.startsWith(`${b.dow}-`)).length;
    b.total = roundMoney(b.total);
    b.avg = days > 0 ? b.total / days : 0;
  }
  const order = [1, 2, 3, 4, 5, 6, 0];
  return order.map((i) => buckets[i]);
}

export interface ForecastPoint {
  ym: string;
  income: number;
  expense: number;
  net: number;
  isForecast: boolean;
}

export function buildForecast(
  txs: Transaction[],
  monthsAhead = 3,
  lookback = 6,
  opts: { monthStartDay?: number } = {}
): ForecastPoint[] {
  const months = groupByMonth(txs, { monthStartDay: opts.monthStartDay });
  if (months.length === 0) return [];

  const recent = months.slice(-lookback);
  const avgIncome = recent.reduce((s, m) => s + m.income, 0) / recent.length;
  const avgExpense = recent.reduce((s, m) => s + m.expense, 0) / recent.length;

  const out: ForecastPoint[] = months.map((m) => ({
    ym: m.ym,
    income: m.income,
    expense: m.expense,
    net: m.net,
    isForecast: false,
  }));

  if (months.length === 0) return out;
  const last = months[months.length - 1].ym;
  const [ly, lm] = last.split("-").map(Number);

  for (let i = 1; i <= monthsAhead; i++) {
    const d = new Date(ly, lm - 1 + i, 1);
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    out.push({
      ym,
      income: avgIncome,
      expense: avgExpense,
      net: avgIncome - avgExpense,
      isForecast: true,
    });
  }
  return out;
}

export interface KPI {
  income: number;
  expense: number;
  net: number;
  count: number;
  avgExpense: number;
  avgIncome: number;
  daysSpan: number;
  uniqueCategories: number;
  uniquePayees: number;
}

export function computeKPI(txs: Transaction[]): KPI {
  let income = 0;
  let expense = 0;
  let countExp = 0;
  let countInc = 0;
  const cats = new Set<string>();
  const payees = new Set<string>();
  let minD = "";
  let maxD = "";
  for (const t of txs) {
    if (t.kind === "transfer") continue;
    if (t.kind === "income") {
      income += t.amountBase;
      countInc++;
    } else if (t.kind === "refund") {
      // Refund net-reduces the period's expense; doesn't show up in
      // income KPIs. Count it on the expense side for transaction
      // count so the dashboard "X операций" doesn't drop refunds.
      expense -= t.amountBase;
      countExp++;
    } else {
      expense += t.amountBase;
      countExp++;
    }
    cats.add(t.categoryFull);
    if (t.payee) payees.add(t.payee);
    const d = t.date;
    if (!minD || d < minD) minD = d;
    if (!maxD || d > maxD) maxD = d;
  }
  const daysSpan =
    minD && maxD
      ? Math.max(1, Math.round((+new Date(maxD) - +new Date(minD)) / 86400000) + 1)
      : 0;
  return {
    income,
    expense,
    net: income - expense,
    count: countExp + countInc,
    avgExpense: countExp ? expense / countExp : 0,
    avgIncome: countInc ? income / countInc : 0,
    daysSpan,
    uniqueCategories: cats.size,
    uniquePayees: payees.size,
  };
}

export interface SubNode {
  name: string;
  fullName: string;
  total: number;
  count: number;
}

export interface CategoryNode {
  name: string;
  total: number;
  count: number;
  subs: SubNode[];
  /** Сумма операций самой категории, без подкатегории (не ниже нуля). */
  own: number;
  /** Сколько операций записано на саму категорию, без подкатегории. */
  ownCount: number;
}

/**
 * Дерево «категория → подкатегории» с суммами и числом операций.
 *
 * Жило внутри «Категорий», пока не понадобилось «Сравнению периодов»: там из
 * него строятся те же строки-полосы. Две копии такой сборки неминуемо разошлись
 * бы в мелочах — например в том, как учитывается возврат.
 */
export function buildHierarchy(
  txs: Transaction[],
  kind: "expense" | "income"
): CategoryNode[] {
  const map = new Map<string, CategoryNode>();
  for (const t of txs) {
    // В расходах учитываем возвраты со знаком минус: возвращённая покупка
    // укорачивает полосу своей категории. В доходах строго — возврат не доход.
    const include = kind === "expense" ? affectsExpense(t.kind) : t.kind === kind;
    if (!include) continue;
    const delta = kind === "expense" ? expenseDelta(t) : t.amountBase;
    let node = map.get(t.category);
    if (!node) {
      node = { name: t.category, total: 0, count: 0, subs: [], own: 0, ownCount: 0 };
      map.set(t.category, node);
    }
    node.total += delta;
    node.count++;
    if (t.subcategory) {
      let sub = node.subs.find((s) => s.name === t.subcategory);
      if (!sub) {
        sub = { name: t.subcategory, fullName: t.categoryFull, total: 0, count: 0 };
        node.subs.push(sub);
      }
      sub.total += delta;
      sub.count++;
    } else {
      node.ownCount++;
    }
  }
  // Как в «Аналитике» Дзен-мани: каждая конечная строка — свои
  // операции категории и каждая подкатегория — не ниже нуля, итог категории —
  // сумма уже ограниченных строк. Возвраты, перекрывшие траты, дают ноль, а не
  // минус, и не уменьшают чужие строки и общий итог.
  for (const node of map.values()) {
    const subsRaw = node.subs.reduce((sum, sub) => sum + sub.total, 0);
    const own = Math.max(0, node.total - subsRaw);
    node.own = own;
    for (const sub of node.subs) sub.total = Math.max(0, sub.total);
    node.subs = node.subs.filter((sub) => sub.total !== 0);
    node.total = own + node.subs.reduce((sum, sub) => sum + sub.total, 0);
    node.subs.sort((a, b) => b.total - a.total);
  }
  // Категории, схлопнувшиеся в ноль, убираем.
  return Array.from(map.values())
    .filter((n) => n.total !== 0)
    .sort((a, b) => b.total - a.total);
}

/**
 * Свести KPI нескольких периодов к среднему за один — для сравнения «текущий
 * месяц против среднего за 3/6/12».
 *
 * Делится НЕ всё. Складываемые величины (доход, расход, чистый поток, число
 * операций, длина отрезка) делятся на количество периодов. А `avgExpense` и
 * `avgIncome` — это уже средние НА ОПЕРАЦИЮ, и делить их на число месяцев
 * означало бы «средний чек, делённый на три», то есть бессмыслицу. Счётчики
 * различных категорий и получателей тоже остаются как есть: «в среднем 3,5
 * категории» — не та величина, которую можно показать человеку.
 */
export function scaleKPI(kpi: KPI, periods: number): KPI {
  if (periods <= 1) return kpi;
  return {
    ...kpi,
    income: kpi.income / periods,
    expense: kpi.expense / periods,
    net: kpi.net / periods,
    count: kpi.count / periods,
    daysSpan: kpi.daysSpan / periods,
  };
}

/**
 * «Переводы» и «Накопления» за период (issue #42).
 *
 * `xfer` — сумма всех переводов, той же формулой, что и значок «Переводы за
 * день» в шапке дня, поэтому итог в шапке = сумма дневных значков.
 *
 * `savings` — переводы НА накопительные счета минус переводы С них. Перевод
 * между двумя накопительными счетами даёт ровно ноль и не учитывается: обе
 * ноги гасят друг друга, деньги не «отложены» заново. Проверяем направления
 * ЯВНО, а не сложением ±: при переводе между накопительными в разных валютах
 * ноги не равны, и сумма-разность оставила бы курсовой «хвост».
 *
 * `savingsKeys` — названия счетов с признаком «накопительный», ВКЛЮЧАЯ
 * архивные: пара «архивный ↔ активный» иначе перестала бы схлопываться в ноль.
 */
/**
 * Суммы набора операций по видам — для шапки дня в ленте и для панели
 * выделения. Возврат гасит расход, как везде в сервисе; `net` — доходы минус
 * расходы, без переводов.
 *
 * Раньше один и тот же цикл жил в шапке дня, в панели выделения ленты и в
 * шторке операций.
 */
export function kindTotals(txs: Transaction[]): {
  inc: number;
  exp: number;
  xfer: number;
  net: number;
} {
  let inc = 0;
  let exp = 0;
  let xfer = 0;
  for (const t of txs) {
    if (t.kind === "income") inc += t.amountBase;
    else if (t.kind === "expense") exp += t.amountBase;
    else if (t.kind === "refund") exp -= t.amountBase;
    else if (t.kind === "transfer") xfer += t.amountBase;
  }
  return { inc, exp, xfer, net: inc - exp };
}

export function transferTotals(
  txs: Transaction[],
  savingsKeys: Set<string>
): { xfer: number; savings: number } {
  let xfer = 0;
  let savings = 0;
  for (const t of txs) {
    if (t.kind !== "transfer") continue;
    xfer += t.amountBase;
    const toSavings = savingsKeys.has(txInKey(t));
    const fromSavings = savingsKeys.has(txOutKey(t));
    if (toSavings && !fromSavings) savings += t.amountBase;
    else if (fromSavings && !toSavings) savings -= t.amountBase;
  }
  return { xfer, savings };
}

/**
 * Доходы и расходы ленты за период — как блок «Итоги за период» в ленте
 * Дзен-мани (по набору счетов S):
 *
 * - доход — если счёт зачисления в S, расход — если счёт списания в S
 *   (возврат уменьшает расход, возврат дохода — доход);
 * - перевод внутри S — не доход и не расход; в одной валюте разница
 *   «списано − зачислено» — расход (комиссия), между валютами — ноль;
 * - перевод из S наружу — расход, снаружи в S — доход: деньги ушли на
 *   накопительный, кредит, в долг — или пришли оттуда;
 * - операции, у которых обе стороны вне S, в итог не идут.
 *
 * `inside` — S: выбранные в фильтре счета, а без выбора — счета в балансе.
 * `xfer` — переводы внутри S (перекладывание между своими счетами).
 *
 * `separateTransfers` — счета выбраны в фильтре САМИМ человеком. Тогда перевод
 * через границу выбора — не доход и не расход, а перевод: пришло (`xferIn`) или
 * ушло (`xferOut`). Отобрав один счёт, человек ждёт в «Доходах» доходы, а не
 * пополнение с соседней карты (жалоба 24.11.2026). Без выбора — правило
 * Дзен-мани: S — счета в балансе, и перевод наружу (в накопления, на кредит,
 * в долг) — расход.
 */
export function zenPeriodTotals(
  txs: readonly Transaction[],
  inside: (key: string) => boolean,
  separateTransfers = false
): { inc: number; exp: number; xfer: number; xferIn: number; xferOut: number } {
  let inc = 0;
  let exp = 0;
  let xfer = 0;
  let xferIn = 0;
  let xferOut = 0;
  for (const t of txs) {
    if (t.kind === "transfer") {
      const outIn = inside(txOutKey(t));
      const inIn = inside(txInKey(t));
      if (outIn && inIn) {
        xfer += t.amountBase;
        const fee = transferFee(t);
        if (fee) exp += fee.amountBase;
      } else if (outIn) {
        if (separateTransfers) xferOut += t.amountBase;
        else exp += t.amountBase;
      } else if (inIn) {
        // Доход — сколько пришло (у выдачи кредита меньше списанного).
        if (separateTransfers) xferIn += incomeLegBase(t);
        else inc += incomeLegBase(t);
      }
      continue;
    }
    if (!inside(txAccountKey(t))) continue;
    if (t.kind === "income") inc += t.amountBase;
    else if (t.kind === "expense" && t.incomeRefund) inc -= t.amountBase;
    else if (t.kind === "expense") exp += t.amountBase;
    else if (t.kind === "refund") exp -= t.amountBase;
  }
  return { inc, exp, xfer, xferIn, xferOut };
}

/** Строка аналитики «Кредиты и кредитки» — как в Дзен-мани. */
export const LOAN_CATEGORY = "Кредиты и кредитки";
/** Строка аналитики «Комиссии за переводы» — как в Дзен-мани. */
export const FEE_CATEGORY = "Комиссии за переводы";

/**
 * Операции, из которых считается сводная аналитика, — по правилам «Аналитики»
 * Дзен-мани:
 *
 * - счета вне набора (`offBalanceKeys` — вне баланса, пока они не считаются,
 *   плюс вынесенные разрезом) в отчёт не идут: ни их траты, ни поступления;
 * - перевод внутри набора — не расход; но если валюта одна и списано больше,
 *   чем зачислено, разница — расход «Комиссии за переводы»;
 * - перевод из набора на кредит или кредитку вне набора (`loanKeys`) — расход
 *   «Кредиты и кредитки», подкатегория — счёт кредита. Остальные переводы через
 *   границу (накопления, долги, прочие счета) — ни расход, ни доход;
 * - категории, вынесенные из аналитики (#14), — не идут, по корню или по
 *   полному пути;
 * - трата в категории «только доход» (`incomeRefund`) — минус доход этой
 *   категории, а не расход (зеркало возврата траты).
 *
 * Чистая; возвращает тот же массив, когда менять нечего.
 */
export function stripFromAnalytics(
  txs: Transaction[],
  opts: {
    excludedCategories?: Set<string>;
    offBalanceKeys?: Set<string>;
    /** Счета-кредиты и кредитки (кредит или карта с кредитным лимитом). */
    loanKeys?: Set<string>;
    /** Подпись счёта по ключу — для подкатегории «Кредиты и кредитки». */
    labelOf?: (key: string) => string;
  } = {}
): Transaction[] {
  const cats = opts.excludedCategories;
  const accts = opts.offBalanceKeys;
  const loans = opts.loanKeys;
  const hasCats = !!cats && cats.size > 0;
  const hasAccts = !!accts && accts.size > 0;
  const outside = (key: string) => hasAccts && accts!.has(key);
  const out: Transaction[] = [];
  let changed = false;
  for (const t of txs) {
    if (hasCats && (cats!.has(t.category) || cats!.has(t.categoryFull))) {
      changed = true;
      continue;
    }
    if (t.kind === "transfer") {
      const outKey = txOutKey(t);
      const inKey = txInKey(t);
      const outOut = outside(outKey);
      const inOut = outside(inKey);
      if (!outOut && !inOut) {
        out.push(t);
        const fee = transferFee(t);
        if (fee) {
          out.push(fee);
          changed = true;
        }
        continue;
      }
      changed = true;
      if (!outOut && inOut && loans?.has(inKey)) {
        const sub = (opts.labelOf ? opts.labelOf(inKey) : "") || t.incomeAccount || "";
        out.push({
          ...t,
          kind: "expense",
          category: LOAN_CATEGORY,
          subcategory: sub || null,
          categoryFull: sub ? `${LOAN_CATEGORY} / ${sub}` : LOAN_CATEGORY,
          account: t.outcomeAccount,
          accountKey: outKey,
        });
      }
      continue;
    }
    if (outside(txAccountKey(t)) || outside(txOutKey(t)) || outside(txInKey(t))) {
      changed = true;
      continue;
    }
    // Возврат дохода (трата в категории «только доход») — минус доход своей
    // категории, как в Дзен-мани, а не расход.
    if (t.kind === "expense" && t.incomeRefund) {
      out.push({ ...t, kind: "income", amountBase: -t.amountBase, amount: -t.amount });
      changed = true;
      continue;
    }
    out.push(t);
  }
  return changed ? out : txs;
}

/**
 * Комиссия перевода в одной валюте: списано больше, чем зачислено. Расход
 * «Комиссии за переводы» со ссылкой на сам перевод (`sourceId`). Между
 * валютами — ничего: разницу курса Дзен-мани в расходы не пишет.
 */
function transferFee(t: Transaction): Transaction | null {
  if (!t.outcomeCurrency || t.outcomeCurrency !== t.incomeCurrency) return null;
  const diff = (t.outcomeAmount || 0) - (t.incomeAmount || 0);
  if (!(diff > 0.005) || !(t.outcomeAmount > 0)) return null;
  const base = t.amountBase * (diff / t.outcomeAmount);
  return {
    ...t,
    id: `${t.id}~fee`,
    sourceId: t.id,
    kind: "expense",
    amount: diff,
    currency: t.outcomeCurrency,
    amountBase: base,
    category: FEE_CATEGORY,
    subcategory: null,
    categoryFull: FEE_CATEGORY,
    account: t.outcomeAccount,
    accountKey: txOutKey(t),
  };
}
