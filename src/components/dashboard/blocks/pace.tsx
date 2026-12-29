import { useCallback, useLayoutEffect, useRef } from "react";
import {
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  Tooltip as ChartTooltip,
  CartesianGrid,
  ReferenceDot,
  useOffset,
  usePlotArea,
} from "recharts";
import { MoreHorizontal } from "lucide-react";
import { ChartContainer } from "../../ChartContainer";
import { ChartTooltipCard, TooltipFacts, type TooltipFact } from "../../TooltipFacts";
import { DeviationPill } from "../../DeviationPill";
import { CategoryDot } from "../../CategoryDot";
import { SectionEmpty } from "../../SectionEmpty";
import { deviation } from "../../../lib/diffMode";
import { useDisplayStore } from "../../../store/useDisplayStore";
import { fitAmount } from "../../../lib/fitAmounts";
import { dayAndMonth } from "../../../lib/dayLabel";
import { pluralRu } from "../../../lib/plural";
import {
  chartAxisStroke,
  chartColor,
  chartGridStroke,
  chartTooltipProps,
  formatMoney,
  formatNum,
  stripAmountMarks,
} from "../../../lib/format";
import type { TrackKind } from "../../../lib/compareTrack";
import { paceScale, type PaceCategory, type PacePoint, type SpendingPace } from "../../../lib/spendingPace";

/**
 * «Темп трат» — расходы месяца нарастающим итогом рядом с прошлым месяцем.
 *
 * Два вида одного ответа. «Со статьями» — как «Расходы» в Дзен-мани: число,
 * небольшая линия и крупнейшие статьи, у каждой — насколько она разошлась с
 * теми же днями прошлого месяца. «График» — линия во весь виджет и третья
 * линия, среднее за последние месяцы: по ней видно, обычный ли это месяц.
 */

export interface PaceLabels {
  /** «Ноябрь» — месяц виджета. */
  month: string;
  /** «Октябрь» — прошлый месяц. */
  prev: string;
  /** «октябре» — он же в предложном падеже. */
  prevIn: string;
}

function avgLabel(months: number): string {
  return `Среднее за ${months} ${pluralRu(months, ["месяц", "месяца", "месяцев"])}`;
}

/** В узкой карточке подсказка занимает почти всю ширину. Ставим её над
 * линиями, а после прокрутки под шапку — под графиком. */
function trackPaceTip(el: HTMLDivElement | null, narrow = false) {
  const chart = el?.closest(".recharts-wrapper");
  if (!el || !chart) return;
  const mini = !!chart.closest(".pace-mini-chart");
  const place = () => {
    const { top, bottom } = chart.getBoundingClientRect();
    const header = parseFloat(document.documentElement.style.getPropertyValue("--app-header-h")) || 0;
    const minY = header + 4;
    // При фокусе с клавиатуры нет mouseleave. Не оставляем подсказку
    // над другими карточками, когда сам график уже ушёл за край окна.
    el.hidden = bottom <= minY || top >= window.innerHeight;
    if (el.hidden || !narrow) return;
    const maxY = window.innerHeight - el.offsetHeight - 4;
    const above = top - el.offsetHeight;
    // У мини-графика сверху заголовок и сумма. По возможности оставляем их видимыми.
    const below = mini && bottom <= maxY;
    const y = !below && above >= minY ? above : Math.max(minY, Math.min(bottom, maxY));
    el.style.translate = `0 ${y - top}px`;
  };
  place();
  const observer = new ResizeObserver(place);
  observer.observe(chart);
  observer.observe(el);
  window.addEventListener("scroll", place, true);
  window.addEventListener("resize", place);
  return () => {
    observer.disconnect();
    window.removeEventListener("scroll", place, true);
    window.removeEventListener("resize", place);
    el.hidden = false;
    el.style.removeProperty("translate");
  };
}

function placeNarrowTip(el: HTMLDivElement | null) {
  return trackPaceTip(el, true);
}

