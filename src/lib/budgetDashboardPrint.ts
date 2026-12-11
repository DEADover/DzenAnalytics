/**
 * Раскладка PDF «Годового отчёта» бюджета (issue #165).
 *
 * Формы:
 *   • `month` — к прошлому месяцу: план|факт месяца, рост к месяцу;
 *   • `year`  — к прошлому году / YTD: факт|план с начала года, отклонение,
 *               рост к году;
 *   • `both`  — сначала month, затем year в одном файле.
 *
 * План и факт на одном листе — ДВЕ КОЛОНКИ с одним и тем же набором строк
 * (одна пагинация), а не две диаграммы друг под другом с разрывом списка.
 */

import {
  atMonth,
  filterDashboardRows,
  growth,
  prevMonth,
  variance,
  ytd,
  type DashboardRow,
} from "./budgetDashboard";
import { paginateGroups, rowsPerPage, SHEET_PORTRAIT } from "./budgetPrint";

/** Какую форму PDF выгружаем. */
export type BudgetPdfForm = "month" | "year" | "both";

export type PrintMeasure =
  | "plan-month"
  | "fact-month"
  | "plan-ytd"
  | "fact-ytd"
  | "variance-month"
  | "variance-ytd"
  | "growth-month"
  | "growth-year";

export interface PrintColumnSpec {
  measure: PrintMeasure;
  title: string;
  /** Диаграмма про план: разделу без планов её нет. */
  needsPlan?: boolean;
  percent?: boolean;
  bySign?: boolean;
}

/**
 * Один разворот: либо пара колонок (план|факт), либо одна колонка
 * (отклонение / рост).
 */
export interface PrintSpreadSpec {
  /** Ключ для React и тестов. */
  id: string;
  title: string;
  /** `pair` — две колонки рядом; `single` — на всю ширину. */
  layout: "pair" | "single";
  columns: PrintColumnSpec[];
  /** К какой форме относится разворот. */
  form: "month" | "year";
}

const PCT_CAP = 1;

/** Развороты выбранной формы (порядок = порядок листов после титула). */
export function dashboardPrintSpreads(form: BudgetPdfForm): PrintSpreadSpec[] {
  const month: PrintSpreadSpec[] = [
    {
      id: "plan-fact-month",
      title: "План и факт за месяц",
      layout: "pair",
      form: "month",
      // План слева, факт справа — как просили в #165 для сравнения.
      columns: [
        { measure: "plan-month", title: "План — месяц", needsPlan: true },
        { measure: "fact-month", title: "Факт — месяц" },
      ],
    },
    {
      id: "variance-month",
      title: "Отклонение от плана — месяц",
      layout: "single",
      form: "month",
      columns: [
        {
          measure: "variance-month",
          title: "Отклонение от плана — месяц",
          needsPlan: true,
          bySign: true,
        },
      ],
    },
    {
      id: "growth-month",
      title: "Рост к прошлому месяцу",
      layout: "single",
      form: "month",
      columns: [
        {
          measure: "growth-month",
          title: "Рост к прошлому месяцу",
          percent: true,
          bySign: true,
        },
      ],
    },
  ];

  const year: PrintSpreadSpec[] = [
    {
      id: "plan-fact-ytd",
      title: "С начала года: план и факт",
      layout: "pair",
      form: "year",
      // #165: факт рядом с планом (факт | план).
      columns: [
        { measure: "fact-ytd", title: "Факт — с начала года" },
        { measure: "plan-ytd", title: "План — с начала года", needsPlan: true },
      ],
    },
    {
      id: "variance-ytd",
      title: "Отклонение от плана — с начала года",
      layout: "single",
      form: "year",
      columns: [
        {
          measure: "variance-ytd",
          title: "Отклонение от плана — с начала года",
          needsPlan: true,
          bySign: true,
        },
      ],
    },
    {
      id: "growth-year",
      title: "Рост к прошлому году",
      layout: "single",
      form: "year",
      columns: [
        {
          measure: "growth-year",
          title: "Рост к прошлому году",
          percent: true,
          bySign: true,
        },
      ],
    },
  ];

  if (form === "month") return month;
  if (form === "year") return year;
  return [...month, ...year];
}

