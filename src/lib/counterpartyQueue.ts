import { formatNum } from "./format";
import { pluralOps, pluralRu } from "./plural";
import { EDIT_STORE_KEYS, useEditsStore, type TransactionEdit } from "../store/useEditsStore";
import { useDataStore } from "../store/useDataStore";
import { editedMerchantIndex } from "./zenmoneyPush";
import { pinnedMerchantId, type EditBases } from "./editBases";
import { loadJSON, updateMetaTogether } from "./db";
import { getZenCache } from "./zenCacheMemo";
import { zenExclusive } from "./zenLock";
import { confirm } from "../store/useConfirmStore";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { toast } from "../store/useToastStore";
import type { DirectoryLog, DirectoryQueue } from "./counterpartyHistory";

// Откат одной строки не возвращает уже отправленные операции. Проверяем
// историю и кэш даже при открытии очереди вне страницы справочника.
export async function restoreCounterparty(id: string) {
  const queue = useCounterpartyEditsStore.getState();
  if (useZenmoneyStore.getState().pushStatus === "syncing") return;
  const target = queue.merges[id];
  const cache = await getZenCache();
  if (target && cache) {
    const log = await loadJSON<DirectoryLog>("counterpartyHistory");
    const event = log?.events.find(e => !e.cancelled && !e.superseded &&
      e.removed.some(r => r.id === id && r.target === target));
    if (event?.serverLinks?.length) {
      const original = new Set(event.serverLinks.filter(([, source]) => source === id).map(([tx]) => tx));
      const moved = cache.transactions.filter(t => !t.deleted && t.merchant === target && original.has(t.id)).length;
      if (moved && !await confirm({
        title: "Снять объединение с очереди?",
        message: `У нового контрагента ${pluralRu(moved, ["останется", "останутся", "останется"])} ${formatNum(moved)} ${pluralOps(moved)}. ` +
          "Эти изменения уже в Дзен-мани. Исходная запись сохранится.",
        confirmLabel: "Снять с очереди",
        tone: "warning",
      })) return;
    }
  }
  await zenExclusive(async () => {
    if (queue !== useCounterpartyEditsStore.getState() || cache !== await getZenCache()) {
      toast("Справочник изменился. Проверьте очередь перед отменой.", { tone: "err", aboveModal: true });
      return;
    }
    await queue.restore(id);
  });
}

// Привязка обычной операции до отправки хранит имя. Меняем его вместе с
// записью, иначе прежнее имя попадёт в выписку вместо ссылки на контрагента.
export function renameCounterparty(id: string, before: string, title: string | undefined) {
  return zenExclusive(async () => {
    const cache = await getZenCache();
    if (!cache) throw new Error("Справочник недоступен");
    const original = cache.merchants.find(m => m.id === id)?.title;
    const after = title ?? original;
    if (!after) throw new Error("Контрагент недоступен");
    let changed = false;
    await updateMetaTogether(["counterpartyEdits", EDIT_STORE_KEYS[0], EDIT_STORE_KEYS[2]], values => {
      const [stored, pending, bases] = values as [DirectoryQueue | undefined, Record<string, TransactionEdit> | undefined, EditBases | undefined];
      const q = stored ?? {created: [], deleted: [], cleanup: {}, merges: {}, renames: {}};
      const draft = q.created.find(m => m.id === id);
      if ((draft?.title ?? q.renames[id] ?? original) !== before || q.deleted.includes(id) || q.merges?.[id]) {
        throw new Error("Справочник изменился");
      }
      const edits = pending ?? {};
      const index = editedMerchantIndex(cache.merchants, q.created, q.renames, cache.transactions);
      for (const [tx, edit] of Object.entries(edits)) {
        const selected = pinnedMerchantId(bases?.[tx]);
        if (edit.brand && (selected ?? index.get(edit.brand.trim())) === id) {
          edit.brand = after;
          changed = true;
        }
      }
      if (draft) draft.title = after;
      else if (after === original) delete q.renames[id];
      else q.renames[id] = after;
      return [q, edits, bases];
    });
    await useCounterpartyEditsStore.getState().hydrate();
    if (changed) {
      await useEditsStore.getState().hydrate();
      await useDataStore.getState().refresh();
    }
  });
}