function PaceTip({
  active,
  payload,
  base,
  labels,
  avgMonths,
  narrow,
  kind,
}: {
  kind: TrackKind;
  narrow: boolean;
  active?: boolean;
  payload?: { payload?: PacePoint }[];
  base: string;
  labels: PaceLabels;
  /** 0 — строки среднего в подсказке нет. */
  avgMonths: number;
}) {
  const digits = useDisplayStore((s) => s.fractionDigits);
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  const facts: TooltipFact[] = [];
  if (p.now != null)
    facts.push({ label: labels.month, value: formatMoney(p.now, base), swatch: kind === "income" ? "bg-income" : "bg-expense", strong: true });
  if (p.prev != null)
    facts.push({ label: labels.prev, value: formatMoney(p.prev, base), swatch: "bg-muted opacity-70" });
  if (p.avg != null && avgMonths > 0 && (avgMonths > 1 || (p.prev == null && p.now != null)))
    facts.push({ label: avgLabel(avgMonths), value: formatMoney(p.avg, base), swatch: "bg-muted opacity-40" });
  if (avgMonths > 0 && p.now != null && p.avg != null) {
    const { diff } = deviation(p.now, p.avg, digits, avgMonths);
    facts.push({ label: "Отклонение", value: formatMoney(diff, base, { signed: true }) });
  }
  if (!facts.length) return null;
  return (
    <div ref={narrow ? placeNarrowTip : trackPaceTip} role="status" aria-live="polite" aria-atomic="true">
      <ChartTooltipCard>
        <TooltipFacts
          title={p.date ? dayAndMonth(p.date) : `${formatNum(p.day)}-й день`}
          facts={facts}
          wrapLabels={narrow}
        />
      </ChartTooltipCard>
    </div>
  );
}

/** На узкой плитке используем и место слева от оси Y, иначе правая часть суммы за экраном. */
function PaceTooltip({ base, labels, kind, avgMonths, compact }: {
  compact: boolean;
  base: string;
  labels: PaceLabels;
  kind: TrackKind;
  avgMonths: number;
}) {
  const plot = usePlotArea();
  const narrow = !!plot && plot.width < 310;
  return (
    <ChartTooltip
      cursor={chartTooltipProps.cursor}
      isAnimationActive={chartTooltipProps.isAnimationActive}
      position={narrow ? { x: 0, y: 0 } : undefined}
      wrapperStyle={narrow ? {
        ...chartTooltipProps.wrapperStyle,
        width: "max-content",
        // Мини-график стоит справа от суммы и бывает шириной всего 96 px.
        // Подсказке доступна вся ширина контейнера .pace-with-categories.
        maxWidth: compact ? "100cqw" : "100%",
        left: compact ? "100%" : "50%",
        translate: compact ? "-100% 0" : "-50% 0",
      } : chartTooltipProps.wrapperStyle}
      content={<PaceTip base={base} labels={labels} kind={kind} narrow={narrow} avgMonths={avgMonths} />}
    />
  );
}

// Recharts уже сменил день. Не даём стрелкам заодно сменить раздел в TopNav.
function keepChartFocus(e: React.KeyboardEvent) {
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") e.stopPropagation();
}

// Ширина оси Y зависит от сумм и шрифта. Разность полей сдвигает центр
// каждой строки легенды к середине сетки, не занимая место справа.
function PaceLegendAlignment({ onInset }: { onInset: (px: number) => void }) {
  const offset = useOffset();
  const inset = offset ? Math.max(0, offset.left - offset.right) : 0;
  useLayoutEffect(() => onInset(inset), [onInset, inset]);
  return null;
}

