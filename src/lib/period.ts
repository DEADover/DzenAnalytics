/**
 * Reporting-period helpers.
 *
 * Many people don't think of a "month" as 1st–31st but as a billing
 * window — e.g. salary on the 11th, so 11th → 10th of the next month
 * is their reporting period. These helpers let aggregations and filters
 * speak in terms of a configurable `startDay` (1–31).
 *
 * Convention: a period is identified by the `YYYY-MM` string of its
 * START month. So period `2026-05` with `startDay=11` spans
 * `11/05/2026 → 10/06/2026`. Period `2026-05` with `startDay=1` (the
 * default) collapses to plain calendar May — every helper here returns
 * the same result as the old calendar-month code path, so callers that
 * don't pass `startDay` keep working unchanged.
 *
 * ДНИ 29–31. Их разрешает и приложение Дзен-мани, поэтому разрешаем и мы:
 * запретить день, который человек уже выбрал там, значило бы разойтись с
 * приложением в цифрах. В месяце, где такого числа нет, период начинается в
 * ПОСЛЕДНИЙ день месяца — то же правило, по которому живёт платёж «31-го
 * числа». С днём 31 период «2026-01» это 31.01–27.02, а «2026-02» — 28.02–30.03.
 */

/** Календарная дата без сдвига часового пояса и без переноса 30 февраля в март. */
export function calendarDayUTC(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const day = new Date(iso);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === iso ? day : null;
}

/** Сколько дней в календарном месяце `m` (1–12) года `y`. */
function daysInMonth(y: number, m: number): number {
  return new Date(y, m, 0).getDate();
}

/**
 * Какого числа отчётный месяц начинается ИМЕННО в этом календарном месяце.
 *
 * Обычно это сам `startDay`, но в коротком месяце 29, 30 и 31 съезжают на его
 * последний день: 31-го февраля не бывает, а отчётный период есть всегда.
 */
export function startDayIn(y: number, m: number, startDay: number = 1): number {
  const wanted = Math.min(Math.max(1, Math.round(startDay || 1)), 31);
  return Math.min(wanted, daysInMonth(y, m));
}

/**
 * Which billing period does this date fall into?
 *
 * Returns the period identifier as `YYYY-MM` of the period's START month.
 * If the date's day-of-month is ≥ `startDay`, the period started this
 * calendar month. Otherwise it started last calendar month.
 *
 * @example
 *   periodKey("2026-05-15", 11) // "2026-05"  (within 11/05 → 10/06)
 *   periodKey("2026-05-05", 11) // "2026-04"  (still within 11/04 → 10/05)
 *   periodKey("2026-05-15", 1)  // "2026-05"  (plain calendar month)
 */
