import { tableRowMenu, type RowAction } from "../store/useTableRowMenu";
import { useDisplayStore } from "../store/useDisplayStore";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronUp,
  List,
  Plus,
  Trash2,
  Wallet,
  ChevronDown,
  MoreHorizontal,
  Pencil,
  Check,
  X,
  ArrowUp,
  Wand2,
  Download,
  CalendarClock,
  Target,
  Scale,
  TrendingUp,
  History,
  Equal,
  Sigma,
  FileSpreadsheet,
  FileText,
  Hash,
  Tags,
  type LucideIcon,
} from "lucide-react";
import { flushSync } from "react-dom";
import { useDataStore } from "../store/useDataStore";
import { useDrillStore } from "../store/useDrillStore";
import { plannedAsTransaction, type PlannedOp } from "../lib/plannedOps";
import { plannedPlans } from "../lib/plannedPlans";
import { useBudgetSources } from "../hooks/useBudgetSources";
import {
  budgetFactHits,
  budgetMonthTotals,
  budgetPlanRows,
  budgetUnplannedRows,
  openingBudgetRow,
  type BudgetMonthRow,
} from "../lib/budgetMonth";
import { useBudgetsStore } from "../store/useBudgetsStore";
import { useBudgetEditsStore } from "../store/useBudgetEditsStore";
import { useCategoryMetaStore } from "../store/useCategoryMetaStore";
import { budgetEditId } from "../lib/zenmoneyPush";
import { CategoryDot } from "../components/CategoryDot";
import { AccountLogo } from "../components/AccountLogo";
import { MenuItem } from "../components/MenuItem";
import { Popover } from "../components/Popover";
import { CategoryCascadePicker, type CategoryNode } from "../components/CategoryCascadePicker";
import { MonthCashflowChart } from "../components/MonthCashflowChart";
import { BudgetCellSummary } from "../components/BudgetCellSummary";
import { BudgetFillModal, type FillItem } from "../components/BudgetFillModal";
import { BudgetYearTable } from "../components/BudgetYearTable";
import { BudgetSettingsPopover } from "../components/BudgetSettingsPopover";
import { SectionControls } from "../components/SectionControls";
import { PeriodStepper } from "../components/PeriodStepper";
import {
  buildBudgetYear,
  copyMonthPlans,
  type PlanCellEdit,
} from "../lib/budgetYear";
import {
  useZenBalanceNow,
  useZenBalanceSpan,
  useZenOpeningBalance,
} from "../hooks/useZenPlanRules";
import { monthResidues } from "../lib/zenPlanRules";
import { nameKey } from "../lib/budgetLines";
import { buildBudgetDashboard } from "../lib/budgetDashboard";
import { BudgetDashboardPrint } from "../components/BudgetDashboardPrint";
import { BudgetDashboardView } from "../components/BudgetDashboardView";
import type { Transaction } from "../types";
import {
  budgetHits,
  type BudgetHit,
  inPerimeter,
  insidePerimeter,
  transactionsForCell,
  TRANSFER_CATEGORY,
  type BudgetScope,
} from "../lib/budgetScope";
import { NO_CATEGORY } from "../lib/zenmoneyMap";
import { useBudgetSettingsStore, type BudgetView } from "../store/useBudgetSettingsStore";
import { Segmented } from "../components/Segmented";
import { Tooltip } from "../components/Tooltip";
import { TooltipFacts, type TooltipFact } from "../components/TooltipFacts";
import { groupByCategory } from "../lib/aggregations";
import {
  plannedFor,
  addMonths,
  budgetTone,
  compareBudgetRows,
  lockedFor,
  type BudgetKind,
  type BudgetLine,
} from "../lib/budgets";
import {
  formatMoney,
  monthTitle,
} from "../lib/format";
import { StatCell, StatRow, type StatTone } from "../components/SectionCard";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { BudgetExportModal } from "../components/BudgetExportModal";
import {
  BudgetYearFormModal,
  type BudgetYearFormExportOpts,
} from "../components/BudgetYearFormModal";
import { BudgetYearFormPrint } from "../components/BudgetYearFormPrint";
import {
  budgetExportFileName,
  type BudgetExportFormat,
} from "../lib/budgetExportName";
import type { BudgetPdfForm } from "../lib/budgetDashboardPrint";
import {
  YEAR_FORM_MONTH,
  budgetYearFormFileName,
  buildBudgetYearForm,
} from "../lib/budgetYearForm";
import {
  budgetTagFilterActive,
  budgetTagOptions,
  filterTransactionsByBudgetTags,
  pruneMonthRowsWithoutFact,
  pruneYearReportWithoutFact,
} from "../lib/budgetTagFilter";
import { tagLabel } from "../lib/operationTags";
import { confirm } from "../store/useConfirmStore";
import { useTagModeStore } from "../store/useTagModeStore";
import { MultiSelect } from "../components/MultiSelect";
import { InfoPopover } from "../components/InfoPopover";
import { Badge, type BadgeTone } from "../components/Badge";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { currentPeriod, periodRange, spanDays, localToday } from "../lib/period";
import { monthProgress as progressOf } from "../lib/dashboardModel";
import { Collapse } from "../components/Collapse";

/** Строка бюджета месяца — общая с «Отчётом за период» (`lib/budgetMonth`). */
type Row = BudgetMonthRow;

