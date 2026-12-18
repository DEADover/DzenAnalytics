import { openDB, type IDBPDatabase } from "idb";
import type { Transaction, CurrencyRates, ImportMeta } from "../types";

import { tabProfileId, dbNameFor } from "./profiles";
import { announceWrite, EVERYTHING_KEY, TRANSACTIONS_KEY } from "./tabChannel";

const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase> | null = null;

/**
 * База выбранного аккаунта. Имя читается один раз, при первом открытии:
 * переключение аккаунта перезагружает страницу, и в пределах одной загрузки
 * база не меняется (см. `lib/profiles`).
 */
function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    const opening: Promise<IDBPDatabase> = openDB(dbNameFor(tabProfileId()), DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains("transactions")) {
          db.createObjectStore("transactions", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta");
        }
      },
      // Другая вкладка открыла базу новой версии и ждёт нас: закрываем своё
      // соединение, иначе её обновление зависло бы, пока мы открыты. Следующее
      // обращение откроет базу заново — уже обновлённую.
      blocking(_current, _blocked, event) {
        (event.target as IDBDatabase | null)?.close();
        if (dbPromise === opening) dbPromise = null;
      },
      // Браузер закрыл соединение сам (чистка места, сбой диска): прежнее
      // обещание теперь отдаёт мёртвую базу — открываем заново при обращении.
      terminated() {
        if (dbPromise === opening) dbPromise = null;
      },
    });
    dbPromise = opening;
    // Открыть не удалось — не держим отказ до перезагрузки страницы: следующее
    // обращение попробует ещё раз.
    opening.catch(() => {
      if (dbPromise === opening) dbPromise = null;
    });
  }
  return dbPromise;
}

export async function saveTransactions(txs: Transaction[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction("transactions", "readwrite");
  // Не ждём каждую запись по очереди: на двадцати тысячах операций это
  // двадцать тысяч остановок. Пишем подряд и ждём транзакцию целиком — она
  // же откатит всё, если хоть одна запись не прошла.
  await Promise.all([tx.store.clear(), ...txs.map((t) => tx.store.put(t)), tx.done]);
  announceWrite(TRANSACTIONS_KEY);
}

/**
 * Записать целый набор данных одной транзакцией: операции и ключи настроек.
 *
 * Для восстановления из бэкапа. По одному ключу за транзакцию сбой посреди
 * (закрыли вкладку, кончилось место) оставлял смесь старого и нового: операции
 * из бэкапа, а правки и правила — прежние. Здесь либо записано всё, либо
 * ничего.
 */
export async function writeAll(data: {
  transactions?: Transaction[];
  meta: Record<string, unknown>;
}): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(["transactions", "meta"], "readwrite");
  const ops: Promise<unknown>[] = [];
  if (data.transactions) {
    const store = tx.objectStore("transactions");
    ops.push(store.clear(), ...data.transactions.map((t) => store.put(t)));
  }
  const meta = tx.objectStore("meta");
  for (const [key, value] of Object.entries(data.meta)) ops.push(meta.put(value, key));
  await Promise.all([...ops, tx.done]);
  announceWrite(EVERYTHING_KEY);
}

export async function loadTransactions(): Promise<Transaction[]> {
  const db = await getDB();
  return db.getAll("transactions");
}

export async function clearTransactions(): Promise<void> {
  const db = await getDB();
  await db.clear("transactions");
  announceWrite(TRANSACTIONS_KEY);
}

export async function saveRates(rates: CurrencyRates): Promise<void> {
  const db = await getDB();
  await db.put("meta", rates, "rates");
  announceWrite("rates");
}

export async function loadRates(): Promise<CurrencyRates | null> {
  const db = await getDB();
  return (await db.get("meta", "rates")) || null;
}

export async function saveImportMeta(meta: ImportMeta): Promise<void> {
  const db = await getDB();
  await db.put("meta", meta, "import");
  announceWrite("import");
}

export async function loadImportMeta(): Promise<ImportMeta | null> {
  const db = await getDB();
  return (await db.get("meta", "import")) || null;
}

export async function saveJSON<T>(key: string, value: T): Promise<void> {
  const db = await getDB();
  await db.put("meta", value, key);
  announceWrite(key);
}

/** Прочитать и обновить один ключ в одной транзакции. */
export async function updateJSON<T>(key: string, update: (current: T | undefined) => T): Promise<void> {
  const db = await getDB();
  const tx = db.transaction("meta", "readwrite");
  const write = tx.store.get(key).then((current: T | undefined) => tx.store.put(update(current), key));
  await Promise.all([write, tx.done]);
  announceWrite(key);
}

export async function loadJSON<T>(key: string): Promise<T | null> {
  const db = await getDB();
  return ((await db.get("meta", key)) as T) || null;
}

/**
 * Удалить все ключи meta, начинающиеся с `prefix`. Возвращает, сколько удалено.
 * Нужно для чисток вроде дневного кэша курсов, который больше не ведём.
 */
export async function deleteByPrefix(prefix: string): Promise<number> {
  const db = await getDB();
  const tx = db.transaction("meta", "readwrite");
  const keys = await tx.store.getAllKeys();
  let removed = 0;
  for (const k of keys) {
    if (typeof k === "string" && k.startsWith(prefix)) {
      await tx.store.delete(k);
      removed++;
    }
  }
  await tx.done;
  return removed;
}

/**
 * Full local wipe: clear the transactions store and EVERY meta key except the
 * given `keepKeys` (connection + preferences). This is the «удалить локальные
 * данные» path — it must remove everything derived from / tied to the imported
 * dataset (cache, server timestamp, duplicate exclusions, calibration, drafts,
 * edits, category meta, …) so nothing «resurrects» after a fresh re-sync.
 *
 * Allow-list (not block-list) on purpose: any store added later is wiped by
 * default, so this can't silently go stale the way the old per-store clear did.
 */
export async function clearAllExcept(keepKeys: string[]): Promise<void> {
  const db = await getDB();
  const keep = new Set(keepKeys);
  await db.clear("transactions");
  const tx = db.transaction("meta", "readwrite");
  const keys = await tx.store.getAllKeys();
  for (const k of keys) {
    if (!keep.has(k as string)) await tx.store.delete(k);
  }
  await tx.done;
  announceWrite(EVERYTHING_KEY);
}

/** Проверка и изменение связанных очередей в одной транзакции IndexedDB. */
export async function updateMetaTogether(keys: readonly string[], transform: (values: unknown[]) => unknown[]) {
  const db = await getDB();
  const tx = db.transaction("meta", "readwrite");
  const values = await Promise.all(keys.map(key => tx.store.get(key)));
  const next = transform(values);
  await Promise.all([...keys.map((key,i) => tx.store.put(next[i],key)), tx.done]);
  keys.forEach(announceWrite);
}
