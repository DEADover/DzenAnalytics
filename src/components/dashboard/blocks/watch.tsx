import { useDisplayStore } from "../../../store/useDisplayStore";
import { DeviationPill } from "../../DeviationPill";
import { Tooltip } from "../../Tooltip";
import { SectionEmpty } from "../../SectionEmpty";
import { KindSwitcher } from "../../KindSwitcher";
import { PacePlot, type PaceLabels } from "./pace";
import { fitAmount } from "../../../lib/fitAmounts";
import { dayAndMonth } from "../../../lib/dayLabel";
import { formatMoney, formatNum, monthTitle } from "../../../lib/format";
import { MONTHS, MONTHS_SHORT } from "../../../lib/months";
import { pluralRu } from "../../../lib/plural";
import type { CategoryWatch, WatchKind } from "../../../lib/categoryWatch";

/**
 * Части виджетов наблюдения — за категорией и за тегом: число с отклонением от
 * обычного и столбики по месяцам. Общие, чтобы два виджета не разошлись в
 * подписях и правилах сравнения.
 */

const monthName = (ym: string) => MONTHS[Number(ym.slice(5, 7)) - 1] ?? "";
const monthShort = (ym: string) => MONTHS_SHORT[Number(ym.slice(5, 7)) - 1] ?? "";

const FILL: Record<WatchKind, { now: string; past: string }> = {
  expense: { now: "bg-expense", past: "bg-expense/25" },
  income: { now: "bg-income", past: "bg-income/25" },
};

/** Число месяца, отклонение от обычного и чем это «обычное» является. */
export function WatchHead({
  watch,
  kind,
  ym,
  today,
  base,
  onOpen,
  label,
}: {
  watch: CategoryWatch;
  kind: WatchKind;
  ym: string;
  today: string;
  base: string;
  onOpen: () => void;
  /**
   * Своя подпись над числом — «Расходы», «Доходы». Тогда блок компактный: так
   * стоят рядом две стороны одного тега. Без неё — «Потрачено к 15 октября».
   */
  label?: string;
}) {
  const digits = useDisplayStore((s) => s.fractionDigits);
  const days = watch.pace.nowDays;
  const sameDay = watch.running ? " к этому дню" : ` за ${days} ${pluralRu(days, ["день", "дня", "дней"])}`;
  const verb = kind === "income" ? "Получено" : "Потрачено";
  // В узкой колонке (две стороны тега рядом) «к этому дню» не помещается и
  // обрезало сумму; что сравнение на тот же день, говорит подсказка пилюли.
  const usual =
    watch.avgAt !== null
      ? `Обычно${label ? "" : sameDay} — ${formatMoney(watch.avgAt, base)}`
      : "Сравнить пока не с чем";
  const count =
    watch.count === 0
      ? "Операций нет"
      : `${formatNum(watch.count)} ${pluralRu(watch.count, ["операция", "операции", "операций"])}`;
  return (
    <button
      type="button"
      onClick={onOpen}
      data-watch-head={kind}
      className="min-w-0 text-left rounded-lg -mx-2 px-2 py-1 transition-colors duration-200 hover:bg-panel2/70 active:bg-panel2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
    >
      <div className="text-[11px] uppercase tracking-[0.08em] text-muted truncate">
        {label ??
          (watch.running
            ? `${verb} к ${dayAndMonth(today)}`
            : `${verb} за ${monthName(ym).toLowerCase()}`)}
      </div>
      <div className="mt-1 flex items-center gap-2.5 flex-wrap">
        <span
          ref={fitAmount}
          className={`max-w-full font-bold tracking-[-0.03em] tabular-nums leading-[1.1] whitespace-nowrap ${
            label ? "text-[22px]" : "text-[28px]"
          } ${label ? (kind === "income" ? "text-income" : "text-expense") : ""}`}
          data-testid="watch-total"
        >
          {formatMoney(watch.nowAt, base)}
        </span>
        {watch.avgAt !== null && (
          <span className="text-[13px]">
            <DeviationPill
              moneyDigits={digits}
              averageMonths={watch.avgMonths}
              current={watch.nowAt}
              baseline={watch.avgAt}
              base={base}
              mode={label ? "pct" : "both"}
              kind={kind}
              upTitle={`Больше, чем обычно${sameDay}`}
              downTitle={`Меньше, чем обычно${sameDay}`}
            />
          </span>
        )}
      </div>
      <div className="mt-1.5 text-[12px] text-muted tabular-nums">
        {label ? (
          <>
            <span className="block truncate">{usual}</span>
            <span className="block truncate">{count}</span>
          </>
        ) : (
          `${usual} · ${count}`
        )}
      </div>
    </button>
  );
}

