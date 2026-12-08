import { useMemo } from "react";
import type { AccountDirectory } from "../lib/accountDirectory";
import { memoLast } from "../lib/memoLast";
import { FILTER_NONE, useFiltersStore } from "../store/useFiltersStore";
import { useAccountDirectory } from "./useAccountDirectory";
import { useOffBalanceExcluded } from "./useInBalanceTransactions";

const inBalanceSelection = memoLast((dir: AccountDirectory, excluded: Set<string>) => {
  const keys = dir.list.filter((account) => !excluded.has(account.key)).map((account) => account.key);
  return new Set(keys.length ? keys : [FILTER_NONE]);
});

/** Списки используют исходные операции, включая переводы с обеими сторонами.
 * Превращаем набор по умолчанию в отбор только для чтения, не для сохранения. */
export function useRegisterFilters() {
  const filters = useFiltersStore();
  const dir = useAccountDirectory();
  const excluded = useOffBalanceExcluded();
  const accounts = filters.accounts.size || !excluded ? filters.accounts : inBalanceSelection(dir, excluded);
  return useMemo(() => accounts === filters.accounts ? filters : { ...filters, accounts }, [filters, accounts]);
}
