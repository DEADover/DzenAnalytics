import { DEFAULT_TAG_MODE, isHashCategory, type TagMode } from "../lib/operationTags";

export type CategoryFilterScope = "all" | "withoutHashCategories";

/** Условия глобального фильтра. Период сохраняется отдельно. */
export interface FilterValues {
  accounts: Set<string>;
  categories: Set<string>;
  /** По какому набору категорий определяются снятые галочки. Старые пресеты используют полный список. */
  categoryFilterScope: CategoryFilterScope;
  currencies: Set<string>;
  tags: Set<string>;
  tagFilterMode: TagMode | null;
  /** Выбор сделан по дереву тегов, где категории с # могут быть основными. */
  includePrimaryHashCategories: boolean;
  /** Участники общего аккаунта и общие счета. Пусто = все. */
  users: Set<string>;
  search: string;
  excludeTransfers: boolean;
  minAmount: number | null;
  maxAmount: number | null;
  /** Расходы включают возвраты. «Возврат» позволяет выбрать только возвраты. */
  types: Set<string>;
  onlyUncategorized: boolean;
  hideZero: boolean;
  onlyWithComment: boolean;
  onlyWithoutComment: boolean;
  /** Непросмотренные операции из Дзен-мани. */
  onlyNew: boolean;
}

export type FilterSnapshot = {
  [K in keyof FilterValues]: FilterValues[K] extends Set<string> ? string[] : FilterValues[K];
};

/** Снять фильтр в вид, который переживёт JSON. Множества — массивами. */
export function snapshotFilters(s: FilterValues): FilterSnapshot {
  return {
    accounts: [...s.accounts].sort(),
    categories: [...s.categories].sort(),
    categoryFilterScope: s.categories.size ? s.categoryFilterScope : "all",
    currencies: [...s.currencies].sort(),
    tags: [...s.tags].sort(),
    tagFilterMode: s.tags.size ? s.tagFilterMode ?? DEFAULT_TAG_MODE : null,
    includePrimaryHashCategories: s.tags.size > 0 && s.tagFilterMode === "categories" && s.includePrimaryHashCategories,
    users: [...s.users].sort(),
    search: s.search,
    excludeTransfers: s.excludeTransfers,
    minAmount: s.minAmount,
    maxAmount: s.maxAmount,
    types: [...s.types].sort(),
    onlyUncategorized: s.onlyUncategorized,
    hideZero: s.hideZero,
    onlyWithComment: s.onlyWithComment,
    onlyWithoutComment: s.onlyWithoutComment,
    onlyNew: s.onlyNew,
  };
}

/** Пустой фильтр — ничего не выбрано. Такой снимок хранить незачем. */
export function isEmptySnapshot(s: FilterSnapshot): boolean {
  return (
    s.accounts.length === 0 &&
    s.categories.length === 0 &&
    s.currencies.length === 0 &&
    s.tags.length === 0 &&
    s.users.length === 0 &&
    s.search.trim() === "" &&
    !s.excludeTransfers &&
    s.minAmount == null &&
    s.maxAmount == null &&
    s.types.length === 0 &&
    !s.onlyUncategorized &&
    !s.hideZero &&
    !s.onlyWithComment &&
    !s.onlyWithoutComment &&
    !s.onlyNew
  );
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const bool = (v: unknown): boolean => v === true;
const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/**
 * Разобрать снимок из базы или бэкапа обратно в значения фильтра.
 *
 * Читаем ЧУЖОЙ json — файл бэкапа человек мог править руками, да и сам формат
 * со временем меняется. Поэтому каждое поле приводим к своему типу, а не
 * доверяем ему на слово: строкой в `minAmount` можно уронить сравнение,
 * а мусором в множестве — спрятать все операции. `null` — снимка нет.
 */
export function restoreFilters(raw: unknown): FilterValues | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const categories = new Set(strings(s.categories));
  const tags = new Set(strings(s.tags));
  const tagFilterMode = tags.size ? (s.tagFilterMode === "categories" ? "categories" : DEFAULT_TAG_MODE) : null;
  return {
    accounts: new Set(strings(s.accounts)),
    categories,
    categoryFilterScope: s.categoryFilterScope === "withoutHashCategories" && categories.size && ![...categories].some(isHashCategory)
      ? "withoutHashCategories"
      : "all",
    currencies: new Set(strings(s.currencies)),
    tags,
    tagFilterMode,
    includePrimaryHashCategories: tagFilterMode === "categories" && s.includePrimaryHashCategories === true,
    users: new Set(strings(s.users)),
    search: typeof s.search === "string" ? s.search : "",
    excludeTransfers: bool(s.excludeTransfers),
    minAmount: numOrNull(s.minAmount),
    maxAmount: numOrNull(s.maxAmount),
    types: new Set(strings(s.types)),
    onlyUncategorized: bool(s.onlyUncategorized),
    hideZero: bool(s.hideZero),
    onlyWithComment: bool(s.onlyWithComment),
    // «С комментарием» и «без» вместе не бывают: из правленного руками файла
    // берём первое, иначе фильтр спрятал бы все операции.
    onlyWithoutComment: bool(s.onlyWithoutComment) && !bool(s.onlyWithComment),
    onlyNew: bool(s.onlyNew),
  };
}

export const emptyFilterValues = () => restoreFilters({})!;
