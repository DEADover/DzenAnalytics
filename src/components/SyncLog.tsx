import { usePendingIssues } from "../hooks/usePendingIssues";
import { usePendingReviewStore } from "../store/usePendingReviewStore";
import { DataSettingsRow } from "./DataSettingsDisclosure";
import { tableRowMenu } from "../store/useTableRowMenu";
import { useMemo, useState } from "react";
import { Select } from "./Select";
import {
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  ChevronRight,
  ChevronLeft,
  History,
  Trash2,
  HelpCircle,
} from "lucide-react";
import {
  useSyncLogStore,
  type SyncLogEntry,
  type SyncLogStatus,
} from "../store/useSyncLogStore";
import { toast } from "../store/useToastStore";
import { InfoPopover } from "./InfoPopover";
import { ExpandChevron, HeadCell } from "./table/TableParts";
import { cellClass } from "./table/tableKit";
import { useDisplayStore } from "../store/useDisplayStore";
import { useColumnResize, type ResizeColumn } from "../hooks/useColumnResize";
import { pluralRu } from "../lib/plural";
import { Callout } from "./Callout";
import { Badge } from "./Badge";
import { useDataStore } from "../store/useDataStore";
import { formatDate, formatMoney, formatFixed } from "../lib/format";
import { Collapse } from "./Collapse";

/**
 * Sync log table.
 *
 * Columns:
 *   • Тип            — human-readable kind: "Синхронизация", "Полная
 *                       синхронизация", "Отправка правок", …
 *   • Дата-время     — full localized timestamp.
 *   • Новых          — for pulls: delta.transactions (new/changed).
 *                       For pushes: accepted (sent successfully).
 *                       For snapshots / restores: "—".
 *   • Всего          — total transactions in local cache *after* the op.
 *                       Lets the user see "did the count grow?".
 *   • Длительность   — wall-clock duration in ms / s.
 *   • Статус         — "Успешно" / "Частично" / "Ошибка" with colour.
 *
 * Click a row to expand: shows error text (for errors) + skipped items
 * (for partial pushes). Status / type icons let the user scan the table
 * vertically without reading every label.
 *
 * Pagination: 10 / 20 / 50 / 100 per page (default 10). Buttons appear
 * only when there's more than one page.
 */

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const DEFAULT_PAGE_SIZE = 10;

/** Колонки журнала — для своей ширины столбцов. «Тип» резиновый. */
const LOG_COLUMNS: ResizeColumn[] = [
  { key: "kind", label: "Тип", type: "text", width: "12rem" },
  { key: "result", label: "Результат", type: "text" },
  { key: "at", label: "Дата и время", type: "date", width: "10rem" },
  { key: "fresh", label: "Новых операций", type: "count", width: "10rem" },
  { key: "total", label: "Всего операций", type: "count", width: "10rem" },
  { key: "duration", label: "Длительность", type: "number", width: "8rem" },
  { key: "status", label: "Статус", type: "mark", width: "6rem" },
];
const LOG_MD_ONLY = { fresh: "hidden md:table-column", total: "hidden md:table-column", duration: "hidden md:table-column" };