/** Значение меры по строке дашборда. */
export function pickPrintMeasure(
  measure: PrintMeasure,
  row: DashboardRow,
  monthIndex: number
): number | null {
  const m = monthIndex;
  switch (measure) {
    case "plan-month":
      return atMonth(row.planByMonth, m);
    case "fact-month":
      return atMonth(row.factByMonth, m);
    case "plan-ytd":
      return ytd(row.planByMonth, m);
    case "fact-ytd":
      return ytd(row.factByMonth, m);
    case "variance-month":
      return variance(atMonth(row.factByMonth, m), atMonth(row.planByMonth, m), row.kind);
    case "variance-ytd":
      return variance(ytd(row.factByMonth, m), ytd(row.planByMonth, m), row.kind);
    case "growth-month":
      return growth(
        atMonth(row.factByMonth, m),
        prevMonth(row.factByMonth, row.prevFactByMonth, m)
      );
    case "growth-year":
      return growth(ytd(row.factByMonth, m), ytd(row.prevFactByMonth, m));
  }
}

export { PCT_CAP };

/** Ключ строки для сверки колонок на одной странице. */
export function dashboardRowKey(row: DashboardRow): string {
  return `${row.kind}\u0000${row.category}\u0000${row.subcategory ?? ""}`;
}

/**
 * Сколько строк влезает на книжный лист при данной раскладке.
 *
 * Пара колонок рядом = один «ряд» диаграмм по высоте → `rowsPerPage(1)`.
 * Раньше две диаграммы шли друг под другом (`rowsPerPage(2)`), и список
 * резался сильнее — отсюда «разрыв посередине» (#165).
 */
export function printRowsPerPage(layout: "pair" | "single"): number {
  return rowsPerPage(layout === "pair" ? 1 : 1, SHEET_PORTRAIT);
}

/**
 * Разбить статьи разворота на страницы: одни и те же строки для всех колонок.
 */
export function paginateSpreadRows(
  rows: DashboardRow[],
  layout: "pair" | "single"
): DashboardRow[][] {
  return paginateGroups(
    rows,
    printRowsPerPage(layout),
    (r) => r.subcategory !== null
  );
}

/**
 * Оставить статьи с планом или фактом на горизонте разворота.
 *
 * Не смотрим на величину отклонения/роста: план = факт → отклонение 0
 * остаётся на листе; при «Показывать» нулевые план и факт тоже остаются
 * (#167).
 */
export function aliveRowsForSpread(
  rows: DashboardRow[],
  columns: PrintColumnSpec[],
  monthIndex: number,
  hasPlan: boolean,
  /** Горизонт разворота: month / year → month / ytd. */
  form: "month" | "year" = "month",
  hideEmpty = false
): DashboardRow[] {
  const cols = columns.filter((c) => !c.needsPlan || hasPlan);
  if (cols.length === 0) return [];
  const horizon = form === "month" ? "month" : "ytd";
  // hideEmpty=false — все строки, включая нули; иначе режем по периоду блока.
  return filterDashboardRows(rows, monthIndex, hideEmpty, horizon);
}

/** Колонки разворота с учётом «есть ли план у раздела». */
export function visibleColumns(
  spread: PrintSpreadSpec,
  hasPlan: boolean
): PrintColumnSpec[] {
  return spread.columns.filter((c) => !c.needsPlan || hasPlan);
}

/**
 * Страницы одного разворота × раздела: на каждой — одинаковые row-keys
 * для всех колонок (контракт #165).
 */
export function spreadPages(
  rows: DashboardRow[],
  spread: PrintSpreadSpec,
  monthIndex: number,
  hasPlan: boolean,
  /** «Статьи без операций = Скрывать» — по горизонту этого разворота (#167). */
  hideEmpty = false
): { columns: PrintColumnSpec[]; rows: DashboardRow[] }[] {
  const columns = visibleColumns(spread, hasPlan);
  if (columns.length === 0) return [];
  const alive = aliveRowsForSpread(
    rows,
    columns,
    monthIndex,
    hasPlan,
    spread.form,
    hideEmpty
  );
  if (alive.length === 0) return [];
  // Если из пары осталась одна колонка (нет плана) — рисуем single.
  const layout = columns.length >= 2 ? spread.layout : "single";
  return paginateSpreadRows(alive, layout).map((pageRows) => ({
    columns,
    rows: pageRows,
  }));
}
