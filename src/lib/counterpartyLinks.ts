import type { TransactionEdit } from "../store/useEditsStore";
import { pinnedMerchantId, type EditBases } from "./editBases";
import type { ZenTransaction } from "./zenmoney";
import type { ZenCache } from "./zenmoneyCache";
import { DEBT_TYPES } from "./accountType";
import { applyBrand, editedMerchantIndex, type NewCounterpartyDraft } from "./zenmoneyPush";

/**
 * Справочник видит локальные правки до отправки. Неизменённые связи берём
 * строго по id, иначе одноимённые контрагенты получают чужие операции.
 * Исходный кэш по-прежнему нужен для сверки перед удалением и отправкой.
 */
export function counterpartyLinks(
  cache: ZenCache,
  created: NewCounterpartyDraft[],
  edits: Record<string, TransactionEdit>,
  drafts: Record<string, ZenTransaction>,
  resend: ReadonlySet<string>,
  hidden: ReadonlySet<string>,
  renames: Readonly<Record<string, string>> = {},
  merges: Readonly<Record<string, string>> = {},
  bases: EditBases = {}
) {
  const byMerchant = new Map<string, string[]>();
  const payees = new Map<string, string>();
  const byTitle = editedMerchantIndex(cache.merchants, created, renames, cache.transactions);
  const known = new Set([...cache.merchants, ...created].map(m => m.id));
  const debts = new Set(cache.accounts.filter(a => DEBT_TYPES.has(a.type)).map(a => a.id));

  const draftIds = new Set<string>();

  function add(tx: ZenTransaction, edit?: TransactionEdit) {
    if (tx.deleted || hidden.has(tx.id)) return;
    let link: Pick<ZenTransaction, "merchant" | "payee"> = tx;
    if (edit && (edit.brand !== undefined || edit.payee !== undefined || edit.kind === "transfer")) {
      if (debts.has(tx.incomeAccount) || debts.has(tx.outcomeAccount)) {
        const name = (edit.payee !== undefined ? edit.payee : edit.brand)?.trim();
        if (name) link = { merchant: byTitle.get(name) ?? null, payee: name };
      } else if (edit.kind === "transfer" || (edit.kind === undefined &&
          tx.outcome > 0 && tx.income > 0 && tx.outcomeAccount !== tx.incomeAccount)) {
        // У обычного перевода при смене получателя не остаётся привязки.
        return;
      } else {
        link = { merchant: tx.merchant, payee: tx.payee };
        applyBrand(link, edit, byTitle);
      }
      const selected = pinnedMerchantId(bases[tx.id]);
      if (edit.brand && selected) link = { ...link, merchant: selected };
    }
    if (link.merchant && known.has(link.merchant)) {
      // Как при отправке, применяем объединения после отдельных правок.
      const target = merges[link.merchant];
      const id = target && known.has(target) ? target : link.merchant;
      const group = byMerchant.get(id);
      if (group) group.push(tx.id);
      else byMerchant.set(id, [tx.id]);
    } else if (link.payee?.trim()) {
      payees.set(tx.id, link.payee.trim());
    }
  }

  // Как в useDataStore: после ответа сервера черновик может ещё находиться
  // в очереди. Повторно отредактированная версия имеет приоритет над ответом.
  const pending = new Map(Object.entries(drafts));
  for (const tx of cache.transactions) {
    if (resend.has(tx.id) && pending.has(tx.id)) continue;
    if (!tx.deleted) pending.delete(tx.id);
    add(tx, edits[tx.id]);
  }
  for (const tx of pending.values()) {
    draftIds.add(tx.id);
    add(tx);
  }
  return { byMerchant, payees, draftIds };
}
