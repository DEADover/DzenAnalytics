/**
 * Модель годового дашборда бюджета — то, из чего собирается лист Excel с
 * диаграммами.
 *
 * Считается отдельно от выгрузки и без единой ссылки на формат файла: сначала
 * ответы («сколько потратили, сколько собирались, сколько было год назад»),
 * потом уже ячейки и столбики. Так цифры на диаграмме можно проверить тестом,
 * а не глазами в Excel.
 *
 * Отдаёт данные ПО ВСЕМ ДВЕНАДЦАТИ МЕСЯЦАМ, а не только по выбранному: на
 * дашборде месяц выбирается прямо в Excel, и показатели считаются формулами по
 * этому сырью. Без него выпадашка переключала бы подпись, а цифры оставались бы
 * прежними.
 *
 * Два горизонта, как в управленческих отчётах: ВЫБРАННЫЙ МЕСЯЦ и С НАЧАЛА ГОДА
 * (январь → выбранный включительно). Прошлый год берётся ТЕМ ЖЕ отрезком:
 * сравнивать три прожитых месяца с двенадцатью прошлогодними бессмысленно.
 */

import type { BudgetKind } from "./budgets";
import {
  hasTransfers,
  yearDiff,
  type BudgetYearReport,
  type YearGroup,
  type YearSection,
} from "./budgetYear";

const MONTHS = 12;

export interface DashboardRow {
  /** Направление статьи: у дохода «больше плана» — это хорошо, у расхода наоборот. */
  kind: BudgetKind;
  category: string;
  /** null = строка самой категории (со всеми её подкатегориями внутри). */
  subcategory: string | null;
  /**
   * Подпись на диаграмме. У подкатегории она полная («Еда · Кафе»): на оси
   * диаграммы нет отступов и родителя рядом не видно, а «Кафе» само по себе не
   * отвечает на вопрос «чьё».
   */
  label: string;
  /** Двенадцать месяцев факта, январь → декабрь. */
  factByMonth: number[];
  planByMonth: number[];
  /** Двенадцать месяцев прошлого года; нули, если статьи тогда не было. */
  prevFactByMonth: number[];
}

/** Раздел дашборда — свой лист в PDF и своя вкладка на экране. */
export type DashboardSectionKey = "expense" | "income" | "transfer";

export interface DashboardSection {
  key: DashboardSectionKey;
  title: string;
  rows: DashboardRow[];
}

/** Свод раздела (расходы или доходы) по двенадцати месяцам. */
export interface DashboardTotals {
  factByMonth: number[];
  planByMonth: number[];
  /** Факт вместе с переводами — «сколько прошло по счетам». */
  factAllByMonth: number[];
  prevFactByMonth: number[];
  /** Прошлый год тем же счётом — чистый и с переводами. */
  prevFactAllByMonth: number[];
  /** В разделе есть переводы: строку «включая переводы» показывать есть смысл. */
  hasTransfers: boolean;
}

export interface BudgetDashboard {
  year: number;
  /** «YYYY-MM» месяца, выбранного при выгрузке, — начальное значение выпадашки. */
  month: string;
  monthIndex: number;
  expense: DashboardTotals;
  income: DashboardTotals;
  /**
   * Все статьи расходов с подкатегориями — основа диаграмм в Excel. Категория
   * идёт своим итогом (вместе с подкатегориями), сразу за ней — её
   * подкатегории.
   */
  rows: DashboardRow[];
  /**
   * То же самое, но разложенное по разделам: расходы, доходы, переводы.
   *
   * В PDF каждый раздел уходит на свой лист, на экране — на свою вкладку.
   * Смешивать их на одной диаграмме нельзя: полоса дохода рядом с полосой
   * расхода читается как сравнение, хотя это разные стороны бюджета. Переводы
   * идут последними — это оборот по счетам, а не статья (issue #68).
   */
  sections: DashboardSection[];
}

/** Значение месяца `m` (0-инд.). */
export function atMonth(values: number[], m: number): number {
  return values[m] ?? 0;
}

/** Сумма с января по месяц `m` включительно. */
export function ytd(values: number[], m: number): number {
  let s = 0;
  for (let i = 0; i <= m; i++) s += values[i] ?? 0;
  return s;
}

/**
 * Факт предыдущего месяца. У января это декабрь ПРОШЛОГО года, а не «ничего»:
 * иначе рост «месяц к месяцу» в январе всегда был бы пустым, хотя он есть.
 */
