import { useAmountColumns } from "../hooks/useAmountColumns";
import { useRangeToggle } from "../hooks/useRangeToggle";
import type { SelectGesture } from "../lib/rangeSelection";
import { accountKeyOf, txAccountKey } from "../lib/accountKey";
import { adjacentOperation, compareOperationDates } from "../lib/operationOrder";
import { AccountName } from "../components/AccountName";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  Plus,
  Pencil,
  Trash2,
  Eye,
  Scale,
  ListChecks,
  List,
  ArrowUp,
  ArrowDown,
  ArrowLeftRight,
  Undo2,
  HandCoins,
  Calendar,
  Coins,
  PiggyBank,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useDataStore } from "../store/useDataStore";
import { useEditsStore, type TransactionEdit } from "../store/useEditsStore";
import { useDraftsStore } from "../store/useDraftsStore";
import { useDeletedStore } from "../store/useDeletedStore";
import { useSearchParams } from "react-router-dom";
import { applyFilters, FILTER_NONE, useFiltersStore } from "../store/useFiltersStore";
import { useRegisterFilters } from "../hooks/useRegisterFilters";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { useZenmoneyStore, getLiveAccountsFromCache } from "../store/useZenmoneyStore";
import { confirm, useConfirmStore } from "../store/useConfirmStore";
import { pluralRu } from "../lib/plural";
import { EditTransactionModal } from "../components/EditTransactionModal";
import { Checkbox } from "../components/Checkbox";
import {
  OperationActions,
  OperationAmount,
  OperationCategory,
  OperationPayee,
  OperationComment,
  OperationTime,
} from "../components/operations/OperationCells";
import { operationMarkClass } from "../lib/operationMarks";
import { TONE_CLASS } from "../components/table/tableKit";
import { SplitTransactionModal } from "../components/SplitTransactionModal";
import { MakeRecurringModal } from "../components/operations/MakeRecurringModal";
import { MergeSelectionAction } from "../components/operations/MergeSelectionAction";
import { PlannedBar, PlannedFeedList } from "../components/operations/PlannedFeedSection";
import { usePlanRows } from "../hooks/usePlanRows";
import { usePlannedFeed } from "../hooks/usePlannedFeed";
import { plannedAsTransaction, type PlannedOp } from "../lib/plannedOps";
import { useDisplayStore } from "../store/useDisplayStore";
import { useSplitTransaction } from "../hooks/useSplitTransaction";
import { useColumnResize, type ResizeColumn } from "../hooks/useColumnResize";
import { BulkEditModal } from "../components/BulkEditModal";
import { deleteWithUndo } from "../lib/undoable";
import { kindTotals, transferTotals, zenPeriodTotals } from "../lib/aggregations";
import { useOffBalanceExcluded } from "../hooks/useInBalanceTransactions";
import { useAccountDirectory } from "../hooks/useAccountDirectory";
import { parseDebtKey } from "../lib/debtFilter";
import { EmptyState } from "../components/EmptyState";
import { GlobalFilters } from "../components/GlobalFilters";
import { Popover } from "../components/Popover";
import { PageHeader } from "../components/PageHeader";
import { StatCell, StatRow } from "../components/SectionCard";
import { formatMoney, formatNum, payeeSearchText } from "../lib/format";
import { ScopedSearchInput, type SearchScope } from "../components/operations/ScopedSearchInput";
import { operationTone } from "../lib/txKindStyle";
import { FileExportMenu } from "../components/FileExportMenu";
import { OperationContextMenu } from "../components/operations/OperationContextMenu";
import { useOperationContextMenu } from "../hooks/useOperationContextMenu";
import { escapeLayerCount } from "../lib/escapeStack";
import type { Transaction, TxKind } from "../types";
import { SectionEmpty } from "../components/SectionEmpty";
import { SortMenu, type SortOption } from "../components/SortMenu";
import { SelectionBar } from "../components/SelectionBar";
import { DayHeader } from "../components/operations/DayHeader";
import {
  LazyListFooter,
  ListHeadCell,
  OperationListHead,
  OperationListRow,
  OperationListTray,
} from "../components/operations/OperationList";
import { parseTextQuery, txQueryFields } from "../lib/textQuery";
import { TOUR_OP_EVENT } from "../lib/tour";

type SortMode = "date-desc" | "date-asc" | "amount-desc" | "amount-asc";

/** Sort options for the compact sort menu. `icon` is the button glyph
 *  (calendar vs coins), `dir` picks the arrow. */
const SORT_OPTIONS: SortOption<SortMode>[] = [
  { value: "date-desc", label: "Дата ↓", icon: Calendar, dir: "desc" },
  { value: "date-asc", label: "Дата ↑", icon: Calendar, dir: "asc" },
  { value: "amount-desc", label: "Сумма ↓", icon: Coins, dir: "desc" },
  { value: "amount-asc", label: "Сумма ↑", icon: Coins, dir: "asc" },
];

/** The four operation kinds offered by the «Добавить» dropdown, in the order
 *  the menu shows them. Colours mirror `kindColorClass`. */
const ADD_OPTIONS: {
  kind: TxKind;
  label: string;
  Icon: typeof ArrowUp;
  color: string;
  /** Open the editor in «Долг» mode (a debt op rides on kind=transfer). */
  debt?: boolean;
}[] = [
  { kind: "expense", label: "Расход", Icon: ArrowDown, color: "text-expense" },
  { kind: "income", label: "Доход", Icon: ArrowUp, color: "text-income" },
  { kind: "refund", label: "Возврат", Icon: Undo2, color: "text-accent2" },
  { kind: "transfer", label: "Перевод", Icon: ArrowLeftRight, color: "text-muted" },
  { kind: "transfer", label: "Долг", Icon: HandCoins, color: "text-warn", debt: true },
];

/**
 * Column templates are defined as CSS grid-template-columns and applied to
 * every row + the header so widths can never drift between days/rows.
 * Комментарий — самый широкий столбец (2.5fr), все остальные tracks
 * фиксированы либо имеют minmax(0, Xfr), что разрешает `truncate` усекать
 * содержимое многоточием вместо растяжения колонки.
 *
 * Track order:
 *   FULL: date · category · payee · comment · account · amount · edit
 *   NODATE: (используется внутри group-by-day) то же самое без date
 */
