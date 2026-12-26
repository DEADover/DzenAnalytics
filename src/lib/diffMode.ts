/**
 * Как показывать разницу двух сумм в столбцах «Отклонение», «Изменение» и им
 * подобных: деньгами, процентом или деньгами с процентом в скобках.
 *
 * Один набор режимов на все такие столбцы продукта — переключатель в шапке
 * (`DiffModeToggle`) перебирает их по кругу, а выбранный запоминается для
 * каждой таблицы отдельно (`useDiffModeStore`).
 */

import { roundMoney } from "./money";

export type DiffMode = "money" | "pct" | "both";

export const DIFF_MODES: readonly DiffMode[] = ["money", "pct", "both"];

export const isDiffMode = (v: unknown): v is DiffMode =>
  typeof v === "string" && (DIFF_MODES as readonly string[]).includes(v);

/** Следующий режим по кругу: деньги → проценты → оба → деньги. */
export function nextDiffMode(mode: DiffMode): DiffMode {
  return DIFF_MODES[(DIFF_MODES.indexOf(mode) + 1) % DIFF_MODES.length];
}

/** Что показывает режим — для подсказки переключателя. */
export const DIFF_MODE_TEXT: Record<DiffMode, string> = {
  money: "в деньгах",
  pct: "в процентах",
  both: "в деньгах и процентах",
};

/**
 * По чему сортировать столбец разницы. В процентном режиме — по относительному
 * изменению (база около нуля уходит вниз, а не притворяется бесконечностью), в
 * остальных — по самой разнице: «деньги (процент)» читаются по деньгам.
 */
export function diffSortValue(
  current: number,
  baseline: number | undefined,
  mode: DiffMode
): number | undefined {
  if (baseline === undefined) return undefined;
  const diff = current - baseline;
  if (mode !== "pct") return diff;
  return Math.abs(baseline) >= 0.5 ? diff / Math.abs(baseline) : undefined;
}

/** Показание и сортировка должны одинаково определять прочерк и отсутствие процента. */
export function deviation(current: number, baseline: number, moneyDigits?: 0 | 2) {
  // У денежных рядов 1,40 − 0,90 должно давать ровно 0,50, а не 0,49999…
  const raw = current - baseline;
  const diff = moneyDigits === undefined ? raw : roundMoney(raw);
  const threshold = moneyDigits === 2 ? 0.005 : 0.5;
  const scale = Math.abs(baseline);
  const flipped = current !== 0 && baseline !== 0 && Math.sign(current) !== Math.sign(baseline);
  return { diff, same: Math.abs(diff) < threshold, flipped, scale, smallBase: scale < threshold };
}

export function deviationSortValue(current: number, baseline: number, mode: DiffMode, moneyDigits: 0 | 2) {
  const { diff, same, flipped, scale, smallBase } = deviation(current, baseline, moneyDigits);
  if (same) return 0;
  if (mode !== "pct") return diff;
  return smallBase || flipped ? undefined : diff / scale;
}
