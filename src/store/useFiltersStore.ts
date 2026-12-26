import { txAccountKey, txInKey, txOutKey } from "../lib/accountKey";
import { create } from "zustand";
import { useDisplayStore } from "./useDisplayStore";
import { useTagModeStore } from "./useTagModeStore";
import type { Transaction } from "../types";
import { currentPeriod, periodRange, quarterRange, shiftPeriod, toIsoDate } from "../lib/period";
import { payeeSearchText } from "../lib/format";
import { categoryFilter, categoryKeysOf, DEFAULT_TAG_MODE, isHashCategory, tagFilterKeysOf, type TagMode } from "../lib/operationTags";
import { NO_CATEGORY } from "../lib/zenmoneyMap";
import { debtSelection, matchesDebtSelection } from "../lib/debtFilter";
import { MEMBER_SHARED } from "../lib/zenUsers";
import { useReportPeriodStore } from "./useReportPeriodStore";
import { parseTextQuery, txQueryFields } from "../lib/textQuery";
import { emptyFilterValues, type FilterValues } from "./filterSnapshot";

/** Текущий отчётный месяц по действующему первому дню — не календарный. */
const currentYM = () => currentPeriod(useReportPeriodStore.getState().monthStartDay);

/**
 * «year» — КАЛЕНДАРНЫЙ год, который листается стрелками, а не «последние 12
 * месяцев»: «12m» — скользящее окно от сегодняшнего дня, и сравнивать по нему
 * год с годом нельзя. Якорь у обоих один — `monthYM`: у месяца берётся он сам,
 * у года — только его год. Так переключение «Месяц ↔ Год» оставляет человека
 * там же, где он был, а не бросает в текущую дату (issue #64).
 */
/**
 * «month» — КАЛЕНДАРНЫЙ месяц, с первого по последнее число.
 * «period» — ОТЧЁТНЫЙ месяц: тот же отрезок, что считают главная, бюджет и сам
 *   Дзен-мани, — с вашего первого дня месяца. Это значение по умолчанию.
 * «custom» — свои даты: то же, что «period», после того как границы поправили
 *   руками, поэтому в ряду кнопок оба состояния светятся как «Период».
 */
export type DatePreset =
  | "all"
  | "ytd"
  | "12m"
  | "6m"
  | "3m"
  | "30d"
  | "month"
  | "period"
  | "quarter"
  | "year"
  | "custom";

/**
 * Sentinel for the multi-select filters (accounts / categories / currencies).
 *
 * The set's meaning:
 *   • empty set          → ALL included (the default; forward-compatible, so a
 *     newly-synced account isn't accidentally hidden);
 *   • `{ FILTER_NONE }`  → NONE included (explicit «снять все» — show nothing);
 *   • any other subset   → only those values.
 *
 * Never collides with a real account/category/currency.
 */
export const FILTER_NONE = "\u0000__none__";

/**
 * Скользящие окна — ровно столько дней, включая последний: «30 дней» это
 * тридцать дней, а не тридцать один. Месяцы здесь не календарные, а по 30
 * дней (год — 365): окна нужны, чтобы сравнивать отрезки между собой, и
 * в феврале с мартом они должны быть одной длины.
 */
export const WINDOW_DAYS: Partial<Record<DatePreset, number>> = {
  "30d": 30,
  "3m": 90,
  "6m": 180,
  "12m": 365,
};

/** Пресет — скользящее окно («30 дней», «90 дней»…). */
export function isWindowPreset(p: DatePreset): boolean {
  return WINDOW_DAYS[p] !== undefined;
}

export function normalizeWindowShift(preset: DatePreset, shift = 0): number {
  return isWindowPreset(preset) && Number.isInteger(shift) ? Math.min(0, shift) : 0;
}

/** Множественные фильтры — те, что живут набором значений. */
export type SetFilter = "accounts" | "categories" | "currencies" | "users";

interface FiltersState extends FilterValues {
  /** Настройка отображения для режима вторых категорий, вне снимка пресета. */
  separateHashCategories: boolean;
  preset: DatePreset;
  /**
   * Сдвиг скользящего окна стрелками, в окнах: 0 — последние N дней, −1 —
   * N дней перед ними. Кнопка окна при этом остаётся выбранной. Любой
   * другой выбор периода сдвиг обнуляет.
   */
  windowShift: number;
  from: string | null;
  to: string | null;
  monthYM: string | null;
  /** Позволяет локальному периоду применить повторно выбранный сохранённый диапазон. */
  periodRevision: number;