// Leading 32px column = selection checkbox, следом 10px под точку «новая».
// Колонка есть у ВСЕХ строк, просто у просмотренных она пустая: так пометка
// ничего не сдвигает, а глазом читается вертикальной дорожкой — сразу видно,
// сколько нового и где оно кончается.
// Первая колонка — ровно под чекбокс (16 пикселей плюс по два по бокам). Была
// 32, и за ней стояла ещё одна, 10-пиксельная, под точку «новая операция» — со
// своими зазорами это давало 66 пикселей от края до категории при 16 пикселях
// видимого содержимого. Точка переехала на значок категории, полоса убрана.
//
// Колонки — списком, а сетку из них строит `useColumnResize`: при «Своей
// ширине столбцов» дорожки берут сохранённые ширины.
const OPS_COLUMNS: ResizeColumn[] = [
  { key: "select", size: "20px", resizable: false },
  { key: "date", label: "Дата", size: "84px" },
  { key: "category", label: "Категория", size: "minmax(0, 1.3fr)" },
  // Только при настройке «Столбец „Время“» (#139) — см. `opsColumns`.
  { key: "time", label: "Время", size: "56px" },
  { key: "account", label: "Счёт", size: "minmax(0, 1fr)" },
  { key: "payee", label: "Контрагент", size: "minmax(0, 1.3fr)" },
  { key: "comment", label: "Комментарий", size: "minmax(0, 2.6fr)" },
  { key: "amount", label: "Сумма", size: "140px" },
  // Четыре кнопки по 28 px и три зазора по 2 — 118 px. В 112 они выступали
  // на 6 px в поле строки.
  { key: "actions", size: "118px", resizable: false },
];
/** Колонки ленты: без даты — когда лента по дням, без времени — когда оно выключено. */
function opsColumns(byDate: boolean, time: boolean, hideActions: boolean): ResizeColumn[] {
  return OPS_COLUMNS.filter((c) => (c.key !== "date" || !byDate) && (c.key !== "time" || time) && (c.key !== "actions" || !hideActions));
}

const PAGE_SIZE = 100;

/**
 * "Операции" — сквозная лента всех операций, попадающих под глобальные
 * фильтры. По умолчанию отсортированы по дате (новые сверху) и
 * сгруппированы по дням ("Сегодня", "Вчера", полная дата).
 */
