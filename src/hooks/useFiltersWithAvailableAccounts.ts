import { useMemo } from "react";
import { parseDebtKey } from "../lib/debtFilter";
import { memoLast } from "../lib/memoLast";
import { FILTER_NONE, useFiltersStore } from "../store/useFiltersStore";
import { useOffBalanceExcluded } from "./useInBalanceTransactions";

const noAvailableAccounts = new Set([FILTER_NONE]);

/** Сохранённый выбор остаётся в сторе. Для отбора берём только доступные счета. */
export const availableAccountSelection = memoLast((picked: Set<string>, excluded: Set<string> | undefined) => {
  if (!excluded || picked.size === 0 || picked.has(FILTER_NONE)) return picked;
  const available = new Set([...picked].filter((key) => !excluded.has(parseDebtKey(key)?.account ?? key)));
  if (available.size === picked.size) return picked;
  return available.size > 0 ? available : noAvailableAccounts;
});

export function useFiltersWithAvailableAccounts() {
  const filters = useFiltersStore();
  const excluded = useOffBalanceExcluded();
  const accounts = availableAccountSelection(filters.accounts, excluded);
  return useMemo(() => accounts === filters.accounts ? filters : { ...filters, accounts }, [filters, accounts]);
}
