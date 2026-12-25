/**
 * Действия с операциями, которые можно отменить с плашки.
 *
 * Вместо окна «Вы уверены?» действие выполняется сразу, а внизу на несколько
 * секунд встаёт плашка «Операция удалена · Отменить». Окно-вопрос на каждое
 * удаление приучало жать «Да» не читая; плашка не останавливает работу и
 * спасает именно тогда, когда нажали по ошибке. Пока она висит, правки не
 * уходят в Дзен-мани (см. `lib/pushHold`), поэтому отмена честная: в облако
 * не попадает ни удаление, ни его возврат.
 */
import { useDataStore } from "../store/useDataStore";
import { EDIT_STORE_KEYS, useEditsStore, type TransactionEdit } from "../store/useEditsStore";
import { useDeletedStore } from "../store/useDeletedStore";
import { useDraftsStore } from "../store/useDraftsStore";
import { pruneSpentSnapshots } from "../store/useDeletedPayloadsStore";
import { zenExclusive } from "./zenLock";
import { buildPushItems } from "./zenmoneyPush";
import { bulkCounterparty } from "./bulkCounterparty";
import { counterpartyLinks } from "./counterpartyLinks";
import { getZenCache, peekZenCache } from "./zenCacheMemo";
import { dupKey } from "./counterpartyMatches";
import { compareOperationDates } from "./operationOrder";
import type { Transaction } from "../types";
import type { ZenCache } from "./zenmoneyCache";
import type { ZenTransaction } from "./zenmoney";
import { operationError, operationStatus, savedOperationsText } from "./noticeText";
import { formatNum } from "./format";
import { useDisplayStore } from "../store/useDisplayStore";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { toast, useToastStore } from "../store/useToastStore";
import { beginRuleHintCheck } from "../store/useRuleHintsStore";
import { pluralOps, pluralRu } from "./plural";
import { snapshotStores } from "./storeSnapshot";
import { useTagEditsStore } from "../store/useTagEditsStore";
import { useAccountEditsStore } from "../store/useAccountEditsStore";
import { useNewCategoriesStore } from "../store/useNewCategoriesStore";
import { useTagDeletionsStore } from "../store/useTagDeletionsStore";
import { usePlannedDeletionsStore } from "../store/usePlannedDeletionsStore";
import { usePlanActionsStore } from "../store/usePlanActionsStore";
import { useBudgetEditsStore } from "../store/useBudgetEditsStore";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";

export function operationDetail() {
  const { token, pushMode } = useZenmoneyStore.getState();
  return operationStatus(token ? pushMode : "off", useDisplayStore.getState().undoSeconds);
}

/** «Операция удалена», «Удалены 3 операции», «Удалено 12 операций». */
export function deletedText(n: number): string {
  if (n === 1) return "Операция удалена";
  return `${pluralRu(n, ["Удалена", "Удалены", "Удалено"])} ${formatNum(n)} ${pluralOps(n)}`;
}

/**
 * Удалить операции и предложить отмену.
 *
 * Удаление и так обратимо — операция прячется, а не стирается, — но вместе с
 * ней снимаются её неотправленные правки, а черновик (ещё не отправленная
 * новая операция) убирается целиком. Отмена возвращает и то, и другое.
 */
export async function deleteWithUndo(ids: string[]): Promise<boolean> {
  const drafts = useDraftsStore.getState().drafts;
  const hiddenBefore = useDeletedStore.getState().deletedSet;
  ids = [...new Set(ids)].filter(id => drafts[id] || !hiddenBefore.has(id));
  if (!ids.length) return false;
  const draftCopies = ids.filter((id) => drafts[id]).map((id) => drafts[id]);
  const synced = ids.filter((id) => !drafts[id]);
  const edits = useEditsStore.getState().snapshot(synced);

  try {
    await useDataStore.getState().deleteTransactionMany(ids);
  } catch (error) {
    toast(operationError(error, "Не удалось завершить удаление. Проверьте список операций."), {
      tone: "err", aboveModal: true,
    });
    return false;
  }

  toast(deletedText(ids.length), {
    detail: synced.length ? operationDetail() : "Удаление не требует отправки",
    undoMessage: ids.length === 1 ? "Операция восстановлена" :
      `${pluralRu(ids.length, ["Восстановлена", "Восстановлены", "Восстановлено"])} ${formatNum(ids.length)} ${pluralOps(ids.length)}`,
    undo: async () => {
      if (draftCopies.length) await useDraftsStore.getState().addMany(draftCopies);
      await useDeletedStore.getState().restoreMany(synced);
      // Удаление до облака не доехало — снимок «на случай возврата» больше
      // не нужен. Если успело доехать, операции в кэше уже нет, и снимок
      // остаётся: по нему её вернёт следующая отправка.
      await pruneSpentSnapshots(await getZenCache());
      await useEditsStore.getState().restore(edits);
      await useDataStore.getState().refresh();
    },
  });
  return true;
}

/**
 * Запомнить правки операций до изменения — вернёт функцию отмены.
 *
 * Снимок берётся ДО записи: отмена возвращает правку ровно такой, какой она
 * была, — с прежними неотправленными изменениями, а не пустой.
 */
