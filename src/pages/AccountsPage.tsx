import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useZenUsers } from "../hooks/useZenUsers";
import { CounterpartyNoteButton, CounterpartyNoteEditor } from "../components/CounterpartyNote";
import { useDisplayStore } from "../store/useDisplayStore";
import { tableRowMenu } from "../store/useTableRowMenu";
import { applyRangeToggle } from "../lib/rangeSelection";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { Checkbox } from "../components/Checkbox";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ReferenceDot,
  ReferenceArea,
  type TooltipContentProps,
} from "recharts";
import { ChartContainer } from "../components/ChartContainer";
import clsx from "clsx";
import type { LucideIcon } from "lucide-react";
import {
  Wallet,
  Landmark,
  ArrowLeftRight,
  List,
  Scale,
  Eye,
  EyeOff,
  PiggyBank,
  Plus,
  CirclePlus,
  Layers,
  SlidersHorizontal,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  History,
  ChevronDown,
  ChevronUp,
  Check,
  X,
  Pencil,
  LineChart as LineChartIcon,
  Settings2,
  Trash2,
  CheckCircle2,
  LayoutGrid,
  Table as TableIcon,
  Archive,
  Users,
  UserRound,
  TrendingUp,
  CalendarClock,
  StickyNote,
} from "lucide-react";
import {
  debtPayeeKey,
  debtsByCounterparty,
  NO_COUNTERPARTY,
  unallocatedDebt,
  type DebtCounterparty,
} from "../lib/debts";
import { useDataStore } from "../store/useDataStore";
import {
  applyFilters,
  presetToRange,
  FILTER_NONE,
} from "../store/useFiltersStore";
import { useRegisterFilters } from "../hooks/useRegisterFilters";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { useDrillStore } from "../store/useDrillStore";
import { useCalibrationStore } from "../store/useCalibrationStore";
import { useSlicesStore, activeSlice } from "../store/useSlicesStore";
import { toast } from "../store/useToastStore";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { useLiveAccounts } from "../hooks/useLiveAccounts";
import { useMembersStore } from "../store/useMembersStore";
import { userLabel } from "../lib/zenUsers";
import { useAccountEditsStore } from "../store/useAccountEditsStore";
import {
  useAccountsViewStore,
  type AccountsSortBy,
  type AccountsSortDir,
  type AccountsGroupBy,
} from "../store/useAccountsViewStore";
import { useDraftsStore } from "../store/useDraftsStore";
import type { LiveAccount } from "../store/useZenmoneyStore";
import {
  balancesByAccount,
  computeKPI,
  dailyBalanceSeries,
  stackedBalanceByAccount,
  accountMonthlyDeltas,
  detectBalanceAnchors,
  cumulativeNetAt,
  lastTransactionDate,
} from "../lib/aggregations";
import { useNetWorthSeries } from "../hooks/useNetWorthSeries";
import { useBalanceValuation } from "../hooks/useBalanceValuation";
import { useChartRangeSelect } from "../hooks/useChartRangeSelect";
import { useColumnResize, type ColumnResize, type ResizeColumn } from "../hooks/useColumnResize";
import { rangeChange } from "../lib/rangeCompare";
import { RangeCompareCard, RangeDatePill } from "../components/RangeCompareCard";
import {
  formatMoney,
  formatPct,
  formatNum,
  axisFractionDigits,
  formatDate,
  toNum,
  chartTooltipProps,
  chartGridStroke,
  chartAxisStroke,
  chartTotalStroke,
  niceStep,
  chartColor,
  dayTitle,
} from "../lib/format";
import { fitAmounts } from "../lib/fitAmounts";
import { ChartTooltipCard, TooltipFacts, type TooltipFact } from "../components/TooltipFacts";
import { EmptyState } from "../components/EmptyState";
import { GlobalFilters } from "../components/GlobalFilters";
import { PageHeader } from "../components/PageHeader";
import { Segmented } from "../components/Segmented";
import { InfoPopover, InfoTerm } from "../components/InfoPopover";
import { capitalShare, mergeLiveByKey, positiveBalanceTotal } from "../lib/accountOptions";
import { accountKeyOf, txInKey, txOutKey } from "../lib/accountKey";
import { useAccountDirectory } from "../hooks/useAccountDirectory";
import { depositTotals, projectDeposit, type DepositRow } from "../lib/deposits";
import { CardHeader } from "../components/CardHeader";
import { HeadCell, TreeElbow } from "../components/table/TableParts";
import { useRevealRows } from "../hooks/useRevealRows";
import { cellClass, nextSort, scaledWidth, sortRows, toneOfSigned, treeIndent, type ColumnType, type SortState, type SortValue, type Tone } from "../components/table/tableKit";
import { toIsoDate } from "../lib/period";
import { clipBalances, thinBalances } from "../lib/capital";
import { balanceForecast, type ForecastOp, type ForecastPoint } from "../lib/balanceForecast";
import { useZenPlanned } from "../hooks/useZenPlanned";
import { toBase as toBaseCurrency } from "../lib/csv";
import { SectionCard, StatCell, StatRow } from "../components/SectionCard";
import { Sparkline } from "../components/Sparkline";
import { AccountLogo } from "../components/AccountLogo";
import { MultiSelect } from "../components/MultiSelect";
import { AccountEditModal } from "../components/AccountEditModal";
import { Popover } from "../components/Popover";
import { DateField } from "../components/DateField";
import { ACCOUNT_KINDS, accountKindLabel, DEBT_TYPES } from "../lib/accountType";
import { accountOptions } from "../lib/accountOptions";
import { parseDebtKey, withDebtCounterparties } from "../lib/debtFilter";
import { pluralRu } from "../lib/plural";
import { SectionEmpty } from "../components/SectionEmpty";
import { Badge } from "../components/Badge";
import { SectionControls } from "../components/SectionControls";
import { FilterResetButton } from "../components/FilterResetButton";
import { roundMoney, sumMoney } from "../lib/money";

const STACK_COLORS = [
  "#22D3EE", "#A78BFA", "#F59E0B", "#10B981", "#EC4899",
  "#3B82F6", "#84CC16", "#F97316", "#14B8A6", "#6B7280",
];

/** Доля высоты стопки, которая отводится минусам, если сами они мельче. */
const NEG_ZONE = 0.1;
/** Больше точек график не рисует — см. `thinBalances`. */
const CHART_MAX_POINTS = 800;

/** Цвет линии «Совокупного баланса» — и самой линии, и метки в подсказке. */
const NET_STROKE = chartColor.accent;
/** Цвет линии «Изменения по фильтру» — там же. */
const FLOW_STROKE = chartColor.accent2;

// Типы настроек показа переехали в свой стор вместе с самими настройками:
// страница их только читает. «Капитал» — остатки и их история, «Движение» —
// обороты за период; раньше и то и другое лежало вперемешку на одном полотне.
type SortBy = AccountsSortBy;
type SortDir = AccountsSortDir;
type GroupBy = AccountsGroupBy;

/** Направление по умолчанию при первом клике: у названий — от «А», у чисел —
 *  от большего. Иначе первый же клик по «Балансу» показывает самые бедные счета. */
const DEFAULT_DIR: Record<SortBy, SortDir> = {
  alpha: "asc",
  bank: "asc",
  type: "asc",
  balance: "desc",
  delta: "desc",
  income: "desc",
  expense: "desc",
  count: "desc",
  owner: "asc",
  status: "asc",
};

/** Bucket for accounts with no bank attached — cash, manual accounts, and
 *  anything imported from CSV (where the bank is simply unknown to us). */


const NO_BANK = "Без банка";
/** Bucket for accounts whose type the local cache doesn't know (CSV imports). */
const NO_TYPE = "Без типа";

const GROUP_OPTIONS: { value: GroupBy; label: string }[] = [
  { value: "none", label: "Без группировки" },
  { value: "type", label: "По типу счёта" },
  { value: "bank", label: "По банку" },
];
const GROUP_LABEL: Record<GroupBy, string> = {
  none: "Без группировки",
  type: "По типу счёта",
  bank: "По банку",
};

/** Порядок для карточек. В таблице то же самое делают клики по её шапке,
 *  поэтому список здесь короткий — только то, что осмысленно без колонок. */
const CARD_SORT_OPTIONS: { value: SortBy; label: string }[] = [
  { value: "balance", label: "По сумме" },
  { value: "alpha", label: "По алфавиту" },
  { value: "bank", label: "По банку" },
];
const CARD_SORT_LABEL: Partial<Record<SortBy, string>> = {
  balance: "По сумме",
  alpha: "По алфавиту",
  bank: "По банку",
};

/**
 * Кнопка с выпадающим меню. Одна форма на все три меню шапки — иначе
 * «Признаки», «Группировка» и «Сортировка» разъедутся по виду и поведению,
 * хотя стоят в одной строке.
 */
function DropdownMenu({
  label,
  icon: Icon,
  active,
  badge,
  reserveBadge,
  minWidth,
  title,
  children,
}: {
  label: string;
  icon: LucideIcon;
  active: boolean;
  /** Число активных фильтров — показывается кружком у подписи. */
  badge?: number;
  /** Держать место под кружок, даже когда его нет. */
  reserveBadge?: boolean;
  /** Ширина под самую длинную подпись — кнопка не должна расти при выборе. */
  minWidth?: string;
  title: string;
  children: (close: () => void) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        style={minWidth ? { minWidth } : undefined}
        className={clsx("chip", active && "chip-on")}
      >
        <Icon className="w-3.5 h-3.5 shrink-0" />
        {label}
        {/* Кружок со счётчиком занимает место всегда — иначе кнопка дёргается
            при первом же включённом признаке. */}
        {(badge != null || reserveBadge) && (
          <span
            className={`px-1.5 rounded-full text-[10px] leading-4 tabular-nums ${
              badge != null ? "bg-accent text-accent-fg" : "invisible"
            }`}
          >
            {badge ?? 0}
          </span>
        )}
        <ChevronDown className="w-3 h-3 opacity-60 ml-auto shrink-0" />
      </button>
      <Popover
        open={open}
        anchorRef={ref}
        onClose={close}
        align="left"
        className="rounded-lg border border-border bg-panel shadow-xl py-1 min-w-[200px]"
      >
        {children(close)}
      </Popover>
    </div>
  );
}

/**
 * Пометки счёта — «Вне баланса», чужой личный счёт и «Архив» одинаковыми
 * чипами. Раньше первая была цветным текстом, вторая — серым: два признака
 * одного рода читались как разные сущности. Чип отделяет пометку от названия
 * сам по себе, без точки.
 */
function AccountMarks({
  offBalance,
  archive,
  owner,
}: {
  offBalance: boolean;
  archive: boolean;
  /** Имя участника, чей это личный счёт. `null` — счёт общий или ваш. */
  owner?: string | null;
}) {
  if (!offBalance && !archive && !owner) return null;
  // Группа НЕ `shrink-0`: имя участника длины непредсказуемой, и в узкой
  // колонке несжимаемая пилюля съедала название счёта до одной буквы.
  // Сжимается здесь только она — «Вне баланса» и «Архив» короткие и на своём.
  // Но и сжиматься ей есть куда лишь до `min-w`: пилюля в один значок ничего
  // не сообщает, а таблица счетов и так прокручивается вбок.
  return (
    <span className="flex items-center gap-1 min-w-0">
      {offBalance && (
        <Badge tone="accent2" className="shrink-0">
          Вне баланса
        </Badge>
      )}
      {/* Со значком, а не одним именем: серый чип с надписью «Ирина» иначе не
          отличить от «Архива» — непонятно, пометка это или чьё-то название.
          Человечек говорит, что речь о владельце, ещё до чтения. */}
      {owner && (
        <Badge icon={UserRound} title={`Личный счёт участника: ${owner}`} className="min-w-[4rem] max-w-[10rem]">
          <span className="truncate">{owner}</span>
        </Badge>
      )}
      {archive && (
        <Badge className="shrink-0">Архив</Badge>
      )}
    </span>
  );
}

function AccountChartPosition({ right, onChange }: { right: boolean; onChange: (right: boolean) => void }) {
  return (
    <div role="radiogroup" aria-label="Расположение графика" className="seg-track seg-track-md relative">
      <span aria-hidden="true" className={clsx(
        "seg-on pointer-events-none absolute left-1 h-8 w-12 rounded-control motion-safe:transition-transform motion-safe:duration-200",
        right && "translate-x-[calc(100%+0.125rem)]"
      )} />
      {([false, true] as const).map((side) => {
        const label = side ? "График справа" : "График снизу";
        return (
          <label key={label} title={label} className="relative">
            <input type="radio" name="account-chart-position" aria-label={label}
              checked={right === side} onChange={() => onChange(side)}
              className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0" />
            <span className={clsx(
              "pointer-events-none flex h-8 w-12 items-center justify-center rounded-control peer-focus-visible:ring-2 peer-focus-visible:ring-accent/50 peer-active:scale-95 motion-safe:transition",
              right === side ? "text-accent-fg" : "text-muted peer-hover:bg-panel/70 peer-hover:text-accent"
            )}>
              <svg aria-hidden="true" width="26" height="20" viewBox="0 0 26 20" fill="none"
                stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <rect x="1" y="1" width="24" height="18" rx="3.5" />
                <path opacity=".6" d={side ? "M10 1v18M4 6h3M4 10h3M4 14h2" : "M1 9h24M5 5h9M19 5h2"} />
                <path d={side ? "M13 14l3-5 3 2 3-6" : "M5 16l5-3 5 2 6-3"} />
              </svg>
            </span>
          </label>
        );
      })}
    </div>
  );
}

function AccountChartButton({
  onGo,
  chartId,
  iconOnly = false,
}: {
  onGo: () => void;
  chartId: string;
  iconOnly?: boolean;
}) {
  return (
    <button
      type="button"
      className={iconOnly ? "btn-icon shrink-0" : "btn-ghost text-xs"}
      aria-controls={chartId}
      aria-label="К графику"
      title={iconOnly ? "К графику" : undefined}
      onClick={(event) => {
        event.stopPropagation();
        onGo();
      }}
    >
      <LineChartIcon className={iconOnly ? "w-4 h-4" : "w-3.5 h-3.5"} aria-hidden />
      {!iconOnly && "К графику"}
    </button>
  );
}

/** Пункт меню с галочкой — независимый признак, меню остаётся открытым. */
function CheckItem({
  checked,
  onChange,
  icon: Icon,
  label,
}: {
  checked: boolean;
  onChange: () => void;
  icon: LucideIcon;
  label: string;
}) {
  return (
    <label className="flex items-center gap-2.5 px-3 py-1.5 text-xs hover:bg-panel2 cursor-pointer">
      <Checkbox
        checked={checked}
        onChange={onChange}
        label={label}
        className="shrink-0"
      />
      <Icon className="w-3.5 h-3.5 text-muted shrink-0" />
      <span className="whitespace-nowrap">{label}</span>
    </label>
  );
}

/**
 * Заголовок сортируемой колонки — общая шапка таблиц (`HeadCell`), только с
 * ключом сортировки списка счетов: порядок строк считает сама страница, с
 * группами и разбивкой долгов.
 */
function SortTh({
  sortKey,
  type = "text",
  active,
  dir,
  onSort,
  col,
  resize,
  children,
}: {
  sortKey: SortBy;
  type?: ColumnType;
  active: SortBy;
  dir: SortDir;
  onSort: (key: SortBy) => void;
  /** Ключ колонки и своя ширина столбцов. */
  col?: string;
  resize?: ColumnResize;
  children: ReactNode;
}) {
  return (
    <HeadCell
      type={type}
      label={children}
      colKey={col}
      resize={col && resize ? resize.handle(col) : undefined}
      sort={{ active: active === sortKey, dir, onToggle: () => onSort(sortKey) }}
    />
  );
}