export function prevMonth(values: number[], prevYear: number[], m: number): number {
  return m === 0 ? (prevYear[MONTHS - 1] ?? 0) : (values[m - 1] ?? 0);
}

function factCells(cells: { fact: number }[]): number[] {
  return Array.from({ length: MONTHS }, (_, i) => cells[i]?.fact ?? 0);
}

function planCells(cells: { plan: number }[]): number[] {
  return Array.from({ length: MONTHS }, (_, i) => cells[i]?.plan ?? 0);
}

function totalsOf(section: YearSection, prev: YearSection): DashboardTotals {
  return {
    factByMonth: factCells(section.totals),
    planByMonth: planCells(section.totals),
    factAllByMonth: factCells(section.totalsAll),
    prevFactByMonth: factCells(prev.totals),
    prevFactAllByMonth: factCells(prev.totalsAll),
    hasTransfers: hasTransfers(section),
  };
}

/**
 * Доля выполнения плана, 0…1+.
 *
 * План в нуле — деления нет: у статьи без плана «процент выполнения» не
 * определён, и подставить туда 0% или 100% значит соврать в обе стороны.
 * Возвращаем `null`, а выгрузка рисует прочерк.
 */
export function achievement(fact: number, plan: number): number | null {
  if (plan === 0) return null;
  return fact / plan;
}

/** Рост к базе, 0.12 = +12%. База в нуле — роста нет (не «бесконечность»). */
export function growth(value: number, base: number): number | null {
  if (base === 0) return null;
  return (value - base) / base;
}

/** Отклонение от плана со знаком «больше нуля — хорошо» (см. `yearDiff`). */
export function variance(fact: number, plan: number, kind: BudgetKind): number {
  return yearDiff({ plan, fact }, kind);
}

/**
 * Горизонт «есть ли движение» для hideEmpty (#167).
 *
 * `month` / `ytd` — для конкретного блока диаграмм (месяц и с начала года
 * режутся раздельно). `any` — запасной вариант «месяц ИЛИ YTD».
 */
export type DashboardActivityHorizon = "month" | "ytd" | "any";

/**
 * Есть ли у строки план или факт на выбранном горизонте (issue #167).
 *
 * Критерий — нулевые план и факт за период блока, а не величина отклонения:
 * статья с планом = фактом остаётся в блоке отклонений с нулём.
 */
export function dashboardRowHasActivity(
  row: DashboardRow,
  monthIndex: number,
  horizon: DashboardActivityHorizon = "any"
): boolean {
  const m = monthIndex;
  const monthPlan = atMonth(row.planByMonth, m);
  const monthFact = atMonth(row.factByMonth, m);
  const ytdPlan = ytd(row.planByMonth, m);
  const ytdFact = ytd(row.factByMonth, m);
  if (horizon === "month") return monthPlan !== 0 || monthFact !== 0;
  if (horizon === "ytd") return ytdPlan !== 0 || ytdFact !== 0;
  return monthPlan !== 0 || monthFact !== 0 || ytdPlan !== 0 || ytdFact !== 0;
}

/**
 * Отбор строк дашборда под «Статьи без операций = Скрывать».
 *
 * Родитель без своего движения остаётся, если жива хотя бы одна подкатегория —
 * иначе ветка потеряла бы заголовок. При `hideEmpty === false` список не трогаем.
 * `horizon` задаёт период конкретного блока (месяц vs с начала года).
 */
export function filterDashboardRows(
  rows: DashboardRow[],
  monthIndex: number,
  hideEmpty: boolean,
  horizon: DashboardActivityHorizon = "any"
): DashboardRow[] {
  if (!hideEmpty) return rows;
  const keep = new Set<number>();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (!dashboardRowHasActivity(r, monthIndex, horizon)) continue;
    keep.add(i);
    if (r.subcategory !== null) {
      for (let j = i - 1; j >= 0; j--) {
        const parent = rows[j]!;
        if (parent.category === r.category && parent.subcategory === null) {
          keep.add(j);
          break;
        }
      }
    }
  }
  return rows.filter((_, i) => keep.has(i));
}

/**
 * Собрать дашборд по годовому своду текущего и предыдущего года.
 *
 * `prev` может быть отчётом за год без данных — тогда сравнение с прошлым годом
 * просто выйдет нулевым, а не сломает выгрузку.
 */
