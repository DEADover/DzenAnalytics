import type { DirectoryQueue } from "./counterpartyHistory";
import { editedMerchantIndex } from "./zenmoneyPush";
import { payeeDirectory, payeeKey } from "./payeeDirectory";
import type { ZenCache } from "./zenmoneyCache";

/** Один выбор для новой операции, карточки, черновика и массовой правки. */
export function bulkCounterparty(
  name: string,
  cache: Pick<ZenCache, "merchants"> & Partial<Pick<ZenCache, "transactions">>,
  queue: Pick<DirectoryQueue, "created" | "renames"> & Partial<Pick<DirectoryQueue, "deleted" | "merges">>
) {
  const { created, renames, deleted = [], merges = {} } = queue;
  const key = payeeKey(name);
  if (!key) return null;
  const hit = payeeDirectory(cache, queue).get(key);
  if (!hit && [...cache.merchants, ...created].some(m =>
    (deleted.includes(m.id) || merges[m.id]) && payeeKey(renames[m.id] ?? m.title) === key
  )) return null;
  const entry = hit ?? { id: crypto.randomUUID(), title: name.trim() };
  const added = hit ? null : entry;
  // До отправки правка хранит название. Убедимся, что оно разрешается в тот же ID.
  const index = editedMerchantIndex(cache.merchants, added ? [...created, added] : created, renames, cache.transactions);
  if (index.get(entry.title.trim()) !== entry.id) return null;
  return { id: entry.id, title: entry.title.trim(), added };
}
