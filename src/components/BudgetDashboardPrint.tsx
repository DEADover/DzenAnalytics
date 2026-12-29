import { Fragment, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  atMonth,
  achievement,
  growth,
  prevMonth,
  ytd,
  type BudgetDashboard,
  type DashboardRow,
  type DashboardSection,
} from "../lib/budgetDashboard";
import {
  PCT_CAP,
  dashboardPrintSpreads,
  pickPrintMeasure,
  spreadPages,
  type BudgetPdfForm,
  type PrintColumnSpec,
} from "../lib/budgetDashboardPrint";
import {
  donutSlices,
  hasNegative,
  printBars,
  type PrintBar,
} from "../lib/budgetPrint";
import { formatMoney, formatPct, monthLabelFull } from "../lib/format";
import { MONTHS } from "../lib/months";

/**
 * Печатный дашборд бюджета — то, что уходит в PDF «Годового отчёта».
 *
 * Issue #165: план и факт — две колонки рядом с ОДНИМ набором строк на
 * странице; YTD — факт|план, отклонение отдельно; рост к месяцу и к году —
 * разными формами (`pdfForm`).
 */

const C_FACT = "#0891B2";
const C_PLAN = "#F59E0B";
const C_GOOD = "#16A34A";
const C_BAD = "#DC2626";
const C_REST = "#E5E7EB";

const HATCH =
  "repeating-linear-gradient(-45deg, rgba(255,255,255,0.55) 0, rgba(255,255,255,0.55) 1px, transparent 1px, transparent 3px)";

interface Props {
  dashboard: BudgetDashboard;
  base: string;
  /** Какую форму листов собрать. По умолчанию обе (#165). */
  pdfForm?: BudgetPdfForm;
  /** «Статьи без операций = Скрывать» — как на экране (#167). */
  hideEmpty?: boolean;
}

function money(v: number | null, base: string): string {
  return v === null ? "—" : formatMoney(v, base);
}

function halfSum(values: number[], from: number): number {
  let sum = 0;
  for (let i = from; i < from + 6; i++) sum += values[i] ?? 0;
  return sum;
}

function diffClass(income: number[], expense: number[], idx: number): string | undefined {
  return (income[idx] ?? 0) - (expense[idx] ?? 0) < 0 ? "print-months-minus" : undefined;
}

function columnColor(c: PrintColumnSpec): string {
  if (c.measure.startsWith("plan")) return C_PLAN;
  if (c.measure.startsWith("fact")) return C_FACT;
  if (c.measure === "variance-ytd") return C_GOOD;
  return C_BAD;
}