export function buildBudgetDashboard(
  report: BudgetYearReport,
  prev: BudgetYearReport,
  monthIndex: number
): BudgetDashboard {
  const m = Math.min(MONTHS - 1, Math.max(0, monthIndex));

  // Прошлый год ищем по тройке «направление + категория + подкатегория»: имена
  // повторяются и между категориями («Кафе» может быть и у «Еды», и у
  // «Развлечений»), и между разделами — «Переводы» есть и в расходах, и в
  // доходах, и ключа из одного имени мало.
  const prevKey = (kind: BudgetKind, category: string, sub: string | null) =>
    `${kind} ${category} ${sub ?? ""}`;
  const prevCells = new Map<string, { plan: number; fact: number }[]>();
  for (const section of [prev.expense, prev.income]) {
    for (const g of section.groups) {
      prevCells.set(prevKey(section.kind, g.category, null), g.total.cells);
      for (const s of g.subs)
        prevCells.set(prevKey(section.kind, g.category, s.subcategory), s.cells);
    }
  }

  const rowOf = (
    kind: BudgetKind,
    category: string,
    subcategory: string | null,
    label: string,
    cells: { plan: number; fact: number }[]
  ): DashboardRow => {
    const before = prevCells.get(prevKey(kind, category, subcategory));
    return {
      kind,
      category,
      subcategory,
      label,
      factByMonth: factCells(cells),
      planByMonth: planCells(cells),
      prevFactByMonth: before ? factCells(before) : Array(MONTHS).fill(0),
    };
  };

  // Строка без единого движения ЗА ВЕСЬ ГОД — это подпись напротив пустого
  // места на каждой диаграмме. Отбираем по году целиком, а не по выбранному
  // месяцу: месяц переключается уже в Excel, и набор строк меняться не должен.
  const alive = (r: DashboardRow) =>
    r.factByMonth.some((v) => v !== 0) || r.planByMonth.some((v) => v !== 0);

  /**
   * Строки раздела в том же порядке, в каком статьи стоят в годовом своде.
   *
   * Своей сортировки здесь нет намеренно: порядок задан один раз настройкой
   * бюджета, и таблица на экране, Excel и PDF обязаны идти одинаково. Раньше
   * дашборд пересортировывал строки по факту сам — и отчёт расходился с
   * таблицей, из которой он собран.
   */
  const rowsOf = (
    section: YearSection,
    keep: (g: YearGroup) => boolean,
    label: (category: string, sub: string | null) => string
  ): DashboardRow[] =>
    section.groups
      .filter(keep)
      .map((g) => ({
        parent: rowOf(section.kind, g.category, null, label(g.category, null), g.total.cells),
        subs: g.subs
          .map((s) =>
            rowOf(
              section.kind,
              g.category,
              s.subcategory,
              label(g.category, s.subcategory),
              s.cells
            )
          )
          .filter(alive),
      }))
      .filter((x) => alive(x.parent) || x.subs.length > 0)
      .flatMap((x) => [x.parent, ...x.subs]);

  const plainLabel = (category: string, sub: string | null) =>
    sub ? `${category} · ${sub}` : category;
  const notTransfer = (g: YearGroup) => !g.transfer;
  const onlyTransfer = (g: YearGroup) => !!g.transfer;

  // Переводы двух разделов лежат под одним именем «Переводы», поэтому на общем
  // листе им нужна подпись со стороной: списание — это ушедшие деньги,
  // зачисление — пришедшие, а подкатегория у обоих это счёт по ту сторону.
  const transferRows = [
    ...rowsOf(report.expense, onlyTransfer, (_, sub) =>
      sub ? `Списание · ${sub}` : "Переводы — списания"
    ),
    ...rowsOf(report.income, onlyTransfer, (_, sub) =>
      sub ? `Зачисление · ${sub}` : "Переводы — зачисления"
    ),
  ];

  const sections: DashboardSection[] = [
    { key: "expense", title: "Расходы", rows: rowsOf(report.expense, notTransfer, plainLabel) },
    { key: "income", title: "Доходы", rows: rowsOf(report.income, notTransfer, plainLabel) },
    { key: "transfer", title: "Переводы", rows: transferRows },
  ].filter((s) => s.rows.length > 0) as DashboardSection[];

  return {
    year: report.year,
    month: report.months[m],
    monthIndex: m,
    expense: totalsOf(report.expense, prev.expense),
    income: totalsOf(report.income, prev.income),
    // Лист Excel рисует диаграммы по расходам целиком — вместе со статьёй
    // переводов, которая в годовом своде стоит последней.
    rows: rowsOf(report.expense, () => true, plainLabel),
    sections,
  };
}