export function BudgetsPage() {
  const transactions = useDataStore((s) => s.transactions);
  const base = useDataStore((s) => s.rates.base);
  const showDrill = useDrillStore((s) => s.show);
  // Первый день отчётного месяца — тот же, что во всей аналитике и в Дзен-мани.
  // Весь раздел считает по ОТЧЁТНОМУ периоду: ключ месяца («2026-09») приходит
  // из Дзен-мани как есть, а факт под этот ключ собирается с 15.09 по 14.10.
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);
  const periodLoaded = useReportPeriodStore((s) => s.loaded);
  const lines = useBudgetsStore((s) => s.lines);
  const addLine = useBudgetsStore((s) => s.addLine);
  const setOverride = useBudgetsStore((s) => s.setOverride);
  const applyPlans = useBudgetsStore((s) => s.applyPlans);
  const hydrate = useBudgetsStore((s) => s.hydrate);
  const loaded = useBudgetsStore((s) => s.loaded);
  // Plan changes queue here and flush via the normal Push flow (Settings push
  // mode). `pendingBudget` lets a row show «ждёт отправки в Дзен».
  const queueBudget = useBudgetEditsStore((s) => s.queue);
  const queueBudgets = useBudgetEditsStore((s) => s.queueMany);
  const budgetEdits = useBudgetEditsStore((s) => s.edits);

  // Настройки бюджета: периметр счетов, переводы, вид и прогноз по умолчанию.
  const settings = useBudgetSettingsStore();
  const settingsLoaded = settings.loaded;

  useEffect(() => {
    if (!loaded) hydrate();
  }, [loaded, hydrate]);
  // Периметр, правила «Планов», прогнозы и назначенные операции Дзен-мани,
  // живой справочник — общие с «Отчётом за период»: бюджет месяца у обоих
  // считается одной функцией (`lib/budgetMonth`).
  const { sources, scope, zenRules, zenPlanned, plannedAsPlan, livePaths } = useBudgetSources();

  // График движения денег считает сам по операциям — ему отдаём только то, что
  // внутри периметра.
  const scopedTx = useMemo(() => insidePerimeter(transactions, scope), [transactions, scope]);

  // Отбор по тегу операции (#163): хэштег / вторая категория, не статья бюджета.
  const tagMode = useTagModeStore((s) => s.mode);
  const separateHashCategories = useDisplayStore((s) => s.separateHashCategories);
  const includePrimaryHashCategories = separateHashCategories && tagMode === "categories";
  const [opTags, setOpTags] = useState<Set<string>>(() => new Set());
  /** На время выгрузки «полного» файла — игнорировать отбор на экране. */
  const [exportBypassTags, setExportBypassTags] = useState(false);
  const tagFilter = useMemo(
    () => ({
      tags: exportBypassTags ? new Set<string>() : opTags,
      mode: tagMode,
      includePrimaryHashCategories,
    }),
    [exportBypassTags, opTags, tagMode, includePrimaryHashCategories]
  );
  const tagFilterOn = budgetTagFilterActive(opTags) && !exportBypassTags;
  const analysisTx = useMemo(
    () => filterTransactionsByBudgetTags(transactions, tagFilter),
    [transactions, tagFilter]
  );
  const analysisScopedTx = useMemo(
    () => insidePerimeter(analysisTx, scope),
    [analysisTx, scope]
  );
  const opTagOptions = useMemo(
    () => budgetTagOptions(scopedTx, tagMode, includePrimaryHashCategories),
    [scopedTx, tagMode, includePrimaryHashCategories]
  );

  const cur = currentPeriod(monthStartDay);
  const [ym, setYm] = useState(() =>
    currentPeriod(useReportPeriodStore.getState().monthStartDay)
  );
  // Первый день отчётного месяца читается из базы асинхронно, и до этого
  // «текущий период» считается по календарю — в первые его дни это промах на
  // целый месяц. Один раз, как настройка прочитана, переставляем период на
  // настоящий; дальше он принадлежит пользователю.
  const periodAnchored = useRef(false);
  useEffect(() => {
    if (!periodLoaded || periodAnchored.current) return;
    periodAnchored.current = true;
    setYm(currentPeriod(useReportPeriodStore.getState().monthStartDay));
  }, [periodLoaded]);
  const isCurrent = ym === cur;
  /** Границы выбранного отчётного месяца — по ним отбираются все его операции. */
  const range = useMemo(() => periodRange(ym, monthStartDay), [ym, monthStartDay]);
  // Входящий баланс периода — строкой поступлений, если так в настройках
  // «Планов» Дзен-мани.
  const openingBalanceSum = useZenOpeningBalance(
    zenRules,
    range.from,
    localToday(),
    settings.includeOffBalance
  );
  const inMonth = useCallback(
    (date: string | undefined) => {
      const day = (date || "").slice(0, 10);
      return day >= range.from && day <= range.to;
    },
    [range]
  );
  // Past/future months are "complete" for projection purposes (no linear
  // extrapolation); only the current month is partially elapsed. Доля считается
  // по ОТЧЁТНОМУ периоду — тем же расчётом, что и на главной.
  const monthProgress = isCurrent ? progressOf(ym, new Date(), monthStartDay).progress : 1;

  const plannedByDay = useMemo(() => {
    const days = spanDays(range.from, range.to);
    const income = new Array(days + 1).fill(0);
    const expense = new Array(days + 1).fill(0);
    // Периметр счетов действует и на планы: если бюджет сужен до карты, чужой
    // счёт не должен подрисовывать ступеньку на графике. Пустой периметр —
    // все счета, как и везде в разделе.
    const inScope = (account: string) => inPerimeter(scope, account);
    for (const p of zenPlanned) {
      if (p.forecast) continue;
      const day = p.date.slice(0, 10);
      if (day < range.from || day > range.to) continue;
      // Индекс — номер дня ВНУТРИ периода, как и ось графика.
      const d = spanDays(range.from, day);
      if (!(d >= 1 && d <= days)) continue;
      // Перевод через границу баланса — ступенькой своей стороны, как в
      // приложении (платёж по кредиту 31-го — расход 31-го).
      if (p.kind === "transfer") {
        for (const hit of budgetHits(plannedAsTransaction(p), scope))
          if (hit.planGroup) (hit.kind === "income" ? income : expense)[d] += hit.amount;
        continue;
      }
      if (!inScope(p.accountKey ?? p.account)) continue;
      if (p.kind === "income") income[d] += p.amountBase;
      else if (p.kind === "expense") expense[d] += p.amountBase;
    }
    return { income, expense };
  }, [zenPlanned, range, scope]);


  /**
   * «Ещё в плане» по статьям выбранного месяца — назначенные операции, которые
   * ещё впереди.
   *
   * Дзен-мани делит остаток по статье надвое: что уже назначено на конкретные
   * даты и что ещё свободно. У нас была одна полоса «потрачено из плана», и по
   * ней нельзя было понять, свободны эти деньги или уже расписаны.
   */
  const aheadByTag = useMemo(() => {
    const today = localToday();
    const m = new Map<string, { sum: number; ops: PlannedOp[] }>();
    for (const p of plannedPlans(zenPlanned, scope, today, monthStartDay, !!zenRules?.forecasts)) {
      if (p.ym !== ym || p.ahead <= 0) continue;
      // Ключ тот же, что у `budgetKey` ниже; собираем его здесь, чтобы не
      // тянуть объявление функции выше по файлу.
      m.set([p.kind, p.category, p.subcategory ?? ""].join("\u0000"), {
        sum: p.ahead,
        ops: p.aheadOps,
      });
    }
    return m;
  }, [zenPlanned, scope, ym, monthStartDay, zenRules]);

  // ── Inline add: a draft row inside the «Расходы»/«Доходы» section ──
  const [draftKind, setDraftKind] = useState<BudgetKind | null>(null);
  const [fCat, setFCat] = useState("");
  const [fSub, setFSub] = useState(""); // "" = вся категория (родительский тег)
  const [fAmount, setFAmount] = useState("");
  const dKind: BudgetKind = draftKind ?? "expense";

  const catsByKind = useMemo(() => {
    const top = groupByCategory(transactions, "top");
    return {
      expense: top.filter((c) => c.expense > 0).map((c) => c.category),
      income: top.filter((c) => c.income > 0).map((c) => c.category),
    };
  }, [transactions]);
  const formCats = catsByKind[dKind];

  // Sub-categories present in the data, per parent category — populates the
  // «подкатегория» selector so a budget can target one sub-tag.
  const subsByCat = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const t of transactions) {
      if (!t.subcategory) continue;
      if (!m.has(t.category)) m.set(t.category, new Set());
      m.get(t.category)!.add(t.subcategory);
    }
    return m;
  }, [transactions]);

  // (kind, category, sub) already budgeted THIS month — the «Добавить» dropdowns
  // offer only what isn't budgeted yet, and the save is blocked on a duplicate.
  /**
   * Ключ статьи на этой странице.
   *
   * Имена НОРМАЛИЗУЮТСЯ (см. `budgetLines`): хвостовой пробел или неразрывный
   * пробел в названии тега невидимы на экране, но раньше разводили одну статью
   * на две — строку плана и «назначенную операцию» с тем же названием, и обе
   * показывались рядом.
   */
  const budgetKey = (kind: string, cat: string, sub: string | null) =>
    nameKey(kind as BudgetKind, cat, sub);
  const budgetedThisMonth = useMemo(() => {
    const s = new Set<string>();
    for (const l of lines)
      if (plannedFor(l, ym) !== 0) s.add(budgetKey(l.kind, l.category, l.subcategory ?? null));
    return s;
  }, [lines, ym]);
  const dupLine = budgetedThisMonth.has(budgetKey(dKind, fCat, fSub || null));
  // Picker tree: categories of this kind, with already-budgeted sub-tags removed
  // and categories whose parent + every sub are taken dropped entirely.
  const categoryNodes = useMemo<CategoryNode[]>(() => {
    const nodes: CategoryNode[] = [];
    for (const c of formCats) {
      const subs = [...(subsByCat.get(c) ?? [])]
        .filter((s) => !budgetedThisMonth.has(budgetKey(dKind, c, s)))
        .sort((a, b) => a.localeCompare(b, "ru"));
      const parentTaken = budgetedThisMonth.has(budgetKey(dKind, c, null));
      if (!parentTaken || subs.length > 0) nodes.push({ name: c, subs });
    }
    return nodes;
  }, [formCats, subsByCat, budgetedThisMonth, dKind]);

  function resetForm() {
    setFCat("");
    setFSub("");
    setFAmount("");
    setDraftKind(null);
  }
  /** Start an empty draft row in the given section (the «+» button). */
  function startDraft(kind: BudgetKind) {
    setDraftKind(kind);
    setFCat("");
    setFSub("");
    setFAmount("");
  }
  /** Start a draft pre-filled with a tag (from the «Без бюджета» list) — the
   *  optional sub-category lets a sub-tag suggestion fill straight in. */
  function submitLine() {
    const amt = Number(fAmount);
    if (!fCat || !amt || amt <= 0 || dupLine) return;
    const sub = fSub || null;
    // Per-month model, like imported lines: the plan is an override for THIS
    // month. If a line for this tag already exists (e.g. it had a plan in other
    // months), set its override; otherwise create a new line. Then queue a push
    // so the plan reaches Zenmoney «Планы» (obeys push mode).
    const existing = lines.find(
      (l) => l.kind === dKind && l.category === fCat && (l.subcategory ?? null) === sub
    );
    if (existing) {
      setOverride(existing.id, ym, amt);
    } else {
      addLine({
        category: fCat,
        subcategory: sub,
        kind: dKind,
        amount: 0,
        recurrence: "monthly",
        startMonth: ym,
        endMonth: null,
        overrides: { [ym]: amt },
      });
    }
    void queueBudget({ kind: dKind, category: fCat, subcategory: sub, ym, amount: amt });
    resetForm();
  }

  // Set THIS month's plan for a tag, upserting by (kind, category, sub) instead
  // of by line.id — so a row whose line doesn't exist yet (a parent that has
  // sub-plans but no own plan) is just as editable as one that does. Always
  // queues the push (obeys push mode), like submitLine.
  function setPlan(
    tag: { kind: BudgetKind; category: string; subcategory: string | null },
    amount: number
  ) {
    const existing = lines.find(
      (l) =>
        l.kind === tag.kind &&
        l.category === tag.category &&
        (l.subcategory ?? null) === tag.subcategory
    );
    if (existing) {
      void setOverride(existing.id, ym, amount);
    } else if (amount > 0) {
      addLine({
        category: tag.category,
        subcategory: tag.subcategory,
        kind: tag.kind,
        amount: 0,
        recurrence: "monthly",
        startMonth: ym,
        endMonth: null,
        overrides: { [ym]: amount },
      });
    }
    void queueBudget({ ...tag, ym, amount });
  }

  // ── Вид: месяц, годовой свод или сводка по году ──
  const [view, setView] = useState<BudgetView>("month");
  // Настройки приезжают из базы асинхронно, поэтому вид по умолчанию ставим
  // один раз — после этого переключатель принадлежит пользователю.
  const viewApplied = useRef(false);
  useEffect(() => {
    if (!settingsLoaded || viewApplied.current) return;
    viewApplied.current = true;
    setView(settings.defaultView);
  }, [settingsLoaded, settings.defaultView]);

  const year = Number(ym.slice(0, 4));
  /** Годовые виды — свод и дашборд: обоим нужен весь год данных и «Экспорт». */
  const yearView = view !== "month";
  /**
   * Период в шапке — месяц. Годом он остаётся только в годовом своде: там на
   * экране все двенадцать месяцев сразу, и выбирать из них нечего.
   */
  const monthPeriod = view !== "year";
  const rowOrder = settings.rowOrder;
  // Живые категории — чтобы статьи с именем, которого в справочнике больше
  // нет, и без единой траты за год не висели в отчёте (#77). В режиме CSV
  // справочника нет, хук вернёт null, и ничего не отсеивается.
  const buildYearReportFrom = useCallback(
    (targetYear: number, txs: Transaction[], planned = plannedAsPlan) => {
      const raw = buildBudgetYear(
        lines,
        txs,
        targetYear,
        scope,
        rowOrder,
        planned,
        livePaths ?? undefined,
        monthStartDay
      );
      // При отборе по тегу прячем статьи без факта; план оставшихся полный.
      return tagFilterOn ? pruneYearReportWithoutFact(raw) : raw;
    },
    [lines, scope, rowOrder, plannedAsPlan, livePaths, monthStartDay, tagFilterOn]
  );
  const buildYearReport = useCallback(
    (targetYear: number) => buildYearReportFrom(targetYear, analysisTx),
    [buildYearReportFrom, analysisTx]
  );
  const yearReport = useMemo(() => buildYearReport(year), [buildYearReport, year]);
  /** Полный свод без отбора по тегу — для выгрузки «Нет, полный файл». */
  const fullYearReport = useMemo(
    () =>
      buildBudgetYear(
        lines,
        transactions,
        year,
        scope,
        rowOrder,
        plannedAsPlan,
        livePaths ?? undefined,
        monthStartDay
      ),
    [lines, transactions, year, scope, rowOrder, plannedAsPlan, livePaths, monthStartDay]
  );
  /** Сдвиг года сохраняет месяц: вернувшись в месячный вид, попадаешь в тот же. */
  const shiftYear = (d: number) => setYm((m) => addMonths(m, d * 12));

  // ── Выгрузка годового отчёта в Excel ──
  const prevYearReport = useMemo(
    () => buildYearReportFrom(year - 1, analysisTx, []),
    [buildYearReportFrom, year, analysisTx]
  );
  const fullPrevYearReport = useMemo(
    () =>
      buildBudgetYear(
        lines,
        transactions,
        year - 1,
        scope,
        rowOrder,
        [],
        livePaths ?? undefined,
        monthStartDay
      ),
    [lines, transactions, year, scope, rowOrder, livePaths, monthStartDay]
  );
  /**
   * Месяц, по которому считаются показатели «за месяц» и отрезок «с начала
   * года». Для прошедшего года это декабрь — иначе годовой отчёт обрезался бы
   * на случайном месяце, выбранном в месячном виде. Для текущего — текущий.
   */
  const defaultReportMonth =
    year === Number(cur.slice(0, 4)) ? Number(cur.slice(5, 7)) - 1 : 11;
  /**
   * Выбранный вручную месяц отчёта; `null` — «как обычно», по правилу выше.
   *
   * Держим именно так, а не готовым числом: при переходе на другой год выбор
   * «как обычно» должен переехать вместе с ним, а не остаться прошлогодним
   * декабрём. В Excel месяц потом переключается прямо в книге, а PDF — растр,
   * и там это единственная возможность выбрать.
   */
  const [pickedMonth, setPickedMonth] = useState<number | null>(null);
  /**
   * Месяц показателей. На дашборде он берётся ПРЯМО ИЗ ПЕРИОДА В ШАПКЕ — того
   * же контрола «‹ Август 2026 ›», что и в месячном виде: отдельная карточка с
   * двенадцатью кнопками занимала треть первого экрана и была единственным
   * местом в разделе, где период выбирался не в шапке.
   */
  const dashboardMonth = Number(ym.slice(5, 7)) - 1;
  const reportMonthIndex =
    view === "dashboard" ? dashboardMonth : (pickedMonth ?? defaultReportMonth);
  /** Смена месяца отчёта из окна выгрузки: на дашборде она двигает период. */
  const setReportMonth = (idx: number) => {
    if (view === "dashboard") setYm(`${year}-${String(idx + 1).padStart(2, "0")}`);
    else setPickedMonth(idx);
  };
  /** Дашборд для печати — та же модель, что уходит в Excel. */
  const printDashboard = useMemo(
    () => buildBudgetDashboard(yearReport, prevYearReport, reportMonthIndex),
    [yearReport, prevYearReport, reportMonthIndex]
  );
  const [exportOpen, setExportOpen] = useState(false);
  /** Форма PDF годового отчёта: к месяцу / к году / обе (#165). */
  const [pdfForm, setPdfForm] = useState<BudgetPdfForm>("both");
  /** Меню выбора: обычный годовой отчёт или годовая форма PDF (#164). */
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const [yearFormOpen, setYearFormOpen] = useState(false);
  const [yearFormOpts, setYearFormOpts] = useState<BudgetYearFormExportOpts>(() => ({
    year,
    tags: new Set(),
    hideZeros: true,
  }));

  /** Годы, по которым есть операции, плюс текущий период ±1. */
  const formYears = useMemo(() => {
    const ys = new Set<number>([year, year - 1, year + 1, Number(cur.slice(0, 4))]);
    for (const t of transactions) {
      const y = Number(t.date.slice(0, 4));
      if (Number.isFinite(y)) ys.add(y);
    }
    return [...ys].sort((a, b) => b - a);
  }, [transactions, year, cur]);

  /**
   * Операции для годовой формы (#164):
   *   • «Нет» в вопросе про тег (`exportBypassTags`) — полный бюджет;
   *   • явный выбор в форме — только эти теги операций;
   *   • пустая форма — наследует отбор шапки (`analysisTx`).
   * Оба года формы режутся одним фильтром.
   */
  const yearFormTx = useMemo(() => {
    if (exportBypassTags) return transactions;
    if (budgetTagFilterActive(yearFormOpts.tags)) {
      return filterTransactionsByBudgetTags(transactions, {
        tags: yearFormOpts.tags,
        mode: tagMode,
        includePrimaryHashCategories,
      });
    }
    return analysisTx;
  }, [
    exportBypassTags,
    yearFormOpts.tags,
    transactions,
    tagMode,
    includePrimaryHashCategories,
    analysisTx,
  ]);
  const yearFormPrune =
    !exportBypassTags &&
    (budgetTagFilterActive(yearFormOpts.tags) || tagFilterOn);
  /** Фактически применённые теги — в заголовок PDF, не «как в поле формы». */
  const yearFormAppliedTags = useMemo(() => {
    if (exportBypassTags) return [] as string[];
    if (budgetTagFilterActive(yearFormOpts.tags)) return [...yearFormOpts.tags];
    if (budgetTagFilterActive(opTags)) return [...opTags];
    return [] as string[];
  }, [exportBypassTags, yearFormOpts.tags, opTags]);
  const yearFormReport = useMemo(() => {
    const raw = buildBudgetYear(
      lines,
      yearFormTx,
      yearFormOpts.year,
      scope,
      rowOrder,
      plannedAsPlan,
      livePaths ?? undefined,
      monthStartDay
    );
    return yearFormPrune ? pruneYearReportWithoutFact(raw) : raw;
  }, [
    lines,
    yearFormTx,
    yearFormOpts.year,
    scope,
    rowOrder,
    plannedAsPlan,
    livePaths,
    monthStartDay,
    yearFormPrune,
  ]);
  const yearFormPrevReport = useMemo(() => {
    const raw = buildBudgetYear(
      lines,
      yearFormTx,
      yearFormOpts.year - 1,
      scope,
      rowOrder,
      [],
      livePaths ?? undefined,
      monthStartDay
    );
    return yearFormPrune ? pruneYearReportWithoutFact(raw) : raw;
  }, [
    lines,
    yearFormTx,
    yearFormOpts.year,
    scope,
    rowOrder,
    livePaths,
    monthStartDay,
    yearFormPrune,
  ]);
  const yearFormDashboard = useMemo(
    () => buildBudgetDashboard(yearFormReport, yearFormPrevReport, YEAR_FORM_MONTH),
    [yearFormReport, yearFormPrevReport]
  );
  const yearForm = useMemo(
    () =>
      buildBudgetYearForm(yearFormDashboard, {
        // Метаданные для PDF: реально применённый отбор (форма или шапка).
        tags: new Set(yearFormAppliedTags),
        hideZeros: yearFormOpts.hideZeros,
      }),
    [yearFormDashboard, yearFormAppliedTags, yearFormOpts.hideZeros]
  );

  const onYearFormPreview = useCallback((opts: BudgetYearFormExportOpts) => {
    setYearFormOpts(opts);
  }, []);

  /**
   * Спросить, учитывать ли отбор по тегу в файле.
   * `true` — как на экране; `false` — полный бюджет; `null` — отмена выгрузки
   * (крестик / Escape / клик по фону). Без отбора вопрос не задаём.
   */
  const askExportWithTagFilter = async (): Promise<boolean | null> => {
    if (!budgetTagFilterActive(opTags)) return true;
    return confirm({
      title: "Учесть отбор по тегу?",
      message:
        "Да — в файл войдёт то, что сейчас на экране. Нет — полный бюджет без отбора по тегу.",
      confirmLabel: "Да",
      cancelLabel: "Нет",
    });
  };

  /** Собрать и отдать файл. `false` — отмена вопроса про тег; ошибку
   *  пробрасываем, чтобы окно выгрузки осталось открытым. */
  const runExport = async (
    format: BudgetExportFormat,
    form: BudgetPdfForm = pdfForm
  ): Promise<boolean> => {
    const withTags = await askExportWithTagFilter();
    if (withTags === null) return false;
    // Форма PDF должна попасть в печатный корень до съёмки.
    if (format === "pdf" && form !== pdfForm) flushSync(() => setPdfForm(form));
    const fileName = budgetExportFileName(
      year,
      reportMonthIndex,
      format,
      format === "pdf" ? form : undefined
    );
    try {
      if (format === "xlsx") {
        const { exportBudgetYearXlsx } = await import("../lib/budgetYearXlsx");
        await exportBudgetYearXlsx(
          withTags ? yearReport : fullYearReport,
          withTags ? prevYearReport : fullPrevYearReport,
          reportMonthIndex,
          base,
          fileName
        );
      } else {
        if (!withTags) flushSync(() => setExportBypassTags(true));
        try {
          await new Promise<void>((r) =>
            requestAnimationFrame(() => requestAnimationFrame(() => r()))
          );
          const { downloadDashboardPdf } = await import("../lib/budgetPdf");
          // Печатная вёрстка живёт порталом на `body` и на экране скрыта — на
          // время съёмки её показывают за краем окна (см. `downloadDashboardPdf`).
          const root = document.querySelector<HTMLElement>(".print-dashboard-root");
          if (!root) throw new Error("Печатная вёрстка не найдена");
          await downloadDashboardPdf(root, fileName, `Бюджет ${year}`);
        } finally {
          if (!withTags) flushSync(() => setExportBypassTags(false));
        }
      }
    } catch (e) {
      console.error(e);
      alert(
        format === "xlsx"
          ? "Годовой отчёт не выгрузился в Excel. Попробуйте ещё раз, а если повторится — обновите страницу и выгрузите снова."
          : "Отчёт не выгрузился в PDF. Попробуйте ещё раз, а если повторится — обновите страницу и выгрузите снова."
      );
      throw e;
    }
    return true;
  };

  const runYearFormExport = async (opts: BudgetYearFormExportOpts): Promise<boolean> => {
    const withTags = await askExportWithTagFilter();
    if (withTags === null) return false;
    // Превью уже синхронизировано через onPreviewChange; два кадра — чтобы
    // React успел дорисовать печатный корень перед съёмкой.
    setYearFormOpts(opts);
    const fileName = budgetYearFormFileName(opts.year);
    try {
      if (!withTags) flushSync(() => setExportBypassTags(true));
      try {
        await new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r()))
        );
        const { downloadDashboardPdf } = await import("../lib/budgetPdf");
        const root = document.querySelector<HTMLElement>(".print-year-form-root");
        if (!root) throw new Error("Печатная вёрстка годовой формы не найдена");
        await downloadDashboardPdf(root, fileName, `Годовая форма бюджета ${opts.year}`);
      } finally {
        if (!withTags) flushSync(() => setExportBypassTags(false));
      }
    } catch (e) {
      console.error(e);
      alert(
        "Годовая форма не выгрузилась в PDF. Попробуйте ещё раз, а если повторится — обновите страницу и выгрузите снова."
      );
      throw e;
    }
    return true;
  };

  // ── Заполнение по среднему ──
  /** Окно «Заполнить план» — открыто из раздела этого вида (или закрыто). */
  const [fillKind, setFillKind] = useState<BudgetKind | null>(null);
  /** Разложить предложенные суммы по статьям. Планы пишутся одной правкой
   *  (иначе шесть параллельных записей затирают друг друга), а в очередь
   *  отправки в Дзен-мани каждая статья идёт своей строкой. */
  function applyFill(items: FillItem[]) {
    savePlans(
      items.map((it) => ({
        kind: it.kind,
        category: it.category,
        subcategory: it.subcategory,
        ym,
        amount: it.amount,
      }))
    );
  }

  /** Записать правки плана и поставить их в очередь отправки — обе одной
   *  записью: поштучно из многих правок доезжала последняя. */
  function savePlans(edits: PlanCellEdit[]) {
    if (edits.length === 0) return;
    void applyPlans(edits);
    void queueBudgets(edits);
  }

  /**
   * Строки плана одного месяца. Функцией от месяца, а не только выбранного:
   * прогноз входящего баланса будущего месяца проходит по всем месяцам до
   * него (см. `forecastOpening`).
   */
  /** Источники месяца: при отборе по тегу факт — только из помеченных операций. */
  const analysisSources = useMemo(
    () => (tagFilterOn ? { ...sources, transactions: analysisTx } : sources),
    [sources, tagFilterOn, analysisTx]
  );
  const buildRows = useCallback(
    (ym: string, sc: BudgetScope = scope): Row[] => budgetPlanRows(sources, ym, sc),
    [sources, scope]
  );
  /** Строки для расчётов «свободно» / прогноза — без отбора по тегу. */
  const allMonthRows = useMemo(() => buildRows(ym), [buildRows, ym]);
  const buildAnalysisRows = useCallback(
    (month: string, sc: BudgetScope = scope): Row[] => {
      const list = budgetPlanRows(analysisSources, month, sc);
      return tagFilterOn ? pruneMonthRowsWithoutFact(list) : list;
    },
    [analysisSources, scope, tagFilterOn]
  );
  const rows = useMemo(() => buildAnalysisRows(ym), [buildAnalysisRows, ym]);

  /**
   * Сколько ещё осталось по плану выбранного месяца — по правилу Дзен-мани:
   * сумма остатков статей, назначенные операции впереди внутри. К этому
   * остатку тянется пунктир графика «Планы на месяц», как «План на день» в
   * приложении. Итог «план − факт» тут не годится: перерасход одной статьи
   * гасил в нём остаток всех остальных, и пунктир лежал плоско.
   */
  const monthLeft = useMemo(() => {
    const pending = new Map<string, number>();
    // Назначенные переводы через границу баланса («Платежи на …» у строк
    // «Кредиты и кредитки», «Накопления») — у них плана нет, остаток строки
    // = то, что ещё впереди. Сверено: «Ещё в планах» 86 935 = 19 721 + 67 214.
    const groupAhead = { income: 0, expense: 0 };
    for (const p of plannedPlans(zenPlanned, scope, undefined, monthStartDay, !!zenRules?.forecasts)) {
      if (p.ym !== ym) continue;
      if (p.planGroup) groupAhead[p.kind] += p.ahead;
      else pending.set([p.kind, p.category, p.subcategory ?? ""].join("\u0000"), p.amount);
    }
    const left = monthResidues(
      // Остаток месяца — по полному бюджету, отбор по тегу на «свободно» не влияет.
      allMonthRows.map((r) => ({
        kind: r.line.kind,
        category: r.line.category,
        subcategory: r.line.subcategory ?? null,
        planned: r.planned,
        fact: r.fact,
        ahead:
          pending.get([r.line.kind, r.line.category, r.line.subcategory ?? ""].join("\u0000")) ?? 0,
        locked: r.locked,
      }))
    );
    return { income: left.income + groupAhead.income, expense: left.expense + groupAhead.expense };
  }, [allMonthRows, zenPlanned, scope, monthStartDay, zenRules, ym]);

  /**
   * «Свободно / Не хватает до конца месяца» — как в «Планах» Дзен-мани:
   * изменение остатков на счетах «в балансе» за период (или весь остаток, если
   * в настройках учитывается входящий баланс) + «ещё поступит» − «ещё в
   * планах». Только у текущего месяца: у прошлых итог виден в карточках, у
   * будущих — во входящем балансе.
   */
  const balanceSpan = useZenBalanceSpan(
    range.from,
    localToday(),
    settings.includeOffBalance
  );
  const monthLeftover =
    isCurrent && balanceSpan
      ? (zenRules?.openingBalance ? balanceSpan.now : balanceSpan.now - balanceSpan.start) +
        monthLeft.income -
        monthLeft.expense
      : null;

  /**
   * Входящий баланс будущего месяца — прогнозный, как у Дзен-мани: остаток на
   * счетах сейчас плюс то, что по плану ещё поступит, минус то, что ещё
   * потратится, — по текущему месяцу и по каждому месяцу до выбранного.
   */
  const balanceNow = useZenBalanceNow(zenRules, settings.includeOffBalance);
  const forecastOpening = useMemo(() => {
    if (balanceNow === null || ym <= cur) return null;
    const pendingKey = (kind: string, c: string, sub: string | null, m: string) =>
      [kind, c, sub ?? "", m].join("\u0000");
    // Ещё не исполненные плановые — вместе с просроченными: у Дзен-мани они
    // держат остаток статьи.
    const pending = new Map<string, number>();
    // Назначенные переводы через границу баланса — своим итогом по месяцу
    // (у строк групп плана нет, остаток = что впереди).
    const groupAhead = new Map<string, number>();
    for (const p of plannedPlans(zenPlanned, scope, undefined, monthStartDay, !!zenRules?.forecasts)) {
      if (p.planGroup) {
        const k = `${p.ym}:${p.kind}`;
        groupAhead.set(k, (groupAhead.get(k) ?? 0) + p.ahead);
      } else pending.set(pendingKey(p.kind, p.category, p.subcategory, p.ym), p.amount);
    }
    // Прогноз приложение считает копией расчёта в режиме «Баланс vs Расходы»:
    // все переводы через границу, возвраты не вычитаются, — если в «Доходах vs
    // Расходах» выбрано что-то кроме одного входящего баланса (сверено: иначе
    // прогноз ноября расходился на 629 ₽ — ровно на возвраты в статьях с
    // остатком).
    const fc =
      zenRules && zenRules.excluded.size > 0
        ? { ...scope, zen: { ...zenRules, refunds: false, excluded: new Set<string>() } }
        : scope;
    let sum = balanceNow;
    for (let m = cur; m < ym; m = addMonths(m, 1)) {
      const left = monthResidues(
        buildRows(m, fc).map((r) => ({
          kind: r.line.kind,
          category: r.line.category,
          subcategory: r.line.subcategory ?? null,
          planned: r.planned,
          fact: r.fact,
          ahead: pending.get(pendingKey(r.line.kind, r.line.category, r.line.subcategory ?? null, m)) ?? 0,
          locked: r.locked,
        }))
      );
      sum +=
        left.income +
        (groupAhead.get(`${m}:income`) ?? 0) -
        left.expense -
        (groupAhead.get(`${m}:expense`) ?? 0);
    }
    return sum;
  }, [balanceNow, ym, cur, buildRows, zenPlanned, scope, monthStartDay, zenRules]);
  const openingShown = ym > cur ? forecastOpening : openingBalanceSum;

  /**
   * Куда операция ложится в бюджете — одно правило на строки статей и на
   * график месяца, иначе линии графика расходились бы с итогами над ним
   * (переводы через границу баланса, «Без категории»). Нога перевода «внутри
   * периметра» (`transfer`) — не статья: в итог она не идёт.
   *
   * «Без категории» `budgetHits` отсеивает — планировать неразобранное
   * нечего. Но деньги-то потрачены, и без них итог месяца не сойдётся с
   * операциями. Собираем их отдельной строкой, которую нельзя планировать.
   */
  const factHits = useCallback((t: Transaction): BudgetHit[] => budgetFactHits(t, scope), [scope]);

  /**
   * Факт месяца по дням — для графика «Планы на месяц», тем же правилом, что
   * итоги над ним: линии доходят ровно до «Расходы за месяц» и «Поступления»
   * / «Деньги на месяц». Входящий баланс (когда он учитывается) — в первый
   * день: линия поступлений начинается с него, как в приложении.
   */
  const factByDay = useMemo(() => {
    const days = spanDays(range.from, range.to);
    const income = new Array(days + 1).fill(0);
    const expense = new Array(days + 1).fill(0);
    if (openingShown != null && days >= 1) income[1] += openingShown;
    for (const t of transactions) {
      if (!inMonth(t.date)) continue;
      const d = spanDays(range.from, t.date.slice(0, 10));
      if (!(d >= 1 && d <= days)) continue;
      for (const hit of factHits(t)) {
        if (hit.transfer) continue;
        (hit.kind === "income" ? income : expense)[d] += hit.amount;
      }
    }
    return { income, expense };
  }, [transactions, inMonth, range, factHits, openingShown]);
  /**
   * Статьи, по которым в этом месяце были деньги, но плана нет.
   *
   * Раньше они жили отдельным блоком «Без бюджета» и в сводку месяца не
   * входили: итог показывал только запланированное и не сходился с лентой
   * операций за тот же месяц — «где деньги?» (issue #82). Теперь это обычные
   * строки с планом 0, в общем списке доходов и расходов; карандаш у них
   * работает так же, как у всех, и первая же заданная сумма превращает строку
   * в настоящий план.
   *
   * Считается ПОСЛЕ `rows`: статья попадает сюда, только если её ещё нет
   * наверху — ни своей строкой, ни внутри плана родительской категории.
   */
  const unplannedRows = useMemo<Row[]>(() => {
    const list = budgetUnplannedRows(analysisSources, ym, scope, rows);
    return tagFilterOn ? pruneMonthRowsWithoutFact(list) : list;
  }, [analysisSources, ym, scope, rows, tagFilterOn]);

  /**
   * «Все категории» (настройка бюджета): остальные категории справочника —
   * без плана и без операций за месяц, чтобы им сразу можно было задать план
   * карандашом, не ища через «+». Только пустые: статья с тратами уже стоит
   * наверху — своей строкой или внутри плана родителя, — и вторая строка с
   * нулём соврала бы. Справочник — категории Дзен-мани с их признаками «для
   * расходов» и «для доходов»; без подключения — категории из истории.
   */
  const categoryMeta = useCategoryMetaStore((s) => s.meta);
  const catalogRows = useMemo<Row[]>(() => {
    // При отборе по тегу пустой каталог не показываем — у этих строк нет факта.
    if (!settings.allCategories || tagFilterOn) return [];
    const present = new Set(
      [...rows, ...unplannedRows].map((r) =>
        budgetKey(r.line.kind, r.line.category, r.line.subcategory ?? null)
      )
    );
    // Статьи, по которым в месяце что-то прошло, — даже если своей строки у
    // них нет (траты подкатегории внутри плана родителя).
    const moved = new Set<string>();
    for (const t of transactions) {
      if (!inMonth(t.date)) continue;
      for (const hit of budgetHits(t, scope)) moved.add(budgetKey(hit.kind, hit.category, hit.subcategory));
    }
    const out: Row[] = [];
    const add = (kind: BudgetKind, category: string, subcategory: string | null) => {
      if (!category || category === NO_CATEGORY || category === TRANSFER_CATEGORY) return;
      const key = budgetKey(kind, category, subcategory);
      if (present.has(key) || moved.has(key)) return;
      present.add(key);
      out.push({
        line: {
          id: `catalog:${key}`,
          kind,
          category,
          subcategory,
          amount: 0,
          recurrence: "monthly",
          startMonth: ym,
          endMonth: null,
          createdAt: "",
        },
        planned: 0,
        fact: 0,
        forecast: false,
        unplanned: true,
        plannable: true,
      });
    };
    const metaKeys = Object.keys(categoryMeta);
    if (metaKeys.length > 0) {
      for (const key of metaKeys) {
        const m = categoryMeta[key];
        const cut = key.indexOf(" / ");
        const category = cut >= 0 ? key.slice(0, cut) : key;
        const sub = cut >= 0 ? key.slice(cut + 3) : null;
        if (m.showOutcome) add("expense", category, sub);
        if (m.showIncome) add("income", category, sub);
      }
    } else {
      for (const kind of ["expense", "income"] as const)
        for (const c of catsByKind[kind]) {
          add(kind, c, null);
          for (const sub of subsByCat.get(c) ?? []) add(kind, c, sub);
        }
    }
    return out;
  }, [settings.allCategories, tagFilterOn, rows, unplannedRows, transactions, inMonth, scope, categoryMeta, catsByKind, subsByCat, ym]);

  /**
   * План статьи в прошлом месяце — тем же итогом, что показывает строка:
   * у категории с подкатегориями это свой план плюс планы подкатегорий, если
   * свой не закреплён итогом (как в Дзен-мани). Для «Как в прошлом месяце» в
   * меню строки.
   */
  const prevYm = addMonths(ym, -1);
  const prevTotalOf = useCallback(
    (tag: { kind: BudgetKind; category: string; subcategory: string | null }, withSubs: boolean) => {
      const same = (l: BudgetLine) => l.kind === tag.kind && l.category === tag.category;
      const own = lines.find((l) => same(l) && (l.subcategory ?? null) === tag.subcategory);
      const ownPlan = own ? plannedFor(own, prevYm) : 0;
      if (tag.subcategory !== null || !withSubs || lockedFor(own, prevYm)) return ownPlan;
      return (
        ownPlan +
        lines.filter((l) => same(l) && !!l.subcategory).reduce((sum, l) => sum + plannedFor(l, prevYm), 0)
      );
    },
    [lines, prevYm]
  );
  /** Планы подкатегорий категории в прошлом месяце — для копии всей группы. */
  const prevSubsOf = useCallback(
    (kind: BudgetKind, category: string) =>
      lines
        .filter((l) => l.kind === kind && l.category === category && !!l.subcategory)
        .map((l) => ({ subcategory: l.subcategory as string, amount: plannedFor(l, prevYm) }))
        .filter((x) => x.amount > 0),
    [lines, prevYm]
  );

  /** Всё вместе — и запланированное, и нет. Сводка считается по этому списку,
   *  поэтому итог месяца сходится с лентой операций за тот же месяц. */
  const allRows = useMemo(() => {
    const openingRow = openingBudgetRow(openingShown, ym, cur);
    const opening: Row[] = openingRow ? [openingRow] : [];
    const merged = [...opening, ...rows, ...unplannedRows, ...catalogRows];
    const catFact = new Map<string, number>();
    const catKey = (r: Row) => `${r.line.kind}\u0000${r.line.category}`;
    for (const r of merged) catFact.set(catKey(r), (catFact.get(catKey(r)) ?? 0) + r.fact);
    // Группы переводов — в порядке «Планов» (и их настроек): накопления,
    // кредиты и кредитки, долги, остальные переводы.
    const groupRank = new Map<string, number>();
    if (zenRules)
      for (const side of ["to", "from"] as const)
        (["savings", "loans", "debts", "other"] as const).forEach((g, i) =>
          groupRank.set(zenRules.labels[side][g], i)
        );
    return merged.sort((a, b) => {
      // Входящий баланс — первым в поступлениях, как в приложении.
      if (!!a.opening !== !!b.opening) return a.opening ? -1 : 1;
      if (a.planGroup && b.planGroup && a.line.category !== b.line.category) {
        const ra = groupRank.get(a.line.category) ?? 9;
        const rb = groupRank.get(b.line.category) ?? 9;
        if (ra !== rb) return ra - rb;
      }
      if (a.line.category !== b.line.category)
        return compareBudgetRows(
          { name: a.line.category, amount: catFact.get(catKey(a)) ?? 0, transfer: a.planGroup },
          { name: b.line.category, amount: catFact.get(catKey(b)) ?? 0, transfer: b.planGroup },
          rowOrder
        );
      const as = a.line.subcategory ?? "";
      const bs = b.line.subcategory ?? "";
      if (!as || !bs) return as ? 1 : bs ? -1 : 0;
      return compareBudgetRows({ name: as, amount: a.fact }, { name: bs, amount: b.fact }, rowOrder);
    });
  }, [rows, unplannedRows, catalogRows, rowOrder, openingShown, ym, cur, zenRules]);

  const expenseRows = allRows.filter((r) => r.line.kind === "expense");
  const incomeRows = allRows.filter((r) => r.line.kind === "income");



  /**
   * Переводы за месяц по счетам — то же, что статья «Переводы» в годовом своде
   * и на дашборде.
   *
   * Без этого блока месячный вид оставался единственным местом, где переводов
   * не видно вовсе: в карточках стояло «включая переводы», а откуда взялась
   * разница — посмотреть было негде. Планов у переводов нет и быть не может
   * (см. `unbudgeted`), поэтому и полос с процентами здесь нет — только
   * обороты по счёту с той стороны.
   */
  const transfers = useMemo(() => {
    const agg = new Map<string, { kind: BudgetKind; account: string; sum: number }>();
    for (const t of transactions) {
      if (!inMonth(t.date)) continue;
      for (const hit of budgetHits(t, scope)) {
        if (!hit.transfer) continue;
        const account = hit.subcategory ?? "—";
        const key = `${hit.kind}\u0000${account}`;
        const cur = agg.get(key);
        if (cur) cur.sum += hit.amount;
        else agg.set(key, { kind: hit.kind, account, sum: hit.amount });
      }
    }
    const side = (kind: BudgetKind) =>
      [...agg.values()]
        .filter((x) => x.kind === kind && x.sum > 0)
        .sort((a, b) => b.sum - a.sum);
    return { out: side("expense"), in: side("income") };
  }, [transactions, inMonth, scope]);

  /**
   * Операции статьи — за месяц или с начала года до него (`horizon: "ytd"`).
   * Тот же отбор по тегу, что у суммы на дашборде / в годовой таблице (#163).
   */
  function openCategory(
    cat: string,
    sub: string | null,
    month = ym,
    kind?: BudgetKind,
    horizon: "month" | "ytd" = "month"
  ) {
    const fromYm =
      horizon === "ytd" ? `${month.slice(0, 4)}-01` : undefined;
    const txs = transactionsForCell(
      analysisTx,
      scope,
      { kind, category: cat, subcategory: sub },
      month,
      monthStartDay,
      fromYm
    );
    const label = sub ? `${cat} › ${sub}` : cat;
    const period =
      horizon === "ytd"
        ? `с начала года · ${monthTitle(month)}`
        : monthTitle(month);
    showDrill(
      `${label} · ${period}`,
      txs,
      "Бюджет",
      month === ym && horizon === "month" ? cellSummary(cat, sub, kind) : undefined
    );
  }

  /**
   * Сводка статьи над её операциями — как в Дзен-мани, когда нажимаешь на
   * категорию в «Планах»: план, сколько прошло, остаток, подкатегории и
   * назначенные платежи. Числа — те же, что в строке раздела.
   */
  function cellSummary(cat: string, sub: string | null, kind?: BudgetKind) {
    const inCat = allRows.filter(
      (r) => r.line.category === cat && (!kind || r.line.kind === kind)
    );
    if (inCat.length === 0) return undefined;
    const k: BudgetKind = kind ?? inCat[0].line.kind;
    const same = inCat.filter((r) => r.line.kind === k);
    if (same.some((r) => r.opening)) return undefined;
    const aheadOf = (r: Row) =>
      aheadByTag.get([r.line.kind, r.line.category, r.line.subcategory ?? ""].join("\u0000"));
    const parent = same.find((r) => !r.line.subcategory);
    const subs = same.filter((r) => !!r.line.subcategory);
    const picked = sub === null ? [...(parent ? [parent] : []), ...subs] : same.filter((r) => r.line.subcategory === sub);
    if (picked.length === 0) return undefined;
    const plan =
      sub === null
        ? parent?.locked
          ? parent.planned
          : picked.reduce((s, r) => s + r.planned, 0)
        : picked[0].planned;
    const fact = picked.reduce((s, r) => s + r.fact, 0);
    const ahead = picked.reduce((s, r) => s + (aheadOf(r)?.sum ?? 0), 0);
    const upcoming = picked
      .flatMap((r) => aheadOf(r)?.ops ?? [])
      .sort((a, b) => a.date.localeCompare(b.date));
    return (
      <BudgetCellSummary
        kind={k}
        plan={plan}
        fact={fact}
        ahead={ahead}
        category={cat}
        base={base}
        upcoming={upcoming}
        subs={
          sub === null
            ? subs.map((r) => ({
                name: r.line.subcategory as string,
                plan: r.planned,
                fact: r.fact,
                onOpen: () => openCategory(cat, r.line.subcategory ?? null, ym, k),
              }))
            : []
        }
      />
    );
  }

  // Click a day on the cash-flow chart → drill into that day's operations.
  // График отдаёт КАЛЕНДАРНУЮ дату: отчётный период может идти через стык
  // месяцев, и собрать её из `ym` и номера дня нельзя.
  function openDay(date: string) {
    const txs = scopedTx.filter((t) => t.date.startsWith(date));
    if (txs.length === 0) return;
    showDrill(`${Number(date.slice(8, 10))} · ${date.slice(0, 7)}`, txs, "День");
  }

  if (transactions.length === 0) return <EmptyState />;

  // Как в «Планах» Дзен-мани: сторона поступлений называется «Деньги на
  // месяц», когда в настройках «Планов» учитывается входящий баланс (он идёт
  // первой строкой), и «Поступления» — когда нет. Сверено в приложении.
  const withOpening = !!zenRules?.openingBalance;
  const incomeHeading = withOpening ? "Деньги на месяц" : "Поступления";
  const incomeTitle = withOpening ? "Деньги на месяц" : "Поступления за месяц";
  const incomeTitleShort = withOpening ? "деньги на месяц" : "поступления";
  // Итоги месяца — одной функцией с «Отчётом за период» (`lib/budgetMonth`):
  // в них всё — статьи с планом и без, «Без категории», группы переводов и
  // входящий баланс; переводы — отдельно, оборотом по счетам.
  const monthTotals = budgetMonthTotals(allRows, sources, ym, scope);
  const expPlan = monthTotals.expense.plan;
  const expFact = monthTotals.expense.fact;
  const incPlan = monthTotals.income.plan;
  const incFact = monthTotals.income.fact;
  const expTransfers = monthTotals.transfers.expense;
  const incTransfers = monthTotals.transfers.income;
  const planDelta = monthTotals.delta.plan;
  const factDelta = monthTotals.delta.fact;

  // Inline draft row (appears inside a section after the «+»). Mirrors a normal
  // budget row: category/sub picker · amount · ✓ · ✗.
  const draftRow = (
    <div className="card">
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <span className="w-4 shrink-0" />
        <div className="w-[30rem] max-w-[60vw] shrink-0">
          <CategoryCascadePicker
            category={fCat}
            subcategory={fSub}
            categories={categoryNodes}
            hideParentOption={(c) => budgetedThisMonth.has(budgetKey(dKind, c, null))}
            onChange={(c, s) => { setFCat(c); setFSub(s); }}
            placeholder="— категория —"
          />
        </div>
        <div className="flex-1" />
        <input
          type="number"
          autoFocus={!!fCat}
          value={fAmount}
          onChange={(e) => setFAmount(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submitLine();
            if (e.key === "Escape") resetForm();
          }}
          placeholder={`Сумма, ${base}`}
          className="input text-sm w-32 shrink-0 text-right"
        />
        <Tooltip content="Сохранить">
          <button
            onClick={submitLine}
            disabled={!fCat || !Number(fAmount) || dupLine}
            className="text-income disabled:opacity-30 disabled:cursor-not-allowed shrink-0 p-1"
          >
            <Check className="w-5 h-5" />
          </button>
        </Tooltip>
        <Tooltip content="Отмена">
          <button onClick={resetForm} className="btn-icon shrink-0">
            <X className="w-5 h-5" />
          </button>
        </Tooltip>
      </div>
      {dupLine && (
        <p className="text-xs text-warn px-3 pb-2">
          Бюджет на «{fSub || fCat}» в этом месяце уже есть
        </p>
      )}
    </div>
  );

  const addButton = (kind: BudgetKind) => (
    <Tooltip content={kind === "expense" ? "Добавить категорию расходов" : "Добавить категорию доходов"}>
      <button
        onClick={() => startDraft(kind)}
        className="btn-primary btn-square"
        aria-label="Добавить категорию"
      >
        <Plus className="w-4 h-4" />
      </button>
    </Tooltip>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Wallet}
        title="Бюджет"
      />

      {/* Панель: вид и период, действия — в шапке раздела (`SectionControls`). */}
      <SectionControls>
        {/* На узком экране вид и листание месяцев переносятся на две строки —
            в одну они не входят и тащили страницу вбок. */}
        <div className="flex items-center gap-1.5 flex-wrap gap-y-2">
          <Segmented
            label="Вид бюджета"
            value={view}
            onChange={(v) => setView(v)}
            // Дашборд первым: с него начинают — «как год в целом», а уже
            // потом идут вглубь, в месяц и в помесячную таблицу.
            options={[
              {
                value: "dashboard" as const,
                label: "Дашборд",
                title: "Сводка по году: показатели, выполнение плана и статьи диаграммами",
              },
              { value: "month" as const, label: "Месяц", title: "План и факт выбранного месяца" },
              { value: "year" as const, label: "Год", title: "Двенадцать месяцев плана и факта с итогами" },
            ]}
            className="mr-1.5"
          />
          {/* Период — тот же контрол, что в общем фильтре: стрелки, название
              со списком и возврат к текущему значком в одной дорожке. Прежде
              здесь были свои стрелки, родное поле месяца и ссылка «Текущий»,
              которая появлялась и пропадала и двигала соседей. */}
          <PeriodStepper
            // Ступень 42 — как у соседей по шапке («Дашборд / Месяц / Год»,
            // «Заполнить план»); в общем фильтре дорожка мельче, под его ряд.
            size="md"
            monthYM={ym}
            mode={monthPeriod ? "month" : "year"}
            onStep={(dir) => (monthPeriod ? setYm((m) => addMonths(m, dir)) : shiftYear(dir))}
            onCurrent={() => setYm(cur)}
            atCurrent={monthPeriod ? isCurrent : year === Number(cur.slice(0, 4))}
            onSelectMonth={setYm}
            onSelectYear={(y) => setYm((m) => `${y}-${m.slice(5, 7)}`)}
          />
          {/* Отбор по тегу операции (#163): факт только с выбранными тегами,
              разрез по статьям бюджета. Пустой выбор — без отбора. */}
          <MultiSelect
            className="w-[11.5rem]"
            icon={tagMode === "hashtags" ? Hash : Tags}
            label="Теги"
            options={opTagOptions}
            selected={opTags}
            onChange={setOpTags}
            labelOf={(tag) => tagLabel(tag, tagMode)}
            menuDescription={
              tagMode === "hashtags"
                ? "Хэштеги из комментариев"
                : includePrimaryHashCategories
                  ? "Вторые категории и категории с #"
                  : "Вторые категории"
            }
            unitForms={["тег", "тега", "тегов"]}
            searchPlaceholder="Поиск тега"
            compactSummary
            explicitSelection
          />
        </div>
        <div className="flex items-center gap-2">
          {/* Одна кнопка-значок на постоянном месте рядом с настройками: в
              месяце — «Заполнить план», в году и на дашборде — годовой отчёт
              файлом. Ряд не меняется по ширине при переключении видов, и
              ничего не сдвигается. */}
          {view === "month" ? (
            <Tooltip content="Заполнить план: подставить суммы сразу по всем статьям — по истории операций, как в прошлом месяце или по факту месяца">
              <button
                onClick={() => setFillKind("income")}
                className="btn-ghost btn-square-lg"
                aria-label="Заполнить план"
              >
                <Wand2 className="w-4 h-4" />
              </button>
            </Tooltip>
          ) : (
            <div ref={exportMenuRef} className="relative">
              <Tooltip content="Скачать: годовой отчёт или годовая форма PDF">
                <button
                  onClick={() => setExportMenuOpen((o) => !o)}
                  className="btn-ghost btn-square-lg"
                  aria-label="Скачать годовой отчёт"
                  aria-expanded={exportMenuOpen}
                  aria-haspopup="menu"
                >
                  <Download className="w-4 h-4" />
                </button>
              </Tooltip>
              <Popover
                open={exportMenuOpen}
                anchorRef={exportMenuRef}
                onClose={() => setExportMenuOpen(false)}
                align="right"
                className="w-72 card p-1.5 shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-panel2"
                  onClick={() => {
                    setExportMenuOpen(false);
                    setExportOpen(true);
                  }}
                >
                  <FileSpreadsheet className="w-4 h-4 mt-0.5 shrink-0 text-accent" aria-hidden />
                  <span>
                    <span className="block text-sm font-medium">Годовой отчёт</span>
                    <span className="block text-xs text-muted mt-0.5">
                      Excel или PDF-сводка с выбором месяца
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-panel2"
                  onClick={() => {
                    setExportMenuOpen(false);
                    setYearFormOpts({ year, tags: new Set(), hideZeros: true });
                    setYearFormOpen(true);
                  }}
                >
                  <FileText className="w-4 h-4 mt-0.5 shrink-0 text-accent" aria-hidden />
                  <span>
                    <span className="block text-sm font-medium">Годовая форма PDF</span>
                    <span className="block text-xs text-muted mt-0.5">
                      План и факт за год, отбор по тегу, без нулевых строк
                    </span>
                  </span>
                </button>
              </Popover>
            </div>
          )}
          <BudgetSettingsPopover />
        </div>
      </SectionControls>

      {fillKind && (
        <BudgetFillModal
          ym={ym}
          transactions={transactions}
          lines={lines}
          base={base}
          scope={scope}
          defaultMonths={settings.forecastMonths}
          defaultBasis={settings.forecastBasis}
          // Окно — единственное место, где эти два вопроса задаются; ответ
          // запоминается, чтобы в следующий раз оно открылось так же.
          onParamsChange={({ months, basis }) =>
            void settings.update({ forecastMonths: months, forecastBasis: basis })
          }
          onApply={applyFill}
          focusKind={fillKind}
          onClose={() => setFillKind(null)}
        />
      )}

      {exportOpen && (
        <BudgetExportModal
          year={year}
          month={reportMonthIndex}
          onMonthChange={setReportMonth}
          pdfForm={pdfForm}
          onPdfFormChange={setPdfForm}
          onExport={runExport}
          onClose={() => setExportOpen(false)}
        />
      )}

      {yearFormOpen && (
        <BudgetYearFormModal
          year={yearFormOpts.year}
          years={formYears}
          tagOptions={opTagOptions}
          onPreviewChange={onYearFormPreview}
          onExport={runYearFormExport}
          onClose={() => setYearFormOpen(false)}
        />
      )}

      {view === "year" && (
        <BudgetYearTable
          report={yearReport}
          base={base}
          hideEmpty={settings.hideEmptyRows}
          currentYm={cur}
          yearFirst={settings.yearTotalPlace === "start"}
          yearPinned={settings.yearTotalPinned}
          editableFrom={cur}
          onSavePlans={savePlans}
          onCopyMonth={(from, targets) => savePlans(copyMonthPlans(lines, from, targets))}
          buildYearReport={buildYearReport}
          onOpenCell={openCategory}
        />
      )}

      {view === "dashboard" && (
        <BudgetDashboardView
          dashboard={printDashboard}
          base={base}
          hideEmpty={settings.hideEmptyRows}
          onOpenRow={(row, horizon) =>
            openCategory(
              row.category,
              row.subcategory,
              yearReport.months[reportMonthIndex],
              row.kind,
              horizon
            )
          }
        />
      )}

      {/* Печатная вёрстка: на экране скрыта, в PDF — единственное, что попадёт
          на лист. Держим её в обоих годовых видах: из каждого кнопкой рядом с
          настройками скачивается годовой отчёт. */}
      {yearView && (
        <BudgetDashboardPrint
          dashboard={printDashboard}
          base={base}
          pdfForm={pdfForm}
          hideEmpty={settings.hideEmptyRows}
        />
      )}

      {/* Годовая форма (#164): отдельный корень, чтобы не смешаться с дашбордом. */}
      {yearFormOpen && <BudgetYearFormPrint form={yearForm} base={base} />}

      {view === "month" && (
        <>
      {/* Сводка: поступления / расходы / разница — у каждой «Факт» и «План».
          Поступления первыми, как и разделы ниже (порядок «Планов»). */}
      <StatRow>
        <PlanFactCard
          title={incomeTitle}
          fact={incFact}
          plan={incPlan}
          tone="income"
          base={base}
          kind="income"
          withTransfers={settings.perimeterTransfers ? incFact + incTransfers : undefined}
        />
        <PlanFactCard
          title="Расходы за месяц"
          fact={expFact}
          plan={expPlan}
          tone="expense"
          base={base}
          kind="expense"
          withTransfers={settings.perimeterTransfers ? expFact + expTransfers : undefined}
        />
        <PlanFactCard
          title={`Разница (${incomeTitleShort} − расходы)`}
          fact={factDelta}
          plan={planDelta}
          tone={factDelta >= 0 ? "income" : "expense"}
          signed
          base={base}
          kind="delta"
          withTransfers={settings.perimeterTransfers ? factDelta : undefined}
        />
      </StatRow>

      {/* Full-width cash-flow widget: cumulative income/expense over the month
          with a linear end-of-month forecast (Zen «Планы» style). */}
      <MonthCashflowChart
        transactions={analysisScopedTx}
        ym={ym}
        base={base}
        monthStartDay={monthStartDay}
        onDayClick={openDay}
        plannedIncome={incPlan}
        plannedExpense={expPlan}
        plannedIncomeByDay={plannedByDay.income}
        plannedExpenseByDay={plannedByDay.expense}
        leftIncome={monthLeft.income}
        leftExpense={monthLeft.expense}
        smear={settings.smearPlan}
        leftover={monthLeftover}
        incomeByDay={factByDay.income}
        expenseByDay={factByDay.expense}
      />

      <div className="space-y-6">
        {/* Поступления — над расходами, как в «Планах» Дзен-мани: сначала
            деньги на месяц, потом на что они уходят. */}
        <Section
          heading={incomeHeading}
          rows={incomeRows}
          ym={ym}
          isCurrent={isCurrent}
          monthProgress={monthProgress}
          base={base}
          onOpen={openCategory}
          setPlan={setPlan}
          budgetEdits={budgetEdits}
          aheadByTag={aheadByTag}
          hideEmpty={settings.hideEmptyRows}
          showAll={settings.allCategories}
          prevTotalOf={prevTotalOf}
          prevSubsOf={prevSubsOf}
          savePlans={savePlans}
          headerAction={addButton("income")}
          prepend={draftKind === "income" ? draftRow : undefined}
        />
        <Section
          heading="Расходы"
          rows={expenseRows}
          ym={ym}
          isCurrent={isCurrent}
          monthProgress={monthProgress}
          base={base}
          onOpen={openCategory}
          setPlan={setPlan}
          budgetEdits={budgetEdits}
          aheadByTag={aheadByTag}
          hideEmpty={settings.hideEmptyRows}
          showAll={settings.allCategories}
          prevTotalOf={prevTotalOf}
          prevSubsOf={prevSubsOf}
          savePlans={savePlans}
          headerAction={addButton("expense")}
          prepend={draftKind === "expense" ? draftRow : undefined}
        />
        {/* Отдельного блока «Без бюджета» больше нет: статьи без плана стоят в
            общем списке доходов и расходов с планом 0. Раньше их приходилось
            искать внизу страницы, а в сводке месяца их не было вовсе. */}
        {settings.perimeterTransfers && (transfers.out.length > 0 || transfers.in.length > 0) && (
          <div className="space-y-3">
            <div className="flex items-baseline gap-2 flex-wrap">
              <h2 className="font-semibold text-lg">Переводы</h2>
              <span className="text-sm text-muted">
                Оборот между своими счетами — ни расход, ни доход, планов у него нет
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <TransferList
                title="Списания"
                rows={transfers.out}
                base={base}
                onOpen={(account) => openCategory(TRANSFER_CATEGORY, account, ym, "expense")}
              />
              <TransferList
                title="Зачисления"
                rows={transfers.in}
                base={base}
                onOpen={(account) => openCategory(TRANSFER_CATEGORY, account, ym, "income")}
              />
            </div>
          </div>
        )}
        </div>
        </>
      )}
    </div>
  );
}

