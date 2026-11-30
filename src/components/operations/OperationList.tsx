/**
 * Каркас ленты операций: поддон с панелью инструментов, липкая шапка колонок,
 * строка с выделением по клику и подвал постепенной подгрузки.
 *
 * Одна раскладка на ленту «Операций» и «Удалённые». Колонки у каждой ленты
 * свои, поэтому сетку (`grid-template-columns`) передаёт страница — одной
 * строкой и шапке, и строкам, чтобы ширины не разъезжались. Содержимое ячеек —
 * в `OperationCells`.
 */
import { useEffect, useLayoutEffect, useRef, type MouseEventHandler, type ReactNode, type Ref } from "react";
import { Pin, PinOff } from "lucide-react";
import clsx from "clsx";
import { formatNum } from "../../lib/format";
import type { SelectGesture } from "../../lib/rangeSelection";
import { useDisplayStore } from "../../store/useDisplayStore";
import { rowMenuInput } from "../../lib/rowMenuInput";

/**
 * Двойной кант вокруг ленты — как у карточек главной — и строка инструментов
 * сверху.
 *
 * Последняя кнопка строки — булавка: закрепляет строку инструментов и шапку
 * колонок под шапкой приложения, чтобы при прокрутке длинной ленты поиск,
 * «Добавить» и названия колонок оставались на виду. Настройка одна на все
 * ленты и запоминается.
 *
 * Закреплять мешал сам поддон: `overflow: hidden`, которым он скругляет углы,
 * делает его «прокручиваемым предком», и липкие строки липли к нему, а не к
 * окну, — то есть не липли вовсе. С закреплением поддон режет углы через
 * `overflow: clip`: скругление то же, а прокручиваемым предком он не
 * становится.
 */
