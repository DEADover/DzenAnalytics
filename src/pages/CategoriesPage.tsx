import { useMemo, useState } from "react";
import { useEscapeLayer } from "../lib/escapeStack";
import { Select } from "../components/Select";
import { useSearchParams } from "react-router-dom";
import { Tooltip, Treemap } from "recharts";
import { ChartContainer } from "../components/ChartContainer";
import { Maximize2, X, BarChart3, LayoutGrid } from "lucide-react";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useDataStore } from "../store/useDataStore";
import { useThemeStore } from "../store/useThemeStore";
import { useCategoryMetaStore } from "../store/useCategoryMetaStore";
import { useFiltersStore, applyFilters, presetToRange, isNarrowed } from "../store/useFiltersStore";
import { previousWindows } from "../lib/period";
import { buildHierarchy, type CategoryNode } from "../lib/aggregations";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { useDrillStore } from "../store/useDrillStore";
import { useDiffMode } from "../store/useDiffModeStore";
import { affectsExpense } from "../lib/txKindStyle";
import { colorForCategory, subcategoryColor } from "../lib/categoryColor";
import { formatMoney, formatPct, monthTitle } from "../lib/format";
import { useBudgetSources } from "../hooks/useBudgetSources";
import { useBudgetsStore } from "../store/useBudgetsStore";
import { budgetPlanRows } from "../lib/budgetMonth";
import { buildCategoryPlan } from "../lib/categoryPlan";
import { Segmented } from "../components/Segmented";
import { EmptyState } from "../components/EmptyState";
import { GlobalFilters } from "../components/GlobalFilters";
import { DictionaryLink } from "../components/DictionaryLink";
import { PageHeader } from "../components/PageHeader";
import { CategorySunburst } from "../components/CategorySunburst";
import { CategoryTable } from "../components/CategoryTable";
import { ownCategoryRow, OWN_ROW_LABEL, type CategoryTableRow } from "../lib/categoryTableRows";
import { KindSwitcher } from "../components/KindSwitcher";
import { PieChart as PieChartIcon } from "lucide-react";
import type { Transaction } from "../types";
import { SectionControls } from "../components/SectionControls";
import { useInBalanceTransactions } from "../hooks/useInBalanceTransactions";

const COLORS = [
  "#22D3EE", "#A78BFA", "#F59E0B", "#10B981", "#EF4444",
  "#EC4899", "#3B82F6", "#84CC16", "#F97316", "#14B8A6",
  "#8B5CF6", "#06B6D4", "#FBBF24", "#34D399", "#F472B6",
];

/**
 * Treemap text colour — uniform across all cells in both themes.
 *
 * We used to flip between black/white per-cell based on the fill's
 * perceived brightness (YIQ), which gave a confused, "patchwork" look.
 * Then we settled on dark-text-on-light / white-text-on-dark, but the
 * dark text on saturated cells (deep blue, pink) was hard to read and
 * felt heavy. Final rule: white text everywhere — the treemap fills
 * are already mid-to-saturated category colours that take a white
 * label cleanly in both themes.
 */
function readableTextOn(_color: string, _theme: "light" | "dark"): string {
  return "#FFFFFF";
}

function truncateToWidth(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return "…";
  return text.slice(0, Math.max(1, maxChars - 1)) + "…";
}

/** Mix a hex colour toward `target` by `t` (0..1). Used to derive opaque
 *  subcategory shades from the parent category colour (so white labels stay
 *  readable, unlike a low fill-opacity). */
function mixHex(hex: string, target: string, t: number): string {
  const parse = (h: string) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(h);
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const a = parse(hex);
  const b = parse(target);
  if (!a || !b) return hex;
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return `#${((1 << 24) + (c[0] << 16) + (c[1] << 8) + c[2]).toString(16).slice(1)}`;
}

const TREEMAP_CATS = 24;

interface TreemapLeaf {
  name: string;
  cat: string;
  fullName?: string;
  value: number;
  color: string;
  /** "sub" = a subcategory, "rem" = the category's «без подкатегории» part,
   *  "cat" = a category that has no subcategories at all. Drives the tooltip. */
  level: "sub" | "rem" | "cat";
  // Recharts' TreemapDataType requires an index signature.
  [key: string]: unknown;
}
interface TreemapDatum extends TreemapLeaf {
  children?: TreemapLeaf[];
}

