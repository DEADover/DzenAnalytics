import type { EditConflict } from "../lib/editBases";
import { confirm } from "../store/useConfirmStore";
import type { ZenTransaction } from "../lib/zenmoney";
import { zenExclusive } from "../lib/zenLock";
import { renameCounterparty, restoreCounterparty } from "../lib/counterpartyQueue";
import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import {
  CloudOff,
  CloudDownload,
  Pencil,
  Plus,
  Trash2,
  Undo2,
  Tags,
  Users,
  Wallet,
  ChevronDown,
  ArrowRight,
  ListChecks,
  Combine,
  Store,
  UploadCloud,
  SquarePen,
  CalendarClock,
  ClipboardList,
} from "lucide-react";
import { useDataStore } from "../store/useDataStore";
import { useEditsStore, type TransactionEdit } from "../store/useEditsStore";
import { useDraftsStore } from "../store/useDraftsStore";
import { useDeletedStore } from "../store/useDeletedStore";
import { useTagEditsStore } from "../store/useTagEditsStore";
import { useAccountEditsStore } from "../store/useAccountEditsStore";
import { useNewCategoriesStore } from "../store/useNewCategoriesStore";
import { useTagDeletionsStore } from "../store/useTagDeletionsStore";
import { usePlannedDeletionsStore } from "../store/usePlannedDeletionsStore";
import { plannedCounterparties } from "../lib/unusedCounterparties";
import { usePlanActionsStore } from "../store/usePlanActionsStore";
import { useBudgetEditsStore } from "../store/useBudgetEditsStore";
import { reminderLabel } from "../lib/planSchedule";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import {
  getCategoryTagsFromCache,
  getCounterpartiesFromCache,
  getLiveAccountsFromCache,
  revertBudgetEdits,
  useZenmoneyStore,
  type CategoryTag,
  type Counterparty,
  type LiveAccount,
} from "../store/useZenmoneyStore";
import { toast } from "../store/useToastStore";
import { usePendingIssues } from "../hooks/usePendingIssues";
import { usePendingReviewStore } from "../store/usePendingReviewStore";
import { snapshotPending } from "../lib/undoable";
import { sendPendingWithNotification } from "../hooks/useSyncCommands";
import { editUndo } from "../lib/undoable";
import { EditTransactionModal } from "./EditTransactionModal";
import { tagLook, type TagLook } from "../lib/categoryColor";
import { CategoryDot } from "./CategoryDot";
import { formatNum, formatMoney, formatDate, displayPayee, monthTitle } from "../lib/format";
import { accountKindLabel, isDebtAccountType } from "../lib/accountType";
import { txAccountKey, txInKey, txOutKey } from "../lib/accountKey";
import { getAccountDirectory, useAccountDirectory } from "../hooks/useAccountDirectory";
import { pluralRu } from "../lib/plural";
import { kindLabel, kindColorClass } from "../lib/txKindStyle";
import type { Transaction } from "../types";
import { Modal, ModalBody, ModalHeader } from "./Modal";
import { SectionEmpty } from "./SectionEmpty";
import { Badge } from "./Badge";
import { Collapse } from "./Collapse";

// Which patch fields map to which human-readable «changed aspect».
/** Одна «грань» операции: какие ключи патча её задевают, как она называется и
 *  как достать её значение из транзакции. Один источник и для чипов в строке,
 *  и для раскрытого «было → стало» — они не могут разойтись. */
interface Aspect {
  keys: string[];
  label: string;
  get: (t: Transaction) => string;
  /** Чем читать сторону «было», если она не совпадает с обычным значением.
   *  Нужно там, где исходную транзакцию мог переписать производный слой. */
  getBefore?: (t: Transaction) => string;
}

const dash = (v: string | null | undefined) => (v && v.trim() ? v : "—");
const accountLabel = (key: string) => getAccountDirectory().label(key);

const ASPECTS: Aspect[] = [
  { keys: ["date"], label: "Дата", get: (t) => formatDate(t.date) },
  {
    keys: ["createdAt"],
    label: "Время",
    get: (t) =>
      t.createdAt
        ? new Date(t.createdAt).toLocaleTimeString("ru-RU", {
            hour: "2-digit",
            minute: "2-digit",
          })
        : "—",
  },
  {
    keys: ["category", "subcategory", "categoryFull"],
    label: "Категория",
    get: (t) => dash(t.categoryFull),
    // «Было» — категория от Дзен-мани. В `transactionsRaw` её мог переписать
    // слой правил, и тогда правка, записанная кнопкой «Применить правила»,
    // сравнивалась бы сама с собой и не показывалась в списке на отправку —
    // хотя в облако уедет именно смена категории. Тот же расчёт, что в
    // `buildRulePlan`.
    getBefore: (t) => dash(t.categoryFullOriginal || t.categoryFull),
  },
  {
    keys: ["extraCategories"],
    label: "Теги",
    // Вторые категории операции (#69): без этой грани правка тегов уезжала бы
    // в облако, а в списке на отправку не показывалась вовсе.
    get: (t) => dash((t.extraCategories ?? []).join(", ")),
  },
  { keys: ["payee", "brand"], label: "Контрагент", get: (t) => dash(displayPayee(t)) },
  { keys: ["unseen"], label: "Статус", get: t => t.unseen ? "Не просмотрено" : "Просмотрено" },
  { keys: ["comment"], label: "Комментарий", get: (t) => dash(t.comment) },
  {
    keys: ["amount", "currency"],
    label: "Сумма",
    get: (t) => formatMoney(t.amount, t.currency),
  },
  { keys: ["kind"], label: "Тип", get: (t) => kindLabel(t.kind) },
  // Счета — подписью из справочника: перенос между тёзками иначе читался бы
  // как «Т-Банк → Т-Банк».
  {
    keys: ["account", "accountId", "accountKey"],
    label: "Счёт",
    get: (t) => dash(t.account && accountLabel(txAccountKey(t))),
  },
  {
    keys: ["outcomeAccount", "outcomeAccountId", "outcomeAccountKey"],
    label: "Счёт списания",
    get: (t) => dash(t.outcomeAccount && accountLabel(txOutKey(t))),
  },
  {
    keys: ["incomeAccount", "incomeAccountId", "incomeAccountKey"],
    label: "Счёт зачисления",
    get: (t) => dash(t.incomeAccount && accountLabel(txInKey(t))),
  },
  {
    keys: ["incomeAmount", "incomeCurrency"],
    label: "Сумма зачисления",
    get: (t) => formatMoney(t.incomeAmount, t.incomeCurrency),
  },
];

