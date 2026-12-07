import { useMemo } from "react";
import { parseTextQuery } from "../lib/textQuery";
import { periodKey, periodRange, localToday } from "../lib/period";
import { useZenPlanned } from "./useZenPlanned";
import { useFiltersStore } from "../store/useFiltersStore";
import { availableAccountSelection } from "./useFiltersWithAvailableAccounts";
import { useOffBalanceExcluded } from "./useInBalanceTransactions";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { usePlannedDeletionsStore } from "../store/usePlannedDeletionsStore";


export interface PlannedFeedCounts {
  /** Просроченные (не прогнозы) — раньше сегодняшнего дня. */
  overdue: number;
  /** Их итог в основной валюте: поступления плюсом, траты минусом, переводы не в счёт. */
  overdueNet: number;
  /** С сегодня до конца отчётного месяца. */
  month: number;
  /** С сегодня до 31 декабря. */
  year: number;
  /** Все будущие. */
  total: number;
}

/** Все планы, которые показывает лента: свои, не удалённые, под фильтром счетов и поиском. */
export function usePlannedFeed(query = "") {
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);
  const picked = useFiltersStore((s) => s.accounts);
  const excluded = useOffBalanceExcluded();
  const accounts = availableAccountSelection(picked, excluded);
  const deletions = usePlannedDeletionsStore((s) => s.deletions);
  const today = localToday();
  // Все даты, какие есть: Дзен-мани строит их примерно на год вперёд, и
  // «Будущие» в приложении показывают их все.
  const planned = useZenPlanned(today, "9999-12-31", true);
  const ops = useMemo(() => {
    if (!planned) return [];
    const q = query.trim();
    const match = q ? parseTextQuery(q) : null;
    return planned.filter(
      (p) =>
        deletions[p.id] === undefined &&
        (accounts.size === 0 ||
          accounts.has(p.accountKey ?? p.account) ||
          (p.toAccount != null && accounts.has(p.toAccountKey ?? p.toAccount))) &&
        (!match ||
          match.test(`${p.payee} ${p.comment} ${p.category} ${p.account} ${p.toAccount ?? ""}`, p.comment, {
            amount: p.amount,
            account: `${p.account} ${p.toAccount ?? ""}`,
            category: p.category,
          }))
    );
  }, [planned, deletions, accounts, query]);
  const monthEnd = periodRange(periodKey(today, monthStartDay), monthStartDay).to;
  const yearEnd = `${today.slice(0, 4)}-12-31`;
  const counts = useMemo(() => {
    const upcoming = ops.filter((p) => p.date >= today);
    const overdueNet = ops
      .filter((p) => p.date < today)
      .reduce((s, p) => s + (p.kind === "income" ? p.amountBase : p.kind === "expense" ? -p.amountBase : 0), 0);
    return {
      overdue: ops.length - upcoming.length,
      overdueNet,
      month: upcoming.filter((p) => p.date <= monthEnd).length,
      year: upcoming.filter((p) => p.date <= yearEnd).length,
      total: upcoming.length,
    };
  }, [ops, today, monthEnd, yearEnd]) satisfies PlannedFeedCounts;
  return { ops, today, counts };
}

