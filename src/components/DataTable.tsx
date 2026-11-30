import { useRangeToggle } from "../hooks/useRangeToggle";
import { useCallback, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import { ArrowUpRight, ChevronDown, ChevronUp, FileText, type LucideIcon } from "lucide-react";
import clsx from "clsx";
import { useLazyList } from "../hooks/useLazyList";
import { useColumnResize } from "../hooks/useColumnResize";
import { LazyListFooter } from "./operations/OperationList";
import { CardHeader } from "./CardHeader";
import { Checkbox } from "./Checkbox";
import { Cell, ExpandChevron, ExportButton, HeadCell, ShowMore, TreeElbow } from "./table/TableParts";
import { useRevealRows } from "../hooks/useRevealRows";
import { rowMenuInput } from "../lib/rowMenuInput";
import { tableRowMenu, type RowAction } from "../store/useTableRowMenu";
import { useDisplayStore } from "../store/useDisplayStore";
import {
  COLUMN_TYPES,
  buildCsv,
  csvFileName,
  downloadCsv,
  nextSort,
  scaledWidth,
  sortRows,
  treeIndent,
  type ColumnType,
  type Density,
  type SortDir,
  type SortState,
  type SortValue,
  type Tone,
} from "./table/tableKit";

export type { ColumnType, Density, SortDir, SortState, Tone } from "./table/tableKit";

/**
 * Колонка таблицы.
 *
 * `type` обязателен: из него следуют выравнивание, начертание, цвет, первое
 * направление сортировки и выгрузка (см. `table/tableKit.ts`). Своих классов
 * у ячейки нет — `render` отдаёт только содержимое.
 */
export interface Column<T> {
  key: string;
  label: string;
  type: ColumnType;
  /** Ширина колонки (CSS-длина). Нужна фиксированной таблице — иначе колонки прыгают при смене данных. */
  width?: string;
  /** По умолчанию колонка сортируется, если у неё есть `sortValue` и тип не «действия». */
  sortable?: boolean;
  sortValue?: (row: T) => SortValue;
  /** Значение для CSV. По умолчанию — `sortValue`. */
  exportValue?: (row: T) => SortValue;
  /** Не выгружать колонку вовсе. */
  exportSkip?: boolean;
  /**
   * Только в выгрузке: на экране колонки нет. Для узкой таблицы, где
   * второстепенное видно в подсказке, а в CSV нужно отдельным столбцом.
   */
  exportOnly?: boolean;
  /** Вторичный текст или второстепенная сумма — приглушённо. */
  muted?: boolean;
  /** Цвет главной суммы или метки — на всю колонку или по строке. */
  tone?: Tone | ((row: T) => Tone | undefined);
  /** Подсказка к заголовку колонки. */
  headerTitle?: string;
  /**
   * Контрол в шапке рядом с подписью — например, «₽ / %». Стоит перед
   * подписью: у колонки справа так подпись остаётся над краем чисел.
   */
  headerLead?: ReactNode;
  /** Подсказка к ячейке. У текста в фиксированной таблице по умолчанию — сам текст. */
  cellTitle?: (row: T) => string | undefined;
  /**
   * Только на широком экране (от 640 px). На телефоне колонка уступает место
   * главным: у «Счетов» тип счёта вытеснял остаток за край. В фиксированной
   * таблице ячейки не выкидываются (соседние съехали бы в чужие колонки) —
   * колонка сжимается в ноль, содержимое прячется.
   */
  wideOnly?: boolean;
  render: (row: T, index: number) => ReactNode;
}

interface Props<T> {
  data: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T, index: number) => string;

  /** Сортировка при открытии. Направление по умолчанию — первое для типа колонки. */
  defaultSortKey?: string;
  defaultSortDir?: SortDir;
  /** Управляемая сортировка — когда порядок нужен странице (выделение, «открыть всё»). */
  sort?: SortState;
  onSortChange?: (next: SortState) => void;

  onRowClick?: (row: T) => void;
  onRowDoubleClick?: (row: T) => void;
  onRowContextMenu?: (row: T, event: MouseEvent<HTMLTableRowElement>) => void;
  rowActions?: (row: T) => readonly RowAction[];
  /** Наведение на строку и уход с неё — для связки с графиком рядом. */
  onRowHover?: (row: T | null) => void;
  rowClassName?: (row: T) => string | undefined;
  emptyText?: ReactNode;
  /**
   * Первая порция строк; дальше — кнопки «Показать ещё» и «Показать все».
   * Для коротких свёрнутых списков, где кнопка — часть замысла. Без `limit`
   * длинная таблица подгружается сама по мере прокрутки.
   */
  limit?: number;

  /** Шапка карточки: значок, заголовок, «?», свои кнопки и выгрузка справа. */
  title?: ReactNode;
  icon?: LucideIcon;
  info?: ReactNode;
  actions?: ReactNode;
  exportName?: string;
  exportable?: boolean;
  /**
   * Куда поставить кнопку выгрузки, если у таблицы нет своей шапки: в строку
   * заголовка карточки, в которой таблица стоит. Иначе ради одной кнопки
   * «CSV» появлялась отдельная строка над таблицей. Пока место не отрисовано
   * (`null`), кнопки нет нигде.
   */
  exportSlot?: HTMLElement | null;
  /** Без карточки — для таблицы внутри окна, шторки или другой карточки. */
  bare?: boolean;
  className?: string;

  /** Ширины из колонок, а не из содержимого: колонки не прыгают при смене данных. */
  fixed?: boolean;
  /**
   * Под каким именем помнить свои ширины столбцов. По умолчанию — адрес
   * страницы и набор колонок; своё имя нужно таблице, которая открывается на
   * разных страницах (шторка операций), или двум таблицам, которые должны
   * делить ширины.
   */
  widthsId?: string;
  density?: Density;
  stickyHead?: boolean;
  /**
   * Ширина, уже которой таблица не сжимается, а прокручивается вбок, — чтобы
   * подписи шапки не обрезались. Растёт с размером текста таблиц, как ширины
   * колонок.
   */
  minWidth?: string;

  /** Выбор строк чекбоксами. Ключи — из `rowKey`. */
  selection?: {
    selected: ReadonlySet<string>;
    onChange: (next: Set<string>) => void;
    /** Что выбирает чекбокс в шапке — для скринридера. */
    label?: string;
  };

  /**
   * Дерево: подстроки того же вида под родителем. Раскрываются шевроном перед
   * именем (или кликом по строке, если своего клика у неё нет), сортируются
   * внутри родителя тем же порядком.
   */
  subRows?: (row: T) => readonly T[] | undefined;
  /** Подстрока всегда внизу своего родителя, при любой сортировке
   *  («Без подкатегории» под подкатегориями). */
  pinLast?: (row: T) => boolean;
  expanded?: ReadonlySet<string>;
  onExpandedChange?: (next: Set<string>) => void;

  /** Строки итогов под таблицей — ячейками `Cell`. */
  footer?: ReactNode;
}

