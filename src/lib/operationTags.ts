/**
 * Теги операции и её категории (#69).
 *
 * У операции в Дзен-мани может быть несколько категорий: первая — основная,
 * остальные многие используют вместо тегов («Отпуск», «Ремонт»). А кто-то
 * помечает операции хэштегами в комментарии. Сервис умеет оба способа, и
 * какой из них считать тегами, человек выбирает сам — это `TagMode`.
 *
 * Здесь только чистые функции: откуда брать теги и какие категории есть у
 * операции. Суммы по категориям они не трогают — там операция по-прежнему
 * считается один раз, по основной.
 */

import { extractHashtags } from "./aggregations";
import type { Transaction } from "../types";

/**
 * Что считать тегами операции.
 *
 *   • `hashtags`   — слова с решёткой в комментарии: «Ужин #отпуск»;
 *   • `categories` — вторая и следующие категории операции.
 */
export type TagMode = "hashtags" | "categories";

export const DEFAULT_TAG_MODE: TagMode = "hashtags";

/** Подкатегории внутри ветки с решёткой тоже относятся к тегам. */
export function isHashCategory(key: string): boolean {
  return key.split(" / ").some((part) => part.trimStart().startsWith("#"));
}

/** Все категории операции: основная первой, дальше — вторые. */
export function categoryKeysOf(
  t: Pick<Transaction, "categoryFull" | "extraCategories">
): string[] {
  const extra = t.extraCategories;
  return extra && extra.length > 0 ? [t.categoryFull, ...extra] : [t.categoryFull];
}

/**
 * Корневые категории операции — основной и вторых, без повторов.
 *
 * Нужны для счёта «по ветке»: у родителя, которым почти не пользуются
 * напрямую, операций на деле много — все они в подкатегориях. Операция с
 * «Еда / Кафе» и второй «Еда» относится к ветке «Еда» один раз.
 */
export function categoryRootsOf(
  t: Pick<Transaction, "categoryFull" | "extraCategories">
): string[] {
  const roots = new Set<string>();
  for (const key of categoryKeysOf(t)) {
    const root = key.split(" / ")[0];
    if (root) roots.add(root);
  }
  return [...roots];
}

/**
 * Есть ли у операции эта категория — основной или второй.
 *
 * Так фильтрует и мобильное приложение Дзен-мани: операция с основной «Еда»
 * и второй «Отпуск» находится по обеим. Сравнение строгое, по полному
 * названию: подкатегория «Еда / Кафе» не тянет за собой родителя.
 */
export function hasCategory(
  t: Pick<Transaction, "categoryFull" | "extraCategories">,
  key: string
): boolean {
  return t.categoryFull === key || (t.extraCategories?.includes(key) ?? false);
}

/**
 * Проверка операции по фильтру категорий — с учётом вторых категорий.
 *
 * Галочки в фильтре бывают двумя разными действиями, и у операции с двумя
 * категориями («Еда» + «Отпуск») они требуют разного:
 *
 *   • «всё, кроме Отпуска» — сняли немногие. Снятая категория должна УБИРАТЬ
 *     операцию, где бы она ни стояла. Раньше операция проходила по основной
 *     «Еде», и снятый «Отпуск» ничего не менял в цифрах;
 *   • «только Отпуск» — отметили немногие. Отмеченная должна НАХОДИТЬ
 *     операцию, где бы она ни стояла, — так ищет и приложение Дзен-мани.
 *
 * Что сделал человек, видно по тому, чего меньше: снятых или отмеченных (из
 * категорий, которые вообще встречаются). Поровну — считаем, что отмечали.
 *
 * `selected` — отмеченные категории фильтра (полными названиями), `known` —
 * все категории, что есть у операций.
 */
export function categoryFilter(
  selected: ReadonlySet<string>,
  known: Iterable<string>
): (t: Pick<Transaction, "categoryFull" | "extraCategories">) => boolean {
  const unselected = new Set<string>();
  let selectedKnown = 0;
  for (const key of new Set(known)) {
    if (selected.has(key)) selectedKnown++;
    else unselected.add(key);
  }
  if (unselected.size < selectedKnown) {
    return (t) => !categoryKeysOf(t).some((key) => unselected.has(key));
  }
  return (t) => categoryKeysOf(t).some((key) => selected.has(key));
}

/** Теги операции в выбранном режиме. Без повторов, в порядке появления. */
export function tagsOf(
  t: Pick<Transaction, "comment" | "extraCategories">,
  mode: TagMode
): string[] {
  if (mode === "categories") return t.extraCategories ? [...t.extraCategories] : [];
  return extractHashtags(t.comment);
}

export function tagFilterKeysOf(
  t: Pick<Transaction, "comment" | "categoryFull" | "extraCategories">,
  mode: TagMode,
  includePrimaryHashCategories: boolean
): string[] {
  const keys = tagsOf(t, mode);
  // Категорию с # можно найти через «Теги», даже если она стоит первой.
  if (mode === "categories" && includePrimaryHashCategories && isHashCategory(t.categoryFull)) {
    keys.push(t.categoryFull);
  }
  return keys;
}

/**
 * Как тег выглядит в интерфейсе.
 *
 * Хэштег пишется с решёткой — так его набирают в комментарии и так узнают. У
 * категории решётки нет: это название из справочника, и «#Путешествия /
 * Отпуск» читалось бы как опечатка.
 */
export function tagLabel(tag: string, mode: TagMode): string {
  return mode === "hashtags" ? `#${tag}` : tag;
}