/** Build one nested Treemap node from a category: a leaf when it has no
 *  subcategories, otherwise a container whose children are its subcategory
 *  cells (opaque shades of the parent colour) plus a «без подкатегории»
 *  remainder. Module-level so the data memo stays trivially preservable. */
function buildTreemapNode(
  n: CategoryNode,
  color: string,
  meta: Record<string, { color?: string | null } | undefined>
): TreemapDatum {
  const posSubs = n.subs.filter((s) => s.total > 0);
  if (!posSubs.length) {
    return { name: n.name, cat: n.name, value: n.total, color, level: "cat" };
  }
  const subSum = posSubs.reduce((s, x) => s + x.total, 0);
  const children: TreemapLeaf[] = posSubs.map((sub, idx) => ({
    name: sub.name,
    cat: n.name,
    fullName: sub.fullName,
    value: sub.total,
    // Subcategory's own Zenmoney colour when set; otherwise a shade of the
    // parent so unstyled subs still tile cleanly (issue #17).
    color: subcategoryColor(sub.fullName, meta) || mixHex(color, "#111827", Math.min(0.5, idx * 0.12)),
    level: "sub",
  }));
  const rem = n.total - subSum;
  if (rem > 0.0001) {
    // The «no subcategory» slice is spending tagged to the category itself —
    // label it with the CATEGORY name (not «без подкатегории»).
    children.push({
      name: n.name,
      cat: n.name,
      value: rem,
      color: mixHex(color, "#9ca3af", 0.55),
      level: "rem",
    });
  }
  return { name: n.name, cat: n.name, value: n.total, color, level: "cat", children };
}

/** A computed Treemap node (Recharts spreads the data fields onto it). */
interface TreemapNodeView {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  depth?: number;
  index?: number;
  name?: string;
  value?: number;
  color?: string;
  cat?: string;
  fullName?: string;
  children?: unknown;
}

