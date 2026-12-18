import { useDisplayStore } from "../store/useDisplayStore";
import { tableRowMenu } from "../store/useTableRowMenu";
import { Checkbox } from "./Checkbox";
import { HeadCell } from "./table/TableParts";
import { cellClass } from "./table/tableKit";
import { Fragment, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Copy, FileSpreadsheet, Pencil, UserPlus } from "lucide-react";
import clsx from "clsx";
import { Segmented } from "./Segmented";
import { Tooltip } from "./Tooltip";
import { ImportRowEditor } from "./ImportRowEditor";
import type { CategoryNode } from "./CategoryCascadePicker";
import { formatDate, formatMoney, formatNum } from "../lib/format";
import { pluralRu } from "../lib/plural";
import type { ImportPlan, ParsedRow, PlanRow, RowVerdict } from "../lib/importRows";
import { Modal, ModalHeader } from "./Modal";
import { SectionEmpty } from "./SectionEmpty";
import { noticeError } from "../lib/noticeText";
import { toast } from "../store/useToastStore";
import { Badge } from "./Badge";

/**
 * Отчёт проверки файла — единственное место, где импорт можно остановить.
 *
 * Смысл экрана в том, что до кнопки «Создать» в базу не записано НИЧЕГО. Файл
 * разобран, каждая строка проверена тем же кодом, что собирает операцию из
 * формы создания, и человек видит: что создастся, что отбито и почему, что
 * подозрительно похоже на уже имеющееся. Нынешний импорт CSV применяет файл
 * молча и через полторы секунды уводит на дашборд — с настоящими операциями в
 * облаке так нельзя.
 *
 * Отбитую строку тут же и правят: клик по строке открывает редактор, план
 * пересобирается целиком (потому что правка меняет и дубликаты — не только свою
 * строку), счётчики пересчитываются. Файл при этом не трогается.
 */

type Filter = "all" | "ready" | "failed" | "dups";

/** Сколько колонок в таблице — на столько раскрывается строка-редактор. */
const COLUMNS = 10;
const PAGE_SIZE = 50;

/** Списки, между которыми переключается фильтр, — без «Все». */
type Bucket = Exclude<Filter, "all">;