export function editUndo(ids: readonly string[]): () => Promise<void> {
  const snap = useEditsStore.getState().snapshot(ids);
  return async () => {
    await useEditsStore.getState().restore(snap);
    await useDataStore.getState().refresh();
  };
}

/** Одна запись и одна отмена на весь набор, включая индивидуальные комментарии. */
export async function bulkEditWithUndo(
  ids: string[],
  patch: TransactionEdit,
  commentAppend?: string
): Promise<boolean> {
  if (!ids.length) return false;
  // Отправка не должна увидеть новую запись отдельно от связанных операций.
  return patch.brand
    ? zenExclusive(() => saveEdits(ids, patch, commentAppend))
    : saveEdits(ids, patch, commentAppend);
}

export interface PayeeBinding {
  payee: string;
  otherIds: string[];
  merchantId: string | null;
}

function currentLinks(cache: ZenCache) {
  const directory = useCounterpartyEditsStore.getState();
  const { drafts, resend } = useDraftsStore.getState();
  return counterpartyLinks(cache, directory.created, useEditsStore.getState().edits, drafts, resend,
    useDeletedStore.getState().deletedSet, directory.renames, directory.merges, useEditsStore.getState().bases);
}

// Как в «Без привязки», но не трогаем даже неизвестные справочнику ID.
function matchingUnlinked(cache: ZenCache, links: ReturnType<typeof currentLinks>, payee: string) {
  const key = dupKey(payee);
  const rows = new Map<string, Transaction>();
  for (const tx of useDataStore.getState().transactions) {
    if (tx.brand || (tx.kind === "transfer" && tx.category !== "Долг")) continue;
    const name = links.payees.get(tx.id);
    if (name && dupKey(name) === key) rows.set(tx.id, tx);
  }
  for (const tx of cache.transactions) {
    if (tx.merchant && !links.draftIds.has(tx.id)) rows.delete(tx.id);
  }
  const { drafts } = useDraftsStore.getState();
  for (const id of links.draftIds) if (drafts[id]?.merchant) rows.delete(id);
  return rows;
}

export function otherUnlinkedOperations(id: string, payee: string) {
  const cache = peekZenCache();
  if (!cache) return [];
  const rows = matchingUnlinked(cache, currentLinks(cache), payee);
  if (!rows.delete(id)) return [];
  return [...rows.values()].sort((a, b) => compareOperationDates(b, a));
}

/** Вызывается внутри zenExclusive, в том числе из сохранения черновика. */
export function saveCardBinding(id: string, patch: TransactionEdit, binding: PayeeBinding, draft?: ZenTransaction) {
  return saveEdits([id, ...binding.otherIds], patch, undefined, { ...binding, id, draft });
}

