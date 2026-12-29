/**
 * Деньги в базовой валюте — до копейки.
 *
 * Сумма в чужой валюте, умноженная на курс, выходит с хвостом: 606,4932 $ по
 * 82,2281 — это 49 870,7834… ₽. Каждую строку экран округляет до копейки сам,
 * а итог складывался из неокруглённых значений, и сумма строк расходилась с
 * итогом на копейку-две. В Дзен-мани пересчитанная сумма — уже копейки, так
 * что округляем там же, где пересчитываем, а дальше всё складывается ровно.
 */
export function roundMoney(value: number): number {
  if (!Number.isFinite(value * 100)) return value;
  return moneyCents(value) / 100;
}

/** Целые копейки для суммирования операций без зависимости от порядка строк. */
export function moneyCents(value: number): number {
  const scaled = Math.abs(value) * 100;
  // Погрешность умножения на курс и затем на 100 может сдвинуть 4,105
  // ниже половины копейки. На крупных суммах ограничиваем поправку
  // миллионной долей копейки, чтобы не сдвигать само значение.
  const tolerance = Math.min(1e-6, 2 * Number.EPSILON * Math.max(100, scaled));
  const cents = Math.round(scaled + tolerance);
  return value < 0 && cents !== 0 ? -cents : cents;
}

/** Сумма денежных значений до копейки: без хвостов вроде 0,1 + 0,2 = 0,30000000000000004. */
export function sumMoney(values: Iterable<number>): number {
  let s = 0;
  for (const v of values) s += v;
  return roundMoney(s);
}
