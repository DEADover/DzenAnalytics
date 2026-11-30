import { tableRowMenu } from "../store/useTableRowMenu";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronUp, List, Pencil, ChevronDown, Coins, Copy, Scale, Target } from "lucide-react";
import {
  hasTransfers,
  yearDiff,
  type BudgetYearReport,
  type YearCell,
  type YearGroup,
  type YearRow,
  type YearSection,
  rowIsLive,
  rowPlanEdits,
  type PlanCellEdit,
} from "../lib/budgetYear";
import type { BudgetKind } from "../lib/budgets";
import { currencySymbol, formatMoney, monthLabel, monthLabelFull } from "../lib/format";
import { roundMoney } from "../lib/money";
import { shiftPeriod } from "../lib/period";
import { useDisplayStore } from "../store/useDisplayStore";
import { AccountLogo } from "./AccountLogo";
import { CategoryDot } from "./CategoryDot";
import { TRANSFER_CATEGORY } from "../lib/budgetScope";
import { Tooltip } from "./Tooltip";
import { ExpandChevron, TreeElbow } from "./table/TableParts";
import { useRevealRows } from "../hooks/useRevealRows";
import { treeIndent } from "./table/tableKit";
import { TooltipFacts } from "./TooltipFacts";
import { InfoPopover } from "./InfoPopover";
import { Badge } from "./Badge";
import { MonthCopyPopover, PlanCellPopover } from "./BudgetPlanPopovers";

/** Три колонки на месяц плюс столько же на год — их и заполняем. */
const SUB_COLUMNS = ["План", "Факт", "Разница"] as const;

/** Левый край месячной тройки: сама черта и отступ, отодвигающий её от чисел
 *  предыдущего месяца. Один класс на шапку и на строки — иначе линия в теле
 *  таблицы и линия в заголовке разъезжаются на пиксель. */
const GROUP_EDGE = "border-l border-border/60 pl-4 pr-2";

/** Место тройки колонок: закреплённый «За год» или первый месяц после него —
 *  у первого месяца нет своей черты слева, её рисует край года. */
type Slot = "year" | "first";

const edgeOf = (slot: Slot | undefined) =>
  slot === "first" ? "pl-4 pr-2" : GROUP_EDGE;

/**
 * Годовой свод: по каждому месяцу план, факт и разница между ними, плюс итог за
 * год. Классический вид бюджета — тот, к которому привыкли по Дзен-мани и по
 * табличным бюджетам вообще (issue #25).
 *
 * Числа даны без символа валюты: тридцать шесть колонок с «₽» не помещаются ни
 * на экран, ни на лист. Валюта названа над таблицей, точные суммы с ней — в
 * подсказке ячейки.
 */
