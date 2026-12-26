/**
 * Какие настройки переносятся между устройствами через Дзен-мани.
 *
 * Только то, чего нет в самом Дзен-мани. Не переносятся: бюджеты и планы (они
 * в Дзен-мани), цвета категорий, курсы, базовая валюта и первый день месяца
 * (берутся из Дзен-мани), очереди неотправленных правок, кэши и настройки
 * подключения этого устройства (режим отправки, автосинхронизация, бэкапы).
 * Правила переносятся отдельным документом — см. `useCloudSettingsStore`.
 *
 * Размер текста таблиц, место панели фильтров и режим темы — общие для всех
 * устройств (решение 16.09.2026).
 *
 * У каждого поля: как прочитать значение, как применить пришедшее (с проверкой —
 * запись мог оставить другой клиент или старая версия) и на какое хранилище
 * подписаться, чтобы заметить правку.
 */

import type { StoreApi, UseBoundStore } from "zustand";
import { isUndoSeconds } from "../lib/undoTimer";
import { useTagModeStore } from "./useTagModeStore";
import { useOffBalanceStore } from "./useOffBalanceStore";
import { useFreeMoneyStore } from "./useFreeMoneyStore";
import { isFeedPlannedMode, isWindowKind, useDisplayStore } from "./useDisplayStore";
import { useFilterMemoryStore } from "./useFilterMemoryStore";
import { useMembersStore } from "./useMembersStore";
import { parseDupExclusions, useDuplicateExclusionsStore } from "./useDuplicateExclusionsStore";
import { normalizeAccountsView, pickAccountsView, useAccountsViewStore } from "./useAccountsViewStore";
import { useThemeStore } from "./useThemeStore";
import { useDashboardLayoutStore } from "./useDashboardLayoutStore";
import { useHeaderNavStore } from "./useHeaderNavStore";
import { useQuickSettingsStore } from "./useQuickSettingsStore";
import { useBudgetSettingsStore } from "./useBudgetSettingsStore";
import { pickBenchmarks, useBenchmarksStore } from "./useBenchmarksStore";
import { useReportPeriodStore } from "./useReportPeriodStore";
import { useFireStore } from "./useFireStore";
import { parseWhatIfState, pickWhatIf, useWhatIfStore } from "./useWhatIfStore";
import { useSlicesStore } from "./useSlicesStore";
import { isDarkChoice, isLightChoice } from "../lib/themeSchemes";
import { isContentWidth } from "../lib/contentWidth";
import { parseCustomTheme } from "../lib/customTheme";

export interface SyncedField {
  key: string;
  /**
   * Личное: у каждого участника общего аккаунта Дзен-мани своё (#116). Лежит в
   * облаке под номером человека из «Это я», а не в общих полях.
   */
  personal?: boolean;
  /** Хранилище уже прочитало своё с диска — до этого значение не настоящее. */
  ready: () => boolean;
  read: () => unknown;
  /** Применить пришедшее; неподходящее значение молча пропускается. */
  write: (value: unknown) => Promise<void> | void;
  subscribe: (listener: () => void) => () => void;
}

type AnyStore<S> = UseBoundStore<StoreApi<S>>;

function field<S>(
  store: AnyStore<S>,
  key: string,
  read: (s: S) => unknown,
  write: (value: unknown, s: S) => Promise<void> | void,
  ready: (s: S) => boolean = (s) => (s as { loaded?: boolean }).loaded !== false
): SyncedField {
  return {
    key,
    personal: PERSONAL_KEYS.has(key),
    ready: () => ready(store.getState()),
    read: () => read(store.getState()),
    write: (value) => write(value, store.getState()),
    subscribe: (listener) => store.subscribe(listener),
  };
}

/**
 * Личные поля. «Счета вне баланса» решают, что входит в ВАШ баланс, а «чужие
 * личные счета» — чьи счета вам прятать: выбор одного члена семьи не должен
 * приезжать другому (#116).
 *
 * «Это я» не переносится вовсе: по ответу API владельца токена не отличить
 * (см. `useMembersStore`), поэтому ответ — свой у каждого устройства. Раньше
 * он переносился, и на общем аккаунте жене могло приехать «Это я» мужа — тогда
 * её личные счета прятались, а его становились видны.
 */
const PERSONAL_KEYS = new Set(["includeOffBalance", "members.hideForeignPrivate"]);

const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0;

