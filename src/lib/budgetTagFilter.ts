/**
 * Отбор операций по тегу в бюджете и выгрузках.
 *
 * Тег — хэштег или вторая категория (см. `operationTags`), не статья бюджета.
 * Факт считается только по подходящим операциям; план статей не режется
 * пропорционально — у плана тега нет. При активном отборе:
 *   • строки без факта по тегу прячутся;
 *   • назначенные (плановые) операции проходят тот же отбор по comment/тегам —
 *     иначе «Обслуживание счёта» без `#Assets` оставалось бы на экране.
 */

import type { Transaction } from "../types";
import type { BudgetMonthRow } from "./budgetMonth";
import {
  tagFilterKeysOf,
  tagsOf,
  type TagMode,
} from "./operationTags";
import { plannedAsTransaction, type PlannedOp } from "./plannedOps";
import type { BudgetYearReport, YearCell, YearGroup, YearSection } from "./budgetYear";

export interface BudgetTagFilter {
  tags: ReadonlySet<string>;
  mode: TagMode;
  /** Как в глобальном фильтре: категории с # искать и как основную. */
  includePrimaryHashCategories?: boolean;
}

/** Пустой набор тегов — отбора нет. */
export function budgetTagFilterActive(tags: ReadonlySet<string> | undefined): boolean {
  return !!tags && tags.size > 0;
}

/**
 * Попадает ли операция под отбор.
 *
 * Несколько выбранных тегов — операция подходит, если есть ХОТЯ БЫ один
 * (как в глобальном фильтре «Теги»).
 */
export function transactionMatchesBudgetTags(
  t: Transaction,
  filter: BudgetTagFilter
): boolean {
  if (!budgetTagFilterActive(filter.tags)) return true;
  const keys = tagFilterKeysOf(
    t,
    filter.mode,
    !!filter.includePrimaryHashCategories
  );
  return keys.some((tag) => filter.tags.has(tag));
}

/** Операции, прошедшие отбор. Пустой набор тегов — исходный список. */
export function filterTransactionsByBudgetTags(
  transactions: readonly Transaction[],
  filter: BudgetTagFilter
): Transaction[] {
  if (!budgetTagFilterActive(filter.tags)) return transactions as Transaction[];
  return transactions.filter((t) => transactionMatchesBudgetTags(t, filter));
}

/**
 * Назначенные операции Дзена под тем же отбором, что и факт.
 *
 * Смотрим comment (хэштеги) и категории через `plannedAsTransaction` — как
 * у строки ленты. Без отбора список не трогаем.
 */
export function filterPlannedOpsByBudgetTags(
  ops: readonly PlannedOp[],
  filter: BudgetTagFilter
): PlannedOp[] {
  if (!budgetTagFilterActive(filter.tags)) return ops as PlannedOp[];
  return ops.filter((p) =>
    transactionMatchesBudgetTags(plannedAsTransaction(p), filter)
  );
}

/** Уникальные теги операций — список для настроек бюджета и годовой формы PDF. */
export function budgetTagOptions(
  transactions: readonly Transaction[],
  mode: TagMode,
  includePrimaryHashCategories = false
): string[] {
  const seen = new Set<string>();
  for (const t of transactions) {
    for (const tag of tagFilterKeysOf(t, mode, includePrimaryHashCategories)) {
      seen.add(tag);
    }
  }
  return [...seen].sort((a, b) => a.localeCompare(b, "ru"));
}

/**
 * Убрать из годового свода статьи без факта.
 *
 * План у оставшихся строк не трогаем. Итоги раздела пересчитываем по
 * оставшимся группам — иначе в «Итого» висели бы планы спрятанных статей.
 */
export function pruneYearReportWithoutFact(report: BudgetYearReport): BudgetYearReport {
  const expense = pruneSection(report.expense);
  const income = pruneSection(report.income);
  const delta: YearCell[] = Array.from({ length: 12 }, (_, i) => ({
    plan: (income.totals[i]?.plan ?? 0) - (expense.totals[i]?.plan ?? 0),
    fact: (income.totals[i]?.fact ?? 0) - (expense.totals[i]?.fact ?? 0),
  }));
  return { ...report, expense, income, delta };
}

function rowLive(r: { fact: number; scheduled?: boolean }): boolean {
  return r.fact !== 0 || !!r.scheduled;
}

function pruneSection(section: YearSection): YearSection {
  const groups: YearGroup[] = [];
  for (const g of section.groups) {
    const subs = g.subs.filter(rowLive);
    if (!rowLive(g.total) && subs.length === 0) continue;

    // Свод категории — только по видимым строкам, чтобы «Итого» сходилось
    // с тем, что на экране. План родителя без факта при живых детях в свод
    // не кладём: иначе итог больше видимых слагаемых.
    const cells = emptyCells();
    if (rowLive(g.parent) || subs.length === 0) {
      addInto(cells, g.parent.cells);
      for (const s of subs) {
        for (let i = 0; i < 12; i++) {
          cells[i]!.fact += s.cells[i]?.fact ?? 0;
          if (!g.parent.locked?.[i]) cells[i]!.plan += s.cells[i]?.plan ?? 0;
        }
      }
    } else {
      for (const s of subs) addInto(cells, s.cells);
    }
    const plan = cells.reduce((s, c) => s + c.plan, 0);
    const fact = cells.reduce((s, c) => s + c.fact, 0);
    groups.push({
      ...g,
      subs,
      total: {
        ...g.total,
        cells,
        plan,
        fact,
        scheduled: g.parent.scheduled || subs.some((x) => x.scheduled),
      },
    });
  }

  const totals = emptyCells();
  const totalsAll = emptyCells();
  for (const g of groups) {
    addInto(totalsAll, g.total.cells);
    if (!g.transfer) addInto(totals, g.total.cells);
  }
  const sum = (cells: YearCell[]) => ({
    plan: cells.reduce((s, c) => s + c.plan, 0),
    fact: cells.reduce((s, c) => s + c.fact, 0),
  });
  const clean = sum(totals);
  const all = sum(totalsAll);
  return {
    ...section,
    groups,
    totals,
    plan: clean.plan,
    fact: clean.fact,
    totalsAll,
    planAll: all.plan,
    factAll: all.fact,
  };
}

function emptyCells(): YearCell[] {
  return Array.from({ length: 12 }, () => ({ plan: 0, fact: 0 }));
}

function addInto(dst: YearCell[], src: YearCell[]): void {
  for (let i = 0; i < 12; i++) {
    dst[i]!.plan += src[i]?.plan ?? 0;
    dst[i]!.fact += src[i]?.fact ?? 0;
  }
}

/**
 * Месячные строки: при отборе по тегу прячем статьи без факта (план без
 * тегового факта не про что). План оставшихся не меняем.
 *
 * `scheduled` здесь — уже после `filterPlannedOpsByBudgetTags`: остаются
 * только назначенные с подходящим тегом (или без активного отбора).
 */
export function pruneMonthRowsWithoutFact(rows: BudgetMonthRow[]): BudgetMonthRow[] {
  return rows.filter((r) => r.fact !== 0 || !!r.scheduled || !!r.opening);
}

/** Теги одной операции в режиме — удобно тестам без полного filterKeys. */
export function transactionTagKeys(
  t: Transaction,
  mode: TagMode,
  includePrimaryHashCategories = false
): string[] {
  if (includePrimaryHashCategories) return tagFilterKeysOf(t, mode, true);
  return tagsOf(t, mode);
}
