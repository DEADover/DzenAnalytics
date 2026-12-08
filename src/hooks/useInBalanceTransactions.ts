import { useDataStore } from "../store/useDataStore";
import { useOffBalanceStore } from "../store/useOffBalanceStore";
import { useFiltersStore } from "../store/useFiltersStore";
import { useLiveAccounts } from "./useLiveAccounts";
import { accountKeyOf } from "../lib/accountKey";
import { isLoanOrCreditCard } from "../lib/accountType";
import { useAccountDirectory } from "./useAccountDirectory";
import { stripFromAnalytics } from "../lib/aggregations";
import { memoLast } from "../lib/memoLast";
import type { LiveAccount } from "../store/useZenmoneyStore";
import type { AccountDirectory } from "../lib/accountDirectory";
import type { Transaction } from "../types";

// Общие на модуль: хуки вызываются во многих компонентах сразу, а считать по
// всем операциям достаточно раз на смену данных (см. `memoLast`).
const offBalanceKeysOf = memoLast(
  (includeOffBalance: boolean, liveAccounts: LiveAccount[] | null | undefined): Set<string> | undefined => {
    if (includeOffBalance || !liveAccounts) return undefined;
    const keys = liveAccounts.filter((a) => !a.inBalance).map(accountKeyOf);
    return keys.length ? new Set(keys) : undefined;
  }
);

const loanKeysOf = memoLast((liveAccounts: LiveAccount[] | null | undefined): Set<string> | undefined => {
  if (!liveAccounts) return undefined;
  const keys = liveAccounts
    .filter(isLoanOrCreditCard)
    .map(accountKeyOf);
  return keys.length ? new Set(keys) : undefined;
});

const inBalanceOf = memoLast(
  (
    transactions: Transaction[],
    offBalanceKeys: Set<string> | undefined,
    loanKeys: Set<string> | undefined,
    dir: AccountDirectory
  ) => stripFromAnalytics(transactions, { offBalanceKeys, loanKeys, labelOf: dir.label })
);

/**
 * Счета вне баланса, которые сейчас НЕ считаются: переключатель «Счета вне
 * баланса» (Настройки → Расчёты) выключен. `undefined` — исключать нечего:
 * переключатель включён, таких счетов нет или Дзен-мани не подключён (CSV).
 *
 * Одно правило на весь сервис: и балансы, и итоги, и периметр бюджета «все
 * счета» смотрят сюда. Раньше у разделов было два разных механизма —
 * переключатель и отбор «Без внебалансовых счетов» в фильтрах, — и трата с
 * накопительного счёта входила в «Категории», но не в кольцо на главной.
 * Архивный счёт вне баланса тоже исключается — как и из совокупного баланса
 * (`useBalanceValuation`): «вне баланса» — это флаг счёта, а не его состояние.
 */
export function useOffBalanceExcluded(): Set<string> | undefined {
  const includeOffBalance = useOffBalanceStore((s) => s.includeOffBalance);
  const liveAccounts = useLiveAccounts();
  return offBalanceKeysOf(includeOffBalance, liveAccounts);
}

/** Явный отбор заменяет режим по умолчанию на экранах с глобальным фильтром. */
export function useOffBalanceExcludedForFilter(useAccountFilter: boolean): Set<string> | undefined {
  const hasSelection = useFiltersStore((s) => useAccountFilter && s.accounts.size > 0);
  const excluded = useOffBalanceExcluded();
  return hasSelection ? undefined : excluded;
}

/**
 * Кредиты и кредитки — как их различает Дзен-мани: счёт-кредит или
 * карта с ненулевым кредитным лимитом. Перевод на такой счёт вне баланса в
 * аналитике — расход «Кредиты и кредитки». `undefined` — нет подключения.
 */
export function useLoanAccountKeys(): Set<string> | undefined {
  const liveAccounts = useLiveAccounts();
  return loanKeysOf(liveAccounts);
}

/**
 * Операции, которые идут в итоги и отчёты: все, кроме движений по счетам вне
 * баланса, пока они не считаются. Перевод выпадает, если любая его сторона —
 * такой счёт.
 *
 * Для разделов, которые считают суммы по общим фильтрам («Категории»,
 * «Cash-flow», «Топ» и др.). Сводная аналитика вдобавок вычитает разрез данных
 * — это `useAnalyticsTransactions`. Списки операций («Операции», «Поиск»)
 * показывают всё и берут операции как есть.
 *
 * Тот же массив, когда исключать нечего, — безопасно класть в зависимости.
 */
export function useInBalanceTransactions(useAccountFilter = false): Transaction[] {
  const transactions = useDataStore((s) => s.transactions);
  const offBalance = useOffBalanceExcludedForFilter(useAccountFilter);
  const loanKeys = useLoanAccountKeys();
  const dir = useAccountDirectory();
  return inBalanceOf(transactions, offBalance, loanKeys, dir);
}