  setPreset: (p: DatePreset) => void;
  /**
   * Задать период ЦЕЛИКОМ — все четыре поля разом.
   *
   * Нужно там, где период воспроизводится по сохранённому снимку: сохранённые
   * фильтры и палитра команд. Поштучные сеттеры для этого не годятся —
   * `setPreset` не трогает `from`/`to`, а `setRange` принудительно ставит
   * «Свои даты», так что применённый вид не совпадал сам с собой.
   */
  setPeriod: (p: {
    preset: DatePreset;
    from: string | null;
    to: string | null;
    monthYM: string | null;
    windowShift?: number;
  }) => void;
  setRange: (from: string | null, to: string | null) => void;
  /**
   * Каким месяцем человек пользуется — отчётным или календарным. Помним, даже
   * когда выбран другой период: иначе кнопка после «30 дней» забывала, что её
   * просили считать календарные месяцы, и возвращаться приходилось через меню.
   */
  setMonth: (ym: string) => void;
  /** Отчётный месяц целиком — кнопка «Период» в чистом виде. */
  setPeriodMonth: (ym: string) => void;
  /** Календарный квартал, в который попадает месяц «YYYY-MM». */
  setQuarter: (monthYM: string) => void;
  setYear: (year: number) => void;
  /** Шагнуть на соседний период — единица берётся из пресета: месяц или год. */
  stepPeriod: (delta: number, fallbackMaxYM: string) => void;
  toggleSet: (kind: SetFilter, value: string) => void;
  /** Replace a multi-select set outright (used by «Выбрать все» / «Снять все»
   *  and the smart toggle that knows the full option list). */
  setSet: (kind: SetFilter, values: Set<string>) => void;
  setTagFilter: (tags: Set<string>, mode: TagMode) => void;
  resetSet: (kind: SetFilter) => void;
  setSearch: (s: string) => void;
  setExcludeTransfers: (v: boolean) => void;
  setAmountRange: (min: number | null, max: number | null) => void;
  toggleType: (kind: string) => void;
  setOnlyUncategorized: (v: boolean) => void;
  setHideZero: (v: boolean) => void;
  setOnlyWithComment: (v: boolean) => void;
  setOnlyWithoutComment: (v: boolean) => void;
  setOnlyNew: (v: boolean) => void;
  resetToCurrentPeriod: (startDay: number) => void;
  /**
   * Первый день отчётного месяца сменился — пришёл из Дзен-мани после запуска
   * или его поменяли в настройках. «Текущий месяц» в фильтре переносится на
   * новый отчётный период, но только если человек его не трогал: стоит
   * «Месяц» и ровно текущий период по прежнему дню. Пролистанный вручную
   * месяц и любые другие периоды остаются как были.
   */
  followStartDay: (prevDay: number, nextDay: number) => void;
  reset: () => void;
}

const initial = {
  // Default to the current period — most actions are about "what's
  // happening NOW", and 12-month view drowns the present. Отчётный, а не
  // календарный: так фильтр показывает тот же отрезок, что главная и бюджет.
  // Первый день приезжает позже (см. useReportPeriodStore), и период
  // пересчитывается в App.tsx, когда тот стор поднимется.
  preset: "period" as DatePreset,
  windowShift: 0,
  from: null,
  to: null,
  monthYM: currentPeriod(1) as string | null,
  ...emptyFilterValues(),
  periodRevision: 0,
};

const hashCategorySeparationEnabled = () =>
  useDisplayStore.getState().separateHashCategories && useTagModeStore.getState().mode === "categories";

