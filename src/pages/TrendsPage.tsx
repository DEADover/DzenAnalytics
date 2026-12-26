import { roundMoney } from "../lib/money";
import { WEEKDAYS_SHORT, WEEKDAYS_DATIVE_BY_JS_DAY } from "../lib/weekdays";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { calendarDayUTC, localToday, periodKey } from "../lib/period";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  BarChart,
  Bar,
  Cell,
  RadarChart,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  Radar,
  Legend,
  type DotItemDotProps,
  type ActiveDotProps,
} from "recharts";
import { ChartContainer } from "../components/ChartContainer";
import { Activity, Calendar, Clock, Grid3x3, LineChart as LineChartIcon, Radar as RadarIcon } from "lucide-react";
import { useDataStore } from "../store/useDataStore";
import { CardHeader } from "../components/CardHeader";
import { useFiltersStore, applyFilters, filterDateRange } from "../store/useFiltersStore";
import { useDisplayStore } from "../store/useDisplayStore";
import { useLocalPeriod } from "../hooks/useLocalPeriod";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { useDrillStore } from "../store/useDrillStore";
import {
  categoryMonthlySeries,
  operationWeekday,
  groupByCategory,
  statsByDayOfWeek,
  statsByHourOfWeek,
} from "../lib/aggregations";
import {
  formatMoney,
  formatNum,
  monthLabel,
  chartTooltipProps,
  chartGridStroke,
  chartAxisStroke,
  chartColor,
  monthTitle,
} from "../lib/format";
import { affectsExpense } from "../lib/txKindStyle";
import type { Transaction } from "../types";
import { EmptyState } from "../components/EmptyState";
import { GlobalFilters } from "../components/GlobalFilters";
import { PageHeader } from "../components/PageHeader";
import { SeriesTooltip } from "../components/TooltipFacts";
import { StatCell, StatRow } from "../components/SectionCard";
import { KindSwitcher } from "../components/KindSwitcher";
import { Segmented } from "../components/Segmented";
import { useCategoryMetaStore } from "../store/useCategoryMetaStore";
import { colorForCategory } from "../lib/categoryColor";
import { useEffect } from "react";
import { SectionControls } from "../components/SectionControls";
import { clickedRow } from "../lib/chartClick";
import { useInBalanceTransactions } from "../hooks/useInBalanceTransactions";
import { DataTable } from "../components/DataTable";
import { DeviationPill } from "../components/DeviationPill";
import { DiffModeToggle } from "../components/DiffModeToggle";
import { useDiffMode } from "../store/useDiffModeStore";
import { deviationSortValue } from "../lib/diffMode";
import { Sparkline } from "../components/Sparkline";
import {
  categoryTrends,
  fullMonths,
  TREND_MIN_MONTHS,
  type CategoryTrend,
  type TrendGroup,
} from "../lib/categoryTrends";

/** Группа тренда словом и её место при сортировке: растущие — первыми. */
const TREND_LABEL: Record<TrendGroup, string> = {
  rising: "Растёт",
  floating: "Плавает",
  falling: "Снижается",
};
const TREND_ORDER: Record<TrendGroup, number> = { rising: 0, floating: 1, falling: 2 };

function trendTick(value: number) {
  return formatNum(value, { compact: true, fractionDigits: Math.abs(value) < 10 ? 3 : 1 });
}

