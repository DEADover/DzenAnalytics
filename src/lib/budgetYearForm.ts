/**
 * Годовая форма бюджета (issue #164) — модель для отдельного PDF.
 *
 * Это не месячный «Годовой отчёт»: здесь горизонт всегда весь выбранный год
 * (январь → декабрь). Теги операций выбираются в самой форме.
 * Скрытие нулевых строк настраивается при выгрузке.
 *
 * Итоги раздела считаются ДО скрытия нулей: как `hideEmptyRows` в годовой
 * таблице, скрытые строки не искажают сумму «за год».
 */

import {
  growth,
  variance,
  ytd,
  type BudgetDashboard,
  type DashboardRow,
  type DashboardSection,
} from "./budgetDashboard";
import type { BudgetKind } from "./budgets";

/** Полный год: «с начала года» = январь → декабрь. */
export const YEAR_FORM_MONTH = 11;

export interface YearFormRow {
  kind: BudgetKind;
  category: string;
  subcategory: string | null;
  label: string;
  planYtd: number;
  factYtd: number;
  /** Отклонение со знаком «больше нуля — хорошо». */
  variance: number;
  /** Рост факта к тому же отрезку прошлого года; null — базы нет. */
  growth: number | null;
  prevFactYtd: number;
}

export interface YearFormTotals {
  planYtd: number;
  factYtd: number;
  variance: number;
  growth: number | null;
  prevFactYtd: number;
}

export interface YearFormSection {
  key: BudgetKind | `transfer-${BudgetKind}`;
  title: string;
  kind: BudgetKind;
  /** Строки после отбора по тегу и (опционально) скрытия нулей. */
  rows: YearFormRow[];
  /**
   * Итог раздела по всем строкам, прошедшим отбор по тегу, ВКЛЮЧАЯ скрытые
   * нулевые. Скрытие нулей меняет только список на листе.
   */
  totals: YearFormTotals;
}

export interface BudgetYearForm {
  year: number;
  /** Теги операций из настроек PDF. Пусто — все. */
  tags: string[];
  hideZeros: boolean;
  sections: YearFormSection[];
}

export interface YearFormOptions {
  /**
   * Имена выбранных тегов операций (метаданные для PDF). Отбор по тегу
   * применяется к операциям до сборки дашборда — здесь строки не режутся.
   */
  tags?: ReadonlySet<string>;
  /** Прятать статьи без плана и факта за год. По умолчанию да. */
  hideZeros?: boolean;
}

/** Есть ли у строки план или факт хотя бы в одном месяце года. */
export function rowHasYearData(row: Pick<DashboardRow, "factByMonth" | "planByMonth">): boolean {
  return row.factByMonth.some((v) => v !== 0) || row.planByMonth.some((v) => v !== 0);
}

/** Уникальные родительские теги дашборда — для отбора в форме. */
export function yearFormTagOptions(dashboard: BudgetDashboard): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const section of dashboard.sections) {
    if (section.key === "transfer") continue;
    for (const row of section.rows) {
      if (row.subcategory !== null) continue;
      if (seen.has(row.category)) continue;
      seen.add(row.category);
      out.push(row.category);
    }
  }
  return out;
}

function toFormRow(row: DashboardRow, month: number): YearFormRow {
  const planYtd = ytd(row.planByMonth, month);
  const factYtd = ytd(row.factByMonth, month);
  const prevFactYtd = ytd(row.prevFactByMonth, month);
  return {
    kind: row.kind,
    category: row.category,
    subcategory: row.subcategory,
    // В форме у каждой стороны свой заголовок, на диаграмме достаточно короткой подписи.
    label: row.transfer && row.subcategory === null
      ? (row.kind === "expense" ? "Списания" : "Зачисления")
      : row.label,
    planYtd,
    factYtd,
    variance: variance(factYtd, planYtd, row.kind),
    growth: growth(factYtd, prevFactYtd),
    prevFactYtd,
  };
}

