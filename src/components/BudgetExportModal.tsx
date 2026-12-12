// «Выгрузка годового отчёта» — выбор формата, месяца и формы PDF (#165).

import { useState } from "react";
import { Download, FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import clsx from "clsx";
import { MONTHS } from "../lib/months";
import {
  budgetExportFileName,
  type BudgetExportFormat,
} from "../lib/budgetExportName";
import type { BudgetPdfForm } from "../lib/budgetDashboardPrint";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { FormatChoice, type FormatOption } from "./FormatChoice";
import { Segmented } from "./Segmented";

export type { BudgetExportFormat, BudgetPdfForm };

interface Props {
  year: number;
  /** Месяц отчёта, 0…11. Живёт СНАРУЖИ: по нему же строится печатная вёрстка. */
  month: number;
  onMonthChange: (m: number) => void;
  /** Форма PDF — тоже снаружи, чтобы печатный корень пересобрался до съёмки. */
  pdfForm: BudgetPdfForm;
  onPdfFormChange: (f: BudgetPdfForm) => void;
  /**
   * Скачать. `true` — файл отдан, окно можно закрыть; `false` — отмена
   * (крестик в вопросе про тег), окно остаётся.
   */
  onExport: (format: BudgetExportFormat, pdfForm: BudgetPdfForm) => Promise<boolean>;
  onClose: () => void;
}

const FORMATS: FormatOption<BudgetExportFormat>[] = [
  {
    value: "xlsx",
    label: "Excel",
    icon: FileSpreadsheet,
    what: "Четыре листа: сводка с диаграммами, помесячная таблица, сравнение с прошлым годом и исходные числа",
  },
  {
    value: "pdf",
    label: "PDF",
    icon: FileText,
    what: "Сводка и разрезы: план|факт колонками; формы «к месяцу», «к году» или обе",
  },
];

export function BudgetExportModal({
  year,
  month,
  onMonthChange,
  pdfForm,
  onPdfFormChange,
  onExport,
  onClose,
}: Props) {
  const [format, setFormat] = useState<BudgetExportFormat>("xlsx");
  const [busy, setBusy] = useState(false);

  async function run() {
    if (busy) return;
    setBusy(true);
    try {
      const done = await onExport(format, pdfForm);
      if (done) onClose();
    } catch {
      // Провал разбирает вызывающая сторона.
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose} busy={busy} width="lg">
      <ModalHeader
        icon={Download}
        title={`Годовой отчёт за ${year} год`}
        subtitle={
          <span className="block truncate">
            {budgetExportFileName(year, month, format, format === "pdf" ? pdfForm : undefined)}
          </span>
        }
      />

      <ModalBody>
        <FormatChoice options={FORMATS} value={format} onChange={setFormat} disabled={busy} />

        {format === "pdf" && (
          <>
            <div>
              <div className="label mb-1">Форма PDF</div>
              <p className="text-xs text-muted mb-2">
                К месяцу — план и факт месяца и рост к прошлому месяцу. К году —
                план и факт с начала года, отклонение и рост к прошлому году.
              </p>
              <Segmented
                size="sm"
                label="Форма PDF"
                value={pdfForm}
                onChange={onPdfFormChange}
                options={[
                  { value: "month" as const, label: "К месяцу" },
                  { value: "year" as const, label: "К году" },
                  { value: "both" as const, label: "Обе" },
                ]}
              />
            </div>

            <div>
              <div className="label mb-1">Месяц отчёта</div>
              <p className="text-xs text-muted mb-2">
                Задаёт показатели «за месяц» и отрезок «с начала года».
              </p>
              <div className="grid grid-cols-4 gap-1.5">
                {MONTHS.map((name, i) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => onMonthChange(i)}
                    disabled={busy}
                    aria-pressed={i === month}
                    className={clsx(
                      "rounded-lg border px-1 py-1.5 text-xs transition-colors disabled:opacity-60",
                      i === month
                        ? "border-accent bg-accent/10 text-accent font-medium"
                        : "border-transparent text-muted hover:bg-panel2"
                    )}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </ModalBody>

      <ModalFooter>
        <button type="button" className="btn-ghost text-sm" onClick={onClose} disabled={busy}>
          Отмена
        </button>
        <button type="button" className="btn-primary text-sm" onClick={run} disabled={busy}>
          {busy ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
          ) : (
            <Download className="w-4 h-4" aria-hidden />
          )}
          {busy ? "Собираем…" : "Скачать"}
        </button>
      </ModalFooter>
    </Modal>
  );
}