function BarChart({
  title,
  bars,
  rows,
  color,
  base,
  percent = false,
  bySign = false,
  invertSign = false,
}: {
  title: string;
  bars: PrintBar[];
  rows: DashboardRow[];
  color: string;
  base: string;
  percent?: boolean;
  bySign?: boolean;
  invertSign?: boolean;
}) {
  const centered = hasNegative(bars);
  return (
    <div className="print-chart">
      <div className="print-chart-title">{title}</div>
      <div className="print-bars">
        {bars.map((b, i) => {
          const row = rows[i];
          const sub = row?.subcategory ?? null;
          const parentHere =
            !!sub &&
            rows.slice(0, i).some((r) => r.category === row.category && r.subcategory === null);
          const more =
            !!sub && !!rows[i + 1]?.subcategory && rows[i + 1]?.category === row.category;
          const bad = invertSign ? !b.negative : b.negative;
          const tone = bySign ? (bad ? C_BAD : C_GOOD) : color;
          const width = `${(b.ratio * (centered ? 50 : 100)).toFixed(2)}%`;
          return (
            <Fragment key={`${b.label}-${i}`}>
              {sub && parentHere ? (
                <div className="print-bar-label print-bar-sub" title={b.label}>
                  <span className={`print-bar-elbow-v${more ? " print-bar-elbow-more" : ""}`} />
                  <span className="print-bar-elbow-h" />
                  <span className="print-bar-name">{sub}</span>
                </div>
              ) : (
                <div className="print-bar-label" title={b.label}>
                  {b.label}
                </div>
              )}
              <div className={`print-bar-track${centered ? " print-bar-centered" : ""}`}>
                <div
                  className="print-bar-fill"
                  style={{
                    width,
                    background: b.clamped ? `${HATCH}, ${tone}` : tone,
                    ...(centered
                      ? b.negative
                        ? { right: "50%" }
                        : { left: "50%" }
                      : { left: 0 }),
                  }}
                />
              </div>
              <div className="print-bar-value">
                {b.value === null
                  ? "—"
                  : percent
                    ? formatPct(b.value)
                    : money(b.value, base)}
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function Donut({
  title,
  fact,
  plan,
  base,
}: {
  title: string;
  fact: number;
  plan: number;
  base: string;
}) {
  const slices = donutSlices(fact, plan, { used: C_FACT, over: C_BAD, rest: C_REST });
  const done = achievement(fact, plan);
  const R = 100 / (2 * Math.PI);
  return (
    <div className="print-donut">
      <div className="print-chart-title">{title}</div>
      <div className="print-donut-body">
        <svg viewBox="0 0 40 40" className="print-donut-svg" role="img" aria-label={title}>
          {slices.map((s, i) => (
            <circle
              key={i}
              cx="20"
              cy="20"
              r={R}
              fill="none"
              stroke={s.color}
              strokeWidth="5"
              strokeDasharray={`${(s.share * 100).toFixed(3)} ${(100 - s.share * 100).toFixed(3)}`}
              strokeDashoffset={(25 - s.offset * 100).toFixed(3)}
              transform="rotate(-90 20 20)"
            />
          ))}
          <text
            x="20"
            y="20"
            fontSize="6.5"
            fontWeight="700"
            fill="#111827"
            textAnchor="middle"
            dominantBaseline="central"
          >
            {done === null ? "—" : formatPct(done, 0)}
          </text>
        </svg>
        <dl className="print-donut-legend">
          <div>
            <dt>Факт</dt>
            <dd>{money(fact, base)}</dd>
          </div>
          <div>
            <dt>План</dt>
            <dd>{money(plan, base)}</dd>
          </div>
          <div>
            <dt>{plan - fact >= 0 ? "Осталось" : "Сверх плана"}</dt>
            <dd className={plan - fact >= 0 ? "print-up" : "print-down"}>
              {money(Math.abs(plan - fact), base)}
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

function Kpi({
  title,
  fact,
  plan,
  prev,
  base,
  tone,
  withTransfers,
  compareLabel = "к прошлому году",
}: {
  title: string;
  fact: number;
  plan: number | null;
  prev: number;
  base: string;
  tone: "expense" | "income" | "delta";
  withTransfers?: number;
  /** Подпись роста: «к прошлому месяцу» или «к прошлому году». */
  compareLabel?: string;
}) {
  const g = growth(fact, prev);
  const goodGrowth = g !== null && (tone === "expense" ? g < 0 : g >= 0);
  return (
    <div className={`print-kpi print-kpi-${tone}`}>
      <div className="print-kpi-title">{title}</div>
      <div className="print-kpi-value">{formatMoney(fact, base, { signed: tone === "delta" })}</div>
      {withTransfers !== undefined && withTransfers !== fact && (
        <div className="print-kpi-extra">{money(withTransfers, base)} включая переводы</div>
      )}
      <div className="print-kpi-meta">
        {plan !== null && <span>План {money(plan, base)}</span>}
        {g !== null && (
          <span className={goodGrowth ? "print-up" : "print-down"}>
            {g >= 0 ? "▲" : "▼"} {formatPct(Math.abs(g))} {compareLabel}
          </span>
        )}
      </div>
    </div>
  );
}

export function BudgetDashboardPrint({
  dashboard: d,
  base,
  pdfForm = "both",
  hideEmpty = false,
}: Props) {
  const m = d.monthIndex;
  const monthName = monthLabelFull(d.month).replace(/\s\d+ г\.$/, "");
  const e = d.expense;
  const i = d.income;

  const mFact = (t: typeof e) => atMonth(t.factByMonth, m);
  const mPlan = (t: typeof e) => atMonth(t.planByMonth, m);
  const yFact = (t: typeof e) => ytd(t.factByMonth, m);
  const yPlan = (t: typeof e) => ytd(t.planByMonth, m);

  const bars = (
    rows: DashboardRow[],
    pick: (r: DashboardRow) => number | null,
    percent = false
  ) =>
    printBars(
      rows.map((r) => ({ label: r.label, value: pick(r) })),
      percent ? { cap: PCT_CAP } : {}
    );

  const hasPlan = (section: DashboardSection) =>
    section.rows.some((r) => r.planByMonth.some((v) => v !== 0));

  const spreads = dashboardPrintSpreads(pdfForm);

  const sectionPages: ReactNode[] = [];
  for (const spread of spreads) {
    for (const section of d.sections) {
      const pages = spreadPages(section.rows, spread, m, hasPlan(section), hideEmpty);
      pages.forEach((page, chunkIndex) => {
        const layoutClass =
          page.columns.length >= 2 ? "print-year-charts" : "print-column";
        sectionPages.push(
          <section
            className="print-page print-portrait"
            key={`${spread.id}-${section.key}-${chunkIndex}`}
          >
            <header className="print-head print-head-slim">
              <h2>
                {section.title} · {spread.title.toLowerCase()}
                {pages.length > 1
                  ? ` · Страница ${chunkIndex + 1} из ${pages.length}`
                  : ""}
              </h2>
              <p>
                {monthName} {d.year}
                {spread.form === "year" ? ` · Сравнение с ${d.year - 1}` : ""}
              </p>
            </header>
            <div className={layoutClass}>
              {page.columns.map((c) => (
                <BarChart
                  key={c.measure}
                  title={c.title}
                  bars={bars(
                    page.rows,
                    (r) => pickPrintMeasure(c.measure, r, m),
                    !!c.percent
                  )}
                  rows={page.rows}
                  color={columnColor(c)}
                  base={base}
                  percent={c.percent}
                  bySign={!!c.bySign && section.key !== "transfer"}
                  // Отклонение уже со знаком «плюс = хорошо»; инверсия только у роста расходов.
                  invertSign={
                    section.key === "expense" &&
                    (c.measure === "growth-month" || c.measure === "growth-year")
                  }
                />
              ))}
            </div>
          </section>
        );
      });
    }
  }

  const showCover = true;

  return createPortal(
    <div className="print-root print-dashboard-root" aria-hidden="true">
      {showCover && (
        <section className="print-page">
          <header className="print-head print-cover">
            <div>
              <h1>Бюджет {d.year}</h1>
              <p className="print-cover-kind">
                {pdfForm === "month"
                  ? "Отчёт к прошлому месяцу"
                  : pdfForm === "year"
                    ? "Отчёт с начала года"
                    : "Годовой отчёт по статьям"}
              </p>
            </div>
            <dl className="print-cover-meta">
              <div>
                <dt>Месяц показателей</dt>
                <dd>
                  {monthName} {d.year}
                </dd>
              </div>
              {(pdfForm === "year" || pdfForm === "both") && (
                <div>
                  <dt>С начала года</dt>
                  <dd>Январь — {monthName.toLowerCase()}</dd>
                </div>
              )}
              <div>
                <dt>Сравнение</dt>
                <dd>{pdfForm === "month" ? "прошлый месяц" : d.year - 1}</dd>
              </div>
            </dl>
          </header>

          <div className="print-kpis">
            <Kpi
              title="Расходы за месяц"
              fact={mFact(e)}
              plan={mPlan(e)}
              prev={
                pdfForm === "month"
                  ? prevMonth(e.factByMonth, e.prevFactByMonth, m)
                  : atMonth(e.prevFactByMonth, m)
              }
              base={base}
              tone="expense"
              withTransfers={e.hasTransfers ? atMonth(e.factAllByMonth, m) : undefined}
              compareLabel={pdfForm === "month" ? "к прошлому месяцу" : "к прошлому году"}
            />
            <Kpi
              title="Расходы с начала года"
              fact={yFact(e)}
              plan={yPlan(e)}
              prev={ytd(e.prevFactByMonth, m)}
              base={base}
              tone="expense"
              withTransfers={e.hasTransfers ? ytd(e.factAllByMonth, m) : undefined}
            />
            <Kpi
              title="Доходы с начала года"
              fact={yFact(i)}
              plan={yPlan(i)}
              prev={ytd(i.prevFactByMonth, m)}
              base={base}
              tone="income"
              withTransfers={i.hasTransfers ? ytd(i.factAllByMonth, m) : undefined}
            />
            <Kpi
              title="Разница с начала года"
              fact={ytd(i.factAllByMonth, m) - ytd(e.factAllByMonth, m)}
              plan={ytd(i.planAllByMonth, m) - ytd(e.planAllByMonth, m)}
              prev={ytd(i.prevFactAllByMonth, m) - ytd(e.prevFactAllByMonth, m)}
              base={base}
              tone="delta"
            />
          </div>

          <div className="print-donuts">
            <Donut
              title={`Выполнение плана — ${monthName.toLowerCase()}`}
              fact={mFact(e)}
              plan={mPlan(e)}
              base={base}
            />
            <Donut
              title="Выполнение плана — с начала года"
              fact={yFact(e)}
              plan={yPlan(e)}
              base={base}
            />
          </div>

          <div className="print-months-pair">
            {[0, 6].map((from) => (
              <table className="print-months" key={from}>
                <thead>
                  <tr>
                    <th>{from === 0 ? "I полугодие" : "II полугодие"}</th>
                    <th>Расход</th>
                    <th>Доход</th>
                    <th>Разница</th>
                  </tr>
                </thead>
                <tbody>
                  {MONTHS.slice(from, from + 6).map((name, k) => {
                    const idx = from + k;
                    return (
                      <tr key={name}>
                        <td>{name}</td>
                        <td>{money(atMonth(e.factByMonth, idx), base)}</td>
                        <td>{money(atMonth(i.factByMonth, idx), base)}</td>
                        <td className={diffClass(i.factByMonth, e.factByMonth, idx)}>
                          {formatMoney(
                            atMonth(i.factByMonth, idx) - atMonth(e.factByMonth, idx),
                            base,
                            { signed: true }
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  <tr>
                    <td>Итого</td>
                    <td>{money(halfSum(e.factByMonth, from), base)}</td>
                    <td>{money(halfSum(i.factByMonth, from), base)}</td>
                    <td
                      className={
                        halfSum(i.factByMonth, from) - halfSum(e.factByMonth, from) < 0
                          ? "print-months-minus"
                          : undefined
                      }
                    >
                      {formatMoney(
                        halfSum(i.factByMonth, from) - halfSum(e.factByMonth, from),
                        base,
                        { signed: true }
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
            ))}
          </div>
        </section>
      )}

      {sectionPages}
    </div>,
    document.body
  );
}