function totalsOf(rows: YearFormRow[], kind: BudgetKind): YearFormTotals {
  let planYtd = 0;
  let factYtd = 0;
  let prevFactYtd = 0;
  for (const r of rows) {
    // В итог идут только строки категорий (не подкатегории): иначе сумма
    // родителя и детей удвоится. Подкатегории уже внутри parent.factYtd.
    if (r.subcategory !== null) continue;
    planYtd += r.planYtd;
    factYtd += r.factYtd;
    prevFactYtd += r.prevFactYtd;
  }
  return {
    planYtd,
    factYtd,
    variance: variance(factYtd, planYtd, kind),
    growth: growth(factYtd, prevFactYtd),
    prevFactYtd,
  };
}

/**
 * Оставить строки выбранных тегов.
 *
 * Пустой набор — все статьи. Тег — родительская категория: вместе с ней
 * остаются и её подкатегории.
 */
export function filterRowsByTags(
  rows: DashboardRow[],
  tags: ReadonlySet<string> | undefined
): DashboardRow[] {
  if (!tags || tags.size === 0) return rows;
  return rows.filter((r) => tags.has(r.category));
}

/**
 * Убрать статьи без плана и факта за год.
 *
 * Категория без собственного движения, но с живыми подкатегориями, остаётся:
 * иначе ветка потеряла бы родителя на листе. Итоги сюда не входят — их считают
 * отдельно по полному набору после отбора по тегу.
 */
export function filterZeroRows(rows: YearFormRow[]): YearFormRow[] {
  const keep = new Set<number>();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const has = r.planYtd !== 0 || r.factYtd !== 0;
    if (!has) continue;
    keep.add(i);
    // Подкатегория тянет родителя, даже если у него нули (бывает при плане
    // только на детях в других разрезах — на всякий случай).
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

function sectionOf(
  section: DashboardSection,
  kind: BudgetKind,
  month: number,
  hideZeros: boolean
): YearFormSection | null {
  // Отбор по тегу уже применён к операциям до сборки дашборда.
  // У переводов две одноимённые группы с разными знаками отклонения.
  const transfer = section.key === "transfer";
  const source = transfer ? section.rows.filter((r) => r.kind === kind) : section.rows;
  const allRows = source.map((r) => toFormRow(r, month));
  const rows = hideZeros ? filterZeroRows(allRows) : allRows;
  if (rows.length === 0) return null;
  return {
    key: transfer ? `transfer-${kind}` : kind,
    title: transfer ? (kind === "expense" ? "Переводы — списания" : "Переводы — зачисления") : section.title,
    kind,
    rows,
    totals: totalsOf(allRows, kind),
  };
}

/**
 * Собрать годовую форму из дашборда.
 *
 * `dashboard.monthIndex` задаёт конец отрезка «с начала года». Для полной
 * годовой формы передавайте `YEAR_FORM_MONTH` (декабрь) при сборке дашборда.
 */
export function buildBudgetYearForm(
  dashboard: BudgetDashboard,
  opts: YearFormOptions = {}
): BudgetYearForm {
  const month = dashboard.monthIndex;
  const hideZeros = opts.hideZeros !== false;
  const tags = opts.tags && opts.tags.size > 0 ? [...opts.tags] : [];
  const sections: YearFormSection[] = [];
  for (const section of dashboard.sections) {
    const kinds: BudgetKind[] = section.key === "transfer" ? ["expense", "income"] : [section.key];
    for (const kind of kinds) {
      const built = sectionOf(section, kind, month, hideZeros);
      if (built) sections.push(built);
    }
  }
  return {
    year: dashboard.year,
    tags,
    hideZeros,
    sections,
  };
}

/** Имя файла годовой формы. */
export function budgetYearFormFileName(year: number): string {
  return `Бюджет-форма-${year}.pdf`;
}