/** Summary card showing «Факт» (prominent, coloured) and «План» side by side. */
// Состояние (цвет пилюли и полоски) считает общий `budgetTone` — тот же, что и
// в годовом своде.
const summaryTone = budgetTone;

function PlanFactCard({
  title,
  fact,
  plan,
  tone,
  base,
  signed = false,
  kind,
  withTransfers,
}: {
  title: string;
  fact: number;
  plan: number;
  tone: StatTone;
  base: string;
  signed?: boolean;
  kind: "expense" | "income" | "delta";
  /**
   * Тот же факт, но вместе с переводами. Задан — под суммой появляется вторая
   * строка; ЗАДАВАТЬ ЕГО НАДО ВСЕМ ТРЁМ ячейкам сразу, когда переводы
   * учитываются. Иначе у одной ячейки строка есть, у другой нет — и пилюли
   * «План» и «%» встают на разной высоте, хотя ячейки стоят в один ряд.
   */
  withTransfers?: number;
}) {
  return (
    <StatCell
      label={title}
      value={formatMoney(fact, base, { signed })}
      tone={tone}
      // Оборот по счетам показываем ОТДЕЛЬНОЙ строкой, а не вместо факта:
      // перекладывание денег между своими счетами тратой не является. У
      // «Разницы» переводы внутри бюджета гасят друг друга, и вторая сумма
      // совпадает с первой — там строка держит место пустой, чтобы пилюли
      // соседних ячеек стояли на одной высоте.
      note={
        withTransfers === undefined ? undefined : withTransfers === fact ? (
          <span className="invisible" aria-hidden>
            —
          </span>
        ) : (
          <span className="tabular-nums">
            {formatMoney(withTransfers, base, { signed })} включая переводы
          </span>
        )
      }
    >
      <div className="flex items-center gap-2 flex-wrap mt-3">
        <Badge size="md" className="tabular-nums font-normal">
          План {formatMoney(plan, base, { signed })}
        </Badge>
        {kind === "delta" ? (
          <Badge size="md" tone={fact >= 0 ? PILL_TONE.income : PILL_TONE.expense}>
            {fact >= 0 ? "Профицит" : "Дефицит"}
          </Badge>
        ) : (
          plan > 0 && (
            <Badge size="md" tone={PILL_TONE[summaryTone(fact / plan, kind === "income")]} className="tabular-nums">
              {Math.round((fact / plan) * 100)}%
            </Badge>
          )
        )}
      </div>
    </StatCell>
  );
}

