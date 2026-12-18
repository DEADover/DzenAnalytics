import type { ZenMerchant, ZenTransaction } from "./zenmoney";

type Merchant = Pick<ZenMerchant, "id" | "title">;
export interface ExactLink {
  id: string;
  title: string;
  merchant: string;
}

/** Только подтверждённые записи. Локальные изменения могут сделать
 * совпадение неоднозначным, но сами не служат основанием для привязки. */
export function exactMerchantIndex(
  merchants: Merchant[],
  changes: { created: Merchant[]; renames: Record<string, string>; deleted: string[]; merges: Record<string, string> }
) {
  const index = new Map<string, string | null>();
  const unavailable = new Set([...changes.deleted, ...Object.keys(changes.merges), ...Object.keys(changes.renames)]);
  for (const { id, title } of merchants) {
    const key = title.trim();
    if (key) index.set(key, unavailable.has(id) || index.has(key) ? null : id);
  }
  for (const { title } of changes.created) index.set(title.trim(), null);
  for (const name of Object.values(changes.renames)) index.set(name.trim(), null);
  return index;
}

export function exactLink(tx: ZenTransaction, index: ReadonlyMap<string, string | null>): ExactLink | null {
  if (tx.deleted || tx.merchant || (tx.income > 0 && tx.outcome > 0)) return null;
  const title = tx.payee?.trim();
  const merchant = title && index.get(title);
  return title && merchant ? { id: tx.id, title, merchant } : null;
}
