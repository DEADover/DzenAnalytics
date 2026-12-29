/**
 * Печатная вёрстка годовой формы бюджета (issue #164).
 *
 * Все листы — книжный A4. На первом развороте раздела две таблицы рядом
 * (колонками): «План — с начала года» и «Факт — с начала года». Дальше —
 * «Отклонение от плана» и «Рост к прошлому году» тоже двумя колонками.
 */

import { Fragment, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  paginateGroups,
  printBars,
  rowsPerPage,
  SHEET_PORTRAIT,
  type PrintBar,
} from "../lib/budgetPrint";
import { formatMoney, formatPct } from "../lib/format";
import { tagLabel } from "../lib/operationTags";
import { pluralRu } from "../lib/plural";
import type { BudgetYearForm, YearFormRow } from "../lib/budgetYearForm";
import { useTagModeStore } from "../store/useTagModeStore";

const C_GOOD = "#16A34A";
const C_BAD = "#DC2626";
const C_TRANSFER = "#0891B2";

const HATCH =
  "repeating-linear-gradient(-45deg, rgba(255,255,255,0.55) 0, rgba(255,255,255,0.55) 1px, transparent 1px, transparent 3px)";

/** Предел шкалы роста: ±100 %. */
const PCT_CAP = 1;

/**
 * Сколько строк таблицы влезает на книжный лист при двух колонках.
 *
 * Геометрия ближе к одной «диаграмме» на всю высоту: шапка + две таблицы
 * рядом. Чуть консервативнее rowsPerPage(1), чтобы итог и подписи не
 * упирались в край при съёмке.
 */
function tableRowsPerPage(): number {
  return Math.max(8, rowsPerPage(1, SHEET_PORTRAIT) - 2);
}

interface Props {
  form: BudgetYearForm;
  base: string;
}

function money(v: number, base: string): string {
  return formatMoney(v, base);
}

function MoneyTable({
  title,
  rowTitle,
  rows,
  pick,
  base,
  tone,
}: {
  title: string;
  rowTitle: string;
  rows: YearFormRow[];
  pick: (r: YearFormRow) => number;
  base: string;
  tone: "plan" | "fact";
}) {
  return (
    <table className={`print-year-table print-year-table-${tone}`}>
      <thead>
        <tr>
          <th>{rowTitle}</th>
          <th>{title}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const sub = r.subcategory !== null;
          return (
            <tr key={`${r.kind}-${r.category}-${r.subcategory ?? ""}`} className={sub ? "print-year-sub" : undefined}>
              <td title={r.label}>{sub ? r.subcategory : r.category}</td>
              <td>{money(pick(r), base)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function BarColumn({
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
  rows: YearFormRow[];
  color: string;
  base: string;
  percent?: boolean;
  bySign?: boolean;
  invertSign?: boolean;
}) {
  const centered = bars.some((b) => b.negative);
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

export function BudgetYearFormPrint({ form, base }: Props) {
  const tagMode = useTagModeStore((s) => s.mode);
  const tagNote =
    form.tags.length === 0
      ? "Все теги"
      : form.tags.length === 1
        ? tagLabel(form.tags[0]!, tagMode)
        : `${form.tags.length} ${pluralRu(form.tags.length, ["тег", "тега", "тегов"])}`;

  return createPortal(
    <div className="print-root print-year-form-root" aria-hidden="true">
      {form.sections.flatMap((section) => {
        const pages: ReactNode[] = [];
        const transfer = section.key.startsWith("transfer-");
        const rowTitle = transfer ? (section.kind === "expense" ? "Куда" : "Откуда") : "Статья";
        const tableChunks = paginateGroups(
          section.rows,
          tableRowsPerPage(),
          (r) => r.subcategory !== null
        );

        tableChunks.forEach((rows, chunkIndex) => {
          pages.push(
            <section
              className="print-page print-portrait"
              key={`${section.key}-tables-${chunkIndex}`}
            >
              <header className="print-head print-head-slim">
                <h2>
                  {section.title} · план и факт с начала года
                  {tableChunks.length > 1
                    ? ` · ${chunkIndex + 1} из ${tableChunks.length}`
                    : ""}
                </h2>
                <p>
                  {form.year} · {tagNote}
                  {form.hideZeros ? " · без нулевых строк" : ""}
                </p>
              </header>
              <div className="print-year-pair">
                <MoneyTable
                  title="План"
                  rowTitle={rowTitle}
                  rows={rows}
                  pick={(r) => r.planYtd}
                  base={base}
                  tone="plan"
                />
                <MoneyTable
                  title="Факт"
                  rowTitle={rowTitle}
                  rows={rows}
                  pick={(r) => r.factYtd}
                  base={base}
                  tone="fact"
                />
              </div>
              {chunkIndex === tableChunks.length - 1 && (
                <dl className="print-year-totals">
                  <div>
                    <dt>Итого план</dt>
                    <dd>{money(section.totals.planYtd, base)}</dd>
                  </div>
                  <div>
                    <dt>Итого факт</dt>
                    <dd>{money(section.totals.factYtd, base)}</dd>
                  </div>
                  <div>
                    <dt>Отклонение</dt>
                    <dd>{money(section.totals.variance, base)}</dd>
                  </div>
                </dl>
              )}
            </section>
          );
        });

        const chartChunks = paginateGroups(
          section.rows,
          rowsPerPage(1, SHEET_PORTRAIT),
          (r) => r.subcategory !== null
        );

        chartChunks.forEach((rows, chunkIndex) => {
          const varianceBars = printBars(rows.map((r) => ({ label: r.label, value: r.variance })));
          const growthBars = printBars(
            rows.map((r) => ({ label: r.label, value: r.growth })),
            { cap: PCT_CAP }
          );
          pages.push(
            <section
              className="print-page print-portrait"
              key={`${section.key}-charts-${chunkIndex}`}
            >
              <header className="print-head print-head-slim">
                <h2>
                  {section.title} · отклонение и рост
                  {chartChunks.length > 1
                    ? ` · ${chunkIndex + 1} из ${chartChunks.length}`
                    : ""}
                </h2>
                <p>
                  {form.year} · сравнение с {form.year - 1}
                </p>
              </header>
              <div className="print-year-charts">
                <BarColumn
                  title="Отклонение от плана — с начала года"
                  bars={varianceBars}
                  rows={rows}
                  color={transfer ? C_TRANSFER : C_GOOD}
                  base={base}
                  bySign={!transfer}
                  invertSign={false}
                />
                <BarColumn
                  title="Рост к прошлому году"
                  bars={growthBars}
                  rows={rows}
                  color={transfer ? C_TRANSFER : C_BAD}
                  base={base}
                  percent
                  bySign={!transfer}
                  invertSign={section.key === "expense"}
                />
              </div>
            </section>
          );
        });

        return pages;
      })}
    </div>,
    document.body
  );
}