export function TransactionsPage() {
  const transactions = useDataStore((s) => s.transactions);
  const base = useDataStore((s) => s.rates.base);
  const deletedCount = useDeletedStore((s) => s.deletedIds.length);
  const purgeDeleted = useDataStore((s) => s.purgeDeleted);
  const zenToken = useZenmoneyStore((s) => s.token);
  const [trashOpen, setTrashOpen] = useState(false);
  const trashRef = useRef<HTMLDivElement>(null);

  /** Удалить окончательно — тот же вопрос и то же действие, что на странице
   *  «Удалённые»: безвозвратное удаление обязано спрашивать одинаково, откуда
   *  бы его ни запустили. Только без Дзен-мани: там удалённое хранит сам
   *  Дзен-мани, и стирать у нас нечего. */
  async function emptyTrash() {
    const n = deletedCount;
    if (n === 0) return;
    const ok = await confirm({
      title: "Удалить окончательно?",
      message: `${formatNum(n)} ${pluralRu(n, ["операция будет безвозвратно удалена", "операции будут безвозвратно удалены", "операций будут безвозвратно удалены"])} из локального хранилища — вернуть ${n === 1 ? "её" : "их"} будет нельзя.`,
      confirmLabel: "Удалить окончательно",
      tone: "danger",
    });
    if (!ok) return;
    await purgeDeleted();
  }
  const filters = useRegisterFilters();
  const selectedAccounts = useFiltersStore((s) => s.accounts);
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);

  // Месяц из ссылки (`/transactions?month=2026-08`) — по ней приходят с
  // главной, где весь экран про один месяц, и лента должна открыться за него,
  // а не за тот период, что остался с прошлого раза.
  //
  // Своего периода у ленты нет, она живёт на общем фильтре, — поэтому ссылка
  // именно ПЕРЕКЛЮЧАЕТ общий период, а не заводит второй, страничный. Ставим
  // один раз на приход по ссылке: дальше человек волен выбрать любой другой,
  // и повторно навязывать ему августовский мы не будем.
  const [searchParams] = useSearchParams();
  const monthParam = useMemo(() => {
    const q = searchParams.get("month");
    return q && /^\d{4}-\d{2}$/.test(q) ? q : null;
  }, [searchParams]);

  // По ссылке приходят с главной, а она считает ОТЧЁТНЫЙ месяц: открыть его
  // календарным значило бы показать не те операции, из которых сложилась сумма
  // в виджете.
  const setMonth = filters.setPeriodMonth;
  const appliedMonth = useRef<string | null>(null);
  useEffect(() => {
    if (!monthParam || appliedMonth.current === monthParam) return;
    appliedMonth.current = monthParam;
    setMonth(monthParam);
  }, [monthParam, setMonth]);

  // Без окна «Удалить?» — сразу, с плашкой «Отменить» (lib/undoable).
  const handleDelete = useCallback(async (tx: Transaction) => {
    await deleteWithUndo([tx.id]);
  }, []);

  const edits = useEditsStore((s) => s.edits);
  const editsLoaded = useEditsStore((s) => s.loaded);
  const hydrateEdits = useEditsStore((s) => s.hydrate);
  const setEdit = useEditsStore((s) => s.setEdit);
  const setEditMany = useEditsStore((s) => s.setEditMany);
  const setEditEach = useEditsStore((s) => s.setEditEach);
  const refresh = useDataStore((s) => s.refresh);
  useEffect(() => {
    if (!editsLoaded) hydrateEdits();
  }, [editsLoaded, hydrateEdits]);

  // Adding operations needs the live Zenmoney cache (account/tag ids), so
  // it's offered only in API mode. `drafts` are locally-created rows not yet
  // pushed — flagged in the list with a "не синхронизировано" badge.
  const apiConnected = useZenmoneyStore((s) => !!s.token);
  const drafts = useDraftsStore((s) => s.drafts);

  const [pageSearch, setPageSearch] = useState("");
  /**
   * Где ищет быстрый поиск: среди операций, прошедших общий фильтр, или по
   * всем — за всё время, по всем счетам и категориям. Выбор живёт, пока открыта
   * страница: поиск и так не сохраняется.
   */
  const [searchScope, setSearchScope] = useState<SearchScope>("filter");
  const [sortMode, setSortMode] = useState<SortMode>("date-desc");
  const [sortOpen, setSortOpen] = useState(false);
  const [editing, setEditing] = useState<Transaction | null>(null);
  /** Открыть редактор. Открыли — значит операцию посмотрели: снимаем пометку
   *  «новая» сразу, как это делает приложение Дзен-мани. */
  const openEditor = useCallback(
    (t: Transaction) => {
      setEditing(t);
      if (t.unseen) {
        void setEdit(t.id, { unseen: false }).then(() => refresh());
      }
    },
    [setEdit, refresh]
  );
  const [creating, setCreating] = useState<TxKind | null>(null);
  const [creatingDebt, setCreatingDebt] = useState(false);
  // Операция, с которой снимают копию (issue #78). Живёт отдельно от
  // `creating`: там выбирают вид с нуля, здесь форма открывается заполненной.
  const [copying, setCopying] = useState<Transaction | null>(null);
  const [splitting, setSplitting] = useState<Transaction | null>(null);
  const [recurring, setRecurring] = useState<Transaction | null>(null);
  const { target: contextTarget, show: showContext, close: closeContext } = useOperationContextMenu();
  const { applySplit } = useSplitTransaction();
  // Окно объединения выделенных открыто — Escape принадлежит ему.
  const [mergeOpen, setMergeOpen] = useState(false);
  // Лента «только запланированные» — как вкладка «Будущие» в Дзен-мани.
  // Включается кликом по строке «Запланировано» над лентой.
  const [plannedMode, setPlannedMode] = useState(false);
  // Только что вернулись из ленты планов — операции проявляются, а не
  // появляются рывком. При обычной загрузке страницы анимации нет.
  const [leftPlanned, setLeftPlanned] = useState(false);


  // ── «Добавить» dropdown: pick which kind of operation to create. ─────
  // Anchored to addMenuRef; opening/closing (outside-click, Esc, scroll) is
  // handled by <Popover>.
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const [exportOpen, setExportOpen] = useState(false);

  // ── Bulk selection + edit ──────────────────────────────────────────
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);

  // Escape снимает выделение. Ставим обработчик, только когда выделение есть и
  // сверху ничего не открыто: Escape всегда закрывает САМОЕ верхнее — окно,
  // диалог, меню, — и перехватывать его у них нельзя. Оба обработчика висят на
  // `window`, где `stopPropagation` соседей не глушит, поэтому разводим их не
  // порядком подписки, а условием.
  const confirmOpen = useConfirmStore((s) => s.isOpen);
  const anythingOnTop =
    Boolean(editing) ||
    Boolean(creating) ||
    Boolean(copying) ||
    bulkOpen ||
    mergeOpen ||
    trashOpen ||
    addMenuOpen ||
    exportOpen ||
    contextTarget !== null ||
    sortOpen ||
    confirmOpen;
  useEffect(() => {
    if (selected.size === 0 || anythingOnTop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && escapeLayerCount() === 0) setSelected(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected.size, anythingOnTop]);

  async function applyBulk(patch: TransactionEdit, commentAppend?: string) {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    if (commentAppend) {
      // «Дополнить»: append to each row's *current* comment individually, in a
      // single atomic store write (build all patches, then one setEditEach).
      const byId = new Map(transactions.map((t) => [t.id, t]));
      const patches: Record<string, TransactionEdit> = {};
      for (const id of ids) {
        const cur = (byId.get(id)?.comment || "").trim();
        const merged = cur ? `${cur} ${commentAppend}` : commentAppend;
        patches[id] = { ...patch, comment: merged };
      }
      await setEditEach(patches);
    } else {
      await setEditMany(ids, patch);
    }
    await refresh();
    setSelected(new Set());
    setBulkOpen(false);
  }

  async function deleteBulk() {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    await deleteWithUndo(ids);
    setSelected(new Set());
  }

  const filtered = useMemo(
    () => applyFilters(transactions, filters, monthStartDay),
    [transactions, filters, monthStartDay]
  );

  // Поле отвечает сразу, лента догоняет, когда браузер свободен: на большом
  // аккаунте отбор по всем операциям на каждую букву сбивал набор.
  const deferredSearch = useDeferredValue(pageSearch);
  const query = deferredSearch.trim();
  /** Подходит ли операция под быстрый поиск. Раскладка не важна — как в общем фильтре и списках. */
  const searchMatch = useMemo(() => {
    if (!query) return null;
    const parsed = parseTextQuery(query);
    return (t: Transaction) =>
      parsed.test(
        `${payeeSearchText(t)} ${t.comment} ${t.categoryFull} ${(t.extraCategories ?? []).join(" ")} ${t.account}`,
        t.comment,
        txQueryFields(t)
      );
  }, [query]);
  const inFilter = useMemo(
    () => (searchMatch ? filtered.filter(searchMatch) : filtered),
    [filtered, searchMatch]
  );
  /** Найденное по всем операциям — для варианта «Везде» и его счётчика. */
  const everywhere = useMemo(
    () => (searchMatch ? transactions.filter(searchMatch) : []),
    [transactions, searchMatch]
  );
  const searchAll = !!searchMatch && searchScope === "all";
  const searched = searchAll ? everywhere : inFilter;

  const sorted = useMemo(() => [...searched].sort(feedComparator(sortMode)), [searched, sortMode]);

  // ── Запланированные «В ленте» ─────────────────────────────────────────
  // Настройка «Запланированные в ленте» → «В ленте»: планы Дзен-мани стоят
  // среди операций на своих датах и проходят те же фильтры, что и операции, —
  // значит, и период: за отчётный месяц видны планы до его конца, за год — до
  // конца года, за всё время — все. В итоги, выделение и выгрузку планы не
  // входят: это ещё не деньги, а намерение.
  const inlinePlans = useDisplayStore((s) => s.feedPlanned && s.feedPlannedMode === "inline") && apiConnected;
  const planFeed = usePlannedFeed(deferredSearch);
  const planById = useMemo(() => {
    const m = new Map<string, PlannedOp>();
    if (inlinePlans) for (const p of planFeed.ops) m.set(p.id, p);
    return m;
  }, [planFeed.ops, inlinePlans]);
  const planTxs = useMemo(() => {
    if (!planById.size) return [];
    const all = [...planById.values()].map(plannedAsTransaction);
    // «Везде» — и планы без общего фильтра: все, что подходят под поиск.
    return searchAll ? all : applyFilters(all, filters, monthStartDay);
  }, [planById, filters, monthStartDay, searchAll]);
  /** Лента целиком: операции и, в режиме «В ленте», планы — одним порядком. */
  const feedRows = useMemo(
    () => (planTxs.length ? [...sorted, ...planTxs].sort(feedComparator(sortMode)) : sorted),
    [sorted, planTxs, sortMode]
  );

  // Titles of accounts marked «накопительный» in Zenmoney — needed for the
  // «Накопления» total (issue #42). Empty in CSV mode (no live accounts).
  //
  // ARCHIVED ones count too. Dropping them looks tidier (a closed account is
  // often seeded by its OPENING BALANCE and later emptied by a transfer, which
  // reads as a withdrawal with no matching deposit) — but it silently breaks
  // the issue's rule that a savings→savings transfer must net to zero: in real
  // data most such pairs are «архивный ↔ активный», so one leg would fall out
  // of the set and the transfer would count at full value. The metric is about
  // TRANSFERS, so opening balances are simply out of scope for it.
  const [savingsAccounts, setSavingsAccounts] = useState<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    getLiveAccountsFromCache().then((live) => {
      if (cancelled || !live) return;
      setSavingsAccounts(new Set(live.filter((a) => a.savings).map(accountKeyOf)));
    });
    return () => {
      cancelled = true;
    };
  }, [transactions]);

  /**
   * Счета, по которым считаются итоги, — как блок «Итоги за период» в ленте
   * Дзен-мани: выбранные в фильтре «Счета», а без выбора — счета в балансе.
   * Сама лента показывает всё; итоги — только движение денег этих счетов.
   */
  const offBalance = useOffBalanceExcluded();
  const accountDir = useAccountDirectory();
  const pickedAccounts = selectedAccounts.size > 0 && !selectedAccounts.has(FILTER_NONE);
  const insideTotals = useMemo(() => {
    if (pickedAccounts) {
      const set = new Set<string>();
      for (const k of accountDir.resolve(selectedAccounts)) set.add(parseDebtKey(k)?.account ?? k);
      return (key: string) => set.has(key);
    }
    return (key: string) => !offBalance?.has(key);
  }, [selectedAccounts, pickedAccounts, accountDir, offBalance]);

  const totals = useMemo(() => {
    const { inc, exp, xfer, xferIn, xferOut } = zenPeriodTotals(searched, insideTotals, pickedAccounts);
    const { savings } = transferTotals(searched, savingsAccounts);
    return { inc, exp, xfer, xferIn, xferOut, savings, net: inc - exp, count: searched.length };
  }, [searched, savingsAccounts, insideTotals, pickedAccounts]);
  // Счета выбраны в фильтре и через их границу ходили переводы: карточка
  // «Переводы» показывает, сколько пришло и ушло, а не перекладывание внутри.
  const borderTransfers = pickedAccounts && (totals.xferIn > 0 || totals.xferOut > 0);
  const transferAmount = borderTransfers ? totals.xferIn - totals.xferOut : totals.xfer;

  // Lazy reveal: render PAGE_SIZE rows initially; an IntersectionObserver at
  // the bottom of the list increases this by another PAGE_SIZE whenever the
  // sentinel scrolls into view. Drops to defaults whenever the underlying
  // sorted array changes (search/filter/sort) — done during render via the
  // "adjusting state based on prior props" pattern (avoids a setState-in-effect).
  const [prevSorted, setPrevSorted] = useState(sorted);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  if (sorted !== prevSorted) {
    // Массив пересобирается и при обычной правке операции: правка ложится
    // накладкой, список строится заново, идентичность ссылки теряется. Раньше
    // этого хватало, чтобы сбросить выделение и прокрутку, — выделил десять
    // строк, поправил одну, и выделение исчезло. Сравниваем СОСТАВ: тот же
    // набор строк в том же порядке — значит поменялось содержимое, а не
    // фильтр/поиск/сортировка, и трогать ничего не нужно.
    const sameRows =
      prevSorted.length === sorted.length &&
      prevSorted.every((t, i) => t.id === sorted[i].id);
    setPrevSorted(sorted);
    if (!sameRows) {
      setVisibleCount(PAGE_SIZE);
      // Выделение чистим не целиком, а от строк, которых в новом наборе уже
      // нет: под другим фильтром часть выделенного просто не видна.
      if (selected.size > 0) {
        const live = new Set(sorted.map((t) => t.id));
        const kept = new Set([...selected].filter((id) => live.has(id)));
        if (kept.size !== selected.size) setSelected(kept);
      }
    }
  }

  // Selection helpers computed over the full filtered+searched set (not
  // just the lazily-rendered slice), so "select all" covers everything
  // under the current filters.
  const allSelected = searched.length > 0 && selected.size === searched.length;
  const someSelected = selected.size > 0 && !allSelected;
  function toggleSelectAll() {
    setSelected(allSelected ? new Set() : new Set(searched.map((t) => t.id)));
  }

  /** Сколько среди выделенных «новых» — кнопку показываем только если есть что
   *  отмечать, и пишем в ней число, чтобы было понятно, на что она подействует. */
  const selectedUnseen = useMemo(
    () => searched.filter((t) => selected.has(t.id) && t.unseen).length,
    [searched, selected]
  );

  /** Снять пометку «новая» с выделенных. Правка ложится в ту же накладку, что и
   *  обычные изменения операции, и уезжает в облако как `viewed: true`. */
  async function markSeenBulk() {
    const ids = searched.filter((t) => selected.has(t.id) && t.unseen).map((t) => t.id);
    if (ids.length === 0) return;
    await setEditMany(ids, { unseen: false });
    await refresh();
  }

  // Sums (in base currency) of the currently-selected rows, split by kind — so
  // the bulk bar shows how much income / expense / transfer is in the selection.
  // Refunds subtract from expense, as everywhere else.
  const selectedTotals = useMemo(
    () => kindTotals(searched.filter((t) => selected.has(t.id))),
    [searched, selected]
  );

  const selectedTxs = useMemo(
    () => transactions.filter((t) => selected.has(t.id)),
    [transactions, selected]
  );

  const visible = useMemo(() => feedRows.slice(0, visibleCount), [feedRows, visibleCount]);
  // Диапазон через Shift — по порядку ленты, планы в выделение не входят.
  const selectableOrder = useMemo(
    () => feedRows.filter((t) => !planById.has(t.id)).map((t) => t.id),
    [feedRows, planById]
  );
  const toggleSelect = useRangeToggle(selectableOrder, setSelected);

  // Обучение открывает карточку первой операции ленты, чтобы показать значки
  // внизу, и само закрывает (`components/tour`). Без отметки «просмотрено»:
  // это была бы правка, которую человек не делал.
  const firstTx = useRef<Transaction | undefined>(undefined);
  useEffect(() => {
    firstTx.current = sorted[0];
  });
  useEffect(() => {
    const onTour = (e: Event) => {
      if ((e as CustomEvent<boolean>).detail) {
        const t = firstTx.current;
        if (t) setEditing((cur) => cur ?? t);
      } else setEditing(null);
    };
    window.addEventListener(TOUR_OP_EVENT, onTour);
    return () => window.removeEventListener(TOUR_OP_EVENT, onTour);
  }, []);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    if (visibleCount >= sorted.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisibleCount((n) => Math.min(n + PAGE_SIZE, sorted.length));
          }
        }
      },
      { rootMargin: "400px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleCount, sorted.length]);

  // Лента по дням — без колонки даты: дата стоит в шапке дня.
  const byDate = sortMode === "date-desc" || sortMode === "date-asc";
  const timeColumn = useDisplayStore((s) => s.timeColumn);
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  const columns = useMemo(() => opsColumns(byDate, timeColumn, hideActions), [byDate, timeColumn, hideActions]);
  const resize = useColumnResize("operations", useAmountColumns(columns), {
    mode: "grid",
  });
  // Строки планов в режиме «В ленте» — те же, что в ленте одних планов.
  const planRows = usePlanRows(resize.template, timeColumn);
  const renderPlan = (t: Transaction, grouped: boolean) => {
    const p = planById.get(t.id);
    return p ? planRows.renderRow(p, grouped) : null;
  };

  // Group by day only when sorted by date. Apply lazy slicing FIRST so groups
  // appear/grow incrementally as the user scrolls.
  const groupedByDay = useMemo(() => {
    if (!byDate) return null;
    const groups = new Map<string, Transaction[]>();
    for (const t of visible) {
      const ymd = t.date.slice(0, 10);
      let bucket = groups.get(ymd);
      if (!bucket) {
        bucket = [];
        groups.set(ymd, bucket);
      }
      bucket.push(t);
    }
    return Array.from(groups.entries());
  }, [visible, byDate]);

  if (transactions.length === 0) return <EmptyState />;

  const showingTail = visibleCount < feedRows.length;

  return (
    <div className="space-y-6">
      <PageHeader
        icon={ListChecks}
        title="Операции"
      />
      <GlobalFilters />

      <StatRow>
        <StatCell
          label="Доходы"
          value={formatMoney(totals.inc, base)}
          tone="income"
          icon={<ArrowUp className="w-4 h-4" />}
          tooltip={
            pickedAccounts
              ? "Поступления на выбранные в фильтре счета. Переводы с других счетов сюда не входят — они в «Переводах»"
              : "Как в Дзен-мани: поступления на счета в балансе и переводы на них с остальных счетов — с накопительных, кредитов, из долга"
          }
        />
        <StatCell
          label="Расходы"
          value={formatMoney(totals.exp, base)}
          tone="expense"
          icon={<ArrowDown className="w-4 h-4" />}
          tooltip={
            pickedAccounts
              ? "Траты с выбранных в фильтре счетов и комиссии переводов. Переводы на другие счета сюда не входят — они в «Переводах». Возвраты уменьшают расход"
              : "Как в Дзен-мани: траты со счетов в балансе, переводы с них на остальные счета — в накопления, на кредиты, в долг — и комиссии переводов. Возвраты уменьшают расход"
          }
        />
        <StatCell
          label="Разница"
          value={formatMoney(totals.net, base, { signed: true })}
          tone={totals.net >= 0 ? "income" : "expense"}
          icon={<Scale className="w-4 h-4" />}
        />
        <StatCell
          label="Переводы"
          value={formatMoney(transferAmount, base, { signed: borderTransfers })}
          tone={
            borderTransfers
              ? transferAmount > 0
                ? "income"
                : transferAmount < 0
                  ? "expense"
                  : "default"
              : "default"
          }
          note={
            borderTransfers
              ? `пришло ${formatMoney(totals.xferIn, base)}, ушло ${formatMoney(totals.xferOut, base)}`
              : undefined
          }
          icon={<ArrowLeftRight className="w-4 h-4" />}
          tooltip={
            pickedAccounts
              ? "Переводы между выбранными в фильтре счетами и другими: сколько пришло на них и сколько ушло с них. Это перекладывание своих денег, не доход и не расход"
              : "Переводы между счетами в балансе — перекладывание своих денег, не доход и не расход"
          }
        />
        <StatCell
          label="Накопления"
          value={formatMoney(totals.savings, base, { signed: true })}
          tone={totals.savings > 0 ? "income" : totals.savings < 0 ? "expense" : "default"}
          icon={<PiggyBank className="w-4 h-4" />}
          tooltip={
            savingsAccounts.size === 0
              ? "Нет счетов с признаком «накопительный»"
              : `Переводы НА накопительные счета минус переводы С них. Перевод между двумя накопительными даёт ноль. Учтено счетов: ${savingsAccounts.size} (включая архивные). Начальные остатки счетов не учитываются — только переводы.`
          }
        />
        <StatCell
          label="Операций"
          value={formatNum(totals.count)}
          icon={<List className="w-4 h-4" />}
          note={
            searchAll ? "по всем операциям" : searchMatch ? `из ${filtered.length} в фильтре` : undefined
          }
        />
      </StatRow>

      <OperationListTray
        toolbar={
          <>
            <ScopedSearchInput
              value={pageSearch}
              onChange={setPageSearch}
              scope={searchScope}
              onScopeChange={setSearchScope}
              counts={{ filter: inFilter.length, all: everywhere.length }}
              countsPending={deferredSearch !== pageSearch}
              placeholder="Быстрый поиск по таблице…"
              title={"Быстрый поиск по этой таблице\nИщет по получателю, комментарию, категории и счёту — в общем фильтре или везде: выбор всплывает под полем. Не сохраняется и на другие страницы не влияет."}
              className="flex-1 min-w-[220px]"
            />
            {apiConnected && (
              <div className="relative" ref={addMenuRef}>
                <button
                  data-tour="add-op"
                  onClick={() => setAddMenuOpen((o) => !o)}
                  className="btn-primary text-xs whitespace-nowrap"
                  title="Добавить новую операцию"
                  aria-haspopup="menu"
                  aria-expanded={addMenuOpen}
                >
                  <Plus className="w-3.5 h-3.5" />
                  Добавить
                </button>
                <Popover
                  open={addMenuOpen}
                  anchorRef={addMenuRef}
                  onClose={() => setAddMenuOpen(false)}
                  align="left"
                  matchWidth
                  className="rounded-lg border border-border bg-panel shadow-xl py-1"
                >
                  {ADD_OPTIONS.map((opt, i) => (
                    <button
                      key={opt.label}
                      role="menuitem"
                      onClick={() => {
                        setCreating(opt.kind);
                        setCreatingDebt(!!opt.debt);
                        setAddMenuOpen(false);
                      }}
                      className="animate-menu-item flex items-center gap-2.5 w-full px-3 py-1.5 text-sm text-left hover:bg-panel2"
                      style={{ animationDelay: `${i * 45}ms` }}
                    >
                      <opt.Icon className={`w-4 h-4 ${opt.color}`} />
                      {opt.label}
                    </button>
                  ))}
                </Popover>
              </div>
            )}
            <SortMenu
              options={SORT_OPTIONS}
              value={sortMode}
              onChange={setSortMode}
              onOpenChange={setSortOpen}
            />
            <FileExportMenu
              subject="операции"
              onExport={async (format) => {
                const { downloadOperations } = await import("../lib/operationsExport");
                await downloadOperations(sorted, format, timeColumn, {
                  base,
                  income: totals.inc,
                  expense: totals.exp,
                  net: totals.net,
                  transfers: transferAmount,
                  signedTransfers: borderTransfers,
                  savings: totals.savings,
                  count: totals.count,
                });
              }}
              open={exportOpen}
              onOpenChange={setExportOpen}
              unavailableReason={apiConnected && plannedMode ? "Выгрузка доступна в ленте операций" : undefined}
            />
            <div className="flex shrink-0 items-center gap-3">
              <button
                type="button"
                onClick={() => filters.setOnlyNew(!filters.onlyNew)}
                aria-pressed={filters.onlyNew}
                aria-label="Только новые операции"
                title="Только новые операции — ещё не просмотренные"
                className="btn-ghost text-xs !px-2 aria-pressed:!text-accent aria-pressed:!bg-accent/10"
              >
                <span className="relative" aria-hidden="true">
                  <List className="w-4 h-4" />
                  <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-accent ring-1 ring-panel2" />
                </span>
              </button>
              {/* «Удалённые» без Дзен-мани — меню, а не ссылка: чтобы стереть
                  спрятанное, приходилось идти на отдельную страницу и возвращаться
                  обратно. С Дзен-мани стирать у нас нечего — удалённые хранит он
                  сам, и остаётся простая ссылка без счётчика: номера наших
                  удалений копятся всю жизнь, и число на значке только росло бы. */}
              <div ref={trashRef} className="relative">
                {deletedCount > 0 && !zenToken ? (
                  <button
                    type="button"
                    onClick={() => setTrashOpen((o) => !o)}
                    aria-haspopup="menu"
                    aria-expanded={trashOpen}
                    aria-label={`Удалённые операции: ${deletedCount}`}
                    title="Удалённые"
                    className="relative btn-ghost text-xs !px-2"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-expense text-on-tone text-[10px] leading-4 text-center tabular-nums">
                      {deletedCount}
                    </span>
                  </button>
                ) : (
                  <Link
                    to="/trash"
                    className="relative btn-ghost text-xs !px-2"
                    title="Удалённые"
                    aria-label="Удалённые операции"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Link>
                )}
                <Popover
                  open={trashOpen}
                  anchorRef={trashRef}
                  onClose={() => setTrashOpen(false)}
                  align="right"
                  className="card p-1.5 shadow-lg w-64"
                >
                  <Link
                    to="/trash"
                    onClick={() => setTrashOpen(false)}
                    className="w-full text-left rounded-lg px-3 py-2 hover:bg-panel2 flex gap-3 items-start"
                  >
                    <Eye className="w-4 h-4 mt-0.5 shrink-0 text-accent" />
                    <span>
                      <span className="block text-sm font-medium">Просмотреть</span>
                      <span className="block text-xs text-muted">
                        Список удалённых и возврат
                      </span>
                    </span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setTrashOpen(false);
                      void emptyTrash();
                    }}
                    className="w-full text-left rounded-lg px-3 py-2 hover:bg-panel2 flex gap-3 items-start"
                  >
                    <Trash2 className="w-4 h-4 mt-0.5 shrink-0 text-expense" />
                    <span>
                      <span className="block text-sm font-medium">Удалить окончательно</span>
                      <span className="block text-xs text-muted">
                        Удалить {formatNum(deletedCount)}{" "}
                        {pluralRu(deletedCount, ["операцию", "операции", "операций"])}{" "}
                        безвозвратно
                      </span>
                    </span>
                  </button>
                </Popover>
              </div>
            </div>
          </>
        }
      >
        {/* Строка «Запланировано» (или шапка ленты одних планов) — над
            заголовками колонок: она про всю ленту, а не про одну колонку. */}
        {apiConnected && (
          <PlannedBar
            open={plannedMode}
            onToggle={() => {
              setPlannedMode((v) => !v);
              setLeftPlanned(plannedMode);
            }}
            query={deferredSearch}
          />
        )}
        {apiConnected && plannedMode ? (
          <div>
            <HeaderRow
              grouped={byDate}
              template={resize.template}
              handle={resize.handle}
              allSelected={false}
              someSelected={false}
              onToggleAll={() => {}}
              noSelect
            />
            <PlannedFeedList
              template={resize.template}
              time={timeColumn}
              grouped={byDate}
              query={deferredSearch}
            />
          </div>
        ) : feedRows.length === 0 ? (
          <SectionEmpty variant="inline">
            {searchAll ? "Ничего не найдено" : "По текущим фильтрам ничего не найдено"}
          </SectionEmpty>
        ) : groupedByDay ? (
          <div className={leftPlanned ? "feed-back-in" : undefined}>
            <HeaderRow
              grouped
              template={resize.template}
              handle={resize.handle}
              allSelected={allSelected}
              someSelected={someSelected}
              onToggleAll={toggleSelectAll}
            />
            {groupedByDay.map(([ymd, txs]) => (
              <DayGroup
                key={ymd}
                ymd={ymd}
                txs={txs}
                base={base}
                template={resize.template}
                showTransfers={!filters.excludeTransfers}
                edits={edits}
                drafts={drafts}
                onEdit={openEditor}
                onContextMenu={showContext}
                onCopy={apiConnected ? setCopying : undefined}
                onDelete={handleDelete}
                onSplit={apiConnected ? setSplitting : undefined}
                selected={selected}
                onToggleSelect={toggleSelect}
                renderPlan={planById.size ? (t) => renderPlan(t, true) : undefined}
              />
            ))}
          </div>
        ) : (
          <div className={leftPlanned ? "feed-back-in" : undefined}>
            <HeaderRow
              grouped={false}
              template={resize.template}
              handle={resize.handle}
              allSelected={allSelected}
              someSelected={someSelected}
              onToggleAll={toggleSelectAll}
            />
            {visible.map((t) => renderPlan(t, false) ?? (
              <Row
                key={t.id}
                tx={t}
                template={resize.template}
                edited={!!edits[t.id]}
                draft={!!drafts[t.id]}
                onEdit={openEditor}
                onContextMenu={showContext}
                onCopy={apiConnected ? setCopying : undefined}
                onDelete={handleDelete}
                onSplit={apiConnected ? setSplitting : undefined}
                selected={selected.has(t.id)}
                onToggleSelect={toggleSelect}
              />
            ))}
          </div>
        )}

        {planById.size > 0 && planRows.overlay}
        {showingTail && (
          <LazyListFooter shown={visibleCount} total={feedRows.length} sentinelRef={sentinelRef} />
        )}
      </OperationListTray>

      {contextTarget && (
        <OperationContextMenu
          target={contextTarget}
          onClose={closeContext}
          onEdit={openEditor}
          onCopy={apiConnected ? setCopying : undefined}
          onSplit={apiConnected ? setSplitting : undefined}
          onRecurring={apiConnected ? setRecurring : undefined}
          onMarkSeen={async (tx) => {
            await setEdit(tx.id, { unseen: false });
            await refresh();
          }}
          onDelete={handleDelete}
        />
      )}

      {recurring && <MakeRecurringModal tx={recurring} onClose={() => setRecurring(null)} />}

      {splitting && (
        <SplitTransactionModal
          tx={splitting}
          onClose={() => setSplitting(null)}
          onSplit={(parts, payee, account) =>
              applySplit(splitting, parts, payee, account)
            }
        />
      )}

      {editing && (
        <EditTransactionModal
          key={editing.id}
          tx={editing}
          onClose={() => setEditing(null)}
          onCopy={
            apiConnected
              ? () => {
                  // Карточку правки закрываем: копия — отдельная операция, и
                  // держать обе формы открытыми значило бы предлагать править
                  // образец и копию разом.
                  setEditing(null);
                  setCopying(editing);
                }
              : undefined
          }
          // Разделение открывается ВМЕСТО карточки: держать обе формы
          // открытыми значило бы предлагать править операцию и делить её
          // одновременно.
          onSplit={
            apiConnected
              ? () => {
                  setEditing(null);
                  setSplitting(editing);
                }
              : undefined
          }
          onMakeRecurring={
            apiConnected
              ? () => {
                  setEditing(null);
                  setRecurring(editing);
                }
              : undefined
          }
          onNavigate={(direction) => {
            const next = adjacentOperation(searched, editing.id, direction);
            if (!next) return false;
            openEditor(next);
            return true;
          }}
        />
      )}

      {creating && (
        <EditTransactionModal
          initialKind={creating}
          initialDebt={creatingDebt}
          onClose={() => {
            setCreating(null);
            setCreatingDebt(false);
          }}
        />
      )}

      {copying && (
        <EditTransactionModal
          key={`copy-${copying.id}`}
          template={copying}
          onClose={() => setCopying(null)}
        />
      )}

      {selected.size > 0 && (
        <SelectionBar
          count={selected.size}
          totals={selectedTotals}
          base={base}
          onClear={() => setSelected(new Set())}
        >
          <button onClick={() => setBulkOpen(true)} className="btn-primary text-sm">
            <Pencil className="w-4 h-4" />
            Изменить
          </button>
          <MergeSelectionAction
            txs={selectedTxs}
            onMerged={() => setSelected(new Set())}
            onOpenChange={setMergeOpen}
          />
          {selectedUnseen > 0 && (
            <button
              onClick={markSeenBulk}
              className="btn-ghost text-sm"
              title="Отметить выбранные операции просмотренными"
            >
              <Eye className="w-4 h-4" />
              Просмотрено
              <span className="tabular-nums text-muted">({selectedUnseen})</span>
            </button>
          )}
          <button onClick={deleteBulk} className="btn-danger text-sm">
            <Trash2 className="w-4 h-4" />
            Удалить
          </button>
        </SelectionBar>
      )}

      {bulkOpen && (
        <BulkEditModal
          count={selected.size}
          allTransactions={transactions}
          onApply={applyBulk}
          onClose={() => setBulkOpen(false)}
        />
      )}

    </div>
  );
}