export const useFiltersStore = create<FiltersState>((set, get) => ({
  ...initial,
  separateHashCategories: hashCategorySeparationEnabled(),
  // Пресет сам задаёт свой отрезок, поэтому произвольный диапазон при
  // переключении сбрасывается: иначе поля дат продолжали показывать даты
  // прошлого фильтра, хотя данные считались уже по пресету.
  setPreset: (preset) =>
    set(preset === "custom" ? { preset, windowShift: 0 } : { preset, from: null, to: null, windowShift: 0 }),
  setPeriod: ({ preset, from, to, monthYM, windowShift = 0 }) =>
    set((s) => ({
      preset, from, to, monthYM,
      windowShift: normalizeWindowShift(preset, windowShift),
      periodRevision: s.periodRevision + 1,
    })),
  setRange: (from, to) => set({ from, to, preset: "custom", windowShift: 0 }),
  // Выбранный вид месяца запоминается в настройках: это привычка человека, а
  // не часть периода. Запись на диск фильтру не важна — если она не удалась
  // (приватное окно, тест без базы), период всё равно должен примениться.
  setMonth: (monthYM) => {
    void useDisplayStore.getState().setMonthKind("month").catch(() => {});
    set({ preset: "month", monthYM, windowShift: 0 });
  },
  /** Отчётный месяц целиком — то же, что кнопка «Период» без правки дат. */
  setPeriodMonth: (monthYM) => {
    void useDisplayStore.getState().setMonthKind("period").catch(() => {});
    set({ preset: "period", monthYM, from: null, to: null, windowShift: 0 });
  },
  // Месяц якоря сохраняем: вернувшись потом в «Месяц», попадаешь в тот же
  // месяц выбранного года, а не в январь.
  // Якорь — любой месяц квартала: подпись и границы берутся у квартала, а
  // вернувшись в «Месяц», попадаешь в тот же месяц.
  setQuarter: (monthYM) => set({ preset: "quarter", monthYM, windowShift: 0 }),
  setYear: (year) =>
    set((s) => ({
      preset: "year",
      windowShift: 0,
      monthYM: `${year}-${(s.monthYM ?? currentYM()).slice(5, 7)}`,
    })),
  stepPeriod: (delta, fallbackMaxYM) => {
    const { preset, monthYM, from, windowShift } = get();
    // Окно листается окнами и остаётся выбранным: «90 дней» → предыдущие 90.
    // Вперёд — не дальше последних дней.
    if (isWindowPreset(preset)) {
      set({ windowShift: Math.min(0, windowShift + delta) });
      return;
    }
    const unit = preset === "year" ? 12 : preset === "quarter" ? 3 : 1;
    const anchored =
      preset === "month" || preset === "quarter" || preset === "year" || preset === "period";
    // После своего отрезка листаем от месяца его начала, а не от последней
    // операции: иначе с отрезка в августе стрелка уводила куда-нибудь в июнь.
    const cur =
      anchored && monthYM ? monthYM : preset === "custom" && from ? from.slice(0, 7) : fallbackMaxYM;
    // Шаг сохраняет единицу: годы листаются годами, отчётные месяцы —
    // отчётными, календарные — календарными.
    // Не из названия (окно, «Всё», свой отрезок) — в тот вид месяца, что
    // выбран у кнопки: раньше всегда включался календарный, а кнопка
    // оставалась подписана «Отчётный месяц».
    const kind = useDisplayStore.getState().monthKind === "month" ? "month" : "period";
    const next: DatePreset =
      preset === "year" || preset === "quarter" || preset === "period" || preset === "month"
        ? preset
        : kind;
    set({
      preset: next,
      monthYM: shiftPeriod(cur, delta * unit),
      ...(next === "period" ? { from: null, to: null } : null),
    });
  },
  toggleSet: (kind, value) => {
    const next = new Set(get()[kind]);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    get().setSet(kind, next);
  },
  setSet: (kind, values) =>
    set((s) => {
      if (kind !== "categories") return { [kind]: new Set(values) };
      const separate = s.separateHashCategories && values.size > 0 && !values.has(FILTER_NONE) && ![...values].some(isHashCategory);
      return {
        categories: new Set(values),
        categoryFilterScope: separate ? "withoutHashCategories" : "all",
      };
    }),
  setTagFilter: (tags, mode) =>
    set((s) => ({
      tags: new Set(tags),
      tagFilterMode: tags.size ? mode : null,
      includePrimaryHashCategories: tags.size > 0 && mode === "categories" &&
        (s.separateHashCategories || s.includePrimaryHashCategories),
    })),
  resetSet: (kind) => get().setSet(kind, new Set()),
  setSearch: (search) => set({ search }),
  setExcludeTransfers: (excludeTransfers) => set({ excludeTransfers }),
  setAmountRange: (minAmount, maxAmount) => set({ minAmount, maxAmount }),
  toggleType: (kind) =>
    set((s) => {
      const next = new Set(s.types);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return { types: next };
    }),
  setOnlyUncategorized: (onlyUncategorized) => set({ onlyUncategorized }),
  setHideZero: (hideZero) => set({ hideZero }),
  setOnlyWithComment: (onlyWithComment) =>
    set(onlyWithComment ? { onlyWithComment, onlyWithoutComment: false } : { onlyWithComment }),
  setOnlyWithoutComment: (onlyWithoutComment) =>
    set(onlyWithoutComment ? { onlyWithoutComment, onlyWithComment: false } : { onlyWithoutComment }),
  setOnlyNew: (onlyNew) => set({ onlyNew }),
  // Текущий период — того вида, который человек выбрал последним: выбрав
  // календарный месяц, он и после перезагрузки должен увидеть календарный, а
  // не отчётный.
  resetToCurrentPeriod: (startDay) => {
    const calendar = useDisplayStore.getState().monthKind === "month";
    set({
      preset: calendar ? "month" : "period",
      monthYM: currentPeriod(calendar ? 1 : startDay),
      from: null,
      to: null,
      windowShift: 0,
    });
  },
  followStartDay: (prevDay, nextDay) => {
    if (prevDay === nextDay) return;
    const { preset, monthYM } = get();
    // Календарный месяц за днём не следует — он на то и календарный.
    if (preset !== "period" || monthYM !== currentPeriod(prevDay)) return;
    set({ monthYM: currentPeriod(nextDay) });
  },
  reset: () =>
    set((s) => ({
      ...initial,
      ...emptyFilterValues(),
      monthYM: currentYM(),
      periodRevision: s.periodRevision + 1,
    })),
}));