/** Строка раскрытого сравнения: поле, было, стало. */
export interface FieldDiff {
  label: string;
  from: string;
  to: string;
}

/** Что именно поменялось: сравниваем исходную транзакцию с той, что видна
 *  сейчас (с наложенной правкой). Грани, где значение фактически не изменилось,
 *  отбрасываем — патч иногда несёт поля, которых пользователь не трогал. */
function diffOf(before: Transaction | undefined, after: Transaction, patch: TransactionEdit): FieldDiff[] {
  const touched = new Set(Object.keys(patch));
  const out: FieldDiff[] = [];
  for (const a of ASPECTS) {
    if (!a.keys.some((k) => touched.has(k))) continue;
    const to = a.get(after);
    const from = before ? (a.getBefore ?? a.get)(before) : "—";
    if (from === to) continue;
    out.push({ label: a.label, from, to });
  }
  return out;
}

/** Подписи изменённых полей — чипами в свёрнутой строке. */
function changedFields(diff: FieldDiff[]): string[] {
  return diff.map((d) => d.label);
}

export function PendingChangesHost() {
  const { review, close } = usePendingReviewStore();
  return review && <PendingChangesModal key={review.editId} editId={review.editId} onClose={close} />;
}

/**
 * Local pending changes that haven't been pushed to Zenmoney yet — edits,
 * newly-created drafts, and local deletions. Each can be reverted (rolled back)
 * individually, or all at once. Purely local: reverting never touches the cloud.
 */