export function OperationListTray({
  toolbar,
  children,
}: {
  toolbar: ReactNode;
  children: ReactNode;
}) {
  const sticky = useDisplayStore((s) => s.feedHeadSticky);
  const setSticky = useDisplayStore((s) => s.setFeedHeadSticky);
  const coreRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  // Шапка колонок липнет сразу под строкой инструментов, а та бывает в одну
  // строку и в две (на узком окне кнопки переносятся) — высоту меряем.
  useLayoutEffect(() => {
    const core = coreRef.current;
    const bar = barRef.current;
    if (!core || !bar) return;
    if (!sticky) {
      core.style.removeProperty("--feed-toolbar-h");
      return;
    }
    const apply = () => core.style.setProperty("--feed-toolbar-h", `${bar.offsetHeight}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [sticky]);

  return (
    <div className="tray" data-tour="feed">
      <div ref={coreRef} className={clsx("tray-core", sticky ? "overflow-clip" : "overflow-hidden")}>
        <div
          ref={barRef}
          className={clsx(
            "px-4 py-3 border-b border-border flex items-center gap-3 flex-wrap",
            sticky && "sticky z-20 bg-panel"
          )}
          style={sticky ? { top: "var(--app-header-h)" } : undefined}
        >
          {toolbar}
          <button
            type="button"
            onClick={() => void setSticky(!sticky)}
            aria-pressed={sticky}
            aria-label={sticky ? "Открепить шапку ленты" : "Закрепить шапку ленты"}
            title={
              sticky
                ? "Открепить: поиск и названия колонок уедут вместе с лентой"
                : "Закрепить поиск и названия колонок вверху при прокрутке"
            }
            className={clsx("btn-ghost text-xs !px-2 shrink-0", sticky && "!text-accent !bg-accent/10")}
          >
            {sticky ? <Pin className="w-4 h-4" aria-hidden /> : <PinOff className="w-4 h-4" aria-hidden />}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Шапка колонок. Сетка та же, что у строк. С закреплённой шапкой ленты липнет
 * под строкой инструментов (см. `OperationListTray`).
 */
export function OperationListHead({
  template,
  children,
  pinnable = true,
}: {
  template: string;
  children: ReactNode;
  /**
   * Липнуть ли вместе с закреплённой шапкой ленты. Нет — там, где над
   * заголовками нет строки инструментов ленты (таблица планов на
   * «Регулярных»): отсчитывать закрепление там не от чего, и заголовок уезжал
   * поверх строк.
   */
  pinnable?: boolean;
}) {
  const sticky = useDisplayStore((s) => s.feedHeadSticky) && pinnable;
  return (
    <div
      // На узком экране строка ленты собирается иначе (`.op-row` в index.css),
      // и подписи колонок не стоят ни над чем — шапки нет.
      className={clsx("list-head grid items-center gap-3 px-3 py-2 bg-panel max-sm:hidden", sticky && "sticky z-10")}
      style={{
        gridTemplateColumns: template,
        ...(sticky ? { top: "calc(var(--app-header-h) + var(--feed-toolbar-h, 0px))" } : {}),
      }}
    >
      {children}
    </div>
  );
}

/**
 * Ячейка шапки ленты. `col` — ключ колонки: по нему своя ширина столбца
 * находит ячейку; `resize` — граница справа (`useColumnResize().handle`).
 */
export function ListHeadCell({
  col,
  resize,
  className,
  children,
}: {
  col: string;
  resize?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div data-col={col} className={resize ? `relative ${className ?? ""}` : className}>
      {children}
      {resize}
    </div>
  );
}

/** Порог двойного клика: на столько откладывается выделение строки, чтобы
 *  двойной клик успел его отменить. Меньше — двойной клик начинает мигать
 *  выделением, больше — выделение ощущается вялым. */
const DOUBLE_CLICK_MS = 220;

/**
 * Отложенное выделение строки, которое ещё не сработало. Общее на все строки:
 * быстрый Shift + клик по другой строке должен считать диапазон от только что
 * кликнутой, а не дождаться её таймера и снять её обратно.
 */
let flushPendingSelect: (() => void) | null = null;

/**
 * Строка ленты. Клик выделяет её, двойной клик открывает (`onOpen`).
 * Настройка «Выделение строки кликом» выключена — одиночный клик ничего не
 * делает (отмечают галочкой), двойной открывает сразу.
 *
 * Клики по кнопкам и полям внутри строки не выделяют: у них своё действие, и
 * попутное выделение читалось бы как случайное.
 */
export function OperationListRow({
  template,
  selected,
  onToggleSelect,
  onOpen,
  onContextMenu,
  className,
  children,
}: {
  template: string;
  /** Дополнительные классы строки — например, приглушить плановую. */
  className?: string;
  selected: boolean;
  /** Клик по строке. Нет — строка не откликается на клик (план в ленте). */
  onToggleSelect?: (gesture?: SelectGesture) => void;
  /** Двойной клик. Нет — открывать нечего, и выделение не ждёт второго клика. */
  onOpen?: () => void;
  onContextMenu?: MouseEventHandler<HTMLDivElement>;
  children: ReactNode;
}) {
  const clickSelects = useDisplayStore((s) => s.rowClickSelect);
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  const onClickSelect = clickSelects ? onToggleSelect : undefined;
  // Двойной клик В ЛЮБОМ СЛУЧАЕ проходит через одиночные, и строка успевала
  // мигнуть выделением. Поэтому выделение откладываем на порог двойного
  // клика: пришёл второй клик — отменяем, не пришёл — выделяем.
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPendingSelect = () => {
    if (clickTimer.current) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
      flushPendingSelect = null;
    }
  };
  useEffect(() => cancelPendingSelect, []);

  return (
    <div
      {...(onContextMenu ? rowMenuInput(onContextMenu) : {})}
      data-hide-actions={hideActions || undefined}
      // Shift + клик иначе растянул бы выделение текста от прошлого клика.
      onMouseDown={(e) => {
        if (onClickSelect && e.shiftKey) e.preventDefault();
      }}
      onClick={(e) => {
        if (!onClickSelect) return;
        // Второй клик двойного — гасим отложенное выделение и уходим.
        if (e.detail > 1) {
          cancelPendingSelect();
          return;
        }
        const el = e.target as HTMLElement;
        if (el.closest("button, a, input, label, select, textarea")) return;
        // Ctrl/Cmd — системный жест, не трогаем.
        if (e.metaKey || e.ctrlKey) return;
        // Shift — диапазон, сразу: двойного клика с ним не ждём.
        if (e.shiftKey) {
          flushPendingSelect?.();
          onClickSelect({ shift: true });
          return;
        }
        // Выделение текста мышью тоже не должно переключать строку.
        if ((window.getSelection()?.toString() || "").length > 0) return;
        cancelPendingSelect();
        if (!onOpen) {
          onClickSelect();
          return;
        }
        const run = () => {
          if (clickTimer.current) clearTimeout(clickTimer.current);
          clickTimer.current = null;
          flushPendingSelect = null;
          onClickSelect();
        };
        flushPendingSelect = run;
        clickTimer.current = setTimeout(run, DOUBLE_CLICK_MS);
      }}
      onDoubleClick={
        onOpen &&
        (() => {
          cancelPendingSelect();
          onOpen();
        })
      }
      className={clsx(
        "op-row grid items-center gap-3 px-3 py-2 border-b border-border/40 group text-[length:var(--tbl-font)]",
        (onClickSelect || onOpen) && "cursor-pointer",
        selected ? "bg-accent/5" : "hover:bg-panel2/40",
        className
      )}
      style={{ gridTemplateColumns: template }}
    >
      {children}
    </div>
  );
}

/**
 * Маячок подгрузки в конце ленты — пока показано не всё. Общее число строк
 * живёт в итогах над лентой, поэтому, когда показано всё, подвала нет.
 */
export function LazyListFooter({
  shown,
  total,
  sentinelRef,
}: {
  shown: number;
  total: number;
  sentinelRef: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={sentinelRef}
      className="px-4 py-3 text-center text-xs text-muted border-t border-border"
    >
      Показано {formatNum(shown)} из {formatNum(total)} — прокрутите дальше, чтобы загрузить ещё
    </div>
  );
}
