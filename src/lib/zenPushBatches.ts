import type { PushPayload, ZenTransaction } from "./zenmoney";
import { sameEntry } from "./pushQueue";

export const ZEN_PUSH_MAX_BYTES = 250_000;
export const ZEN_PUSH_MAX_TRANSACTIONS = 100;

const encoder = new TextEncoder();
// Запас для обеих меток времени, которые pushDiff добавляет к телу запроса.
const envelopeBytes = JSON.stringify({
  currentClientTimestamp: Number.MAX_SAFE_INTEGER,
  serverTimestamp: Number.MAX_SAFE_INTEGER,
}).length;

export interface ZenPushBatch {
  payload: PushPayload;
  /** Идентификаторы правил и отдельных дат, изменения которых идут с порцией. */
  planChangeIds: string[];
  /** Исходная версия строки для одиночной досылки после сверки. */
  retryBase?: ZenTransaction;
}

/** После 500 можно сверить независимые обновления с неизменными ID.
 * Создание, пересоздание, планы и изменения справочников здесь не разделяем. */
export function canCheckEdits(batch: ZenPushBatch, edited: ReadonlySet<string>, independent: ReadonlySet<string>) {
  const rows = batch.payload.transaction ?? [];
  return rows.length > 1 && !batch.planChangeIds.length &&
    Object.keys(batch.payload).every((key) => key === "transaction") &&
    rows.every((row) => edited.has(row.id) && independent.has(row.id));
}

/** Порядок полей в JSON не важен. У принятой правки сервер ставит свой changed. */
export function sameTransaction(a: ZenTransaction, b: ZenTransaction | undefined, ignoreStamp = false) {
  if (!b || b.deleted) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof ZenTransaction)[]);
  for (const key of keys) {
    if (ignoreStamp && key === "changed") continue;
    // Облако может вернуть прежние повторы ID. Первую категорию и
    // порядок остальных при сверке по-прежнему учитываем.
    if (key === "tag" && a.tag && b.tag) {
      if (!sameEntry([...new Set(a.tag)], [...new Set(b.tag)])) return false;
      continue;
    }
    if (!sameEntry(a[key], b[key])) return false;
  }
  return true;
}

/** Проверяем именно отправленные изменения. Сервер выставляет changed сам,
 * а правка другого поля на втором устройстве не отменяет нашу. */
export function appliedChanges(before: ZenTransaction, sent: ZenTransaction, remote: ZenTransaction) {
  if (remote.deleted || remote.id !== sent.id) return false;
  const keys = Object.keys(sent) as (keyof ZenTransaction)[];
  return keys.every(key => {
    if (key === "changed" || sameEntry(before[key], sent[key])) return true;
    if (key === "tag") return sameEntry([...new Set(sent.tag)], [...new Set(remote.tag)]);
    return sameEntry(sent[key], remote[key]);
  });
}

/** После одновременных записей можно один раз дослать независимую
 * правку. Сначала вызывающий проверяет смысловые группы (сумма и валюта
 * и т. п.). Здесь дополнительно защищаем исходные поля API и банковские ID. */
export function mergeConcurrentChanges(before: ZenTransaction, sent: ZenTransaction, remote: ZenTransaction) {
  if (remote.deleted || remote.id !== sent.id || before.id !== sent.id) return;
  const keys = (Object.keys(sent) as (keyof ZenTransaction)[]).filter(key => key !== "changed");
  const local = keys.filter(key => !sameEntry(before[key], sent[key]));
  if (!local.length || local.some(key => !sameEntry(before[key], remote[key]))) return;
  // Не повторяем запрос, если сервер просто не принял новое значение.
  if (!keys.some(key => !sameEntry(before[key], remote[key]))) return;
  return {
    ...remote,
    ...Object.fromEntries(local.map(key => [key, sent[key]])),
    changed: Math.floor(Date.now() / 1000),
  };
}

export function reconcileEdits(rows: ZenTransaction[], before: ZenTransaction[], cloud: ZenTransaction[]) {
  const originals = new Map(before.map((tx) => [tx.id, tx]));
  const current = new Map(cloud.map((tx) => [tx.id, tx]));
  const confirmed: ZenTransaction[] = [];
  const retry: ZenPushBatch[] = [];
  const conflicts: string[] = [];
  for (const row of rows) {
    const remote = current.get(row.id);
    const base = originals.get(row.id);
    if (remote && sameTransaction(row, remote, true)) confirmed.push(remote);
    else if (base && sameTransaction(base, remote)) {
      retry.push({ payload: { transaction: [row] }, planChangeIds: [], retryBase: base });
    } else conflicts.push(row.id);
  }
  return { confirmed, retry, conflicts };
}