/** По дням сравниваем одну сторону за раз, чтобы не накладывать шесть линий. */
export function WatchDaily({
  watch, kind, ym, today, base, onOpen, labels, name, onKind,
}: {
  watch: CategoryWatch;
  kind: WatchKind;
  ym: string;
  today: string;
  base: string;
  onOpen: () => void;
  labels: PaceLabels;
  name: string;
  onKind?: (kind: WatchKind) => void;
}) {
  if (!watch.pace.nowDays) return <SectionEmpty variant="compact">Месяц ещё не начался</SectionEmpty>;
  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3" data-testid="watch-daily" data-kind={kind}>
      {onKind && <div className="flex"><KindSwitcher kind={kind} onChange={onKind} /></div>}
      <WatchHead watch={watch} kind={kind} ym={ym} today={today} base={base} onOpen={onOpen} />
      <PacePlot name={name} pace={watch.pace} kind={kind} base={base} labels={labels} />
    </div>
  );
}

/**
 * Столбики по месяцам. Одна сторона — столбик на месяц; две (тег с расходами
 * и доходами) — пара столбиков рядом. Месяц виджета залит цветом стороны,
 * прошлые — им же, но бледнее.
 */
export function WatchBars({
  series,
  base,
  onOpen,
}: {
  series: { kind: WatchKind; watch: CategoryWatch }[];
  base: string;
  onOpen: (ym: string) => void;
}) {
  const months = series[0]?.watch.bars ?? [];
  // При избытке возвратов расход уходит ниже общей нулевой линии.
  const totals = series.flatMap(s => s.watch.bars.map(b => b.total));
  const top = Math.max(0, ...totals);
  const bottom = Math.min(0, ...totals);
  const range = top - bottom || 1;
  const zero = `${(-bottom / range) * 100}%`;
  return (
    <div className="flex-1 min-h-[96px] flex items-end gap-2" data-testid="watch-bars">
      {months.map((m, i) => (
        <Tooltip
          key={m.ym}
          data
          content={
            <div className="space-y-0.5">
              <div className="font-medium">{monthTitle(m.ym)}</div>
              {series.map((s) => (
                <div key={s.kind} className="tabular-nums">
                  {series.length > 1 && (s.kind === "income" ? "Доходы: " : "Расходы: ")}
                  {formatMoney(s.watch.bars[i]?.total ?? 0, base)}
                </div>
              ))}
            </div>
          }
        >
          <button
            type="button"
            onClick={() => onOpen(m.ym)}
            aria-label={`${monthTitle(m.ym)}: ${series
              .map((s) => formatMoney(s.watch.bars[i]?.total ?? 0, base))
              .join(" и ")}`}
            className="group flex-1 min-w-0 h-full flex flex-col justify-end items-stretch gap-1.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <span className="relative flex-1 min-h-0 flex items-end gap-0.5">
              {bottom < 0 && (
                <span aria-hidden="true" className="absolute -inset-x-1 h-px bg-muted/50" style={{ bottom: zero }} />
              )}
              {series.map((s) => {
                const total = s.watch.bars[i]?.total ?? 0;
                return (
                  <span
                    key={s.kind}
                    data-watch-bar={s.kind}
                    className={`relative block flex-1 rounded-md transition-opacity duration-200 group-hover:opacity-80 ${
                      m.current ? FILL[s.kind].now : FILL[s.kind].past
                    }`}
                    style={{
                      height: total === 0 && bottom < 0 ? 0 : `max(3px, ${(Math.abs(total) / range) * 100}%)`,
                      bottom: zero,
                      translate: total < 0 ? "0 100%" : undefined,
                    }}
                  />
                );
              })}
            </span>
            <span className={`text-[11px] text-center ${m.current ? "text-text font-medium" : "text-muted"}`}>
              {monthShort(m.ym)}
            </span>
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