/** Пункт меню с выбором одного варианта — меню закрывается после клика. */
function RadioItem({
  checked,
  onSelect,
  label,
}: {
  checked: boolean;
  onSelect: () => void;
  label: string;
}) {
  return (
    <button
      role="menuitemradio"
      aria-checked={checked}
      onClick={onSelect}
      className={`flex items-center gap-2 w-full px-3 py-1.5 text-xs text-left hover:bg-panel2 ${
        checked ? "text-accent" : ""
      }`}
    >
      <Check className={`w-3.5 h-3.5 shrink-0 ${checked ? "" : "opacity-0"}`} />
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

/** Фильтр пройден? Пустое множество = «все», {FILTER_NONE} = «ничего». */
function passesFilter(selected: Set<string>, value: string): boolean {
  if (selected.size === 0) return true;
  if (selected.has(FILTER_NONE)) return false;
  return selected.has(value);
}

/**
 * Почему на «Капитале» половина фильтров не работает.
 *
 * Один текст на два места: подсказка у кнопки раздела и подсказка при наведении
 * на сами погашенные контролы. Разъезжаться им нельзя — объясняют они одно и то
 * же правило.
 */
const CAPITAL_FILTERS_HINT =
  "На «Капитале» работает только период: остаток на дату складывается из всей истории до неё. Какие счета показать на графике — в его карточке. Фильтры по счетам, категориям и суммам живут на вкладке «Движение».";

const DEPOSIT_COLUMNS = [
  { key: "name", label: "Вклад", type: "text" },
  { key: "rate", label: "Ставка", type: "number", width: "100px" },
  { key: "left", label: "До закрытия", type: "number", width: "148px" },
  { key: "endDate", label: "Дата закрытия", type: "date", width: "156px" },
  { key: "amount", label: "Сумма", type: "money", width: "124px" },
  { key: "accrued", label: "Уже начислено", type: "money", width: "172px" },
  { key: "interest", label: "Ещё начислится", type: "money", width: "180px" },
  { key: "total", label: "На конец срока", type: "main", width: "176px" },
] as const satisfies readonly ResizeColumn[];

function formatAccruedInterest(value: number | null, base: string): string {
  if (value === null) return "—";
  return `${value > 0 ? "≈ " : ""}${formatMoney(value, base)}`;
}

/** Точка графика «Совокупно»: настоящий остаток, отрезок сравнения, прогноз. */
interface NetPlotRow {
  date: string;
  net?: number;
  sel?: number | null;
  forecast?: number;
  planOps?: ForecastPoint["ops"];
}

// Шрифт общий для обеих вкладок, включая скрытую.
function fitAccountSummary(summary: HTMLDivElement | null) {
  if (summary) return fitAmounts(Array.from(summary.querySelectorAll<HTMLElement>(".stat-num")), summary);
}

// Разрыв допустим между разрядами, но копейки и валюта остаются вместе.
function accountCellMoney(...args: Parameters<typeof formatMoney>) {
  return formatMoney(...args).replace(/\u00a0/g, " ").replace(/ (?=\D+$)/, "\u00a0");
}

export function AccountsPage() {
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  const [debtNote, setDebtNote] = useState<{ name: string; anchor: HTMLElement } | null>(null);
  const transactions = useDataStore((s) => s.transactions);
  const base = useDataStore((s) => s.rates.base);
  const rates = useDataStore((s) => s.rates);
  const filters = useRegisterFilters();
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);

  /** Справочник счетов: подписи тёзок и старые ссылки по названию. */
  const dir = useAccountDirectory();
  // Вклад и соответствующая ему строка счёта имеют один и тот же ключ.
  const [pickedAccounts, setPickedAccounts] = useState(() => new Set<string>());
  const selectedAccount = pickedAccounts.size === 1 ? [...pickedAccounts][0] : null;
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null);
  const setSelectedAccount = (account: string | null) => {
    setSelectionAnchor(account);
    setPickedAccounts(new Set(account ? [account] : []));
  };
  const chartRef = useRef<HTMLDivElement>(null);
  // Настройки показа живут в сторе и переживают уход на другую страницу —
  // раньше они были `useState` и обнулялись при каждом возврате сюда.
  const prefs = useAccountsViewStore();
  const patchPrefs = useAccountsViewStore((s) => s.patch);
  const prefsLoaded = useAccountsViewStore((s) => s.loaded);
  const hydratePrefs = useAccountsViewStore((s) => s.hydrate);
  useEffect(() => {
    if (!prefsLoaded) void hydratePrefs();
  }, [prefsLoaded, hydratePrefs]);

  const tab = prefs.tab;
  const chartId = tab === "flow" ? "accounts-flow-chart" : "accounts-capital-chart";
  const goToAccountChart = (account: string) => {
    setSelectedAccount(account);
    const chart = chartRef.current;
    chart?.focus({ preventScroll: true });
    chart?.scrollIntoView({ block: "start" });
  };
  const setTab = (next: typeof tab) => {
    if (next === "flow" && pickedAccounts.size > 1) setSelectedAccount(null);
    void patchPrefs({ tab: next });
  };
  const chartView = prefs.chartView;
  const setView = (next: typeof chartView) => void patchPrefs({ chartView: next });
  const accountsView = prefs.listView;
  const showArchived = prefs.showArchived;
  const balanceScope = prefs.balanceScope;
  const onlySavings = prefs.onlySavings;
  const sortBy = prefs.sortBy;
  const sortDir = prefs.sortDir;
  const groupBy = prefs.groupBy;
  const [depositSort, setDepositSort] = useState<SortState>({ key: "left", dir: "asc" });
  // Множества собираем из хранимых массивов: в IDB `Set` не кладётся, а вся
  // страница ниже работает именно множествами (соглашение MultiSelect —
  // пусто = «все», {FILTER_NONE} = «ничего»).
  // Счета графика запоминались названиями — старая запись значит все счета с
  // этим названием.
  const chartAccounts = useMemo(
    () => dir.resolve(prefs.chartAccounts),
    [prefs.chartAccounts, dir]
  );
  const setChartAccounts = (next: Set<string>) =>
    void patchPrefs({ chartAccounts: [...next] });
  const typeFilter = useMemo(() => new Set(prefs.typeFilter), [prefs.typeFilter]);
  const setTypeFilter = (next: Set<string>) =>
    void patchPrefs({ typeFilter: [...next] });
  const bankFilter = useMemo(() => new Set(prefs.bankFilter), [prefs.bankFilter]);
  const setBankFilter = (next: Set<string>) =>
    void patchPrefs({ bankFilter: [...next] });
  // Три состояния вместо двух галочек-антонимов: «в балансе» и «вне баланса»
  // взаимоисключающие, и одновременно включёнными они дали бы пустой список.
  const toggleBalanceScope = (v: "in" | "out") =>
    void patchPrefs({ balanceScope: balanceScope === v ? "all" : v });
  // Клик по колонке: та же — переворачиваем порядок, другая — берём её
  // естественное направление.
  const sortByColumn = (key: SortBy) => {
    if (key === sortBy) {
      void patchPrefs({ sortDir: sortDir === "asc" ? "desc" : "asc" });
    } else {
      void patchPrefs({ sortBy: key, sortDir: DEFAULT_DIR[key] });
    }
  };
  const pickSort = (key: SortBy) =>
    void patchPrefs({ sortBy: key, sortDir: DEFAULT_DIR[key] });
  const sortHead = { active: sortBy, dir: sortDir, onSort: sortByColumn };
  // Редактор счёта. Открывается по карандашу в «Действиях» и по двойному
  // клику по строке — как в справочниках.
  const accountEdits = useAccountEditsStore((s) => s.edits);
  const [editingAccount, setEditingAccount] = useState<LiveAccount | null>(null);
  // При переходе на страницу берём остатки и владельцев из того же снимка,
  // что и справочник счетов. Иначе первый кадр показывает данные как для CSV.
  const liveAccounts = useLiveAccounts();

  const openAccountEditor = (id: string | null) => {
    // По id, а не по названию: одноимённых счетов в Дзен-мани сколько угодно,
    // и поиск по названию открывал редактор чужого счёта — правка ложилась на
    // другой идентификатор, а список не показывал изменений.
    if (!id) return;
    const live = (liveAccounts || []).find((a) => a.id === id);
    if (live) setEditingAccount(live);
  };
  const editSelectedAccount = (account: AccountRow) => {
    if (!account.id) return;
    setSelectedAccount(account.account);
    openAccountEditor(account.id);
  };

  // Участники общего аккаунта — чтобы подписать чужой личный счёт именем, а не
  // номером. Список берём из того же кэша, что и счета: он приезжает вместе с
  // ними, отдельной синхронизации не нужно.
  const membersOwnerId = useMembersStore((s) => s.ownerId);
  const memberAliases = useMembersStore((s) => s.aliases);
  const memberList = useZenUsers();
  /**
   * Как подписать счёт участника — или `null`, если подписывать нечего.
   *
   * Свои счета не подписываем: пилюля у каждой второй строки перестала бы
   * что-либо выделять. Пока участник не выбран (`ownerId === null`), своих нет
   * вовсе — подписаны все личные, и это честно: кто из них ваш, сервис ещё не
   * знает. На личном аккаунте участник один и `role` пуст у всех счетов, так
   * что пилюли не появится нигде.
   */
  const memberLabelOf = useCallback(
    (member: number | null | undefined): string | null =>
      member == null || member === membersOwnerId
        ? null
        : userLabel(member, memberList, memberAliases),
    [membersOwnerId, memberList, memberAliases]
  );

  /** Владелец для столбца «Владелец»: имя участника, у общего счёта —
   *  «Общий» (в Дзен-мани у него нет владельца, его видят все). */
  const ownerOf = useCallback(
    (member: number | null | undefined): string =>
      member == null ? "Общий" : userLabel(member, memberList, memberAliases),
    [memberList, memberAliases]
  );

  const showDrill = useDrillStore((s) => s.show);
  const calibration = useCalibrationStore((s) => s.calibration);
  const setCalibration = useCalibrationStore((s) => s.set);
  // Активный разрез: галочка «В аналитике» у счёта правит именно его (#14).
  const sliceList = useSlicesStore((s) => s.slices);
  const sliceActiveId = useSlicesStore((s) => s.activeId);
  const setSliceAccounts = useSlicesStore((s) => s.setAccounts);
  const currentSlice = activeSlice({ slices: sliceList, activeId: sliceActiveId });
  const sliceName = currentSlice.name;
  const sliceExcludedAccounts = useMemo(
    () => dir.resolve(currentSlice.excludedAccounts),
    [currentSlice, dir]
  );
  const toggleSliceAccount = (key: string) => {
    const next = new Set(sliceExcludedAccounts);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return setSliceAccounts(currentSlice.id, [...next]);
  };
  const clearCalibration = useCalibrationStore((s) => s.clear);
  const hydrateCalibration = useCalibrationStore((s) => s.hydrate);
  // API auto-calibrates on every sync — hide the manual UI when connected.
  const zenToken = useZenmoneyStore((s) => s.token);
  const zenHydrate = useZenmoneyStore((s) => s.hydrate);
  const zenLoaded = useZenmoneyStore((s) => s.loaded);
  useEffect(() => {
    if (!zenLoaded) zenHydrate();
  }, [zenLoaded, zenHydrate]);
  const calibLoaded = useCalibrationStore((s) => s.loaded);

  useEffect(() => {
    if (!calibLoaded) hydrateCalibration();
  }, [calibLoaded, hydrateCalibration]);

  const [calibOpen, setCalibOpen] = useState(false);
  const [calibDate, setCalibDate] = useState(calibration?.date || "");
  const [calibAmount, setCalibAmount] = useState(
    calibration ? String(calibration.amount) : ""
  );

  // Re-seed the editable calibration form when the stored calibration
  // changes (e.g. after hydrate or a reset elsewhere). Form inputs must
  // stay editable, so this mirror-into-local-state effect is correct.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setCalibDate(calibration?.date || "");
    setCalibAmount(calibration ? String(calibration.amount) : "");
  }, [calibration]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const filtered = useMemo(() => applyFilters(transactions, filters, monthStartDay), [transactions, filters, monthStartDay]);
  // Набора «операции под фильтром» для остатков больше нет: остаток на дату
  // складывается из всей истории до неё, а фильтр выбирает лишь окно показа.

  /** Вкладка «Капитал»: список показывает остатки, а не обороты за период. */
  const capitalView = tab === "capital";
  const wide = useMediaQuery("(min-width: 1280px) and (min-height: 640px)");
  const sideChart = prefs.chartOnRight && wide;
  const shortScreen = useMediaQuery("(max-height: 930px)");
  // После пересортировки или фильтрации показываем начало нового списка.
  // Выбор для графика и смена его вида позицию прокрутки не меняют.
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (sideChart) listRef.current?.scrollTo(0, 0);
  }, [sideChart, tab, accountsView, sortBy, sortDir, groupBy, typeFilter, bankFilter,
    balanceScope, onlySavings, showArchived, prefs.showZeroBalances]);

  // Высота фильтров зависит от ширины и масштаба. Измеряем от начала
  // страницы, чтобы прокрутка окна не меняла размер панели под курсором.
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!sideChart || !panel) return;
    const fit = () => {
      const top = panel.getBoundingClientRect().top + window.scrollY;
      panel.style.setProperty("--accounts-top", Math.ceil(top) + "px");
    };
    fit();
    // Изменение высоты панели влияет и на высоту страницы. Обновляем её
    // в следующем кадре, чтобы не вызвать ещё один замер в этом же цикле.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(document.body);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      panel.style.removeProperty("--accounts-top");
    };
  }, [sideChart, shortScreen, tab]);

  const accounts = useMemo(() => balancesByAccount(filtered), [filtered]);
  const accountsAll = useMemo(() => balancesByAccount(transactions), [transactions]);

  // Merge the flow-derived figures (delta / income / expense / count — these
  // respect the active filters) with the real current balance from the API
  // cache (when connected). `balanceBase` is null in CSV mode / for accounts
  // the cache doesn't know about — the UI then shows the delta instead.
  //
  // The row set is the UNION of (a) accounts with activity under the current
  // filters and (b) every real Zenmoney account that counts toward the
  // balance — so debts / credit cards / deposits with a balance but no
  // operations in the period still show up (their delta/income/expense are
  // just 0). Credit/debt accounts carry their native sign, so a liability
  // renders negative (red) and reduces the totals correctly.
  /** Пересчёт суммы в базовую валюту — нужен и таблице, и якорю графика. */
  const toBase = useCallback(
    (amt: number, cur: string) => (cur === base ? amt : roundMoney(amt * (rates.rates[cur] || 1))),
    [base, rates]
  );

  // Живые счета с наложенными неотправленными правками. Вынесено из мемо
  // строк таблицы, потому что якорь остатков для графика обязан строиться по
  // ВСЕМ счетам, а не по тем, что уцелели после фильтров списка.
  const liveList = useMemo(() => {
    // Неотправленная правка накладывается на счёт сразу: пользователь должен
    // видеть результат до синхронизации. Название — исключение: по нему
    // сопоставляются операции, поэтому исходное остаётся ключом, а новое
    // показывается отдельным полем.
    return (liveAccounts ?? []).map((a) => {
      const e = accountEdits[a.id];
      if (!e) return a;
      // Баланс пересобираем по той же формуле, что и Дзен: сдвиг начального
      // остатка сразу виден в списке, иначе правка «баланса» ничего не меняет
      // на экране до синхронизации.
      const ops = a.balance - a.startBalance;
      const startBalance = e.startBalance ?? a.startBalance;
      return {
        ...a,
        balance: startBalance + ops,
        type: e.type ?? a.type,
        inBalance: e.inBalance ?? a.inBalance,
        savings: e.savings ?? a.savings,
        private: e.private ?? a.private,
        archive: e.archive ?? a.archive,
        creditLimit: e.creditLimit ?? a.creditLimit,
        startBalance,
        startDate: e.startDate !== undefined ? e.startDate : a.startDate,
      };
    });
  }, [liveAccounts, accountEdits]);

  /** Раскрытые долговые счета: разбивка по контрагентам под строкой счёта. */
  const [openDebts, setOpenDebts] = useState<Set<string>>(new Set());
  // Раскрытые нажатием контрагенты проявляются, а не возникают рывком.
  const debtReveal = useRevealRows();
  const toggleDebts = (account: string) => {
    const next = new Set(openDebts);
    if (next.has(account)) next.delete(account);
    else next.add(account);
    debtReveal.mark(openDebts, next);
    setOpenDebts(next);
  };

  /** Операции, по которым считаем долги: как и сама строка счёта — вся история
   *  на «Капитале» и отобранный период на «Движении». */
  const debtSource = capitalView ? transactions : filtered;

  /** Ключи долговых счетов — по справочнику Дзен-мани (у долгов ключ —
   *  общее название, см. `lib/accountKey`). */
  const debtAccountTitles = useMemo(
    () => new Set(liveList.filter((a) => DEBT_TYPES.has(a.type)).map(accountKeyOf)),
    [liveList]
  );

  /** Разбивка по контрагентам для каждого долгового счёта. */
  const debtsByAccount = useMemo(() => {
    const m = new Map<string, ReturnType<typeof debtsByCounterparty>>();
    for (const title of debtAccountTitles) {
      m.set(title, debtsByCounterparty(debtSource, new Set([title])));
    }
    return m;
  }, [debtAccountTitles, debtSource]);

  const accountRowsResult = useMemo(() => {
    // Одноимённые счета сводятся в одну строку со СЛОЖЕННЫМ остатком: у
    // Дзен-мани долговых счетов столько, сколько валют, и называются они все
    // «Долги». Карта по названию оставляла последний, и в списке стоял остаток
    // случайной валюты вместо суммы долгов (issue #89).
    // Тёзки (два «Т-Банка» в разных банках) — разные строки: сводятся
    // только счета с одним ключом, то есть долги по валютам.
    const merged = mergeLiveByKey(liveList, accountKeyOf, toBase);
    const unknownBalanceKeys = new Set(liveList.filter((a) => a.balanceUnknown).map(accountKeyOf));
    // На «Капитале» список строится по ВСЕЙ истории: остаток на счёте не
    // зависит от того, какие операции сейчас отобраны, и счёт не должен
    // пропадать из перечня только потому, что в выбранном периоде по нему не
    // было движения. На «Движении» наоборот — там показаны обороты за фильтр.
    const source = capitalView ? accountsAll : accounts;
    const txByKey = new Map(source.map((a) => [a.account, a]));

    // Список на этой странице — справочник счетов, поэтому внебалансовые счета
    // в нём есть ВСЕГДА, с пометкой «Вне баланса» и отдельным фильтром. Раньше
    // они то появлялись, то нет: строка добавлялась, если у счёта были операции
    // в периоде, и молча пропадала, если операций не было. Глобальная настройка
    // «Счета вне баланса» продолжает управлять расчётами (совокупный баланс,
    // Главная), но прятать сами счета из их же списка ей незачем.
    const keys = new Set<string>();
    for (const a of source) keys.add(a.account);
    // Сколько живых счетов не попало в список — только на «Движении», где
    // счёт без операций за период не показывается. Нужно, чтобы подпись под
    // итогом честно говорила, что показано не всё.
    let dormant = 0;
    for (const key of merged.keys()) {
      const hasOps = txByKey.has(key);
      // На «Движении» список отвечает на вопрос «что происходило», и счёт без
      // единой операции в периоде там лишний, даже если на нём лежат деньги:
      // строка из одних нулей ничего не рассказывает. На «Капитале» ровно
      // наоборот — есть остаток, значит счёт в перечне.
      if (!capitalView) {
        if (!hasOps) dormant++;
        continue;
      }
      // На «Капитале» — ВСЕ счета Дзен-мани, в том числе с нулём и без единой
      // операции (новая карта, погашенная кредитка). Раньше такие «спящие»
      // молча выпадали: в счётчике «58 из 63» они были, а показать их не
      // мог ни один фильтр. Архивные прячет только признак «Показать архивные»;
      // нули уходят вниз сортировкой по остатку.
      keys.add(key);
    }

    const rows = [...keys].map((key) => {
      const m = merged.get(key);
      const live = m?.lead;
      const tx = txByKey.get(key);
      const title = live?.title ?? tx?.title ?? key;
      return {
        /** Ключ счёта — им строка отбирается, выбирается и запоминается. */
        account: key,
        /** Название счёта в Дзен-мани — для значка и правок. */
        title,
        delta: tx?.balance ?? 0,
        income: tx?.income ?? 0,
        expense: tx?.expense ?? 0,
        count: tx?.count ?? 0,
        balanceBase: m ? m.base : null,
        // Родной остаток может быть ненулевым, даже если его пересчёт дал 0.
        // У счёта из CSV нет ни родного, ни пересчитанного остатка.
        knownZeroBalance: !unknownBalanceKeys.has(key) && (m?.native?.balance ?? m?.base) === 0,
        // Родная сумма только у строки из одной валюты: у сведённых из разных
        // «родной» суммы не существует, и скобка с ней была бы враньём.
        nativeBalance: m?.native ? m.native.balance : null,
        nativeCurrency: m?.native ? m.native.currency : null,
        type: live?.type ?? "",
        archive: live?.archive ?? false,
        // Only treat as off-balance when the cache actually knows the account;
        // CSV/unknown accounts default to "in balance" (no badge).
        offBalance: live ? !live.inBalance : false,
        savings: live?.savings ?? false,
        /** Идентификатор счёта в Дзен-мани; null у строк, собранных из CSV. */
        id: live?.id ?? null,
        /** Вид счёта одной подписью — с учётом «накопительного». */
        kind: live ? accountKindLabel(live.type, live.savings) : "",
        /** Название с учётом неотправленной правки — только для показа. */
        displayTitle: (live && accountEdits[live.id]?.title) || dir.label(key),
        /** Есть неотправленная правка — строка помечается в списке. */
        edited: !!(live && accountEdits[live.id]),
        // Null bank ≠ «no bank»: for a CSV account we simply don't know. Both
        // land in the same «Без банка» bucket, which is honest — we have no
        // second source to tell them apart.
        bank: live?.bank ?? null,
        /** Чей это личный счёт; `null` — общий или собранный из CSV. */
        member: live?.member ?? null,
      };
    });
    // Active first, archived grouped below; within each group sort by real
    // balance when we have it, otherwise by the flow delta.
    rows.sort((x, y) => {
      if (x.archive !== y.archive) return x.archive ? 1 : -1;
      return (y.balanceBase ?? y.delta) - (x.balanceBase ?? x.delta);
    });
    return { rows, dormant };
  }, [accounts, accountsAll, capitalView, liveList, accountEdits, toBase, dir]);

  /**
   * Вклады с посчитанной доходностью (issue #81).
   *
   * Параметры вклада — ставка, срок, периодичность, капитализация — приезжают
   * из Дзен-мани вместе с остатками и правятся в карточке счёта, но до сих пор
   * нигде не считались. Счёт без ставки или срока в свод не попадает: мы про
   * него ничего не знаем, а ноль означал бы «ничего не принесёт».
   */
  const depositRows = useMemo(() => {
    const today = toIsoDate(new Date());
    const out: DepositRow<(typeof liveList)[number]>[] = [];
    for (const a of liveList) {
      if (a.type !== "deposit" || a.archive) continue;
      // Считаем СРАЗУ в базовой валюте: проценты пропорциональны остатку, а
      // прогноз от нативной суммы складывался бы с базовым остатком строки —
      // у валютного вклада доллары попадали бы в рублёвый итог.
      const balance = toBase(a.balance, a.currency);
      const projection = projectDeposit(balance, a, today, toBase(a.startBalance, a.currency));
      if (!projection) continue;
      out.push({ account: a, balance, projection });
    }
    // Ближайшие к закрытию — первыми: по ним и решать раньше всего.
    return out.sort((x, y) => x.projection.daysLeft - y.projection.daysLeft);
  }, [liveList, toBase]);
  const depositSum = useMemo(() => depositTotals(depositRows), [depositRows]);
  const sortedDeposits = useMemo(() => sortRows(depositRows, (row) => {
    const p = row.projection;
    const values: Record<string, SortValue> = {
      name: dir.label(accountKeyOf(row.account)),
      rate: p.percent,
      left: p.daysLeft,
      endDate: p.endDate,
      amount: row.balance,
      accrued: p.interestAccrued,
      interest: p.daysLeft === 0 ? null : p.interestLeft,
      total: p.atMaturity,
    };
    return values[depositSort.key ?? "left"];
  }, depositSort.dir), [depositRows, depositSort, dir]);

  /** Спящие счета, не попавшие в список вовсе (нулевой остаток и без операций). */
  const dormantCount = accountRowsResult.dormant;
  const accountRows = accountRowsResult.rows;
  type AccountRow = (typeof accountRows)[number];

  // True when at least one account carries a real (API) balance — drives the
  // headline ("Баланс" vs "Изменение") and the table's column labels.
  const hasRealBalances = accountRows.some((r) => r.balanceBase !== null);

  // Фильтры предлагают только те значения, что реально есть у пользователя:
  // список из пяти типов, четыре из которых не встречаются, — это шум.
  const typeOptions = useMemo(() => {
    // Полный набор видов из Дзен-мани показываем ВСЕГДА, даже если счетов
    // такого вида сейчас нет: иначе непонятно, есть ли фильтр вообще, и список
    // молча меняется от того, что завели новый счёт. Виды, которых нет в нашем
    // списке выбора (служебные «Долги», «Кошелёк»), добавляем по факту данных.
    const set = new Set(ACCOUNT_KINDS.map((k) => k.label));
    for (const r of accountRows) set.add(r.kind || NO_TYPE);
    const list = [...set].filter((t) => t !== NO_TYPE).sort((a, b) => a.localeCompare(b, "ru"));
    return set.has(NO_TYPE) ? [...list, NO_TYPE] : list;
  }, [accountRows]);
  const bankOptions = useMemo(() => {
    const set = new Set(accountRows.map((r) => r.bank ?? NO_BANK));
    // «Без банка» всегда последним — это не банк, а его отсутствие.
    const list = [...set].filter((b) => b !== NO_BANK).sort((a, b) => a.localeCompare(b, "ru"));
    return set.has(NO_BANK) ? [...list, NO_BANK] : list;
  }, [accountRows]);
  const hasBanks = bankOptions.some((b) => b !== NO_BANK);
  // Переключатель, который у конкретного пользователя ничего не меняет, — это
  // лишний элемент: показываем только когда есть что отбирать.
  // Счёт в валюте показывает вторую сумму в скобках — колонке нужно больше
  // места, но только тем, у кого такие счета есть.
  const hasForeignCurrency = accountRows.some(
    (r) => r.nativeCurrency != null && r.nativeCurrency !== base
  );
  // Пилюля с именем участника занимает место в колонке названия, а колонки у
  // таблицы фиксированные: без запаса имя наезжало бы на соседний столбец.
  // Запас нужен только на общем аккаунте — на личном пилюль нет ни одной.
  // Столбец «Владелец» — только когда в аккаунте Дзен-мани больше одного
  // участника (совместный доступ). На личном владелец у всех счетов один, и
  // столбец повторял бы одно имя.
  //
  // Решаем и по самим счетам: у счёта на общем аккаунте указан участник, а
  // счета есть с первой отрисовки. Иначе столбец появлялся мгновением позже
  // списка участников, и «Тип» перескакивал на его место.
  const hasOwners = memberList.length > 1 || accountRows.some((r) => r.member != null);
  const showOwner = !sideChart && hasOwners;
  // «Статус» — когда в списке есть что отметить: архив или вне баланса.
  const showStatus = !sideChart && accountRows.some((r) => (r.archive && showArchived) || r.offBalance);
  /** Сколько столбцов между «Типом» и деньгами — для строк групп и долгов. */
  const extraCols = (showOwner ? 1 : 0) + (showStatus ? 1 : 0);
  // Своя ширина столбцов — у каждой вкладки свой набор колонок и свои ширины.
  const accountColumns = useMemo<ResizeColumn[]>(
    () => [
      { key: "name", label: "Счёт", type: "text" },
      // 10.75rem = самая длинная подпись вида счёта («Накопительный счёт»,
      // замер 140px) плюс отступы ячейки: иначе она режется многоточием у
      // большинства счетов. Ширины — в rem и растут с размером текста таблиц,
      // как у остальных таблиц: в пикселях «Поступления» и «Операции» на
      // «Движении» резались многоточием.
      { key: "type", label: "Тип", type: "text", width: "10.75rem" },
      ...(showOwner ? [{ key: "owner", label: "Владелец", type: "text" as const, width: "9.5rem" }] : []),
      ...(showStatus ? [{ key: "status", label: "Статус", type: "text" as const, width: "10.5rem" }] : []),
      ...(capitalView
        ? [
            { key: "balance", label: "Остаток", type: "balance", width: hasForeignCurrency && !sideChart ? "14.5rem" : "8.75rem" },
            { key: "share", label: "Доля", type: "pct", width: "7rem" },
          ]
        : [
            { key: "income", label: "Поступления", type: "money", width: sideChart ? "8.25rem" : "8.75rem" },
            { key: "expense", label: "Списания", type: "money", width: sideChart ? "7rem" : "8.75rem" },
            { key: "delta", label: "Изменение", type: "main", width: sideChart ? "7.5rem" : "8rem" },
            // Значок сортировки не уменьшается вместе с текстом. На минимальном
            // размере в боковой таблице при 6.25rem не хватало двух пикселей.
            { key: "count", label: "Операции", type: "count", width: sideChart ? "6.625rem" : "7.75rem" },
          ]),
      {
        key: hideActions ? "analytics" : "actions", label: hideActions ? "В аналитике" : "Действия",
        type: "actions", resizable: false,
        width: sideChart && !capitalView && !hideActions ? "6.5rem" : hideActions || sideChart ? "7.5rem" : "9rem",
      },
    ],
    [capitalView, hasForeignCurrency, showOwner, showStatus, hideActions, sideChart]
  );
  const accountsResize = useColumnResize(
    capitalView ? "accounts-capital" : sideChart ? "accounts-movement-side" : "accounts-movement",
    accountColumns
  );
  const depositsResize = useColumnResize("deposits", DEPOSIT_COLUMNS);
  // Признаки спрятаны в меню, поэтому включённые надо показать снаружи —
  // иначе непонятно, почему список короче ожидаемого.
  const effectiveScope = balanceScope;
  const effectiveSavings = onlySavings;
  const showZeroBalances = capitalView && prefs.showZeroBalances;
  const effectiveHideArchived = !showArchived;
  const flagsActive =
    (effectiveScope === "all" ? 0 : 1) +
    (effectiveSavings ? 1 : 0) +
    (showZeroBalances ? 1 : 0) +
    (showArchived ? 1 : 0);
  /** Заданы ли фильтры списка: тип, банк, признаки (группировка — вид, не фильтр). */
  const listFiltersActive = typeFilter.size > 0 || bankFilter.size > 0 || flagsActive > 0;
  /**
   * Сброс фильтров списка — к настройкам по умолчанию, архив скрыт. Архив
   * открываем, только если кроме него показать нечего — иначе сброс снова
   * дал бы пустоту. Раньше сброс сам включал «Показать архивные», и это
   * выглядело как чужая воля.
   */
  const resetListFilters = () =>
    void patchPrefs({
      typeFilter: [],
      bankFilter: [],
      balanceScope: "all",
      onlySavings: false,
      showZeroBalances: false,
      showArchived: !accountRows.some((r) => !r.archive),
    });

  /** Пояснение к колонкам. Раньше висело абзацем над списком и занимало место
   *  каждый раз, хотя нужно один раз при первом знакомстве. */
  const listHint = (
    <div className="space-y-1.5">
      {/* Подсказка называет ровно те колонки, что сейчас на экране: вкладки
          показывают разные наборы, и общий текст описывал половину не того. */}
      {capitalView ? (
        <>
          <div>
            {hasRealBalances
              ? "«Остаток» — текущая сумма на счёте из Дзен-мани."
              : "«Накоплено» — доход минус расход с начала истории: в CSV остатков счетов нет."}
          </div>
          <div>
            «Доля» — процент от суммы положительных остатков. У долгов доли нет.
          </div>
        </>
      ) : (
        <>
          <div>
            «Поступления» и «Списания» — доход и расход за период, без переводов
            между своими счетами.
          </div>
          <div>«Изменение» — поступления минус списания.</div>
          <div>
            Счета без операций за период в списке не показаны — их остатки
            смотрите на «Капитале».
          </div>
        </>
      )}
      <div>Один клик выбирает счёт для графика.{!sideChart && " Кнопка «К графику» прокручивает к нему."}</div>
      {capitalView && <div>Ctrl или ⌘ добавляет и убирает счета, Shift выделяет диапазон в текущем списке. Вклад учитывается один раз.</div>}
      <div>Кнопка со списком показывает операции счёта.</div>
      {/* Ни карандаша, ни пометок «Вне баланса» в CSV нет: править нечего и
          признак взять неоткуда — обещать их там нельзя. */}
      {hasRealBalances && (
        <>
          <div>
            Карандаш и двойной клик открывают редактор счёта.
          </div>
          <div>
            Счета вне баланса всегда есть в списке, с пометкой. В совокупный
            баланс они входят только при включённой настройке «Счета вне
            баланса».
          </div>
        </>
      )}
    </div>
  );

  const { visibleRows, hasHiddenZeroBalances } = useMemo(() => {
    const matchingRows = accountRows.filter((r) => {
      if (effectiveHideArchived && r.archive) return false;
      if (effectiveScope === "in" && r.offBalance) return false;
      if (effectiveScope === "out" && !r.offBalance) return false;
      if (effectiveSavings && !r.savings) return false;
      if (!passesFilter(typeFilter, r.kind || NO_TYPE)) return false;
      if (!passesFilter(bankFilter, r.bank ?? NO_BANK)) return false;
      return true;
    });
    const rows = capitalView && !showZeroBalances
      ? matchingRows.filter((r) => !r.knownZeroBalance)
      : matchingRows;
    const hasHiddenZeroBalances = rows.length < matchingRows.length;
    // Архивные всегда внизу — при любой сортировке. Закрытый счёт не должен
    // всплывать над рабочим только потому, что его название начинается на «А».
    const byArchive = (x: AccountRow, y: AccountRow) =>
      x.archive === y.archive ? 0 : x.archive ? 1 : -1;
    const headline = (r: AccountRow) => r.balanceBase ?? r.delta;
    const sign = sortDir === "asc" ? 1 : -1;
    rows.sort((x, y) => {
      const arch = byArchive(x, y);
      if (arch !== 0) return arch;
      let cmp: number;
      // Столбца может не быть на этой вкладке — тогда сортировка по нему
      // читалась бы как случайный порядок. Откатываемся на сумму.
      const flowKeys = ["income", "expense", "delta", "count"];
      const key = capitalView && flowKeys.includes(sortBy) ? "balance" : sortBy;
      switch (key) {
        case "alpha":
          cmp = x.displayTitle.localeCompare(y.displayTitle, "ru");
          break;
        case "bank": {
          const bx = x.bank ?? "";
          const by = y.bank ?? "";
          // Счета без банка — в конец, а не в начало по пустой строке.
          if (!bx !== !by) return bx ? -1 : 1;
          cmp = bx.localeCompare(by, "ru");
          break;
        }
        case "type":
          cmp = (x.kind || NO_TYPE).localeCompare(y.kind || NO_TYPE, "ru");
          break;
        case "owner":
          // Общие — в конец: при сортировке по владельцу ищут чьи-то личные.
          if ((x.member == null) !== (y.member == null)) return x.member == null ? 1 : -1;
          cmp = ownerOf(x.member).localeCompare(ownerOf(y.member), "ru");
          break;
        case "status": {
          // Сначала с пометками: вне баланса, потом архив; без пометок — в конец.
          const rank = (r: typeof x) => (r.offBalance ? 0 : r.archive ? 1 : 2);
          cmp = rank(x) - rank(y);
          break;
        }
        case "delta":
          cmp = x.delta - y.delta;
          break;
        case "income":
          cmp = x.income - y.income;
          break;
        case "expense":
          cmp = x.expense - y.expense;
          break;
        case "count":
          cmp = x.count - y.count;
          break;
        default:
          cmp = headline(x) - headline(y);
      }
      // Равные значения — вторым ключом сумма, потом название: иначе строки
      // прыгают между перерисовками при сортировке по колонке с нулями.
      if (cmp === 0) cmp = headline(x) - headline(y);
      if (cmp === 0) return x.displayTitle.localeCompare(y.displayTitle, "ru");
      return cmp * sign;
    });
    return { visibleRows: rows, hasHiddenZeroBalances };
  }, [
    accountRows,
    effectiveHideArchived,
    effectiveScope,
    effectiveSavings,
    showZeroBalances,
    typeFilter,
    bankFilter,
    sortBy,
    sortDir,
    capitalView,
    ownerOf,
  ]);

  /**
   * Итог по ТОМУ, ЧТО СЕЙЧАС ВИДНО в списке.
   *
   * KPI наверху считает совокупный баланс по всем счетам и фильтры не знает,
   * а сумма до сих пор существовала только в заголовке группы. Отобрал
   * накопительные — и сколько на них всего, узнать было негде.
   *
   * Формула та же, что у заголовков групп: реальный остаток, а где его нет
   * (CSV) — изменение за период, иначе строка списка и итог считались бы
   * по-разному.
   */
  /**
   * Сколько счетов НЕ показано: спящие нули, которые в список не попадают
   * вовсе, плюс отсеянные фильтрами. Без этой цифры итог по списку и KPI
   * «Совокупный баланс» стоят рядом разными числами и выглядят как ошибка.
   */
  const hiddenCount = dormantCount + (accountRows.length - visibleRows.length);
  /**
   * Сколько счетов всего — знаменатель для «N из M» в шапке списка.
   *
   * Раньше здесь стояло число счетов, по которым ЕСТЬ операции, и у кого счетов
   * без движения больше, чем скрыто фильтрами, выходило «9 из 5». Настоящий
   * знаменатель — все известные счета: показанные, отсеянные фильтрами и спящие.
   */
  const totalAccounts = accountRows.length + dormantCount;
  /** Почему счёт вообще не попал в список — на вкладках причины разные. */
  const dormantReason = capitalView
    ? "с нулевым остатком и без операций"
    : "без операций за период";

  /**
   * Число, которым строка представлена в итогах и заголовках групп.
   *
   * На «Капитале» это остаток (в CSV, где остатков нет, — накопленное с нуля),
   * на «Движении» — изменение за отобранный период. Раньше формула была одна на
   * оба случая, и на вкладке про обороты в итоге стояли остатки.
   */
  const rowHeadline = useCallback(
    (r: AccountRow) => (capitalView ? r.balanceBase ?? r.delta : r.delta),
    [capitalView]
  );
  const visibleTotal = useMemo(
    () => sumMoney(visibleRows.map(rowHeadline)),
    [visibleRows, rowHeadline]
  );
  /** Знаменатель для доли в капитале — только положительные остатки. */
  const positiveTotal = useMemo(
    () => positiveBalanceTotal(visibleRows.map((r) => r.balanceBase ?? r.delta)),
    [visibleRows]
  );

  /** Плоский список для вывода: заголовки групп вперемешку со счетами.
   *  Плоским он сделан намеренно — так и сетка карточек, и таблица остаются
   *  одним `map`, а заголовок просто занимает всю ширину ряда. */
  type ListItem =
    | {
        kind: "header";
        key: string;
        label: string;
        count: number;
        sum: number;
        /**
         * Сумма ПОЛОЖИТЕЛЬНЫХ остатков группы — числитель доли (issue #90).
         *
         * Не сам `sum`: знаменатель доли на «Капитале» — сумма положительных
         * остатков, и если брать в числителе итог группы с вычтенными долгами,
         * доли перестанут складываться в сто процентов. У группы, где живут
         * одни долги, доли нет — ровно как у отдельного долгового счёта.
         */
        positive: number;
      }
    | { kind: "row"; key: string; row: AccountRow };

  const listItems = useMemo<ListItem[]>(() => {
    if (groupBy === "none") {
      return visibleRows.map((r) => ({ kind: "row", key: r.account, row: r }));
    }
    const keyOf = (r: AccountRow) =>
      groupBy === "bank" ? r.bank ?? NO_BANK : r.kind || NO_TYPE;
    const groups = new Map<string, AccountRow[]>();
    for (const r of visibleRows) {
      const k = keyOf(r);
      const list = groups.get(k);
      if (list) list.push(r);
      else groups.set(k, [r]);
    }
    // Группы по убыванию суммы — сначала то, где лежат деньги. Пустой бакет
    // («Без банка») тонет сам, если он мелкий, и не нуждается в отдельном правиле.
    const ordered = [...groups.entries()]
      .map(([label, rows]) => ({
        label,
        rows,
        sum: sumMoney(rows.map(rowHeadline)),
        positive: positiveBalanceTotal(rows.map((r) => r.balanceBase ?? r.delta)),
        // Группа целиком из архивных счетов уходит вниз — иначе закрытый вклад
        // с крупным остатком вставал выше рабочих счетов, хотя внутри списка
        // архивные мы как раз опускаем.
        allArchived: rows.every((r) => r.archive),
      }))
      .sort((a, b) => {
        if (a.allArchived !== b.allArchived) return a.allArchived ? 1 : -1;
        return b.sum - a.sum;
      });
    const out: ListItem[] = [];
    for (const g of ordered) {
      out.push({
        kind: "header",
        key: `h:${g.label}`,
        label: g.label,
        count: g.rows.length,
        sum: g.sum,
        positive: g.positive,
      });
      for (const r of g.rows) out.push({ kind: "row", key: r.account, row: r });
    }
    return out;
  }, [visibleRows, groupBy, rowHeadline]);
  function preventShiftHighlight(event: MouseEvent) {
    if (capitalView && event.shiftKey) event.preventDefault();
  }
  function toggleAccountSelection(account: string, event?: MouseEvent, deposit = false) {
    if (!capitalView || !(event?.ctrlKey || event?.metaKey || event?.shiftKey)) {
      setSelectedAccount(selectedAccount === account ? null : account);
      return;
    }
    const order = deposit
      ? sortedDeposits.map((r) => accountKeyOf(r.account))
      : listItems.flatMap((item) => item.kind === "row" ? [item.row.account] : []);
    const from = selectionAnchor;
    setPickedAccounts(applyRangeToggle(pickedAccounts, order, from, account, event.shiftKey));
    if (!event.shiftKey || !from || !order.includes(from) || !pickedAccounts.size) setSelectionAnchor(account);
  }

  /**
   * Оценка остатков по правилам Дзен-мани — по ВСЕМ живым счетам, а не по
   * строкам таблицы: из строк намеренно выброшены спящие счета с нулём и без
   * операций в окне, и такой счёт оставался бы без остатка (issue #59).
   */
  const valuation = useBalanceValuation(liveAccounts ? liveList : null);
  const series = useMemo(
    () => thinBalances(dailyBalanceSeries(filtered, selectedAccount ?? undefined), CHART_MAX_POINTS),
    [filtered, selectedAccount]
  );
  // Unsynced drafts are walked in the series but are not in the API balances —
  // keep them
  // out of the stacked chart's real-balance anchor so the line isn't shifted
  // by the draft amount (issue #18).
  const drafts = useDraftsStore((s) => s.drafts);
  const unsyncedIds = useMemo(() => new Set(Object.keys(drafts)), [drafts]);
  /**
   * Окно показа для остатков.
   *
   * Остаток на дату складывается из ВСЕЙ истории до неё — фильтр не может его
   * изменить, он может только выбрать, какой кусок показать. Раньше графики
   * строились прямо из отобранных операций, а конец всё равно привязывался к
   * сегодняшнему реальному балансу: при периоде «2024» декабрь 2024-го
   * рисовался на уровне остатка за июнь 2026-го, и «Совокупный баланс»
   * показывал сегодняшнее число с подписью «в пределах фильтра».
   *
   * `null` — показываем всё. Иначе — границы выбранного периода.
   *
   * Окно берётся ПРЯМО из периода, а не из отфильтрованных операций. Раньше
   * оно считалось по `applyFilters` с руками занулёнными счетами, категориями,
   * валютами и поиском — и всё, что не попало в этот список, продолжало
   * двигать границы: фильтр «сумма от 10 000» в «Дополнительно» менял, какие
   * ДАТЫ видно на графике остатков. Диапазон периода такого сделать не может
   * по устройству, и список полей больше не надо поддерживать руками.
   */
  const viewWindow = useMemo(() => {
    const maxDate = transactions.reduce((m, t) => (t.date > m ? t.date : m), "");
    // «custom» presetToRange не разворачивает — свои даты лежат прямо в фильтре.
    const r =
      filters.preset === "custom"
        ? { from: filters.from, to: filters.to }
        : presetToRange(filters.preset, maxDate, filters.monthYM, monthStartDay, filters.windowShift);
    if (!r.from && !r.to) return null;
    return { from: r.from ?? "", to: r.to ?? "9999-12-31" };
  }, [
    transactions,
    filters.preset,
    filters.windowShift,
    filters.from,
    filters.to,
    filters.monthYM,
    monthStartDay,
  ]);
  /**
   * Остатки за выбранный период — с переносом через дни без операций
   * (`clipBalances`): остаток на первый день периода берётся из последней
   * точки до него, а линия доходит до конца периода или до сегодня. Раньше
   * период без единой операции (первые дни месяца) давал пустые графики и
   * прочерки, хотя деньги на счетах были.
   */
  const clip = useCallback(
    <T extends { date: string }>(series: T[]): T[] => {
      if (!viewWindow) return series;
      return clipBalances(series, viewWindow.from || null, viewWindow.to, toIsoDate(new Date()));
    },
    [viewWindow]
  );

  /**
   * Варианты фильтра для графика — тот же перечень счетов, что и в списке над
   * ним, и с теми же группами по виду счёта, что в глобальном фильтре. Долговой
   * счёт раскрыт по контрагентам: выбранный человек получает СВОЙ слой на
   * графике — историю того, сколько он должен вам (или вы ему).
   */
  const allChartKeys = useMemo(() => new Set(liveList.map(accountKeyOf)), [liveList]);
  // Переключатель нужен, только если есть счета за пределами текущего баланса.
  const hasOffBalanceExtra = useMemo(() => {
    const universe = valuation?.universe;
    return !!universe && [...allChartKeys].some((k) => !universe.has(k));
  }, [allChartKeys, valuation]);
  const chartWithOff = prefs.chartOffBalance && hasOffBalanceExtra;
  const chartBalanceScope = chartWithOff ? allChartKeys : valuation?.universe;
  const chartUniverse = useMemo(() => {
    if (sliceExcludedAccounts.size === 0) return chartBalanceScope;
    const accounts = chartBalanceScope ?? new Set(accountsAll.map((a) => a.account));
    const included = new Set([...accounts].filter((key) => !sliceExcludedAccounts.has(key)));
    return included.size === accounts.size ? chartBalanceScope : included;
  }, [accountsAll, chartBalanceScope, sliceExcludedAccounts]);
  const chartRestrictedBySlice = chartUniverse !== chartBalanceScope;
  // Сохранённый выбор ограничиваем доступными счетами, в том числе при смене режима.
  const chartPicked = useMemo(() => {
    if (chartAccounts.has(FILTER_NONE) || chartAccounts.size === 0) return chartAccounts;
    const picked = [...chartAccounts].filter(
      (key) => !chartBalanceScope || chartBalanceScope.has(parseDebtKey(key)?.account ?? key)
    );
    const included = picked.filter((key) => !sliceExcludedAccounts.has(parseDebtKey(key)?.account ?? key));
    // У разреза свой временный отбор. Пустое пересечение — «ничего»,
    // а сохранённый выбор вернётся, когда счёт снова войдёт в аналитику.
    if (picked.length && included.length === 0) return new Set([FILTER_NONE]);
    return included.length === chartAccounts.size ? chartAccounts : new Set(included);
  }, [chartAccounts, chartBalanceScope, sliceExcludedAccounts]);
  const chartAccountOptions = useMemo(() => {
    // Порядок — как в глобальном фильтре: по виду счёта, архивные внизу. Иначе
    // `MultiSelect` рисует заголовок группы столько раз, сколько раз она
    // встретилась в списке, а список счетов сортируется по своим правилам.
    const kinds = new Map(accountRows.map((r) => [r.account, r.kind]));
    const archived = new Set(accountRows.filter((r) => r.archive).map((r) => r.account));
    // Только счета из «Все» — те, что в балансе (или все, если в настройках
    // включены счета вне баланса). Иначе снятая галочка у одного счёта
    // добавляла в график все внебалансовые: ипотека или вклад вне баланса
    // сдвигали линию на миллионы при «исключении» счёта с оборотом в 1–2 тыс.
    // Режим «С внебалансовыми» открывает меню и для них.
    const universe = chartUniverse;
    const base = accountOptions(
      accountRows.filter((r) => !universe || universe.has(r.account)).map((r) => r.account),
      [],
      { archived, kinds, labelOf: dir.label }
    );
    const debts = new Set(
      accountRows.filter((r) => DEBT_TYPES.has(r.type)).map((r) => r.account)
    );
    return withDebtCounterparties(base, debts, transactions);
  }, [accountRows, transactions, dir, chartUniverse]);
  /** Вид счёта для заголовков групп — как в глобальном фильтре. */
  const chartAccountGroup = useCallback(
    (name: string) => {
      // Контрагент живёт в группе своего счёта — он его ветка, а не раздел.
      const title = parseDebtKey(name)?.account ?? name;
      const row = accountRows.find((r) => r.account === title);
      if (!row || row.archive) return null;
      return row.kind || null;
    },
    [accountRows]
  );
  const chartArchived = useMemo(
    () => new Set(accountRows.filter((r) => r.archive).map((r) => r.account)),
    [accountRows]
  );
  // Временный выбор из списков важнее сохранённого фильтра графика.
  // Исключения разреза применяются до расчёта обеих серий.
  const capitalPick = capitalView && pickedAccounts.size > 0;
  const chartAllExcluded = !capitalPick && chartRestrictedBySlice && chartUniverse?.size === 0;
  const chartOnly = useMemo<string[] | null>(() => {
    if (capitalPick) return [...pickedAccounts].filter((key) => !sliceExcludedAccounts.has(key));
    if (chartPicked.has(FILTER_NONE)) return [];
    if (chartPicked.size > 0) return [...chartPicked];
    // Если состав изменился, ограничиваем обе кривые счётами из графика.
    return (chartWithOff || chartRestrictedBySlice) && chartUniverse ? [...chartUniverse] : null;
  }, [capitalPick, pickedAccounts, sliceExcludedAccounts, chartPicked, chartWithOff, chartRestrictedBySlice, chartUniverse]);
  const chartNothingPicked = chartOnly !== null && chartOnly.length === 0;
  const chartPickExcluded = capitalPick && chartNothingPicked;
  const chartScopeDescription = capitalPick
    ? chartOnly !== null && chartOnly.length < pickedAccounts.size
    : chartRestrictedBySlice;
  const chartDescription = [
    capitalPick && !selectedAccount && `Выбрано счетов: ${pickedAccounts.size}.`,
    capitalPick && chartScopeDescription && `На графике: ${chartOnly?.length}.`,
    chartScopeDescription && "Без счетов, исключённых из аналитики",
  ].filter(Boolean).join(" ");
  const chartDescriptionId = chartNothingPicked || chartDescription
    ? "accounts-capital-chart-description"
    : undefined;
  const chartSelectionExcluded = chartPicked.has(FILTER_NONE) && !chartAccounts.has(FILTER_NONE);
  const chartEmptyMessage = chartPickExcluded
    ? selectedAccount ? "Счёт исключён из аналитики. Верните его в таблице счетов." : "Выбранные счета исключены из аналитики."
    : chartAllExcluded
      ? "Все счета для графика исключены из аналитики. Верните хотя бы один в таблице."
      : chartSelectionExcluded
        ? "Выбранные счета исключены из аналитики."
        : "Не выбрано ни одного счёта.";

  /**
   * Выбранные контрагенты долговых счетов: счёт → имена.
   *
   * Их операции уходят каждая в свой слой, а сам счёт показывает остальное —
   * иначе одни и те же деньги легли бы в стопку дважды.
   */
  const chartDebtSplit = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const key of chartOnly ?? []) {
      const pair = parseDebtKey(key);
      if (!pair) continue;
      const set = m.get(pair.account) ?? new Set<string>();
      set.add(pair.payee);
      m.set(pair.account, set);
    }
    return m.size > 0 ? m : null;
  }, [chartOnly]);

  const stackedAll = useMemo(
    () => chartNothingPicked
      ? { series: [], accounts: [] }
      : stackedBalanceByAccount(
        transactions,
        // Девять слоёв плюс «Прочие» — ровно столько цветов в палитре, так что
        // повторов не будет. Счетов меньше — слоёв меньше.
        9,
        null,
        unsyncedIds,
        chartOnly,
        chartDebtSplit,
        hasRealBalances ? valuation : null
      ),
    [transactions, hasRealBalances, valuation, unsyncedIds, chartOnly, chartDebtSplit, chartNothingPicked]
  );
  const stacked = useMemo(
    // Прореживание — см. `thinBalances`: за годы ежедневных точек тысячи.
    () => ({ ...stackedAll, series: thinBalances(clip(stackedAll.series), CHART_MAX_POINTS) }),
    [stackedAll, clip]
  );
  const netWorthAll = useNetWorthSeries(transactions);
  const netWorth = useMemo(() => clip(netWorthAll), [netWorthAll, clip]);
  /**
   * Счета для линии «Совокупно» — тот же выбор, что у «По счетам» (#111).
   * Контрагент долгового счёта здесь значит весь этот счёт: одной линией
   * долг по людям не развести. `undefined` — выбора нет, все счета «в
   * балансе». Карточки над графиком считают все счета — это капитал.
   */
  const netChartAccounts = useMemo<string[] | undefined>(() => {
    if (!chartOnly) return undefined;
    const set = new Set<string>();
    for (const key of chartOnly) set.add(parseDebtKey(key)?.account ?? key);
    return [...set];
  }, [chartOnly]);
  /**
   * Быстрый выбор накопительных (#111): «Все» снимает выбор, «Без накоплений»
   * и «Накопления» ставят соответствующие счета «в балансе» — тот же выбор,
   * что и в списке счетов, так что дальше его можно поправить руками.
   */
  const savingsPresets = useMemo(() => {
    const savingsOf = new Map(accountRows.map((r) => [r.account, r.savings]));
    // С внебалансовыми накопления и остальное делятся среди всех счетов.
    const universe = [...(chartUniverse ?? [])];
    return {
      all: [] as string[],
      noSavings: universe.filter((t) => !savingsOf.get(t)),
      savings: universe.filter((t) => savingsOf.get(t)),
    };
  }, [accountRows, chartUniverse]);
  const savingsMode = useMemo<"all" | "noSavings" | "savings" | "custom">(() => {
    if (chartPicked.size === 0) return "all";
    const same = (list: string[]) =>
      list.length === chartPicked.size && list.every((t) => chartPicked.has(t));
    if (same(savingsPresets.noSavings)) return "noSavings";
    if (same(savingsPresets.savings)) return "savings";
    return "custom";
  }, [chartPicked, savingsPresets]);
  const netChartAll = useNetWorthSeries(transactions, netChartAccounts);
  const netChart = useMemo(() => {
    if (chartNothingPicked) return [];
    // В CSV нет известных остатков. Для разреза складываем те же потоки
    // счетов, что и в стопке, включая их стороны внутренних переводов.
    const points = !valuation && (chartRestrictedBySlice || capitalPick)
      ? stackedAll.series.map(({ date, total }) => ({ date, net: total }))
      : netChartAll;
    return thinBalances(clip(points), CHART_MAX_POINTS);
  }, [netChartAll, clip, chartNothingPicked, valuation, chartRestrictedBySlice, capitalPick, stackedAll.series]);

  /**
   * Сравнение двух точек «Совокупного баланса»: протянули мышью по графику —
   * над ним изменение в деньгах и процентах, отрезок окрашен по знаку.
   */
  const netDates = useMemo(() => netChart.map((p) => p.date), [netChart]);
  const netRange = useChartRangeSelect(netDates);
  const netChange = useMemo(
    () =>
      netRange.active
        ? rangeChange(netChart, netRange.active[0], netRange.active[1], (p) => p.net)
        : null,
    [netChart, netRange.active]
  );
  /**
   * Выделение «улеглось» — кнопку мыши отпустили. Пока тянут, данные графика
   * НЕ меняем: новый массив точек заставлял Recharts пересчитывать кривую по
   * всей истории на каждое движение мыши, и протяжка тормозила. Во время
   * протяжки — только лёгкая подсветка отрезка и границы с датами; цветной
   * кусок линии и точки на краях — после отпускания.
   */
  const netSettled = netChange !== null && !netRange.dragging;
  /** Точки с отдельной серией `sel` — значение только внутри отрезка. */
  const netData = useMemo(() => {
    if (!netChange || !netSettled) return netChart;
    const { from, to } = netChange;
    return netChart.map((p) => ({
      ...p,
      sel: p.date >= from.date && p.date <= to.date ? p.net : null,
    }));
  }, [netChart, netChange, netSettled]);
  /**
   * Прогноз до конца периода — пунктир от сегодняшнего остатка по
   * запланированным операциям выбранных счетов (`balanceForecast`). Только
   * когда период тянется дальше сегодня и у него есть конец: на «Всё время»
   * год планов вперёд растянул бы ось ради пары точек.
   */
  const todayIso = toIsoDate(new Date());
  const forecastUntil =
    viewWindow && viewWindow.to > todayIso && viewWindow.to < "9999" ? viewWindow.to : todayIso;
  const plannedAhead = useZenPlanned(todayIso, forecastUntil);
  const netForecast = useMemo<ForecastPoint[]>(() => {
    const last = netChart[netChart.length - 1];
    // Кривая кончается сегодня — или позже, если в Дзен-мани есть операции
    // будущей датой: тогда прогноз продолжает её с последней настоящей точки.
    if (chartView === "stacked" || !last || last.date < todayIso || !plannedAhead) return [];
    const picked = new Set(netChartAccounts ?? valuation?.universe ?? []);
    const ops: ForecastOp[] = plannedAhead
      .filter((p) => !p.forecast)
      .map((p) => ({
        date: p.date,
        kind: p.kind,
        amountBase: p.amountBase,
        toAmountBase:
          p.toAmount != null && p.toCurrency ? toBaseCurrency(p.toAmount, p.toCurrency, rates) : null,
        account: p.accountKey ?? p.account,
        toAccount: p.toAccountKey ?? p.toAccount,
        title: p.payee || p.comment || p.category || "Без категории",
      }));
    return balanceForecast(last.net, ops, (a) => picked.has(a), last.date, forecastUntil);
  }, [netChart, chartView, todayIso, plannedAhead, netChartAccounts, valuation, rates, forecastUntil]);
  /** Данные графика: настоящая кривая и за ней дни прогноза. */
  const netPlot = useMemo<NetPlotRow[]>(() => {
    if (netForecast.length === 0) return netData;
    const rows: NetPlotRow[] = netData.map((p, i) => (i === netData.length - 1 ? { ...p, forecast: netForecast[0].forecast } : p));
    for (const f of netForecast.slice(1)) rows.push({ date: f.date, forecast: f.forecast, planOps: f.ops });
    return rows;
  }, [netData, netForecast]);

  const netRangeColor = !netChange
    ? NET_STROKE
    : netChange.delta >= 0
      ? chartColor.income
      : chartColor.expense;

  /**
   * Нижняя граница оси у стопки — ровно сумма отрицательных слоёв (ноль, если
   * долгов в окне нет).
   *
   * Автоматика тут промахивается: она смотрит на минимум ОТДЕЛЬНОГО счёта, а не
   * на сумму отрицательной части, и на пустое место под нулём уходила четверть
   * высоты — стопка при этом упиралась в потолок.
   */
  const stackFloor = useMemo(() => {
    let floor = 0;
    let peak = 0;
    for (const point of stacked.series) {
      let neg = 0;
      let pos = 0;
      for (const acc of stacked.accounts) {
        const v = point[acc] as number;
        if (typeof v !== "number") continue;
        if (v < 0) neg += v;
        else pos += v;
      }
      if (neg < floor) floor = neg;
      if (pos > peak) peak = pos;
      // Итог тоже бывает отрицательным — когда долгов больше, чем денег.
      // Его линия обязана остаться внутри оси.
      const total = point.total as number;
      if (typeof total === "number" && total < floor) floor = total;
    }
    return { floor, peak };
  }, [stacked]);

  /**
   * Ось стопки: деления и границы задаём сами, а мелкий минус РАСТЯГИВАЕМ.
   *
   * Отдать это автоматике нельзя: увидев низ «−14 612 ₽», она округлит его до
   * миллиона вниз и отдаст под пустоту четверть высоты.
   *
   * Но и честного масштаба мало. Перерасход в полторы тысячи против шести
   * миллионов активов — это 0,02 % высоты: полоска тоньше пикселя, и минуса на
   * графике попросту не видно. Поэтому под минусы отводится своя зона внизу
   * (десятая часть высоты), и они рисуются растянутыми на неё.
   *
   * Обман это или нет — решает подпись: у нижнего деления стоит НАСТОЯЩАЯ сумма
   * («−14,6 тыс.»), рядом с нулём, так что разницу масштабов видно прямо на оси.
   * Когда минусы и без растяжения занимают свою зону (долг в треть капитала),
   * коэффициент равен единице и ось честна целиком.
   */
  const stackAxis = useMemo(() => {
    const { floor, peak } = stackFloor;
    const step = niceStep(Math.max(peak, 1) / 4);
    const top = Math.ceil(peak / step) * step || step;
    const ticks: number[] = [];
    for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
    if (floor >= 0) {
      return { domain: [0, top] as [number, number], ticks, scale: 1, floor: 0 };
    }
    // Крупные минусы (ипотека, большие долги) не растягиваем — ось честная
    // целиком, и под нулём такие же деления, как над ним. Раньше там стояло
    // одно нижнее деление, и на шкале было видно только «0» и «−6,8 млн».
    if (-floor >= top * NEG_ZONE) {
      // До десяти делений на всю высоту: шаг «круглый», лишнего места мало.
      const honestStep = niceStep((peak - floor) / 10);
      const honestTop = Math.ceil(peak / honestStep) * honestStep || honestStep;
      const bottom = -Math.ceil(-floor / honestStep) * honestStep;
      const honestTicks: number[] = [];
      for (let v = bottom; v <= honestTop + honestStep / 2; v += honestStep) {
        // Ноль — ровно ноль, без хвоста от сложения дробных шагов.
        honestTicks.push(Math.abs(v) < honestStep / 1e6 ? 0 : Math.round(v / honestStep) * honestStep);
      }
      return {
        domain: [bottom, honestTop] as [number, number],
        ticks: honestTicks,
        scale: 1,
        // Подпись нижнего деления — его собственное значение: растяжения нет.
        floor: bottom,
      };
    }
    const zone = top * NEG_ZONE;
    ticks.unshift(-zone);
    return {
      domain: [-zone, top] as [number, number],
      ticks,
      // Во сколько раз растянуты минусы. Ими же множатся области под нулём.
      scale: zone / -floor,
      floor,
    };
  }, [stackFloor]);

  /**
   * Сравнение двух дат в стопке — по «Итого»: сумме показанных счетов. Своё
   * выделение, а не общее с «Совокупно»: у видов разные ряды точек, и при
   * переключении выделение одного вида не должно всплывать на другом.
   */
  const stackDates = useMemo(() => stacked.series.map((p) => p.date), [stacked]);
  const stackRange = useChartRangeSelect(stackDates);
  const stackChange = useMemo(
    () =>
      stackRange.active
        ? rangeChange(stacked.series, stackRange.active[0], stackRange.active[1], (p) => p.total)
        : null,
    [stacked, stackRange.active]
  );
  const stackRangeColor = !stackChange
    ? chartTotalStroke
    : stackChange.delta >= 0
      ? chartColor.income
      : chartColor.expense;
  /** Высота точки «Итого» на оси стопки: минусы на ней растянуты. */
  const stackY = (v: number) => (v < 0 ? v * stackAxis.scale : v);
  /**
   * Точки стопки с готовыми высотами слоёв: плюс и минус каждого счёта и
   * «Итого» на оси. Раньше их считали функции в `dataKey` — заново на каждую
   * точку при каждой перерисовке, в том числе на каждое движение мыши.
   * Исходные остатки в точке остаются — их читает подсказка.
   */
  const stackRows = useMemo(
    () =>
      stacked.series.map((p) => {
        const row: Record<string, unknown> = { ...p };
        stacked.accounts.forEach((acc, i) => {
          const v = toNum((p as Record<string, unknown>)[acc]);
          row[`__plus${i}`] = Math.max(v, 0);
          row[`__minus${i}`] = Math.min(v, 0) * stackAxis.scale;
        });
        const total = toNum(p.total);
        row.__total = total < 0 ? total * stackAxis.scale : total;
        return row;
      }),
    [stacked, stackAxis.scale]
  );

  // Stacked-chart tooltip: per-account rows + a bold «Итого» — the day's net
  // worth, which the chart already carries on each datum as `total` (issue #27).
  const renderStackedTooltip = ({ active, payload, label }: TooltipContentProps) => {
    if (!active || !payload || payload.length === 0) return null;
    // Числа берём из САМОЙ ТОЧКИ, а не из списка нарисованных областей: каждый
    // счёт нарисован двумя областями (плюс и минус, см. ниже), и в списке он
    // встретился бы дважды половинками. В точке лежит его настоящий остаток.
    const datum = (payload[0]?.payload ?? {}) as Record<string, number | undefined>;
    // Крупное — сверху: в стопке десяток слоёв, и порядок отрисовки в подсказке
    // читается как случайный. Сортировка по величине НА ЭТОТ ДЕНЬ ставит первым
    // то, из чего в этот день и состоят деньги.
    //
    // Нулевые слои в подсказку не идут: это счета, которых в этот день ещё не
    // было или уже нет (закрытые, архивные), — строка «0 ₽» у каждого из них
    // только удлиняла список. «Итого» считается по всем, нули его не меняют.
    const allRows = stacked.accounts
      .map((acc, i) => ({
        acc,
        value: toNum(datum[acc]),
        color: STACK_COLORS[i % STACK_COLORS.length],
      }))
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    const rows = allRows.filter((r) => Math.round(r.value) !== 0);
    const total =
      datum.total ?? allRows.reduce((s, r) => s + r.value, 0);
    const facts: TooltipFact[] = rows.map((r) => ({
      label: parseDebtKey(r.acc)?.payee ?? dir.label(r.acc),
      value: formatMoney(r.value, base, { signed: true }),
      swatchColor: r.color,
      tone: r.value < 0 ? "expense" : undefined,
      strong: true,
    }));
    facts.push({
      label: "Итого",
      value: formatMoney(total, base, { signed: true }),
      icon: <Wallet />,
      tone: total >= 0 ? "income" : "expense",
      strong: true,
    });
    return (
      <ChartTooltipCard>
        <TooltipFacts title={formatDate(label as string)} facts={facts} />
      </ChartTooltipCard>
    );
  };

  /**
   * Подсказка графика с одной линией — «Совокупный баланс» и «Изменение».
   *
   * Своя вместо стандартной от Recharts: у той свой шрифт, свои отступы и своя
   * подача числа, и рядом с подсказкой стопки (а тем более с «Бюджетом») она
   * выглядела чужой. Здесь те же карточка, заголовок-дата и строка со значком.
   */
  const seriesTooltip =
    (rowsOf: (dataKey: string) => { label: string; color: string } | null) =>
    ({ active, payload, label }: TooltipContentProps) => {
      if (!active || !payload || payload.length === 0) return null;
      const facts: TooltipFact[] = [];
      for (const p of payload) {
        const meta = rowsOf(String(p.dataKey));
        if (!meta || p.value == null) continue;
        const v = toNum(p.value);
        facts.push({
          label: meta.label,
          value: formatMoney(v, base, { signed: true }),
          swatchColor: meta.color,
          tone: v > 0 ? "income" : v < 0 ? "expense" : "muted",
          strong: true,
        });
      }
      if (facts.length === 0) return null;
      return (
        <ChartTooltipCard>
          <TooltipFacts title={formatDate(label as string)} facts={facts} />
        </ChartTooltipCard>
      );
    };

  /** Линия совокупного баланса — цвет тот же, что у самой линии на графике.
   *  День прогноза — ожидаемый остаток и планы, которые его сдвинули. */
  const renderNetBalanceTooltip = seriesTooltip((key) =>
    key === "net" ? { label: "Баланс", color: NET_STROKE } : null
  );
  const renderNetTooltip = (props: TooltipContentProps) => {
    const datum = (props.payload?.[0]?.payload ?? {}) as {
      net?: number;
      forecast?: number;
      planOps?: ForecastPoint["ops"];
    };
    if (!props.active || datum.net != null || datum.forecast == null) return renderNetBalanceTooltip(props);
    const facts: TooltipFact[] = [
      {
        label: "Прогноз",
        value: formatMoney(datum.forecast, base, { signed: true }),
        swatchColor: NET_STROKE,
        tone: datum.forecast > 0 ? "income" : datum.forecast < 0 ? "expense" : "muted",
        strong: true,
      },
      ...(datum.planOps ?? []).map(
        (o): TooltipFact => ({
          label: o.title,
          value: formatMoney(o.delta, base, { signed: true }),
          icon: <CalendarClock />,
          tone: o.delta > 0 ? "income" : "expense",
        })
      ),
    ];
    return (
      <ChartTooltipCard>
        <TooltipFacts title={formatDate(props.label as string)} facts={facts} />
      </ChartTooltipCard>
    );
  };

  /**
   * «Изменение по фильтру»: накоплено с начала периода и сколько дал этот день.
   *
   * Дневная величина в данных была всегда, а показать её было негде: линия
   * нарисована одна, и подсказка от Recharts знала только про неё. Со своей
   * подсказкой вопрос «а что случилось именно в этот день» перестал требовать
   * счёта в уме по соседним точкам.
   */
  const renderFlowTooltip = ({ active, payload, label }: TooltipContentProps) => {
    if (!active || !payload || payload.length === 0) return null;
    const datum = (payload[0]?.payload ?? {}) as { balance?: number; delta?: number };
    if (datum.balance == null) return null;
    const facts: TooltipFact[] = [
      {
        label: "Накоплено",
        value: formatMoney(datum.balance, base, { signed: true }),
        swatchColor: FLOW_STROKE,
        tone: datum.balance > 0 ? "income" : datum.balance < 0 ? "expense" : "muted",
        strong: true,
      },
    ];
    if (datum.delta != null) {
      facts.push({
        label: "За день",
        value: formatMoney(datum.delta, base, { signed: true }),
        icon: <ArrowUpDown />,
        tone: datum.delta > 0 ? "income" : datum.delta < 0 ? "expense" : "muted",
      });
    }
    return (
      <ChartTooltipCard>
        <TooltipFacts title={formatDate(label as string)} facts={facts} />
      </ChartTooltipCard>
    );
  };

  function applyCalibration() {
    const amt = Number(calibAmount);
    if (!calibDate || !Number.isFinite(amt)) return;
    setCalibration({ date: calibDate, amount: amt });
    setCalibOpen(false);
  }

  function calibrateForToday() {
    const lastDate = lastTransactionDate(transactions);
    if (lastDate) setCalibDate(lastDate);
  }

  const lastDateOverall = useMemo(() => lastTransactionDate(transactions), [transactions]);
  const rawAtCalibDate = useMemo(
    () => (calibDate ? cumulativeNetAt(transactions, calibDate) : 0),
    [transactions, calibDate]
  );
  const anchors = useMemo(() => detectBalanceAnchors(transactions), [transactions]);

  function applyAnchor() {
    if (anchors.length === 0) return;
    const a = anchors[0];
    const cum = cumulativeNetAt(transactions, a.tx.date);
    setCalibration({ date: a.tx.date, amount: cum + a.amount });
    setCalibOpen(false);
  }

  function openAccount(account: string) {
    const txs = filtered.filter((t) => txOutKey(t) === account || txInKey(t) === account);
    showDrill(dir.label(account), txs, "Операции по счёту");
  }

  /**
   * Долги по людям — то, чего в самом Дзен-мани нет.
   *
   * Там счёт «Долги» один на всех: сколько должны вам и сколько должны вы,
   * свалено в один остаток. Кто за ним стоит, известно из самой операции — в
   * поле «Контрагент», — поэтому строку долгового счёта можно раскрыть и
   * увидеть разбивку. Считаем по тому же набору операций, что и сама строка:
   * на «Капитале» — по всей истории, на «Движении» — за фильтр.
   */
  function openDebtCounterparty(account: string, row: DebtCounterparty) {
    // Отбираем по ключу, а не по показанному имени: под одной строкой могут
    // лежать несколько написаний одного контрагента («OZON» и «Ozon»).
    const txs = debtSource.filter(
      (t) =>
        (txOutKey(t) === account || txInKey(t) === account) &&
        debtPayeeKey((t.payee || "").trim() || NO_COUNTERPARTY) === row.key
    );
    showDrill(`${dir.label(account)} · ${row.payee}`, txs, "Долги");
  }

  if (transactions.length === 0) return <EmptyState />;

  const totalNet = accounts.reduce((s, a) => s + a.balance, 0);
  // Headline доход/расход = real income/expense, EXCLUDING internal transfers
  // (computeKPI skips kind="transfer"). Summing per-account flows instead would
  // double-count every transfer between own accounts (both legs), inflating the
  // figures to near-equal turnover that has no match in the operations list.
  const kpi = computeKPI(filtered);
  const totalIncome = kpi.income;
  const totalExpense = kpi.expense;

  const totalAllAccounts = accountsAll.reduce((s, a) => s + a.balance, 0);
  // Пик считаем по тому, что в окне, а не «не ниже нуля»: при фильтре, где всё
  // время был минус, ноль был бы выдуманным максимумом.
  const peakNetWorth = netWorth.length
    ? netWorth.reduce((m, p) => Math.max(m, p.net), netWorth[0].net)
    : 0;
  const lastNetWorth = netWorth.length ? netWorth[netWorth.length - 1].net : 0;
  /** В окне нет ни одного дня — числа показывать нечем, и ноль тут соврал бы. */
  const noWindowData = netWorth.length === 0;
  // Точность подписей оси у графика «Совокупно»: ось там подстроена под данные,
  // и на узком размахе одного знака не хватает — все деления читаются как одно
  // и то же число.
  const netChartDigits = netChart.length === 0
    ? 1
    : netChart.length === 1
      ? axisFractionDigits(netChart[0].net * 0.95, netChart[0].net * 1.05)
      : axisFractionDigits(
        netChart.reduce((m, p) => Math.min(m, p.net), netChart[0].net),
        netChart.reduce((m, p) => Math.max(m, p.net), netChart[0].net)
      );
  const pickedTotal = chartView === "stacked" ? stacked.series.at(-1)?.total : netChart.at(-1)?.net;

  // Отдельная таблица на всю ширину. При боковом графике она идёт
  // под обеими колонками, в обычном режиме — между счетами и графиком.
  const deposits = capitalView && depositRows.length > 0 && (
    <SectionCard
      icon={PiggyBank} tone="income"
      title="Вклады"
      info={
        <>
          <p>
            <InfoTerm>Уже начислено</InfoTerm> — оценка по прошедшим датам
            выплат и сумме при открытии вклада. Прочерк означает, что для
            оценки не хватает данных.
          </p>
          <p>
            <InfoTerm>Ещё начислится</InfoTerm> — проценты, ожидаемые по
            графику, от текущего остатка. При разовой выплате сюда входят
            проценты за весь срок.
          </p>
          <p>
            <InfoTerm>На конец срока</InfoTerm> — текущий остаток плюс
            будущие проценты и уже начисленные проценты без капитализации.
            При капитализации они уже входят в остаток. Расчёт
            предполагает неизменные условия и не учитывает налог.
          </p>
        </>
      }
      right={
        <span className="text-xs text-muted tabular-nums">
          {formatNum(depositRows.length)}{" "}
          {pluralRu(depositRows.length, ["вклад", "вклада", "вкладов"])}
        </span>
      }
    >
      {/* Ширины колонок ЗАДАНЫ, а не подобраны по содержимому: иначе один
          вклад с длинным названием сдвигал бы столбцы с деньгами у всех
          остальных. Резиновым остаётся только название. */}
      <div className="overflow-x-auto -mx-1 px-1" role="region" aria-label="Таблица вкладов" tabIndex={0}>
        <table aria-label="Вклады" className="w-full table-fixed" style={{ minWidth: scaledWidth(sideChart ? "74rem" : "75rem") }}>
          <colgroup>
            {DEPOSIT_COLUMNS.map((c) => {
              const w = depositsResize.widthOf(c.key);
              return <col key={c.key} data-col={c.key} style={w ? { width: w } : undefined} />;
            })}
          </colgroup>
          <thead>
            <tr>
              {DEPOSIT_COLUMNS.map((c) => (
                <HeadCell
                  key={c.key}
                  type={c.type}
                  label={c.label}
                  colKey={c.key}
                  resize={depositsResize.handle(c.key)}
                  sort={{
                    active: depositSort.key === c.key,
                    dir: depositSort.dir,
                    onToggle: () => setDepositSort((current) => nextSort(current, c.key, c.type)),
                  }}
                />
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedDeposits.map((r) => {
              const p = r.projection;
              const done = p.daysLeft === 0;
              const key = accountKeyOf(r.account);
              const isSel = pickedAccounts.has(key);
              // Условия договора — в подсказке к названию: они объясняют
              // все числа строки, но строка таблицы остаётся одной.
              const terms = `${formatDate(r.account.startDate ?? "", "short")} — ${formatDate(p.endDate, "short")}${p.compounded ? " · С капитализацией" : ""}`;
              return (
                <tr
                  key={r.account.id}
                  {...tableRowMenu<HTMLTableRowElement>([{
                    label: isSel ? "Снять выделение счёта" : "Выбрать счёт",
                    icon: isSel ? X : Check,
                    run: () => toggleAccountSelection(key, undefined, true),
                  }])}
                  aria-selected={isSel}
                  onMouseDown={preventShiftHighlight}
                  onClick={(event) => toggleAccountSelection(key, event, true)}
                  className={`cursor-pointer group ${
                    isSel ? "bg-accent/10" : "hover:bg-panel2/50"
                  }`}
                >
                  <td className={cellClass("text")} title={`${dir.label(key)}: ${terms}`}>
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="flex shrink-0">
                        <AccountLogo
                          title={r.account.title}
                          type={r.account.type}
                          size={20}
                        />
                      </span>
                      <span className="truncate group-hover:text-accent">
                        {dir.label(key)}
                      </span>
                      <AccountChartButton iconOnly chartId={chartId} onGo={() => goToAccountChart(key)} />
                    </div>
                  </td>
                  <td className={cellClass("number")}>
                    {formatPct(p.percent / 100, 1)}
                  </td>
                  <td className={cellClass("number", { className: done ? "text-warn" : undefined })}>
                    {done
                      ? "Срок вышел"
                      : `${formatNum(p.daysLeft)} ${pluralRu(p.daysLeft, [
                          "день",
                          "дня",
                          "дней",
                        ])}`}
                  </td>
                  <td className={cellClass("date")}>
                    <time dateTime={p.endDate}>{formatDate(p.endDate, "full")}</time>
                  </td>
                  <td className={cellClass("money")}>
                    {formatMoney(r.balance, base)}
                  </td>
                  <td className={cellClass("money", { muted: p.interestAccrued === null })}>
                    {formatAccruedInterest(p.interestAccrued, base)}
                  </td>
                  <td className={cellClass("money", { muted: done })}>
                    {done ? "—" : `+${formatMoney(p.interestLeft, base)}`}
                  </td>
                  <td className={cellClass("main", { muted: p.atMaturity === null })}>
                    {p.atMaturity === null ? "—" : formatMoney(p.atMaturity, base)}
                  </td>
                </tr>
              );
            })}
          </tbody>
          {/* Итог строкой таблицы, а не подписью под ней: каждое число
              стоит под своим столбцом и читается как сумма колонки. */}
          <tfoot>
            <tr className="table-group-row">
              <td className={cellClass("text")}>Итого</td>
              <td
                className={cellClass("number", { muted: true, className: "font-normal" })}
                title="Средняя ставка, взвешенная остатком вклада"
              >
                {formatPct(depositSum.avgPercent / 100, 1)}
              </td>
              <td className="table-td" />
              <td className="table-td" />
              <td className={cellClass("money")}>
                {formatMoney(depositSum.balance, base)}
              </td>
              <td className={cellClass("money")}>
                {formatAccruedInterest(depositSum.interestAccrued, base)}
              </td>
              <td className={cellClass("money")}>
                +{formatMoney(depositSum.interestLeft, base)}
              </td>
              <td className={cellClass("money")}>
                {depositSum.atMaturity === null ? "—" : formatMoney(depositSum.atMaturity, base)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </SectionCard>
  );

  // При переносе подсказки на новую строку кнопки обеих колонок остаются на одной высоте.
  const filterRow = clsx("flex min-h-10 flex-wrap gap-3", sideChart && capitalView ? "items-start" : "items-center");

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Wallet}
        title="Счета"
        info={
          tab === "capital" && (
            <InfoPopover label="Что делают фильтры на «Капитале»">
              <p>{CAPITAL_FILTERS_HINT}</p>
            </InfoPopover>
          )
        }
      />
      {/* Панель больше не гаснет: фильтр в деле на обеих вкладках. На «Капитале»
          окно показа задаёт ПЕРИОД (в нём есть «Всё» — это и есть вся история),
          на «Движении» работает весь фильтр целиком. Отдельный переключатель
          «Считать по» тут когда-то стоял и просто повторял «Всё» из периода. */}
      {/* На «Капитале» живой только период: остаток на дату складывается из
          всей истории до неё, и фильтры по счетам, категориям и суммам его не
          меняют. Раз не меняют — гасим, иначе на экране два фильтра «Счета»
          (общий и свой у графика) и не понять, какой чем управляет. */}
      <GlobalFilters
        showDataFilters={tab !== "capital"}
        dataFiltersHint={CAPITAL_FILTERS_HINT}
      />

      {/* Выбор раздела меняет страницу целиком — рядом контролов раздела, как
          в «Топе» и «Категориях». В шапке он стоял рядом с кнопками ступени 34
          и был выше их на восемь пикселей. «Калибровка» — там же, справа: это
          настройка графика «Капитала», и только там она что-то меняет. В шапке
          она стояла и на «Движении», где нажатие ничего не показывало. */}
      <SectionControls>
        <Segmented
          tabs
          value={tab}
          onChange={setTab}
          label="Разделы страницы «Счета»"
          options={[
            {
              value: "capital",
              label: "Капитал",
              icon: Landmark,
              // Не «фильтру не подчиняется»: период на этой вкладке работает —
              // просто выбирает показанный отрезок, а не пересчитывает суммы.
              title: "Сколько денег на счетах и как менялось",
            },
            {
              value: "flow",
              label: "Движение",
              icon: ArrowLeftRight,
              title: "Поступления и списания за выбранный период",
            },
          ]}
        />
        {wide && (
          <AccountChartPosition right={prefs.chartOnRight}
            onChange={(chartOnRight) => void patchPrefs({ chartOnRight })} />
        )}
        {tab === "capital" && zenLoaded && !zenToken && (
          <button
            onClick={() => setCalibOpen((o) => !o)}
            aria-expanded={calibOpen}
            className={`btn-ghost btn-lg ${calibration ? "border-accent text-accent" : ""}`}
            title="Привязать график к фактическому балансу"
          >
            <Settings2 className="w-4 h-4" />
            {calibration ? "Калибровка вкл." : "Калибровка"}
          </button>
        )}
      </SectionControls>

      {tab === "capital" && calibOpen && !zenToken && (
        <div className="card card-pad bg-accent/5 border-accent/40">
          <CardHeader icon={Settings2} title="Калибровка совокупного баланса" />
          <p className="text-xs text-muted mb-4">
            В CSV нет начальных остатков счетов, поэтому без калибровки график
            показывает <em>изменение</em>, а не реальный баланс. Укажите, сколько
            у вас было на всех счетах в выбранный день, — весь график сдвинется
            на эту разницу.
          </p>

          {anchors.length > 0 && (
            <div className="mb-3 p-3 rounded-lg bg-panel2 border border-border flex items-start gap-3">
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">
                  Найдены операции с известным остатком: {anchors.length}
                </div>
                <div className="text-xs text-muted mt-1">
                  Дзен-мани иногда выгружает «Корректировка остатка» и
                  «Начальный остаток» обычными операциями — по ним дату и сумму
                  можно не вводить вручную. Самая свежая: {anchors[0].tx.date} ·{" "}
                  {anchors[0].tx.categoryFull}
                </div>
              </div>
              <button onClick={applyAnchor} className="btn-ghost text-xs whitespace-nowrap">
                Применить
              </button>
            </div>
          )}

          <div className="flex items-center gap-2 mb-2">
            <button onClick={calibrateForToday} className="btn-ghost text-xs">
              Использовать дату последней операции
            </button>
            <span className="text-xs text-muted">
              ({lastDateOverall || "—"})
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <div>
              <label className="label block mb-1">На дату</label>
              <DateField
                value={calibDate}
                onChange={(e) => setCalibDate(e.target.value)}
                className="input text-sm"
              />
            </div>
            <div>
              <label className="label block mb-1">У меня было ({base})</label>
              <input
                type="number"
                value={calibAmount}
                onChange={(e) => setCalibAmount(e.target.value)}
                placeholder="2900000"
                className="input text-sm"
              />
              {calibDate && (
                <div className="text-[11px] text-muted mt-1">
                  Сейчас график показывает{" "}
                  <span className="tabular-nums">
                    {formatMoney(rawAtCalibDate, base, { signed: true })}
                  </span>{" "}
                  на эту дату
                </div>
              )}
            </div>
            <div className="flex gap-2">
              <button onClick={applyCalibration} className="btn-primary text-sm flex-1">
                <CheckCircle2 className="w-4 h-4" />
                Применить
              </button>
              {calibration && (
                <button
                  onClick={async () => {
                    // Без вопроса: привязку вернёт «Отменить» на плашке.
                    const before = useCalibrationStore.getState().calibration;
                    await clearCalibration();
                    if (before)
                      toast("Калибровка сброшена", {
                        undo: () => useCalibrationStore.getState().set(before),
                      });
                  }}
                  className="btn-danger text-sm"
                  title="Сбросить"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
          <div className="text-xs text-muted mt-3">
            Действует только на график «Совокупно» и на показатель «Совокупный
            баланс». График «По счетам» остаётся от нуля — он показывает
            изменение, а не остатки.
          </div>
        </div>
      )}

      <div className={clsx(sideChart ? "accounts-side space-y-4" : "space-y-6", sideChart && !capitalView && "accounts-side-flow")}>
      <div ref={fitAccountSummary} className="accounts-summary">
        <StatRow className={clsx("accounts-capital-stats", !capitalView && "invisible")}>
          <StatCell
            label="Совокупный баланс"
            icon={<Wallet className="size-4" aria-hidden />}
            tone={noWindowData ? "accent" : lastNetWorth >= 0 ? "income" : "expense"}
            value={noWindowData ? "—" : formatMoney(lastNetWorth, base, { signed: true })}
            tooltip={
              noWindowData
                ? "Период раньше начала истории"
                : viewWindow
                  ? "На конец выбранного периода"
                  : "На последний день истории"
            }
          />
          <StatCell
            label="Наибольший баланс"
            icon={<TrendingUp className="size-4" aria-hidden />}
            tone="accent"
            value={noWindowData ? "—" : formatMoney(peakNetWorth, base)}
            tooltip={
              noWindowData
                ? "Период раньше начала истории"
                : viewWindow
                  ? "В выбранном периоде"
                  : "За всю историю"
            }
          />
        </StatRow>

        {/* ── «Движение»: всё, что подчиняется фильтру ─────────────────────── */}
        <StatRow className={capitalView ? "invisible" : undefined}>
          <StatCell
            label="Доходы"
            icon={<ArrowUp className="size-4" aria-hidden />}
            tone="income"
            value={formatMoney(totalIncome, base)}
            tooltip="Без переводов между счетами"
          />
          <StatCell
            label="Расходы"
            icon={<ArrowDown className="size-4" aria-hidden />}
            tone="expense"
            value={formatMoney(totalExpense, base)}
            tooltip="Без переводов между счетами"
          />
          <StatCell
            label="Изменение по фильтру"
            icon={<Scale className="size-4" aria-hidden />}
            tone={totalNet >= 0 ? "income" : "expense"}
            value={formatMoney(totalNet, base, { signed: true })}
            tooltip="Доходы минус расходы"
          />
          <StatCell
            label="Изменение за всю историю"
            icon={<History className="size-4" aria-hidden />}
            tone={totalAllAccounts >= 0 ? "income" : "expense"}
            value={formatMoney(totalAllAccounts, base, { signed: true })}
            // Стоит рядом с «по фильтру» намеренно: эти два числа сравнивают, и в
            // этом весь их смысл. Раньше пара терялась в середине страницы.
            tooltip="Для сравнения — без фильтра"
          />
        </StatRow>
      </div>

      {/* Список счетов виден на ОБЕИХ вкладках: это опора страницы, и прятать
          его за вкладкой — значит отвечать на вопрос «сколько у меня есть» без
          перечня счетов. Вкладка меняет не наличие списка, а его столбцы:
          остаток и доля против оборотов за период.

          Стоит сразу под итогами, выше графиков (решение 17.09.2026): за
          остатками на счета и приходят, а графики — уже разбор истории. */}
      <div ref={panelRef} className={sideChart ? "card-tray accounts-panel" : "space-y-6"}>
      <div className={sideChart ? "flex min-h-0 min-w-0 flex-col card-pad" : "card-tray card-pad"}>
        <div role="group" aria-label="Управление списком счетов" className="mb-3 shrink-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex min-w-0 flex-[1_1_15rem] flex-wrap items-center gap-x-3 gap-y-1">
              <div className="flex items-center gap-1.5 whitespace-nowrap text-sm">
                <Wallet className="w-4 h-4 shrink-0" />
                <span className="font-semibold">Счета:</span>
                {/* «11 из 29» — части одного числа, поэтому одним стилем.
                    «из N» появляется, только когда фильтр часть счетов прячет. */}
                <span className="tabular-nums">
                  {visibleRows.length}
                  {visibleRows.length !== totalAccounts && <> из {totalAccounts}</>}
                </span>
              </div>
              {/* Итог по видимому списку. Показываем всегда, когда есть что
                  складывать: при включённых фильтрах это ответ на «сколько всего
                  на накопительных», а без них — просто сумма всех счетов. */}
              {visibleRows.length > 0 && (
                <span
                  className="text-sm tabular-nums"
                  title={
                    (capitalView
                      ? hasRealBalances
                        ? "Сумма остатков по счетам из списка"
                        : "Сумма накопленного по счетам из списка"
                      : "Сумма изменений за период по счетам из списка") +
                    (hiddenCount > 0
                      ? hiddenCount === dormantCount
                        ? `. Не показано ещё ${hiddenCount} — ${dormantReason}`
                        : dormantCount > 0
                          ? `. Не показано ещё ${hiddenCount}: ${dormantCount} ${dormantReason}, остальные скрыты фильтрами`
                          : `. Не показано ещё ${hiddenCount} — скрыты фильтрами`
                      : "")
                  }
                >
                  <span className="font-semibold">
                    {capitalView
                      ? hasRealBalances
                        ? "Общий остаток"
                        : "Всего накоплено"
                      : "Общее изменение"}
                    :
                  </span>{" "}
                  <span className="whitespace-nowrap">{formatMoney(visibleTotal, base)}</span>
                </span>
              )}
            </div>
            <div className="ms-auto flex shrink-0 items-center gap-2">
              <Segmented
                size="sm"
                label="Вид списка счетов"
                value={accountsView}
                onChange={(next) =>
                  void patchPrefs(
                    next === "table"
                      ? {
                          listView: "table",
                          // В таблице колонки «Банк» нет: заголовки не подсветятся, и
                          // порядок будет выглядеть случайным. Возвращаемся к сумме.
                          ...(sortBy === "bank"
                            ? { sortBy: "balance" as const, sortDir: DEFAULT_DIR.balance }
                            : {}),
                        }
                      : {
                          listView: "cards",
                          // «Поступления», «Опер.» и прочие колонки в карточках выбрать
                          // нечем, поэтому меню сортировки показывало бы порядок,
                          // которого в нём нет. Возвращаемся к сумме — она есть на
                          // каждой карточке.
                          ...(CARD_SORT_OPTIONS.some((o) => o.value === sortBy)
                            ? {}
                            : { sortBy: "balance" as const, sortDir: DEFAULT_DIR.balance }),
                        }
                  )
                }
                options={[
                  { value: "table", label: "Таблица", icon: TableIcon },
                  { value: "cards", label: "Карточки", icon: LayoutGrid },
                ]}
              />
              <InfoPopover label="Как читать список счетов">{listHint}</InfoPopover>
            </div>
          </div>
          <div role="group" aria-label="Фильтры и сортировка счетов" className={filterRow}>
            <MultiSelect
              label="Тип"
              options={typeOptions}
              selected={typeFilter}
              onChange={setTypeFilter}
              unitForms={["тип", "типа", "типов"]}
              menuMinWidth={220}
              compactSummary
              summaryMinWidth="3.6rem"
            />
            {hasBanks && (
              <MultiSelect
                label="Банк"
                options={bankOptions}
                selected={bankFilter}
                onChange={setBankFilter}
                unitForms={["банк", "банка", "банков"]}
                menuMinWidth={240}
                compactSummary
                summaryMinWidth="4.6rem"
              />
            )}
            <DropdownMenu
                label="Признаки"
                icon={SlidersHorizontal}
                active={flagsActive > 0}
                badge={flagsActive || undefined}
                reserveBadge
                title="Фильтр по признакам счёта"
              >
                {() => (
                  <>
                    <CheckItem
                      checked={effectiveScope === "in"}
                      onChange={() => toggleBalanceScope("in")}
                      icon={Scale}
                      label="Только в балансе"
                    />
                    <CheckItem
                      checked={effectiveScope === "out"}
                      onChange={() => toggleBalanceScope("out")}
                      icon={EyeOff}
                      label="Только вне баланса"
                    />
                    <CheckItem
                      checked={effectiveSavings}
                      onChange={() => void patchPrefs({ onlySavings: !onlySavings })}
                      icon={PiggyBank}
                      label="Только накопительные"
                    />
                    {capitalView && (
                      <CheckItem
                        checked={showZeroBalances}
                        onChange={() => void patchPrefs({ showZeroBalances: !showZeroBalances })}
                        icon={CirclePlus}
                        label="Показать с нулевым остатком"
                      />
                    )}
                    <CheckItem
                      checked={showArchived}
                      onChange={() => void patchPrefs({ showArchived: !showArchived })}
                      icon={Archive}
                      label="Показать архивные"
                    />
                  </>
                )}
              </DropdownMenu>
            <DropdownMenu
              label={groupBy === "none" ? "Группировка" : GROUP_LABEL[groupBy]}
              icon={Layers}
              active={groupBy !== "none"}
              minWidth="10.5rem"
              title="Группировка списка счетов"
            >
              {(close) =>
                GROUP_OPTIONS.filter((o) => o.value !== "bank" || hasBanks).map((o) => (
                  <RadioItem
                    key={o.value}
                    checked={groupBy === o.value}
                    onSelect={() => {
                      void patchPrefs({ groupBy: o.value });
                      close();
                    }}
                    label={o.label}
                  />
                ))
              }
            </DropdownMenu>
            {/* Сортировка живёт в шапке таблицы. У карточек шапки нет — там и
                только там нужно отдельное меню. */}
            {accountsView === "cards" && (
              <DropdownMenu
                label={CARD_SORT_LABEL[sortBy] ?? "Сортировка"}
                icon={ArrowUpDown}
                active={sortBy !== "balance"}
                minWidth="9.5rem"
                title="Порядок счетов"
              >
                {(close) =>
                  CARD_SORT_OPTIONS.filter((o) => o.value !== "bank" || hasBanks).map((o) => (
                    <RadioItem
                      key={o.value}
                      checked={sortBy === o.value}
                      onSelect={() => {
                        pickSort(o.value);
                        close();
                      }}
                      label={o.label}
                    />
                  ))
                }
              </DropdownMenu>
            )}
            {/* Сброс фильтров списка — тот же значок, что у общего фильтра. */}
            <FilterResetButton
              onReset={resetListFilters}
              disabled={!listFiltersActive}
              label="Сбросить фильтры списка счетов"
              hint={listFiltersActive ? "Сбросить тип, банк и признаки" : "Фильтры списка не заданы"}
            />
          </div>
        </div>

        <div
          ref={listRef}
          className={sideChart ? "accounts-scroll" : "contents"}
          role={sideChart ? "region" : undefined}
          aria-label={sideChart ? "Список счетов" : undefined}
          tabIndex={sideChart ? 0 : undefined}
        >
        {visibleRows.length === 0 ? (
          <SectionEmpty
            variant="inline"
            action={
              hasHiddenZeroBalances ? (
                <button onClick={() => void patchPrefs({ showZeroBalances: true })} className="btn-ghost text-sm">
                  Показать с нулевым остатком
                </button>
              ) : (
                <button onClick={resetListFilters} className="btn-ghost text-sm">
                  Сбросить фильтры
                </button>
              )
            }
          >
            {hasHiddenZeroBalances ? "У счетов в списке нулевой остаток." : "Ни один счёт не подошёл под фильтр."}
          </SectionEmpty>
        ) : accountsView === "cards" ? (
          <div className={clsx("grid grid-cols-1 md:grid-cols-2 gap-3", !sideChart && "lg:grid-cols-3")}>
            {listItems.map((item) => {
              if (item.kind === "header") {
                return (
                  <div
                    key={item.key}
                    className="col-span-full flex items-baseline gap-2 min-w-0 pt-2 first:pt-0"
                  >
                    {/* Сумма стоит сразу за названием, а не у правого края
                        сетки: там её отделяла от группы пустая полоса во всю
                        ширину, и было неясно, к чему она относится. */}
                    <span className="font-semibold text-sm truncate">{item.label}</span>
                    <span className="text-xs text-muted whitespace-nowrap">
                      {formatNum(item.count)}{" "}
                      {pluralRu(item.count, ["счёт", "счёта", "счетов"])}
                    </span>
                    <span className="text-xs text-muted">·</span>
                    <span
                      className={`text-sm tabular-nums font-semibold whitespace-nowrap ${
                        item.sum < 0 ? "text-expense" : "text-text"
                      }`}
                    >
                      {formatMoney(item.sum, base)}
                    </span>
                    {capitalView &&
                      (() => {
                        const share = capitalShare(item.positive, positiveTotal);
                        if (share == null) return null;
                        return (
                          <span
                            className="text-xs text-muted tabular-nums whitespace-nowrap"
                            title="Доля от суммы положительных остатков"
                          >
                            · {formatPct(share)}
                          </span>
                        );
                      })()}
                  </div>
                );
              }
              const a = item.row;
              const isSel = pickedAccounts.has(a.account);
              const hasReal = a.balanceBase !== null;
              const selection = {
                "aria-pressed": isSel,
                onMouseDown: preventShiftHighlight,
                onClick: (event: MouseEvent<HTMLButtonElement>) => {
                  if (event.detail <= 1 || event.shiftKey || event.metaKey || event.ctrlKey) toggleAccountSelection(a.account, event);
                },
                onDoubleClick: (e: MouseEvent) => { if (!e.shiftKey && !e.metaKey && !e.ctrlKey) editSelectedAccount(a); },
              };
              // На «Движении» крупное число карточки — изменение за период, а
              // не остаток: иначе оно отвечало бы на вопрос соседней вкладки.
              const headline = capitalView ? (hasReal ? a.balanceBase! : a.delta) : a.delta;
              const headlineNeg = headline < 0;
              // Real balances are neutral when positive (match dashboard);
              // a flow delta keeps income/expense colouring.
              const headlineColor = headlineNeg
                ? "text-expense"
                : hasReal
                  ? "text-text"
                  : "text-income";
              const sparkColor = headlineNeg
                ? "rgb(var(--c-expense))"
                : "rgb(var(--c-income))";
              return (
                <div
                  key={a.account}
                  {...tableRowMenu<HTMLDivElement>([
                    { label: "Список операций", icon: List, run: () => openAccount(a.account) },
                    { label: "К графику", icon: LineChartIcon, disabled: sideChart, run: () => goToAccountChart(a.account) },
                    ...(hasReal ? [{ label: "Изменить счёт", icon: Pencil, run: () => openAccountEditor(a.id) }] : []),
                  ])}
                  className={`p-4 rounded-lg border transition-colors ${
                    isSel
                      ? "bg-accent/10 border-accent"
                      : "bg-panel2 border-border hover:border-accent/50"
                  } ${a.archive ? "opacity-60" : ""}`}
                >
                  <div className="flex items-start justify-between mb-2 gap-2">
                    <button
                      {...selection}
                      className="flex items-center gap-2 min-w-0 text-left flex-1"
                      title={a.displayTitle}
                    >
                      <AccountLogo title={a.title} type={a.type} />
                      <span className="min-w-0">
                        <span className="font-medium text-sm truncate block">
                          {a.displayTitle}
                        </span>
                        {hasReal && (
                          <span className="text-[10px] text-muted flex items-center gap-1.5">
                            {a.kind}
                            <AccountMarks
                              offBalance={a.offBalance}
                              archive={a.archive}
                              owner={memberLabelOf(a.member)}
                            />
                          </span>
                        )}
                      </span>
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {a.edited && (
                        <Badge tone="warn" title="Правка ещё не отправлена в Дзен-мани">
                          Изменён
                        </Badge>
                      )}
                      <span
                        className="pill text-[10px]"
                        title={
                          capitalView
                            ? "Операций за всю историю"
                            : "Операций за период"
                        }
                      >
                        {a.count}
                      </span>
                      {hasReal && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openAccountEditor(a.id);
                          }}
                          className="btn-icon btn-icon-sm"
                          title="Изменить счёт"
                          aria-label="Изменить счёт"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <button
                    {...selection}
                    className="block text-left w-full"
                  >
                    <div className="caps-label">
                      {capitalView ? (hasReal ? "Остаток" : "Накоплено") : "Изменение"}
                    </div>
                    <div className="flex items-end justify-between gap-2">
                      <div className="min-w-0">
                        <div
                          className={`text-xl font-bold tabular-nums truncate ${headlineColor}`}
                          title={formatMoney(headline, base, { decimals: 2 })}
                        >
                          {formatMoney(headline, base, { signed: !hasReal })}
                        </div>
                        {hasReal &&
                          a.nativeCurrency &&
                          a.nativeCurrency !== base && (
                            <div
                              className="text-[11px] text-muted tabular-nums"
                              title={formatMoney(a.nativeBalance!, a.nativeCurrency, {
                                decimals: 2,
                              })}
                            >
                              {formatMoney(a.nativeBalance!, a.nativeCurrency)}
                            </div>
                          )}
                      </div>
                      <Sparkline
                        data={accountMonthlyDeltas(transactions, a.account, 12, monthStartDay)}
                        color={sparkColor}
                        width={70}
                        height={20}
                      />
                    </div>
                    <div className="text-xs text-muted flex justify-between mt-2 mb-3">
                      {capitalView ? (
                        <>
                          <span title="Доля от суммы положительных остатков. У долгов доли нет">
                            {(() => {
                              const share = capitalShare(
                                a.balanceBase ?? a.delta,
                                positiveTotal
                              );
                              return share == null ? "" : `Доля ${formatPct(share)}`;
                            })()}
                          </span>
                          <span />
                        </>
                      ) : (
                        // Изменение за период — это и есть крупное число
                        // карточки на этой вкладке, поэтому строкой ниже оно
                        // стояло второй раз. Осталась пара, которой в заголовке
                        // нет: сколько пришло и сколько ушло.
                        <>
                          <span className="text-income" title="Поступления за период">
                            +{formatMoney(a.income, base)}
                          </span>
                          <span className="text-expense" title="Списания за период">
                            −{formatMoney(a.expense, base)}
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                  <div className={clsx("grid gap-2", !sideChart && "grid-cols-2")}>
                    <button
                      onClick={() => openAccount(a.account)}
                      className="btn-ghost text-xs"
                    >
                      <List className="w-3.5 h-3.5" />
                      Операции
                    </button>
                    {!sideChart && <AccountChartButton chartId={chartId} onGo={() => goToAccountChart(a.account)} />}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className={sideChart ? undefined : "overflow-x-auto"}>
            {/* table-fixed + colgroup keep column widths stable, so changing
                the filter (different rows/content) never reflows the columns.
                Numeric columns are sized to fit million-ruble values so nothing
                overflows its cell (which would force a horizontal scrollbar). */}
            <table
              // `acc-table`: на узком экране колонка «Тип» сжимается в ноль
              // (index.css), и таблица уже — остаток виден без прокрутки.
              className={clsx("acc-table w-full table-fixed max-sm:!min-w-[var(--acc-narrow-min)]", sideChart && "acc-table-side")}
              style={{
                // На узком экране — колонки вкладки без «Типа» плюс 9rem под
                // название: иначе названию оставалось 16 пикселей.
                ["--acc-narrow-min" as string]: `calc(${
                  (capitalView ? (hasForeignCurrency ? 29 : 23.25) : 40.75) + 9 + (hideActions ? 0 : 1.5)
                }rem * var(--tbl-scale, 1))`,
                // Минимум под НАБОР столбцов этой вкладки: на «Капитале» их
                // пять, и ширина от восьми растянула бы таблицу пустотой.
                // Плюс запас на пилюлю с именем участника, когда она есть:
                // колонка названия забирает остаток ширины, и без запаса
                // пилюля вылезала бы на соседний столбец.
                // На ширине 1280px обычная полоса прокрутки отнимает часть
                // колонки. Оставляем под название 8.5rem при стандартных действиях.
                minWidth: sideChart ? scaledWidth(capitalView ? "34rem" : "44rem") :
                  (capitalView
                    ? hasForeignCurrency
                      ? 760
                      : 670
                    : hasForeignCurrency
                      ? 1212
                      : 1122) + (showOwner ? 152 : 0) + (showStatus ? 168 : 0) + (hideActions ? 0 : 24),
              }}
            >
              <colgroup>
                {accountColumns.map((c) => {
                  const w = accountsResize.widthOf(c.key);
                  return <col key={c.key} data-col={c.key} style={w ? { width: w } : undefined} />;
                })}
              </colgroup>
              <thead>
                <tr>
                  <SortTh sortKey="alpha" col="name" resize={accountsResize} {...sortHead}>
                    Счёт
                  </SortTh>
                  <SortTh sortKey="type" col="type" resize={accountsResize} {...sortHead}>
                    Тип
                  </SortTh>
                  {showOwner && (
                    <SortTh sortKey="owner" col="owner" resize={accountsResize} {...sortHead}>
                      Владелец
                    </SortTh>
                  )}
                  {showStatus && (
                    <SortTh sortKey="status" col="status" resize={accountsResize} {...sortHead}>
                      Статус
                    </SortTh>
                  )}
                  {/* Столбцы по вкладке: на «Капитале» — сколько лежит и какая
                      это доля, на «Движении» — что происходило за период. Раньше
                      и то и другое стояло в одной таблице, из-за чего строка
                      отвечала сразу на два разных вопроса. */}
                  {capitalView ? (
                    <>
                      <SortTh sortKey="balance" type="balance" col="balance" resize={accountsResize} {...sortHead}>
                        {hasRealBalances ? "Остаток" : "Накоплено"}
                      </SortTh>
                      <SortTh sortKey="balance" type="pct" col="share" resize={accountsResize} {...sortHead}>
                        Доля
                      </SortTh>
                    </>
                  ) : (
                    <>
                      <SortTh sortKey="income" type="money" col="income" resize={accountsResize} {...sortHead}>
                        Поступления
                      </SortTh>
                      <SortTh sortKey="expense" type="money" col="expense" resize={accountsResize} {...sortHead}>
                        Списания
                      </SortTh>
                      <SortTh sortKey="delta" type="main" col="delta" resize={accountsResize} {...sortHead}>
                        Изменение
                      </SortTh>
                      <SortTh sortKey="count" type="count" col="count" resize={accountsResize} {...sortHead}>
                        Операции
                      </SortTh>
                    </>
                  )}
                  <HeadCell type="actions" label={hideActions ? "В аналитике" : "Действия"} colKey={hideActions ? "analytics" : "actions"} />
                </tr>
              </thead>
              <tbody>
                {listItems.map((item) => {
                  if (item.kind === "header") {
                    return (
                      <tr key={item.key} className="table-group-row">
                        <td className="table-td">
                          <span className="inline-block max-w-[min(100%,240px)] truncate align-bottom">
                            {item.label}
                          </span>
                          <span className="ml-2 text-xs text-muted font-normal">
                            {formatNum(item.count)}{" "}
                            {pluralRu(item.count, ["счёт", "счёта", "счетов"])}
                          </span>
                        </td>
                        <td className="table-td" colSpan={1 + extraCols} />
                        {/* Сумма группы стоит ровно под колонкой с деньгами:
                            на «Капитале» это остаток (прижат влево, как он), на
                            «Движении» — поступления (вправо). Хвост добивается
                            пустыми ячейками до конца строки. */}
                        <td
                          className={cellClass(capitalView ? "balance" : "money", {
                            // У строки группы сумма обычным начертанием, как была:
                            // 500 у остатка — для строк счетов.
                            className: clsx("!font-normal", item.sum < 0 && "text-expense"),
                          })}
                        >
                          {accountCellMoney(item.sum, base)}
                        </td>
                        {/* Доля группы встаёт ровно под колонкой «Доля» —
                            иначе процент повис бы над чужим столбцом. */}
                        {capitalView ? (
                          <>
                            <td
                              className={cellClass("pct")}
                              title="Доля от суммы положительных остатков"
                            >
                              {(() => {
                                const share = capitalShare(item.positive, positiveTotal);
                                return share == null ? "" : formatPct(share);
                              })()}
                            </td>
                            <td className="table-td" />
                          </>
                        ) : (
                          <td className="table-td" colSpan={4} />
                        )}
                      </tr>
                    );
                  }
                  const a = item.row;
                  const isSel = pickedAccounts.has(a.account);
                  const hasReal = a.balanceBase !== null;
                  const headline = hasReal ? a.balanceBase! : a.delta;
                  // Остаток — без цвета стороны; накопленное без остатков — как
                  // приход; минус — как расход.
                  const headlineTone: Tone =
                    headline < 0 ? "expense" : hasReal ? "neutral" : "income";
                  // Долговой счёт раскрывается по контрагентам; если долговых
                  // операций нет вовсе, раскрывать нечего — шеврона тоже нет.
                  //
                  // На «Капитале» рассчитавшихся не показываем: там разбивка
                  // отвечает на вопрос «кто кому должен СЕЙЧАС», а закрытый
                  // долг вносит ноль и только топит живые строки — так же, как
                  // это устроено в самом Дзен-мани (issue #80). На «Движении»
                  // окно своё, и нулевой итог за период — тоже ответ: там
                  // видно, что с человеком за месяц рассчитались.
                  const breakdown = debtsByAccount.get(a.account);
                  const allDebtRows = breakdown?.rows ?? [];
                  const debtRows = capitalView
                    ? allDebtRows.filter((d) => !d.settled)
                    : allDebtRows;
                  // Сколько остатка не легло ни на кого. Сверяем только на
                  // «Капитале»: там опорное число — остаток счёта из Дзен-мани.
                  // На «Движении» опоры нет, разбивка и обороты считаются по
                  // одному и тому же фильтру и сходятся по построению.
                  const unallocated = capitalView
                    ? unallocatedDebt(a.balanceBase, breakdown)
                    : 0;
                  // Раскрывать есть что и тогда, когда живых долгов не осталось,
                  // а остаток на счёте есть: молча спрятать расхождение — это
                  // ровно то, на что жаловались в issue #80.
                  const debt = debtRows.length > 0 || unallocated !== 0;
                  const debtsOpen = debt && openDebts.has(a.account);
                  return (
                    <Fragment key={a.account}>
                    <tr
                      {...tableRowMenu<HTMLTableRowElement>([
                        { label: "Список операций", icon: List, run: () => openAccount(a.account) },
                        { label: "К графику", icon: LineChartIcon, disabled: sideChart, run: () => goToAccountChart(a.account) },
                        { label: sliceExcludedAccounts.has(a.account) ? "Вернуть счёт в аналитику" : "Исключить счёт из аналитики",
                          icon: sliceExcludedAccounts.has(a.account) ? Eye : EyeOff, run: () => void toggleSliceAccount(a.account) },
                        ...(hasReal ? [{ label: "Изменить счёт", icon: Pencil, run: () => openAccountEditor(a.id) }] : []),
                        ...(debt ? [{ label: debtsOpen ? "Свернуть контрагентов" : "Показать контрагентов", icon: debtsOpen ? ChevronUp : ChevronDown, run: () => toggleDebts(a.account) }] : []),
                      ])}
                      onClick={(event) => {
                        if (event.detail <= 1 || event.shiftKey || event.metaKey || event.ctrlKey) toggleAccountSelection(a.account, event);
                      }}
                      aria-selected={isSel}
                      onMouseDown={preventShiftHighlight}
                      onDoubleClick={(event) => {
                        if (event.shiftKey || event.metaKey || event.ctrlKey) return;
                        if (event.target instanceof Element && event.target.closest("button, a")) return;
                        editSelectedAccount(a);
                      }}
                      className={`align-middle cursor-pointer group ${
                        isSel ? "bg-accent/10" : "hover:bg-panel2/50"
                      } ${a.archive ? "opacity-60" : ""}`}
                    >
                      <td className="table-td">
                        {/* Пометки состояния идут за названием: тип уехал в свою
                            колонку, а «вне баланса» и «архив» — свойства самого
                            счёта, не его типа. */}
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="flex shrink-0">
                            {/* 20 px — в строку таблицы 37 px; крупнее значок
                                раздвигал бы строку. */}
                            <AccountLogo title={a.title} type={a.type} size={20} />
                          </span>
                          {/* Нижний предел ширины — чтобы пометки справа не
                              дожимали название до одной буквы: колонка скорее
                              станет шире (таблица прокручивается), чем строка
                              перестанет читаться. */}
                          <span
                            className="truncate min-w-[5rem] group-hover:text-accent"
                            title={a.displayTitle}
                          >
                            {a.displayTitle}
                          </span>
                          {/* У долгового счёта остаток — это сумма по разным
                              людям, и сам по себе он мало что говорит. Шеврон
                              раскрывает, кто должен вам и кому должны вы.
                              Стоит ПОСЛЕ названия: слева он сдвигал бы все
                              строки списка вправо от заголовка колонки ради
                              одной. */}
                          {debt && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleDebts(a.account);
                              }}
                              aria-expanded={debtsOpen}
                              aria-label={
                                debtsOpen ? "Свернуть контрагентов" : "Показать контрагентов"
                              }
                              title={
                                debtsOpen ? "Свернуть контрагентов" : "Показать контрагентов"
                              }
                              className="btn-icon btn-icon-sm self-center shrink-0 -my-1"
                            >
                              <ChevronDown
                                className={`w-3.5 h-3.5 transition-transform ${
                                  debtsOpen ? "" : "-rotate-90"
                                }`}
                              />
                            </button>
                          )}
                          {a.edited && (
                            <Badge tone="warn" title="Правка ещё не отправлена в Дзен-мани" className="shrink-0">
                              Изменён
                            </Badge>
                          )}
                        </div>
                        {sideChart && (
                          <div className="ml-7 mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                            {a.kind}{hasOwners && <> · {ownerOf(a.member)}</>}
                            <AccountMarks offBalance={a.offBalance} archive={a.archive} />
                          </div>
                        )}
                      </td>
                      <td className={cellClass("text", { muted: true, className: "truncate" })}>{a.kind}</td>
                      {/* Владелец и пометки — своими столбцами, а не чипами у
                          названия: так их видно столбцом и по ним сортируется. */}
                      {showOwner && (
                        <td
                          className={cellClass("text", { muted: a.member == null, className: "truncate" })}
                          title={a.member == null ? "Общий счёт — его видят все участники" : undefined}
                        >
                          {ownerOf(a.member)}
                        </td>
                      )}
                      {showStatus && (
                        <td className={cellClass("text")}>
                          <AccountMarks offBalance={a.offBalance} archive={a.archive} />
                        </td>
                      )}
                      {capitalView && (
                        <td
                          className={cellClass("balance", { tone: headlineTone })}
                          title={formatMoney(headline, base, { decimals: 2 })}
                        >
                          {accountCellMoney(headline, base, { signed: !hasReal })}
                          {/* Валюта счёта — в скобках рядом, а не второй строкой:
                              строка таблицы не должна расти из-за одной суммы. */}
                          {hasReal && a.nativeCurrency && a.nativeCurrency !== base && (
                            <span className={clsx("text-[0.9em] text-muted font-normal", sideChart && "block")}>
                              {" "}
                              ({accountCellMoney(a.nativeBalance!, a.nativeCurrency)})
                            </span>
                          )}
                        </td>
                      )}
                      {capitalView ? (
                        <td
                          className={cellClass("pct")}
                          title="Доля от суммы положительных остатков. У долгов доли нет"
                        >
                          {(() => {
                            const share = capitalShare(
                              a.balanceBase ?? a.delta,
                              positiveTotal
                            );
                            return share == null ? "—" : formatPct(share);
                          })()}
                        </td>
                      ) : (
                        <>
                          <td className={cellClass("money")}>{accountCellMoney(a.income, base)}</td>
                          <td className={cellClass("money")}>{accountCellMoney(a.expense, base)}</td>
                          <td className={cellClass("main", { tone: toneOfSigned(a.delta) })}>
                            {accountCellMoney(a.delta, base, { signed: true })}
                          </td>
                          <td className={cellClass("count")}>{formatNum(a.count)}</td>
                        </>
                      )}
                      <td className={cellClass("actions")}>
                        <div className="flex items-center justify-center gap-0.5">
                          {!hideActions && <button
                            onClick={(e) => {
                              e.stopPropagation();
                              openAccount(a.account);
                            }}
                            className="btn-icon"
                            title="Список операций"
                            aria-label="Список операций"
                          >
                            <List className="w-4 h-4" />
                          </button>}
                          {!hideActions && !sideChart && (
                            <AccountChartButton iconOnly chartId={chartId} onGo={() => goToAccountChart(a.account)} />
                          )}
                          {/* Исключение счёта из сводной аналитики — та же
                              галочка «В аналитике», что у категорий, и правит
                              она активный разрез (#14). */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              void toggleSliceAccount(a.account);
                            }}
                            aria-pressed={sliceExcludedAccounts.has(a.account)}
                            aria-controls={capitalView ? chartId : undefined}
                            className={clsx(
                              "btn-icon",
                              sliceExcludedAccounts.has(a.account) &&
                                "text-warn bg-warn/10 hover:text-warn"
                            )}
                            title={
                              sliceExcludedAccounts.has(a.account)
                                ? `Не учитывается в аналитике (Разрез «${sliceName}»)`
                                : `Учитывается в аналитике (Разрез «${sliceName}»)`
                            }
                            aria-label={
                              sliceExcludedAccounts.has(a.account)
                                ? "Вернуть счёт в аналитику"
                                : "Исключить счёт из аналитики"
                            }
                          >
                            {sliceExcludedAccounts.has(a.account) ? (
                              <EyeOff className="w-4 h-4" aria-hidden />
                            ) : (
                              <Eye className="w-4 h-4" aria-hidden />
                            )}
                          </button>
                          {/* Редактор счёта — следующая итерация. Кнопка стоит
                              только у настоящих счетов из Дзен-мани: у строки,
                              собранной из CSV, править нечего. */}
                          {!hideActions && hasReal && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                openAccountEditor(a.id);
                              }}
                              className="btn-icon"
                              title="Изменить счёт"
                              aria-label="Изменить счёт"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {/* Разбивка долгового счёта по людям: знак — со стороны
                        владельца счетов, плюс значит «должны вам». Клик по
                        строке открывает операции этого контрагента. */}
                    {debtsOpen &&
                      debtRows.map((d, di) => (
                        <tr
                          key={`${a.account} ${d.payee}`}
                          {...tableRowMenu<HTMLTableRowElement>([
                            { label: "Список операций", icon: List, run: () => openDebtCounterparty(a.account, d) },
                            ...(d.payee !== NO_COUNTERPARTY ? [{
                              label: "Заметка о контрагенте", icon: StickyNote, run: (anchor: HTMLElement) => setDebtNote({ name: d.payee, anchor }),
                            }] : []),
                          ])}
                          onClick={() => openDebtCounterparty(a.account, d)}
                          className={clsx(
                            "cursor-pointer hover:bg-panel2/50",
                            debtReveal.isOpenedNow(a.account) && "animate-tree-row"
                          )}
                        >
                          {/* Строка под счётом с уголком к нему — как подстрока
                              любого дерева в таблицах. Сколько операций и когда
                              последняя — в подсказке: строка остаётся одной. */}
                          <td
                            className={cellClass("text", { muted: true, className: "relative truncate" })}
                            style={{ paddingLeft: treeIndent(1) }}
                            title={`${d.payee}: ${formatNum(d.count)} ${pluralRu(d.count, ["операция", "операции", "операций"])}, последняя ${formatDate(d.last)}`}
                          >
                            <TreeElbow depth={1} last={di === debtRows.length - 1 && unallocated === 0} />
                            {d.payee}
                          </td>
                          <td className={cellClass("text", { muted: true, className: "truncate" })}>
                            {d.settled
                              ? "Рассчитались"
                              : d.amount > 0
                                ? "Должны вам"
                                : "Должны вы"}
                          </td>
                          {extraCols > 0 && <td className="table-td" colSpan={extraCols} />}
                          {/* Сумма встаёт под ту же колонку, что и у счёта:
                              на «Капитале» это остаток, на «Движении» —
                              изменение за период. */}
                          {!capitalView && <td className="table-td" colSpan={2} />}
                          {/* На «Капитале» колонка — «Остаток», и сумма по человеку
                              стоит по её краю, как остатки счетов над ней. */}
                          <td
                            className={cellClass(capitalView ? "balance" : "main", {
                              tone: d.settled ? "muted" : d.amount > 0 ? "income" : "expense",
                            })}
                          >
                            {accountCellMoney(Math.abs(d.amount), base)}
                          </td>
                          {/* Хвост до конца строки — ровно две колонки на обеих
                              вкладках: «Доля» и «Действия» на «Капитале»,
                              «Операции» и «Действия» на «Движении». Раньше здесь
                              стояло три, и раскрытый долговой счёт добавлял
                              таблице ВОСЬМОЙ столбец: `table-fixed` делил
                              свободную ширину между ним и колонкой «Счёт», та
                              ужималась вдвое, и таблица на глазах съезжала
                              влево, оставляя пустое поле справа (issue #80). */}
                          <td className="table-td" />
                          {/* Заметка о человеке (#119) — в колонке действий,
                              как кнопки самого счёта; та же, что в
                              «Контрагентах» у этого имени. */}
                          <td className={cellClass("actions")}>
                            {!hideActions && <div className="flex items-center justify-center">
                              {d.payee !== NO_COUNTERPARTY && <CounterpartyNoteButton name={d.payee} />}
                            </div>}
                          </td>
                        </tr>
                      ))}
                    {/* Строка сверки: остаток счёта минус сумма по людям.
                        Разбивка складывается из операций, а остаток приходит
                        целым числом — и сойтись они обязаны не всегда. Раньше
                        разницу никто не показывал, и выглядело это так, будто
                        сумма долгов у нас просто неверная (issue #80). */}
                    {debtsOpen && unallocated !== 0 && (
                      <tr
                        className={debtReveal.isOpenedNow(a.account) ? "animate-tree-row" : undefined}
                        title={
                          "Начальный остаток, операции вне истории или курсовая разница. " +
                          "Остаток счёта из Дзен-мани минус сумма по контрагентам: " +
                          "начальный остаток счёта, операции старше загруженной истории " +
                          "или курсовая разница у валютного долга — операция пересчитана " +
                          "по курсу своего дня, а остаток счёта — по сегодняшнему."
                        }
                      >
                        <td
                          className={cellClass("text", { muted: true, className: "relative truncate" })}
                          style={{ paddingLeft: treeIndent(1) }}
                        >
                          <TreeElbow depth={1} last />
                          Не разложено по контрагентам
                        </td>
                        <td className={cellClass("text", { muted: true, className: "truncate" })}>
                          {unallocated > 0 ? "Должны вам" : "Должны вы"}
                        </td>
                        {extraCols > 0 && <td className="table-td" colSpan={extraCols} />}
                        {!capitalView && <td className="table-td" colSpan={2} />}
                        <td className={cellClass(capitalView ? "balance" : "money", { muted: true })}>
                          {accountCellMoney(Math.abs(unallocated), base)}
                        </td>
                        <td className="table-td" colSpan={2} />
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        </div>
      </div>
      {debtNote && <CounterpartyNoteEditor name={debtNote.name} open anchorRef={{ current: debtNote.anchor }} onClose={() => setDebtNote(null)} />}

      {!sideChart && deposits}

      <div
        ref={chartRef}
        id={chartId}
        role="region"
        aria-label={capitalView ? "График остатков по счетам" : "График движения по счетам"}
        aria-describedby={capitalView ? chartDescriptionId : undefined}
        tabIndex={-1}
        className={sideChart ? "accounts-side-chart card-pad" : "card-tray card-pad"}
        style={{ scrollMarginTop: "calc(var(--app-header-h, 64px) + 12px)" }}
      >
        {capitalView ? (<>
        {chartDescription && !chartNothingPicked && (
          <span id={chartDescriptionId} className="sr-only">{chartDescription}</span>
        )}
        <CardHeader
          className={sideChart ? "flex-wrap [&>div:first-child]:min-w-44" : undefined}
          icon={chartView === "stacked" ? Layers : LineChartIcon}
          title={
            capitalPick && selectedAccount
              ? `${hasRealBalances ? "Остаток по счёту" : "Накоплено по счёту"}: ${dir.label(selectedAccount)}`
              : chartView === "stacked"
                ? hasRealBalances
                  ? "Остатки по счетам"
                  : "Накоплено по счетам"
                : "Совокупный баланс"
          }
          right={
            <>
              {/* Выбор счетов — у обоих видов (#111): линия «Совокупно» с 1.9.9
                  собирается из остатков отдельных счетов, и сумма выбранных —
                  такая же честная кривая, как сумма всех. Без Дзен-мани
                  остатков по счетам нет — тогда выбор только у стопки. */}
              {capitalPick && (
                <button onClick={() => setSelectedAccount(null)} className="btn-ghost text-xs shrink-0">
                  Все счета
                </button>
              )}
              <Segmented
                size="sm"
                label="Вид графика"
                value={chartView}
                onChange={setView}
                className="shrink-0"
                options={[
                  { value: "stacked", label: "По счетам", icon: Layers, title: "Разложить по счетам" },
                  {
                    value: "single",
                    label: "Совокупно",
                    icon: LineChartIcon,
                    title: "Одной линией: активы минус долги",
                  },
                ]}
              />
            </>
          }
        />
        {/* Второй ряд — фильтры графика слева, итог сравнения двух дат справа.
            Раньше всё стояло в строке заголовка, и стоило выделить отрезок,
            как карточка сравнения выталкивала остальное: подпись под
            заголовком переносилась, кнопки съезжали. Здесь у ряда своя высота
            (как у карточки сравнения), и выделение ничего не двигает. */}
        <div className={clsx(filterRow, "mb-3", sideChart && "mt-1")}>
          {!capitalPick && chartAccountOptions.length > 1 && hasRealBalances && (
            <Segmented<"all" | "noSavings" | "savings" | "custom">
              size="sm"
              tight
              label="Накопительные счета на графике"
              value={savingsMode}
              onChange={(v) => {
                if (v !== "custom") setChartAccounts(new Set(savingsPresets[v]));
              }}
              options={[
                {
                  value: "all",
                  label: "Все",
                  title: chartWithOff || !hasOffBalanceExtra ? "Все счета" : "Все счета в балансе",
                },
                // Пустой выбор значит «все счета», поэтому вариант без
                // единого счёта выключен, а не молча показывает всё.
                {
                  value: "noSavings",
                  label: "Без накоплений",
                  title: "Без накопительных счетов",
                  disabled: savingsPresets.noSavings.length === 0 || savingsPresets.savings.length === 0,
                },
                {
                  value: "savings",
                  label: "Накопления",
                  title: "Только накопительные счета",
                  disabled: savingsPresets.savings.length === 0,
                },
              ]}
            />
          )}
          {!capitalPick && chartAccountOptions.length > 1 && (chartView === "stacked" || hasRealBalances) && (
            <MultiSelect
              className="w-48 shrink-0"
              label="Счета"
              options={chartAccountOptions}
              selected={chartPicked}
              onChange={setChartAccounts}
              renderIcon={(name) =>
                parseDebtKey(name) ? (
                  <Users className="w-[18px] h-[18px] text-muted" />
                ) : (
                  <AccountLogo title={dir.byKey.get(name)?.title ?? name} size={18} />
                )
              }
              labelOf={(name) => parseDebtKey(name)?.payee ?? dir.label(name)}
              nestedOf={(name) => parseDebtKey(name) !== null}
              nestedUnitForms={["контрагент", "контрагента", "контрагентов"]}
              groupOf={chartAccountGroup}
              unitForms={["счёт", "счёта", "счетов"]}
              searchPlaceholder="Поиск счёта"
              archivedSet={chartArchived}
              compactSummary
            />
          )}
          {!capitalPick && hasOffBalanceExtra && (chartView === "stacked" || hasRealBalances) && (
            <div className="seg-track shrink-0" role="group" aria-label="Учёт внебалансовых счетов на графике">
              <button
                type="button"
                className={clsx("seg-icon seg-icon-sm w-10", !chartWithOff && "seg-on")}
                aria-label="В балансе"
                title="Только счета в балансе"
                aria-pressed={!chartWithOff}
                onClick={() => void patchPrefs({ chartOffBalance: false })}
              >
                <Wallet size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={clsx("seg-icon seg-icon-sm w-10", chartWithOff && "seg-on")}
                aria-label="С внебалансовыми"
                title="Учитывать и счета вне баланса"
                aria-pressed={chartWithOff}
                onClick={() => void patchPrefs({ chartOffBalance: true })}
              >
                <Wallet size={16} aria-hidden="true" />
                <Plus size={12} strokeWidth={2.5} aria-hidden="true" />
              </button>
            </div>
          )}
          {capitalPick && pickedTotal != null && !chartNothingPicked && (
            <span className="self-center text-sm font-semibold tabular-nums" title="Остаток на последнюю дату графика">
              Итого {formatMoney(pickedTotal, base)}
            </span>
          )}
          <div className={clsx("ml-auto flex items-center self-center", !netChange && !stackChange && "chart-compare-hint")}>
          {chartView !== "stacked" && netChart.length > 1 && (
            <RangeCompareCard
              change={netChange}
              base={base}
              hint="Проведите мышью по графику — сравним две даты"
              onClear={netRange.clear}
            />
          )}
          {chartView === "stacked" && !chartNothingPicked && stacked.series.length > 1 && (
            <RangeCompareCard
              change={stackChange}
              base={base}
              hint="Проведите по графику для сравнения дат"
              onClear={stackRange.clear}
            />
          )}
          </div>
        </div>
        <div className={sideChart ? "min-h-0 flex-1" : "h-96"}>
          {chartNothingPicked ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-sm text-muted">
              <p id={chartDescriptionId}>{chartEmptyMessage}</p>
              {!chartPickExcluded && !chartAllExcluded && (
                <button
                  type="button"
                  onClick={() => setChartAccounts(new Set())}
                  className="btn-ghost text-xs"
                >
                  Показать все
                </button>
              )}
            </div>
          ) : chartView === "stacked" ? (
            <ChartContainer>
              {/* `stackOffset="sign"`: активы растут вверх от нуля, долги — вниз,
                  каждый от своей стороны. Без него стопка складывается подряд, и
                  долг, нарисованный после активов, утягивает всю ленту вниз, а
                  следующий актив поднимает обратно: нижний край ленты
                  оказывается не итогом, а самой глубокой точкой этого блуждания
                  — и зависит от порядка счетов. Отсюда и брались −5 млн на оси
                  при итоге −3,7 млн. */}
              <ComposedChart
                data={stackRows}
                // Знак разведён не смещением, а двумя стопками (см. области
                // ниже): «sign» умеет только складывать, а нам нужно ещё и
                // рисовать половинки по отдельности.
                stackOffset="none"
                {...stackRange.handlers}
                className="select-none"
                style={{ cursor: "crosshair" }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} />
                <XAxis
                  dataKey="date"
                  stroke={chartAxisStroke}
                  fontSize={11}
                  tickFormatter={(d) => formatDate(d, "short")}
                  minTickGap={50}
                />
                <YAxis
                  stroke={chartAxisStroke}
                  fontSize={11}
                  // У нижнего деления подпись — НАСТОЯЩАЯ сумма минусов, даже
                  // если зона под нулём растянута: иначе растяжение молча врало
                  // бы про масштаб.
                  tickFormatter={(v) =>
                    formatNum(v === stackAxis.domain[0] ? stackAxis.floor : v, {
                      compact: true,
                    })
                  }
                  // Ноль обязателен — высота слоя и есть сумма, от чего-то
                  // другого её отмерять нельзя. Ниже нуля — зона минусов;
                  // пустоты сверх неё ось не держит.
                  domain={stackAxis.domain}
                  ticks={stackAxis.ticks}
                />
                <Tooltip {...chartTooltipProps} content={renderStackedTooltip} />
                {/* Легенды нет: счёт, цвет и сумма на этот день — в подсказке,
                    а строка из десятка названий под графиком их только
                    повторяла, вместе с архивными. */}
                <ReferenceLine y={0} stroke={chartAxisStroke} strokeWidth={1} />
                {/* Каждый счёт — ДВЕ области одного цвета: плюс в стопке над
                    нулём, минус в стопке под ним. Одной областью нельзя: в день,
                    когда счёт уходит в минус, его лента ныряет со своего места в
                    стопке к нулю и закрашивает по дороге всё подряд — на графике
                    это выглядело провалом на миллионы из-за перерасхода в
                    полторы тысячи. Разведённые по знаку половинки ведут себя
                    смирно: наверху лента просто сходит на нет, а под нулём
                    появляется полоска ровно на величину минуса. */}
                {stacked.accounts.map((acc, i) => (
                  <Area
                    key={acc}
                    type="monotone"
                    dataKey={`__plus${i}`}
                    // Слой контрагента подписан человеком, а не служебным
                    // ключом: в легенде и подсказке нужно имя, по которому его
                    // и выбирали.
                    name={parseDebtKey(acc)?.payee ?? dir.label(acc)}
                    stackId="plus"
                    stroke={STACK_COLORS[i % STACK_COLORS.length]}
                    fill={STACK_COLORS[i % STACK_COLORS.length]}
                    fillOpacity={0.7}
                    isAnimationActive={false}
                  />
                ))}
                {stacked.accounts.map((acc, i) => (
                  <Area
                    key={`${acc}\u0000minus`}
                    type="monotone"
                    dataKey={`__minus${i}`}
                    // Половинка служебная: в легенде она была бы вторым таким же
                    // названием, а в подсказке — вторым таким же числом.
                    legendType="none"
                    tooltipType="none"
                    stackId="minus"
                    stroke={STACK_COLORS[i % STACK_COLORS.length]}
                    fill={STACK_COLORS[i % STACK_COLORS.length]}
                    fillOpacity={0.7}
                    isAnimationActive={false}
                  />
                ))}
                {/* Итог отдельной линией: в стопке со знаками его негде увидеть —
                    активы и долги разведены по разные стороны от нуля, а разница
                    между ними нигде не нарисована. Раньше число из подсказки не
                    совпадало ни с одним краем ленты, и это выглядело ошибкой. */}
                <Line
                  type="monotone"
                  // Итог живёт на той же оси: если он ушёл в минус, его надо
                  // растянуть так же, как области под нулём, иначе линия
                  // разойдётся с лентой, из которой она и складывается.
                  dataKey="__total"
                  name="Итого"
                  stroke={chartTotalStroke}
                  strokeWidth={2}
                  // Одна точка (первый день месяца без операций) линией не
                  // рисуется — показываем её кружком.
                  dot={
                    stacked.series.length === 1
                      ? { r: 5, fill: chartTotalStroke, stroke: "rgb(var(--c-panel))", strokeWidth: 2 }
                      : false
                  }
                  activeDot={false}
                  isAnimationActive={false}
                />
                {stackChange && (
                  <>
                    <ReferenceArea
                      x1={stackChange.from.date}
                      x2={stackChange.to.date}
                      fill={stackRangeColor}
                      fillOpacity={0.08}
                      ifOverflow="hidden"
                    />
                    {[stackChange.from, stackChange.to].map((p, i) => {
                      const at = stackDates.indexOf(p.date) / Math.max(1, stackDates.length - 1);
                      const side: "left" | "right" =
                        i === 0 ? (at < 0.12 ? "right" : "left") : at > 0.88 ? "left" : "right";
                      return (
                        <ReferenceLine
                          key={`sl-${p.date}`}
                          x={p.date}
                          stroke={chartAxisStroke}
                          strokeDasharray="4 3"
                          label={(props: { viewBox?: { x?: number; y?: number } }) => (
                            <RangeDatePill viewBox={props.viewBox} date={p.date} side={side} />
                          )}
                        />
                      );
                    })}
                    {!stackRange.dragging && [stackChange.from, stackChange.to].map((p) => (
                      <ReferenceDot
                        key={`sd-${p.date}`}
                        x={p.date}
                        y={stackY(p.value)}
                        r={5}
                        fill={stackRangeColor}
                        stroke="rgb(var(--c-panel))"
                        strokeWidth={2}
                      />
                    ))}
                  </>
                )}
              </ComposedChart>
            </ChartContainer>
          ) : (
            <ChartContainer>
              <ComposedChart
                data={netPlot}
                {...netRange.handlers}
                className="select-none"
                style={{ cursor: "crosshair" }}
              >
                <defs>
                  <linearGradient id="netfill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={NET_STROKE} stopOpacity={0.6} />
                    <stop offset="100%" stopColor={NET_STROKE} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} />
                <XAxis
                  dataKey="date"
                  stroke={chartAxisStroke}
                  fontSize={11}
                  tickFormatter={(d) => formatDate(d, "short")}
                  minTickGap={50}
                />
                <YAxis
                  stroke={chartAxisStroke}
                  fontSize={11}
                  // Одна линия — здесь ноль не обязателен, и держать его вредно:
                  // на коротком окне баланс меняется на доли процента, ось от
                  // нуля сплющивает всё движение в прямую под потолком. Ось
                  // подстраивается под данные — видно, что происходило.
                  // У стопки так нельзя: там высота слоя и есть сумма.
                  // Одна точка — размаха нет, и все деления выходили одним
                  // числом; даём шкале ±5 % вокруг остатка.
                  domain={
                    netChart.length === 1
                      ? [
                          netChart[0].net - Math.max(Math.abs(netChart[0].net) * 0.05, 1),
                          netChart[0].net + Math.max(Math.abs(netChart[0].net) * 0.05, 1),
                        ]
                      : ["auto", "auto"]
                  }
                  tickFormatter={(v) =>
                    formatNum(v, {
                      compact: true,
                      fractionDigits: netChartDigits,
                    })
                  }
                />
                <Tooltip {...chartTooltipProps} content={renderNetTooltip} />
                {netChange && (
                  <ReferenceArea
                    x1={netChange.from.date}
                    x2={netChange.to.date}
                    fill={netRangeColor}
                    fillOpacity={0.06}
                    ifOverflow="hidden"
                  />
                )}
                <Area
                  type="monotone"
                  dataKey="net"
                  // С выделением линия вне отрезка гаснет, чтобы глаз шёл за
                  // окрашенным куском — как у брокеров.
                  stroke={NET_STROKE}
                  strokeOpacity={netSettled ? 0.35 : 1}
                  strokeWidth={2}
                  fill="url(#netfill)"
                  fillOpacity={netSettled ? 0.4 : 1}
                  // Без анимации: она включалась и выключалась вместе с
                  // выделением, и после снятия график заново «вырастал».
                  isAnimationActive={false}
                  // Одна точка (первый день периода без операций) линией не
                  // рисуется: кружок и уровень через весь график ниже.
                  dot={
                    netChart.length === 1
                      ? { r: 5, fill: NET_STROKE, stroke: "rgb(var(--c-panel))", strokeWidth: 2 }
                      : false
                  }
                />
                {netForecast.length > 0 && (
                  // Прогноз — тем же цветом, но пунктиром и без заливки: это
                  // ожидание, а не деньги на счетах.
                  <Line
                    type="stepAfter"
                    dataKey="forecast"
                    stroke={NET_STROKE}
                    strokeWidth={2}
                    strokeDasharray="5 4"
                    strokeOpacity={netSettled ? 0.35 : 0.85}
                    dot={false}
                    activeDot={{ r: 4, fill: NET_STROKE, stroke: "rgb(var(--c-panel))", strokeWidth: 2 }}
                    isAnimationActive={false}
                    legendType="none"
                  />
                )}
                {netChart.length === 1 && (
                  <ReferenceLine
                    y={netChart[0].net}
                    stroke={NET_STROKE}
                    strokeDasharray="4 4"
                    label={{
                      value: `Остаток на ${dayTitle(netChart[0].date)}`,
                      position: "insideTopLeft",
                      fill: "rgb(var(--c-muted))",
                      fontSize: 11,
                    }}
                  />
                )}
                {netChange && (
                  <>
                    {netSettled && (
                      <Line
                        type="monotone"
                        dataKey="sel"
                        stroke={netRangeColor}
                        strokeWidth={2.5}
                        dot={false}
                        activeDot={false}
                        isAnimationActive={false}
                        legendType="none"
                        tooltipType="none"
                      />
                    )}
                    {[netChange.from, netChange.to].map((p, i) => {
                      // Начало подписано слева от линии, конец — справа; у
                      // края графика плашка уходит внутрь, чтобы не обрезаться.
                      const at = netDates.indexOf(p.date) / Math.max(1, netDates.length - 1);
                      const side: "left" | "right" =
                        i === 0 ? (at < 0.12 ? "right" : "left") : at > 0.88 ? "left" : "right";
                      return (
                        <ReferenceLine
                          key={`l-${p.date}`}
                          x={p.date}
                          stroke={chartAxisStroke}
                          strokeDasharray="4 3"
                          label={(props: { viewBox?: { x?: number; y?: number } }) => (
                            <RangeDatePill viewBox={props.viewBox} date={p.date} side={side} />
                          )}
                        />
                      );
                    })}
                    {netSettled && [netChange.from, netChange.to].map((p) => (
                      <ReferenceDot
                        key={`d-${p.date}`}
                        x={p.date}
                        y={p.value}
                        r={5}
                        fill={netRangeColor}
                        stroke="rgb(var(--c-panel))"
                        strokeWidth={2}
                      />
                    ))}
                  </>
                )}
              </ComposedChart>
            </ChartContainer>
          )}
        </div>
        {sideChart && !chartNothingPicked && (
          <p className="account-selection-hint mt-2 text-xs text-muted">
            Ctrl или ⌘ + клик — добавить или убрать счёт. Shift + клик — диапазон.
          </p>
        )}
        {netForecast.length > 0 && (() => {
          const end = netForecast[netForecast.length - 1];
          const delta = end.forecast - netForecast[0].forecast;
          return (
            <p className="mt-2 text-xs text-muted flex items-center gap-2">
              <svg width="18" height="2" aria-hidden="true" className="shrink-0">
                <line x1="0" y1="1" x2="18" y2="1" stroke={NET_STROKE} strokeWidth="2" strokeDasharray="5 4" />
              </svg>
              <span>
                Прогноз по запланированным операциям: к {dayTitle(end.date)} —{" "}
                <span className="text-text tabular-nums">{formatMoney(end.forecast, base)}</span>{" "}
                <span className={clsx("tabular-nums", delta < 0 ? "text-expense" : "text-income")}>
                  ({formatMoney(delta, base, { signed: true })})
                </span>
              </span>
            </p>
          );
        })()}
        </>) : (<>
        <CardHeader
          icon={TrendingUp}
          title={selectedAccount ? `Изменение по счёту: ${dir.label(selectedAccount)}` : "Изменение по фильтру"}
          subtitle="Нарастающим итогом с начала периода"
          right={
            selectedAccount && (
              <button onClick={() => setSelectedAccount(null)} className="btn-ghost text-xs">
                Все счета
              </button>
            )
          }
        />
        <div className={sideChart ? "min-h-0 flex-1" : "h-64"}>
          <ChartContainer>
            <AreaChart data={series}>
              <defs>
                <linearGradient id="bal" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={FLOW_STROKE} stopOpacity={0.5} />
                  <stop offset="100%" stopColor={FLOW_STROKE} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} />
              <XAxis
                dataKey="date"
                stroke={chartAxisStroke}
                fontSize={11}
                tickFormatter={(d) => formatDate(d, "short")}
                minTickGap={40}
              />
              <YAxis
                stroke={chartAxisStroke}
                fontSize={11}
                tickFormatter={(v) => formatNum(v, { compact: true })}
              />
              {/* Линия идёт от нуля и копит изменение за период — это не
                  остаток на счёте, и называть её «Балансом» нельзя: число
                  расходилось бы с колонкой «Остаток» в списке счетов. */}
              <Tooltip {...chartTooltipProps} content={renderFlowTooltip} />
              <Area
                type="monotone"
                dataKey="balance"
                stroke={FLOW_STROKE}
                strokeWidth={2}
                fill="url(#bal)"
              />
            </AreaChart>
          </ChartContainer>
        </div>
        </>)}
      </div>
      </div>

      {sideChart && deposits}
      </div>

      {editingAccount && (
        <AccountEditModal
          key={editingAccount.id}
          account={editingAccount}
          pending={accountEdits[editingAccount.id]}
          onClose={() => setEditingAccount(null)}
        />
      )}
    </div>
  );
}