/** Колоночные заголовки. Сетка та же, что и у строк. */
function HeaderRow({
  grouped,
  template,
  handle,
  allSelected,
  someSelected,
  onToggleAll,
  noSelect = false,
}: {
  /** Выбирать нечего (планы) — вместо флажка пустая ячейка. */
  noSelect?: boolean;
  grouped: boolean;
  template: string;
  /** Границы своей ширины столбцов. */
  handle: (key: string) => ReactNode;
  allSelected: boolean;
  someSelected: boolean;
  onToggleAll: () => void;
}) {
  const timeColumn = useDisplayStore((s) => s.timeColumn);
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  return (
    <OperationListHead template={template}>
      {noSelect ? (
        // Тот же флажок, только невидимый: пустая ячейка ниже флажка, и
        // строка заголовков при переключении на планы становилась ниже.
        <span className="invisible" aria-hidden>
          <Checkbox checked={false} onChange={() => {}} label="Выбор недоступен" />
        </span>
      ) : (
        <Checkbox
          checked={allSelected}
          indeterminate={someSelected}
          onChange={onToggleAll}
          title="Выбрать всё (под фильтрами)"
          label="Выбрать все операции"
        />
      )}
      {!grouped && (
        <ListHeadCell col="date" resize={handle("date")}>
          Дата
        </ListHeadCell>
      )}
      <ListHeadCell col="category" resize={handle("category")}>
        Категория
      </ListHeadCell>
      {timeColumn && (
        <ListHeadCell col="time" resize={handle("time")}>
          Время
        </ListHeadCell>
      )}
      <ListHeadCell col="account" resize={handle("account")}>
        Счёт
      </ListHeadCell>
      <ListHeadCell col="payee" resize={handle("payee")}>
        Контрагент
      </ListHeadCell>
      <ListHeadCell col="comment" resize={handle("comment")}>
        Комментарий
      </ListHeadCell>
      <ListHeadCell col="amount" className="text-right">
        Сумма
      </ListHeadCell>
      {!hideActions && <div className="text-center">Действия</div>}
    </OperationListHead>
  );
}