function PaceChart({
  pace,
  base,
  labels,
  compact,
  onLegendInset,
  name,
  kind = "expense",
}: {
  name?: string;
  kind?: TrackKind;
  pace: SpendingPace;
  base: string;
  labels: PaceLabels;
  /** Без осей и без среднего: маленькая линия рядом с числом. */
  compact: boolean;
  onLegendInset?: (px: number) => void;
}) {
  const color = chartColor[kind];
  const muted = chartColor.muted;
  const showAvg = !compact && pace.avgMonths > 1;
  const { min, max, ticks } = paceScale(pace.points, showAvg);
  // При малом разбросе «1,2 млн» может повториться на каждом делении.
  let digits = ticks.some(v => v !== 0 && Math.abs(v) < 0.1) ? 2 : 1;
  const tickLabel = (v: number) => formatNum(v, { compact: true, fractionDigits: digits });
  // Сравниваем видимый текст без меток скрытия сумм. Для шага в копейку
  // при единице «трлн» нужно до 12 + 2 знаков после запятой.
  while (!compact && digits < 14 && new Set(ticks.map(v => stripAmountMarks(tickLabel(v)))).size < ticks.length) digits++;
  const last = pace.nowDays > 0 ? pace.points[pace.nowDays - 1] : null;
  return (
    <ChartContainer>
      <ComposedChart
        aria-label={`${name ? name + ". " : ""}${kind === "income" ? "Доходы" : "Расходы"} по дням, ${labels.month}`}
        data={pace.points}
        margin={compact ? { top: 8, right: 8, bottom: 4, left: 4 } : { top: 10, right: 10, bottom: 0, left: 6 }}
      >
        {!compact && <CartesianGrid strokeDasharray="3 3" stroke={chartGridStroke} vertical={false} />}
        <XAxis
          dataKey="day"
          hide={compact}
          stroke={chartAxisStroke}
          fontSize={11}
          tickLine={false}
          minTickGap={18}
          tickFormatter={(v) => {
            const p = pace.points[Number(v) - 1];
            return p?.date ? String(Number(p.date.slice(8))) : String(v);
          }}
        />
        <YAxis
          hide={compact}
          stroke={chartAxisStroke}
          fontSize={11}
          tickLine={false}
          width={compact ? 0 : "auto"}
          domain={[min, max]}
          ticks={ticks}
          tickFormatter={tickLabel}
        />
        <PaceTooltip compact={compact} base={base} labels={labels} kind={kind} avgMonths={compact ? 0 : pace.avgMonths} />
        {onLegendInset && <PaceLegendAlignment onInset={onLegendInset} />}
        {showAvg && (
          <Line
            type="monotone"
            dataKey="avg"
            stroke={muted}
            strokeWidth={1.5}
            strokeDasharray="4 3"
            strokeOpacity={0.6}
            dot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        )}
        <Line
          type="monotone"
          dataKey="prev"
          stroke={muted}
          strokeWidth={2}
          strokeOpacity={0.55}
          dot={false}
          connectNulls={false}
          isAnimationActive={false}
        />
        <Line
          type="monotone"
          dataKey="now"
          stroke={color}
          strokeWidth={2.5}
          dot={false}
          connectNulls={false}
          isAnimationActive={false}
        />
        {last?.now != null && (
          <ReferenceDot
            x={last.day}
            y={last.now}
            r={4.5}
            fill={color}
            stroke="rgb(var(--c-panel))"
            strokeWidth={2}
          />
        )}
      </ComposedChart>
    </ChartContainer>
  );
}

