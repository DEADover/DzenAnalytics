/** Для каждой группы полей сравниваем исходную, локальную и облачную
 * версии. Время на разных устройствах не определяет, чью правку сохранить.
 * Конфликт хранится вместе с исходной версией и переживает перезагрузку. */
import type { EditableField, TransactionEdit } from "../store/useEditsStore";
import type { Transaction } from "../types";

export interface FieldBase {
  /** Исходная привязка. В старых снимках есть только название. */
  baseMerchantId?: string | null;
  /** Для точной привязки повторно проверяем этот id перед отправкой. */
  exactMerchantId?: string;
  /** Ручной выбор не должен перейти к другому дублю за время до отправки. */
  selectedMerchantId?: string;
  /** Значение поля в облаке, поверх которого сделана правка. */
  base: unknown;
  /** Когда поле правили здесь, мс. */
  at: number;
}

export interface EditConflict {
  fields: EditableField[];
  cloud: TransactionEdit;
  cloudMerchantId?: string | null;
  /** Последняя локальная версия до удаления в облаке. */
  deleted?: Transaction;
}

export const CONFLICT_REASON = "На другом устройстве операцию изменили или удалили. Выберите действие в очереди отправки.";
export type EditBase = Partial<Record<EditableField, FieldBase>> & { conflict?: EditConflict };
export type EditBases = Record<string, EditBase>;

export function pinnedMerchantId(base?: EditBase): string | undefined {
  return base?.brand?.selectedMerchantId ?? base?.brand?.exactMerchantId;
}

/** Одна операция требует одного решения, даже если её правили перед удалением. */
export function pendingConflictIds(edits: Record<string, TransactionEdit>, bases: EditBases, removals: Record<string, unknown>) {
  const ids = new Set(Object.keys(removals));
  for (const id of Object.keys(edits)) if (bases[id]?.conflict) ids.add(id);
  return [...ids];
}

/**
 * Поля, которые снимаются только вместе: оставить подкатегорию от правки при
 * категории с телефона — получить операцию, которой нет ни там, ни здесь.
 */
const GROUPS: readonly (readonly EditableField[])[] = [
  ["category", "subcategory", "categoryFull"],
  [
    "kind",
    "amount",
    "currency",
    "account",
    "accountId",
    "accountKey",
    "outcomeAccount",
    "outcomeAccountId",
    "outcomeAccountKey",
    "incomeAccount",
    "incomeAccountId",
    "incomeAccountKey",
    "incomeAmount",
    "incomeCurrency",
  ],
  ["date", "createdAt"],
  ["payee", "brand"],
];

export const groupOf = (f: EditableField): readonly EditableField[] => GROUPS.find((g) => g.includes(f)) ?? [f];

const same = (a: unknown, b: unknown) =>
  a === b || ((a ?? "") === "" && (b ?? "") === "") || JSON.stringify(a) === JSON.stringify(b);

/**
 * Запомнить версию для полей патча. Поле, которое уже правили, сохраняет
 * прежнюю версию: правка по-прежнему сделана поверх неё, человек облачного
 * изменения не видел. Время — новое. Операции нет в данных (черновик) —
 * сравнивать не с чем, ничего не пишем.
 */
export function recordBases(
  bases: EditBases,
  id: string,
  patch: TransactionEdit,
  server: Transaction | undefined,
  now: number
): EditBases {
  if (!server) return bases;
  const fields = Object.keys(patch) as EditableField[];
  if (fields.length === 0) return bases;
  const prev = bases[id] ?? {};
  const cur = { ...prev };
  for (const f of fields) {
    for (const key of groupOf(f)) {
      const field = cur[key];
      if (field && key !== f) continue;
      const next: FieldBase = { base: field ? field.base : server[key], at: now };
      if (key === "brand") {
        // Сохраняем исходный ID при повторной правке. Старому снимку
        // с одним названием нельзя приписывать сегодняшнюю привязку.
        if (field) next.baseMerchantId = field.baseMerchantId;
        else if (server.originalMerchantId || !server.brand) next.baseMerchantId = server.originalMerchantId ?? null;
      }
      cur[key] = next;
    }
  }
  return { ...bases, [id]: cur };
}

export function forgetBases(bases: EditBases, ids: readonly string[]): EditBases {
  if (!ids.some((id) => bases[id])) return bases;
  const next = { ...bases };
  for (const id of ids) delete next[id];
  return next;
}

/** Fields that already have the requested value in the cloud. */
export function confirmedFields(edit: TransactionEdit, server: Transaction): EditableField[] {
  const matches = (field: EditableField) => {
    if (!(field in edit)) return true;
    if (field === "extraCategories") return same(edit[field] ?? [], server[field] ?? []);
    return same(edit[field], server[field]);
  };
  return (Object.keys(edit) as EditableField[]).filter((field) => groupOf(field).every(matches));
}

/** Проверяем и связанные поля. Например, изменение валюты делает опасной
 * отправку суммы, введённой ещё в старой валюте. */
export function compareEdit(edit: TransactionEdit, base: EditBase, server: Transaction) {
  const confirmed = new Set(confirmedFields(edit, server));
  // Одинаковое название у двух записей не подтверждает выбранную привязку.
  const target = pinnedMerchantId(base);
  const otherMerchant = !!target && !!edit.brand && server.originalMerchantId !== target;
  const previous = base.brand?.baseMerchantId;
  const changedMerchant = previous !== undefined && previous !== (server.originalMerchantId ?? null);
  if (otherMerchant) {
    for (const key of groupOf("brand")) confirmed.delete(key);
  }
  const disputed = new Set<EditableField>();
  for (const f of Object.keys(edit) as EditableField[]) {
    const group = groupOf(f);
    if (base.conflict?.fields.includes(f) || (!confirmed.has(f) && group.some(key => {
      const field = base[key];
      if (!field) return false;
      const normalize = (v: unknown) => key === "extraCategories" ? v ?? [] : v;
      return ((key === "brand" && changedMerchant) || !same(normalize(field.base), normalize(server[key]))) &&
        ((key === "brand" && otherMerchant) ||
          !(key in edit) || !same(normalize(edit[key]), normalize(server[key])));
    }))) {
      for (const key of group) {
        disputed.add(key);
        confirmed.delete(key);
      }
    }
  }
  const fields = [...disputed];
  const conflict = fields.length ? {
    fields,
    cloud: Object.fromEntries(fields.map(f => [f, server[f]])) as TransactionEdit,
    ...(disputed.has("brand") && { cloudMerchantId: server.originalMerchantId ?? null }),
  } : undefined;
  return { confirmed, conflict };
}

/** Сохраняем поля вне конфликта. При выборе своей версии следующая
 * отправка обязана сравнить данные заново именно с показанной версией. */
export function resolveEdit(edit: TransactionEdit, base: EditBase, choice: "local" | "cloud") {
  const next = { ...edit };
  const origin = { ...base };
  const conflict = origin.conflict;
  if (conflict) {
    for (const f of conflict.fields) {
      if (choice === "local") origin[f] = {
        ...origin[f], base: conflict.cloud[f], at: Date.now(),
        ...(f === "brand" && { baseMerchantId: conflict.cloudMerchantId }),
      };
      else {
        delete origin[f];
        delete next[f];
      }
    }
    delete origin.conflict;
  }
  return { edit: next, base: origin };
}