function TreemapCell({
  node,
  base,
  theme,
}: {
  node: TreemapNodeView;
  base: string;
  theme: "light" | "dark";
}) {
  const x = node.x ?? 0;
  const y = node.y ?? 0;
  const width = node.width ?? 0;
  const height = node.height ?? 0;
  const name = node.name ?? "";
  const value = node.value ?? 0;
  if (width < 1 || height < 1) return <g />;

  // A node with children is a CATEGORY container: its subcategory cells tile
  // it completely, so we only draw a thicker frame to group them visually.
  const kids = node.children;
  if (Array.isArray(kids) && kids.length > 0) {
    return (
      <rect
        x={Math.round(x)}
        y={Math.round(y)}
        width={Math.round(width)}
        height={Math.round(height)}
        rx={5}
        fill="none"
        stroke="rgb(var(--c-bg))"
        strokeWidth={3.5}
      />
    );
  }

  // Leaf cell — a subcategory, or a category without subcategories.
  const fill = node.color || "#22D3EE";
  const textColor = readableTextOn(fill, theme);
  const subColor =
    textColor === "#FFFFFF" ? "rgba(255,255,255,0.78)" : "rgba(11,17,32,0.72)";

  // Compact, more uniform tiering. Earlier 13/12/11 sizes made bigger
  // cells feel "shouty" and inconsistent with neighbours; this scheme
  // keeps the spread inside a tight 11/10/9 band so the label visually
  // anchors the cell without dominating it.
  const tier =
    width >= 140 && height >= 60
      ? "lg"
      : width >= 80 && height >= 40
        ? "md"
        : width >= 40 && height >= 24
          ? "sm"
          : "xs";

  const titleSize = tier === "lg" ? 11 : tier === "md" ? 11 : tier === "sm" ? 10 : 9;
  const charPx = titleSize * 0.55;
  const padX = tier === "xs" ? 4 : 6;
  const maxChars = Math.max(1, Math.floor((width - padX * 2) / charPx));
  const label = truncateToWidth(name, maxChars);

  const showAmount = tier !== "xs" && height >= titleSize * 2 + 6;
  const amountText = formatMoney(value, base, { compact: true });
  const amountSize = tier === "lg" ? 10 : 10;
  const amountChars = Math.max(1, Math.floor((width - padX * 2) / (amountSize * 0.55)));
  const amount = truncateToWidth(amountText, amountChars);

  // Round all SVG coordinates to whole pixels. Recharts gives us floats
  // from its layout pass; combined with the body-level
  // `text-rendering: optimizeLegibility`, sub-pixel anchors produce a
  // ghosted / haloed look on `<text>` elements ("each glyph rendered with
  // a faint outline"). Snapping to integer pixels makes glyphs land on
  // exact device pixels and removes the artefact.
  const rx = Math.round(x);
  const ry = Math.round(y);
  const rw = Math.round(width);
  const rh = Math.round(height);
  const titleX = Math.round(rx + padX);
  const titleY = Math.round(ry + titleSize + 4);
  const amountX = titleX;
  const amountY = Math.round(ry + titleSize + amountSize + 8);

  // Common SVG-text props that:
  //   • disable inherited `stroke` (Recharts can propagate the parent
  //     <Treemap stroke> to children — would draw a 2px outline AROUND
  //     each glyph, the second source of the "double-rendered" look);
  //   • switch text-rendering to `geometricPrecision` so SVG ignores the
  //     body's `optimizeLegibility` that triggers fractional-pixel
  //     anti-aliasing inside <text>.
  const textBase = {
    stroke: "none",
    style: {
      pointerEvents: "none" as const,
      textRendering: "geometricPrecision" as const,
    },
    fontFamily:
      "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  };

  return (
    <g style={{ cursor: "pointer" }}>
      <rect
        x={rx}
        y={ry}
        width={rw}
        height={rh}
        rx={3}
        fill={fill}
        stroke="rgb(var(--c-bg))"
        strokeWidth={2}
      />
      <text
        x={titleX}
        y={titleY}
        fill={textColor}
        fontSize={titleSize}
        fontWeight={500}
        {...textBase}
      >
        {label}
      </text>
      {showAmount && (
        <text
          x={amountX}
          y={amountY}
          fill={subColor}
          fontSize={amountSize}
          {...textBase}
        >
          {amount}
        </text>
      )}
    </g>
  );
}

type View = "rings" | "treemap" | "bars";

export function CategoriesPage() {
  // Без движений по счетам вне баланса, пока они не считаются, — как во всех
  // итогах сервиса (Настройки → Расчёты → «Счета вне баланса»).
  const transactions = useInBalanceTransactions(true);
  const hasData = useDataStore((s) => s.transactions.length > 0);
  const base = useDataStore((s) => s.rates.base);
  const theme = useThemeStore((s) => s.resolved);
  const categoryMeta = useCategoryMetaStore((s) => s.meta);
  const metaLoaded = useCategoryMetaStore((s) => s.loaded);
  const hydrateMeta = useCategoryMetaStore((s) => s.hydrate);
  useEffect(() => {
    if (!metaLoaded) hydrateMeta();
  }, [metaLoaded, hydrateMeta]);
  const filters = useFiltersStore();
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);

  const [view, setView] = useState<View>("rings");
  const [exportSlot, setExportSlot] = useState<HTMLSpanElement | null>(null);
  // С главной сюда приходят по ссылке из виджета-кольца, и она говорит, какой
  // вид открыть: кольцо расходов ведёт к расходам, кольцо доходов — к доходам.
  // Без этого раздел всегда открывался расходами, и с кольца доходов человек
  // попадал не туда, куда нажимал.
  const [searchParams] = useSearchParams();
  const [kind, setKind] = useState<"expense" | "income">(
    searchParams.get("kind") === "income" ? "income" : "expense"
  );
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Bars view: how many previous periods feed the «среднее» baseline (Zenmoney
  // «Среднее за N месяцев»). Default 3.
  const [avgMonths, setAvgMonths] = useState<3 | 6 | 12>(3);
  // С чем сравнивать полосы: со средним или с планом месяца из «Бюджета».
  const [planMode, setPlanMode] = useState(false);

  const showDrill = useDrillStore((s) => s.show);

  const filtered = useMemo(() => applyFilters(transactions, filters, monthStartDay), [transactions, filters, monthStartDay]);
  const tree = useMemo(() => buildHierarchy(filtered, kind), [filtered, kind]);

  // Single source of truth for "what colour belongs to this category".
  // Donut / Treemap / Bars all consult this map. Zenmoney's
  // `tag.color` wins; otherwise a DETERMINISTIC colour from the name (shared
  // `colorForCategory`), so the same category matches every other page.
  const resolvedCategoryColors = useMemo(() => {
    const m: Record<string, string> = {};
    for (const node of tree) m[node.name] = colorForCategory(node.name, categoryMeta);
    return m;
  }, [tree, categoryMeta]);

  const totalAll = tree.reduce((s, n) => s + n.total, 0);

  // «Среднее за N мес» baseline (Bars view) — Zenmoney-style. Averages each
  // category's spend over the N periods immediately BEFORE the current window
  // (excluding the current one), so it reads as "your usual". Every other
  // filter (accounts / categories / currencies / search) is preserved.
  //
  // For the «month» preset the N periods are the N preceding report-months
  // (respecting monthStartDay). For other bounded presets they're the N
  // preceding windows of the same length. Open ranges («Всё» / open custom)
  // have no baseline → `comparable: false`.
  const avgComp = useMemo(() => {
    const maxDate = transactions.reduce((m, t) => (t.date > m ? t.date : m), "");
    const curRange =
      filters.preset === "custom"
        ? { from: filters.from, to: filters.to }
        : presetToRange(filters.preset, maxDate, filters.monthYM, monthStartDay, filters.windowShift);
    const empty = {
      comparable: false,
      cat: new Map<string, number>(),
      sub: new Map<string, number>(),
      own: new Map<string, number>(),
    };
    if (!curRange.from || !curRange.to) return empty;

    // N предыдущих окон. Общая функция с «Сравнением периодов», где на том же
    // среднем строится период Б, — чтобы два экрана не разошлись в том, что
    // считают «предыдущими месяцами».
    const windows = previousWindows(
      { from: curRange.from, to: curRange.to },
      avgMonths,
      filters.preset === "month" ? filters.monthYM : null,
      monthStartDay
    );

    // Sum each category/subcategory across all windows, then divide by N.
    const catSum = new Map<string, number>();
    const subSum = new Map<string, number>();
    const ownSum = new Map<string, number>();
    for (const w of windows) {
      const wt = applyFilters(
        transactions,
        { ...filters, preset: "custom", from: w.from, to: w.to },
        monthStartDay
      );
      for (const n of buildHierarchy(wt, kind)) {
        catSum.set(n.name, (catSum.get(n.name) || 0) + n.total);
        ownSum.set(n.name, (ownSum.get(n.name) || 0) + n.own);
        for (const s of n.subs) {
          subSum.set(s.fullName, (subSum.get(s.fullName) || 0) + s.total);
        }
      }
    }
    const cat = new Map<string, number>();
    const sub = new Map<string, number>();
    for (const [k, v] of catSum) cat.set(k, v / avgMonths);
    for (const [k, v] of subSum) sub.set(k, v / avgMonths);
    const own = new Map<string, number>();
    for (const [k, v] of ownSum) own.set(k, v / avgMonths);
    return { comparable: true, cat, sub, own };
  }, [transactions, filters, monthStartDay, kind, avgMonths]);

  // План — на отчётный месяц, поэтому сравнивать можно только один такой
  // месяц. И без фильтров: план считается по всем счетам и статьям, а факт под
  // фильтром — по части из них, и «ниже плана» было бы неправдой.
  const planYm =
    filters.preset === "period" || (filters.preset === "month" && monthStartDay === 1)
      ? filters.monthYM
      : null;
  const planComparable = !!planYm && !isNarrowed(filters);
  const { sources: budgetSources, scope: budgetScope } = useBudgetSources(planMode);
  // Раздел могут открыть сразу по ссылке, минуя главную и «Бюджет»: тогда планы
  // ещё не прочитаны, и у статей стоял бы прочерк.
  const budgetsLoaded = useBudgetsStore((s) => s.loaded);
  const hydrateBudgets = useBudgetsStore((s) => s.hydrate);
  useEffect(() => {
    if (planMode && !budgetsLoaded) void hydrateBudgets();
  }, [planMode, budgetsLoaded, hydrateBudgets]);
  const planComp = useMemo(
    () =>
      planMode && planComparable && planYm
        ? buildCategoryPlan(budgetPlanRows(budgetSources, planYm, budgetScope), kind)
        : { cat: new Map<string, number>(), sub: new Map<string, number>(), own: new Map<string, number>() },
    [planMode, planComparable, planYm, budgetSources, budgetScope, kind]
  );
  const comp = useMemo(
    () => (planMode ? { ...planComp, comparable: planComparable } : avgComp),
    [planMode, planComp, planComparable, avgComp]
  );

  // «Отклонение» — ₽, % of the N-month average or both (toggle in the header,
  // remembered per table).
  const [devMode, setDevMode] = useDiffMode("categories.deviation", "money");

  // «Отклонение» pill — difference of the current period from the N-month
  // average (Zenmoney «выше/ниже среднего на N ₽»), shown either in ₽ or as a
  // percentage of the average. Colour is semantic: for expenses spending MORE
  // than usual is «bad» (red), less is «good» (green); income is the other way
  // round. A category with no baseline (brand-new, nothing in the prior
  // windows) reads as fully above average → «∞» in percent mode.
  /** Отклонение от среднего за N месяцев. Разметка — общая с «Сравнением». */
  // Category lookup by name — shared by the «Все категории» bar tooltip and
  // the treemap tooltip below.
  const catByName = useMemo(() => {
    const m = new Map<string, CategoryNode>();
    for (const n of tree) m.set(n.name, n);
    return m;
  }, [tree]);

  // Treemap tooltip — info about the HOVERED cell itself: a subcategory shows
  // its share of the category; a category-level cell its share of the total.
  function renderTreemapTooltip(props: {
    active?: boolean;
    payload?: readonly {
      payload?: { name?: string; cat?: string; value?: number; level?: string };
    }[];
  }) {
    if (!props.active || !props.payload?.length) return null;
    const p = props.payload[0]?.payload;
    if (!p?.name) return null;
    const value = p.value ?? 0;
    const ofCategory = p.level === "sub" || p.level === "rem";
    const denom = ofCategory ? catByName.get(p.cat ?? "")?.total ?? 0 : totalAll;
    const share = denom ? value / denom : 0;
    return (
      <div className="rounded-lg border border-border bg-panel shadow-lg px-3 py-2 text-sm max-w-[260px]">
        <div className="font-medium">{p.name}</div>
        <div className="text-muted">
          {formatMoney(value, base)} ({formatPct(share, 1)}
          {ofCategory && p.level === "sub" ? ` от «${p.cat}»` : ""})
        </div>
      </div>
    );
  }

  // Fullscreen treemap (the «Карта категорий» can be cramped in the card).
  const [treemapFull, setTreemapFull] = useState(false);
  useEscapeLayer(treemapFull, () => setTreemapFull(false));

  function onTreemapClick(node: { fullName?: string; cat?: string; name?: string } | undefined) {
    if (node?.fullName) openSubcategory(node.fullName);
    else if (node?.cat) openCategory(node.cat);
    else if (node?.name) openCategory(node.name);
  }

  function renderTreemap() {
    return (
      <ChartContainer>
        <Treemap
          data={treemapData}
          dataKey="value"
          stroke="rgb(var(--c-bg))"
          isAnimationActive={false}
          onClick={(node: { fullName?: string; cat?: string; name?: string }) =>
            onTreemapClick(node)
          }
          content={(node: TreemapNodeView) => (
            <TreemapCell node={node} base={base} theme={theme} />
          )}
        >
          <Tooltip
            content={renderTreemapTooltip}
            isAnimationActive={false}
            wrapperStyle={{ zIndex: 50 }}
          />
        </Treemap>
      </ChartContainer>
    );
  }

  // Treemap «Карта категорий»: nested — categories subdivided into their
  // subcategory cells (opaque shades of the parent colour) + a «без
  // подкатегории» remainder. Categories without subs stay single cells.
  // Plain computation (no useMemo) — the React Compiler auto-memoizes it, and
  // a manual memo around the helper call can't be statically preserved.
  const treemapData = tree
    .filter((n) => n.total > 0)
    .slice(0, TREEMAP_CATS)
    .map((n) => buildTreemapNode(n, resolvedCategoryColors[n.name] || COLORS[0], categoryMeta));

  function openCategory(name: string) {
    // When drilling into an expense category, also show refunds tagged
    // with that category — they're what shrank the total the user just
    // clicked on, so it'd be confusing to hide them.
    const matches = (t: Transaction) =>
      (kind === "expense" ? affectsExpense(t.kind) : t.kind === kind) && t.category === name;
    const txs = filtered.filter(matches);
    showDrill(name, txs, kind === "expense" ? "Расходы по категории" : "Доходы по категории");
  }
  function openSubcategory(fullName: string) {
    const matches = (t: Transaction) =>
      (kind === "expense" ? affectsExpense(t.kind) : t.kind === kind) &&
      t.categoryFull === fullName;
    const txs = filtered.filter(matches);
    showDrill(
      fullName,
      txs,
      kind === "expense" ? "Расходы по подкатегории" : "Доходы по подкатегории"
    );
  }
  /** Операции самой категории, без подкатегории. */
  function openOwn(category: string) {
    const matches = (t: Transaction) =>
      (kind === "expense" ? affectsExpense(t.kind) : t.kind === kind) &&
      t.category === category &&
      !t.subcategory;
    showDrill(
      `${category} / ${OWN_ROW_LABEL}`,
      filtered.filter(matches),
      kind === "expense" ? "Расходы без подкатегории" : "Доходы без подкатегории"
    );
  }

  // Строки таблицы «Полос»: категории и их подкатегории с тем же средним.
  const barRows = useMemo<CategoryTableRow[]>(
    () =>
      tree.map((node) => {
        const color = resolvedCategoryColors[node.name] || COLORS[0];
        return {
          key: node.name,
          name: node.name,
          value: node.total,
          count: node.count,
          share: totalAll > 0 ? node.total / totalAll : 0,
          compare: comp.cat.get(node.name),
          color,
          children: node.subs
            .filter((sub) => sub.total > 0)
            .map((sub): CategoryTableRow => {
              const own = subcategoryColor(sub.fullName, categoryMeta) || color;
              return {
                key: sub.fullName,
                name: sub.name,
                parent: node.name,
                value: sub.total,
                count: sub.count,
                share: totalAll > 0 ? sub.total / totalAll : 0,
                compare: comp.sub.get(sub.fullName),
                color: own,
                dotFallback: own,
              };
            })
            .concat(
              ownCategoryRow(node.name, node.subs.some((sub) => sub.total > 0), {
                value: node.own,
                count: node.ownCount,
                share: totalAll > 0 ? node.own / totalAll : 0,
                compare: comp.own.get(node.name),
                color,
                dotFallback: color,
              })
            ),
        };
      }),
    [tree, resolvedCategoryColors, totalAll, comp, categoryMeta]
  );

  if (!hasData) return <EmptyState />;

  return (
    <div className="space-y-6">
      <PageHeader
        icon={PieChartIcon}
        title="Категории"
        compactRight
        right={<DictionaryLink dictionary="categories" />}
      />
      <GlobalFilters />

      {/* Сторона слева, вид справа — как в «Топе». Прежде вид стоял в шапке
          страницы, а «Расходы / Доходы» — внутри карточки, у каждого вида
          на своём месте. */}
      <SectionControls>
        <KindSwitcher kind={kind} onChange={setKind} size="md" />
        <Segmented
          value={view}
          onChange={setView}
          label="Как показать категории"
          options={[
            { value: "rings", label: "Кольцо", title: "Доли категорий друг относительно друга", icon: PieChartIcon },
            { value: "bars", label: "Полосы", title: "Категории списком, со сравнением со средним", icon: BarChart3 },
            { value: "treemap", label: "Плитки", title: "Площадь плитки — доля категории", icon: LayoutGrid },
          ]}
        />
      </SectionControls>

      <div>
        <div className="card-tray card-pad">
          {/* Shared header for the Treemap / Bars views — mirrors the Donut's
              own header (kind badge + scope + big total) so all three read as
              one family. Donut carries its own header, so this is hidden there. */}
          {view !== "rings" && (
            <div className="mb-4 flex items-center justify-between gap-3 flex-wrap">
              <span
                className={`inline-flex px-4 py-1 rounded-full text-3xl font-bold tabular-nums ${
                  kind === "expense" ? "bg-expense/15 text-expense" : "bg-income/15 text-income"
                }`}
              >
                {formatMoney(totalAll, base)}
              </span>
              <div className="flex items-center gap-2">
                {view === "treemap" && (
                  <button
                    onClick={() => setTreemapFull(true)}
                    className="btn-ghost text-xs"
                    title="Открыть на весь экран"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    На весь экран
                  </button>
                )}
                {view === "bars" && (
                  <>
                    {planMode && !planComparable && (
                      <span className="text-xs text-muted" data-testid="plan-unavailable">
                        План можно сравнить за один месяц и без фильтров
                      </span>
                    )}
                    <label className="inline-flex items-center gap-2 text-xs text-muted">
                      Сравнить с
                      <Select
                        size="sm"
                        className="w-40"
                        value={planMode ? "plan" : String(avgMonths)}
                        onChange={(v) => {
                          setPlanMode(v === "plan");
                          if (v !== "plan") setAvgMonths(Number(v) as 3 | 6 | 12);
                        }}
                        options={[
                          { value: "3", label: "Средним за 3 мес" },
                          { value: "6", label: "Средним за 6 мес" },
                          { value: "12", label: "Средним за 12 мес" },
                          { value: "plan", label: "Планом месяца" },
                        ]}
                        ariaLabel="С чем сравнивать категории"
                        title="Что показывает засечка на полосе: среднее за прошлые месяцы или план из «Бюджета»"
                      />
                    </label>
                    {/* Выгрузка таблицы — в этой же строке: своей шапки у
                        таблицы нет, и отдельная строка ради «CSV» была бы
                        пустой. */}
                    <span ref={setExportSlot} className="flex" />
                  </>
                )}
              </div>
            </div>
          )}
          {view === "rings" && (
            <CategorySunburst
              data={tree}
              meta={categoryMeta}
              base={base}
              kind={kind}
              onOpenCategory={openCategory}
              onOpenSubcategory={openSubcategory}
              onOpenOwn={openOwn}
            />
          )}
          {view === "treemap" && (
            <div className="h-[450px] relative">{renderTreemap()}</div>
          )}
          {view === "bars" && (
            <CategoryTable
              rows={barRows}
              base={base}
              kind={kind}
              bar
              // План бывает больше самой крупной траты, и засечка должна на
              // полосу поместиться, а не упереться в край.
              barMax={planMode ? undefined : tree[0]?.total || 1}
              compare={planMode ? {
                label: "План",
                title: `План из «Бюджета»${planYm ? ` на ${monthTitle(planYm)}` : ""}`,
                changeLabel: "Отклонение",
                changeTitle: "Насколько факт выше или ниже плана",
                comparable: planComparable,
                sameLabel: "≈ план",
                upTitle: "Выше плана",
                downTitle: "Ниже плана",
                onlyWithBaseline: true,
                markerLabel: `План${planYm ? ` на ${monthTitle(planYm)}` : ""}`,
                mode: devMode,
                onModeChange: setDevMode,
              } : {
                label: "Среднее",
                title: `Средний ${kind === "expense" ? "расход" : "доход"} по категории за ${avgMonths} предыдущих ${avgMonths === 3 ? "месяца" : "месяцев"} (без текущего)`,
                changeLabel: "Отклонение",
                changeTitle: "Насколько текущий период выше или ниже среднего",
                comparable: avgComp.comparable,
                sameLabel: "≈ среднее",
                upTitle: "Выше среднего",
                downTitle: "Ниже среднего",
                markerLabel: `Среднее за ${avgMonths} мес`,
                mode: devMode,
                onModeChange: setDevMode,
              }}
              expanded={expanded}
              onExpandedChange={setExpanded}
              onRowClick={(r) =>
                r.own ? openOwn(r.parent!) : r.parent ? openSubcategory(r.key) : openCategory(r.key)
              }
              exportName={`categories_${kind}`}
              exportSlot={exportSlot}
            />
          )}
        </div>
      </div>

      {treemapFull &&
        createPortal(
          <div className="fixed inset-0 z-[90] bg-panel flex flex-col p-4">
            <div className="flex items-center justify-between mb-3 shrink-0">
              <div className="font-semibold">
                Карта категорий
                <span className="text-muted font-normal text-sm ml-2">
                  {kind === "expense" ? "расходы" : "доходы"} · {formatMoney(totalAll, base)}
                </span>
              </div>
              <button
                onClick={() => setTreemapFull(false)}
                className="btn-ghost text-sm"
                title="Закрыть (Esc)"
              >
                <X className="w-4 h-4" />
                Закрыть
              </button>
            </div>
            <div className="flex-1 min-h-0">{renderTreemap()}</div>
          </div>,
          document.body
        )}
    </div>
  );
}