function DayGroup({
  ymd,
  txs,
  base,
  template,
  showTransfers,
  edits,
  drafts,
  onEdit,
  onContextMenu,
  onCopy,
  onDelete,
  onSplit,
  selected,
  onToggleSelect,
  renderPlan,
}: {
  ymd: string;
  txs: Transaction[];
  base: string;
  template: string;
  showTransfers: boolean;
  edits: Record<string, unknown>;
  drafts: Record<string, unknown>;
  onEdit: (t: Transaction) => void;
  onContextMenu: (t: Transaction, event: MouseEvent<HTMLDivElement>) => void;
  /** Не задан — копировать некуда: без подключённого Дзен-мани новых операций
   *  не создать, и кнопка не рисуется. */
  onCopy?: (t: Transaction) => void;
  onDelete: (t: Transaction) => void;
  /** Не задан — делить нечем: без подключённого Дзен-мани частей не создать. */
  onSplit?: (t: Transaction) => void;
  selected: Set<string>;
  onToggleSelect: (id: string, gesture?: SelectGesture) => void;
  /** Строка плана («Запланированные в ленте» → «В ленте»); `null` — не план. */
  renderPlan?: (t: Transaction) => ReactNode;
}) {
  // Суммы дня — по проведённым операциям: план ещё не деньги. День, где одни
  // планы, показывает их суммы — иначе шапка над ними стояла бы пустой.
  const plans = renderPlan ? txs.map((t) => renderPlan(t)) : null;
  const facts = plans ? txs.filter((_, i) => plans[i] == null) : txs;
  return (
    <div>
      <DayHeader
        ymd={ymd}
        txs={facts.length ? facts : txs}
        base={base}
        showTransfers={showTransfers}
        note={facts.length === 0 && <span className="text-[13px] text-muted">· Запланировано</span>}
      />
      {txs.map((t, i) => plans?.[i] ?? (
        <Row
          key={t.id}
          tx={t}
          template={template}
          edited={!!edits[t.id]}
          draft={!!drafts[t.id]}
          onEdit={onEdit}
          onContextMenu={onContextMenu}
          onCopy={onCopy}
          onDelete={onDelete}
          onSplit={onSplit}
          selected={selected.has(t.id)}
          onToggleSelect={onToggleSelect}
          hideDate
        />
      ))}
    </div>
  );
}