export function TrendsPage() {
  // Таблица пока доступна только для проверки в режиме разработки.
  const [params] = useSearchParams();
  const showCategoryTrends = import.meta.env.DEV && params.get("categoryTrends") === "1";
  // Без движений по счетам вне баланса, пока они не считаются, — как во всех
  // итогах сервиса (Настройки → Расчёты → «Счета вне баланса»).
  const source = useInBalanceTransactions(true);
  // Один набор дат для границ периода, графиков, таблицы и детализации.
  // Записи с невозможной датой оставляем в исходных данных для исправления.
  const transactions = useMemo(() => source.filter(t => calendarDayUTC(t.date)), [source]);
  const invalidDates = source.length - transactions.length;
  const hasData = useDataStore((s) => s.transactions.length > 0);
  const base = useDataStore((s) => s.rates.base);
  const categoryMeta = useCategoryMetaStore((s) => s.meta);
  const metaLoaded = useCategoryMetaStore((s) => s.loaded);
  const hydrateMeta = useCategoryMetaStore((s) => s.hydrate);
  useEffect(() => {
    if (!metaLoaded) hydrateMeta();
  }, [metaLoaded, hydrateMeta]);
  const filters = useFiltersStore();
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);
  const showDrill = useDrillStore((s) => s.show);

  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [level, setLevel] = useState<"top" | "full">("top");
  const [selections, setSelections] = useState<Record<typeof kind, string[]>>({ expense: [], income: [] });
  const selection = selections[kind];
  const [expanded, setExpanded] = useState(false);
  const setSelection = (next: string[]) => setSelections(prev => ({ ...prev, [kind]: next }));
  const fractionDigits = useDisplayStore(s => s.fractionDigits);
  // History page → own period (default «12 мес»), not the global «месяц» filter,
  // so it opens on a meaningful span. Supports presets, a specific month and a
  // custom range (issue #36). Other global filters still apply.
  const lp = useLocalPeriod("12m");
  const effectiveFilters = useMemo(
    () => ({
      ...filters,
      preset: lp.preset,
      windowShift: lp.windowShift,
      monthYM: lp.monthYM,
      from: lp.from,
      to: lp.to,
    }),
    [filters, lp.preset, lp.windowShift, lp.monthYM, lp.from, lp.to]
  );

  const filtered = useMemo(() => applyFilters(transactions, effectiveFilters, monthStartDay), [transactions, effectiveFilters, monthStartDay]);

  const categories = useMemo(() => {
    const groups = groupByCategory(filtered, level);
    // groupByCategory по умолчанию сортирует по расходам.
    if (kind === "income") groups.sort((a, b) => b.income - a.income);
    return groups.filter(c => roundMoney(c[kind]) > 0).map(c => c.category);
  }, [filtered, level, kind]);

  // Тренды — по полным месяцам периода: идущий заведомо меньше остальных.
  const trendMonths = useMemo(
    () => showCategoryTrends
      ? fullMonths(filtered, monthStartDay, localToday(), filterDateRange(transactions, effectiveFilters, monthStartDay))
      : [],
    [showCategoryTrends, filtered, monthStartDay, transactions, effectiveFilters]
  );
  const trends = useMemo(
    () => trendMonths.length >= 2 ? categoryTrends(filtered, { level, kind, monthStartDay, months: trendMonths }) : null,
    [filtered, level, kind, monthStartDay, trendMonths]
  );

  // Смена фильтров, вида операций или детализации может скрыть выбранные
  // категории. На графике и в счётчике оставляем только доступные для выбора.
  const tableCategories = useMemo(() => new Set(trends?.rows.map(row => row.category)), [trends]);
  const chips = categories.filter(cat => !tableCategories.has(cat));
  const selected = useMemo(
    () => selection.filter(cat => categories.includes(cat) || tableCategories.has(cat)),
    [selection, categories, tableCategories]
  );
  // Ограничиваем число кнопок после исключения строк таблицы. Выбранные
  // категории остаются доступны для снятия отметки и в свёрнутом списке.
  const shortChips = chips.filter((cat, i) => i < 30 || selected.includes(cat));
  const hiddenCount = chips.length - shortChips.length;
  const activeCategories = useMemo(
    () => selected.length > 0 ? selected : categories.slice(0, 5),
    [selected, categories]
  );

  const series = useMemo(() => {
    const allMonths = new Set<string>();
    for (const t of filtered) {
      // Ось X — отчётные месяцы, теми же ключами, что и сами ряды.
      if (t.date) allMonths.add(periodKey(t.date, monthStartDay));
    }
    const sorted = Array.from(allMonths).sort();
    const data: Record<string, number | string>[] = sorted.map((ym) => ({ ym, label: monthLabel(ym) }));
    // Названия категорий могут совпадать с полями ym, label или содержать точки.
    for (const [index, cat] of activeCategories.entries()) {
      const s = categoryMonthlySeries(filtered, cat, level, kind, monthStartDay);
      const byYm = new Map(s.map((p) => [p.ym, p]));
      for (const point of data) {
        const month = byYm.get(point.ym as string);
        point[`series${index}`] = month?.total ?? 0;
        point[`series${index}Count`] = month?.count ?? 0;
      }
    }
    return data;
  }, [filtered, activeCategories, level, kind, monthStartDay]);

  const [trendMode, setTrendMode] = useDiffMode("trends.categories", "both");
  const [trendExportSlot, setTrendExportSlot] = useState<HTMLElement | null>(null);
  const hasTrend = trendMonths.length >= TREND_MIN_MONTHS;
  const firstMonth = trendMonths[0];
  const lastMonth = trendMonths[trendMonths.length - 1];

  const dowStats = useMemo(() => statsByDayOfWeek(filtered, kind), [filtered, kind]);
  const howCells = useMemo(() => statsByHourOfWeek(filtered, kind), [filtered, kind]);

  const untimed = dowStats.reduce((n, d) => n + d.count, 0) - howCells.reduce((n, c) => n + c.count, 0);
  const dowChart = dowStats.map((d) => ({
    name: d.name.slice(0, 3),
    fullName: d.name,
    dow: d.dow,
    avg: d.avg,
    count: d.count,
    isWeekend: d.dow === 0 || d.dow === 6,
  }));

  const weekend = dowStats.filter((d) => d.dow === 0 || d.dow === 6);
  const weekday = dowStats.filter((d) => d.dow !== 0 && d.dow !== 6);
  const weekendAvg = weekend.reduce((s, d) => s + d.avg, 0) / Math.max(weekend.length, 1);
  const weekdayAvg = weekday.reduce((s, d) => s + d.avg, 0) / Math.max(weekday.length, 1);

  const weekendTotal = weekend.reduce((s, d) => s + d.total, 0);
  const weekdayTotal = weekday.reduce((s, d) => s + d.total, 0);

  function toggleCategory(cat: string) {
    setSelection(selection.includes(cat) ? selection.filter(c => c !== cat) : [...selection, cat]);
  }

  // Expense-side drill-downs include refunds so the rows in the
  // drawer add up to the net figure the user clicked on. Parameter
  // is the full `TxKind` (incl. "transfer") because the callers pass
  // `t.kind` straight in — the function just returns `false` for
  // anything that isn't a match.
  const matchesKind = (k: Transaction["kind"]) =>
    kind === "expense" ? affectsExpense(k) : k === kind;
  function openCategoryMonth(cat: string, ym: string) {
    const txs = filtered.filter(
      (t) =>
        matchesKind(t.kind) &&
        (level === "top" ? t.category === cat : t.categoryFull === cat) &&
        periodKey(t.date, monthStartDay) === ym
    );
    showDrill(`${cat} · ${monthTitle(ym)}`, txs, "Тренд категории");
  }

  // В режиме общей подсказки Recharts передаёт графику только месяц.
  // Обрабатываем клик на самой точке, в том числе на подсвеченной при наведении.
  function categoryDot(cat: string, key: string, active: boolean) {
    return ({ cx, cy, index, stroke, fill, strokeWidth }: DotItemDotProps | ActiveDotProps) => (
      <circle
        className={active ? "recharts-dot" : "recharts-dot recharts-line-dot"}
        // Пустая точка на нуле не должна перекрывать фактический ноль после возврата.
        pointerEvents={series[index]?.[`${key}Count`] ? "auto" : "none"}
        cx={cx} cy={cy} r={active ? 4 : 3}
        stroke={stroke} fill={fill} strokeWidth={strokeWidth}
        onClick={event => {
          event.stopPropagation();
          const ym = series[index]?.ym;
          if (typeof ym === "string") openCategoryMonth(cat, ym);
        }}
      />
    );
  }

  function openCategoriesMonth(cats: string[], ym: string) {
    const set = new Set(cats);
    const txs = filtered.filter(
      (t) =>
        matchesKind(t.kind) &&
        set.has(level === "top" ? t.category : t.categoryFull) &&
        periodKey(t.date, monthStartDay) === ym
    );
    showDrill(monthTitle(ym), txs, "Тренд категорий");
  }

  function openDay(dow: number) {
    const txs = filtered.filter((t) => matchesKind(t.kind) && operationWeekday(t.date) === dow);
    const name = WEEKDAYS_DATIVE_BY_JS_DAY[dow];
    showDrill(`Все по ${name}`, txs, "День недели");
  }

  if (!hasData) return <EmptyState />;

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Activity}
        title="Тренды"
      />
      <GlobalFilters period={lp} periodTransactions={transactions} />
      {invalidDates > 0 && (
        <p className="text-sm text-muted">
          В тренды не включены операции с некорректной датой ({invalidDates}).
        </p>
      )}

      {/* Сторона слева, детализация справа — рядом контролов раздела, как в
          «Топе»: оба выбора перестраивают все графики страницы. */}
      <SectionControls>
        <KindSwitcher kind={kind} onChange={setKind} size="md" />
        <Segmented
          value={level}
          onChange={setLevel}
          label="Детализация категорий"
          options={[
            { value: "top" as const, label: "Крупно", title: "Группировать по верхнеуровневым категориям" },
            { value: "full" as const, label: "Детально", title: "Разбивать по подкатегориям" },
          ]}
        />
      </SectionControls>

      <div className="card-tray card-pad">
        <CardHeader
          icon={LineChartIcon}
          title="Категории по месяцам"
          subtitle={
            <>
              {selected.length === 0
                ? `Авто: топ-5 категорий (${activeCategories.length})`
                : `Выбрано: ${selected.length}`}
              {" · "}
              <button onClick={() => setSelection([])} className="text-accent hover:underline">
                Сбросить
              </button>
            </>
          }
        />
        {/* Категории без полных месяцев доступны через кнопки и при открытой таблице. */}
        {chips.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-4">
          {(expanded ? chips : shortChips).map((cat) => {
            const isActive = activeCategories.includes(cat);
            const isSelected = selected.includes(cat);
            const color = colorForCategory(cat, categoryMeta);
            return (
              <button
                key={cat}
                aria-pressed={isSelected}
                onClick={() => toggleCategory(cat)}
                className={`chip chip-sm max-w-full ${isSelected ? "chip-on" : isActive ? "text-text" : ""}`}
                style={isActive ? { borderLeftWidth: 3, borderLeftColor: color } : {}}
              >
                <span className="truncate" title={cat}>{cat}</span>
              </button>
            );
          })}
          {(hiddenCount > 0 || (expanded && chips.length > 30)) && (
            <button className="chip chip-sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? "Свернуть категории" : `Ещё категорий: ${hiddenCount}`}
            </button>
          )}
        </div>
        )}
        <div className="h-80">
          <ChartContainer>
            <LineChart
              data={series}
              onClick={(e: unknown) => {
                const ym = (clickedRow(e, series) as { ym?: string } | undefined)?.ym;
                if (!ym) return;
                openCategoriesMonth(activeCategories, ym);
              }}
              style={{ cursor: "pointer" }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} />
              <XAxis dataKey="label" stroke={chartAxisStroke} fontSize={11} minTickGap={20} />
              <YAxis
                stroke={chartAxisStroke}
                fontSize={11}
                tickFormatter={trendTick}
              />
              <Tooltip
                {...chartTooltipProps}
                content={<SeriesTooltip hideZero
                  hasData={(point, key) => Number(point[`${key}Count`]) > 0}
                  formatValue={(v) => formatMoney(v, base)}
                />}
              />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              {activeCategories.map((cat, index) => (
                <Line
                  key={cat}
                  type="monotone"
                  dataKey={`series${index}`}
                  name={cat}
                  stroke={colorForCategory(cat, categoryMeta)}
                  strokeWidth={2}
                  dot={categoryDot(cat, `series${index}`, false)}
                  activeDot={categoryDot(cat, `series${index}`, true)}
                />
              ))}
            </LineChart>
          </ChartContainer>
        </div>

        {/* Куда идёт каждая категория. На графике двадцать линий не разобрать,
            поэтому список: маленький график, группа тренда и изменение между
            первым и последним полным месяцем. Отметка в строке включает линию
            категории на графике выше — вместо прежних ярлыков над ним. */}
        {!showCategoryTrends ? null : trends ? (
          <div className="mt-5" data-trend-table>
            <div className="flex items-center gap-3 text-xs text-muted mb-2">
              <span className="min-w-0 flex-1">
              По полным месяцам: {monthTitle(firstMonth)} — {monthTitle(lastMonth)} ·{" "}
              {kind === "expense" ? "Общий расход" : "Общий доход"}:{" "}
              <DeviationPill
                current={trends.total.last}
                moneyDigits={fractionDigits}
                baseline={trends.total.first}
                base={base}
                mode="both"
                kind={kind}
              />
              </span>
              {/* «CSV» — в строке с подписью, а не отдельной строкой над таблицей. */}
              <span ref={setTrendExportSlot} className="shrink-0" />
            </div>
            <DataTable<CategoryTrend>
              bare
              data={trends.rows}
              rowKey={(r) => r.category}
              defaultSortKey="trend"
              defaultSortDir="asc"
              limit={12}
              exportName="category_trends"
              exportSlot={trendExportSlot}
              onRowClick={(r) => {
                const months = new Set(trendMonths);
                const txs = filtered.filter(
                  (t) =>
                    matchesKind(t.kind) &&
                    (level === "top" ? t.category : t.categoryFull) === r.category &&
                    months.has(periodKey(t.date, monthStartDay))
                );
                showDrill(`${r.category} · ${monthTitle(firstMonth)} — ${monthTitle(lastMonth)}`, txs, "Тренд категории");
              }}
              selection={{
                selected: new Set(selection),
                onChange: (next) => setSelection([...next]),
                label: "Показать на графике все категории",
              }}
              columns={[
                {
                  key: "category",
                  type: "text",
                  label: "Категория",
                  sortValue: (r) => r.category,
                  render: (r) => (
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ background: colorForCategory(r.category, categoryMeta) }}
                        aria-hidden
                      />
                      <span className="truncate">{r.category}</span>
                    </span>
                  ),
                },
                {
                  key: "spark",
                  type: "mark",
                  label: "По месяцам",
                  sortable: false,
                  exportSkip: true,
                  wideOnly: true,
                  render: (r) => (
                    <span className="inline-flex align-middle">
                      <Sparkline data={r.values} color={colorForCategory(r.category, categoryMeta)} width={72} height={20} />
                    </span>
                  ),
                },
                {
                  key: "trend",
                  type: "text",
                  label: "Тренд",
                  headerTitle:
                    "По линии тренда через все полные месяцы периода: растёт или снижается, если за период набегает больше четверти среднего месяца",
                  // Внутри группы — по силе тренда: самые быстро растущие выше.
                  sortValue: (r) => (hasTrend ? TREND_ORDER[r.group] * 1e12 - r.trendChange : 0),
                  exportValue: (r) => (hasTrend ? TREND_LABEL[r.group] : ""),
                  tone: (r) =>
                    !hasTrend || r.group === "floating"
                      ? "muted"
                      : (r.group === "rising") === (kind === "expense")
                        ? "expense"
                        : "income",
                  render: (r) => (hasTrend ? TREND_LABEL[r.group] : "—"),
                },
                {
                  key: "first",
                  type: "money",
                  muted: true,
                  label: monthLabel(firstMonth),
                  wideOnly: true,
                  sortValue: (r) => r.first,
                  render: (r) => formatMoney(r.first, base),
                },
                {
                  key: "last",
                  type: "money",
                  label: monthLabel(lastMonth),
                  sortValue: (r) => r.last,
                  render: (r) => formatMoney(r.last, base),
                },
                {
                  key: "change",
                  type: "change",
                  label: "Изменение",
                  headerTitle: `${monthTitle(lastMonth)} против ${monthTitle(firstMonth)}`,
                  headerLead: <DiffModeToggle mode={trendMode} onChange={setTrendMode} base={base} />,
                  // Под самый широкий режим «₽ %» и от режима не зависит.
                  width: "13rem",
                  sortValue: (r) => deviationSortValue(r.last, r.first, trendMode, fractionDigits),
                  exportValue: (r) => roundMoney(r.last - r.first),
                  render: (r) => (
                    <DeviationPill current={r.last} baseline={r.first} base={base} mode={trendMode} kind={kind} moneyDigits={fractionDigits} />
                  ),
                },
              ]}
            />
          </div>
        ) : (
          <p className="mt-4 text-xs text-muted">
            Тренды по категориям появятся, когда в периоде будет хотя бы два полных месяца.
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="card-tray card-pad lg:col-span-2">
          <CardHeader
            icon={Calendar}
            title="По дням недели"
            subtitle={<>Средний чек {kind === "expense" ? "расхода" : "дохода"} за день</>}
          />
          <div className="h-64">
            <ChartContainer>
              <BarChart
                data={dowChart}
                onClick={(e: unknown) => {
                  const day = clickedRow(e, dowChart);
                  if (day) openDay(day.dow);
                }}
                style={{ cursor: "pointer" }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} />
                <XAxis dataKey="name" stroke={chartAxisStroke} fontSize={11} />
                <YAxis stroke={chartAxisStroke} fontSize={11} tickFormatter={trendTick} />
                <Tooltip
                  {...chartTooltipProps}
                  content={
                    <SeriesTooltip hideZero hasData={point => Number(point.count) > 0}
                      formatValue={(v) => formatMoney(v, base)}
                      // Полное название дня лежит в самой точке: по оси стоит
                      // сокращение («Пн»), а в подсказке уместно целиком.
                      formatLabel={(_, rows) =>
                        String((rows[0]?.payload as { fullName?: string })?.fullName ?? "")
                      }
                    />
                  }
                />
                <Bar dataKey="avg" name="Средний чек" radius={[4, 4, 0, 0]} activeBar={false}>
                  {dowChart.map((d, i) => (
                    <Cell
                      key={i}
                      fill={d.isWeekend ? chartColor.accent2 : kind === "expense" ? chartColor.expense : chartColor.income}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ChartContainer>
          </div>
        </div>

        <div className="card-tray card-pad">
          <CardHeader
            icon={RadarIcon}
            title="Радар"
            subtitle={`Средний чек ${kind === "expense" ? "расхода" : "дохода"} за день — форма недели`}
          />
          <div className="h-64">
            <ChartContainer>
              <RadarChart data={dowChart}>
                <PolarGrid stroke={chartGridStroke} />
                <PolarAngleAxis dataKey="name" stroke={chartAxisStroke} fontSize={11} />
                {/* Anchor the radius at 0 so spokes are proportional to the
                    value — without this Recharts can start the scale at the
                    data min, collapsing small days to the centre and distorting
                    the shape. */}
                <PolarRadiusAxis domain={[0, "auto"]} tick={false} axisLine={false} />
                <Radar
                  dataKey="avg"
                  name="Средний за день"
                  stroke={chartColor.accent}
                  fill={chartColor.accent}
                  fillOpacity={0.3}
                  strokeWidth={2}
                />
                <Tooltip
                  {...chartTooltipProps}
                  content={<SeriesTooltip hideZero hasData={point => Number(point.count) > 0} formatValue={(v) => formatMoney(v, base)} />}
                />
              </RadarChart>
            </ChartContainer>
          </div>
        </div>
      </div>

      <StatRow>
        <StatCell
          label="Будни (среднее за день)"
          tone={kind === "expense" ? "expense" : "income"}
          value={formatMoney(weekdayAvg, base)}
          note={`Всего за будни: ${formatMoney(weekdayTotal, base)}`}
        />
        <StatCell
          label="Выходные (среднее за день)"
          tone="accent2"
          value={formatMoney(weekendAvg, base)}
          note={`Всего за выходные: ${formatMoney(weekendTotal, base)}`}
        />
        <StatCell
          label="Соотношение"
          value={weekdayAvg > 0 ? `${formatNum(weekendAvg / weekdayAvg, { fractionDigits: 2 })}×` : "—"}
          note={
            weekendAvg > weekdayAvg
              ? "В выходные тратите больше за день"
              : "В будни тратите больше за день"
          }
        />
      </StatRow>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {untimed > 0 && (
          <p className="lg:col-span-2 text-sm text-muted">
            Почасовые графики не учитывают операции без времени ({untimed}).
          </p>
        )}
        <HourOfWeekHeatmap cells={howCells} kind={kind} base={base} />
        <HourOfDayBars cells={howCells} kind={kind} base={base} />
      </div>
    </div>
  );
}

function HourOfWeekHeatmap({
  cells,
  kind,
  base,
}: {
  cells: { dow: number; hour: number; total: number; count: number }[];
  kind: "expense" | "income";
  base: string;
}) {
  const max = cells.reduce((m, c) => Math.max(m, c.total), 0);
  const palette =
    kind === "expense"
      ? [
          "rgb(var(--c-panel2))",
          "rgba(239, 68, 68, 0.10)",
          "rgba(239, 68, 68, 0.20)",
          "rgba(239, 68, 68, 0.32)",
          "rgba(239, 68, 68, 0.46)",
          "rgba(239, 68, 68, 0.60)",
          "rgba(239, 68, 68, 0.74)",
          "rgba(239, 68, 68, 0.88)",
          "rgba(220, 38, 38, 1)",
        ]
      : [
          "rgb(var(--c-panel2))",
          "rgba(16, 185, 129, 0.10)",
          "rgba(16, 185, 129, 0.20)",
          "rgba(16, 185, 129, 0.32)",
          "rgba(16, 185, 129, 0.46)",
          "rgba(16, 185, 129, 0.60)",
          "rgba(16, 185, 129, 0.74)",
          "rgba(16, 185, 129, 0.88)",
          "rgba(5, 150, 105, 1)",
        ];

  const refundColor = "rgb(var(--c-income) / 0.6)";
  const hasRefunds = cells.some(c => c.total < 0);
  const positives = cells
    .map((c) => c.total)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  const thresholds: number[] = [];
  for (let i = 1; i <= palette.length - 2; i++) {
    const idx = Math.floor((i / (palette.length - 1)) * positives.length);
    thresholds.push(positives[Math.min(idx, positives.length - 1)] || 0);
  }

  function color(v: number): string {
    if (v < 0) return refundColor;
    if (v === 0) return palette[0];
    for (let i = 0; i < thresholds.length; i++) {
      if (v <= thresholds[i]) return palette[i + 1];
    }
    return palette[palette.length - 1];
  }

  const dowOrder = [1, 2, 3, 4, 5, 6, 0];
  const dowNames = WEEKDAYS_SHORT;

  return (
    <div className="card-tray card-pad flex flex-col">
      <CardHeader
        icon={Grid3x3}
        title={`Когда вы ${kind === "expense" ? "тратите" : "получаете"}`}
        subtitle="День определяется по дате операции, час — по местному времени создания записи."
      />
      <div className="flex-1 flex items-center overflow-x-auto">
        <div className="grid w-full gap-[2px]" style={{ gridTemplateColumns: `auto repeat(24, minmax(18px, 1fr))` }}>
          <div></div>
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="text-[10px] text-muted text-center">
              {h % 3 === 0 ? h : ""}
            </div>
          ))}
          {dowOrder.map((dow, idx) => (
            <Row key={dow} dow={dow} label={dowNames[idx]} cells={cells} max={max} colorFn={color} base={base} />
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mt-3 text-xs text-muted justify-end">
        {hasRefunds && (
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm border border-border/30" style={{ background: refundColor }} />
            Возвраты больше трат
          </span>
        )}
        <span className="inline-flex items-center gap-1.5">
          Меньше
          {palette.map((c, i) => (
            <span
              key={i}
              className="w-3 h-3 rounded-sm border border-border/30"
              style={{ background: c }}
            />
          ))}
          Больше
        </span>
      </div>
    </div>
  );
}

function Row({
  dow,
  label,
  cells,
  max,
  colorFn,
  base,
}: {
  dow: number;
  label: string;
  cells: { dow: number; hour: number; total: number; count: number }[];
  max: number;
  colorFn: (v: number) => string;
  base: string;
}) {
  const row = cells.filter((c) => c.dow === dow);
  return (
    <>
      <div className="text-[10px] text-muted pr-2 text-right self-center">{label}</div>
      {row.map((c) => {
        const pct = max > 0 ? (c.total / max) * 100 : 0;
        return (
          <div
            key={c.hour}
            title={
              c.count > 0
                ? `${label} ${String(c.hour).padStart(2, "0")}:00 — ${formatMoney(c.total, base)}, ${c.count} оп.`
                : `${label} ${String(c.hour).padStart(2, "0")}:00`
            }
            className="aspect-square rounded-[2px] border border-border/20"
            style={{ background: colorFn(c.total) }}
            data-pct={pct}
          />
        );
      })}
    </>
  );
}

/** Time-of-day distribution — the column-marginal of the hour-of-week heatmap
 *  (sum over all weekdays), as a 24-bar chart. Reveals peak spending hours,
 *  which the heatmap holds but is hard to read as totals. */
function HourOfDayBars({
  cells,
  kind,
  base,
}: {
  cells: { dow: number; hour: number; total: number; count: number }[];
  kind: "expense" | "income";
  base: string;
}) {
  const data = useMemo(() => {
    const totals = Array.from({ length: 24 }, () => 0);
    for (const c of cells) totals[c.hour] += c.total;
    return totals.map((total, hour) => ({ hour, total: roundMoney(total) }));
  }, [cells]);

  const peak = data.reduce((m, d) => (d.total > m.total ? d : m), data[0]);
  const maxMagnitude = Math.max(...data.map(d => Math.abs(d.total)));
  const color = kind === "expense" ? chartColor.expense : chartColor.income;

  return (
    <div className="card-tray card-pad flex flex-col">
      <CardHeader
        icon={Clock}
        title="По часам суток"
        subtitle={
          <>
            Сумма {kind === "expense" ? "расходов" : "доходов"} по каждому часу дня
            за период.
            {peak.total > 0 && ` Пик — около ${peak.hour}:00.`}
          </>
        }
      />
      <div className="flex-1 min-h-[240px]">
        <ChartContainer>
          <BarChart data={data}>
            <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} vertical={false} />
            <XAxis
              dataKey="hour"
              stroke={chartAxisStroke}
              fontSize={11}
              interval={2}
              tickFormatter={(h) => `${h}`}
            />
            <YAxis
              stroke={chartAxisStroke}
              fontSize={11}
              tickFormatter={trendTick}
            />
            <Tooltip
              {...chartTooltipProps}
              content={
                <SeriesTooltip
                  formatValue={(v) => formatMoney(v, base)}
                  formatLabel={(h) =>
                    `${String(h).padStart(2, "0")}:00–${String(h).padStart(2, "0")}:59`
                  }
                />
              }
            />
            <Bar dataKey="total" name="Сумма" radius={[3, 3, 0, 0]}>
              {data.map((d) => (
                <Cell
                  key={d.hour}
                  fill={color}
                  fillOpacity={maxMagnitude > 0 ? 0.35 + 0.65 * (Math.abs(d.total) / maxMagnitude) : 0.5}
                />
              ))}
            </Bar>
          </BarChart>
        </ChartContainer>
      </div>
    </div>
  );
}