interface SectionProps {
  heading: string;
  rows: Row[];
  ym: string;
  isCurrent: boolean;
  monthProgress: number;
  base: string;
  onOpen: (cat: string, sub: string | null) => void;
  /** Upsert THIS month's plan for a tag (by kind/category/sub) and queue push. */
  setPlan: (
    tag: { kind: BudgetKind; category: string; subcategory: string | null },
    amount: number
  ) => void;
  budgetEdits: Record<string, unknown>;
  /** «Ещё в плане» по статьям: назначенные операции, которые ещё впереди. */
  aheadByTag: Map<string, { sum: number; ops: PlannedOp[] }>;
  /** Прятать ли категории без движения за месяц (настройка раздела). */
  hideEmpty: boolean;
  /** «Все категории» — разделитель пустых статей открыт сразу. */
  showAll?: boolean;
  /** Итог статьи в прошлом месяце — для «Как в прошлом месяце» в меню строки. */
  prevTotalOf?: (
    tag: { kind: BudgetKind; category: string; subcategory: string | null },
    withSubs: boolean
  ) => number;
  /** Планы подкатегорий в прошлом месяце — чтобы скопировать категорию целиком. */
  prevSubsOf?: (kind: BudgetKind, category: string) => { subcategory: string; amount: number }[];
  /** Несколько правок плана одной записью: поштучно доезжала только последняя. */
  savePlans?: (edits: PlanCellEdit[]) => void;
  /** «+» button next to the heading. */
  headerAction?: ReactNode;
  /** Inline draft row, rendered at the TOP of the list (new categories first). */
  prepend?: ReactNode;
}