export function periodKey(isoDate: string, startDay: number = 1): string {
  const [yStr, mStr, dStr] = isoDate.slice(0, 10).split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (d >= startDayIn(y, m, startDay)) {
    return `${y}-${String(m).padStart(2, "0")}`;
  }
  const prev = new Date(y, m - 2, 1);
  return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * Calendar-date range of the billing period identified by `ym`.
 *
 * @example
 *   periodRange("2026-05", 11) // { from: "2026-05-11", to: "2026-06-10" }
 *   periodRange("2026-05", 1)  // { from: "2026-05-01", to: "2026-05-31" }
 */
export function periodRange(
  ym: string,
  startDay: number = 1
): { from: string; to: string } {
  const [yStr, mStr] = ym.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const start = new Date(y, m - 1, startDayIn(y, m, startDay));
  // Конец периода — день перед началом СЛЕДУЮЩЕГО, а тот в коротком месяце
  // может съехать: с днём 31 период января кончается 27 февраля.
  const nextMonth = new Date(y, m, 1);
  const end = new Date(
    y,
    m,
    startDayIn(nextMonth.getFullYear(), nextMonth.getMonth() + 1, startDay) - 1
  );
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { from: fmt(start), to: fmt(end) };
}

/**
 * Отчётный ГОД целиком — от начала его января до конца его декабря.
 *
 * Не всегда 1 января — 31 декабря: при своём начале месяца год пользователя
 * тоже сдвинут. Считаем его через сам `periodRange`, а не календарём, иначе
 * «год» на этой странице расходился бы с «месяцем» на соседней ровно на
 * `startDay - 1` дней в обе стороны.
 *
 * @example
 *   yearRange(2026)     // { from: "2026-01-01", to: "2026-12-31" }
 *   yearRange(2026, 11) // { from: "2026-01-11", to: "2027-01-10" }
 */
export function yearRange(year: number, startDay: number = 1): DayRange {
  return {
    from: periodRange(`${year}-01`, startDay).from,
    to: periodRange(`${year}-12`, startDay).to,
  };
}

/**
 * The billing period that today's date falls into.
 *
 * Accepts an optional `today` for tests / deterministic snapshots.
 */
export function currentPeriod(
  startDay: number = 1,
  today: Date = new Date()
): string {
  const y = today.getFullYear();
  const m = today.getMonth() + 1;
  const d = today.getDate();
  if (d >= startDayIn(y, m, startDay)) {
    return `${y}-${String(m).padStart(2, "0")}`;
  }
  const prev = new Date(y, m - 2, 1);
  return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * Shift a period identifier by N billing months. Internally the same as
 * shifting the start-month index — billing-period strings stay sortable
 * lexicographically and step by exactly one calendar month at a time.
 */
export function shiftPeriod(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** Отрезок дат, обе границы включительно. */
export interface DayRange {
  from: string;
  to: string;
}

/** Сколько дней в отрезке, считая обе границы. 0 у пустого или вывернутого. */
export function spanDays(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return Math.round((b - a) / 86_400_000) + 1;
}

/** Где сегодняшний день внутри периода — общий счёт для всей главной. */
export interface PeriodDayCount {
  /** Длина периода в днях. */
  days: number;
  /** Номер сегодняшнего дня, с единицы. 0 — период ещё не начался, `days` — уже кончился. */
  day: number;
  /** Сколько дней осталось, СЧИТАЯ СЕГОДНЯШНИЙ. 0 — период кончился. */
  left: number;
  /** Сегодня внутри периода. */
  running: boolean;
}

/**
 * Сколько дней периода прожито и сколько осталось на дату `todayIso`.
 *
 * ОДНО ПРАВИЛО НА ВСЮ ГЛАВНУЮ: сегодняшний день — ещё оставшийся. Так считает
 * Дзен-мани: 12 сентября в 30-дневном месяце у него «19 дней», и на них же
 * делится лимит «на день» (`dailyAllowance`). Пилюля месяца считала без
 * сегодняшнего и показывала «Осталось 8 дней» рядом со «Свободно до 30
 * сентября · 9 дней» — одни и те же сутки, два разных числа.
 *
 * Отсюда `day + left = days + 1` у идущего периода: сегодня и прожито (полоса
 * «месяц пройден» закрашивает его целиком), и ещё доступно для трат. В
 * последний день `left` — единица, а не ноль.
 */
export function periodDayCount(range: DayRange, todayIso: string): PeriodDayCount {
  const days = spanDays(range.from, range.to);
  const today = todayIso.slice(0, 10);
  if (today > range.to) return { days, day: days, left: 0, running: false };
  if (today < range.from) return { days, day: 0, left: days, running: false };
  const day = spanDays(range.from, today);
  return { days, day, left: days - day + 1, running: true };
}

/**
 * Идёт ли период прямо сейчас — то есть кончаются ли данные внутри него, не
 * доходя до его календарного конца.
 *
 * Это НЕ то же самое, что «период обрезан». Выравнивание равных отрезков режет
 * и вполне законченный месяц: январь против идущего марта даёт обоим по 30 дн.,
 * и январь оказывается обрезан, хотя давно закончился. Назвать его «идущим»
 * значит соврать пользователю о том, почему суммы неполные.
 */
export function isRunningPeriod(
  full: { from: string; to: string } | null | undefined,
  maxDate: string | null | undefined
): boolean {
  if (!full || !maxDate) return false;
  return maxDate >= full.from && maxDate < full.to;
}

/** Последний день отрезка, который начинается в `from` и длится `days` дней. */
export function endAfterDays(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Разобрать «ГГГГ-ММ-ДД» как ЛОКАЛЬНУЮ полночь.
 *
 * `new Date("2026-08-02")` — это полночь UTC, а не местная. В поясе западнее
 * Гринвича у такой даты `getDate()` вернёт первое августа, а не второе. Поэтому
 * везде, где дальше идут локальные `getFullYear` / `setDate`, разбирать надо так.
 */
export function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/**
 * Обратно в «ГГГГ-ММ-ДД» по ЛОКАЛЬНЫМ полям.
 *
 * Парная к {@link parseIsoDate}. Смешивать её с `toISOString()` нельзя: тот
 * переводит в UTC, и дата, собранная локальным конструктором, уезжает на сутки.
 * Ровно так «с начала года» затягивало 31 декабря прошлого года в поясе UTC+3.
 */
export function toIsoDate(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/**
 * Сегодня по МЕСТНОМУ времени — «ГГГГ-ММ-ДД».
 *
 * Одна на всё приложение. `new Date().toISOString()` отдаёт день по UTC: до
 * трёх ночи по Москве это ещё вчера, и «сегодня» в бюджете, на главной и в
 * новой операции оказывалось вчерашним числом.
 */
export function localToday(): string {
  return toIsoDate(new Date());
}

/** Сдвинуть дату на `delta` дней (отрицательный — назад). */
export function shiftDays(date: string, delta: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/**
 * `count` периодов, идущих ПЕРЕД `current`, — основа для «среднего за N месяцев».
 *
 * Считаются по-разному, и это важно:
 *
 *  • если период — отчётный месяц (`monthYM` задан), шагаем МЕСЯЦАМИ, уважая
 *    свой первый день отчётного месяца. Иначе на месяцах разной длины окна
 *    поехали бы: три «31-дневных шага» назад от марта не попадают в декабрь;
 *  • иначе берём равные отрезки той же длины в днях — для «30 дней», «90 дней»
 *    и произвольного диапазона это единственное осмысленное толкование.
 *
 * Сам `current` в результат не входит: среднее считается по тому, что БЫЛО
 * раньше, — с ним и сравнивают текущий период.
 */
export function previousWindows(
  current: DayRange,
  count: number,
  monthYM: string | null,
  monthStartDay: number = 1
): DayRange[] {
  const out: DayRange[] = [];
  if (count <= 0) return out;
  if (monthYM) {
    for (let k = 1; k <= count; k++) {
      out.push(periodRange(shiftPeriod(monthYM, -k), monthStartDay));
    }
    return out;
  }
  const len = spanDays(current.from, current.to);
  if (len <= 0) return out;
  for (let k = 1; k <= count; k++) {
    const from = shiftDays(current.from, -len * k);
    out.push({ from, to: endAfterDays(from, len) });
  }
  return out;
}

/**
 * Подрезать каждое окно до `days` дней — тот же смысл, что у
 * {@link comparableRanges}, но для набора окон сразу: идущий месяц сравнивается
 * не с целыми предыдущими, а с их такими же началами.
 *
 * Окно короче `days` (февраль против 31-дневного марта) остаётся как есть —
 * дальше своего конца оно не тянется.
 */
export function alignWindows(windows: DayRange[], days: number): DayRange[] {
  if (days <= 0) return windows;
  return windows.map((w) => {
    const end = endAfterDays(w.from, days);
    return end < w.to ? { from: w.from, to: end } : w;
  });
}

/**
 * Привести два периода к сопоставимому виду для сравнения (issue #37).
 *
 * Делает две вещи:
 *
 *  1. Обрезает оба по `maxDate` — дальше последней операции данных всё равно
 *     нет, и «01.08 → 31.08» на третье августа вводит в заблуждение.
 *  2. Если после обрезки хотя бы один период оказался НЕПОЛНЫМ (то есть он ещё
 *     идёт), укорачивает оба до длины короткого. Это и есть «1–3 августа против
 *     1–3 июля» из мобильного приложения: три дня против тридцати одного не
 *     говорят ни о чём, а вот три против трёх показывают импульсивные траты.
 *
 * Ключевое условие — «хотя бы один неполный». Два ЗАКОНЧЕННЫХ месяца
 * сравниваются целиком, даже когда в них разное число дней: молча выкинуть
 * 29–31 января ради равенства с февралём — это потерять данные, о которых
 * пользователь не просил.
 */
export function comparableRanges(
  a: DayRange,
  b: DayRange,
  maxDate: string,
  align: boolean
): { a: DayRange; b: DayRange } {
  if (!a.from || !a.to || !b.from || !b.to) return { a, b };
  const clamp = (r: DayRange): DayRange =>
    maxDate && maxDate < r.to && maxDate >= r.from ? { from: r.from, to: maxDate } : r;
  const ca = clamp(a);
  const cb = clamp(b);
  if (!align) return { a: ca, b: cb };
  // Период, который не дотянул до своего конца, — это текущий, ещё идущий.
  const partial = ca.to !== a.to || cb.to !== b.to;
  if (!partial) return { a: ca, b: cb };
  const n = Math.min(spanDays(ca.from, ca.to), spanDays(cb.from, cb.to));
  if (n <= 0) return { a: ca, b: cb };
  return {
    a: { from: ca.from, to: endAfterDays(ca.from, n) },
    b: { from: cb.from, to: endAfterDays(cb.from, n) },
  };
}

const ROMAN_QUARTER = ["I", "II", "III", "IV"];

/** Номер календарного квартала месяца «YYYY-MM»: 1…4. */
export function quarterOf(ym: string): number {
  return Math.floor((Number(ym.slice(5, 7)) - 1) / 3) + 1;
}

/**
 * Календарный квартал целиком — с первого числа первого месяца по последнее
 * третьего. Как и «Год» рядом в фильтре, квартал календарный: кнопки периода
 * говорят о календаре, а свой отсчёт живёт под «Отчётным месяцем».
 */
export function quarterRange(ym: string): DayRange {
  const y = Number(ym.slice(0, 4));
  const q = quarterOf(ym);
  const first = (q - 1) * 3 + 1;
  const lastDay = new Date(y, first + 2, 0).getDate();
  return {
    from: `${y}-${String(first).padStart(2, "0")}-01`,
    to: `${y}-${String(first + 2).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
  };
}

/** «III кв. 2026». */
export function quarterLabel(ym: string): string {
  return `${ROMAN_QUARTER[quarterOf(ym) - 1]} кв. ${ym.slice(0, 4)}`;
}