// Применение фильтров зависит от этой настройки на всех страницах, включая
// те, где панель свёрнута. Сброс и загрузка пресетов настройку не меняют.
function syncHashCategorySeparation() {
  const separateHashCategories = hashCategorySeparationEnabled();
  if (useFiltersStore.getState().separateHashCategories !== separateHashCategories) {
    useFiltersStore.setState({ separateHashCategories });
  }
}
useDisplayStore.subscribe(syncHashCategorySeparation);
useTagModeStore.subscribe(syncHashCategorySeparation);

export function usesHiddenCategories(state: Pick<FiltersState, "categories" | "categoryFilterScope" | "separateHashCategories">): boolean {
  return state.separateHashCategories && state.categoryFilterScope === "all" &&
    state.categories.size > 0 && !state.categories.has(FILTER_NONE);
}

export function presetToRange(
  preset: DatePreset,
  maxDate: string | null,
  monthYM?: string | null,
  monthStartDay: number = 1,
  /** Сдвиг скользящего окна в окнах (`FiltersState.windowShift`). */
  windowShift: number = 0
): { from: string | null; to: string | null } {
  if (preset === "all" || preset === "custom") return { from: null, to: null };
  if (preset === "month") {
    // КАЛЕНДАРНЫЙ месяц: с первого числа по последнее, чей бы ни был отчётный
    // день. Отчётный отрезок живёт под своим пресетом «period».
    if (!monthYM) return { from: null, to: null };
    return periodRange(monthYM, 1);
  }
  if (preset === "period") {
    if (!monthYM) return { from: null, to: null };
    return periodRange(monthYM, monthStartDay);
  }
  if (preset === "quarter") {
    // Квартал — календарный, как и «Год» рядом (#109).
    if (!monthYM) return { from: null, to: null };
    return quarterRange(monthYM);
  }
  if (preset === "year") {
    // Год — КАЛЕНДАРНЫЙ, с 1 января по 31 декабря, как и «Месяц» рядом: кнопки
    // фильтра говорят о календаре, а свой отсчёт живёт под кнопкой «Период».
    const y = (monthYM ?? "").slice(0, 4);
    if (!y) return { from: null, to: null };
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }
  // Отсчёт — от последней операции, без неё — от сегодняшнего дня по местному
  // календарю: `toISOString()` от «сейчас» ночью по Москве давал вчера.
  const anchor = (maxDate || toIsoDate(new Date())).slice(0, 10);
  if (preset === "ytd") return { from: `${anchor.slice(0, 4)}-01-01`, to: anchor };
  const days = WINDOW_DAYS[preset];
  if (!days) return { from: null, to: null };
  const to = shiftIsoDay(anchor, windowShift * days);
  return { from: shiftIsoDay(to, -(days - 1)), to };
}

