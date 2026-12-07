import type { Transaction } from "../types";

export function compareOperationDates(a: Transaction, b: Transaction): number {
  return a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt);
}

function compareOperations(a: Transaction, b: Transaction): number {
  // У операций из CSV часто совпадает время. Ключ задаёт устойчивый порядок внутри такой группы.
  return compareOperationDates(a, b) || a.id.localeCompare(b.id);
}

/** Найти ближайшую операцию по времени внутри текущей выборки. */
export function adjacentOperation(
  transactions: readonly Transaction[],
  currentId: string,
  direction: -1 | 1,
): Transaction | undefined {
  const current = transactions.find((operation) => operation.id === currentId);
  if (!current) return;

  let nearest: Transaction | undefined;
  for (const operation of transactions) {
    if (compareOperations(operation, current) * direction <= 0) continue;
    if (!nearest || compareOperations(operation, nearest) * direction < 0) nearest = operation;
  }
  return nearest;
}