export function SyncLog() {
  const issues = usePendingIssues();
  // Подпись только для экрана. В журнал и отчёт данные операции не записываем.
  const transactions = useDataStore((s) => s.transactions);
  const issueLabels = useMemo(() => {
    const labels = new Map<string, string>();
    if (!issues.size) return labels;
    for (const tx of transactions) {
      if (!issues.has(tx.id)) continue;
      labels.set(tx.id, [formatDate(tx.date), tx.payee || tx.categoryFull, tx.account,
        formatMoney(tx.amount, tx.currency)].filter(Boolean).join(" · "));
    }
    return labels;
  }, [issues, transactions]);
  const entries = useSyncLogStore((s) => s.entries);
  const clear = useSyncLogStore((s) => s.clear);

  // Раскрыт ли журнал. Живёт в настройках оформления: вид должен пережить
  // перезагрузку, вернуться при следующем заходе и попасть в копию данных.
  const open = useDisplayStore((d) => d.syncLogOpen);
  const setOpen = useDisplayStore((d) => d.setSyncLogOpen);

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState<number>(1);

  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  // При очистке сбрасываем страницу сразу. Отложенный сброс мог
  // перезаписать выбор пользователя после восстановления журнала.
  const safePage = Math.min(page, totalPages);
  if (page !== safePage) setPage(safePage);

  const visible = useMemo(
    () => entries.slice((safePage - 1) * pageSize, safePage * pageSize),
    [entries, safePage, pageSize]
  );

  // Reserve the chevron slot only when something on THIS page can actually
  // expand — otherwise every «Тип» cell carried an empty 20px indent that the
  // header didn't have, so the column read as misaligned.
  const anyExpandable = useMemo(
    () =>
      visible.some(
        (e) => !!e.error || (e.details?.skipped && e.details.skipped.length > 0)
      ),
    [visible]
  );
  const resize = useColumnResize("sync-log", LOG_COLUMNS);

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <>
      <DataSettingsRow icon={History} title="Журнал синхронизаций" expanded={open} onClick={() => setOpen(!open)}
        status={entries.length ? formatN(entries.length) + " " + pluralRu(entries.length, ["запись", "записи", "записей"]) : undefined} />
      <Collapse open={open} keepMounted className="min-w-0 rounded-control bg-panel2/60 px-3 pb-3 pt-2">
        <div aria-hidden={!open} className="mb-3 flex flex-wrap items-center justify-end gap-3">
          <div className="text-xs text-muted flex items-center gap-2">
            Записей на странице:
            <Select
              size="sm"
              className="w-20"
              value={String(pageSize)}
              onChange={(v) => {
                setPageSize(Number(v));
                setPage(1);
              }}
              options={PAGE_SIZE_OPTIONS.map((n) => ({ value: String(n), label: String(n) }))}
              ariaLabel="Записей на странице"
            />
          </div>
          {entries.length > 0 && (
            <button
              onClick={async () => {
                // Без вопроса: записи вернёт «Отменить» на плашке.
                const before = useSyncLogStore.getState().entries;
                await clear();
                toast("Журнал очищен", {
                  undo: () => useSyncLogStore.getState().restore(before),
                });
              }}
              className="btn-ghost text-xs text-muted"
              title="Удалить все записи"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Очистить
            </button>
          )}
        </div>
      {entries.length === 0 ? (
        <p className="text-xs text-muted">
          Журнал пуст. Здесь появятся результаты синхронизации, отправки правок и создания снимков.
        </p>
      ) : (
        <>
          <div aria-hidden={!open} className="max-w-full overflow-x-auto">
            <table className={resize.custom ? "w-full table-fixed" : "w-full"}>
              {resize.colgroup({ className: LOG_MD_ONLY })}
              <thead>
                <tr>
                  {/* «Тип» забирает остаток ширины, остальные колонки — по
                      содержимому: числа и статус остаются справа плотной группой.
                      Со своими ширинами столбцов ширины задаёт `<colgroup>`. */}
                  <HeadCell
                    type="text"
                    label="Тип"
                    className={resize.custom ? undefined : "w-px whitespace-nowrap"}
                    colKey="kind"
                    resize={resize.handle("kind")}
                  />
                  {/* Итог записи — своим столбцом: «Без изменений», «+1 новых/изменённых»,
                      «Отправлено: 1». Он и забирает остаток ширины. */}
                  <HeadCell
                    type="text"
                    label="Результат"
                    className={resize.custom ? undefined : "w-full"}
                    colKey="result"
                    resize={resize.handle("result")}
                  />
                  <HeadCell
                    type="date"
                    label="Дата и время"
                    className="w-px"
                    colKey="at"
                    resize={resize.handle("at")}
                  />
                  <HeadCell
                    type="count"
                    colKey="fresh"
                    resize={resize.handle("fresh")}
                    className="w-px hidden md:table-cell"
                    label={
                      <span className="inline-flex items-center gap-1">
                        Новых операций
                        <InfoPopover label="Что считается">
                          <p>
                            Сколько записей пришло от сервера при этой синхронизации. Для
                            синхронизации — новые и изменённые операции, для
                            полной — весь объём целиком, включая удалённые и
                            нулевые служебные записи. Для отправки — сколько правок
                            ушло в облако.
                          </p>
                        </InfoPopover>
                      </span>
                    }
                  />
                  <HeadCell
                    type="count"
                    colKey="total"
                    resize={resize.handle("total")}
                    className="w-px hidden md:table-cell"
                    label={
                      <span className="inline-flex items-center gap-1">
                        Всего операций
                        <InfoPopover label="Что считается">
                          <p>
                            Сколько операций видно в приложении после синхронизации:
                            удалённые и нулевые служебные записи отфильтрованы.
                            Поэтому при полной синхронизации это число может быть
                            меньше «Новых операций».
                          </p>
                        </InfoPopover>
                      </span>
                    }
                  />
                  <HeadCell
                    type="number"
                    label="Длительность"
                    className="w-px hidden md:table-cell"
                    colKey="duration"
                    resize={resize.handle("duration")}
                  />
                  <HeadCell type="mark" label="Статус" className="w-px" colKey="status" />
                </tr>
              </thead>
              <tbody>
                {visible.map((e, i) => (
                  <LogTableRow
                    key={e.id ?? `row-${i}`}
                    entry={e}
                    issues={issueLabels}
                    expanded={expanded.has(e.id)}
                    onToggle={() => toggle(e.id)}
                    reserveChevron={anyExpandable}
                  />
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            // Стрелки и счётчик — одной группой по центру. Прежде счётчик стоял
            // у левого края, а кнопки у правого: на широкой карточке между ними
            // была тысяча пикселей, и связать «Страница 2 из 7» с кнопками,
            // которые её меняют, было нечем.
            <div aria-hidden={!open} className="flex items-center justify-center gap-2 mt-3 text-xs text-muted">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={safePage === 1}
                  className="btn-ghost btn-square disabled:opacity-30 disabled:cursor-not-allowed"
                  title="Предыдущая"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span aria-live="polite" className="tabular-nums whitespace-nowrap">
                  Страница {safePage} из {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage === totalPages}
                  className="btn-ghost btn-square disabled:opacity-30 disabled:cursor-not-allowed"
                  title="Следующая"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
      </Collapse>
    </>
  );
}

function LogTableRow({
  entry,
  issues,
  expanded,
  onToggle,
  reserveChevron,
}: {
  entry: SyncLogEntry;
  issues: ReadonlyMap<string, string>;
  expanded: boolean;
  onToggle: () => void;
  /** True when some row on this page is expandable — keeps titles aligned. */
  reserveChevron: boolean;
}) {
  const hasDetails =
    !!entry.error ||
    (entry.details?.skipped && entry.details.skipped.length > 0);

  // "Новых": for pulls = delta.transactions (new/changed); for pushes =
  // accepted (sent to cloud). Snapshots/restores have no semantic value
  // here so we render an em-dash.
  const newCount =
    entry.kind === "pull"
      ? entry.details?.counts?.transactions
      : entry.kind === "push"
        ? entry.details?.counts?.accepted
        : undefined;
  const totalCount = entry.details?.counts?.total;
  // У старых записей может не быть строки с техническими подробностями.
  const [description, technical] = entry.error?.split(/\n(?=Шаг: )/, 2) ?? [];
  const repeated = (entry.repeat ?? 1) > 1;

  return (
    <>
      <tr
        {...(hasDetails ? tableRowMenu<HTMLTableRowElement>([{ label: expanded ? "Свернуть подробности" : "Показать подробности", icon: expanded ? ChevronUp : ChevronDown, run: onToggle }]) : {})}
        onClick={hasDetails ? onToggle : undefined}
        className={hasDetails ? "cursor-pointer hover:bg-panel2/50" : undefined}
      >
        {/* Шеврон раскрытия — внутри ячейки «Тип», перед названием, как в
            дереве любой таблицы. Итог записи — в соседнем столбце «Результат». */}
        <td className={cellClass("text")}>
          <div className="flex items-center gap-1.5 min-w-0">
            {reserveChevron &&
              (hasDetails ? (
                <ExpandChevron open={expanded} />
              ) : (
                <span className="w-4 shrink-0" aria-hidden />
              ))}
            <span className="whitespace-nowrap">{legacyText(entry.title)}</span>
          </div>
        </td>
        <td className={cellClass("text", { muted: true })}>
          <span className={entry.status === "ok" ? "block truncate" : "block whitespace-normal [overflow-wrap:anywhere]"} title={entry.summary ? capitalize(legacyText(entry.summary)) : undefined}>
            {entry.summary ? capitalize(legacyText(entry.summary)) : "—"}
            {/* Та же ошибка подряд — одной строкой со счётчиком. */}
            {repeated && <span className="text-expense tabular-nums"> · ×{formatN(entry.repeat!)}</span>}
          </span>
        </td>
        <td className={cellClass("date")}>{new Date(entry.ts).toLocaleString("ru-RU")}</td>
        <td className={cellClass("count", { className: "hidden md:table-cell" })}>
          {newCount !== undefined ? formatN(newCount) : "—"}
        </td>
        <td className={cellClass("count", { className: "hidden md:table-cell" })}>
          {totalCount !== undefined ? formatN(totalCount) : "—"}
        </td>
        <td className={cellClass("number", { muted: true, className: "hidden md:table-cell" })}>
          {typeof entry.durationMs === "number" ? formatDuration(entry.durationMs) : "—"}
        </td>
        <td className={cellClass("mark")}>
          <StatusBadge status={entry.status} />
        </td>
      </tr>
      {expanded && hasDetails && (
        <tr className="bg-panel2/30">
          {/* Отступ — до начала названия над строкой: поле 12 + шеврон 16 + промежуток 6. */}
          <td colSpan={7} className="table-td pl-[34px] pr-3 py-3">
            <div className="text-xs space-y-2">
              {repeated && entry.firstTs && (
                <p className="text-muted">
                  Повторилось {formatN(entry.repeat!)}{" "}
                  {pluralRu(entry.repeat!, ["раз", "раза", "раз"])}: с{" "}
                  {new Date(entry.firstTs).toLocaleString("ru-RU")} по{" "}
                  {new Date(entry.ts).toLocaleString("ru-RU")}
                </p>
              )}
              {entry.error && (
                <Callout tone="expense">
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-relaxed">{description}</p>
                  {technical && (
                    <p className="mt-2 border-t border-border/70 pt-2 whitespace-pre-wrap [overflow-wrap:anywhere] text-xs text-muted">
                      {technical}
                    </p>
                  )}
                </Callout>
              )}
              {entry.details?.skipped && entry.details.skipped.length > 0 && (
                <details className="settings-disclosure">
                  <summary className="text-accent cursor-pointer hover:underline">
                    Пропущенные правки ({entry.details.skipped.length})
                  </summary>
                  <div className="min-h-0 overflow-clip">
                    <div className="mt-2 max-h-48 space-y-1 overflow-y-auto">
                      {entry.details.skipped.map((s) => (
                        <div
                          key={s.id}
                          className="py-1 border-b border-border/40 last:border-b-0 text-muted"
                        >
                          {issues.has(s.id) ? (
                            <div className="font-medium text-text">{issues.get(s.id)}</div>
                          ) : (
                            <div className="font-mono text-[10px] truncate">{s.id}</div>
                          )}
                          <div className="[overflow-wrap:anywhere]">{s.reason}</div>
                          {issues.has(s.id) && (
                            <button className="btn-ghost text-accent" type="button"
                              onClick={() => usePendingReviewStore.getState().open(s.id)}>
                              Исправить операцию
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </details>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}


function StatusBadge({ status }: { status: SyncLogStatus }) {
  const conf = {
    ok: {
      Icon: CheckCircle2,
      label: "Успешно",
      tone: "income" as const,
    },
    partial: {
      Icon: AlertCircle,
      label: "Частично",
      tone: "warn" as const,
    },
    error: {
      Icon: AlertTriangle,
      label: "Ошибка",
      tone: "expense" as const,
    },
  }[status];
  // Незнакомый статус — не повод ронять всю страницу настроек: запись могла
  // прийти из другой версии или пережить сбой записи. Показываем нейтральный
  // значок с самим значением, чтобы было видно, что именно не распозналось.
  const { Icon, label, tone } = conf ?? {
    Icon: HelpCircle,
    label: String(status || "—"),
    tone: "neutral" as const,
  };
  return (
    <Badge tone={tone} icon={Icon}>
      {label}
    </Badge>
  );
}

/** Записи, сохранённые до переименования, показываем новыми словами:
 *  журнал хранится в браузере, и старые строки иначе остались бы с «Push». */
/** Записи журнала прежних версий хранятся с прежним текстом — показываем по-новому. */
function legacyText(s: string): string {
  if (s === "Push в облако") return "Отправка правок";
  // Общее число операций есть в столбце «Всего операций» — в описании не дублируем.
  return s.replace(/^Без изменений \(всего [\d\s\u00a0]+\)$/, "Без изменений").replace(/^Полная синхронизация: [\d\s\u00a0]+ операци[яий]+$/, "Загружено заново");
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s.charAt(0).toUpperCase() + s.slice(1);
}

function formatN(n: number): string {
  return n.toLocaleString("ru-RU");
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} мс`;
  if (ms < 60_000) return `${formatFixed(ms / 1000)} с`;
  return `${Math.floor(ms / 60_000)} мин ${Math.floor((ms % 60_000) / 1000)} с`;
}