function PendingChangesModal({ onClose, editId }: { onClose: () => void; editId?: string }) {
  const transactions = useDataStore((s) => s.transactions);
  const transactionsRaw = useDataStore((s) => s.transactionsRaw);
  const refresh = useDataStore((s) => s.refresh);
  const deleteTransaction = useDataStore((s) => s.deleteTransaction);

  const edits = useEditsStore((s) => s.edits);
  const bases = useEditsStore(s => s.bases);
  const clearEdit = useEditsStore((s) => s.clearEdit);
  const clearAllEdits = useEditsStore((s) => s.clearAll);
  const drafts = useDraftsStore((s) => s.drafts);
  const clearAllDrafts = useDraftsStore((s) => s.clearAll);
  const deletionConflicts = useDeletedStore(s => s.conflicts);
  const deletedIds = useDeletedStore((s) => s.deletedIds);
  const restoreDeleted = useDeletedStore((s) => s.restore);
  const restoreManyDeleted = useDeletedStore((s) => s.restoreMany);

  // Справочники (issue #50): раньше их правки уходили в тот же push, но в этом
  // списке не показывались — отменить одну из них точечно было нельзя, только
  // «сбросить всё» в самом справочнике.
  const tagEdits = useTagEditsStore((s) => s.edits);
  const newCats = useNewCategoriesStore((s) => s.items);
  const tagDeletions = useTagDeletionsStore((s) => s.deletions);
  const plannedDeletions = usePlannedDeletionsStore((s) => s.deletions);
  const planActions = usePlanActionsStore((s) => s.actions);
  const budgetEdits = useBudgetEditsStore((s) => s.edits);
  const base = useDataStore((s) => s.rates.base);
  const cpRenames = useCounterpartyEditsStore((s) => s.renames);
  const cpCreated = useCounterpartyEditsStore((s) => s.created);
  const cpDeleted = useCounterpartyEditsStore((s) => s.deleted);
  const cpMerges = useCounterpartyEditsStore((s) => s.merges);

  // Названия берём из кэша: правки хранятся по id, а показать надо человеку.
  const [cacheTags, setCacheTags] = useState<CategoryTag[]>([]);
  const [cacheCps, setCacheCps] = useState<Counterparty[]>([]);
  const [cacheAccounts, setCacheAccounts] = useState<LiveAccount[]>([]);
  const accountEdits = useAccountEditsStore((s) => s.edits);
  useEffect(() => {
    let alive = true;
    getCategoryTagsFromCache().then((t) => alive && setCacheTags(t ?? []));
    getCounterpartiesFromCache().then((c) => alive && setCacheCps(c ?? []));
    getLiveAccountsFromCache().then((a) => alive && setCacheAccounts(a ?? []));
    return () => {
      alive = false;
    };
  }, []);
  const tagTitle = useMemo(() => {
    const m = new Map(cacheTags.map((t) => [t.id, t.title]));
    for (const c of newCats) m.set(c.id, c.title);
    return (id: string) => m.get(id) ?? "Категория удалена из Дзен-мани";
  }, [cacheTags, newCats]);
  const cpTitle = useMemo(() => {
    const m = new Map(cacheCps.map((c) => [c.id, c.title]));
    for (const c of cpCreated) m.set(c.id, c.title);
    return (id: string) => m.get(id) ?? "Контрагент удалён из Дзен-мани";
  }, [cacheCps, cpCreated]);

  // Аккордеон: раскрыта максимум одна строка — иначе список из десятка правок
  // превращается в простыню, а сравнивать всё равно удобнее по одной.
  const token = useZenmoneyStore((s) => s.token);
  const pushing = useZenmoneyStore((s) => s.pushStatus) === "syncing";

  // Полноценный редактор операции прямо из списка: увидел странную правку —
  // открыл и поправил, не выходя в ленту и не ища строку заново (issue #50).
  const [editing, setEditing] = useState<Transaction | null>(() =>
    editId && !bases[editId]?.conflict && (drafts[editId] || edits[editId]) ? transactions.find((t) => t.id === editId) ?? null : null
  );

  const [openKey, setOpenKey] = useState<string | null>(null);
  const toggle = (key: string) => setOpenKey((cur) => (cur === key ? null : key));

  const byId = useMemo(
    () => new Map(transactions.map((t) => [t.id, t])),
    [transactions]
  );
  const rawById = useMemo(
    () => new Map(transactionsRaw.map((t) => [t.id, t])),
    [transactionsRaw]
  );

  const editItems = useMemo(
    () =>
      Object.keys(edits)
        .map((id) => {
          const lost = bases[id]?.conflict?.deleted;
          const tx = lost ? { ...lost, ...edits[id] } : byId.get(id);
          if (!tx) return null;
          return { id, tx, diff: diffOf(rawById.get(id), tx, edits[id]) };
        })
        .filter((x): x is { id: string; tx: Transaction; diff: FieldDiff[] } => !!x),
    [edits, bases, byId, rawById]
  );
  const draftItems = useMemo(
    () => Object.keys(drafts).map((id) => byId.get(id)).filter((t): t is Transaction => !!t),
    [drafts, byId]
  );
  // Считаем по текущей очереди: подсказка видна и после перезагрузки,
  // а после исправления исчезает сразу, до следующей отправки.
  const dir = useAccountDirectory();
  const problems = usePendingIssues();
  const debtIds = useMemo(() => {
    const debt = (key: string) => isDebtAccountType(dir.byKey.get(key)?.type);
    const invalid = (tx: Transaction) => tx.kind === "transfer"
      ? debt(txOutKey(tx)) && debt(txInKey(tx))
      : debt(txAccountKey(tx));
    const ids = new Set<string>();
    for (const tx of draftItems) if (invalid(tx)) ids.add(tx.id);
    for (const { tx } of editItems) if (invalid(tx)) ids.add(tx.id);
    return ids;
  }, [dir, draftItems, editItems]);
  const invalidIds = new Set([...problems.keys(), ...debtIds]);
  const deletedItems = useMemo(
    () => deletedIds.map((id) => rawById.get(id)).filter((t): t is Transaction => !!t),
    [deletedIds, rawById]
  );

  /** Одна строка списка справочника: что поменяли и как это отменить. */
  type DictAction = "create" | "edit" | "merge" | "delete";

  interface DictItem {
    locked?: boolean;
    key: string;
    action: DictAction;
    title: string;
    note: string;
    /** «Было → стало» — есть только у правок, у создания/удаления его нет. */
    diff?: FieldDiff[];
    /** Кружок категории — у строк бюджета, где заголовок — путь «Еда › Кафе». */
    dot?: { category: string; parent?: string; look?: TagLook };
    revert: () => Promise<void>;
  }

  const categoryItems = useMemo<DictItem[]>(() => {
    const out: DictItem[] = [];
    // Dot from the category itself: a title lookup could hit a namesake.
    const byId = new Map(
      [...cacheTags, ...newCats].map((t) => [t.id, { ...t, ...tagEdits[t.id] }])
    );
    const dotOf = (id: string, category: string): DictItem["dot"] => {
      const t = byId.get(id);
      return t && { category, look: tagLook(t, t.parent ? byId.get(t.parent) : undefined) };
    };
    for (const c of newCats) {
      out.push({
        key: `new:${c.id}`,
        action: "create",
        title: c.title,
        dot: dotOf(c.id, c.title),
        note: c.parent ? "Новая подкатегория" : "Новая категория",
        revert: () => useNewCategoriesStore.getState().remove(c.id),
      });
    }
    for (const [id, patch] of Object.entries(tagEdits)) {
      const was = cacheTags.find((t) => t.id === id);
      const diff: FieldDiff[] = [];
      const yesNo = (v: boolean | undefined | null) => (v ? "Да" : "Нет");
      if (patch.title !== undefined)
        diff.push({ label: "Название", from: was?.title ?? "—", to: patch.title });
      if (patch.parent !== undefined)
        diff.push({
          label: "Родитель",
          from: was?.parent ? tagTitle(was.parent) : "Верхний уровень",
          to: patch.parent ? tagTitle(patch.parent) : "Верхний уровень",
        });
      if (patch.showOutcome !== undefined)
        diff.push({ label: "Расходная", from: yesNo(was?.showOutcome), to: yesNo(patch.showOutcome) });
      if (patch.showIncome !== undefined)
        diff.push({ label: "Доходная", from: yesNo(was?.showIncome), to: yesNo(patch.showIncome) });
      if (patch.archive !== undefined)
        diff.push({
          label: "Статус",
          from: was ? (was.archive ? "Архив" : "Активная") : "—",
          to: patch.archive ? "Архив" : "Активная",
        });
      if (patch.required !== undefined)
        diff.push({
          label: "Обязательность",
          from: was?.required === false ? "Необязательная" : "Обязательная",
          to: patch.required === false ? "Необязательная" : "Обязательная",
        });
      if (patch.color !== undefined) diff.push({ label: "Цвет", from: "Прежний", to: "Новый" });
      if (patch.icon !== undefined) diff.push({ label: "Значок", from: "Прежний", to: "Новый" });
      out.push({
        key: `edit:${id}`,
        action: "edit",
        title: patch.title ?? tagTitle(id),
        dot: dotOf(id, patch.title ?? tagTitle(id)),
        note: diff.map((d) => d.label).join(", ") || "Изменено",
        diff,
        revert: () => useTagEditsStore.getState().clearMany([id]),
      });
    }
    for (const [id, replacement] of Object.entries(tagDeletions)) {
      out.push({
        key: `del:${id}`,
        action: "delete",
        title: tagTitle(id),
        dot: dotOf(id, tagTitle(id)),
        note: replacement
          ? `Удаление · Операции переедут в «${tagTitle(replacement)}»`
          : "Удаление · Операции останутся без категории",
        revert: () => useTagDeletionsStore.getState().restore(id),
      });
    }
    return out;
  }, [newCats, tagEdits, tagDeletions, tagTitle, cacheTags]);

  const accountItems = useMemo<DictItem[]>(() => {
    const byId = new Map(cacheAccounts.map((a) => [a.id, a]));
    const yesNo = (v: boolean | undefined | null) => (v ? "Да" : "Нет");
    const out: DictItem[] = [];
    for (const [id, patch] of Object.entries(accountEdits)) {
      const was = byId.get(id);
      const diff: FieldDiff[] = [];
      if (patch.title !== undefined)
        diff.push({ label: "Название", from: was?.title ?? "—", to: patch.title });
      if (patch.type !== undefined)
        diff.push({
          label: "Вид счёта",
          from: was ? accountKindLabel(was.type) : "—",
          to: accountKindLabel(patch.type),
        });
      if (patch.savings !== undefined)
        diff.push({ label: "Накопительный счёт", from: yesNo(was?.savings), to: yesNo(patch.savings) });
      if (patch.inBalance !== undefined)
        diff.push({ label: "В балансе", from: yesNo(was?.inBalance), to: yesNo(patch.inBalance) });
      if (patch.private !== undefined)
        diff.push({ label: "Личный", from: yesNo(was?.private), to: yesNo(patch.private) });
      if (patch.archive !== undefined)
        diff.push({ label: "Архивный", from: yesNo(was?.archive), to: yesNo(patch.archive) });
      if (patch.creditLimit !== undefined)
        diff.push({
          label: "Кредитный лимит",
          from: formatMoney(was?.creditLimit ?? 0, was?.currency ?? ""),
          to: formatMoney(patch.creditLimit, was?.currency ?? ""),
        });
      if (patch.startBalance !== undefined && was) {
        // Показываем то, что человек правил, — баланс, а не служебный
        // начальный остаток, который сдвинулся под капотом.
        const ops = was.balance - was.startBalance;
        diff.push({
          label: "Баланс",
          from: formatMoney(was.balance, was.currency),
          to: formatMoney(patch.startBalance + ops, was.currency),
        });
      }
      const unitRu = (u: string | null | undefined) =>
        u === "year" ? "г." : u === "day" ? "дн." : u === "week" ? "нед." : "мес.";
      const payoffRu = (step?: number | null, interval?: string | null) =>
        interval === "year" && step === 1
          ? "Раз в год"
          : interval === "month" && step === 3
            ? "Ежеквартально"
            : interval === "month" && step === 1
              ? "Ежемесячно"
              : "В конце срока";
      if (patch.percent !== undefined)
        diff.push({
          label: "Ставка",
          from: was?.percent != null ? `${was.percent}%` : "Не указана",
          to: patch.percent != null ? `${patch.percent}%` : "Не указана",
        });
      if (patch.capitalization !== undefined)
        diff.push({
          label: "Капитализация",
          from: yesNo(was?.capitalization),
          to: yesNo(patch.capitalization),
        });
      if (patch.endDateOffset !== undefined || patch.endDateOffsetInterval !== undefined)
        diff.push({
          label: "Срок",
          from:
            was?.endDateOffset != null
              ? `${was.endDateOffset} ${unitRu(was.endDateOffsetInterval)}`
              : "Не указан",
          to: `${patch.endDateOffset ?? was?.endDateOffset ?? "—"} ${unitRu(
            patch.endDateOffsetInterval ?? was?.endDateOffsetInterval
          )}`,
        });
      if (patch.payoffStep !== undefined || patch.payoffInterval !== undefined)
        diff.push({
          label: "Начисление процентов",
          from: payoffRu(was?.payoffStep, was?.payoffInterval),
          to: payoffRu(
            patch.payoffStep ?? was?.payoffStep,
            patch.payoffInterval ?? was?.payoffInterval
          ),
        });
      if (patch.startDate !== undefined)
        diff.push({
          label: "Дата открытия",
          from: was?.startDate ? formatDate(was.startDate) : "Не указана",
          to: patch.startDate ? formatDate(patch.startDate) : "Не указана",
        });
      out.push({
        key: `acc:${id}`,
        action: "edit",
        title: patch.title ?? was?.title ?? "Счёт удалён из Дзен-мани",
        note: diff.map((d) => d.label).join(", ") || "Изменено",
        diff,
        revert: () => useAccountEditsStore.getState().revert(id),
      });
    }
    return out;
  }, [accountEdits, cacheAccounts]);

  const counterpartyItems = useMemo<DictItem[]>(() => {
    const out: DictItem[] = [];
    const linkedNames = new Set(Object.values(edits).map(e => e.brand?.trim()));
    const linkedIds = new Set(Object.values(drafts).map(t => t.merchant));
    for (const id of plannedCounterparties({}, planActions)) linkedIds.add(id);
    const mergeTargets = new Set(Object.values(cpMerges));
    for (const c of cpCreated) {
      const linked = mergeTargets.has(c.id) || linkedIds.has(c.id) || linkedNames.has(c.title.trim());
      out.push({
        key: `cpnew:${c.id}`,
        action: "create",
        title: c.title,
        note: mergeTargets.has(c.id) ? "Сначала отмените перенос операций к этому контрагенту"
          : linked ? "Сначала отмените привязку операций или плана" : "Новый контрагент",
        locked: linked,
        revert: () => useCounterpartyEditsStore.getState().remove(c.id),
      });
    }
    for (const [id, title] of Object.entries(cpRenames)) {
      out.push({
        key: `cpren:${id}`,
        action: "edit",
        title,
        note: "Переименование",
        diff: [{ label: "Название", from: cpTitle(id), to: title }],
        revert: () => renameCounterparty(id, title, undefined),
      });
    }
    for (const [id, survivor] of Object.entries(cpMerges)) {
      out.push({
        key: `cpmrg:${id}`,
        action: "merge",
        title: cpTitle(id),
        note: `Перенос операций к контрагенту «${cpTitle(survivor)}»`,
        revert: () => restoreCounterparty(id),
      });
    }
    for (const id of cpDeleted) {
      out.push({
        key: `cpdel:${id}`,
        action: "delete",
        title: cpTitle(id),
        note: "Удаление · У операций очистится контрагент",
        revert: () => restoreCounterparty(id),
      });
    }
    return out;
  }, [cpCreated, cpRenames, cpMerges, cpDeleted, cpTitle, edits, drafts, planActions]);

  // Просроченные запланированные операции, снятые вручную (issue #71). Подпись
  // и дату берём из очереди, а не из кэша: после отправки операции там уже нет,
  // а строка должна оставаться читаемой до самого конца.
  const plannedItems = useMemo<DictItem[]>(
    () =>
      Object.values(plannedDeletions).map((p): DictItem => ({
        key: `plan:${p.id}`,
        action: "delete" as const,
        title: p.title,
        note: p.wholePlan
          ? `Разовый план от ${formatDate(p.date, "short")} · Удаление в Дзен-мани`
          : `Операция от ${formatDate(p.date, "short")} · Сам план останется`,
        revert: () => usePlannedDeletionsStore.getState().restore(p.id),
      })).concat(
        // «Сохранить как факт» здесь не повторяем: факт виден новой операцией,
        // и её отмена снимает и закрытие плана.
        Object.values(planActions)
          .filter((a) => a.kind !== "fact")
          .map((a): DictItem => ({
            key: `planact:${a.markerId}`,
            action: a.kind === "create" ? ("create" as const) : ("edit" as const),
            title: a.title,
            note:
              a.kind === "create"
                ? `${reminderLabel(a.reminder)} с ${formatDate(a.date, "short")} · Новый план`
                : a.kind === "link"
                ? `План от ${formatDate(a.date, "short")} · Связь с операцией`
                : a.scope === "rule"
                  ? `${formatDate(a.date, "short")} · Правка правила плана`
                : a.scope === "chain"
                  ? `План с ${formatDate(a.date, "short")} · Правка всей цепочки`
                  : `План от ${formatDate(a.date, "short")} · Правка этой даты`,
            revert: () => usePlanActionsStore.getState().revert(a.markerId),
          }))
      ),
    [plannedDeletions, planActions]
  );

  // Планы бюджета на месяц (issue #113). Раньше их здесь не было вовсе: в
  // «Вручную» правка одних планов выглядела как «нет изменений» и не уходила.
  const budgetItems = useMemo<DictItem[]>(
    () =>
      Object.entries(budgetEdits).map(([id, e]): DictItem => ({
        key: `budget:${id}`,
        action: "edit" as const,
        title: e.subcategory ? `${e.category} › ${e.subcategory}` : e.category,
        dot: { category: e.subcategory || e.category, parent: e.subcategory ? e.category : undefined },
        note: `${e.kind === "income" ? "Доходы" : "Расходы"} · ${monthTitle(e.ym)} · План ${formatMoney(e.amount, base)}`,
        revert: () => revertBudgetEdits([id]),
      })),
    [budgetEdits, base]
  );

  const total =
    budgetItems.length +
    editItems.length +
    draftItems.length +
    deletedItems.length +
    categoryItems.length +
    accountItems.length +
    counterpartyItems.length +
    plannedItems.length;

  const orphanIds = byId.size ? Object.keys(edits).filter((id) => !byId.has(id) && !bases[id]?.conflict?.deleted) : [];

  async function clearOrphans() {
    const undo = editUndo(orphanIds);
    await useEditsStore.getState().clearMany(orphanIds);
    await refresh();
    onClose();
    toast(`Удалено правок к отсутствующим операциям: ${formatNum(orphanIds.length)}`, { undo });
  }

  // Без вопроса: все неотправленные изменения — правки, черновики, удаления,
  // справочники, бюджет — вернёт «Отменить» на плашке (снимок их хранилищ).
  async function revertAll() {
    const n = total + orphanIds.length;
    const undo = await snapshotPending();
    await clearAllEdits();
    await clearAllDrafts();
    if (deletedItems.length) await restoreManyDeleted(deletedItems.map(t => t.id));
    // Всю очередь контрагентов сбрасываем одной записью. Иначе при
    // массовой отмене на каждую строку приходилось сохранять весь список.
    if (counterpartyItems.length) await useCounterpartyEditsStore.getState().clearAll();
    for (const it of [
      ...categoryItems,
      ...accountItems,
      ...plannedItems,
    ])
      await it.revert();
    // Бюджет — одной записью: поштучная отмена затирала бы соседние правки.
    if (budgetItems.length > 0) await revertBudgetEdits(Object.keys(budgetEdits));
    await refresh();
    toast(`${pluralRu(n, ["Отменено", "Отменены", "Отменено"])} ${formatNum(n)} ${pluralRu(n, ["изменение", "изменения", "изменений"])}`, {
      restoreMessage: "Правки восстановлены",
      undo: async () => {
        await zenExclusive(undo);
        await refresh();
      },
    });
    // Окно закрываем: плашка с «Восстановить» живёт
    // под окнами и за открытым окном была бы недоступна.
    onClose();
  }

  const queueSize = total + orphanIds.length;
  const firstProblems = (a: { id: string }, b: { id: string }) =>
    Number(invalidIds.has(b.id)) - Number(invalidIds.has(a.id));
  const label = (t: Transaction) =>
    t.brand?.trim() || t.payee?.trim() || t.categoryFull || "—";

  return (
    <>
      <Modal onClose={onClose} width="3xl">
        <ModalHeader
          icon={CloudOff}
          title={pushing ? "Отправляем изменения в Дзен-мани" : invalidIds.size || !queueSize ? "Очередь отправки" : "Изменения ждут отправки в Дзен-мани"}
          subtitle={pushing ? "До конца отправки отмена недоступна"
            : invalidIds.size ? `Нужно проверить: ${invalidIds.size} · Всего изменений: ${queueSize}`
            : queueSize ? `Всего изменений: ${queueSize}` : undefined}
          actions={
            total > 0 ? (
              <>
                <button
                  onClick={() => void zenExclusive(revertAll)}
                  disabled={pushing}
                  title={pushing ? "Дождитесь окончания отправки" : undefined}
                  className="btn-ghost text-xs text-expense whitespace-nowrap"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  Откатить все
                </button>
                {token && total > invalidIds.size && (
                  <button
                    onClick={() => void sendPendingWithNotification(total - invalidIds.size, true)}
                    disabled={pushing}
                    className="btn-primary text-xs whitespace-nowrap"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    {pushing ? "Отправка…" : invalidIds.size ? "Отправить доступные" : "Отправить все"}
                  </button>
                )}
              </>
            ) : undefined
          }
        />

        <ModalBody scroll>
          {orphanIds.length > 0 && (
            <div className="flex items-center justify-between gap-3 py-2 text-sm">
              <span>Зависшие правки ({orphanIds.length}). Исходные операции отсутствуют в данных.</span>
              <button type="button" className="btn-ghost text-expense" disabled={pushing} onClick={clearOrphans}>Убрать зависшие правки</button>
            </div>
          )}
          {!queueSize ? (
            <SectionEmpty variant="inline">
              {pushing ? "Завершаем отправку…" : "Нет изменений для отправки."}
            </SectionEmpty>
          ) : (
            <div className="space-y-6">
              <EntityGroup
                icon={<ListChecks className="w-4 h-4 text-accent" />}
                title="Операции"
                count={draftItems.length + editItems.length + deletedItems.length}
              >
                <ActionGroup icon={<Plus className="w-3.5 h-3.5 text-income" />} title="Создано" tone={ACTION_TONE.create} count={draftItems.length}>
                  {[...draftItems].sort(firstProblems).map((t) => (
                    <Row
                      key={t.id}
                      t={t}
                      label={label(t)}
                      problem={debtIds.has(t.id) ? undefined : problems.get(t.id)}
                      invalidDebt={debtIds.has(t.id)}
                      onEdit={() => setEditing(t)}
                      action="Удалить"
                      onAction={() => deleteTransaction(t.id)}
                    />
                  ))}
                </ActionGroup>
                <ActionGroup icon={<Pencil className="w-3.5 h-3.5 text-warn" />} title="Изменено" tone={ACTION_TONE.edit} count={editItems.length}>
                  {[...editItems].sort(firstProblems).map(({ id, tx, diff }) => bases[id]?.conflict ? (
                    <ConflictRow key={id} tx={tx} label={label(tx)}
                      conflict={bases[id].conflict} patch={edits[id]} />
                  ) : (
                    <Row
                      key={id}
                      t={tx}
                      label={label(tx)}
                      problem={debtIds.has(id) ? undefined : problems.get(id)}
                      invalidDebt={debtIds.has(id)}
                      fields={changedFields(diff)}
                      diff={diff}
                      expanded={openKey === id}
                      onToggle={() => toggle(id)}
                      onEdit={() => setEditing(tx)}
                      action="Откатить"
                      onAction={async () => {
                        await clearEdit(id);
                        await refresh();
                      }}
                    />
                  ))}
                </ActionGroup>
                <ActionGroup icon={<Trash2 className="w-3.5 h-3.5 text-expense" />} title="Удалено" tone={ACTION_TONE.delete} count={deletedItems.length}>
                  {[...deletedItems].sort(firstProblems).map((t) => deletionConflicts[t.id] ? (
                    <DeletionConflict key={t.id} tx={t} label={label(t)} shown={deletionConflicts[t.id]} />
                  ) : (
                    <Row
                      key={t.id}
                      t={t}
                      label={label(t)}
                      action="Вернуть"
                      onAction={async () => {
                        await restoreDeleted(t.id);
                        await refresh();
                      }}
                    />
                  ))}
                </ActionGroup>
              </EntityGroup>

              <DictGroup
                icon={<Tags className="w-4 h-4 text-accent" />}
                title="Категории"
                items={categoryItems}
                openKey={openKey}
                onToggle={toggle}
                withDot
              />
              <DictGroup
                icon={<Wallet className="w-4 h-4 text-accent" />}
                title="Счета"
                items={accountItems}
                openKey={openKey}
                onToggle={toggle}
              />
              <DictGroup
                icon={<Users className="w-4 h-4 text-accent" />}
                title="Контрагенты"
                items={counterpartyItems}
                openKey={openKey}
                onToggle={toggle}
              />
              <DictGroup
                icon={<CalendarClock className="w-4 h-4 text-accent" />}
                title="Планы"
                items={plannedItems}
                openKey={openKey}
                onToggle={toggle}
              />
              <DictGroup
                icon={<ClipboardList className="w-4 h-4 text-accent" />}
                title="Бюджет"
                items={budgetItems}
                openKey={openKey}
                onToggle={toggle}
              />
            </div>
          )}
        </ModalBody>
      </Modal>
      {editing && (
        <EditTransactionModal
          key={editing.id}
          tx={editing}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

type DictActionView = "create" | "edit" | "merge" | "delete";

interface DictItemView {
  locked?: boolean;
  key: string;
  action: DictActionView;
  title: string;
  note: string;
  diff?: FieldDiff[];
  dot?: { category: string; parent?: string; look?: TagLook };
  revert: () => Promise<void>;
}

/** Сущность верхнего уровня: Операции / Категории / Контрагенты. Пустая —
 *  не рисуется вовсе, чтобы список не пестрел нулями. */
function EntityGroup({
  icon,
  title,
  count,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        {icon}
        <span className="font-semibold text-base">{title}</span>
        <span className="text-sm text-muted tabular-nums">{count}</span>
        <div className="flex-1 h-px bg-border" />
      </div>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

/** Действие внутри сущности: Создано / Изменено / Объединено / Удалено. */
function ActionGroup({
  icon,
  title,
  count,
  tone,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  count: number;
  /** Полупрозрачная подложка по смыслу действия. */
  tone: string;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  return (
    <div>
      {/* `-mx-5 px-5` компенсирует горизонтальные поля скролл-контейнера, чтобы
          полоса шла от края до края модалки, а текст остался на своём месте. */}
      <div
        className={clsx(
          "flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-muted",
          "-mx-5 px-5 py-1.5 mb-1",
          tone
        )}
      >
        {icon}
        <span className="font-medium">{title}</span>
        <span className="opacity-60 tabular-nums">{count}</span>
      </div>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

/** Оттенок подложки по действию — тот же язык цвета, что и во всём приложении. */
const ACTION_TONE = {
  create: "bg-income/10",
  edit: "bg-warn/10",
  merge: "bg-accent/10",
  delete: "bg-expense/10",
} as const;

/** Сущность справочника целиком: строки разложены по действию тем же порядком,
 *  что и операции — создание, изменение, объединение, удаление. */
function DictGroup({
  icon,
  title,
  items,
  openKey,
  onToggle,
  withDot,
}: {
  icon: React.ReactNode;
  title: string;
  items: DictItemView[];
  openKey: string | null;
  onToggle: (key: string) => void;
  /** Категории показываем их же цветным кружком, как везде в приложении. */
  withDot?: boolean;
}) {
  const ACTIONS: { action: DictActionView; title: string; icon: React.ReactNode }[] = [
    { action: "create", title: "Создано", icon: <Plus className="w-3.5 h-3.5 text-income" /> },
    { action: "edit", title: "Изменено", icon: <Pencil className="w-3.5 h-3.5 text-warn" /> },
    { action: "merge", title: "К объединению", icon: <Combine className="w-3.5 h-3.5 text-accent" /> },
    { action: "delete", title: "Удалено", icon: <Trash2 className="w-3.5 h-3.5 text-expense" /> },
  ];
  return (
    <EntityGroup icon={icon} title={title} count={items.length}>
      {ACTIONS.map((a) => {
        const rows = items.filter((i) => i.action === a.action);
        return (
          <ActionGroup key={a.action} icon={a.icon} title={a.title} tone={ACTION_TONE[a.action]} count={rows.length}>
            {rows.map((it) => (
              <DictRow
                key={it.key}
                item={it}
                withDot={withDot}
                expanded={openKey === it.key}
                onToggle={() => onToggle(it.key)}
              />
            ))}
          </ActionGroup>
        );
      })}
    </EntityGroup>
  );
}

function DeletionConflict({ tx, label, shown }: { tx: Transaction; label: string; shown: ZenTransaction }) {
  const [saving, setSaving] = useState(false);
  const busy = useZenmoneyStore(s => s.pushStatus === "syncing" || s.status === "syncing");
  // Снимок конфликта приходит до обновления ленты. Пока она сохраняется,
  // не подписываем старые локальные значения как данные из облака.
  if (busy) return (
    <section className="py-3 space-y-2 text-sm" aria-busy="true">
      <div className="font-medium truncate">{label}</div>
      <p className="text-muted">Загружаем изменённую операцию из Дзен-мани…</p>
    </section>
  );
  async function decide(remove: boolean) {
    setSaving(true);
    try {
      await zenExclusive(async () => {
        if (!await useDeletedStore.getState().decide(shown, remove)) {
          toast("Операция изменилась. Проверьте её ещё раз.", { tone: "err", aboveModal: true });
          return;
        }
        await useDataStore.getState().refresh();
      });
    } catch {
      toast("Не удалось сохранить выбор. Проверьте очередь.", { tone: "err", aboveModal: true });
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="py-3 space-y-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium truncate">{label}</span>
        <Badge tone="warn">Конфликт</Badge>
      </div>
      <p>Вы удалили операцию здесь, а на другом устройстве её изменили. Удаление приостановлено.</p>
      <div className="rounded-xl border border-border bg-panel2/50 p-3 space-y-1">
        <div className="text-xs text-muted">В Дзен-мани · {formatDate(tx.date)} · {accountLabel(tx.account)}</div>
        <div className="font-medium">{formatMoney(tx.amount, tx.currency)} · {tx.categoryFull}</div>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{shown.comment}</p>
      </div>
      <div className="flex flex-wrap gap-2 justify-end">
        <button type="button" className="btn-ghost text-expense" disabled={saving || busy}
          onClick={() => void decide(true)}>Всё равно удалить</button>
        <button type="button" className="btn-primary" disabled={saving || busy}
          onClick={() => void decide(false)}>Взять из Дзен-мани</button>
      </div>
    </section>
  );
}

function ConflictRow({ tx, label, conflict, patch }: {
  tx: Transaction;
  label: string;
  conflict: EditConflict;
  patch: TransactionEdit;
}) {
  const [saving, setSaving] = useState(false);
  const busy = useZenmoneyStore(s => s.pushStatus === "syncing" || s.status === "syncing");
  const auto = useZenmoneyStore(s => s.pushMode === "auto");
  const [copy, setCopy] = useState(false);
  const fields = new Set<string>(conflict.fields);
  const remote = { ...tx, ...conflict.cloud };
  const local = { ...remote, ...patch };
  const aspects = ASPECTS.filter(a => a.keys.some(k => fields.has(k)) &&
    (a.keys.some(k => k in patch) || a.get(remote) !== a.get(local)));
  async function choose(choice: "local" | "cloud") {
    setSaving(true);
    try {
      await zenExclusive(async () => {
        const accepted = await useEditsStore.getState().resolveConflict(tx.id, choice, conflict, patch);
        if (!accepted) {
          toast("Операция изменилась. Сравните версии ещё раз.", { tone: "err", aboveModal: true });
          return;
        }
        await useDataStore.getState().refresh();
      });
    } catch {
      toast("Не удалось сохранить выбор. Проверьте очередь.", { tone: "err", aboveModal: true });
    } finally {
      setSaving(false);
    }
  }

  if (conflict.deleted) return (
    <section className="py-3 space-y-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium truncate">{label} · {formatDate(tx.date)} · {formatMoney(tx.amount, tx.currency)}</span>
        <Badge tone="warn">Конфликт</Badge>
      </div>
      <p>В Дзен-мани эту операцию удалили. Ваша правка сохранена только на этом устройстве.</p>
      <dl className="rounded-xl border border-border bg-panel2/50 p-3 space-y-2">
        {aspects.map(a => <div key={a.label}>
          <dt className="text-xs text-muted">{a.label}</dt>
          <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{a.get(local)}</dd>
        </div>)}
      </dl>
      <div className="flex flex-wrap gap-2 justify-end">
        <button type="button" className="btn-ghost" disabled={saving || busy}
          onClick={async () => {
            if (await confirm({ title: "Оставить операцию удалённой?", message: "Ваша локальная правка будет потеряна.",
              confirmLabel: "Убрать правку", tone: "danger" })) await choose("cloud");
          }}>Оставить удалённой</button>
        <button type="button" className="btn-primary" disabled={saving || busy}
          onClick={() => setCopy(true)}>Создать копию…</button>
      </div>
      {copy && <EditTransactionModal template={local} recovery={{ id: tx.id, patch }} onClose={() => setCopy(false)} />}
    </section>
  );

  return (
    <section className="py-3 space-y-3" aria-label={`Выбор версии операции «${label}»`}>
      <div className="flex items-center gap-3 text-sm">
        <CategoryDot category={tx.category} size="w-7 h-7" />
        <div className="min-w-0 flex-1">
          <div className="font-medium truncate">{label}</div>
          <div className="text-xs text-muted">{formatDate(tx.date)} · {tx.account}</div>
        </div>
        <Badge tone="warn">Конфликт</Badge>
      </div>
      <p className="text-sm">Операцию изменили на двух устройствах. Выберите, какие значения сохранить.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(["local", "cloud"] as const).map(choice => {
          const mine = choice === "local";
          const row = mine ? local : remote;
          return (
            <div key={choice} className="min-w-0 flex flex-col gap-3 rounded-xl border border-border bg-panel2/50 p-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                {mine ? <Pencil className="size-4 text-accent" /> : <CloudDownload className="size-4 text-accent" />}
                {mine ? "На этом устройстве" : "В Дзен-мани"}
              </div>
              <dl className="flex-1 space-y-2">
                {aspects.map(a => <div key={a.label}>
                  <dt className="text-xs text-muted">{a.label}</dt>
                  <dd className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{a.get(row)}</dd>
                </div>)}
              </dl>
              <button type="button" className="btn-ghost w-full text-sm" disabled={saving || busy}
                onClick={() => void choose(choice)}>
                {mine ? "Оставить мою версию" : "Взять из Дзен-мани"}
              </button>
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted">
        {auto ? "Если оставите свою версию, она отправится автоматически." : "Если оставите свою версию, она останется в очереди на отправку."}
        {" "}Выбор касается только показанных полей.
      </p>
    </section>
  );
}

function Row({
  t,
  label,
  invalidDebt,
  problem,
  fields,
  diff,
  expanded,
  onToggle,
  onEdit,
  action,
  onAction,
}: {
  t: Transaction;
  label: string;
  invalidDebt?: boolean;
  problem?: string;
  /** Изменённые поля — рисуются чипами, а не строкой через запятую. */
  fields?: string[];
  /** «Было → стало» по каждому полю; при пустом списке строка не раскрывается. */
  diff?: FieldDiff[];
  expanded?: boolean;
  onToggle?: () => void;
  /** Открыть операцию в полном редакторе. */
  onEdit?: () => void;
  action: string;
  onAction: () => void | Promise<void>;
}) {
  const needsFix = invalidDebt || !!problem;
  const fixLabel = invalidDebt ? "Исправить счёт" : problem ? "Исправить операцию" : "Открыть в редакторе операции";
  const canExpand = !!diff && diff.length > 0 && !!onToggle;
  return (
    <div
      className={clsx(
        "group rounded-lg -mx-2 px-2 transition-colors",
        expanded ? "bg-panel2/60" : "hover:bg-panel2/60"
      )}
    >
      <div
        className={clsx("flex items-center gap-3 py-2 text-sm", canExpand && "cursor-pointer")}
        onClick={canExpand ? onToggle : undefined}
      >
        <CategoryDot category={t.category} size="w-7 h-7" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium" title={label}>
            {label}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
            <span className="text-xs text-muted truncate">{t.categoryFull}</span>
            {needsFix && <span className="text-xs text-muted">· {formatDate(t.date)} · {t.account}</span>}
            {problem && <span className="basis-full min-w-0 text-xs text-expense [overflow-wrap:anywhere]">{problem}</span>}
            {invalidDebt && (
              <span className="text-xs text-warn">
                {t.kind === "transfer" ? "Обе стороны — долговые счета" : "Выберите обычный счёт вместо долгового"}
              </span>
            )}
            {fields?.map((f) => (
              <Badge key={f} tone="warn">
                {f}
              </Badge>
            ))}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className={clsx("tabular-nums whitespace-nowrap", kindColorClass(t.kind))}>
            {formatMoney(t.amount, t.currency)}
          </div>
          <div className="text-[11px] text-muted">{kindLabel(t.kind)}</div>
        </div>
        {/* Слот под шеврон занят всегда: без него кнопка отката съезжала на
            строках без раскрытия («Создано», «Удалено») и правый край рвался. */}
        <span className="w-4 shrink-0 flex items-center justify-center">
          {canExpand && (
            <ChevronDown
              className={clsx(
                "w-4 h-4 text-muted transition-transform duration-200",
                expanded && "rotate-180"
              )}
            />
          )}
        </span>
        {/* Клик по кнопкам не должен заодно раскрывать строку. */}
        <span className="flex items-center" onClick={(e) => e.stopPropagation()}>
          {onEdit && (
            <button
              onClick={onEdit}
              className={needsFix ? "btn-ghost text-accent text-xs" : "btn-icon shrink-0 opacity-70 hover:opacity-100 group-hover:opacity-100"}
              title={fixLabel}
              aria-label={fixLabel}
            >
              <SquarePen className="w-4 h-4" />
              {needsFix && "Исправить"}
            </button>
          )}
          <RevertButton action={action} onAction={onAction} />
        </span>
      </div>
      {canExpand && <DiffPanel diff={diff!} open={!!expanded} />}
    </div>
  );
}

/** Раскрывающееся сравнение «было → стало». */
function DiffPanel({ diff, open }: { diff: FieldDiff[]; open: boolean }) {
  return (
    <Collapse open={open} className="pb-2.5 pl-10 pr-1 space-y-1">
      {diff.map((d) => (
        <div key={d.label} className="flex items-baseline gap-2 text-xs">
          <span className="text-muted shrink-0 min-w-[7rem]">{d.label}:</span>
          <span className="text-muted line-through truncate">{d.from}</span>
          <ArrowRight className="w-3 h-3 text-muted shrink-0" />
          <span className="text-text truncate">{d.to}</span>
        </div>
      ))}
    </Collapse>
  );
}

/** Откат строки — только иконка: подпись повторялась бы на каждой строке и
 *  перетягивала внимание с самих изменений. Смысл несут подсказка и aria-label,
 *  а «Откатить все» в шапке остаётся с текстом — там действие одно и опасное. */
function RevertButton({
  blocked,
  action,
  onAction,
}: {
  action: string;
  blocked?: string;
  onAction: () => void | Promise<void>;
}) {
  const pushing = useZenmoneyStore(s => s.pushStatus === "syncing");
  return (
    <button
      disabled={pushing || !!blocked}
      onClick={() => void onAction()}
      className="btn-icon shrink-0 opacity-70 hover:opacity-100 group-hover:opacity-100"
      title={pushing ? "Дождитесь окончания отправки" : blocked ?? `${action} (локально, без облака)`}
      aria-label={action}
    >
      <Undo2 className="w-4 h-4" />
    </button>
  );
}

/** Строка правки справочника — без суммы и категории, их тут нет. */
function DictRow({
  item,
  withDot,
  expanded,
  onToggle,
}: {
  item: DictItemView;
  withDot?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const canExpand = !!item.diff && item.diff.length > 0 && !!onToggle;
  return (
    <div
      className={clsx(
        "group rounded-lg -mx-2 px-2 transition-colors",
        expanded ? "bg-panel2/60" : "hover:bg-panel2/60"
      )}
    >
      <div
        className={clsx("flex items-center gap-3 py-2 text-sm", canExpand && "cursor-pointer")}
        onClick={canExpand ? onToggle : undefined}
      >
        {/* Категория узнаётся по своему кружку, контрагент — нейтральной
            иконкой: без них строки справочников читались как голый текст
            рядом с операциями, у которых иконка есть. */}
        {item.dot ? (
          <CategoryDot category={item.dot.category} parent={item.dot.parent} look={item.dot.look} size="w-7 h-7" />
        ) : withDot ? (
          <CategoryDot category={item.title} size="w-7 h-7" />
        ) : (
          <span className="w-7 h-7 shrink-0 rounded-full bg-panel2 border border-border flex items-center justify-center text-muted">
            <Store className="w-3.5 h-3.5" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium" title={item.title}>
            {item.title}
          </div>
          <div className="text-xs text-muted truncate mt-0.5">{item.note}</div>
        </div>
        <span className="w-4 shrink-0 flex items-center justify-center">
          {canExpand && (
            <ChevronDown
              className={clsx(
                "w-4 h-4 text-muted transition-transform duration-200",
                expanded && "rotate-180"
              )}
            />
          )}
        </span>
        <span onClick={(e) => e.stopPropagation()}>
          <RevertButton action="Откатить" blocked={item.locked ? item.note : undefined} onAction={item.revert} />
        </span>
      </div>
      {canExpand && <DiffPanel diff={item.diff!} open={!!expanded} />}
    </div>
  );
}
