import { create } from "zustand";
import * as db from "../lib/db";
import type { ForecastBasis } from "../lib/budgetForecast";
import type { BudgetRowOrder } from "../lib/budgets";

/**
 * Настройки бюджета — свои, а не общие «Разрезы данных».
 *
 * Бюджет читает операции напрямую и разрезами не управляется намеренно:
 * разрезы — глобальный инструмент аналитики, и менять ими план с фактом было бы
 * неожиданно. Здесь же фильтр счетов — часть самого бюджета: это его периметр.
 */
/** Три вида раздела: месяц, годовой свод и сводка по году. */
export type BudgetView = "month" | "year" | "dashboard";

export type BudgetYearTotalPlace = "start" | "end";

export interface BudgetSettings {
  /** Счета в бюджете. Пустой список = все (соглашение фильтров сервиса). */
  accounts: string[];
  /** У хэштегов и вторых категорий разные ключи и независимый выбор. */
  hashtags: string[];
  categoryTags: string[];
  /** Считать переводы, пересекающие границу периметра. */
  perimeterTransfers: boolean;
  /** С какого вида открывать раздел. */
  defaultView: BudgetView;
  /** Порядок статей в списках и в выгрузках. */
  rowOrder: BudgetRowOrder;
  /** Скрывать пустые статьи. В годовом своде учитываем план, факт и назначенные операции. */
  hideEmptyRows: boolean;
  /**
   * Все категории в месячном виде — и без плана, и без операций: им сразу
   * можно задать план, не ища через «+». По умолчанию выключено — в списке
   * только то, что запланировано или двигалось.
   */
  allCategories: boolean;
  /** Где в годовом своде колонка «За год»: сразу за статьёй (и закреплена на
   *  широком экране) или после декабря, как в таблицах. */
  yearTotalPlace: BudgetYearTotalPlace;
  /** Закреплять «За год» на широком экране: в начале — у левого края, в
   *  конце — у правого; месяцы листаются под ней. */
  yearTotalPinned: boolean;
  /** Окно прогноза по умолчанию в окне «Заполнить по среднему». */
  forecastMonths: number;
  forecastBasis: ForecastBasis;
  /**
   * Прогноз до конца месяца на графиках (бюджет, «Сравнение»): остаток плана
   * ровно по оставшимся дням, как «План на день» в Дзен-мани. Выключено —
   * только назначенные операции ступеньками в свои дни.
   */
  smearPlan: boolean;
  /**
   * Считать в бюджете и счета вне баланса — как будто они в балансе: их траты
   * и поступления идут в факт, переводы между ними и остальными счетами —
   * внутренние. По умолчанию выключено: так считает сам Дзен-мани (периметр
   * «Планов» — счета в балансе). Только для бюджета; остальные итоги решает
   * «Счета вне баланса» в Расчётах.
   */
  includeOffBalance: boolean;
}

export const DEFAULT_BUDGET_SETTINGS: BudgetSettings = {
  accounts: [],
  hashtags: [],
  categoryTags: [],
  perimeterTransfers: false,
  defaultView: "month",
  rowOrder: "alpha",
  hideEmptyRows: true,
  allCategories: false,
  yearTotalPlace: "start",
  yearTotalPinned: true,
  forecastMonths: 3,
  forecastBasis: "average",
  smearPlan: true,
  includeOffBalance: false,
};

const KEY = "budgetSettings";

// Настройки лежат одним объектом. Каждая правка должна прочитать результат
// предыдущей записи, даже если пользователь уже меняет соседний фильтр.
let pending = Promise.resolve();
function inOrder(action: () => Promise<void>): Promise<void> {
  const result = pending.then(action);
  pending = result.catch(() => {}); // Ошибка видна вызывающему и не блокирует следующие записи.
  return result;
}

interface State extends BudgetSettings {
  loaded: boolean;
  hydrate: () => Promise<void>;
  update: (patch: Partial<BudgetSettings>) => Promise<void>;
}

export const useBudgetSettingsStore = create<State>((set, get) => ({
  ...DEFAULT_BUDGET_SETTINGS,
  loaded: false,

  hydrate: () => inOrder(async () => {
    const stored = await db.loadJSON<Partial<BudgetSettings>>(KEY);
    // Раскладываем поверх значений по умолчанию: настройка, добавленная позже,
    // не должна оказаться undefined у тех, кто сохранился до неё.
    set({ ...DEFAULT_BUDGET_SETTINGS, ...(stored ?? {}), loaded: true });
  }),

  update: (patch) => inOrder(async () => {
    const next = { ...pick(get()), ...patch };
    await db.saveJSON(KEY, next);
    set(next);
  }),
}));

/** Только сохраняемые поля — `loaded` и методы на диск не едут. */
function pick(s: BudgetSettings): BudgetSettings {
  return {
    accounts: s.accounts,
    hashtags: s.hashtags,
    categoryTags: s.categoryTags,
    perimeterTransfers: s.perimeterTransfers,
    defaultView: s.defaultView,
    rowOrder: s.rowOrder,
    hideEmptyRows: s.hideEmptyRows,
    allCategories: s.allCategories,
    yearTotalPlace: s.yearTotalPlace,
    yearTotalPinned: s.yearTotalPinned,
    forecastMonths: s.forecastMonths,
    forecastBasis: s.forecastBasis,
    smearPlan: s.smearPlan,
    includeOffBalance: s.includeOffBalance,
  };
}