function Section({
  heading,
  rows,
  base,
  hideEmpty,
  showAll,
  aheadByTag,
  headerAction,
  prepend,
  ...rest
}: SectionProps) {
  /** «Ещё в плане» одной строки — по её тегу. */
  const aheadKey = (r: Row) =>
    [r.line.kind, r.line.category, r.line.subcategory ?? ""].join("\u0000");
  const aheadOf = (r: Row) => aheadByTag.get(aheadKey(r))?.sum ?? 0;
  /** Всё назначенное по категории — со всеми подкатегориями, даже без строк. */
  const groupAheadOf = (kind: BudgetKind, cat: string) => {
    const prefix = `${kind}\u0000${cat}\u0000`;
    let sum = 0;
    for (const [k, v] of aheadByTag) if (k.startsWith(prefix)) sum += v.sum;
    return sum;
  };
  // Group rows by parent category (parent line first, then its sub-tags),
  // preserving the incoming order so the biggest categories stay on top.
  const order: string[] = [];
  const groups = new Map<string, { parent?: Row; subs: Row[] }>();
  for (const r of rows) {
    const cat = r.line.category;
    let g = groups.get(cat);
    if (!g) {
      g = { subs: [] };
      groups.set(cat, g);
      order.push(cat);
    }
    if (r.line.subcategory) g.subs.push(r);
    else g.parent = r;
  }

  // Sub-tags collapse under their category by default — disclosure keeps the
  // list compact. Toggled per category.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (cat: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  // Раскрыть/свернуть всё сразу — как на «Категориях», «Сравнении» и в отчёте
  // «Доходы и расходы». Кнопки нет, когда раскрывать нечего: у всех категорий
  // раздела нет подкатегорий с планом.
  const expandable = order.filter((cat) => (groups.get(cat)?.subs.length ?? 0) > 0);
  const allExpanded =
    expandable.length > 0 && expandable.every((cat) => expanded.has(cat));
  const toggleAll = () =>
    setExpanded(allExpanded ? new Set() : new Set(expandable));

  // Категории без движения за месяц — под спойлером. Настройка задаёт только
  // начальное состояние: клик по разделителю важнее, но и переключение
  // настройки при открытой странице не должно проходить мимо.
  const [emptyPicked, setEmptyPicked] = useState<boolean | null>(null);
  // С «Всеми категориями» разделитель открыт сразу: их включают ровно затем,
  // чтобы видеть и планировать пустые статьи.
  const emptyOpen = emptyPicked ?? (showAll || !hideEmpty);
  const setEmptyOpen = (next: boolean) => setEmptyPicked(next);

  // Split categories into those WITH movement this month and those without; the
  // empty ones live under a collapsible divider so the list stays focused on
  // where money actually moved. The wording follows the section's kind
  // («траты» for expenses, «поступления» for income).
  const sectionKind: BudgetKind = rows[0]?.line.kind ?? "expense";
  const emptyNoun = sectionKind === "income" ? "поступлений" : "трат";
  const withOps: string[] = [];
  const emptyCats: string[] = [];
  // «Вне плана» — статьи без плана на месяц, по которым были деньги. В
  // «Планах» Дзен-мани они свёрнуты в одну строку в конце раздела («Расходы
  // по другим категориям»), после статей с планом и групп переводов.
  const outOfPlan: string[] = [];
  let outOfPlanTotal = 0;
  const isOutOfPlan = (g: { parent?: Row; subs: Row[] }) => {
    const all = g.parent ? [g.parent, ...g.subs] : g.subs;
    return all.length > 0 && all.every((r) => r.unplanned && !r.opening && !r.planGroup);
  };
  for (const cat of order) {
    const g = groups.get(cat)!;
    const rollupFact = (g.parent?.fact ?? 0) + g.subs.reduce((s, r) => s + r.fact, 0);
    // Статья с НАЗНАЧЕННОЙ операцией под спойлер не уходит: операции ещё не
    // было по определению, но дата и сумма известны — это «ожидается», а не
    // «пусто», и прятать её значит прятать ровно то, ради чего строка есть.
    const scheduled = !!g.parent?.scheduled || g.subs.some((r) => r.scheduled);
    if (rollupFact === 0 && !scheduled) emptyCats.push(cat);
    else if (isOutOfPlan(g)) {
      outOfPlan.push(cat);
      outOfPlanTotal += rollupFact;
    } else withOps.push(cat);
  }
  const [outOfPlanOpen, setOutOfPlanOpen] = useState(false);

  const renderCat = (cat: string) => {
    const g = groups.get(cat)!;
    const hasSubs = g.subs.length > 0;
    const isOpen = expanded.has(cat);
    // A parent with sub-plans but no own plan gets a SYNTHETIC parent row, so
    // it's edited/managed exactly like a parent that does have an own plan
    // (no read-only «GroupHeader» fork). Its own plan/fact are 0; the row
    // shows the children's rollup, and editing creates the parent tag's own
    // plan via setPlan (upsert by tag).
    const kind = g.parent?.line.kind ?? g.subs[0]?.line.kind ?? "expense";
    const parent: Row =
      g.parent ?? {
        line: {
          id: `virt:${kind}:${cat}`,
          category: cat,
          subcategory: null,
          kind,
          amount: 0,
          recurrence: "monthly",
          startMonth: rest.ym,
          endMonth: null,
          createdAt: "",
        },
        planned: 0,
        fact: 0,
        forecast: false,
      };
    return (
      <div key={cat} className="card">
        <BudgetRow
          row={parent}
          base={base}
          hasSubs={hasSubs}
          expanded={isOpen}
          onToggle={() => toggle(cat)}
          rollupFact={
            hasSubs ? parent.fact + g.subs.reduce((s, r) => s + r.fact, 0) : undefined
          }
          // «Ещё в плане» у категории — своё плюс все подкатегории, как и факт.
          // У группы переводов — все назначенные переводы группы, в том числе
          // на счёт, по которому в этом месяце ещё не было движения и своей
          // подстроки нет (платёж по кредиту 31-го при первом платеже).
          rollupAhead={
            parent.planGroup
              ? groupAheadOf(parent.line.kind, cat)
              : hasSubs
                ? aheadOf(parent) + g.subs.reduce((s, r) => s + aheadOf(r), 0)
                : aheadOf(parent)
          }
          // План категории — СВОЙ план плюс планы подкатегорий, ровно как в
          // Дзен-мани: «Еда дома 50 000» и «Алкоголь 5 000» дают в строке
          // категории 55 000. Так же считается и факт строки (свои траты плюс
          // траты подкатегорий) — сравнивать сумму с частью плана значило бы
          // показывать неверный процент.
          //
          // Правка при этом остаётся правкой СВОЕГО плана: введённое число
          // уменьшается на сумму подкатегорий (см. `subsTotal`), поэтому
          // «поставил 37 000 → стало 72 000» не повторяется.
          rollupPlanned={
            hasSubs
              ? parent.locked
                ? parent.planned
                : parent.planned + g.subs.reduce((s, r) => s + r.planned, 0)
              : undefined
          }
          subsPlanned={hasSubs ? g.subs.reduce((s, r) => s + r.planned, 0) : undefined}
          subRows={hasSubs ? g.subs : undefined}
          {...rest}
        />
        {hasSubs && (
          <Collapse open={isOpen} keepMounted className="border-t border-border">
            {g.subs.map((s) => (
              <BudgetRow
                key={s.line.id}
                row={s}
                base={base}
                rollupAhead={aheadOf(s)}
                nested
                {...rest}
              />
            ))}
          </Collapse>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        {/* Шеврон у заголовка раскрывает подкатегории всего раздела — ровно
            как в годовом виде этой же страницы. Раскрывать нечего (ни у одной
            категории нет подкатегорий с планом) — кнопки нет вовсе, а не висит
            неработающей. */}
        <h2 className="font-semibold text-lg">
          {expandable.length > 0 ? (
            <Tooltip
              content={
                allExpanded
                  ? "Свернуть подкатегории раздела"
                  : "Раскрыть подкатегории раздела"
              }
            >
              <button
                type="button"
                onClick={toggleAll}
                aria-expanded={allExpanded}
                aria-label={
                  allExpanded
                    ? `Свернуть подкатегории: ${heading}`
                    : `Раскрыть подкатегории: ${heading}`
                }
                className="flex items-center gap-1.5 hover:text-accent"
              >
                <ChevronDown
                  className={`w-4 h-4 shrink-0 transition-transform duration-300 ${
                    allExpanded ? "" : "-rotate-90"
                  }`}
                />
                {heading}
              </button>
            </Tooltip>
          ) : (
            heading
          )}
        </h2>
        <BarLegend isIncome={sectionKind === "income"} showTick={rest.isCurrent} />
        {headerAction}
      </div>
      {prepend}
      {withOps.map(renderCat)}
      {outOfPlan.length > 0 && (
        <div className="space-y-3">
          <OutOfPlanRow
            kind={sectionKind}
            total={outOfPlanTotal}
            open={outOfPlanOpen}
            onToggle={() => setOutOfPlanOpen((o) => !o)}
            base={base}
          />
          <Collapse open={outOfPlanOpen} keepMounted className="space-y-3 pl-6">
            {outOfPlan.map(renderCat)}
          </Collapse>
        </div>
      )}
      {emptyCats.length > 0 && (
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => setEmptyOpen(!emptyOpen)}
            className="w-full flex items-center gap-3 text-xs text-muted hover:text-text"
            title={emptyOpen ? `Свернуть категории без ${emptyNoun}` : `Показать категории без ${emptyNoun}`}
          >
            <span className="h-px flex-1 bg-border" />
            <ChevronDown
              className={`w-3.5 h-3.5 shrink-0 transition-transform ${emptyOpen ? "" : "-rotate-90"}`}
            />
            <span className="whitespace-nowrap">Без {emptyNoun} в этом месяце · {emptyCats.length}</span>
            <span className="h-px flex-1 bg-border" />
          </button>
          <Collapse open={emptyOpen} keepMounted className="space-y-3">
            {emptyCats.map(renderCat)}
          </Collapse>
        </div>
      )}
    </div>
  );
}

/**
 * «Вне плана» — свёрнутые в одну строку статьи без плана, по которым были
 * деньги, как в «Планах» Дзен-мани («Расходы по другим категориям»). Клик
 * раскрывает сами статьи — те же строки, что и выше, их можно запланировать.
 */
function OutOfPlanRow({
  kind,
  total,
  open,
  onToggle,
  base,
}: {
  kind: BudgetKind;
  total: number;
  open: boolean;
  onToggle: () => void;
  base: string;
}) {
  return (
    <div className="card">
      <button
        type="button"
        {...tableRowMenu<HTMLButtonElement>([{ label: open ? "Свернуть" : "Развернуть", icon: open ? ChevronUp : ChevronDown, run: onToggle }], false)}
        onClick={onToggle}
        aria-expanded={open}
        // Та же сетка, что у строки статьи (`BudgetRow`): шеврон, значок, имя
        // шириной 15rem, место полосы, колонка сумм, процент, отметка отправки
        // и меню — сумма встаёт ровно под суммами статей.
        className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left rounded-[inherit] hover:bg-panel2/30"
      >
        <ChevronDown
          className={`w-4 h-4 shrink-0 text-muted transition-transform duration-300 ${open ? "" : "-rotate-90"}`}
        />
        <span className="w-7 h-7 rounded-full bg-panel2 flex items-center justify-center shrink-0">
          <MoreHorizontal className="w-4 h-4 text-muted" aria-hidden />
        </span>
        <span className="min-w-0 flex-1 sm:flex-none sm:w-60 sm:shrink-0">
          <span className="block text-sm font-medium">Вне плана</span>
          <span className="block text-xs text-muted truncate">
            {kind === "income" ? "Поступления" : "Расходы"} по другим категориям
          </span>
        </span>
        <span className="hidden sm:block flex-1" />
        {/* «/ —» — как у статей без плана: плана у этой строки нет, и колонка
            сумм выравнивается по той же косой черте. */}
        <span className="shrink-0 sm:w-44 inline-flex items-center justify-end gap-1 text-sm tabular-nums whitespace-nowrap">
          <span>{formatMoney(total, base)}</span>
          <span className="text-muted">/</span>
          <span className="text-muted">—</span>
        </span>
        <span className="hidden sm:block w-16 shrink-0" />
        <span className="hidden sm:block w-4 shrink-0" />
        <span className="hidden sm:block w-7 shrink-0" />
      </button>
    </div>
  );
}

/** Slim progress bar: coloured fill = actual spend/income as a share of the
 *  plan (tone by status), on a grey «remaining» track. No forecast — a naive
 *  pace projection early in the month was more alarming than useful (it filled
 *  the whole bar red on day 2); the month-end forecast lives in the cash-flow
 *  chart at the top instead. Same height/length on every row; numeric details
 *  live in the tooltip. */
function BudgetBar({
  ratio,
  aheadRatio = 0,
  progress = 0,
  isIncome,
  title,
}: {
  ratio: number;
  /** Доля плана, уже расписанная назначенными операциями впереди. */
  aheadRatio?: number;
  /**
   * Доля прошедшего месяца, 0…1. Больше нуля — на полосе появляется насечка
   * «сегодня». В прошлых и будущих месяцах её нет: там «сегодня» не при чём.
   */
  progress?: number;
  isIncome: boolean;
  title?: ReactNode;
}) {
  const factW = Math.min(Math.max(ratio, 0), 1);
  // Расписанное показываем СЛЕДОМ за потраченным и бледнее: это ещё не трата,
  // но и не свободные деньги. Остаток полосы — то, что действительно свободно.
  const aheadW = Math.min(Math.max(aheadRatio, 0), 1 - factW);
  const tone = BAR_TONE[summaryTone(ratio, isIncome)];
  const tick = progress > 0 && progress < 1;
  return (
    <Tooltip content={title}>
      {/* Обёртка без высоты: она нужна только затем, чтобы насечка вышла ЗА
          пределы полосы. Внутри полосы её съедал бы `overflow-hidden`, а
          вровень с краями она читалась бы как ещё один сегмент. */}
      <div className="relative flex-1">
        <div className="relative h-2 bg-panel2 rounded-full overflow-hidden">
          <div
            className={`absolute inset-y-0 left-0 rounded-full ${tone}`}
            style={{ width: `${factW * 100}%` }}
          />
          {aheadW > 0 && (
            <div
              className={`absolute inset-y-0 ${tone} opacity-35`}
              style={{ left: `${factW * 100}%`, width: `${aheadW * 100}%` }}
            />
          )}
        </div>
        {/* Засечка «сегодня» — как в Дзен-мани: видно, обгоняет трата ход
            месяца или отстаёт, и цифру «прошло N% месяца» держать в подсказке
            больше не нужно. Начертание — то же, что у засечки периода Б на
            «Сравнении»: цвет от текста, поэтому она различима и поверх цветной
            заливки, и на сером остатке, и в обеих темах. */}
        {tick && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-1/2 -translate-y-1/2 w-0 border-l-2 border-solid border-text/80"
            style={{ left: `${(progress * 100).toFixed(2)}%`, height: "200%" }}
          />
        )}
      </div>
    </Tooltip>
  );
}

/** ⓘ hint next to a section heading: explains what the bar's colours mean.
 *  Income and expense read OPPOSITELY (green = «на цель» vs «в пределах»), so
 *  the copy is kind-specific. */
function BarLegend({ isIncome, showTick }: { isIncome: boolean; showTick: boolean }) {
  const swatches = isIncome
    ? [
        { c: "bg-income", t: "План выполнен — 100% и больше" },
        { c: "bg-warn", t: "Почти у цели — 80–100%" },
        { c: "bg-expense", t: "Недобор — меньше 80%" },
      ]
    : [
        { c: "bg-income", t: "В пределах — меньше 80% лимита" },
        { c: "bg-warn", t: "Близко к лимиту — 80–100%" },
        { c: "bg-expense", t: "Лимит превышен — больше 100%" },
      ];
  return (
    <InfoPopover label="Как читать полоску бюджета">
      <div className="space-y-1.5 text-left leading-snug">
        <div className="font-medium">Как читать полоску</div>
        {swatches.map((s) => (
          <div key={s.t} className="flex items-center gap-2">
            <span className={`inline-block w-3.5 h-2 rounded-full ${s.c}`} />
            <span>{s.t}</span>
          </div>
        ))}
        <div className="space-y-1.5 pt-1.5 mt-1 border-t border-border/60">
          <div className="flex items-center gap-2">
            <span className="inline-block w-3.5 h-2 rounded-full bg-panel2 ring-1 ring-border" />
            <span>Серый фон — сколько ещё осталось до плана</span>
          </div>
          {showTick && (
            <div className="flex items-center gap-2">
              <span className="relative inline-block w-3.5 h-2 rounded-full bg-panel2 ring-1 ring-border">
                <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-0 h-4 border-l-2 border-solid border-text/80" />
              </span>
              <span>Засечка — сегодняшний день месяца</span>
            </div>
          )}
        </div>
      </div>
    </InfoPopover>
  );
}

const PILL_TONE: Record<string, BadgeTone> = {
  income: "income",
  warn: "warn",
  expense: "expense",
};

/**
 * Одна сторона переводов за месяц: счета с той стороны и суммы, сверху итог.
 *
 * Полос и процентов здесь намеренно нет: планировать перевод между своими
 * счетами не на что, а полоса без плана — это шкала без нуля.
 */
function TransferList({
  title,
  rows,
  base,
  onOpen,
}: {
  title: string;
  rows: { account: string; sum: number }[];
  base: string;
  onOpen: (account: string) => void;
}) {
  const total = rows.reduce((s, r) => s + r.sum, 0);
  return (
    <div className="card-tray">
      <div className="flex items-baseline justify-between gap-3 px-3 py-2 border-b border-border">
        <span className="label">{title}</span>
        <span className="text-sm font-medium tabular-nums">{formatMoney(total, base)}</span>
      </div>
      {rows.length === 0 ? (
        <div className="px-3 py-2.5 text-sm text-muted">В этом месяце не было</div>
      ) : (
        <div className="divide-y divide-border">
          {rows.map((r) => (
            <button
              key={r.account}
              type="button"
              {...tableRowMenu<HTMLButtonElement>([{ label: "Показать операции", icon: List, run: () => onOpen(r.account) }], false)}
              onClick={() => onOpen(r.account)}
              className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-panel2/40"
            >
              <AccountLogo title={r.account} size={20} />
              <span className="text-sm truncate flex-1 min-w-0">{r.account}</span>
              <span className="text-sm tabular-nums shrink-0">{formatMoney(r.sum, base)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Bar fill — same state tone as the pill (calm under budget, red over). */
const BAR_TONE: Record<string, string> = {
  income: "bg-income",
  warn: "bg-warn",
  expense: "bg-expense",
};

/** Тот же статус текстом — заголовок подсказки к полосе. */
const TONE_TEXT: Record<string, string> = {
  income: "text-income",
  warn: "text-warn",
  expense: "text-expense",
};

/** Coloured percentage pill (state-aware). Fixed-width column for alignment. */
function PctPill({
  planned,
  ratio,
  isIncome,
}: {
  planned: number;
  ratio: number;
  isIncome: boolean;
}) {
  return (
    <span className="w-16 shrink-0 flex justify-center">
      {planned > 0 ? (
        <Badge tone={PILL_TONE[summaryTone(ratio, isIncome)]} className="tabular-nums">
          {(ratio * 100).toFixed(0)}%
        </Badge>
      ) : (
        <span className="text-xs text-muted">—</span>
      )}
    </span>
  );
}

interface RowProps
  extends Omit<
    SectionProps,
    "heading" | "summary" | "rows" | "hideEmpty" | "aheadByTag"
  > {
  /** «Ещё в плане» по категории целиком (своё + подкатегории). */
  rollupAhead?: number;
  row: Row;
  /** True when rendered indented under its parent category. */
  nested?: boolean;
  /** Parent rows with sub-tags get a disclosure chevron. */
  hasSubs?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  /** Rolled-up fact/plan (own + sub-tags) for DISPLAY on a parent row — mirrors
   *  how Zenmoney «Планы» shows the parent as the sum of itself + children. The
   *  pencil still edits the parent's OWN plan (`row.planned`). */
  rollupFact?: number;
  rollupPlanned?: number;
  /** Сумма планов подкатегорий — для «Сумма подкатегорий» у категории. */
  subsPlanned?: number;
  /** Строки подкатегорий — у категории: быстрые действия меняют группу целиком. */
  subRows?: Row[];
}

function BudgetRow({
  row,
  nested,
  hasSubs,
  expanded,
  onToggle,
  rollupFact,
  rollupPlanned,
  rollupAhead,
  ym,
  isCurrent,
  monthProgress,
  base,
  onOpen,
  setPlan,
  budgetEdits,
  prevTotalOf,
  prevSubsOf,
  savePlans,
  subsPlanned,
  subRows,
}: RowProps) {
  const { line, planned, fact } = row;
  // Parent rows display the rolled-up total (own + sub-tags), like Zenmoney
  // «Планы». Editing still targets the parent's OWN plan (`planned`/`fact`).
  const dispFact = rollupFact ?? fact;
  const dispPlanned = rollupPlanned ?? planned;
  const isIncome = line.kind === "income";
  const tag = {
    kind: line.kind,
    category: line.category,
    subcategory: line.subcategory ?? null,
  };
  // Upsert this month's plan for the tag and queue the push to Zenmoney «Планы».
  const setThisMonth = (amount: number) => setPlan(tag, amount);
  const pendingPush = budgetEditId({ ...tag, ym }) in budgetEdits;
  const [editing, setEditing] = useState(false);
  const [editVal, setEditVal] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  // The «…» actions menu is anchored to this wrapper and rendered via <Popover>
  // (portal + flip) so it's never clipped by the card, the sub-category overflow
  // wrapper, or the viewport edge.
  const menuAnchorRef = useRef<HTMLDivElement>(null);
  // Set on Escape so the input's blur cancels instead of committing.
  const cancelEditRef = useRef(false);

  const ratio = dispPlanned > 0 ? dispFact / dispPlanned : 0;
  // «Ещё в плане»: назначенные операции, которые ещё впереди. Дзен-мани делит
  // остаток надвое — расписанное и свободное; одной полосой «потрачено» этого
  // не видно.
  const ahead = rollupAhead ?? 0;
  const free = dispPlanned - dispFact - ahead;
  const aheadRatio = dispPlanned > 0 ? ahead / dispPlanned : 0;
  const good = isIncome ? ratio >= 1 : ratio < 0.8;
  const near = !isIncome && ratio >= 0.8 && ratio < 1;
  const statusText = isIncome
    ? good ? "План выполнен" : "Недобор"
    : ratio >= 1 ? "Лимит превышен" : near ? "Близко к лимиту" : "В пределах";
  const remaining = isIncome ? dispFact - dispPlanned : dispPlanned - dispFact;
  const toneKey = summaryTone(ratio, isIncome);
  // Подробности строки живут в подсказке к полосе: статус цветом, суммы —
  // двумя колонками, у каждой метка того сегмента полосы, который она
  // объясняет. Списком одинаковых серых фраз это читалось как пелена текста.
  // Хода месяца здесь больше нет — его показывает засечка на самой полосе.
  //
  // Строки ВСЕГДА одни и те же, даже когда назначенных операций нет: набор,
  // который меняется от статьи к статье, заставляет читать подсказку заново
  // каждый раз. Пустое «ещё в плане» показываем прочерком — это ответ, а не
  // отсутствие строки.
  const barFacts: TooltipFact[] = [
    {
      label: isIncome ? "Получено" : "Потрачено",
      value: formatMoney(dispFact, base),
      swatch: BAR_TONE[toneKey],
      strong: true,
    },
    {
      label: "Ещё в плане",
      value: ahead > 0 ? formatMoney(ahead, base) : "—",
      swatch: `${BAR_TONE[toneKey]} opacity-35`,
      ...(ahead > 0 ? {} : { tone: "muted" as const }),
    },
    free >= 0
      ? {
          label: isIncome ? "Ещё ожидается" : "Свободно",
          value: formatMoney(free, base),
          // Пустой хвост полосы и фон самой подсказки — один и тот же серый,
          // поэтому у метки есть обводка: без неё её просто нет.
          swatch: "bg-panel2 ring-1 ring-border",
        }
      : {
          label: "Сверх плана",
          value: formatMoney(-free, base),
          // Куска полосы за планом нет — сама полоса кончается на ста
          // процентах, поэтому у строки значок, а не метка цвета.
          icon: <TrendingUp />,
          // У дохода перебор — это хорошо, у расхода — перерасход. Один цвет
          // на оба случая соврал бы в половине строк.
          tone: isIncome ? ("income" as const) : ("expense" as const),
        },
    { label: "План", value: formatMoney(dispPlanned, base), icon: <Target /> },
    {
      label: isIncome ? "Разница" : "Осталось",
      value: formatMoney(remaining, base, { signed: true }),
      icon: isIncome ? <Scale /> : <Wallet />,
      // Знак уже приведён к «больше нуля — хорошо», поэтому цвет зависит
      // только от него: недобор дохода и перерасход одинаково красные.
      tone: remaining >= 0 ? ("income" as const) : ("expense" as const),
      strong: true,
    },
  ];

  // On a parent row the shown number is the rollup (own + sub-tags); editing
  // targets the parent's OWN plan. So we prefill with the SHOWN amount and, on
  // save, subtract the sub-tags' total back out — the user edits the visible
  // total and the row doesn't jump on a plain click.
  const subsTotal = dispPlanned - planned;
  function startEdit() {
    cancelEditRef.current = false;
    setEditVal(String(dispPlanned));
    setEditing(true);
  }
  /** Called on Enter / blur. Saves only a real, changed amount; pushes it. */
  function commitEdit() {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      setEditing(false);
      return;
    }
    const v = Number(editVal);
    const newOwn = Math.max(0, v - subsTotal);
    if (Number.isFinite(v) && v >= 0 && newOwn !== planned) {
      setThisMonth(newOwn);
    }
    setEditing(false);
  }
  // Быстрые суммы для меню (Budgera: «как в прошлом месяце», «= факту»,
  // «сумма подкатегорий»). Каждый пункт — набор правок планов и итог, который
  // после них покажет строка. Пункт есть, только если он что-то меняет.
  //
  // У категории с подкатегориями (план не закреплён итогом) строка — это
  // свой план плюс планы подкатегорий, и одним своим планом до нужного итога
  // часто не дотянуться: когда подкатегории запланированы больше, чем
  // потрачено, свой план ушёл бы в минус — и «Как по факту» не делало ничего.
  // Поэтому «Как по факту» и «Как в прошлом месяце» меняют группу целиком:
  // свой план и планы подкатегорий. У закреплённой категории итог — её
  // собственный план, и меняется только он.
  type Tag = { kind: BudgetKind; category: string; subcategory: string | null };
  type QuickPlan = { total: number; changes: { tag: Tag; amount: number }[] };
  const r2 = (n: number) => Math.round(Math.max(0, n) * 100) / 100;
  const subTag = (sub: string): Tag => ({ kind: line.kind, category: line.category, subcategory: sub });
  const plannable = row.plannable !== false;
  const group = !!hasSubs && !row.locked;
  const own = (amount: number) => ({ tag, amount });
  const onlyChanged = (plan: QuickPlan): QuickPlan => ({
    total: plan.total,
    changes: plan.changes.filter((c) => {
      if (c.tag.subcategory === tag.subcategory) return c.amount !== planned;
      const cur = subRows?.find((r) => r.line.subcategory === c.tag.subcategory)?.planned ?? 0;
      return c.amount !== cur;
    }),
  });
  const planPrev = (): QuickPlan => {
    if (!group) {
      const total = prevTotalOf?.(tag, !!hasSubs) ?? 0;
      return { total, changes: [own(total)] };
    }
    const prevOwn = prevTotalOf?.(tag, false) ?? 0;
    const prevSubs = prevSubsOf?.(line.kind, line.category) ?? [];
    const subs = new Map(prevSubs.map((x) => [x.subcategory, x.amount]));
    for (const r of subRows ?? []) if (r.line.subcategory && !subs.has(r.line.subcategory)) subs.set(r.line.subcategory, 0);
    const changes = [own(prevOwn), ...[...subs].map(([sub, amount]) => ({ tag: subTag(sub), amount }))];
    return { total: changes.reduce((sum, c) => sum + c.amount, 0), changes };
  };
  const planFact = (): QuickPlan => {
    if (!group) {
      const total = r2(dispFact);
      return { total, changes: [own(total)] };
    }
    const changes = [
      own(r2(fact)),
      ...(subRows ?? [])
        .filter((r) => r.line.subcategory)
        .map((r) => ({ tag: subTag(r.line.subcategory as string), amount: r2(r.fact) })),
    ];
    return { total: changes.reduce((sum, c) => sum + c.amount, 0), changes };
  };
  const planSubs = (): QuickPlan => ({
    total: subsPlanned ?? 0,
    // Закреплённая категория: итог — её план, ставим его суммой подкатегорий.
    // Незакреплённая: итог и так складывается из подкатегорий, свой план — ноль.
    changes: [own(row.locked ? (subsPlanned ?? 0) : 0)],
  });
  const quick: { key: string; icon: LucideIcon; label: string; plan: QuickPlan }[] = [];
  if (plannable) {
    const prev = onlyChanged(planPrev());
    if (prev.total > 0 && prev.changes.length > 0)
      quick.push({ key: "prev", icon: History, label: "Как в прошлом месяце", plan: prev });
    const byFact = onlyChanged(planFact());
    if (byFact.total > 0 && byFact.changes.length > 0)
      quick.push({ key: "fact", icon: Equal, label: "Как по факту", plan: byFact });
    if (hasSubs && (subsPlanned ?? 0) > 0) {
      const subs = onlyChanged(planSubs());
      if (subs.changes.length > 0)
        quick.push({ key: "subs", icon: Sigma, label: "Сумма подкатегорий", plan: subs });
    }
  }
  // Одной записью: правок у группы несколько, а поштучно каждая брала свою
  // копию планов и затирала предыдущую — доезжала только последняя.
  const applyQuick = (plan: QuickPlan) => {
    if (savePlans) savePlans(plan.changes.map((c) => ({ ...c.tag, ym, amount: c.amount })));
    else for (const c of plan.changes) setPlan(c.tag, c.amount);
  };

  // «Убрать план на месяц»: zero this month's plan and push 0 to Zenmoney
  // (which clears the «План» for that tag/month). The category then drops out of
  // the list (group-plan filter), mirroring «нет плана» in Дзен.
  function clearPlan() {
    setThisMonth(0);
  }
  const close = () => setMenuOpen(false);

  const isSub = !!line.subcategory;
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  const rowActions: RowAction[] = [
    { label: "Показать операции", icon: List, run: () => onOpen(line.category, line.subcategory ?? null) },
    ...(hasSubs && onToggle ? [{ label: expanded ? "Свернуть подкатегории" : "Показать подкатегории", icon: expanded ? ChevronUp : ChevronDown, run: onToggle }] : []),
    ...(plannable ? [
      { label: "Изменить план", icon: Pencil, run: startEdit },
      ...quick.map((q) => ({ label: q.label, icon: q.icon, run: () => applyQuick(q.plan) })),
      ...(planned > 0 ? [{ label: "Убрать план на месяц", icon: Trash2, danger: true, run: clearPlan }] : []),
    ] : []),
  ];
  return (
    <div
      {...tableRowMenu(rowActions)}
      // На узком экране строка в две линии: имя и меню сверху, полоса, суммы
      // и процент — под ними (`sm:contents` ниже). В одну линию эти колонки
      // занимают 600 с лишним пикселей и уводили страницу вбок.
      className={`group/row flex flex-wrap sm:flex-nowrap items-center gap-x-2.5 gap-y-1.5 px-3 ${nested ? "py-2 pl-10" : "py-2.5"} ${
        nested ? "hover:bg-panel2/30" : ""
      }`}
    >
      {hasSubs ? (
        <button
          onClick={onToggle}
          className="btn-icon btn-icon-sm -m-1 shrink-0"
          aria-expanded={expanded}
          aria-label={expanded ? "Свернуть подкатегории" : "Показать подкатегории"}
        >
          <ChevronDown className={`w-4 h-4 transition-transform ${expanded ? "" : "-rotate-90"}`} />
        </button>
      ) : (
        !nested && <span className="w-4 shrink-0" />
      )}

      {isSub ? (
        <CategoryDot category={line.subcategory!} parent={line.category} size="w-6 h-6" />
      ) : (
        <CategoryDot category={line.category} size="w-7 h-7" />
      )}

      <div className="flex flex-col flex-1 min-w-0 sm:flex-none sm:w-60 sm:shrink-0">
        <Tooltip content={isSub ? `${line.category} › ${line.subcategory}` : line.category}>
          <button
            onClick={() => onOpen(line.category, line.subcategory ?? null)}
            className={`truncate text-left hover:text-accent ${
              isSub ? "text-sm text-muted" : "text-sm font-medium"
            }`}
          >
            {nested && isSub ? line.subcategory : line.category}
          </button>
        </Tooltip>
        {/* Подписи как в «Планах» Дзен-мани: у входящего баланса — что это, у
            групп переводов — назначенное на остаток месяца («Платежи на …» по
            кредиту, «Ещё в плане …» с копилки). Плана у групп нет, и без
            подписи эти суммы было видно только в подсказке полосы. */}
        {row.opening && <span className="text-xs text-muted truncate">Баланс на начало месяца</span>}
        {row.planGroup && !nested && ahead > 0 && (
          <span className={`text-xs truncate ${isIncome ? "text-muted" : "text-expense"}`}>
            {isIncome ? "Ещё в плане" : "Платежи на"} {formatMoney(ahead, base)}
          </span>
        )}
      </div>

      <div className="order-last basis-full flex items-center gap-2.5 pl-6 sm:contents">
      <BudgetBar
        ratio={ratio}
        aheadRatio={aheadRatio}
        progress={isCurrent ? monthProgress : 0}
        isIncome={isIncome}
        title={
          <TooltipFacts
            title={<span className={TONE_TEXT[toneKey]}>{statusText}</span>}
            facts={barFacts}
          />
        }
      />

      {/* fact / plan — the plan number edits IN PLACE (borderless, no spinner)
          so nothing around it shifts and the «%» pill / pending icon stay put. */}
      <span className="inline-flex items-center justify-end gap-1 shrink-0 sm:w-44 text-sm tabular-nums whitespace-nowrap">
        <Tooltip content={editing ? null : statusText}>
          <span>{formatMoney(dispFact, base)}</span>
        </Tooltip>
        <span className="text-muted">/</span>
        {editing ? (
          <input
            type="text"
            inputMode="numeric"
            autoFocus
            value={editVal}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setEditVal(e.target.value.replace(/\D/g, ""))}
            onBlur={commitEdit}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                cancelEditRef.current = true;
                e.currentTarget.blur();
              }
            }}
            className="bg-transparent outline-none border-0 p-0 w-16 text-right tabular-nums text-accent"
          />
        ) : (
          <Tooltip
            content={
              row.plannable === false
                ? "«Без категории» планировать нечего — статьи у этих операций нет. В сумму месяца они входят: деньги потрачены"
                : row.unplanned
                  ? "Плана на этот месяц нет. Нажмите, чтобы задать"
                  : row.scheduled
                    ? "Сумма назначенной операции Дзен-мани — своего плана у статьи нет. Нажмите, чтобы задать"
                    : row.forecast
                      ? "Прогноз по истории (медиана 6 мес.). Нажмите, чтобы задать свой план"
                      : "Изменить план — нажмите и введите сумму"
            }
          >
            <button
              onClick={row.plannable === false ? undefined : startEdit}
              disabled={row.plannable === false}
              className={`hover:text-accent disabled:hover:text-muted disabled:cursor-default ${
                row.forecast ? "text-muted italic" : "text-muted"
              }`}
            >
              {/* Часы у назначенной операции и «≈» у прогноза: в обоих случаях
                  план не свой, но причины разные — одну назначили на дату,
                  вторую достроили по истории. */}
              {row.scheduled && (
                <CalendarClock className="inline w-3 h-3 mr-1 -mt-0.5" aria-hidden />
              )}
              {row.forecast ? "≈ " : ""}
              {dispPlanned > 0 ? formatMoney(dispPlanned, base) : "—"}
            </button>
          </Tooltip>
        )}
      </span>
      <PctPill planned={dispPlanned} ratio={ratio} isIncome={isIncome} />
      </div>
      <Tooltip content={pendingPush ? "Изменено локально, ждёт отправки в Дзен-мани (по схеме из настроек)" : null}>
        <span className="w-4 shrink-0">
          {pendingPush && (
            <ArrowUp className="w-4 h-4 text-warn" aria-label="Ждёт отправки в Дзен-мани" />
          )}
        </span>
      </Tooltip>

      {!hideActions && <div ref={menuAnchorRef} className="relative shrink-0">
        <Tooltip content="Действия">
          {/* На широком экране кнопка проявляется по наведению на строку: два
              десятка одинаковых «…» в столбик — это шум, а не управление.
              Ширина места под неё занята всегда, поэтому ничего не прыгает. На
              узких экранах наведения нет, и кнопка видна постоянно; открытое
              меню и фокус с клавиатуры тоже держат её видимой. */}
          <button
            onClick={() => setMenuOpen((o) => !o)}
            className={`btn-icon transition-[color,background-color,opacity] sm:opacity-0 sm:group-hover/row:opacity-100 sm:focus-visible:opacity-100 ${
              menuOpen ? "sm:opacity-100" : ""
            }`}
            aria-label="Действия с бюджетом"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        </Tooltip>
        <Popover
          open={menuOpen}
          anchorRef={menuAnchorRef}
          onClose={close}
          align="right"
          className="w-72 card !p-1 text-sm shadow-lg"
        >
          <MenuItem icon={Pencil} onClick={() => { close(); startEdit(); }}>
            Изменить план
          </MenuItem>
          {quick.map((q) => (
            <MenuItem
              key={q.key}
              icon={q.icon}
              hint={formatMoney(q.plan.total, base)}
              onClick={() => {
                close();
                applyQuick(q.plan);
              }}
            >
              {q.label}
            </MenuItem>
          ))}
          {planned > 0 && (
            <>
              <div className="border-t border-border my-1" />
              <MenuItem icon={Trash2} danger onClick={() => { close(); clearPlan(); }}>
                Убрать план на месяц
              </MenuItem>
            </>
          )}
        </Popover>
      </div>}
    </div>
  );
}