function isSortable<T>(c: Column<T>): boolean {
  return c.sortable !== false && COLUMN_TYPES[c.type].sortable && !!c.sortValue;
}

interface FlatRow<T> {
  row: T;
  key: string;
  depth: number;
  last: boolean;
  hasChildren: boolean;
  index: number;
}

/** Ширина колонки чекбоксов выбора — для суммы ширин таблицы. */
const SELECTION_LEAD = ["2.5rem"] as const;

/** Порция ленивой подгрузки длинной таблицы. */
const LAZY_PAGE = 100;

export function DataTable<T>({
  data,
  columns: allColumns,
  rowKey,
  defaultSortKey,
  defaultSortDir,
  sort: controlledSort,
  onSortChange,
  onRowClick,
  onRowDoubleClick,
  onRowContextMenu,
  rowActions,
  onRowHover,
  rowClassName,
  emptyText = "Нет данных",
  limit,
  title,
  icon,
  info,
  actions,
  exportName,
  exportable = true,
  exportSlot,
  bare = false,
  className,
  fixed: fixedProp = false,
  widthsId,
  density = "regular",
  stickyHead = false,
  minWidth,
  selection,
  subRows,
  pinLast,
  expanded: controlledExpanded,
  onExpandedChange,
  footer,
}: Props<T>) {
  // Колонки «только в выгрузку» на экране не рисуются.
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  const columns = useMemo(() => allColumns.filter((c) => !c.exportOnly &&
    !(hideActions && (rowActions || onRowContextMenu) && c.type === "actions")
  ), [allColumns, hideActions, rowActions, onRowContextMenu]);
  const defaultCol = columns.find((c) => c.key === defaultSortKey);
  const [ownSort, setOwnSort] = useState<SortState>({
    key: defaultSortKey,
    dir: defaultSortDir ?? (defaultCol ? COLUMN_TYPES[defaultCol.type].firstDir : "desc"),
  });
  const sort = controlledSort ?? ownSort;
  const setSort = (next: SortState) => {
    if (!controlledSort) setOwnSort(next);
    onSortChange?.(next);
  };

  const [ownExpanded, setOwnExpanded] = useState<Set<string>>(() => new Set());
  const expanded = controlledExpanded ?? ownExpanded;
  const reveal = useRevealRows();
  const setExpanded = (next: Set<string>) => {
    reveal.mark(expanded, next);
    if (!controlledExpanded) setOwnExpanded(next);
    onExpandedChange?.(next);
  };

  // Своя ширина столбцов: пока ширины не трогали — таблица как есть; стоит
  // потянуть границу — фиксированная раскладка по сохранённым ширинам.
  const { pathname } = useLocation();
  const resizeCols = useMemo(
    () =>
      columns.map((c) => ({
        key: c.key,
        label: c.label,
        type: c.type,
        width: c.width,
        resizable: c.type !== "actions",
      })),
    [columns]
  );
  const resize = useColumnResize(
    widthsId ?? `${pathname}#${columns.map((c) => c.key).join(",")}`,
    resizeCols,
    { lead: selection ? SELECTION_LEAD : undefined }
  );
  const fixed = fixedProp || resize.custom;
  // На узком экране колонки фиксированной ширины забирали всё место, и колонке
  // названий оставался ноль — в «Топе» и «Категориях» стояли суммы без имён.
  // Там таблица не уже суммы своих колонок плюс 9rem под название и
  // листается вбок внутри своей обёртки; на широком экране всё как было.
  const narrowMin = fixed
    ? `calc(${[
        ...(selection ? [resize.leadWidth(0) ?? SELECTION_LEAD[0]] : []),
        ...columns
          .filter((c) => !c.wideOnly)
          .map((c) => (resize.custom ? resize.widthOf(c.key) : scaledWidth(c.width))),
      ]
        .filter(Boolean)
        .join(" + ")} + 9rem)`
    : undefined;
  const tableStyle = {
    ...(minWidth ? { minWidth: scaledWidth(minWidth) } : {}),
    ...(narrowMin ? { "--dt-narrow-min": narrowMin } : {}),
  } as CSSProperties;
  const narrowHidden = fixed
    ? "max-sm:!p-0 max-sm:invisible max-sm:overflow-hidden"
    : "max-sm:hidden";

  const sortCol = columns.find((c) => c.key === sort.key);
  const order = useCallback(
    (rows: readonly T[]) =>
      sortCol?.sortValue && isSortable(sortCol)
        ? sortRows(rows, sortCol.sortValue, sort.dir)
        : [...rows],
    [sortCol, sort.dir]
  );
  const sorted = useMemo(() => order(data), [order, data]);

  // Первая порция — не потолок: дальше «Показать ещё». Данные сменились (другой
  // фильтр, вкладка) — счётчик заново, прямо в рендере, без лишнего прохода.
  const [shown, setShown] = useState(limit ?? 0);
  const [seenData, setSeenData] = useState(data);
  if (seenData !== data) {
    setSeenData(data);
    setShown(limit ?? 0);
  }
  // Без `limit` длинная таблица рисуется порциями по мере прокрутки: тысячи
  // строк разом (поиск, облако слов, операции в панели) заметно тормозили.
  const {
    shown: lazyShown,
    total: lazyTotal,
    hasMore: lazyMore,
    attachSentinel,
  } = useLazyList(sorted, LAZY_PAGE);
  const visible = useMemo(
    () => (limit ? sorted.slice(0, Math.max(shown, limit)) : sorted.slice(0, lazyShown)),
    [limit, sorted, shown, lazyShown]
  );

  const flat = useMemo(() => {
    const out: FlatRow<T>[] = [];
    const walk = (rows: readonly T[], depth: number, parentKey: string) => {
      rows.forEach((row, i) => {
        const own = rowKey(row, i);
        const key = parentKey ? `${parentKey}/${own}` : own;
        const children = subRows?.(row);
        const hasChildren = !!children && children.length > 0;
        out.push({ row, key, depth, last: i === rows.length - 1, hasChildren, index: i });
        if (hasChildren && expanded.has(key)) {
          const sortedKids = order(children!);
          const kids = pinLast
            ? [...sortedKids.filter((r) => !pinLast(r)), ...sortedKids.filter(pinLast)]
            : sortedKids;
          walk(kids, depth + 1, key);
        }
      });
    };
    walk(visible, 0, "");
    return out;
  }, [visible, subRows, pinLast, expanded, order, rowKey]);

  const toggleExpanded = (key: string) => {
    const next = new Set(expanded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setExpanded(next);
  };
  const expandableKeys = subRows
    ? visible.flatMap((row, i) => ((subRows(row)?.length ?? 0) > 0 ? [rowKey(row, i)] : []))
    : [];
  const allExpanded = expandableKeys.length > 0 && expandableKeys.every((k) => expanded.has(k));

  const exportCols = allColumns.filter((c) => COLUMN_TYPES[c.type].exported && !c.exportSkip);
  const showExport = exportable && sorted.length > 0 && exportCols.length > 0;
  const exportCsv = () => {
    const text = buildCsv(
      exportCols.map((c) => c.label),
      sorted.map((row) => exportCols.map((c) => (c.exportValue ?? c.sortValue)?.(row) ?? ""))
    );
    downloadCsv(csvFileName(exportName), text);
  };

  const allKeys = selection ? sorted.map((row, i) => rowKey(row, i)) : [];
  const selectedCount = selection ? allKeys.filter((k) => selection.selected.has(k)).length : 0;
  // Клик с Shift отмечает диапазон — в порядке строк таблицы.
  const toggleRow = useRangeToggle(allKeys, (fn) => {
    if (selection) selection.onChange(fn(new Set(selection.selected)));
  });

  const colCount = columns.length + (selection ? 1 : 0);
  const exportInHeader = showExport && exportSlot === undefined;
  const hasHeader =
    title !== undefined || icon !== undefined || exportInHeader || actions !== undefined;

  const table = (
    <>
      {hasHeader && (
        <CardHeader
          icon={icon}
          title={title}
          info={info}
          right={
            actions || exportInHeader ? (
              <>
                {actions}
                {exportInHeader && <ExportButton rows={sorted.length} onClick={exportCsv} />}
              </>
            ) : undefined
          }
        />
      )}
      {/* Липкой шапке нужен прокручиваемый предок снаружи: своя обёртка с
          горизонтальной прокруткой стала бы им сама и не дала бы шапке липнуть. */}
      <div className={stickyHead ? "max-sm:overflow-x-auto" : "overflow-x-auto"}>
        <table
          className={clsx(
            "w-full",
            fixed && "table-fixed max-sm:min-w-[var(--dt-narrow-min)]",
            density === "compact" && "table-compact"
          )}
          style={tableStyle}
        >
          {fixed && (
            <colgroup>
              {selection && <col style={{ width: resize.leadWidth(0) ?? SELECTION_LEAD[0] }} />}
              {columns.map((c) => {
                const w = resize.custom ? resize.widthOf(c.key) : scaledWidth(c.width);
                return (
                  <col
                    key={c.key}
                    data-col={c.key}
                    className={c.wideOnly ? "max-sm:!w-0" : undefined}
                    style={w ? { width: w } : undefined}
                  />
                );
              })}
            </colgroup>
          )}
          <thead className={stickyHead ? "sticky top-0 z-10 bg-panel" : undefined}>
            <tr>
              {selection && (
                <th scope="col" className="table-th text-center" style={fixed ? undefined : { width: "2.5rem" }}>
                  <Checkbox
                    checked={selectedCount > 0 && selectedCount === allKeys.length}
                    indeterminate={selectedCount > 0}
                    // Чекбокс шапки отмечает и снимает только строки этой таблицы:
                    // выбор может быть общим на несколько таблиц (группы дубликатов).
                    onChange={(on) => {
                      const next = new Set(selection.selected);
                      for (const k of allKeys) {
                        if (on) next.add(k);
                        else next.delete(k);
                      }
                      selection.onChange(next);
                    }}
                    label={selection.label ?? "Выбрать все строки"}
                  />
                </th>
              )}
              {columns.map((c, ci) => (
                <HeadCell
                  key={c.key}
                  type={c.type}
                  label={c.label}
                  width={fixed ? undefined : c.width}
                  colKey={c.key}
                  resize={resize.handle(c.key)}
                  title={c.headerTitle}
                  className={c.wideOnly ? narrowHidden : undefined}
                  lead={
                    ci === 0 && expandableKeys.length > 0 ? (
                      <ExpandChevron
                        open={allExpanded}
                        onToggle={() => setExpanded(allExpanded ? new Set() : new Set(expandableKeys))}
                        label={allExpanded ? "Свернуть все" : "Раскрыть все"}
                      />
                    ) : (
                      c.headerLead
                    )
                  }
                  sort={
                    isSortable(c)
                      ? {
                          active: sort.key === c.key,
                          dir: sort.dir,
                          onToggle: () => setSort(nextSort(sort, c.key, c.type)),
                        }
                      : undefined
                  }
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {flat.length === 0 ? (
              <tr>
                <td colSpan={colCount} className="table-td text-center text-muted py-6">
                  {emptyText}
                </td>
              </tr>
            ) : (
              flat.map((f) => {
                const isSelected = !!selection?.selected.has(f.key);
                const toggles = f.hasChildren && !onRowClick;
                const clickable = !!onRowClick || toggles;
                const contextActions = [
                  ...(rowActions?.(f.row) ?? [
                    ...(onRowClick ? [{ label: "Открыть", icon: ArrowUpRight, run: () => onRowClick(f.row) }] : []),
                    ...(onRowDoubleClick ? [{ label: "Открыть подробности", icon: FileText, run: () => onRowDoubleClick(f.row) }] : []),
                  ]),
                  ...(f.hasChildren ? [{
                    label: expanded.has(f.key) ? "Свернуть" : "Развернуть",
                    icon: expanded.has(f.key) ? ChevronUp : ChevronDown,
                    run: () => toggleExpanded(f.key),
                  }] : []),
                ];
                return (
                  <tr
                    key={f.key}
                    {...(onRowContextMenu
                      ? rowMenuInput<HTMLTableRowElement>((event) => onRowContextMenu(f.row, event))
                      : contextActions.length ? tableRowMenu<HTMLTableRowElement>(contextActions) : {})}
                    onClick={
                      onRowClick
                        ? () => onRowClick(f.row)
                        : toggles
                          ? () => toggleExpanded(f.key)
                          : undefined
                    }
                    onDoubleClick={onRowDoubleClick ? () => onRowDoubleClick(f.row) : undefined}
                    onMouseEnter={onRowHover ? () => onRowHover(f.row) : undefined}
                    onMouseLeave={onRowHover ? () => onRowHover(null) : undefined}
                    className={clsx(
                      isSelected ? "bg-accent/5" : clickable && "hover:bg-panel2/50",
                      clickable && "cursor-pointer",
                      f.depth > 0 && reveal.isNew(f.key) && "animate-tree-row",
                      rowClassName?.(f.row)
                    )}
                  >
                    {selection && (
                      <td className="table-td text-center">
                        {f.depth === 0 && (
                          <Checkbox
                            checked={isSelected}
                            stopPropagation
                            onChange={(_, gesture) => toggleRow(f.key, gesture)}
                            label="Выбрать строку"
                          />
                        )}
                      </td>
                    )}
                    {columns.map((c, ci) => {
                      const content = c.render(f.row, f.index);
                      const tone = typeof c.tone === "function" ? c.tone(f.row) : c.tone;
                      const textTitle =
                        c.cellTitle?.(f.row) ??
                        (fixed && c.type === "text" && typeof c.sortValue?.(f.row) === "string"
                          ? (c.sortValue?.(f.row) as string) || undefined
                          : undefined);
                      const tree = ci === 0 && (f.depth > 0 || expandableKeys.length > 0);
                      if (!tree) {
                        return (
                          <Cell
                            key={c.key}
                            type={c.type}
                            muted={c.muted}
                            tone={tone}
                            title={textTitle}
                            className={clsx(
                              fixed && c.type === "text" && "truncate",
                              c.wideOnly && narrowHidden
                            )}
                          >
                            {content}
                          </Cell>
                        );
                      }
                      return (
                        <td
                          key={c.key}
                          title={textTitle}
                          className={clsx("table-td relative", f.depth > 0 && "text-muted")}
                          style={f.depth > 0 ? { paddingLeft: treeIndent(f.depth) } : undefined}
                        >
                          {f.depth > 0 && <TreeElbow depth={f.depth} last={f.last} />}
                          <span className="flex items-center gap-1.5 min-w-0">
                            {f.depth === 0 &&
                              (f.hasChildren ? (
                                <ExpandChevron
                                  open={expanded.has(f.key)}
                                  onToggle={() => toggleExpanded(f.key)}
                                  label={expanded.has(f.key) ? "Свернуть" : "Раскрыть"}
                                />
                              ) : (
                                <span className="w-4 shrink-0" aria-hidden />
                              ))}
                            {f.depth > 0 && f.hasChildren && (
                              <ExpandChevron
                                open={expanded.has(f.key)}
                                onToggle={() => toggleExpanded(f.key)}
                                label={expanded.has(f.key) ? "Свернуть" : "Раскрыть"}
                              />
                            )}
                            {/* Растягивается на всю ширину колонки: иначе содержимое
                                с полосой («Полосы» на «Категориях») сжималось до
                                длины названия, и полоса выходила короче текста.
                                Обрезка — только по горизонтали: засечка сравнения
                                выступает под полосу, и `overflow: hidden` срезал
                                её низ. */}
                            <span className="block flex-1 min-w-0 overflow-x-clip text-ellipsis whitespace-nowrap">
                              {content}
                            </span>
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
          {footer && <tfoot>{footer}</tfoot>}
        </table>
      </div>
      {showExport &&
        exportSlot &&
        createPortal(<ExportButton rows={sorted.length} onClick={exportCsv} />, exportSlot)}
      {limit === undefined && lazyMore && (
        <LazyListFooter shown={lazyShown} total={lazyTotal} sentinelRef={attachSentinel} />
      )}
      {limit !== undefined && (
        <ShowMore
          shown={visible.length}
          total={sorted.length}
          step={limit}
          onMore={() => setShown(visible.length + limit)}
          onAll={() => setShown(sorted.length)}
        />
      )}
    </>
  );

  if (bare) return <div className={className}>{table}</div>;
  return <div className={clsx("card-tray px-4 py-3", className)}>{table}</div>;
}