/** Число, отклонение и с чем сравнили. */
function PaceHead({
  pace,
  base,
  labels,
}: {
  pace: SpendingPace;
  base: string;
  labels: PaceLabels;
}) {
  const digits = useDisplayStore((s) => s.fractionDigits);
  const last = pace.nowDays > 0 ? pace.points[pace.nowDays - 1] : null;
  const sameDay = pace.running ? " к этому дню"
    : pace.prevTotal !== pace.prevAt ? ` за ${pace.nowDays} ${pluralRu(pace.nowDays, ["день", "дня", "дней"])}` : "";
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-[0.08em] text-muted">
        {pace.running && last?.date
          ? `Потрачено к ${dayAndMonth(last.date)}`
          : `Потрачено за ${labels.month.toLowerCase()}`}
      </div>
      <div
        className="mt-1 text-[28px] font-bold tracking-[-0.03em] tabular-nums leading-[1.1] whitespace-nowrap"
        ref={fitAmount}
        data-testid="pace-total"
      >
        {formatMoney(pace.nowAt, base)}
      </div>
      <div className="mt-1.5 text-[13px] text-muted tabular-nums">
        {pace.prevAt == null ? (
          "Сравнить пока не с чем"
        ) : (
          <>
            <DeviationPill
              moneyDigits={digits}
              current={pace.nowAt}
              baseline={pace.prevAt}
              base={base}
              mode="both"
              kind="expense"
              upTitle={`Больше, чем в ${labels.prevIn}${sameDay}`}
              downTitle={`Меньше, чем в ${labels.prevIn}${sameDay}`}
            />
            <div className="mt-1.5 text-[12px]">
              В {labels.prevIn}
              {sameDay} — {formatMoney(pace.prevAt, base)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function LegendMark({ dashed, color, opacity }: { dashed?: boolean; color: string; opacity?: number }) {
  return (
    <span
      className={`inline-block w-3.5 border-t-2 ${dashed ? "border-dashed" : ""}`}
      style={{ borderColor: color, opacity }}
      aria-hidden="true"
    />
  );
}

/** График с осями и легендой для общего темпа и виджетов наблюдения. */
export function PacePlot({
  pace, base, labels, name, kind = "expense",
}: {
  pace: SpendingPace;
  base: string;
  labels: PaceLabels;
  name?: string;
  kind?: TrackKind;
}) {
  // Отступ меняет только легенду. Повторный рендер самого графика во время
  // измерения автоматической ширины YAxis запускает новый замер оси.
  const legend = useRef<HTMLDivElement>(null);
  const setLegendInset = useCallback((px: number) => {
    if (legend.current) legend.current.style.paddingLeft = `${px}px`;
  }, []);
  return (
    <>
      <div
        className={`flex-1 min-h-[160px] ${name ? "lg:min-h-[120px]" : ""}`}
        onKeyDown={keepChartFocus}
      >
        <PaceChart name={name} pace={pace} base={base} labels={labels} kind={kind} compact={false} onLegendInset={setLegendInset} />
      </div>
      <div
        ref={legend}
        data-testid="pace-legend"
        className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[12px] text-muted"
      >
        <span className="flex items-center gap-1.5">
          <LegendMark color={chartColor[kind]} />
          {labels.month}
        </span>
        {pace.prevAt != null && (
          <span className="flex items-center gap-1.5">
            <LegendMark color={chartColor.muted} opacity={0.55} />
            {labels.prev}
          </span>
        )}
        {pace.avgMonths > 1 && (
          <span className="flex items-center gap-1.5">
            <LegendMark color={chartColor.muted} opacity={0.6} dashed />
            {avgLabel(pace.avgMonths)}
          </span>
        )}
      </div>
    </>
  );
}

export function PaceBlock({
  pace,
  categories,
  base,
  labels,
  view,
  onCategory,
}: {
  pace: SpendingPace;
  categories: PaceCategory[];
  base: string;
  labels: PaceLabels;
  /** «categories» — число, линия и статьи; «chart» — линия во весь виджет. */
  view: "categories" | "chart";
  onCategory: (name: string) => void;
}) {
  const digits = useDisplayStore((s) => s.fractionDigits);
  if (pace.nowDays === 0) {
    return <SectionEmpty variant="compact">Месяц ещё не начался</SectionEmpty>;
  }

  if (view === "chart") {
    return (
      <div className="flex-1 min-h-0 flex flex-col gap-3" data-testid="pace-block">
        <PaceHead pace={pace} base={base} labels={labels} />
        <PacePlot pace={pace} base={base} labels={labels} />
      </div>
    );
  }

  return (
    <div className="pace-with-categories flex-1 min-h-0 flex flex-col gap-3" data-testid="pace-block">
      <div className="pace-categories-head flex items-stretch gap-3">
        <PaceHead pace={pace} base={base} labels={labels} />
        <div className="pace-mini-chart flex-1 min-w-[96px] min-h-[96px]" onKeyDown={keepChartFocus}>
          <PaceChart pace={pace} base={base} labels={labels} compact />
        </div>
      </div>
      {categories.length === 0 ? (
        <SectionEmpty variant="compact">Расходов пока не было</SectionEmpty>
      ) : (
        <div className="scroll-soft flex flex-col flex-1 min-h-0 -mx-2 px-2" data-testid="pace-categories">
          {categories.map((c) => {
            const body = (
              <>
                {c.rest ? (
                  <span className="w-7 h-7 shrink-0 rounded-full bg-panel2 text-muted grid place-items-center">
                    <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                  </span>
                ) : (
                  <CategoryDot category={c.name} size="w-7 h-7" />
                )}
                <span className={`flex-1 min-w-[5rem] truncate text-[15px] ${c.rest ? "text-muted" : "group-hover:text-accent"}`}>
                  {c.name}
                </span>
                <span className="ml-auto max-w-full flex flex-col items-end gap-1">
                  <span className="font-mono tabular-nums text-[14px] font-medium">
                    {formatMoney(c.now, base)}
                  </span>
                  {c.prev != null && (
                    <span className="text-[13px]">
                      <DeviationPill
                        current={c.now}
                        moneyDigits={digits}
                        baseline={c.prev}
                        base={base}
                        mode="both"
                        kind="expense"
                        upTitle={`Больше, чем в ${labels.prevIn}${pace.running ? " к этому дню" : ""}`}
                        downTitle={`Меньше, чем в ${labels.prevIn}${pace.running ? " к этому дню" : ""}`}
                      />
                    </span>
                  )}
                </span>
              </>
            );
            const row = "w-full shrink-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 py-1.5 px-2 rounded-lg text-left";
            return c.rest ? (
              <div key="__rest" className={row}>
                {body}
              </div>
            ) : (
              <button
                key={c.name}
                type="button"
                onClick={() => onCategory(c.name)}
                className={`${row} group transition-colors duration-200 hover:bg-panel2/70 active:bg-panel2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40`}
              >
                {body}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