export function ImportXlsxModal({
  fileName,
  plan: initialPlan,
  seenBefore,
  autoPush,
  accounts,
  debtAccounts,
  payees,
  categories,
  check,
  revise,
  payeeStatus,
  onCreate,
  onClose,
}: {
  fileName: string;
  plan: ImportPlan;
  /** Этот файл уже загружали — предупреждаем до, а не после. */
  seenBefore?: { at: string; count: number };
  /** Отправка стоит на «Авто»: спрашиваем, придержать ли её. */
  autoPush: boolean;
  /** Справочники для редактора строки — выбор только из живого. */
  accounts: string[];
  debtAccounts: ReadonlySet<string>;
  payees: string[];
  categories: CategoryNode[];
  /** Вердикт по одной строке — редактор показывает его прямо при правке. */
  check: (row: ParsedRow) => RowVerdict;
  /** Пересобрать план целиком: правка строки меняет и картину дубликатов. */
  revise: (rows: ParsedRow[]) => Promise<ImportPlan>;
  /** Есть ли контрагент в справочнике — для пометки «Новый» в редакторе. */
  payeeStatus: (name: string) => "none" | "existing" | "new";
  /** Создать отмеченные строки. `hold` — придержать автоотправку. */
  onCreate: (rows: PlanRow[], hold: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  const [plan, setPlan] = useState(initialPlan);
  const [picked, setPicked] = useState<Set<number>>(
    () => new Set(initialPlan.rows.filter((r) => r.picked).map((r) => r.excelRow))
  );
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [hold, setHold] = useState(true);
  const [busy, setBusy] = useState<"recheck" | "create" | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  // Строка, которая СЕЙЧАС сворачивается: держим её в дереве до конца
  // анимации, иначе закрытие было бы мгновенным рывком. Снимаем по
  // `animationend` — обработчиком события, а не эффектом.
  const [closing, setClosing] = useState<number | null>(null);
  const [fixed, setFixed] = useState<Set<number>>(() => new Set());

  // В каком списке строка живёт — решает ПЕРВЫЙ разбор и больше ничто. Иначе
  // строка исчезала бы из «Ошибок» ровно в момент, когда её починили, унося с
  // собой место в списке: человек правит их подряд и должен видеть, где
  // остановился. Счётчики на вкладках при этом честные, текущие.
  const [home] = useState<Map<number, Bucket>>(() => classify(initialPlan));

  const shown = useMemo(
    () =>
      filter === "all"
        ? plan.rows
        : plan.rows.filter((r) => home.get(r.excelRow) === filter),
    [plan.rows, filter, home]
  );

  const chosen = useMemo(() => plan.rows.filter((r) => picked.has(r.excelRow) && r.verdict.ok), [plan.rows, picked]);
  const pickable = useMemo(() => shown.filter((r) => r.verdict.ok), [shown]);
  const pages = Math.ceil(shown.length / PAGE_SIZE);
  const visible = shown.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const goToPage = (next: number) => {
    setPage(next);
    setEditing(null);
    setClosing(null);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  /** Открыть редактор строки; повторный клик по той же строке — закрыть. */
  const openEditor = (row: number) => {
    if (busy) return;
    if (editing === row) {
      setClosing(row);
      setEditing(null);
      return;
    }
    if (editing !== null) setClosing(editing);
    setEditing(row);
  };

  const closeEditor = () => {
    setClosing(editing);
    setEditing(null);
  };

  const toggle = (row: PlanRow) => {
    if (busy || !row.verdict.ok) return;
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(row.excelRow)) next.delete(row.excelRow);
      else next.add(row.excelRow);
      return next;
    });
  };

  /**
   * Сохранить правку строки.
   *
   * План пересобирается по ВСЕМ строкам: исправленная сумма может совпасть с
   * соседней строкой (и обе станут дубликатами) или, наоборот, развести
   * прежнюю пару. Пересчитать одну строку значило бы показать счётчики,
   * которым нельзя верить.
   */
  const saveEdit = async (next: ParsedRow) => {
    if (busy) return;
    setBusy("recheck");
    try {
      const nextPlan = await revise(plan.rows.map(({ verdict: _verdict, picked: _picked, ...row }) =>
        row.excelRow === next.excelRow ? next : row
      ));
      const row = nextPlan.rows.find((r) => r.excelRow === next.excelRow);
      setPlan(nextPlan);
      setFixed((prev) => new Set(prev).add(next.excelRow));
      // Починил — значит хочет создать. После правки помечаем только годную
      // строку, которая не стала дубликатом.
      setPicked((prev) => {
        const s = new Set(prev);
        if (row?.picked) s.add(next.excelRow);
        else s.delete(next.excelRow);
        return s;
      });
      closeEditor();
    } catch (error) {
      toast(noticeError(error, "Не удалось проверить строки. Попробуйте ещё раз."), { tone: "err", aboveModal: true });
    } finally {
      setBusy(null);
    }
  };

  /**
   * Контрагенты, которых заведём. Считаем по ОТМЕЧЕННЫМ строкам: снял галочку
   * — контрагент из неё не нужен, и цифра в шапке обязана это учитывать.
   */
  const newPayees = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of chosen) {
      if (r.verdict.ok && r.verdict.newCounterparty) {
        map.set(r.verdict.newCounterparty.id, r.verdict.newCounterparty.title);
      }
    }
    return [...map.values()];
  }, [chosen]);

  const allShownPicked = pickable.length > 0 && pickable.every((r) => picked.has(r.excelRow));

  return (
    <Modal onClose={onClose} busy={busy !== null} closeOnEscape={editing === null} width="7xl"
      className={plan.rows.length > PAGE_SIZE ? "h-[calc(100dvh-2rem)]" : undefined}>
      <ModalHeader
        icon={FileSpreadsheet}
        title="Проверка файла"
        subtitle={
          <span className="block truncate">
            {fileName} · Готово: {formatNum(plan.ready)} · С ошибками:{" "}
            {formatNum(plan.failed)} · Похоже на дубликаты: {formatNum(plan.duplicates)}
            {newPayees.length > 0 && ` · Новых контрагентов: ${formatNum(newPayees.length)}`}
          </span>
        }
      />

      {seenBefore && (
        <div className="px-5 py-2 border-b border-border shrink-0 text-xs text-warn flex items-start gap-2">
          <Copy className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>
            Этот файл уже загружали {seenBefore.at} — тогда создали{" "}
            {formatNum(seenBefore.count)}{" "}
            {pluralRu(seenBefore.count, ["операцию", "операции", "операций"])}. Похожие строки ниже
            отмечены и по умолчанию сняты.
          </span>
        </div>
      )}

      <div className="flex items-center gap-3 px-5 py-2 border-b border-border shrink-0 text-xs text-muted flex-wrap">
        <span className="tabular-nums">Отмечено: {formatNum(chosen.length)}</span>
        <span className="tabular-nums" role="status">
          {busy === "recheck" ? "Перепроверяю строки…" : fixed.size > 0
            ? `Исправлено: ${formatNum(fixed.size)}`
            : "Нажмите на строку, чтобы исправить"}
        </span>
        <span className="flex-1" />
        <Segmented
          size="sm"
          label="Какие строки показывать"
          value={filter}
          onChange={(next) => {
            setFilter(next);
            goToPage(1);
          }}
          options={[
            { value: "all" as const, label: `Все (${formatNum(plan.rows.length)})` },
            { value: "ready" as const, label: `Готовые (${formatNum(plan.ready)})` },
            { value: "failed" as const, label: `Ошибки (${formatNum(plan.failed)})` },
            { value: "dups" as const, label: `Дубликаты (${formatNum(plan.duplicates)})` },
          ].map((option) => ({ ...option, disabled: busy !== null }))}
        />
      </div>

      <div className="overflow-auto grow" ref={scrollRef}>
        {/* Строки идут в порядке файла — номер строки Excel и есть смысл,
            поэтому сортировки у таблицы нет. */}
        <table className="w-full">
          <thead className="sticky top-0 bg-panel z-10">
            <tr>
              <th className="table-th w-10 text-center">
                {/* Общая галочка действует на весь текущий список, включая другие страницы. */}
                <Checkbox
                  checked={allShownPicked}
                  indeterminate={pickable.some((r) => picked.has(r.excelRow))}
                  disabled={busy !== null || pickable.length === 0}
                  onChange={() =>
                    setPicked((prev) => {
                      const next = new Set(prev);
                      for (const r of pickable) {
                        if (allShownPicked) next.delete(r.excelRow);
                        else next.add(r.excelRow);
                      }
                      return next;
                    })
                  }
                  label="Отметить все строки списка"
                  title="Все страницы текущего списка"
                />
              </th>
              <HeadCell type="count" label="#" width="3rem" />
              <HeadCell type="date" label="Дата" width="8rem" />
              <HeadCell type="text" label="Тип" width="6rem" />
              <HeadCell type="text" label="Категория" />
              <HeadCell type="text" label="Счёт" width="14rem" />
              <HeadCell type="money" label="Сумма" width="8rem" />
              <HeadCell type="text" label="Контрагент" width="10rem" />
              <HeadCell type="text" label="Статус" width="18rem" />
              {!hideActions && <th className="table-th w-10" />}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const dup = r.verdict.ok ? r.verdict.duplicateOf : undefined;
              const open = editing === r.excelRow;
              const shutting = closing === r.excelRow && !open;
              return (
                <Fragment key={r.excelRow}>
                  <tr
                    {...tableRowMenu<HTMLTableRowElement>([
                      { label: open ? "Свернуть редактор" : "Изменить строку", icon: Pencil, run: () => openEditor(r.excelRow) },
                    ])}
                    onClick={() => openEditor(r.excelRow)}
                    className={clsx(
                      "cursor-pointer hover:bg-panel2/50",
                      !r.verdict.ok && "bg-expense/5",
                      dup && "bg-warn/5",
                      open && "bg-panel2/60"
                    )}
                  >
                    <td className={cellClass("mark")} onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={picked.has(r.excelRow)}
                        disabled={busy !== null || !r.verdict.ok}
                        onChange={() => toggle(r)}
                        label={`Строка ${r.excelRow}`}
                      />
                    </td>
                    <td className={cellClass("count")}>
                      <span className="inline-flex items-center justify-center gap-1">
                        {fixed.has(r.excelRow) && (
                          <Tooltip content="Строка исправлена в отчёте — в вашем файле она осталась прежней">
                            <Pencil className="w-3 h-3 text-accent" />
                          </Tooltip>
                        )}
                        {r.excelRow}
                      </span>
                    </td>
                    <td className={cellClass("date")}>
                      {r.date ? formatDate(r.date, "full") : "—"}
                      {r.time && <span className="text-muted"> {r.time}</span>}
                    </td>
                    <td className={cellClass("text", { muted: true, className: "whitespace-nowrap" })}>{r.type || "—"}</td>
                    <td className={cellClass("text")}>
                      <div className="truncate">{r.category || "—"}</div>
                    </td>
                    <td className={cellClass("text", { muted: true })}>
                      {/* У перевода счетов два, и стрелка между ними — самая
                          короткая запись «откуда куда». */}
                      <div className="truncate">
                        {[r.outAccount, r.inAccount].filter(Boolean).join(" → ") || "—"}
                      </div>
                    </td>
                    <td className={cellClass("money")}>
                      {r.verdict.ok
                        ? formatMoney(r.amount ?? 0, currencyOf(r), { signed: false })
                        : r.amount === null
                          ? "—"
                          : formatNum(r.amount)}
                    </td>
                    <td className="table-td">
                      {r.payee ? (
                        <>
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate">{r.payee}</span>
                            {r.verdict.ok && r.verdict.newCounterparty && (
                              <Tooltip content="Такого контрагента нет в справочнике — заведём запись вместе с операциями">
                                <Badge tone="accent" className="shrink-0">
                                  Новый
                                </Badge>
                              </Tooltip>
                            )}
                          </div>
                          {r.verdict.ok && r.verdict.payeeHint && (
                            <div className="text-[0.85em] text-muted truncate">
                              Похоже на «{r.verdict.payeeHint}»
                            </div>
                          )}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="table-td">
                      {!r.verdict.ok ? (
                        <span className="text-expense flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{r.verdict.reason}</span>
                        </span>
                      ) : dup ? (
                        <span className="text-warn">Похожая операция уже есть</span>
                      ) : (
                        <span className="text-income flex items-center gap-1.5">
                          <Check className="w-3.5 h-3.5 shrink-0" />
                          Готово к созданию
                        </span>
                      )}
                    </td>
                    {!hideActions && <td className="table-td text-center">
                      <span
                        className={clsx(
                          "inline-flex p-1 rounded-md",
                          open ? "bg-accent/15 text-accent" : "text-muted"
                        )}
                        aria-hidden
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </span>
                    </td>}
                  </tr>
                  {(open || shutting) && (
                    <tr>
                      <td colSpan={COLUMNS - (hideActions ? 1 : 0)} className="p-0 border-b border-border/60">
                        {/* Раскрытие и сворачивание: растим и убираем
                            грид-трек 0fr → 1fr, как у подстатей бюджета.
                            Высоту содержимого знать не нужно — а она тут и
                            неизвестна заранее, у перевода полей больше.
                            Списки пикеров рисуются в портале и из-под
                            `overflow-hidden` не обрезаются. */}
                        <div
                          className={clsx(
                            "grid grid-rows-[1fr]",
                            open
                              ? "animate-row-expand"
                              : "animate-row-collapse pointer-events-none"
                          )}
                          onAnimationEnd={() => shutting && setClosing(null)}
                        >
                          <div className="overflow-hidden" inert={busy !== null || undefined}>
                            <ImportRowEditor
                              row={r}
                              accounts={accounts}
                              debtAccounts={debtAccounts}
                              payees={payees}
                              categories={categories}
                              check={check}
                              payeeStatus={payeeStatus}
                              onSave={saveEdit}
                              onCancel={closeEditor}
                            />
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 && (
          <SectionEmpty variant="inline">
            Таких строк нет
          </SectionEmpty>
        )}
      </div>

      {pages > 1 && (
        <nav className="flex shrink-0 items-center justify-center gap-2 border-t border-border px-5 py-2 text-xs text-muted" aria-label="Страницы проверки файла">
          {[
            { label: "Первая страница", page: 1, Icon: ChevronsLeft, disabled: page === 1 },
            { label: "Предыдущая страница", page: page - 1, Icon: ChevronLeft, disabled: page === 1 },
          ].map(({ label, page: target, Icon, disabled }) => (
            <button key={label} type="button" className="btn-ghost btn-square"
              aria-label={label} title={label} disabled={disabled || busy !== null} onClick={() => goToPage(target)}>
              <Icon className="h-4 w-4" />
            </button>
          ))}
          <span className="px-2 tabular-nums whitespace-nowrap" aria-live="polite">Страница {formatNum(page)} из {formatNum(pages)}</span>
          {[
            { label: "Следующая страница", page: page + 1, Icon: ChevronRight, disabled: page === pages },
            { label: "Последняя страница", page: pages, Icon: ChevronsRight, disabled: page === pages },
          ].map(({ label, page: target, Icon, disabled }) => (
            <button key={label} type="button" className="btn-ghost btn-square"
              aria-label={label} title={label} disabled={disabled || busy !== null} onClick={() => goToPage(target)}>
              <Icon className="h-4 w-4" />
            </button>
          ))}
        </nav>
      )}

      <div className="px-5 py-3 border-t border-border shrink-0 space-y-2">
        {autoPush && (
          <label className="flex items-start gap-2 text-xs cursor-pointer">
            <Checkbox
              checked={hold}
              onChange={(on) => setHold(on)}
              label="Придержать отправку до моей проверки"
              className="mt-0.5"
            />
            <span>
              <span className="text-text">Придержать отправку до моей проверки</span>
              <span className="block text-muted">
                Отправка стоит на «Авто» — без этого созданные операции уедут в
                Дзен-мани через пару секунд. Режим переключится на «Вручную», вернуть
                можно там же.
              </span>
            </span>
          </label>
        )}
        {newPayees.length > 0 && (
          <div className="text-xs text-muted flex items-start gap-2">
            <UserPlus className="w-3.5 h-3.5 shrink-0 mt-0.5 text-accent" />
            <span>
              {/* Единственное место, где полный список виден ДО нажатия:
                  запись в справочнике переживёт отмену импорта труднее, чем
                  операция, и человек вправе увидеть, что именно заведётся. */}
              Заведём в справочнике{" "}
              {pluralRu(newPayees.length, ["контрагента", "контрагентов", "контрагентов"])}:{" "}
              <span className="text-text">{newPayees.slice(0, 6).join(", ")}</span>
              {newPayees.length > 6 && ` и ещё ${formatNum(newPayees.length - 6)}`}
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <Tooltip content="Операции появятся в приложении сразу и будут ждать отправки в Дзен-мани. Отменить импорт можно одной кнопкой, пока он не отправлен">
            <span className="text-xs text-muted cursor-help border-b border-dotted border-border">
              Что произойдёт
            </span>
          </Tooltip>
          <div className="flex items-center gap-2">
            <button onClick={onClose} disabled={busy !== null} className="btn-ghost text-sm">
              Отмена
            </button>
            <button
              onClick={async () => {
                setBusy("create");
                try {
                  await onCreate(chosen, hold);
                } catch (error) {
                  toast(noticeError(error, "Не удалось завершить импорт. Проверьте список операций."), { tone: "err", aboveModal: true });
                } finally {
                  setBusy(null);
                }
              }}
              disabled={busy !== null || chosen.length === 0}
              className="btn-primary text-sm"
            >
              {busy === "create"
                ? "Создаю…"
                : `Создать ${formatNum(chosen.length)} ${plural(chosen.length)}`}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** Разложить строки по спискам фильтра — один раз, по первому разбору файла. */
function classify(plan: ImportPlan): Map<number, Bucket> {
  const map = new Map<number, Bucket>();
  for (const r of plan.rows) {
    map.set(
      r.excelRow,
      !r.verdict.ok ? "failed" : r.verdict.duplicateOf ? "dups" : "ready"
    );
  }
  return map;
}

/** Валюта строки — её разрешил разбор по счёту, гадать в интерфейсе нечего. */
function currencyOf(row: PlanRow): string {
  return row.verdict.ok ? row.verdict.currency : "";
}

function plural(n: number): string {
  return pluralRu(n, ["операцию", "операции", "операций"]);
}
