/**
 * Окно «Годовая форма бюджета» — отдельный PDF (issue #164).
 *
 * Не путать с «Годовым отчётом»: там месяц и Excel/PDF дашборда, здесь —
 * отбор по тегу, год и скрытие нулевых строк, только PDF.
 */

import { useEffect, useMemo, useState } from "react";
import { Download, Loader2, Tags } from "lucide-react";
import { MultiSelect } from "./MultiSelect";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { Segmented } from "./Segmented";
import { Select } from "./Select";
import { budgetYearFormFileName } from "../lib/budgetYearForm";
import { tagLabel } from "../lib/operationTags";
import { useTagModeStore } from "../store/useTagModeStore";

export interface BudgetYearFormExportOpts {
  year: number;
  /** Пустой набор = все теги. */
  tags: Set<string>;
  hideZeros: boolean;
}

interface Props {
  /** Год, с которого открыли окно (период в шапке бюджета). */
  year: number;
  /** Доступные годы для выбора. */
  years: number[];
  /** Теги операций по счетам, выбранным в настройках бюджета. */
  tagOptions: string[];
  initialTags: ReadonlySet<string>;
  /** `true` — PDF отдан; `false` — отмена вопроса про тег, окно остаётся. */
  onExport: (opts: BudgetYearFormExportOpts) => Promise<boolean>;
  onClose: () => void;
  /** Чтобы печатная вёрстка успевала пересобраться под выбранный год/теги. */
  onPreviewChange?: (opts: BudgetYearFormExportOpts) => void;
}

export function BudgetYearFormModal({
  year: initialYear,
  years,
  tagOptions,
  initialTags,
  onExport,
  onClose,
  onPreviewChange,
}: Props) {
  const yearList = useMemo(() => {
    const set = new Set(years);
    set.add(initialYear);
    return [...set].sort((a, b) => b - a);
  }, [years, initialYear]);

  const tagMode = useTagModeStore((s) => s.mode);
  const [year, setYear] = useState(initialYear);
  const [tags, setTags] = useState<Set<string>>(() => new Set(initialTags));
  const [hideZeros, setHideZeros] = useState(true);
  const [busy, setBusy] = useState(false);

  const opts: BudgetYearFormExportOpts = useMemo(
    () => ({ year, tags, hideZeros }),
    [year, tags, hideZeros]
  );

  // Сообщаем родителю о превью при каждом изменении — печатный корень
  // пересобирается до нажатия «Скачать».
  useEffect(() => {
    onPreviewChange?.(opts);
  }, [opts, onPreviewChange]);

  async function run() {
    if (busy) return;
    setBusy(true);
    try {
      const done = await onExport(opts);
      if (done) onClose();
    } catch {
      // Ошибку показывает вызывающая сторона; окно оставляем открытым.
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose} busy={busy} width="lg">
      <ModalHeader
        icon={Download}
        title={`Годовая форма за ${year} год`}
        subtitle={<span className="block truncate">{budgetYearFormFileName(year)}</span>}
      />

      <ModalBody>
        <div>
          <div className="label mb-1">Год</div>
          <Select
            value={String(year)}
            ariaLabel="Год формы"
            portal
            options={yearList.map((y) => ({ value: String(y), label: String(y) }))}
            onChange={(v) => setYear(Number(v))}
          />
        </div>

        <div>
          <div className="label mb-1">Теги</div>
          <p className="text-xs text-muted mb-2">
            Выбор из настроек бюджета можно изменить только для этого файла.
            Снимите все отметки, чтобы включить все операции.
          </p>
          <MultiSelect
            label="Теги"
            icon={Tags}
            options={tagOptions}
            selected={tags}
            onChange={setTags}
            labelOf={(tag) => tagLabel(tag, tagMode)}
            unitForms={["тег", "тега", "тегов"]}
            searchPlaceholder="Найти тег"
            namesInSummary
            compactSummary
            explicitSelection
            className="w-full"
          />
        </div>

        <div>
          <div className="label mb-1">Нулевые строки</div>
          <p className="text-xs text-muted mb-2">
            Статья без плана и факта за год. Итоги раздела считаются по всем
            статьям отбора, включая скрытые.
          </p>
          <Segmented
            size="sm"
            label="Нулевые строки"
            value={hideZeros ? "hide" : "show"}
            onChange={(v) => setHideZeros(v === "hide")}
            options={[
              { value: "hide" as const, label: "Исключать" },
              { value: "show" as const, label: "Включать" },
            ]}
          />
        </div>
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
          {busy ? "Собираем…" : "Скачать PDF"}
        </button>
      </ModalFooter>
    </Modal>
  );
}