interface Dependencies {
  /** Пересозданная операция и удаление старого ID должны уехать вместе. */
  recreatedFrom: ReadonlyMap<string, string>;
  planByMarker: ReadonlyMap<string, string>;
  /** Только изменения дат при смене расписания. Обычные удаления идут последними. */
  rescheduledMarkers: ReadonlySet<string>;
  /** Операции, которым ставим связь с уже существующей датой. */
  linkedTransactions: ReadonlyMap<string, string>;
}

type Section = keyof PushPayload;
type Entry = NonNullable<PushPayload[Section]>[number];

/** Справочники предшествуют операциям, которые на них ссылаются. */
const DICTIONARIES = ["account", "tag", "merchant", "budget"] as const;

export function splitZenPush(payload: PushPayload, deps: Dependencies): ZenPushBatch[] {
  const planGroups = new Map<string, PushPayload>();
  const updatedMarkers = new Set((payload.reminderMarker ?? []).map((marker) => marker.id));
  const updatedRules = new Set((payload.reminder ?? []).map((rule) => rule.id));
  for (const id of deps.rescheduledMarkers) {
    const planId = deps.planByMarker.get(id);
    if (planId) updatedRules.add(planId);
  }
  const keyForMarker = (markerId: string, planId: string) => updatedRules.has(planId) ? planId : markerId;
  const getPlan = (id: string) => {
    let group = planGroups.get(id);
    if (!group) {
      group = {};
      planGroups.set(id, group);
    }
    return group;
  };
  for (const reminder of payload.reminder ?? []) {
    (getPlan(reminder.id).reminder ??= []).push(reminder);
  }
  for (const marker of payload.reminderMarker ?? []) {
    (getPlan(keyForMarker(marker.id, marker.reminder)).reminderMarker ??= []).push(marker);
  }

  const pairedDeletions = new Set<string>();
  const txDeletions = new Map((payload.deletion ?? [])
    .filter((e) => e.object === "transaction").map((e) => [e.id, e]));
  for (const deletion of payload.deletion ?? []) {
    if (deletion.object !== "reminderMarker" || !deps.rescheduledMarkers.has(deletion.id)) continue;
    const planId = deps.planByMarker.get(deletion.id);
    if (!planId) continue;
    (getPlan(planId).deletion ??= []).push(deletion);
    pairedDeletions.add(`reminderMarker:${deletion.id}`);
  }

  const transactions: PushPayload[] = [];
  for (const tx of payload.transaction ?? []) {
    const markerId = deps.linkedTransactions.get(tx.id) ?? tx.reminderMarker;
    const planId = markerId ? deps.planByMarker.get(markerId) : undefined;
    const key = planId && markerId && (updatedMarkers.has(markerId) || deps.linkedTransactions.has(tx.id))
      ? keyForMarker(markerId, planId)
      : undefined;
    const group = key ? getPlan(key) : {};
    (group.transaction ??= []).push(tx);
    const oldId = deps.recreatedFrom.get(tx.id);
    const deletion = oldId ? txDeletions.get(oldId) : undefined;
    if (deletion) {
      (group.deletion ??= []).push(deletion);
      pairedDeletions.add(`transaction:${deletion.id}`);
    }
    if (!key) transactions.push(group);
  }

  // Пока всё помещается, сохраняем прежний общий запрос, включая порядок
  // операций и совместную отправку с их справочниками.
  const sectionsWithItems = Object.entries(payload).filter(([key, rows]) => key === "transaction" || rows.length > 0);
  const original = Object.fromEntries(sectionsWithItems) as PushPayload;
  const entries = sectionsWithItems.reduce((sum, [, rows]) => sum + rows.length, 0);
  if (
    entries <= ZEN_PUSH_MAX_TRANSACTIONS &&
    envelopeBytes + encoder.encode(JSON.stringify(original)).length - 1 <= ZEN_PUSH_MAX_BYTES
  ) {
    return [{ payload: original, planChangeIds: [...planGroups.keys()] }];
  }

  const batches: ZenPushBatch[] = [];
  let sections = new Map<Section, Entry[]>();
  let planChangeIds: string[] = [];
  let bytes = envelopeBytes;
  let count = 0;
  const flush = () => {
    if (sections.size === 0) return;
    batches.push({ payload: Object.fromEntries(sections) as PushPayload, planChangeIds });
    sections = new Map();
    planChangeIds = [];
    bytes = envelopeBytes;
    count = 0;
  };
  const append = (group: PushPayload, planChangeId?: string) => {
    const parts = (Object.entries(group) as [Section, Entry[]][]).map(([key, items]) => ({
      key, items, itemBytes: encoder.encode(JSON.stringify(items)).length - 2,
    }));
    // У правила и его дат одна единица отправки. Лимит в 100 в любом случае
    // ограничивает число операций, даже когда в порции есть даты и удаления.
    const added = Math.max(1, group.transaction?.length ?? 0);
    const extraBytes = () => parts.reduce((sum, { key, itemBytes }) => (
      sum + itemBytes + (sections.has(key) ? 1 : key.length + 6)
    ), 0);
    if (count + added > ZEN_PUSH_MAX_TRANSACTIONS || bytes + extraBytes() > ZEN_PUSH_MAX_BYTES) flush();
    const nextBytes = bytes + extraBytes();
    if (added > ZEN_PUSH_MAX_TRANSACTIONS || nextBytes > ZEN_PUSH_MAX_BYTES) {
      throw new Error("Связанные изменения не помещаются в один запрос (до 100 операций и 250 КБ).");
    }
    for (const { key, items } of parts) {
      const current = sections.get(key);
      if (current) current.push(...items);
      else sections.set(key, [...items]);
    }
    if (planChangeId) planChangeIds.push(planChangeId);
    bytes = nextBytes;
    count += added;
  };

  for (const kind of DICTIONARIES) {
    for (const item of payload[kind] ?? []) append({ [kind]: [item] });
  }
  flush();
  for (const [id, group] of planGroups) append(group, id);
  for (const group of transactions) append(group);
  for (const deletion of payload.deletion ?? []) {
    if (!pairedDeletions.has(`${deletion.object}:${deletion.id}`)) append({ deletion: [deletion] });
  }
  flush();
  return batches;
}