export const SYNCED_FIELDS: readonly SyncedField[] = [
  // ── Расчёты ──
  field(useTagModeStore, "tagMode", (s) => s.mode, (v, s) =>
    v === "hashtags" || v === "categories" ? s.setMode(v) : undefined
  ),
  field(useOffBalanceStore, "includeOffBalance", (s) => s.includeOffBalance, (v, s) =>
    isBool(v) ? s.setIncludeOffBalance(v) : undefined
  ),
  field(useFreeMoneyStore, "freeMoney.method", (s) => s.method, (v, s) =>
    v === "cumulative" || v === "daily" ? s.setMethod(v) : undefined
  ),
  field(useFreeMoneyStore, "freeMoney.reserve", (s) => s.reserve, (v, s) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? s.setReserve(v) : undefined
  ),
  /**
   * Свой первый день отчётного месяца. `null` — своего нет, идём за днём из
   * настроек Дзен-мани; день в самом Дзен-мани общий и переноса не требует.
   */
  field(
    useReportPeriodStore,
    "reportPeriod.ownDay",
    (s) => (s.ownSet ? s.ownDay : null),
    (v, s) => {
      if (v === null) return s.ownSet ? s.followZenDay() : undefined;
      return typeof v === "number" && Number.isFinite(v) ? s.setMonthStartDay(v) : undefined;
    }
  ),
  // «Ориентиры» в «Финансовом здоровье» — одним полем: категории, счета и
  // пороги имеют смысл только вместе.
  field(useBenchmarksStore, "health.benchmarks", (s) => pickBenchmarks(s), (v, s) =>
    v && typeof v === "object" ? s.update(v as object) : undefined
  ),
  // Счета вне капитала FIRE — по названию, как везде в фильтрах сервиса.
  field(useFireStore, "fire.excluded", (s) => s.excluded, (v, s) =>
    isStrings(v) ? s.replaceExcluded(v) : undefined
  ),
  // Сценарии «Что-если», допущения и своя сумма капитала (#107). Счета капитала
  // у него общие с FIRE — это поле выше.
  field(useWhatIfStore, "whatIf", (s) => pickWhatIf(s), (v, s) => {
    const next = parseWhatIfState(v);
    return next ? s.replace(next) : undefined;
  }),

  // ── Бюджет ──
  // Периметр счетов, переводы через его границу, вид раздела и прогноз.
  field(useBudgetSettingsStore, "budget.accounts", (s) => s.accounts, (v, s) =>
    isStrings(v) ? s.update({ accounts: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.hashtags", (s) => s.hashtags, (v, s) =>
    isStrings(v) ? s.update({ hashtags: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.categoryTags", (s) => s.categoryTags, (v, s) =>
    isStrings(v) ? s.update({ categoryTags: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.perimeterTransfers", (s) => s.perimeterTransfers, (v, s) =>
    isBool(v) ? s.update({ perimeterTransfers: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.defaultView", (s) => s.defaultView, (v, s) =>
    v === "month" || v === "year" || v === "dashboard" ? s.update({ defaultView: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.rowOrder", (s) => s.rowOrder, (v, s) =>
    v === "alpha" || v === "amount" ? s.update({ rowOrder: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.hideEmptyRows", (s) => s.hideEmptyRows, (v, s) =>
    isBool(v) ? s.update({ hideEmptyRows: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.allCategories", (s) => s.allCategories, (v, s) =>
    isBool(v) ? s.update({ allCategories: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.yearTotalPlace", (s) => s.yearTotalPlace, (v, s) =>
    v === "start" || v === "end" ? s.update({ yearTotalPlace: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.yearTotalPinned", (s) => s.yearTotalPinned, (v, s) =>
    isBool(v) ? s.update({ yearTotalPinned: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.forecastMonths", (s) => s.forecastMonths, (v, s) =>
    isCount(v) ? s.update({ forecastMonths: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.forecastBasis", (s) => s.forecastBasis, (v, s) =>
    v === "average" || v === "median" ? s.update({ forecastBasis: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.smearPlan", (s) => s.smearPlan, (v, s) =>
    isBool(v) ? s.update({ smearPlan: v }) : undefined
  ),
  field(useBudgetSettingsStore, "budget.includeOffBalance", (s) => s.includeOffBalance, (v, s) =>
    isBool(v) ? s.update({ includeOffBalance: v }) : undefined
  ),

  // Какой разрез данных включён. Сами разрезы — отдельным списком
  // (`cloudSettingsCollections`), здесь только выбор.
  field(useSlicesStore, "slices.activeId", (s) => s.activeId, (v, s) =>
    typeof v === "string" ? s.setActive(v) : undefined
  ),

  // ── Оформление ──
  field(useDisplayStore, "display.fractionDigits", (s) => s.fractionDigits, (v, s) =>
    v === 0 || v === 2 ? s.setFractionDigits(v) : undefined
  ),
  field(useDisplayStore, "display.tableFontLevel", (s) => s.tableFontLevel, (v, s) =>
    v === 1 || v === 2 || v === 3 || v === 4 || v === 5 ? s.setTableFontLevel(v) : undefined
  ),
  field(useDisplayStore, "display.statementLine", (s) => s.statementLine, (v, s) =>
    isBool(v) ? s.setStatementLine(v) : undefined
  ),
  field(useDisplayStore, "display.amountInBase", (s) => s.amountInBase, (v, s) =>
    isBool(v) ? s.setAmountInBase(v) : undefined
  ),
  field(useDisplayStore, "display.commentWrap", (s) => s.commentWrap, (v, s) =>
    isBool(v) ? s.setCommentWrap(v) : undefined
  ),
  field(useDisplayStore, "display.timeColumn", (s) => s.timeColumn, (v, s) =>
    isBool(v) ? s.setTimeColumn(v) : undefined
  ),
  field(useDisplayStore, "display.hideActionsColumn", (s) => s.hideActionsColumn, (v, s) =>
    isBool(v) ? s.setHideActionsColumn(v) : undefined
  ),
  field(useDisplayStore, "display.newMark", (s) => s.newMark, (v, s) =>
    v === "dot" || v === "strip" || v === "fill" ? s.setNewMark(v) : undefined
  ),
  field(useDisplayStore, "display.columnResize", (s) => s.columnResize, (v, s) =>
    isBool(v) ? s.setColumnResize(v) : undefined
  ),
  field(useDisplayStore, "display.feedHeadSticky", (s) => s.feedHeadSticky, (v, s) =>
    isBool(v) ? s.setFeedHeadSticky(v) : undefined
  ),
  field(useDisplayStore, "display.homeFilters", (s) => s.homeFilters, (v, s) =>
    isBool(v) ? s.setHomeFilters(v) : undefined
  ),
  field(useDisplayStore, "display.homePeriodPicker", (s) => s.homePeriodPicker, (v, s) =>
    isBool(v) ? s.setHomePeriodPicker(v) : undefined
  ),
  field(useDisplayStore, "display.feedPlanned", (s) => s.feedPlanned, (v, s) =>
    isBool(v) ? s.setFeedPlanned(v) : undefined
  ),
  field(useDisplayStore, "display.feedPlannedMode", (s) => s.feedPlannedMode, (v, s) =>
    isFeedPlannedMode(v) ? s.setFeedPlannedMode(v) : undefined
  ),
  field(useDisplayStore, "display.hideThanks", (s) => s.hideThanks, (v, s) =>
    isBool(v) ? s.setHideThanks(v) : undefined
  ),
  field(useDisplayStore, "display.quickSettings", (s) => s.quickSettings, (v, s) =>
    isBool(v) ? s.setQuickSettings(v) : undefined
  ),
  field(useDisplayStore, "display.newYearDecor", (s) => s.newYearDecor, (v, s) =>
    isBool(v) ? s.setNewYearDecor(v) : undefined
  ),
  field(useDisplayStore, "display.hints", (s) => s.hints, (v, s) =>
    isBool(v) ? s.setHints(v) : undefined
  ),
  field(useDisplayStore, "display.undoSeconds", (s) => s.undoSeconds, (v, s) =>
    isUndoSeconds(v) ? s.setUndoSeconds(v) : undefined
  ),
  field(useDisplayStore, "display.rowClickSelect", (s) => s.rowClickSelect, (v, s) =>
    isBool(v) ? s.setRowClickSelect(v) : undefined
  ),
  field(useDisplayStore, "display.filtersMode", (s) => s.filtersMode, (v, s) =>
    v === "button" || v === "page" ? s.setFiltersMode(v) : undefined
  ),
  field(useDisplayStore, "display.showTagFilter", (s) => s.showTagFilter, (v, s) =>
    isBool(v) ? s.setShowTagFilter(v) : undefined
  ),
  field(useDisplayStore, "display.separateHashCategories", (s) => s.separateHashCategories, (v, s) =>
    isBool(v) ? s.setSeparateHashCategories(v) : undefined
  ),
  field(useDisplayStore, "display.monthKind", (s) => s.monthKind, (v, s) =>
    v === "period" || v === "month" ? s.setMonthKind(v) : undefined
  ),
  field(useDisplayStore, "display.windowKind", (s) => s.windowKind, (v, s) =>
    isWindowKind(v) ? s.setWindowKind(v) : undefined
  ),
  // Ширина сервиса — общая, как размер текста таблиц: на экране уже колонки
  // она ничего не меняет, а на втором широком мониторе нужна та же.
  field(useDisplayStore, "display.contentWidth", (s) => s.contentWidth, (v, s) =>
    isContentWidth(v) ? s.setContentWidth(v) : undefined
  ),
  field(useFilterMemoryStore, "filterMemory.enabled", (s) => s.enabled, (v, s) =>
    isBool(v) ? s.setEnabled(v) : undefined
  ),
  field(useMembersStore, "members.aliases", (s) => s.aliases, (v, s) => s.replaceAliases(v)),
  field(useMembersStore, "members.hideForeignPrivate", (s) => s.hideForeignPrivate, (v, s) =>
    isBool(v) ? s.setHideForeignPrivate(v) : undefined
  ),
  // «Не дубликаты» — решение человека о своих данных, в Дзен-мани его нет.
  field(useDuplicateExclusionsStore, "duplicates.exclusions", (s) => s.rules, (v, s) => {
    const rules = parseDupExclusions(v);
    return rules ? s.replaceAll(rules) : undefined;
  }),
  // Вид страницы «Счета»: таблица или карточки, график, сортировка,
  // группировка, фильтры — как вид «Бюджета».
  field(useAccountsViewStore, "accounts.view", (s) => pickAccountsView(s), (v, s) =>
    v && typeof v === "object" ? s.patch(normalizeAccountsView(v as never)) : undefined
  ),
  // Тема живёт в localStorage и читается синхронно — готова всегда.
  field(
    useThemeStore,
    "theme.mode",
    (s) => s.mode,
    (v, s) => (v === "light" || v === "dark" || v === "auto" ? s.setMode(v) : undefined),
    () => true
  ),
  // Цвета своих тем — раньше выбора: выбор «Своя» должен застать их на месте,
  // а не копировать текущую тему. Пустое (`null`) своей темы не убирает:
  // удалить её с другого устройства нельзя, только перекрасить.
  field(
    useThemeStore,
    "theme.customLight",
    (s) => s.customLight,
    (v, s) => {
      const t = parseCustomTheme(v);
      return t ? s.setCustom("light", t) : undefined;
    },
    () => true
  ),
  field(
    useThemeStore,
    "theme.customDark",
    (s) => s.customDark,
    (v, s) => {
      const t = parseCustomTheme(v);
      return t ? s.setCustom("dark", t) : undefined;
    },
    () => true
  ),
  field(
    useThemeStore,
    "theme.light",
    (s) => s.lightScheme,
    (v, s) => (isLightChoice(v) ? s.setScheme(v) : undefined),
    () => true
  ),
  field(
    useThemeStore,
    "theme.dark",
    (s) => s.darkScheme,
    (v, s) => (isDarkChoice(v) ? s.setScheme(v) : undefined),
    () => true
  ),

  // ── Главная и меню ──
  field(useDashboardLayoutStore, "home.layout", (s) => s.layout, (v, s) =>
    Array.isArray(v) ? s.replaceLayout(v) : undefined
  ),
  field(useHeaderNavStore, "home.headerNav", (s) => s.items, (v, s) =>
    Array.isArray(v) ? s.replaceItems(v) : undefined
  ),
  field(useHeaderNavStore, "home.headerNavIconsOnly", (s) => s.iconsOnly, (v, s) =>
    isBool(v) ? s.setIconsOnly(v) : undefined
  ),
  field(useHeaderNavStore, "home.headerNavIconWidth", (s) => s.iconWidth, (v, s) =>
    typeof v === "number" ? s.setIconWidth(v) : undefined
  ),
  field(useQuickSettingsStore, "home.quickSettings", (s) => s.items, (v, s) =>
    Array.isArray(v) ? s.replaceItems(v) : undefined
  ),
];

export function syncedField(key: string): SyncedField | undefined {
  return SYNCED_FIELDS.find((f) => f.key === key);
}