/**
 * Строка ленты. Обработчики принимают операцию и приходят стабильными, а
 * привязка к строке — здесь: тогда `memo` пропускает строки, у которых ничего
 * не поменялось (отметка одной галочки не перерисовывает всю ленту).
 */
const Row = memo(function Row({
  tx,
  template,
  edited,
  draft = false,
  onEdit,
  onContextMenu,
  onCopy,
  onDelete,
  onSplit,
  selected,
  onToggleSelect,
  hideDate = false,
}: {
  tx: Transaction;
  template: string;
  edited: boolean;
  draft?: boolean;
  onEdit: (t: Transaction) => void;
  onContextMenu: (t: Transaction, event: MouseEvent<HTMLDivElement>) => void;
  onCopy?: (t: Transaction) => void;
  onDelete: (t: Transaction) => void;
  /** Разделить операцию на части. Нет — делить нечего или незачем. */
  onSplit?: (t: Transaction) => void;
  selected: boolean;
  onToggleSelect: (id: string, gesture?: SelectGesture) => void;
  hideDate?: boolean;
}) {
  const open = () => onEdit(tx);
  const toggle = (gesture?: SelectGesture) => onToggleSelect(tx.id, gesture);
  const timeColumn = useDisplayStore((s) => s.timeColumn);
  const newMark = useDisplayStore((s) => s.newMark);
  return (
    <OperationListRow
      template={template}
      selected={selected}
      onToggleSelect={toggle}
      onOpen={open}
      onContextMenu={(event) => onContextMenu(tx, event)}
      className={operationMarkClass(newMark, tx, draft)}
    >
      <Checkbox
        checked={selected}
        stopPropagation
        onChange={(_, gesture) => toggle(gesture)}
        label="Выбрать операцию"
      />
      {!hideDate && (
        <div className="text-muted tabular-nums whitespace-nowrap">
          {tx.date.slice(8, 10)}.{tx.date.slice(5, 7)}.{tx.date.slice(0, 4)}
        </div>
      )}
      {/* Без `title`: подсказка повторяла бы название, которое тут же и написано. */}
      <OperationCategory tx={tx} edited={edited} draft={draft} />
      {timeColumn && <OperationTime tx={tx} />}
      <AccountName accountKey={txAccountKey(tx)} title={tx.account} className="truncate text-muted" />
      <OperationPayee tx={tx} />
      <OperationComment text={tx.comment} />
      <div
        data-cell="amount"
        className={`text-right tabular-nums font-medium whitespace-nowrap ${TONE_CLASS[operationTone(tx)]}`}
      >
        <OperationAmount tx={tx} />
      </div>
      <OperationActions
        onEdit={open}
        onCopy={onCopy && (() => onCopy(tx))}
        onSplit={onSplit && (() => onSplit(tx))}
        onDelete={() => onDelete(tx)}
      />
    </OperationListRow>
  );
});

/** Порядок ленты по выбранной сортировке — общий для операций и планов в ней. */
function feedComparator(mode: SortMode): (a: Transaction, b: Transaction) => number {
  return (a, b) => {
    switch (mode) {
      case "date-desc":
        return compareOperationDates(b, a);
      case "date-asc":
        return compareOperationDates(a, b);
      case "amount-desc":
        return b.amountBase - a.amountBase;
      case "amount-asc":
        return a.amountBase - b.amountBase;
    }
  };
}
