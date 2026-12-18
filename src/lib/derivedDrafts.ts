import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import { useDraftsStore } from "../store/useDraftsStore";
import type { Transaction } from "../types";
import { bulkCounterparty } from "./bulkCounterparty";
import type { ZenTransaction } from "./zenmoney";
import type { ZenCache } from "./zenmoneyCache";

/** Вызывается под zenExclusive после проверки всех частей или итоговой операции.
 * Без явного выбора наследуем связь исходной записи, включая отсутствие связи. */
export async function addDerivedDrafts(
  drafts: ZenTransaction[], cache: ZenCache, name: string, source?: Transaction
) {
  const directory = useCounterpartyEditsStore.getState();
  const original = source && (useDraftsStore.getState().drafts[source.id]
    ?? cache.transactions.find(t => t.id === source.id));
  const previous = original?.merchant;
  const previousTitle = previous && (directory.renames[previous]
    ?? cache.merchants.find(m => m.id === previous)?.title
    ?? directory.created.find(m => m.id === previous)?.title);
  let merchant = previous && source?.brand && previousTitle === source.brand ? previous : null;
  let added;
  if (name && !merchant && (!source || source.brand)) {
    const match = bulkCounterparty(name, cache, directory);
    if (!match || (source && match.added)) return "Проверьте контрагента в справочнике и выберите его заново.";
    merchant = match.id;
    added = match.added;
  }
  const rows = drafts.map(t => ({ ...t, merchant, payee: merchant ? null : name.trim() || null }));
  if (added) await directory.addNew(added);
  try {
    await useDraftsStore.getState().addMany(rows);
  } catch (error) {
    if (added) await directory.removeManyNew([added.id]);
    throw error;
  }
  return null;
}