export function BudgetYearTable({
  report,
  base,
  hideEmpty,
  currentYm,
  yearFirst = true,
  yearPinned = true,
  editableFrom,
  onSavePlans,
  onCopyMonth,
  buildYearReport,
  onOpenCell,
}: {
  report: BudgetYearReport;
  base: string;
  /** Прятать статьи, по которым за год не было ни одной операции. */
  hideEmpty: boolean;
  /** Текущий отчётный месяц (`YYYY-MM`) — к нему таблица прокручивается при
   *  открытии, и он выделен в шапке. */
  currentYm?: string;
  /** «За год» сразу за статьёй (и закреплена на широком экране) — или после
   *  декабря. Настройка бюджета «Колонка „За год“». */
  yearFirst?: boolean;
  /** Закреплять «За год» на широком экране — у левого края или у правого. */
  yearPinned?: boolean;
  /** Первый месяц (`YYYY-MM`), план которого можно править: текущий. Прошлые
   *  месяцы закрыты — их план уже сравнён с фактом. Не задан — правки нет. */
  editableFrom?: string;
  /** Записать правки плана (и поставить их в очередь отправки в Дзен-мани). */
  onSavePlans?: (edits: PlanCellEdit[]) => void;
  /** Скопировать план месяца `from` целиком на месяцы `targets`. */
  onCopyMonth?: (from: string, targets: string[]) => void;
  buildYearReport: (year: number) => BudgetYearReport;
  /** Клик по факту — операции этой статьи за этот месяц. */
  onOpenCell: (
    category: string,
    subcategory: string | null,
    ym: string,
    kind: BudgetKind
  ) => void;
}) {
  const fractionDigits = useDisplayStore((s) => s.fractionDigits);
  const numberFormat = new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
  const displayAmount = (value: number) =>
    fractionDigits === 2 ? roundMoney(value) : Math.sign(value) * Math.round(Math.abs(value));
  const displayDiff = (c: YearCell, kind: BudgetKind) =>
    roundMoney(yearDiff({ plan: displayAmount(c.plan), fact: displayAmount(c.fact) }, kind));
  // Прочерк оставляем для пустой суммы. Записанная сумма, округлившаяся до
  // нуля, остаётся числом.
  const num = (value: number) =>
    value === 0 ? <span className="text-muted">—</span> : numberFormat.format(displayAmount(value) || 0);

  // Подкатегории раскрываются по категории, как в месячном виде.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Раскрытые нажатием строки проявляются, а не возникают рывком.
  const subReveal = useRevealRows();
  const emptyReveal = useRevealRows();
  const toggle = (key: string) => {
    const next = new Set(expanded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    subReveal.mark(expanded, next);
    setExpanded(next);
  };

  /**
   * Раскрыть или свернуть все подкатегории РАЗДЕЛА — кликать каждую в своде за
   * год слишком долго.
   *
   * Ключ раскрытия хранит и направление: «Банки» бывают и расходом, и доходом,
   * и раскрываться они должны порознь.
   */
  const sectionKeys = (section: YearSection) =>
    // Только по видимым статьям: раскрывать то, что спрятано под спойлером
    // «Без операций за год», кнопке нечего. И подкатегории считаем те же, что
    // покажутся, — иначе шеврон открывал бы пустоту.
    visibleGroups(section)
      .filter((g) => subsOf(g).length > 0)
      .map((g) => `${section.kind} ${g.category}`);
  const sectionExpanded = (section: YearSection) => {
    const keys = sectionKeys(section);
    return keys.length > 0 && keys.every((k) => expanded.has(k));
  };
  const toggleSection = (section: YearSection) => {
    const keys = sectionKeys(section);
    const next = new Set(expanded);
    if (keys.every((k) => next.has(k))) keys.forEach((k) => next.delete(k));
    else keys.forEach((k) => next.add(k));
    subReveal.mark(expanded, next);
    setExpanded(next);
  };

  /**
   * Статьи без единой операции за год — под спойлером, как «Без трат в этом
   * месяце» в месячном виде (issue #68).
   *
   * Настройка задаёт только НАЧАЛЬНОЕ состояние: клик по разделителю тут же
   * важнее того, что записано в настройках, но и переключение настройки при
   * открытой таблице не должно проходить мимо. Отсюда «своё значение, а если
   * его нет — из настройки».
   */
  const [emptyOpen, setEmptyOpen] = useState<Partial<Record<BudgetKind, boolean>>>({});
  const emptyShown = (kind: BudgetKind) => emptyOpen[kind] ?? !hideEmpty;
  const toggleEmpty = (kind: BudgetKind) => {
    const shown = emptyShown(kind);
    emptyReveal.mark(new Set(), new Set(shown ? [] : [kind]));
    setEmptyOpen((prev) => ({ ...prev, [kind]: !shown }));
  };

  /**
   * Правка плана (issue #106): в текущем месяце и дальше план ячейки
   * открывается окном с суммой и копированием на другие месяцы, а шапка
   * месяца копирует план всего месяца.
   *
   * Якорь окна — сама нажатая ячейка, а не ref на каждую из сотен: окно одно,
   * и при открытии достаточно запомнить, от чего его рисовать. Для шапки это
   * важно вдвойне: нажимают её двойника, а не настоящую.
   */
  const editableMonths =
    editableFrom && onSavePlans ? report.months.filter((m) => m >= editableFrom) : [];
  const [popoverAnchor, setPopoverAnchor] = useState<HTMLElement | null>(null);
  const [editing, setEditing] = useState<{ group: YearGroup; row: YearRow; month: number } | null>(
    null
  );
  const [copying, setCopying] = useState<string | null>(null);
  const planEditor = (group: YearGroup, row: YearRow, month: number) =>
    group.transfer || !editableMonths.includes(report.months[month])
      ? undefined
      : (anchor: HTMLElement) => {
          setPopoverAnchor(anchor);
          setEditing({ group, row, month });
        };
  const openCopy = (ym: string, anchor: HTMLElement) => {
    setPopoverAnchor(anchor);
    setCopying(ym);
  };
  const copyTargets = (ym: string) => {
    if (!editableFrom) return [];
    const targets = editableMonths.filter((m) => m !== ym);
    if (ym.endsWith("-12")) {
      for (let offset = 1; offset <= 12; offset++) {
        const target = shiftPeriod(ym, offset);
        if (target >= editableFrom) targets.push(target);
      }
    }
    return targets;
  };

  /** Всего колонок — для заголовков разделов на всю ширину. */
  const COLS = 1 + (report.months.length + 1) * SUB_COLUMNS.length;

  /**
   * Закреплённая шапка — тем же способом, что в отчёте «Доходы и расходы»
   * (см. подробный разбор в `ReportPage`).
   *
   * Коротко: `position: sticky` отсчитывается от ближайшего прокручиваемого
   * предка, а им здесь неизбежно оказывается обёртка с `overflow-x: auto` —
   * без неё сорока колонкам не прожить. По вертикали она не прокручивается,
   * прилипать не к чему. Поэтому шапку рисуем ДВАЖДЫ: настоящая живёт в
   * таблице и задаёт ширины, а поверх лежит её двойник в липкой обёртке,
   * которой ближайший прокручиваемый предок — сама страница.
   *
   * Отличие от отчёта одно: шапка тут в две строки — месяцы и тройки
   * «План · Факт · Разница», — поэтому ширины снимаются со ВТОРОЙ строки
   * (в первой ячейки на три колонки каждая) плюс со столбца статей.
   */
  const scrollerRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const cloneRef = useRef<HTMLDivElement>(null);
  const cloneClipRef = useRef<HTMLDivElement>(null);
  const [colWidths, setColWidths] = useState<number[]>([]);
  const [tableWidth, setTableWidth] = useState(0);
  const [cloneHeight, setCloneHeight] = useState(0);
  /**
   * Раздел, чьи статьи сейчас под закреплённой шапкой.
   *
   * У людей со ста статьями «Расходы» уезжают вверх на первом же экране, и
   * дальше непонятно, к чему относится строка. Прилепить сам заголовок раздела
   * нельзя: таблица живёт внутри обёртки с горизонтальной прокруткой, а для
   * `position: sticky` ближайшим прокручиваемым предком оказывается именно она
   * — по вертикали она не прокручивается, и прилипать не к чему (ровно поэтому
   * шапка колонок нарисована двойником). Поэтому название раздела показываем в
   * самом двойнике, в колонке «Статья», и меняем по мере прокрутки.
   */
  const [activeSection, setActiveSection] = useState<BudgetKind | null>(null);
  const expenseMark = useRef<HTMLSpanElement | null>(null);
  const incomeMark = useRef<HTMLSpanElement | null>(null);
  const endMark = useRef<HTMLSpanElement | null>(null);

  /**
   * Слежение за разделами: маячок в начале каждого и один в конце таблицы.
   *
   * Наблюдатель, а не обработчик прокрутки: он не будит отрисовку на каждый
   * пиксель и сам знает про верхнюю границу — её задаёт `rootMargin`, отступ
   * ровно на высоту закреплённой шапки.
   */
  useEffect(() => {
    const marks: [BudgetKind | null, HTMLSpanElement | null][] = [
      ["expense", expenseMark.current],
      ["income", incomeMark.current],
      [null, endMark.current],
    ];
    const nodes = marks.filter((m) => m[1]);
    if (nodes.length === 0) return;
    const headerPx = () => {
      const app = getComputedStyle(document.documentElement).getPropertyValue("--app-header-h");
      return (parseFloat(app) || 0) + cloneHeight;
    };
    // Положение ВСЕХ маячков меряем заново на каждом срабатывании, а не
    // запоминаем по пришедшим записям: пока таблица дорисовывается, маячок
    // «Доходов» может перепрыгнуть из-под шапки сразу за нижний край экрана —
    // пересечения при этом не меняются, записи не приходит, и в шапке
    // оставался бы «Доходы», хотя на экране расходы.
    const recompute = () => {
      const limit = headerPx() + 1;
      let current: BudgetKind | null = null;
      for (const [kind, el] of nodes) {
        if (el && el.getBoundingClientRect().top <= limit) current = kind;
      }
      setActiveSection(current);
    };
    const io = new IntersectionObserver(
      () => recompute(),
      { rootMargin: `-${Math.round(headerPx())}px 0px 0px 0px`, threshold: [0, 1] }
    );
    for (const [, el] of nodes) if (el) io.observe(el);
    return () => io.disconnect();
  }, [cloneHeight, report, colWidths]);


  const copyScroll = (from: HTMLElement | null, to: HTMLElement | null) => {
    if (from && to && to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft;
  };
  const rootRef = useRef<HTMLDivElement>(null);
  const syncScroll = () => {
    copyScroll(scrollerRef.current, cloneClipRef.current);
    // Тень у закреплённой «За год» — только когда под ней уже есть что-то
    // прокрученное. Атрибутом, а не состоянием: прокрутка не должна будить
    // перерисовку таблицы в сорок колонок.
    const root = rootRef.current;
    const sc = scrollerRef.current;
    const scrolled = String((sc?.scrollLeft ?? 0) > 0);
    if (root && root.dataset.scrolled !== scrolled) root.dataset.scrolled = scrolled;
    // …и у закреплённой справа — пока правее неё ещё есть непролистанные месяцы.
    const beforeEnd = String(!!sc && sc.scrollLeft < sc.scrollWidth - sc.clientWidth - 1);
    if (root && root.dataset.beforeEnd !== beforeEnd) root.dataset.beforeEnd = beforeEnd;
  };
  const syncBack = () => copyScroll(cloneClipRef.current, scrollerRef.current);

  const measure = () => {
    const table = tableRef.current;
    if (!table) return;
    const rows = table.querySelectorAll("thead tr");
    const next: number[] = [];
    const first = rows[0]?.querySelector("th");
    if (first) next.push(first.getBoundingClientRect().width);
    rows[1]?.querySelectorAll("th").forEach((th) => next.push(th.getBoundingClientRect().width));
    const w = table.getBoundingClientRect().width;
    const clone = cloneRef.current;
    if (clone) {
      const ch = clone.getBoundingClientRect().height;
      setCloneHeight((prev) => (Math.abs(prev - ch) < 0.5 ? prev : ch));
    }
    // Меняем состояние только при настоящем расхождении — замер бежит после
    // каждого рендера, и безусловный `set` крутил бы рендеры вечно. Сравниваем
    // по НАКОПЛЕННОМУ сдвигу: на сорока колонках систематическая разница «чуть
    // меньше допуска» складывается, и к правому краю двойник уезжает.
    setColWidths((prev) => {
      if (prev.length !== next.length) return next;
      let a = 0;
      let b = 0;
      for (let i = 0; i < next.length; i++) {
        a += prev[i];
        b += next[i];
        if (Math.abs(a - b) >= 0.5) return next;
      }
      return prev;
    });
    setTableWidth((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
    syncScroll();
  };

  // После каждого рендера: столбцы двигает всё — раскрыли подкатегории,
  // открыли спойлер пустых статей, приехали данные, сменился год.
  useLayoutEffect(measure);

  // …а наблюдатель и `resize` — для того, что рендера не вызывает: потянули
  // окно, доехали шрифты.
  useLayoutEffect(() => {
    const table = tableRef.current;
    const scroller = scrollerRef.current;
    if (!table || !scroller) return;
    const ro = new ResizeObserver(measure);
    ro.observe(table);
    ro.observe(scroller);
    window.addEventListener("resize", measure);
    void document.fonts?.ready.then(measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(syncScroll, [colWidths, tableWidth]);

  /**
   * Закрепление «За год» на широком экране: три её колонки липнут сразу за
   * «Статьёй», каждая со своим отступом слева — сумма ширин тех, что левее.
   * Ширины те же, что снимает `measure` для двойника шапки, так что строки,
   * шапка и двойник стоят вровень. До первого замера отступов нет, и колонка
   * просто стоит на месте.
   *
   * Ниже `lg` не закрепляем: статья и год вместе заняли бы полэкрана.
   */
  const pinProps = (slot: Slot | undefined, i: number) => {
    if (slot !== "year") return { className: "", style: undefined };
    // Край блока у первого месяца — чертой всегда, когда год в начале: иначе
    // между ним и январём не было бы границы (у января своей черты нет).
    const startEdge = yearFirst && i === SUB_COLUMNS.length - 1;
    const edge = startEdge ? "year-edge" : "";
    if (!yearPinned) return { className: `year-col ${edge}`, style: undefined };
    const sum = (ws: number[]) => ws.reduce((s, w) => s + w, 0);
    const n = colWidths.length;
    if (yearFirst) {
      const left = n > i ? sum(colWidths.slice(0, i + 1)) : undefined;
      return {
        className: `year-col lg:sticky lg:z-[1] ${edge} ${startEdge ? "year-pin-start" : ""}`,
        style: left !== undefined ? { left: `${left}px` } : undefined,
      };
    }
    // В конце — липнет к правому краю: отступ справа — сумма ширин тех
    // колонок года, что правее этой (год — три последних колонки таблицы).
    const right =
      n >= SUB_COLUMNS.length ? sum(colWidths.slice(n - SUB_COLUMNS.length + i + 1)) : undefined;
    return {
      className: `year-col lg:sticky lg:z-[1] ${i === 0 ? "year-edge-end year-pin-end" : ""}`,
      style: right !== undefined ? { right: `${right}px` } : undefined,
    };
  };

  /** Первый месяц сразу за закреплённым годом — без своей черты слева. */
  const firstSlot = (i: number): Slot | undefined =>
    yearFirst && i === 0 ? "first" : undefined;
  /** Итог года — до месяцев или после, по настройке. */
  const withYear = (year: React.ReactNode, months: React.ReactNode) => (
    <>
      {yearFirst && year}
      {months}
      {!yearFirst && year}
    </>
  );

  /**
   * Прокрутка к текущему месяцу — один раз на год (issue #106). У левого края
   * встаёт ПРОШЛЫЙ месяц, текущий — вторым: в начале месяца он почти пуст, а
   * сравнивают его с только что закрытым. Прошлые и будущие годы открываются с
   * января. Обновление данных год не меняет — и то, что человек пролистал
   * руками, никуда не прыгает.
   */
  const autoScrolledFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    const table = tableRef.current;
    const scroller = scrollerRef.current;
    if (!table || !scroller || colWidths.length === 0) return;
    // Смена места «За год» двигает месяцы — прокручиваем заново.
    const scrollKey = `${report.year} ${yearFirst}`;
    if (autoScrolledFor.current === scrollKey) return;
    autoScrolledFor.current = scrollKey;
    const idx = currentYm ? report.months.indexOf(currentYm) : -1;
    const heads = table.querySelectorAll<HTMLElement>("thead tr:first-child > th");
    // Меряем от нулевой прокрутки: закреплённая колонка, уже сдвинутая
    // прокруткой, дала бы свой `offsetLeft` вместе со сдвигом.
    scroller.scrollLeft = 0;
    const firstMonth = yearFirst ? 2 : 1;
    const target = heads[firstMonth + Math.max(0, idx - 1)];
    if (idx <= 0 || !target) {
      scroller.scrollLeft = 0;
    } else {
      // Закреплённое слева закрывает часть прокрутки — отступаем на его ширину.
      const yearHead = yearFirst ? heads[1] : undefined;
      const pinned =
        yearHead && getComputedStyle(yearHead).position === "sticky"
          ? yearHead.offsetLeft + yearHead.offsetWidth
          : (heads[0]?.offsetWidth ?? 0);
      scroller.scrollLeft = Math.max(0, target.offsetLeft - pinned);
    }
    syncScroll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colWidths, report.year, currentYm, yearFirst]);

  /**
   * Тройка ячеек одного месяца. Клик живёт на ФАКТЕ: за ним стоят операции, а
   * за планом и разницей — ничего, что можно открыть.
   */
  const monthCells = (
    c: YearCell,
    kind: BudgetKind,
    label: string,
    key: string,
    onClick: (() => void) | null,
    opts: {
      strong?: boolean;
      /** Дописка к подсказке — например, сколько в этой сумме своего у категории. */
      note?: string;
      slot?: Slot;
      /** План этой ячейки можно править — открыть окно от нажатой кнопки. */
      onEditPlan?: (anchor: HTMLElement) => void;
    } = {}
  ) => {
    const { strong = false, note, slot, onEditPlan } = opts;
    const diff = displayDiff(c, kind);
    const empty = c.plan === 0 && c.fact === 0;
    const cls = `py-1.5 text-right tabular-nums whitespace-nowrap ${
      strong ? "font-medium" : ""
    }`;
    const pin = (i: number) => pinProps(slot, i);
    return (
      <Fragment key={key}>
        {/* Черта — на левом краю месяца, и в шапке, и в каждой строке: только
            так она читается сплошной линией. Отступы у крайних колонок больше
            обычных: без них черта прилипала к соседней «Разнице». */}
        <td {...pin(0)}
          {...(onEditPlan ? tableRowMenu<HTMLTableCellElement>([{ label: "Изменить план", icon: Pencil, run: onEditPlan }], false) : {})}
          className={`${cls} ${edgeOf(slot)} text-muted ${pin(0).className}`}>
          {onEditPlan ? (
            // Подложка под курсором — как у факта: видно, что число нажимается.
            // На всю ширину колонки: пустой план — это один прочерк, и в него
            // одного попасть мышью трудно.
            <button
              type="button"
              onClick={(e) => onEditPlan(e.currentTarget)}
              aria-label={`Изменить план: ${label}`}
              className="w-full text-right rounded px-1 -mx-1 hover:bg-panel2/60 hover:text-accent"
            >
              {num(c.plan)}
            </button>
          ) : (
            num(c.plan)
          )}
        </td>
        <td {...pin(1)}
          {...(!empty && onClick ? tableRowMenu<HTMLTableCellElement>([{ label: "Показать операции", icon: List, run: onClick }], false) : {})}
          className={`${cls} px-2 ${pin(1).className}`}>
          {empty || !onClick ? (
            num(c.fact)
          ) : (
            <Tooltip
              content={
                // Те же три колонки, что и в таблице, только столбиком и с
                // цветом у разницы: одной фразой через точки подсказка
                // читалась как поток, а списком серых фраз — как пелена.
                <TooltipFacts
                  title={label}
                  facts={[
                    { label: "План", value: formatMoney(c.plan, base), icon: <Target /> },
                    {
                      label: "Факт",
                      value: formatMoney(c.fact, base),
                      icon: <Coins />,
                      strong: true,
                    },
                    {
                      label: "Разница",
                      value: formatMoney(diff, base, { signed: true }),
                      icon: <Scale />,
                      // Знак уже приведён к «больше нуля — хорошо».
                      tone: diff >= 0 ? "income" : "expense",
                      strong: true,
                    },
                  ]}
                  note={note && <span className="italic">{note}</span>}
                />
              }
            >
              <button
                type="button"
                onClick={onClick}
                className="rounded px-1 -mx-1 hover:bg-panel2/60 hover:text-accent"
              >
                {num(c.fact)}
              </button>
            </Tooltip>
          )}
        </td>
        {/* Знак разницы уже приведён к «больше нуля — хорошо», поэтому цвет
            зависит только от него, а не от того, доход это или расход. */}
        <td
          {...pin(2)}
          className={`${cls} pl-2 pr-4 ${pin(2).className} ${
            empty || diff === 0
              ? "text-muted"
              : diff > 0
                ? "text-income"
                : "text-expense"
          }`}
        >
          {empty ? <span className="text-muted">—</span> : numberFormat.format(diff || 0)}
        </td>
      </Fragment>
    );
  };

  const dataRow = (
    row: YearRow,
    opts: {
      nested?: boolean;
      last?: boolean;
      group?: string;
      own?: YearRow;
      /** Категория, к которой относится строка, — для правки плана. */
      owner: YearGroup;
      /** Строка появилась от раскрытия — проявляется. */
      reveal?: boolean;
    }
  ) => {
    const rowYear = monthCells(
      { plan: row.plan, fact: row.fact },
      row.kind,
      `${row.subcategory ?? row.category} · За год`,
      "год",
      null,
      { strong: true, slot: "year" }
    );
    return (
    // Подсветка всей строки под курсором: у таблицы под сорок колонок, и вести
    // глаз от названия статьи до нужного месяца без опоры не получалось.
    // Закреплённый первый столбец красится отдельно и НЕПРОЗРАЧНЫМ цветом:
    // под ним при прокрутке уезжают ячейки этой же строки, и полупрозрачная
    // подсветка показала бы их насквозь.
    <tr key={row.key} className={`group hover:bg-panel2${opts.reveal ? " animate-tree-row" : ""}`}>
      {/* Подкатегория — строкой под родителем с уголком и приглушённым именем,
          как в дереве любой таблицы; числа — обычным цветом. */}
      <th
        scope="row"
        {...(opts.group === undefined ? {} : tableRowMenu<HTMLTableCellElement>([
          { label: expanded.has(opts.group) ? "Свернуть подкатегории" : "Показать подкатегории", icon: expanded.has(opts.group) ? ChevronUp : ChevronDown, run: () => toggle(opts.group!) },
        ], false))}
        className={`sticky left-0 bg-panel group-hover:bg-panel2 text-left font-normal px-2 py-1.5 ${
          opts.nested ? "relative text-muted" : ""
        }`}
        style={opts.nested ? { paddingLeft: treeIndent(1) } : undefined}
      >
        {opts.nested && <TreeElbow depth={1} last={!!opts.last} />}
        <div className="flex items-center gap-2 min-w-0">
          {opts.group !== undefined ? (
            <ExpandChevron
              open={expanded.has(opts.group)}
              onToggle={() => toggle(opts.group!)}
              label={expanded.has(opts.group) ? "Свернуть подкатегории" : "Показать подкатегории"}
            />
          ) : (
            !opts.nested && <span className="w-4 shrink-0" aria-hidden />
          )}
          {row.subcategory && row.category === TRANSFER_CATEGORY ? (
            // У переводов подкатегория — это счёт по ту сторону, а не тег.
            // Логотип банка тут узнаётся мгновенно, кружок категории — нет.
            <AccountLogo title={row.subcategory} size={20} />
          ) : row.subcategory ? (
            <CategoryDot category={row.subcategory} parent={row.category} size="w-5 h-5" />
          ) : (
            <CategoryDot category={row.category} size="w-5 h-5" />
          )}
          <span className="truncate">{row.subcategory ?? row.category}</span>
        </div>
      </th>
      {yearFirst && rowYear}
      {row.cells.map((c, i) => {
        // Своё у категории — только в подсказке. Отдельной строкой оно было
        // дублем названия (так же сделано в самом Дзен-мани), но объяснять
        // расхождение между итогом категории и суммой её подкатегорий чем-то
        // надо: иначе непонятно, откуда лишние деньги.
        const own = opts.own?.cells[i];
        const note =
          own && (own.plan !== 0 || own.fact !== 0)
            ? `Из них своих ${formatMoney(own.fact, base)}`
            : undefined;
        return monthCells(
          c,
          row.kind,
          `${row.subcategory ?? row.category} · ${monthLabel(report.months[i])}`,
          report.months[i],
          () => onOpenCell(row.category, row.subcategory, report.months[i], row.kind),
          { note, slot: firstSlot(i), onEditPlan: planEditor(opts.owner, row, i) }
        );
      })}
      {!yearFirst && rowYear}
    </tr>
    );
  };

  /**
   * Статьи с движением за год и статьи без него — в списке они идут порознь.
   *
   * Статья с НАЗНАЧЕННОЙ операцией считается живой: операции ещё не было по
   * определению, но дата и сумма известны — прятать её значит прятать ровно то,
   * ради чего строка и появилась.
   */
  const shows = (g: YearGroup) => rowIsLive(g.total);
  const liveGroups = (section: YearSection) => section.groups.filter(shows);
  const emptyGroups = (section: YearSection) => section.groups.filter((g) => !shows(g));
  const visibleGroups = (section: YearSection) =>
    emptyShown(section.kind) ? section.groups : liveGroups(section);
  /** План спрятанных статей — он всё равно учтён в итоге раздела. */
  const emptyPlan = (section: YearSection) =>
    emptyGroups(section).reduce((s, g) => s + g.total.plan, 0);

  /**
   * Подкатегории категории — с тем же фильтром, что и сами категории.
   *
   * Прятать только категории целиком мало: у живой категории подкатегория без
   * единой операции за год — та же строка из прочерков, просто на уровень
   * ниже. Открывается тем же переключателем «Статьи без операций».
   *
   * Фильтр ТОТ ЖЕ, что у категорий, — вместе с назначенными операциями. Раньше
   * подкатегории отбирались только по факту, и статья, у которой на месяц
   * назначена оплата и больше ничего, пропадала со страницы, хотя её сумма
   * входила в план категории: «статья не вывелась, а в общем итоге есть».
   */
  const subsOf = (g: YearGroup) =>
    emptyShown(g.total.kind) ? g.subs : g.subs.filter(rowIsLive);

  /** Строка категории и, если раскрыта, её подкатегории. */
  const groupRows = (g: YearGroup, reveal = false) => {
    const subs = subsOf(g);
    const key = `${g.total.kind} ${g.category}`;
    const subsReveal = reveal || subReveal.isOpenedNow(key);
    return (
      <Fragment key={g.category}>
        {dataRow(g.total, {
          group: subs.length > 0 ? key : undefined,
          own: subs.length > 0 ? g.parent : undefined,
          owner: g,
          reveal,
        })}
        {subs.length > 0 &&
          expanded.has(key) &&
          subs.map((s, i) =>
            dataRow(s, { nested: true, last: i === subs.length - 1, owner: g, reveal: subsReveal })
          )}
      </Fragment>
    );
  };

  /**
   * Служебная строка (заголовок раздела, спойлер пустых статей): подпись — в
   * закреплённой колонке «Статья», дальше продолжение колонки «За год» и одна
   * ячейка на все месяцы.
   *
   * Одной ячейкой на всю ширину было нельзя: `sticky` не сдвигает ячейку шире
   * самой прокрутки, и стоило пролистать к текущему месяцу, как «Расходы»
   * уезжали за левый край. А разрыв в фоне «За год» рвал бы колонку на куски.
   */
  const serviceRow = (
    key: string,
    first: React.ReactNode,
    opts: { heading?: boolean; yearPlan?: React.ReactNode; rest?: React.ReactNode } = {}
  ) => {
    const pad = opts.heading ? "pt-4 pb-1" : "py-2";
    return (
      <tr key={key}>
        <th
          scope={opts.heading ? "rowgroup" : "row"}
          className={`sticky left-0 bg-panel text-left px-2 ${pad} ${
            opts.heading ? "font-semibold" : "font-normal"
          }`}
        >
          {first}
        </th>
        {!yearFirst && (
          <td colSpan={COLS - 1 - SUB_COLUMNS.length} className={`${pad} px-2`}>
            {opts.rest}
          </td>
        )}
        {SUB_COLUMNS.map((s, i) => {
          const pin = pinProps("year", i);
          return (
            <td
              key={s}
              style={pin.style}
              className={`${pad} text-right tabular-nums whitespace-nowrap text-xs text-muted ${
                i === 0 ? GROUP_EDGE : i === SUB_COLUMNS.length - 1 ? "pl-2 pr-4" : "px-2"
              } ${pin.className}`}
            >
              {i === 0 ? opts.yearPlan : null}
            </td>
          );
        })}
        {yearFirst && (
          <td colSpan={COLS - 1 - SUB_COLUMNS.length} className={`${pad} px-2`}>
            {opts.rest}
          </td>
        )}
      </tr>
    );
  };

  const sectionBody = (section: YearSection, heading: string) => (
    <tbody className="divide-y divide-border/60">
      {serviceRow(
        "heading",
        <>
          {/* Маячок начала раздела — по нему шапка узнаёт, чьи статьи сейчас
              под ней. Пустой и невидимый: рисовать нечего, важно только место. */}
          <span
            ref={section.kind === "expense" ? expenseMark : incomeMark}
            aria-hidden
            className="block h-0"
          />
          {/* Шеврон раскрывает подкатегории всего раздела. Если раскрывать
              нечего — ни у одной категории нет подкатегорий, — кнопки нет
              вовсе, а не висит неработающей. */}
          {sectionKeys(section).length > 0 ? (
            <span className="flex items-center gap-2">
              <ExpandChevron
                open={sectionExpanded(section)}
                onToggle={() => toggleSection(section)}
                label={
                  sectionExpanded(section)
                    ? `Свернуть подкатегории: ${heading}`
                    : `Раскрыть подкатегории: ${heading}`
                }
              />
              {/* Цветом стороны — только название раздела, суммы обычные. */}
              <span className={section.kind === "expense" ? "text-expense" : "text-income"}>
                {heading}
              </span>
            </span>
          ) : (
            <span className={section.kind === "expense" ? "text-expense" : "text-income"}>
              {heading}
            </span>
          )}
        </>,
        { heading: true }
      )}
      {section.groups.length === 0 &&
        serviceRow(
          "nothing",
          <span className="text-muted whitespace-nowrap">За этот год ничего нет.</span>
        )}
      {liveGroups(section).map((g) => groupRows(g))}
      {/* Статья с планом, но без единой операции за год — это строка, в которой
          нечего читать. Она никуда не девается: разделитель говорит, сколько
          таких статей, и открывает их. Итоги раздела всегда считаются по всем
          статьям, включая скрытые. */}
      {emptyGroups(section).length > 0 && (
        <>
          {serviceRow(
            "empty",
            <button
              type="button"
              onClick={() => toggleEmpty(section.kind)}
              aria-expanded={emptyShown(section.kind)}
              className="flex items-center gap-2 text-xs text-muted hover:text-text whitespace-nowrap"
            >
              <ChevronDown
                className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                  emptyShown(section.kind) ? "" : "-rotate-90"
                }`}
              />
              Без операций за год · {emptyGroups(section).length}
            </button>,
            {
              // План скрытых статей называем прямо — в колонке плана за год: он
              // входит в «Итого», и без этой цифры итог не сходился бы с суммой
              // видимых строк.
              yearPlan:
                emptyPlan(section) > 0 ? (
                  <Tooltip content="План статей без операций — он учтён в итоге">
                    <span>{num(emptyPlan(section))}</span>
                  </Tooltip>
                ) : null,
              rest: <div className="h-px bg-border" />,
            }
          )}
          {emptyShown(section.kind) &&
            emptyGroups(section).map((g) => groupRows(g, emptyReveal.isOpenedNow(section.kind)))}
        </>
      )}
      <tr className="font-medium border-t-2 border-border">
        <th scope="row" className="sticky left-0 bg-panel text-left px-2 py-1.5">
          Итого {heading.toLowerCase()}
        </th>
        {withYear(
          monthCells(
            { plan: section.plan, fact: section.fact },
            section.kind,
            "Итого за год",
            "год",
            null,
            { strong: true, slot: "year" }
          ),
          section.totals.map((c, i) =>
            monthCells(
              c,
              section.kind,
              `Итого · ${monthLabel(report.months[i])}`,
              report.months[i],
              null,
              { strong: true, slot: firstSlot(i) }
            )
          )
        )}
      </tr>
      {/* Вторая строка итога — только когда переводы в разделе есть. Она про
          другой вопрос: не «сколько потрачено», а «сколько прошло по счетам». */}
      {hasTransfers(section) && (
        <tr className="font-medium text-muted">
          <th scope="row" className="sticky left-0 bg-panel text-left px-2 py-1.5 font-medium">
            {section.kind === "expense" ? "Расход" : "Доход"}, включая переводы
          </th>
          {withYear(
            monthCells(
              { plan: section.planAll, fact: section.factAll },
              section.kind,
              "Включая переводы, за год",
              "год",
              null,
              { strong: true, slot: "year" }
            ),
            section.totalsAll.map((c, i) =>
              monthCells(
                c,
                section.kind,
                `Включая переводы · ${monthLabel(report.months[i])}`,
                report.months[i],
                null,
                { strong: true, slot: firstSlot(i) }
              )
            )
          )}
        </tr>
      )}
    </tbody>
  );

  // По полным итогам — как и помесячные ячейки `report.delta`. Иначе годовой
  // столбец «Разница» не сошёлся бы с суммой своих же месяцев.
  const deltaPlan = report.income.planAll - report.expense.planAll;
  const deltaFact = report.income.factAll - report.expense.factAll;

  /** Строка дельты: тут «разница» — это отклонение факта от плана, а знак у
   *  самой дельты уже говорит «профицит или дефицит», поэтому цвет берём по
   *  значению, а не по знаку отклонения. */
  const deltaCells = (c: YearCell, key: string, slot?: Slot) => {
    const cls = "py-1.5 text-right tabular-nums whitespace-nowrap font-medium";
    const empty = c.plan === 0 && c.fact === 0;
    const pin = (i: number) => pinProps(slot, i);
    return (
      <Fragment key={key}>
        <td {...pin(0)} className={`${cls} ${edgeOf(slot)} text-muted ${pin(0).className}`}>
          {num(c.plan)}
        </td>
        <td
          {...pin(1)}
          className={`${cls} px-2 ${pin(1).className} ${
            empty ? "" : c.fact >= 0 ? "text-income" : "text-expense"
          }`}
        >
          {num(c.fact)}
        </td>
        <td {...pin(2)} className={`${cls} pl-2 pr-4 text-muted ${pin(2).className}`}>
          {empty ? num(0) : numberFormat.format(displayDiff(c, "income") || 0)}
        </td>
      </Fragment>
    );
  };

  /**
   * Две строки шапки. Рисуются и в таблице, и в двойнике — из одного места,
   * иначе они однажды разъедутся.
   *
   * В двойнике кнопка подсказки убрана из обхода с клавиатуры и от читалок
   * (`aria-hidden` на всей обёртке): для них есть настоящая шапка, а два
   * одинаковых заголовка подряд только запутали бы.
   */
  /** Шапка «За год» на три колонки. В начале — с краем закреплённого блока. */
  const yearHead = (
    <th
      colSpan={SUB_COLUMNS.length}
      // Ячейка на все три колонки: справа она липнет вплотную к краю, а не
      // с отступом первой из своих колонок.
      style={{
        ...(yearFirst || !yearPinned ? pinProps("year", 0).style : { right: "0px" }),
        zIndex: 14,
      }}
      className={`head-type px-1 pt-2 pb-0.5 text-center !font-semibold !text-text border-l border-border ${
        yearFirst ? "year-edge" : ""
      } ${yearFirst && yearPinned ? "year-pin-start" : ""} ${pinProps("year", 0).className}`}
    >
      За год
    </th>
  );

  const headerRows = (forClone: boolean) => (
    <>
      <tr>
        <th
          rowSpan={2}
          className="head-type sticky left-0 z-[15] bg-panel text-left px-2 py-2 min-w-[13rem] align-bottom"
        >
          {/* Пояснение к колонкам — в подсказке, а не строкой над таблицей:
              читают его один раз, а место оно занимало всегда. */}
          <span className="inline-flex items-center gap-1.5">
            Статья
            {/* Какой раздел сейчас под шапкой. Только в двойнике: он и есть та
                полоса, что остаётся на экране, когда «Расходы» уехали вверх. */}
            {forClone && activeSection && (
              <Badge tone={activeSection === "income" ? "income" : "expense"} className="normal-case tracking-normal">
                {activeSection === "income" ? "Доходы" : "Расходы"}
              </Badge>
            )}
            <InfoPopover label="Как читать таблицу" focusable={!forClone}>
              <p>
                Суммы в {currencySymbol(base)}. «Разница» у расходов — сколько осталось до
                плана, у доходов — насколько план перевыполнен; больше нуля
                везде значит «хорошо».
              </p>
            </InfoPopover>
          </span>
        </th>
        {/* «За год» — сразу за статьёй, а не после декабря: итог года читается
            рядом с названием, а на широком экране ещё и не уезжает при
            прокрутке месяцев (issue #106). */}
        {yearFirst && yearHead}
        {report.months.map((m, i) => (
          <th
            key={m}
            colSpan={SUB_COLUMNS.length}
            className={`group/month head-type bg-panel px-1 pt-2 pb-0.5 text-center ${
              firstSlot(i) === "first" ? "" : "border-l border-border/60"
            } ${m === currentYm ? "!text-accent !font-semibold" : ""}`}
          >
            <span className="relative inline-flex items-center">
              {/* Полное название: тройка колонок под ним всё равно шире
                  любого месяца, и сокращать было незачем. Год убираем — он
                  один на всю таблицу и назван в шапке страницы. */}
              {monthLabelFull(m).replace(/\s\d+ г\.$/, "")}
              {/* Копия плана месяца — значком под курсором: двенадцать
                  постоянных значков в шапке читались бы рябью. Сбоку от
                  названия и вне потока, чтобы название не сдвигалось. */}
              {onCopyMonth && copyTargets(m).length > 0 && (
                <span className="absolute left-full ml-1 opacity-0 group-hover/month:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                  <Tooltip content="Копировать план месяца на другие месяцы">
                    <button
                      type="button"
                      onClick={(e) => openCopy(m, e.currentTarget)}
                      tabIndex={forClone ? -1 : undefined}
                      aria-label={`Копировать план месяца: ${monthLabelFull(m)}`}
                      className="btn-icon btn-icon-xs"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </Tooltip>
                </span>
              )}
            </span>
          </th>
        ))}
        {!yearFirst && yearHead}
      </tr>
      <tr className="text-muted">
        {(yearFirst ? ["год", ...report.months] : [...report.months, "год"]).map((m) =>
          SUB_COLUMNS.map((s, i) => {
            const slot: Slot | undefined =
              m === "год" ? "year" : firstSlot(report.months.indexOf(m));
            const pin = pinProps(slot, i);
            return (
              <th
                key={`${m} ${s}`}
                style={slot === "year" ? { ...pin.style, zIndex: 14 } : undefined}
                className={`head-type pb-1.5 text-right min-w-[5rem] border-b border-border ${
                  slot === "year" ? "" : "bg-panel"
                } ${pin.className} ${
                  i === 0 ? edgeOf(slot) : i === SUB_COLUMNS.length - 1 ? "pl-2 pr-4" : "px-2"
                }`}
              >
                {s}
              </th>
            );
          })
        )}
      </tr>
    </>
  );

  return (
    // `card-tray`, а не `card`: двойной кант, как у всех крупных блоков
    // сервиса. Честная пара «обойма + ядро» тут не годится — таблица держит
    // липкую шапку, и лишняя обёртка с прокруткой её бы сломала; `card-tray`
    // рисует тот же кант одним элементом, толстой границей внутрь.
    //
    // `overflow-clip`, а НЕ `overflow-hidden`: скруглённые углы карточки надо
    // вернуть — непрозрачные ячейки шапки закрашивают их, — но `hidden` сделал
    // бы карточку контейнером прокрутки и убил бы закрепление.
    <div ref={rootRef} className="card-tray overflow-clip">
      {/* Двойник шапки: липнет под шапку приложения, пока таблица на экране.
          Лежит ПЕРЕД таблицей и вынут из потока отрицательным отступом ниже,
          поэтому до прокрутки стоит ровно на месте настоящей шапки.
          `select-none` — чтобы выделение таблицы не забирало заголовки дважды. */}
      <div
        ref={cloneRef}
        className="sticky z-20 select-none"
        style={{ top: "var(--app-header-h)" }}
        aria-hidden
      >
        {/* Прокрутка настоящая, а не только программная: иначе жест вбок по
            закреплённой полосе на телефоне не двигал бы ничего. Полосу прячем —
            она уже есть у таблицы. */}
        <div
          ref={cloneClipRef}
          className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onScroll={syncBack}
        >
          <table
            className="meter-list border-separate border-spacing-0"
            style={{
              tableLayout: "fixed",
              width: tableWidth > 0 ? `${tableWidth}px` : undefined,
            }}
          >
            <colgroup>
              {colWidths.map((w, i) => (
                <col key={i} style={{ width: `${w}px` }} />
              ))}
            </colgroup>
            <thead>{headerRows(true)}</thead>
          </table>
        </div>
      </div>
      <div
        ref={scrollerRef}
        className="overflow-x-auto"
        style={cloneHeight > 0 ? { marginTop: `${-cloneHeight}px` } : undefined}
        onScroll={syncScroll}
      >
      <table
        ref={tableRef}
        className="meter-list w-full border-separate border-spacing-0"
      >
        <thead>{headerRows(false)}</thead>
        {sectionBody(report.expense, "Расходы")}
        {sectionBody(report.income, "Доходы")}
        <tfoot>
          <tr className="border-t-2 border-border">
            {/* Не «Дельта»: в этой же таблице «Разница» — это колонка внутри
                месяца, и одно слово на две разные величины путало бы. Полное
                «Доходы − расходы» читается без легенды и совпадает по смыслу с
                карточкой месяца и показателем дашборда. */}
            <th scope="row" className="sticky left-0 bg-panel text-left px-2 py-1.5 font-medium">
              {/* Конец статей: ниже него подпись раздела в шапке уже не нужна.
                  Маячок ВНУТРИ ячейки: голый span между <tr> и <th> — это
                  недопустимая разметка, браузер выносит его из таблицы, и
                  ширины колонок разъезжаются с закреплённой шапкой. */}
              <span ref={endMark} aria-hidden className="block h-0" />
              Доходы − расходы
            </th>
            {withYear(
              deltaCells({ plan: deltaPlan, fact: deltaFact }, "год", "year"),
              report.delta.map((c, i) => deltaCells(c, report.months[i], firstSlot(i)))
            )}
          </tr>
        </tfoot>
      </table>
      </div>
      {editing && onSavePlans && (
        <PlanCellPopover
          anchorRef={{ current: popoverAnchor }}
          title={
            editing.row.subcategory
              ? `${editing.row.category} › ${editing.row.subcategory}`
              : editing.row.category
          }
          ym={report.months[editing.month]}
          initial={editing.row.cells[editing.month].plan}
          subsPlan={
            editing.row === editing.group.total
              ? editing.group.total.cells[editing.month].plan -
                editing.group.parent.cells[editing.month].plan
              : 0
          }
          base={base}
          targets={copyTargets(report.months[editing.month])}
          onSave={(amount, copyTo) => {
            const targets = amount === editing.row.cells[editing.month].plan
              ? copyTo
              : [report.months[editing.month], ...copyTo];
            const reports = copyTo.some((month) => !report.months.includes(month))
              ? [report, buildYearReport(report.year + 1)]
              : [report];
            onSavePlans(rowPlanEdits(reports, editing.group, editing.row, amount, targets));
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {copying && onCopyMonth && (
        <MonthCopyPopover
          anchorRef={{ current: popoverAnchor }}
          source={copying}
          targets={copyTargets(copying)}
          onCopy={(copyTo) => onCopyMonth(copying, copyTo)}
          onClose={() => setCopying(null)}
        />
      )}
    </div>
  );
}
