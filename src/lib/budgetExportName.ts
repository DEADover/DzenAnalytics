/**
 * Имя файла годового отчёта по бюджету.
 *
 * Лежит отдельно от окна выгрузки: имя нужно и самому окну (показать, что
 * получится), и странице бюджета (сохранить файл), а держать его в файле с
 * компонентом — значит тянуть за собой всё окно ради одной строки.
 */

export type BudgetExportFormat = "xlsx" | "pdf";

import type { BudgetPdfForm } from "./budgetDashboardPrint";
import { MONTHS } from "./months";

const PDF_FORM_SUFFIX: Record<BudgetPdfForm, string> = {
  month: "месяц",
  year: "год",
  both: "полный",
};

/** Имя файла, который получит пользователь. */
export function budgetExportFileName(
  year: number,
  month: number,
  format: BudgetExportFormat,
  pdfForm?: BudgetPdfForm
): string {
  // У PDF месяц в имени: лист нарисован по одному месяцу, и без него два отчёта
  // за разные месяцы одного года различались бы только цифрами внутри. В Excel
  // лежат все двенадцать, там месяц в имени соврал бы. Форма (#165) — суффикс.
  if (format === "xlsx") return `Бюджет-${year}.xlsx`;
  const form = pdfForm && pdfForm !== "both" ? `-${PDF_FORM_SUFFIX[pdfForm]}` : "";
  return `Бюджет-${year}-${MONTHS[month].toLowerCase()}${form}.pdf`;
}