/** После отказа валидации выделяем только независимые операции.
 * Правила, справочники и связанные удаления остаются в исходной группе.
 * Если сервер не указал ID, проверяем половины по отдельности. */
export function isolateTransaction(
  batch: ZenPushBatch,
  independent: ReadonlySet<string>,
  message: string,
  recreated: ReadonlyMap<string, string> = new Map()
): { rejected?: string; retry: ZenPushBatch[] } | null {
  const rows = batch.payload.transaction ?? [];
  const candidates = rows.filter((tx) => independent.has(tx.id));
  if (!candidates.length) return null;
  const named = /invalid object transaction\s+(?:id\s*[:=]?\s*)?["'{(]?([\w-]+)/i.exec(message)?.[1];
  const target = candidates.find((tx) => tx.id === named);
  // При смене времени старый ID удаляется одновременно с созданием нового.
  // Подмножество всегда забирает с собой обе стороны такой замены.
  const paired = new Set(candidates.map((tx) => recreated.get(tx.id)).filter(Boolean));
  const subset = (transaction: typeof rows, includeOther: boolean): ZenPushBatch => {
    const payload: PushPayload = includeOther ? { ...batch.payload, transaction } : { transaction };
    const originals = new Set(transaction.map((tx) => recreated.get(tx.id)));
    const deletion = batch.payload.deletion?.filter((d) =>
      d.object === "transaction" && paired.has(d.id) ? originals.has(d.id) : includeOther
    );
    if (deletion?.length) payload.deletion = deletion;
    else delete payload.deletion;
    return { payload, planChangeIds: includeOther ? batch.planChangeIds : [] };
  };
  const rest = subset(rows.filter((tx) => !independent.has(tx.id)), true);
  const hasItems = (part: ZenPushBatch) => Object.values(part.payload).some((items) => items.length);
  if (target || (!hasItems(rest) && candidates.length === 1)) {
    const rejected = (target ?? candidates[0]).id;
    const remainder = subset(rows.filter((tx) => tx.id !== rejected), true);
    return { rejected, retry: hasItems(remainder) ? [remainder] : [] };
  }
  if (hasItems(rest)) return { retry: [rest, subset(candidates, false)] };
  const mid = Math.ceil(candidates.length / 2);
  return { retry: [subset(candidates.slice(0, mid), false), subset(candidates.slice(mid), false)] };
}

/** Проверяем одну строку до упаковки, чтобы огромный комментарий не сорвал всю отправку. */
export function oversizedTransaction(tx: NonNullable<PushPayload["transaction"]>[number]) {
  const serialized = JSON.stringify({ transaction: [tx] });
  return serialized.length * 3 + envelopeBytes > ZEN_PUSH_MAX_BYTES &&
    encoder.encode(serialized).length + envelopeBytes - 1 > ZEN_PUSH_MAX_BYTES;
}