/** Дата «ГГГГ-ММ-ДД» плюс `days` дней — в UTC, без часовых поясов. */
function shiftIsoDay(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Относится ли операция к выбранным счетам — то же правило, что у общего
 * фильтра: у перевода — любой стороной (issue #41), долговой счёт — целиком или
 * по выбранному человеку. Вынесено, чтобы им же суживать список категорий в
 * фильтре: разойдись правила, в списке оставались бы категории, операций
 * которых фильтр не покажет.
 */
export function onPickedAccounts(
  t: Transaction,
  accounts: ReadonlySet<string>,
  debtPicks: ReturnType<typeof debtSelection> = debtSelection(accounts as Set<string>)
): boolean {
  return (
    accounts.has(txAccountKey(t)) ||
    (t.kind === "transfer" && (accounts.has(txOutKey(t)) || accounts.has(txInKey(t)))) ||
    // Долговой счёт можно отобрать не целиком, а по конкретному человеку:
    // в Дзен-мани все долги лежат на одном счёте, и «все долги сразу» —
    // редко то, что нужно.
    matchesDebtSelection(t, debtPicks)
  );
}

/**
 * Фильтры оставили не все операции — что угодно, кроме периода.
 *
 * Нужно страницам, где период выбирают на месте: с таким фактом нельзя
 * сравнивать то, что считается по всем счетам и статьям, — например, план
 * бюджета.
 */
export function isNarrowed(
  f: Pick<
    FiltersState,
    | "accounts"
    | "categories"
    | "currencies"
    | "tags"
    | "users"
    | "types"
    | "search"
    | "minAmount"
    | "maxAmount"
    | "onlyUncategorized"
    | "onlyWithComment"
    | "onlyWithoutComment"
    | "onlyNew"
  >
): boolean {
  return (
    f.accounts.size > 0 ||
    f.categories.size > 0 ||
    f.currencies.size > 0 ||
    f.tags.size > 0 ||
    f.users.size > 0 ||
    f.types.size > 0 ||
    f.search.trim().length > 0 ||
    f.minAmount != null ||
    f.maxAmount != null ||
    f.onlyUncategorized ||
    f.onlyWithComment ||
    f.onlyWithoutComment ||
    f.onlyNew
  );
}

/**
 * Compute the date window for the current filter state.
 *
 * Pass `monthStartDay` when the caller respects the user's reporting
 * period setting (most analytics pages do). Default `1` keeps the old
 * calendar-month behaviour for callers that haven't been updated yet.
 */
export function filterDateRange(
  txs: readonly Transaction[],
  state: FiltersState,
  monthStartDay: number,
  maxDate?: string
) {
  if (state.preset === "custom") return { from: state.from, to: state.to };
  const anchor = maxDate ?? txs.reduce((m, t) => (t.date > m ? t.date : m), "");
  return presetToRange(state.preset, anchor, state.monthYM, monthStartDay, state.windowShift ?? 0);
}

export function applyFilters(
  txs: Transaction[],
  state: FiltersState,
  monthStartDay: number = 1,
  opts: {
    /**
     * От какой даты отсчитывать скользящие периоды («30 дней», «12 мес», «С
     * начала года»). По умолчанию — от последней операции в `txs`. Кто
     * фильтрует не ленту целиком, а её часть (удалённые операции), передаёт
     * последнюю дату ВСЕХ операций: иначе «30 дней» на этой странице
     * значили бы другие тридцать дней, чем на соседних.
     */
    maxDate?: string;
  } = {}
): Transaction[] {
  const range = filterDateRange(txs, state, monthStartDay, opts.maxDate);
  // Раскладка не важна: «ghjl» находит «Продукты», «ё» равна «е». Поле
  // понимает и условия: «-слово», «комм:нет», «сумма:>5000» (см. `lib/textQuery`).
  const search = parseTextQuery(state.search);
  // Пары «долговой счёт → контрагент» разбираем один раз на прогон, а не на
  // каждую операцию.
  const debtPicks = debtSelection(state.accounts);
  // Полный список категорий — чтобы понять, какие СНЯТЫ, а не только какие
  // отмечены. Считаем один раз на прогон.
  const { categories, categoryFilterScope } = state;
  // Снятые категории вычисляются из списка, доступного при сохранении выбора.
  // В старых пресетах тег мог быть снят и поэтому отсутствовать в снимке.
  const separateCategoriesForMatching = categoryFilterScope === "withoutHashCategories";
  const byCategory = categories.size && !categories.has(FILTER_NONE)
    ? categoryFilter(categories, txs.flatMap((t) => {
        const keys = t.category ? categoryKeysOf(t) : [];
        return separateCategoriesForMatching ? keys.filter((key) => !isHashCategory(key)) : keys;
      }))
    : null;
  const tagMode = state.tagFilterMode ?? DEFAULT_TAG_MODE;
  return txs.filter((t) => {
    // «Без переводов» прячет только настоящие переводы между своими счетами.
    // Долговые операции тоже kind=transfer, но это не перевод — оставляем их.
    if (state.excludeTransfers && t.kind === "transfer" && t.category !== "Долг")
      return false;
    if (range.from && t.date < range.from) return false;
    if (range.to && t.date > range.to) return false;
    // Empty set = all; `{FILTER_NONE}` = none; otherwise a subset.
    // For a TRANSFER `t.account` is only the SOURCE leg, so filtering by the
    // destination account used to hide the transfer entirely — a transfer
    // to/from the picked account must show up (issue #41). Single-leg ops keep
    // matching on `account` alone.
    if (state.accounts.size) {
      if (state.accounts.has(FILTER_NONE)) return false;
      if (!onPickedAccounts(t, state.accounts, debtPicks)) return false;
    }
    // The category filter holds leaf keys equal to `categoryFull`: a bare
    // category «Еда» (a transaction tagged with just the parent) or a full
    // «Еда / Кафе». Matching is STRICTLY by the full name — category and
    // sub-category are distinct in Zenmoney, so selecting a sub never pulls in
    // the parent's bare transactions, and vice-versa.
    //
    // ВТОРЫЕ КАТЕГОРИИ ТОЖЕ СЧИТАЮТСЯ (#69). «Отпуск», поставленный второй,
    // находит операцию так же, как в мобильном приложении Дзен-мани. Суммы по
    // категориям это не задваивает: там операция по-прежнему идёт под основной.
    // Снятая галочка убирает операцию, отмеченная — находит; какое из двух
    // действий сделал человек, решает `categoryFilter` (см. там).
    if (categories.has(FILTER_NONE) || (byCategory && !byCategory(t))) return false;
    if (state.currencies.size && (state.currencies.has(FILTER_NONE) || !state.currencies.has(t.currency)))
      return false;
    if (state.tags.size && !tagFilterKeysOf(t, tagMode, state.includePrimaryHashCategories).some((tag) => state.tags.has(tag))) return false;
    // Чьи операции. Операция на общем счёте не принадлежит никому — у неё
    // свой пункт «Общие»; операции из CSV пометки не имеют вовсе и попадают
    // туда же, других сведений о них нет.
    if (state.users.size) {
      if (state.users.has(FILTER_NONE)) return false;
      const key = t.member == null ? MEMBER_SHARED : String(t.member);
      if (!state.users.has(key)) return false;
    }
    if (!search.empty) {
      // Вторые категории — тоже: «Отпуск» ищется, даже если он всегда второй (#69).
      const hay = `${payeeSearchText(t)} ${t.comment} ${t.categoryFull} ${(t.extraCategories ?? []).join(" ")}`;
      if (!search.test(hay, t.comment, txQueryFields(t))) return false;
    }
    // ── «Дополнительно» ──
    if (state.minAmount != null || state.maxAmount != null) {
      const amt = Math.abs(t.amountBase);
      if (state.minAmount != null && amt < state.minAmount) return false;
      if (state.maxAmount != null && amt > state.maxAmount) return false;
    }
    if (state.types.size) {
      // «Расходы» показывают траты ВМЕСТЕ с возвратами — так считает весь
      // сервис: возврат гасит трату, и расход без возвратов не сошёлся бы ни с
      // категориями, ни с бюджетом. А «Возвраты» — выбор поуже: только они.
      // Возврат было нечем отобрать вовсе, хотя в ленте он помечен своей
      // стрелкой: увидеть можно, а собрать вместе — нет.
      const ok =
        state.types.has(t.kind) ||
        (t.kind === "refund" && state.types.has("expense"));
      if (!ok) return false;
    }
    if (state.onlyUncategorized && t.category && t.category !== NO_CATEGORY)
      return false;
    if (state.hideZero && t.amountBase === 0) return false;
    if (state.onlyWithComment && !(t.comment && t.comment.trim())) return false;
    if (state.onlyWithoutComment && t.comment && t.comment.trim()) return false;
    if (state.onlyNew && !t.unseen) return false;
    return true;
  });
}
