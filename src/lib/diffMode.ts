/**
 * Как показывать разницу двух сумм в столбцах «Отклонение», «Изменение» и им
 * подобных: деньгами, процентом или деньгами с процентом в скобках.
 *
 * Один набор режимов на все такие столбцы продукта — переключатель в шапке
 * (`DiffModeToggle`) перебирает их по кругу, а выбранный запоминается для
 * каждой таблицы отдельно (`useDiffModeStore`).
 */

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
export function deviation(current: number, baseline: number, moneyDigits?: 0 | 2, averageMonths?: number) {
  // Со средним сравниваем в целых копейках до деления на число месяцев.
  // Так 100 − 100,005 даёт ровно −0,005. Для процента нужна вся разница,
  // до копейки её округлит только форматирование денежной суммы.
  const money = moneyDigits !== undefined || !!averageMonths;
  const months = averageMonths || 1;
  const units = money ? 100 * months : 1;
  const actual = money ? Math.round(current * 100) * months : current;
  const reference = money ? Math.round(baseline * units) : baseline;
  const delta = actual - reference;
  const diff = delta / units;
  // Делим целые числа напрямую. В рублях 0,35 / 10 чуть меньше 3,5%.
  const share = reference === 0 ? 0 : delta / Math.abs(reference);
  const threshold = moneyDigits === 2 ? 0.005 : 0.5;
  const flipped = actual !== 0 && reference !== 0 && Math.sign(actual) !== Math.sign(reference);
  return { diff, share, same: Math.abs(diff) < threshold, flipped, smallBase: Math.abs(reference) / units < threshold };
}

export function deviationSortValue(current: number, baseline: number, mode: DiffMode, moneyDigits: 0 | 2) {
  const { diff, share, same, flipped, smallBase } = deviation(current, baseline, moneyDigits);
  if (same) return 0;
  if (mode !== "pct") return diff;
  return smallBase || flipped ? undefined : share;
}