async function saveEdits(ids: string[], patch: TransactionEdit, commentAppend?: string,
  card?: PayeeBinding & { id: string; draft?: ZenTransaction }) {
  const title = patch.brand?.trim();
  const cache = title ? await getZenCache() : null;
  const edits = useEditsStore.getState();
  const directory = useCounterpartyEditsStore.getState();
  const { drafts, addMany } = useDraftsStore.getState();
  const match = title && cache ? bulkCounterparty(title, cache, directory) : null;
  const added = match?.added;
  if (title && cache && !match) {
    toast("Сначала завершите правку контрагента в справочнике.", { tone: "err", aboveModal: true });
    return false;
  }
  const links = cache && match ? currentLinks(cache) : null;
  if (card) {
    const eligible = cache && links && matchingUnlinked(cache, links, card.payee);
    if (!eligible || !match || (match.added ? null : match.id) !== card.merchantId ||
        links?.draftIds.has(card.id) !== !!card.draft || ids.some(id => !eligible.has(id))) {
      toast("Операции или справочник изменились. Проверьте привязку заново.", { tone: "err", aboveModal: true });
      return false;
    }
  }
  let draftIds = new Set<string>();
  const keep = new Set<string>();
  if (cache && match && links) {
    // У перевода между своими счетами нет контрагента. В смешанной выборке
    // к нему применим только остальные поля. Смена типа или счетов — отдельная правка.
    if (!patch.kind && patch.outcomeAccount === undefined && patch.incomeAccount === undefined) {
      const selected = new Set(ids);
      for (const tx of useDataStore.getState().transactions) {
        if (tx.kind === "transfer" && tx.category !== "Долг" && selected.has(tx.id)) keep.add(tx.id);
      }
      if (keep.size === selected.size) {
        toast("У переводов между своими счетами нет контрагента.", { tone: "err", aboveModal: true });
        return false;
      }
    }
    draftIds = links.draftIds;
    const keepCurrentLink = (id: string) => {
      for (const tx of links.byMerchant.get(id) ?? []) {
        const previous = edits.bases[tx]?.brand?.selectedMerchantId;
        if (!previous || previous === id) keep.add(tx);
      }
    };
    keepCurrentLink(match.id);
    // При повторном сохранении одноимённой записи оставляем её прежний ID.
    for (const m of cache.merchants) {
      if (m.id !== match.id && (directory.renames[m.id] ?? m.title).trim() === match.title) {
        keepCurrentLink(m.id);
      }
    }
    patch = { ...patch, brand: match.title };
  }
  // Не отправляем пустую правку, если ссылка и так ведёт к выбранной записи.
  const rest = { ...patch };
  delete rest.brand;
  const changed = keep.size && !commentAppend && !Object.keys(rest).length
    ? ids.filter(id => !keep.has(id)) : ids;
  const n = changed.length;
  if (!n) {
    toast("Контрагент уже назначен.", { duration: 5000 });
    return true;
  }
  const comments = commentAppend
    ? new Map(useDataStore.getState().transactions.map(t => [t.id, t.comment]))
    : undefined;
  const patches: Record<string, TransactionEdit> = {};
  const draftPatches: Record<string, TransactionEdit> = {};
  for (const id of changed) {
    // Дата, сумма, комментарий и прочие правки относятся только к открытой карточке.
    const fields = card && id !== card.id ? { brand: patch.brand } : keep.has(id) ? rest : patch;
    const current = comments?.get(id)?.trim();
    const target = draftIds.has(id) ? draftPatches : patches;
    target[id] = commentAppend
      ? { ...fields, comment: current ? `${current} ${commentAppend}` : commentAppend }
      : fields;
  }

  // Черновики отправляются целиком. Отдельная правка поверх черновика
  // не меняет его merchant, поэтому применяем к нему тот же сборщик сразу.
  const before = Object.keys(draftPatches).map(id => drafts[id]);
  let updated: typeof before = [];
  if (card && match) {
    updated = before.map(draft => ({
      ...(draft.id === card.id && card.draft ? card.draft : draft), merchant: match.id,
    }));
  } else if (cache && before.length) {
    const built = buildPushItems(draftPatches, { ...cache, transactions: before },
      undefined, undefined, added ? [...directory.created, added] : directory.created, directory.renames);
    if (built.toPush.length !== before.length) {
      toast(built.skipped[0]?.reason ?? "Не удалось изменить черновик.", {tone: "err", aboveModal: true});
      return false;
    }
    updated = built.toPush.map(({ id, zen }) => {
      if (match && draftPatches[id].brand) zen.merchant = match.id;
      return zen;
    });
  }
  const patchIds = Object.keys(patches);
  const saved = edits.snapshot(patchIds);
  const checkHints = patchIds.length && (patch.brand || patch.category || patch.categoryFull || patch.subcategory !== undefined)
    ? beginRuleHintCheck() : null;
  const restore = async () => {
    if (patchIds.length) await edits.restore(saved);
    if (before.length) await addMany(before);
    if (added) await directory.removeManyNew([added.id]);
  };
  try {
    if (added) await directory.addNew(added);
    if (updated.length) await addMany(updated);
    if (patchIds.length) await edits.setEditEach(patches, "user", match?.id);
  } catch (error) {
    if (added || before.length) await restore();
    throw error;
  }
  const hints = checkHints?.();
  const undo = async () => {
    if (added || before.length) await zenExclusive(restore);
    else await restore();
    await hints?.undo().catch(() => { /* Операция уже восстановлена. */ });
    await useDataStore.getState().refresh();
  };

  // Плашка удерживает автоотправку уже во время пересчёта списка.
  const seen = patch.unseen === false && !commentAppend && Object.keys(patch).length === 1;
  toast(seen ? (n === 1 ? "Операция отмечена как просмотренная" : `Просмотрено: ${formatNum(n)} ${pluralOps(n)}`) : savedOperationsText(n), {
    detail: operationDetail(), undo,
    undoMessage: seen ? "Отметка о просмотре снята" : n === 1 ? "Изменение отменено" : "Изменения отменены",
  });
  if (hints) {
    const notice = useToastStore.getState().toast;
    void hints.suggestion().then(rule => {
      if (rule && notice && notice === useToastStore.getState().toast) {
        useToastStore.setState({ toast: { ...notice, rule, duration: notice.undo ? notice.duration : 8000 } });
      }
    }).catch(() => { /* Ошибка чтения подсказок не мешает сохранению операции. */ });
  }
  await useDataStore.getState().refresh();
  return true;
}

/**
 * Хранилища всего, что ждёт отправки в Дзен-мани, — для «Отменить» после
 * «Откатить все изменения»: откат задевает их все разом.
 */
export async function snapshotPending(): Promise<() => Promise<void>> {
  return snapshotStores([
    [useEditsStore, EDIT_STORE_KEYS],
    [useDraftsStore, ["pendingTransactions"]],
    [useDeletedStore, ["deletedTransactions", "deletionConflicts", "deletedTransactionsAt"]],
    [useTagEditsStore, ["tagEdits"]],
    [useAccountEditsStore, ["accountEdits"]],
    [useNewCategoriesStore, ["newCategories"]],
    [useTagDeletionsStore, ["tagDeletions"]],
    [usePlannedDeletionsStore, ["plannedDeletions"]],
    [usePlanActionsStore, ["planActions"]],
    [useBudgetEditsStore, ["budgetEdits"]],
    [useCounterpartyEditsStore, ["counterpartyEdits"]],
  ]);
}
