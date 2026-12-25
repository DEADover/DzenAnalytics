import { countPlans, planRefs, pendingPlanSources, PLAN_PENDING } from "../lib/merchantPlanMerge";
import { loadPlannedDeletions } from "../store/usePlannedDeletionsStore";
import { CounterpartyPlanProvider, CounterpartyPlanLink } from "./CounterpartyPlans";
import { renameCounterparty, restoreCounterparty } from "../lib/counterpartyQueue";
import { useDisplayStore } from "../store/useDisplayStore";
import { openTableRowMenu, tableRowMenu, type RowAction } from "../store/useTableRowMenu";
// Справочник контрагентов (Zenmoney merchants) — the dictionary behind
// «Получатель» on an operation. Search, create, rename, delete (single and
// bulk). Everything is staged in a local overlay and flushed to Дзен-мани
// through the normal Push flow, mirroring the categories editor.

import { applyRangeToggle } from "../lib/rangeSelection";
import { Checkbox } from "./Checkbox";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CounterpartyChangeReview, type MergeGroup } from "./CounterpartyChangeReview";
import { CounterpartyDuplicates, CounterpartyMergeModal, type MergeSelection } from "./CounterpartyDuplicates";
import { CounterpartyLinkSettings } from "../pages/settings/CounterpartyLinkSettings";
import { CounterpartySuggestion, type CounterpartyChoice, type CounterpartyAssignment } from "./CounterpartySuggestion";
import { dupKey, pendingNames, applyCounterpartyExclusions, findCounterpartyMatches, suggestPayees, type PayeeSuggestion, type MatchRow, type MatchGroup } from "../lib/counterpartyMatches";
import { readCounterpartyExclusions, useCounterpartyExclusions } from "../hooks/useCounterpartyExclusions";
import { CounterpartyUnused } from "./CounterpartyUnused";
import { CounterpartyViewMenu, type CounterpartyView } from "./CounterpartyViewMenu";
import { PLAN_BLOCK, counterpartyUsage, plannedCounterparties } from "../lib/unusedCounterparties";
import { useDraftsStore } from "../store/useDraftsStore";
import { usePlanActionsStore } from "../store/usePlanActionsStore";
import { useDeletedPayloadsStore } from "../store/useDeletedPayloadsStore";
import { useDeletedStore } from "../store/useDeletedStore";
import { DirectoryRows } from "./DirectoryRows";
import { getZenCache, peekZenCache, subscribeZenCache } from "../lib/zenCacheMemo";
import {
  Ellipsis,
  Link2,
  List,
  Pencil,
  Trash2,
  Plus,
  Undo2,
  Combine,
  UserPlus,
  LoaderCircle,
} from "lucide-react";
import clsx from "clsx";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { sameEntry } from "../lib/pushQueue";
import { counterpartyLinks } from "../lib/counterpartyLinks";
import type { Transaction } from "../types";
import type { ZenTransaction } from "../lib/zenmoney";
import { editedMerchantIndex } from "../lib/zenmoneyPush";
import { useCounterpartyEditsStore, type CounterpartyChanges } from "../store/useCounterpartyEditsStore";
import { useCategoryRulesStore } from "../store/useCategoryRulesStore";
import { EDIT_STORE_KEYS, useEditsStore, type TransactionEdit } from "../store/useEditsStore";
import { useDataStore } from "../store/useDataStore";
import { useDrillStore } from "../store/useDrillStore";
import { toast, waitForUndoWindow } from "../store/useToastStore";
import { confirm } from "../store/useConfirmStore";
import { zenExclusive } from "../lib/zenLock";
import { snapshotStores } from "../lib/storeSnapshot";
import { formatNum, formatDate } from "../lib/format";
import { pluralOps, pluralRu } from "../lib/plural";
import { PayeeBindingModal, PayeeBindingReview, type BindingPreview, type BindingTarget, type OrphanPayee } from "./PayeeBindingModal";
import { Combobox } from "./Combobox";
import { SearchName } from "./CounterpartySearch";
import { CounterpartyList } from "./CounterpartyList";
import { directoryOrder, summarizeCounterparty, type DirectorySort, type CounterpartySummary } from "../lib/counterpartySummary";
import { DirectoryHeader, MainCategory } from "./CounterpartyColumns";
import {
  CounterpartyDeleteModal,
  type TransferTarget,
} from "./CounterpartyDeleteModal";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { SectionEmpty } from "./SectionEmpty";
import { SearchInput } from "./SearchInput";
import { CounterpartySelectionActions, selectionButton } from "./CounterpartySelectionActions";
import { SelectionBar } from "./SelectionBar";
import { useEscapeLayer } from "../lib/escapeStack";
import { StickyToolbar } from "./StickyToolbar";
import { Badge } from "./Badge";
import { CounterpartyCard } from "./CounterpartyCard";
import { PendingGroups, SavedMatches } from "./CounterpartyGroups";
import { useDirectoryHistory } from "../hooks/useDirectoryHistory";
import { aliasKey, type DirectoryEvent } from "../lib/counterpartyHistory";
import { directorySearch, directoryTransactions, relatedRules, yearAgo, type DirectoryFilter } from "../lib/counterpartyDetails";
import { scaledWidth } from "./table/tableKit";

/** A row as rendered: cached merchant or unpushed draft, with overlay applied. */
interface Row extends CounterpartySummary {
  hasPlan: boolean;
  id: string;
  title: string;
  count: number;
  /** Ids of the operations referencing this counterparty (drill-down source). */
  txIds: string[];
  isNew: boolean;
  isRenamed: boolean;
  isDeleted: boolean;
  /** Queued to be folded into another counterparty — that one's id. */
  mergedInto?: string;
}

function groupPayees(payees: Map<string, string> | undefined, transactionsById: Map<string, Transaction>) {
  const byKey = new Map<string, OrphanPayee>();
  for (const [id, title] of payees ?? []) {
    if (!transactionsById.has(id)) continue;
    const key = dupKey(title);
    const cur = byKey.get(key);
    if (cur) {
      cur.count += 1;
      cur.txIds.push(id);
    } else {
      byKey.set(key, {
        title,
        count: 1,
        txIds: [id],
      });
    }
  }
  return byKey;
}

function sameOperations(before: string[], after: string[]) {
  if (before.length !== after.length) return false;
  const ids = new Set(after);
  return before.every(id => ids.has(id));
}

function samePayee(item: OrphanPayee, current?: OrphanPayee) {
  return !!current && sameOperations(item.txIds, current.txIds);
}

type ModalState =
  | { kind: "merge"; rows: Row[]; similar: boolean }
  | { kind: "create" }
  | { kind: "rename"; row: Row }
  | { kind: "delete"; rows: Row[] }
  /** Объединение с другим контрагентом из справочника. */
  | { kind: "transfer"; rows: Row[] }
  /** Привязка получателя под другим именем: «11043 MOP SBP» → «Ёлочка». */
  | { kind: "adopt"; payee: OrphanPayee }
  | null;

export function CounterpartyManager() {
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  const pushing = useZenmoneyStore(s => s.pushStatus === "syncing");

  const renames = useCounterpartyEditsStore((s) => s.renames);
  const created = useCounterpartyEditsStore((s) => s.created);
  const deleted = useCounterpartyEditsStore((s) => s.deleted);
  const merges = useCounterpartyEditsStore((s) => s.merges);
  const loaded = useCounterpartyEditsStore((s) => s.loaded);
  const hydrate = useCounterpartyEditsStore((s) => s.hydrate);

  const transactions = useDataStore((s) => s.transactions);
  const showDrill = useDrillStore((s) => s.show);

  const cache = useSyncExternalStore(subscribeZenCache, peekZenCache, peekZenCache);
  const history = useDirectoryHistory(cache);
  const [detail,setDetail] = useState<string>();
  const cardTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(cardTimer.current), []);
  const rules = useCategoryRulesStore(s => s.rules);
  useEffect(() => {
    const store = useCategoryRulesStore.getState();
    if (!store.loaded) void store.hydrate();
  }, []);
  const edits = useEditsStore(s => s.loaded ? s.edits : null);
  const bases = useEditsStore(s => s.bases);
  const drafts = useDraftsStore(s => s.loaded ? s.drafts : null);
  const plans = usePlanActionsStore(s => s.loaded ? s.actions : null);
  const payloads = useDeletedPayloadsStore(s => s.loaded ? s.payloads : null);
  const hidden = useDeletedStore(s => s.loaded ? s.deletedSet : null);
  const resend = useDraftsStore(s => s.resend);
  const links = useMemo(() => cache && counterpartyLinks(
    cache, created, edits ?? {}, drafts ?? {}, resend, hidden ?? new Set(), renames, merges, bases
  ), [cache, created, edits, drafts, resend, hidden, renames, merges, bases]);
  const host = useRef<HTMLDivElement>(null);
  const [changing, setChanging] = useState(false);
  const [query, setQuery] = useState("");
  const [modal, setModal] = useState<ModalState>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [sort, setSort] = useState<DirectorySort>({key: "title", dir: "asc"});
  function orderBy(next: DirectorySort) {
    resetList("results");
    setSort(next);
  }
  const [view, setView] = useState<CounterpartyView>("all");
  const [menuOpen, setMenuOpen] = useState(false);
  const dupOnly = view === "duplicates";
  const orphanOnly = view === "orphans";
  const [binding, setBinding] = useState<{
    titles: Map<string, string>;
    stopWaiting?: () => void;
  } | null>(null);
  const [preview, setPreview] = useState<BindingPreview | null>(null);
  const adopting = binding !== null;
  const [onlySelected, setOnlySelected] = useState(false);
  const [orphanSel, setOrphanSel] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!loaded) hydrate();
  }, [loaded, hydrate]);

  useEffect(() => { void getZenCache(); }, []);

  const transactionsById = useMemo(() => new Map(transactions.map(t => [t.id, t])), [transactions]);
  const destinations = useMemo(() => new Set(Object.values(merges)), [merges]);
  const deletedSet = useMemo(() => new Set(deleted), [deleted]);

  const planned = useMemo(() => cache && plans ? plannedCounterparties(cache,plans) : new Set<string>(),[cache,plans]);
  /** Every counterparty, unfiltered — the search must not narrow the set a
   *  transfer can pick from, nor what a bulk action reasons about. */
  const entries = useMemo<Row[]>(() => {
    if (!cache || !links) return [];
    const { byMerchant } = links;
    function row(m: { id: string; title: string }, isNew: boolean): Row {
      const txIds = byMerchant.get(m.id) ?? [];
      return {
        id: m.id,
        title: renames[m.id] ?? m.title,
        count: txIds.length,
        hasPlan: planned.has(m.id),
        ...summarizeCounterparty(txIds, transactionsById),
        txIds,
        isNew,
        isRenamed: renames[m.id] !== undefined,
        isDeleted: deletedSet.has(m.id),
        mergedInto: merges[m.id],
      };
    }
    const fromCache = cache.merchants.map(m => row(m, false));
    const synced = created.length ? new Set(cache.merchants.map(m => m.id)) : null;
    const fromDrafts = created.filter(m => !synced?.has(m.id)).map(m => row(m, true));
    return [...fromCache, ...fromDrafts];
  }, [cache, links, renames, created, deletedSet, merges, transactionsById, planned]);
  const allRows = useMemo(() => [...entries].sort(directoryOrder(sort)), [entries, sort]);

  const pending = useMemo(() => {
    const ids = new Set([...deleted, ...Object.keys(merges), ...destinations, ...Object.keys(renames), ...created.map(m => m.id)]);
    for (const row of allRows) if (row.txIds.some(id => edits?.[id]?.brand !== undefined || drafts?.[id])) ids.add(row.id);
    return ids;
  },[allRows, deleted,merges,destinations,renames,created,edits,drafts]);
  // Получатели без привязки — отдельные строки, со своим набором операций.
  const allOrphans = useMemo(() => [...groupPayees(links?.payees, transactionsById).values()].sort(
    (a, b) => b.count - a.count || a.title.localeCompare(b.title, "ru")
  ), [links, transactionsById]);

  const term = query.trim();
  const results = useMemo(() => term
    ? directorySearch(term, [...entries, ...allOrphans], transactionsById) : null,
    [term, entries, allOrphans, transactionsById]);
  const found = useMemo(() => results ? allRows.filter(results.matches) : allRows, [results, allRows]);
  const lists = useMemo(() => {
    const now = new Date();
    const cutoff = yearAgo(now);
    const recent = now.getTime() - 30 * 86400000;
    return {
      all: found,
      stale: found.filter(r => r.last && r.last < cutoff),
      recent: found.filter(r => r.isNew || history.seen[r.id] >= recent),
      once: found.filter(r => r.count === 1),
      pending: found.filter(r => pending.has(r.id)),
    };
  },[found,history.seen,pending]);
  const table = view === "all" || view === "stale" || view === "recent" || view === "once" || view === "pending";
  const rows = table ? lists[view] : found;
  const card = detail ? allRows.find(r => r.id === detail) : undefined;

  const available = useMemo(() => allRows.filter(r => !r.isDeleted && !r.mergedInto), [allRows]);
  // Счётчик и список включают все нулевые строки, даже когда удалить их нельзя.
  const zeroRows = useMemo(() => found.filter(r => !r.count), [found]);
  const usage = useMemo(() => view === "unused" && cache && edits && drafts && plans && payloads && hidden
      ? counterpartyUsage(cache, edits, drafts, plans, Object.values(payloads).filter(t => !hidden.has(t.id)))
      : null, [view, cache, edits, drafts, plans, payloads, hidden]);
  const unused = useMemo(() => {
    if (view !== "unused") return [];
    return zeroRows.map(r => ({
      ...r,
      hasPlan: planned.has(r.id),
      reason: r.isDeleted ? "Ожидает удаления"
        : r.mergedInto || destinations.has(r.id) ? "В объединении"
        : r.isNew ? "Новая запись"
        : r.isRenamed ? "Переименование"
        : usage?.get(r.id) === "Есть операции" ? "Ожидает отправки правок"
        : usage ? usage.get(r.id) : "Проверка связей…",
    }));
  }, [view, usage, zeroRows, destinations, planned]);
  const titlesById = useMemo(() => new Map(allRows.map(r => [r.id, r.title])), [allRows]);
  const availableById = useMemo(() => new Map(available.map(r => [r.id, r])), [available]);
  function stillAvailable(row: Row) {
    const current = availableById.get(row.id);
    return current && current.title === row.title && current.isNew === row.isNew &&
      sameOperations(row.txIds, current.txIds);
  }
  const { pairs: exclusions, saving, mark } = useCounterpartyExclusions();
  // Считаем группы один раз на весь поиск. Изменение запроса только фильтрует их.
  const needMatches = dupOnly || menuOpen || !!card || !!term;
  const candidates = useMemo(() => needMatches
    ? findCounterpartyMatches(available.filter(r => !r.isNew && !destinations.has(r.id)), transactionsById)
    : null, [needMatches, available, destinations, transactionsById]
  );
  const matches = useMemo(() => candidates && exclusions
    ? applyCounterpartyExclusions(candidates, available, exclusions)
    : { exact: [], similar: [], excluded: [] }, [candidates, available, exclusions]);
  const matchingGroups = useMemo(() => {
    if (!results) return matches;
    const include = (group: MatchGroup<Row>) => group.rows.some(results.matches);
    return {
      exact: matches.exact.filter(include),
      similar: matches.similar.filter(include),
      excluded: matches.excluded.filter(include),
    };
  }, [matches, results]);

  const [choices, setChoices] = useState(new Map<string, CounterpartyChoice | null>());
  // Для предпросмотра в строке и подтверждения используем одно и то же совпадение.
  const byStatementName = useMemo(() => {
    const titles = new Map<string, Row | null>();
    if (orphanOnly) for (const row of available) {
      const key = dupKey(row.title);
      titles.set(key, titles.has(key) ? null : row);
    }
    return titles;
  }, [available, orphanOnly]);
  const options = useMemo(() => {
    if (!orphanOnly) return [];
    const seen = new Set<string>(), repeated = new Set<string>();
    for (const row of available) {
      const key = row.title.trim();
      if (seen.has(key)) repeated.add(key);
      seen.add(key);
    }
    return available.map(row => ({...row, ambiguous: repeated.has(row.title.trim())}))
      .sort((a,b) => a.title.localeCompare(b.title, "ru"));
  }, [available, orphanOnly]);
  const suggestions = useMemo(() => orphanOnly
    ? suggestPayees(available, allOrphans, transactionsById)
    : new Map<string, PayeeSuggestion>(), [orphanOnly, available, allOrphans, transactionsById]);
  const assignments = useMemo(() => {
    const byId = new Map(options.filter(o => !o.ambiguous).map(o => [o.id, o]));
    const out = new Map<string, CounterpartyAssignment>(suggestions);
    const saved = new Map(history.log.saved.map(a => [aliasKey(a.from),a.target]));
    if (saved.size) for (const payee of allOrphans) {
      const id = saved.get(aliasKey(payee.title));
      const row = id && byId.get(id);
      if (row) out.set(payee.title,{id:row.id,title:row.title,reason:"Сохранённое соответствие"});
    }
    for (const [payee, choice] of choices) {
      if (!choice) {
        out.delete(payee);
        continue;
      }
      // Пока название выбрано, другая привязка могла уже добавить его в справочник.
      const chosen = choice.id ? byId.get(choice.id) : byStatementName.get(dupKey(choice.title));
      if (chosen) out.set(payee, {id: chosen.id, title: chosen.title, reason: "Ваш выбор"});
      else if (!choice.id) out.set(payee, {title: choice.title, ambiguous: chosen === null,
        reason: chosen === null ? "Несколько совпадений" : "Создадим"});
      else out.delete(payee);
    }
    return out;
  }, [options, suggestions, choices, history.log.saved, allOrphans, byStatementName]);

  const pendingTitles = useMemo(() => pendingNames(assignments.values()), [assignments]);

  const foundPayees = useMemo(() => results ? allOrphans.filter(results.matches) : allOrphans,
    [allOrphans, results]);
  const selectedOrphans = orphanSel.size ? allOrphans.filter(o => orphanSel.has(dupKey(o.title))) : [];
  if (onlySelected && !selectedOrphans.length) setOnlySelected(false);
  const orphanPayees = onlySelected ? selectedOrphans : foundPayees;
  const selectedVisible = orphanSel.size ? orphanPayees.filter(o => orphanSel.has(dupKey(o.title))).length : 0;
  const selectedOutside = selectedOrphans.length - selectedVisible;
  const allPayeesChecked = orphanPayees.length > 0 && selectedVisible === orphanPayees.length;
  function togglePayees() {
    const next = new Set(orphanSel);
    for (const o of orphanPayees) {
      if (allPayeesChecked) next.delete(dupKey(o.title));
      else next.add(dupKey(o.title));
    }
    setOrphanSel(next);
    setOnlySelected(false);
  }
  const showChecks = allOrphans.length > 1 || (hideActions && allOrphans.length > 0);
  const selectedOrphanOps = selectedOrphans.reduce((sum, item) => sum + item.count, 0);
  const showBulk = orphanOnly && selectedOrphans.length >= (hideActions || selectedOutside || onlySelected ? 1 : 2);
  function clearPayeeSelection() {
    setOnlySelected(false);
    setOrphanSel(new Set());
  }
  useEscapeLayer(orphanOnly && orphanSel.size > 0 && !adopting, () => {
    // Шторка операций обрабатывает Escape отдельно от стека модальных окон.
    if (!useDrillStore.getState().open) clearPayeeSelection();
  });
  const orphanCount = orphanPayees.reduce((n, o) => n + o.count, 0);
  // Когда последняя операция получателя ушла из списка, убираем и его
  // галочку. Иначе «Выделить все» сравнивает число видимых строк со старым.
  if (selectedOrphans.length !== orphanSel.size) {
    setOrphanSel(new Set(selectedOrphans.map(o => dupKey(o.title))));
  }
  const selectable = useMemo(() => rows.filter(r =>
    !r.isDeleted && !r.mergedInto && !destinations.has(r.id)), [rows, destinations]);
  const selectedRows = available.filter(r => selected.has(r.id) && !destinations.has(r.id));
  const hasDrafts = selectedRows.some(r => r.isNew);
  const selectedHere = selectable.filter(r => selected.has(r.id)).length;
  const allSelected = selectable.length > 0 && selectedHere === selectable.length;

  // При смене режима или запроса начинаем с первого результата. Запись
  // изменений, открытие карточки и смена выделения не двигают страницу.
  function resetList(mode: "clear" | "results" | "selected" = "clear") {
    anchor.current = null;
    setOnlySelected(mode === "selected");
    if (mode === "clear") {
      setSelected(new Set());
      setOrphanSel(new Set());
    }
    const top = host.current?.getBoundingClientRect().top;
    const header = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--app-header-h")) || 0;
    if (top !== undefined && top < header) window.scrollBy({ top: top - header - 8, behavior: "instant" });
  }
  function changeView(next: CounterpartyView) {
    resetList();
    setChoices(new Map());
    setView(next);
  }
  function changeQuery(value: string) {
    resetList("results");
    setQuery(value);
  }
  const counts = {
    all: found.length, unused: zeroRows.length, once: lists.once.length, stale: lists.stale.length,
    recent: lists.recent.length, pending: lists.pending.length, orphans: foundPayees.length,
    duplicates: matchingGroups.exact.length + matchingGroups.similar.length,
  };
  const search = results && !onlySelected ? {
    ...results, counts, go: changeView, orphanOps: foundPayees.reduce((n, o) => n + o.count, 0),
    clear: () => { changeQuery(""); host.current?.querySelector<HTMLInputElement>("[data-sticky-toolbar] input")?.focus(); },
  } : null;
  function clearSelection() {
    anchor.current = null;
    setSelected(new Set());
  }
  useEscapeLayer(selectedRows.length > 0 && !changing, () => {
    if (!useDrillStore.getState().open) clearSelection();
  });
  const selectedOps = selectedRows.reduce((n, r) => n + r.count, 0);
  const selectedPlans = selectedRows.filter(row => row.hasPlan).length;
  const bulkTransferDisabled = (!selectedOps && !selectedPlans) || changing || adopting || hasDrafts;

  function toggleAll() {
    anchor.current = null;
    const next = new Set(selected);
    for (const r of selectable) {
      if (allSelected) next.delete(r.id);
      else next.add(r.id);
    }
    setSelected(next);
  }
  function toggleOne(id: string, shift: boolean) {
    setSelected(applyRangeToggle(selected, selectable.map(r => r.id), anchor.current, id, shift));
    anchor.current = id;
  }

  /** Double-click a row to rename it — but not when the click landed on a
   *  control inside the row (checkbox, count, pencil, trash), and not on a row
   *  already queued for deletion. */
  function onRowDoubleClick(e: React.MouseEvent, row: Row) {
    if ((e.target as HTMLElement).closest("button, input, a, select")) return;
    if (row.isDeleted || row.mergedInto || changing || adopting) return;
    setModal({ kind: "rename", row });
  }

  // Обновляем только открытый из справочника список. Переход к «Похожим»
  // заменяет снимок, и его нельзя перезаписать при следующей правке.
  const drill = useRef<{ merchant: boolean; key: string; filter?: DirectoryFilter; snapshot: Transaction[] } | null>(null);
  function openOperations(row: MatchRow | OrphanPayee, filter?: DirectoryFilter) {
    const txs = directoryTransactions(row.txIds, transactionsById, filter);
    if (!txs.length) return;
    const merchant = "id" in row;
    drill.current = { merchant, key: merchant ? row.id : dupKey(row.title), filter, snapshot: txs };
    const subtitle = filter ? (filter.by === "category" ? "Категория" : "Название в выписке") + " · " + filter.value
      : merchant ? "Контрагент" : "Получатель";
    showDrill(row.title, txs, subtitle);
  }

  useEffect(() => {
    const current = drill.current;
    const drawer = useDrillStore.getState();
    if (!current || !drawer.open || drawer.transactions !== current.snapshot) return;
    const row = current.merchant
      ? allRows.find(r => r.id === current.key)
      : allOrphans.find(r => dupKey(r.title) === current.key);
    const txs = directoryTransactions(row?.txIds ?? [], transactionsById, current.filter);
    const title = row?.title ?? drawer.title;
    // Сами поля операции Drawer обновляет по id. При неизменном составе
    // не меняем снимок, чтобы не сбросить выделение или поиск.
    if (title === drawer.title && txs.length === current.snapshot.length &&
        txs.every((t, i) => t.id === current.snapshot[i].id)) return;
    current.snapshot = txs;
    showDrill(title, txs, drawer.subtitle);
  }, [allRows, allOrphans, transactionsById, showDrill]);

  // Поиск в основном списке не ограничивает выбор цели переноса.
  function transferTargets(picked: Row[]): TransferTarget[] {
    const ids = new Set(picked.map(r => r.id));
    return allRows.map(r => ({
      id: r.id, title: r.title, count: r.count,
      unavailable: ids.has(r.id) ? "Выбран для переноса или удаления"
        : r.isNew ? "Сначала отправьте в Дзен-мани"
        : r.isDeleted ? "Ожидает удаления"
        : r.mergedInto ? "Уже объединяется" : undefined,
    }));
  }

  function deleteRows(picked: Row[]) {
    if (picked.some(row => row.count > 0)) {
      setModal({ kind: "delete", rows: picked });
      return;
    }
    // Для пустых записей повторяем проверку связей при отправке, как в «Без операций».
    const cleanup: Record<string, string> = {};
    const removeIds: string[] = [];
    for (const row of picked) {
      if (row.isNew || row.isRenamed) removeIds.push(row.id);
      else cleanup[row.id] = row.title;
    }
    void changeDirectory({ removeIds, cleanup }, "Удаление контрагентов без операций");
  }

  function transferOne(row: Row) {
    setModal({ kind: "transfer", rows: [row] });
  }

  // Сохраняем состав операций и справочника до открытия подтверждения.
  // Пока видна отмена, ни одна часть действия не попадает в очередь.
  async function changeDirectory(changes: CounterpartyChanges, summary: string, bulk?: "exact" | "similar") {
    if (changing || adopting) return;
    if (!plans || !useCategoryRulesStore.getState().loaded) {
      toast("Загружаем планы и правила. Повторите действие через несколько секунд.", { aboveModal: true });
      return;
    }
    const { pushMode: mode, token } = useZenmoneyStore.getState();
    setChanging(true);
    try {
      const pairs = changes.pairs ?? [];
      const { newTarget } = changes;
      const targetTitle = (id: string) => newTarget?.id === id ? newTarget.title : titlesById.get(id)!;
      const targets = new Map(pairs.map(p => [p.id,p.survivorId]));
      const ids = new Set([...targets.keys(), ...changes.removeIds ?? [], ...Object.keys(changes.cleanup ?? {})]);
      const affected = allRows.filter(row => ids.has(row.id));
      const sources = new Set(targets.keys());
      const mergePlans = planRefs(cache ?? {}, sources);
      if (sources.size) {
        const pending = pendingPlanSources(cache ?? {}, plans, Object.keys(await loadPlannedDeletions()), mergePlans);
        if ([...sources].some(id => pending.has(id))) {
          toast(PLAN_PENDING, { aboveModal: true });
          return;
        }
      }
      if ([...ids].some(id => !sources.has(id) && planned.has(id))) {
        setModal(null);
        toast(PLAN_BLOCK);
        return;
      }
      if (affected.some(row => row.isNew && row.count)) {
        setModal(null);
        toast("Сначала отвяжите операции или смените контрагента в плане.");
        return;
      }
      const count = affected.reduce((sum,row) => sum + row.count,0);
      const removed = affected.map(row => ({id:row.id,title:row.title,target:targets.get(row.id),
        local:row.isNew,rename:renames[row.id]}));
      const links = pairs.map(({id,survivorId}) => ({from:titlesById.get(id)!,to:targetTitle(survivorId),target:survivorId,ids:[]}));
      const related = relatedRules(affected.map(r => r.title),rules);
      if (pairs.length || related.length) {
        const groups = new Map<string, MergeGroup>();
        for (const id of new Set(targets.values())) {
          groups.set(id, { id, title: targetTitle(id), isNew: newTarget?.id === id, count: 0, sources: [] });
        }
        for (const row of allRows) {
          const target = targets.get(row.id);
          const group = groups.get(target ?? row.id);
          if (!group) continue;
          group.count += row.count;
          if (target) group.sources.push({ ...row, plans: mergePlans[row.id] ? countPlans({[row.id]: mergePlans[row.id]}) : 0 });
        }
        if (!await confirm({
          title: bulk === "similar" ? "Объединить похожие записи?" : bulk ? "Объединить одинаковые записи?" : pairs.length ? "Проверка объединения" : "Проверка перед удалением",
          fullWidthMessage: true,
          message: <CounterpartyChangeReview groups={[...groups.values()]} bulk={bulk} affected={affected}
            removed={pairs.length} moved={count} plans={countPlans(mergePlans)} ruleCount={related.length} />,
          confirmLabel: pairs.length ? "Объединить" : "Удалить",
          icon: pairs.length ? undefined : <Trash2 aria-hidden className="size-4" />,
          tone: pairs.length ? "warning" : "danger",
        })) return;
      }
      setModal(null);
      const notice = pairs.length
        ? `После отсчёта объединим записи. Операций к переносу: ${formatNum(count)}`
        : `После отсчёта удалим ${formatNum(affected.length)} ${pluralRu(affected.length, ["контрагента", "контрагентов", "контрагентов"])}`;
      if (!await waitForUndoWindow(notice)) return;
      await zenExclusive(async () => {
        // В соседней вкладке могли отметить двух участников одной группы,
        // в том числе двух переносимых в третью запись.
        if (dupOnly && changes.pairs) {
          const targets = new Map(changes.pairs.map(p => [p.id, p.survivorId]));
          const rules = await readCounterpartyExclusions();
          if (rules.some(([a, b]) => (targets.get(a) ?? a) === (targets.get(b) ?? b))) {
            toast("Эти контрагенты отмечены как разные. Проверьте «Исключения».");
            return;
          }
        }
        const latest = await getZenCache();
        const zen = useZenmoneyStore.getState();
        if (zen.pushMode !== mode) {
          toast("Режим отправки изменился. Проверьте его в настройках и повторите действие.", { tone: "err" });
          return;
        }
        if (!latest || !cache || zen.token !== token) {
          toast("Не удалось проверить справочник. Проверьте подключение к Дзен-мани.", { tone: "err" });
          return;
        }
        // Синхронизация пересобирает весь кэш, даже если пришла одна посторонняя
        // правка. Проверяем источники и цели, затем дополняем актуальную очередь.
        const current = useCounterpartyEditsStore.getState();
        const pending = useDraftsStore.getState();
        const original = useEditsStore.getState();
        const removedOps = useDeletedStore.getState();
        const planStore = usePlanActionsStore.getState();
        const ruleStore = useCategoryRulesStore.getState();
        const restored = useDeletedPayloadsStore.getState();
        if (!current.loaded || !pending.loaded || !original.loaded || !removedOps.loaded ||
            !planStore.loaded || !ruleStore.loaded || (changes.cleanup && !restored.loaded)) {
          toast("Данные ещё загружаются. Повторите действие через несколько секунд.");
          return;
        }
        const involved = new Set([...ids, ...targets.values()]);
        if (newTarget) involved.delete(newTarget.id);
        const checked = allRows.filter(row => involved.has(row.id));
        const merchants = new Map(latest.merchants.map(m => [m.id, m]));
        const local = new Map(current.created.map(m => [m.id, m]));
        const unavailable = new Set([...current.deleted, ...Object.keys(current.merges)]);
        const receiving = new Set(Object.values(current.merges));
        if (checked.length !== involved.size || checked.some(row => {
          const merchant = row.isNew ? local.get(row.id) : merchants.get(row.id);
          return !merchant || unavailable.has(row.id) || (ids.has(row.id) && receiving.has(row.id)) ||
            (row.isNew && merchants.has(row.id)) || current.renames[row.id] !== renames[row.id] ||
            (current.renames[row.id] ?? merchant.title) !== row.title;
        })) {
          toast("Выбранные контрагенты изменились. Проверьте список и повторите действие.");
          return;
        }
        if (newTarget && [...latest.merchants, ...current.created].some(m =>
          !ids.has(m.id) && dupKey(current.renames[m.id] ?? m.title) === dupKey(newTarget.title))) {
          toast("Контрагент с таким названием уже есть. Выберите его в списке.");
          return;
        }
        const live = counterpartyLinks(latest, current.created, original.edits, pending.drafts,
          pending.resend, removedOps.deletedSet, current.renames, current.merges, original.bases);
        // Отправка затрагивает и серверные операции, скрытые локальными правками.
        // Не переносим у источника новую связь, которой не было при подтверждении.
        const serverLinks: [string,string][] = [];
        for (const t of latest.transactions) {
          if (t.merchant && ids.has(t.merchant) && !t.deleted) serverLinks.push([t.id,t.merchant]);
        }
        let changedRow = checked.find(row => !sameOperations(row.txIds, live.byMerchant.get(row.id) ?? []));
        if (!changedRow && latest !== cache) {
          const known = new Map<string,string>();
          for (const t of cache.transactions) {
            if (t.merchant && ids.has(t.merchant) && !t.deleted) known.set(t.id, t.merchant);
          }
          const visible = new Map<string,string>();
          for (const row of affected) for (const id of row.txIds) visible.set(id, row.id);
          const added = serverLinks.find(([id, source]) => known.get(id) !== source && visible.get(id) !== source);
          if (added) changedRow = checked.find(r => r.id === added[1]);
        }
        if (changedRow) {
          const cancelled = pairs.length ? "Объединение отменено" : "Удаление отменено";
          toast(`${cancelled}. У «${changedRow.title}» изменился список операций. Проверьте его и повторите действие.`);
          return;
        }
        const livePlans = plannedCounterparties(latest, planStore.actions);
        if ([...ids].some(id => !sources.has(id) && livePlans.has(id)) ||
            !sameEntry(mergePlans, planRefs(latest, sources)) ||
            !sameEntry(related, relatedRules(affected.map(r => r.title), ruleStore.rules))) {
          toast("Изменились связанные планы или правила. Проверьте их и повторите действие.");
          return;
        }
        const cleanup = changes.cleanup;
        if (cleanup && Object.keys(cleanup).length) {
          const usage = counterpartyUsage(latest, original.edits, pending.drafts, planStore.actions,
            Object.values(restored.payloads).filter(t => !removedOps.deletedSet.has(t.id)));
          if (affected.some(r => Object.hasOwn(cleanup, r.id) && (usage.has(r.id) || cleanup[r.id] !== r.title))) {
            toast("Список контрагентов без операций изменился. Выберите записи для удаления заново.");
            return;
          }
        }
        await current.applyChanges({ ...changes, mergePlans }, current);
        await history.record({label:summary,count,links,removed,additions:newTarget ? [newTarget] : [],serverLinks},
          mode === "off" ? "Справочник обновлён на этом устройстве." : "Правки справочника в очереди на отправку.");
        setSelected(new Set());
      });
    } catch (error) {
      if (error instanceof Error && error.message === PLAN_PENDING) return toast(PLAN_PENDING);
      toast("Не удалось изменить справочник. Проверьте очередь правок.", { tone: "err" });
    } finally {
      setChanging(false);
    }
  }

  function mergeAllGroups(groups: MergeSelection<Row>[], kind: "exact" | "similar") {
    const rows = groups.flatMap(({keep, sources}) => [keep, ...sources]);
    if (new Set(rows.map(r => r.id)).size !== rows.length || !rows.every(stillAvailable)) {
      toast("Состав групп изменился. Проверьте записи перед объединением.");
      return;
    }
    const pairs = groups.flatMap(({keep, sources}) =>
      sources.map(r => ({ id: r.id, survivorId: keep.id })));
    if (!pairs.length) return;
    void changeDirectory({ pairs }, `Объединение групп: ${formatNum(groups.length)}`, kind);
  }

  /**
   * Завести контрагентов под выбранных получателей и привязать к ним операции.
   *
   * Две записи, а не одна: контрагент уходит в справочник, а операции получают
   * правку «Получатель» — тем же слоем, что и правка из редактора операции,
   * поэтому её видно в списке на отправку и можно откатить построчно. Если
   * контрагент с таким названием уже есть, заводим только связь.
   */
  async function adoptPayees(selection: OrphanPayee[], action:
    | { kind: "single"; renameTo?: string; useAssignment?: boolean }
    | { kind: "bulk" } = { kind: "single" }) {
    if (!selection.length || adopting || changing || !cache || !links || !drafts) return;
    const currentItems = new Map(allOrphans.map(item => [dupKey(item.title), item]));
    if (selection.some(item => !samePayee(item, currentItems.get(dupKey(item.title))))) {
      toast("Список операций изменился. Выберите получателей заново и повторите привязку.", { tone: "err" });
      return;
    }
    const { pushMode: mode, token } = useZenmoneyStore.getState();
    let targets: BindingTarget[];
    if (action.kind === "bulk") {
      // Все варианты используют один снимок. В очередь попадут только строки
      // из подтверждённого предпросмотра, включая их исходные ID операций.
      const confirmed = await new Promise<BindingTarget[] | null>(finish => {
        setPreview({ items: selection, assignments, options, byName: byStatementName, finish });
      });
      setPreview(null);
      if (!confirmed) return;
      targets = confirmed;
    } else {
      const [item] = selection;
      const chosen = action.useAssignment ? assignments.get(item.title) : undefined;
      const title = action.renameTo?.trim() || item.title;
      const existing = chosen ?? byStatementName.get(dupKey(title));
      if (existing === null || chosen?.ambiguous || (action.useAssignment && !chosen)) {
        toast("Названия совпадают. Выберите контрагента из списка.");
        return;
      }
      targets = [{ item, title: existing?.title ?? title, id: existing?.id, assigned: !!chosen }];
    }
    const items = targets.map(t => t.item);
    const ops = items.reduce((n, o) => n + o.count, 0);
    const count = formatNum(ops);
    const operationCount = `${count} ${pluralRu(ops, ["операцию", "операции", "операций"])}`;
    // Несколько получателей могут ссылаться на одну новую запись.
    const toCreate = [...new Set(targets.filter(t => !t.id).map(t => t.title))];
    const bindingTitles = new Map(targets.map(t => [dupKey(t.item.title), t.title]));
    setBinding({ titles: bindingTitles });
    try {
      if (action.kind === "single" && !action.renameTo) {
        const [single] = targets;
        const ok = await confirm({
          title: "Проверка привязки",
          icon: <Link2 aria-hidden className="size-4" />,
          fullWidthMessage: true,
          message: <PayeeBindingReview target={single}
            ignoresAssignment={!single.assigned && assignments.has(single.item.title)} />,
          confirmLabel: single.id ? `Привязать ${operationCount}` : "Создать и привязать",
        });
        if (!ok) return;
      }
      const apply = await waitForUndoWindow(`После отсчёта привяжем ${operationCount}`);
      if (!apply) return;

      // Прервать можно только ожидание общей очереди, до начала записи.
      // Отложенный вызов после отмены не должен применить старый выбор.
      let waiting = true;
      setBinding({ titles: bindingTitles, stopWaiting: () => {
        if (!waiting) return;
        waiting = false;
        setBinding(null);
        toast("Привязка отменена. Операции не изменились.");
      } });
      await zenExclusive(async () => {
        if (!waiting) return;
        waiting = false;
        setBinding({ titles: bindingTitles });
        const latest = await getZenCache();
        const zen = useZenmoneyStore.getState();
        if (zen.pushMode !== mode) {
          toast("Привязка отменена из-за смены режима отправки. Проверьте режим в настройках и повторите привязку.", { tone: "err" });
          return;
        }
        if (!latest || token !== zen.token) {
          toast("Привязка отменена. Проверьте подключение к Дзен-мани и повторите попытку.", { tone: "err" });
          return;
        }
        // Фоновая синхронизация может пересобрать всю ленту. Сверяем только
        // подтверждённые группы и контрагентов, а для записи берём свежие данные.
        const dictionary = useCounterpartyEditsStore.getState();
        const pending = useDraftsStore.getState();
        const original = useEditsStore.getState();
        const live = counterpartyLinks(latest, dictionary.created, original.edits, pending.drafts,
          pending.resend, useDeletedStore.getState().deletedSet, dictionary.renames, dictionary.merges, original.bases);
        const rows = new Map(useDataStore.getState().transactions.map(t => [t.id, t]));
        const groups = groupPayees(live.payees, rows);
        const changed = items.some(item => !samePayee(item, groups.get(dupKey(item.title))) ||
          item.txIds.some(id => links.draftIds.has(id) !== live.draftIds.has(id) ||
            !sameEntry(rows.get(id), transactionsById.get(id)) ||
            !sameEntry(original.edits[id], edits?.[id]) ||
            !sameEntry(pending.drafts[id], drafts[id])));
        if (changed) {
          toast("Привязка отменена. Операции изменились. Проверьте выбор и повторите привязку.", { tone: "err" });
          return;
        }
        const names = new Map<string, string[]>();
        const removed = new Set(dictionary.deleted);
        for (const m of [...latest.merchants, ...dictionary.created]) {
          if (removed.has(m.id) || dictionary.merges[m.id]) continue;
          const key = dupKey(dictionary.renames[m.id] ?? m.title);
          const ids = names.get(key) ?? [];
          if (!ids.includes(m.id)) ids.push(m.id);
          names.set(key, ids);
        }
        const additions = toCreate.map(title => ({ id: crypto.randomUUID(), title }));
        const newIds = new Set<string>(additions.map(m => m.id));
        const index = editedMerchantIndex(latest.merchants, [...dictionary.created, ...additions], dictionary.renames, latest.transactions);
        const changes: DirectoryEvent["links"] = [];
        const patches: Record<string, TransactionEdit> = {};
        const selectedByTx = new Map<string, string>();
        const updatedDrafts: ZenTransaction[] = [];
        for (const { item, title, id: expectedId, assigned } of targets) {
          const merchant = index.get(title.trim());
          const matches = names.get(dupKey(title)) ?? [];
          const valid = expectedId
            ? merchant === expectedId && matches.includes(expectedId) && (assigned || matches.length === 1)
            : merchant && matches.length === 0 && newIds.has(merchant);
          if (!merchant || !valid) {
            toast("Справочник изменился. Выберите контрагента заново и повторите привязку.", { tone: "err" });
            return;
          }
          changes.push({from:item.title,to:title,target:merchant,ids:item.txIds});
          for (const id of item.txIds) {
            // Черновик отправляется целиком, обычные правки по его id не применяются.
            if (live.draftIds.has(id)) updatedDrafts.push({ ...pending.drafts[id], merchant });
            else {
              patches[id] = { brand: title };
              selectedByTx.set(id, merchant);
            }
          }
        }
        const priorEdits: DirectoryEvent["priorEdits"] = {};
        for (const id of Object.keys(patches)) {
          if (original.edits[id]?.brand === undefined) continue;
          priorEdits[id] = {brand:original.edits[id].brand,rule:original.origins[id]?.includes("brand"),
            base:original.bases[id]?.brand};
        }
        const priorDrafts = Object.fromEntries(updatedDrafts.map(t => [t.id,pending.drafts[t.id].merchant]));
        const restore = await snapshotStores([
          [useCounterpartyEditsStore, ["counterpartyEdits"]],
          [useEditsStore, EDIT_STORE_KEYS],
          ...(updatedDrafts.length ? [[useDraftsStore, ["pendingTransactions"]] as const] : []),
        ]);
        try {
          await dictionary.addManyNew(additions);
          await useDraftsStore.getState().addMany(updatedDrafts);
          await useEditsStore.getState().setEditEach(patches, "user", selectedByTx);
        } catch (error) {
          await restore();
          throw error;
        }
        const linked = pluralRu(ops, ["Привязана", "Привязаны", "Привязано"]);
        const created = toCreate.length ? `. Новых контрагентов: ${formatNum(toCreate.length)}` : "";
        await history.record({label:"Привязка получателей",count:ops,links:changes,removed:[],additions,priorEdits,priorDrafts},
          `${linked} ${count} ${pluralOps(ops)}${created}.`);
        await useDataStore.getState().refresh();
        setOrphanSel(previous => new Set([...previous].filter(key => !bindingTitles.has(key))));
        setChoices(previous => {
          const next = new Map(previous);
          for (const item of items) next.delete(item.title);
          return next;
        });
      });
    } catch {
      toast("Не удалось привязать операции. Проверьте очередь правок.", { tone: "err" });
    } finally {
      setBinding(current => current?.titles === bindingTitles ? null : current);
    }
  }

  // CSV mode — no Zenmoney cache, nothing to edit / sync.
  if (cache === undefined || !loaded) return <div className="min-h-[60vh]" aria-busy="true" />;
  if (cache === null) {
    return (
      <p className="text-sm text-muted">
        Чтобы добавлять и редактировать контрагентов, подключите Дзен-мани в настройках.
      </p>
    );
  }

  // Bare content — the card + heading come from OperationsSettings.
  return (
    <div ref={host} className={clsx("relative space-y-3",
      // Запас прокрутки под плавающей панелью не меняет размер карточки.
      (selectedRows.length > 0 || showBulk) && "after:absolute after:top-full after:h-52 md:after:h-28 after:w-px after:pointer-events-none")}>
      <CounterpartyPlanProvider>
      <StickyToolbar>
        <SearchInput
          value={query}
          onChange={changeQuery}
          placeholder="Поиск по всем разделам…"
          className="flex-1 min-w-0 max-sm:basis-full"
        />

        <CounterpartyViewMenu value={view} open={menuOpen} setOpen={setMenuOpen}
          counts={counts} searching={!!term} onChange={changeView} />
        <button
          type="button"
          disabled={changing || adopting}
          onClick={() => setModal({ kind: "create" })}
          className="btn-primary text-sm shrink-0 max-[450px]:p-2.5"
        >
          <Plus className="w-4 h-4" />
          <span className="max-[450px]:sr-only">Добавить</span>
        </button>
      </StickyToolbar>

      {selectedRows.length > 0 && !changing && (
        <SelectionBar count={selectedRows.length} onClear={clearSelection}
          countSuffix={selectedHere < selectedRows.length && ` (вне поиска: ${formatNum(selectedRows.length - selectedHere)})`}
          detail={selectedOps > 0 && `${formatNum(selectedOps)} ${pluralOps(selectedOps)}`}>
          <CounterpartySelectionActions
            merge={{
              onClick: () => setModal({ kind: "merge", rows: selectedRows, similar: false }),
              disabled: bulkTransferDisabled || selectedRows.length < 2,
              title: selectedRows.length < 2 ? "Выберите хотя бы двух контрагентов" : !selectedPlans && !selectedOps ? "У выбранных контрагентов нет операций"
                : hasDrafts ? "Сначала отправьте новых контрагентов в Дзен-мани" : "Выберите, кого из отмеченных контрагентов оставить. К нему перейдут операции остальных.",
            }}
            transfer={{
              onClick: () => setModal({ kind: "transfer", rows: selectedRows }),
              disabled: bulkTransferDisabled,
              title: !selectedPlans && !selectedOps ? "Нет операций для переноса"
                : hasDrafts ? "Сначала отправьте новых контрагентов в Дзен-мани" : "Перенести операции к другому контрагенту и удалить выбранные записи",
            }}
          />
          <button disabled={!!selectedPlans || changing || adopting} title={selectedPlans ? PLAN_BLOCK : undefined} onClick={() => deleteRows(selectedRows)} className={clsx("btn-danger max-[380px]:w-[38px]", selectionButton)}>
            <Trash2 className="size-4 min-[380px]:max-[540px]:hidden" />
            <span className="max-[380px]:sr-only">Удалить</span>
          </button>
        </SelectionBar>
      )}

      {dupOnly && (
        <CounterpartyDuplicates matches={matchingGroups} allSimilar={matches.similar} search={search} busy={changing || adopting || saving}
          onMark={mark}
          onOpen={openOperations} onMergeAll={mergeAllGroups}
          onTransfer={rows => setModal({kind: "transfer", rows})}
          onMerge={(keep, sources) => {
            if (!stillAvailable(keep) || sources.some(r => !stillAvailable(r))) return;
            void changeDirectory({ pairs: sources.map(r => ({ id: r.id, survivorId: keep.id })) },
              `Объединение в «${keep.title}». Записей к удалению: ${sources.length}`);
          }} />
      )}

      {preview && <PayeeBindingModal preview={preview} />}
      {showBulk && !adopting && (
        <SelectionBar count={selectedOrphans.length} onClear={clearPayeeSelection}
          countSuffix={<>
            <span className="sr-only"> {pluralRu(selectedOrphans.length, ["получатель", "получателя", "получателей"])}</span>
            {selectedOutside > 0 && <button className="ml-2 text-accent hover:underline" onClick={() => resetList("selected")}>
              Вне поиска · {formatNum(selectedOutside)}
            </button>}
          </>}
          detail={`${formatNum(selectedOrphanOps)} ${pluralOps(selectedOrphanOps)}`}>
          <button type="button" className="btn-primary text-sm" disabled={changing}
            onClick={() => adoptPayees(selectedOrphans, { kind: "bulk" })}>
            <Link2 className="size-4" /> Привязать
          </button>
        </SelectionBar>
      )}
      {orphanOnly && (
        <CounterpartyList view="orphans" search={search} count={orphanPayees.length} operations={orphanCount}
          actions={onlySelected
            ? <button className="text-xs text-accent hover:underline" onClick={() => resetList("results")}>Вернуться к выдаче</button>
            : <CounterpartyLinkSettings busy={changing || adopting || pushing} />}
          detail={binding?.stopWaiting && <>
            Ждём синхронизации.{" "}
            <button type="button" className="text-accent hover:underline" onClick={binding.stopWaiting}>Отменить привязку</button>
          </>}>
          <div style={{ fontSize: "var(--tbl-font)" }}>
            <div className="list-head sticky sticky-under-toolbar z-10 bg-panel flex items-center gap-3 px-3 py-2 max-sm:gap-1 max-sm:px-1.5">
              <span className="w-6 shrink-0 flex items-center justify-center">
                {showChecks && <Checkbox
                  disabled={!orphanPayees.length}
                  checked={allPayeesChecked}
                  indeterminate={selectedVisible > 0 && !allPayeesChecked}
                  onChange={togglePayees}
                  label="Выделить все"
                />}
              </span>
              <span className={clsx("flex-1 min-w-0 truncate", !showChecks && "-ml-9 mr-9 max-sm:-ml-7 max-sm:mr-7")}>Получатель<span className="max-md:hidden"> в операции</span><span className="sm:hidden"> → Контрагент</span></span>
              <span className="flex-1 min-w-0 truncate pl-2 max-sm:hidden">Контрагент</span>
              <span className="shrink-0 text-right max-sm:sr-only" style={{ width: scaledWidth("6rem") }}>Операций</span>
              {!hideActions && <span className="shrink-0 w-28 max-sm:sr-only text-center">Действия</span>}
            </div>
            {!orphanPayees.length && <SectionEmpty variant="compact">
              {allOrphans.length ? "Ничего не найдено." : "Нет получателей без привязки."}
            </SectionEmpty>}
            <DirectoryRows items={orphanPayees} roomy withHint={orphanPayees.some(o => search?.hits.get(o))}>
              {(o) => {
                const key = dupKey(o.title);
                const target = assignments.get(o.title);
                const statementMatch = byStatementName.get(key);
                const recipient = target?.ambiguous ? null : target ?? statementMatch;
                const create = recipient !== null && !recipient?.id;
                const action = create ? `Создать контрагента «${recipient?.title ?? o.title}» и привязать к нему операции`
                  : recipient ? `Привязать «${o.title}» к «${recipient.title}»`
                  : "В справочнике несколько совпадений. Выберите контрагента или укажите другое название.";
                const bindingTitle = binding?.titles.get(key);
                const openOrphan = () => openOperations(o);
                return (
                  <div key={key} {...tableRowMenu([
                    { label: "Показать операции", icon: List, run: openOrphan },
                    { label: "Привязать под другим именем", icon: Pencil, disabled: !!bindingTitle, run: () => setModal({ kind: "adopt", payee: o }) },
                    { label: statementMatch === undefined ? "Создать по имени получателя" : "Привязать по имени получателя",
                      icon: statementMatch === undefined ? UserPlus : Link2,
                      disabled: changing || adopting || statementMatch === null, run: () => adoptPayees([o]) },
                  ])} className="px-3 flex items-center gap-3 hover:bg-panel2/30 max-sm:grid max-sm:grid-cols-[24px_minmax(0,1fr)_auto_auto] max-sm:grid-rows-[auto_auto] max-sm:gap-x-1 max-sm:gap-y-0 max-sm:px-1.5 max-sm:py-1">
                    <span className="w-6 shrink-0 flex items-center justify-center max-sm:row-span-2">
                      {showChecks && <Checkbox
                        checked={orphanSel.has(key)}
                        onChange={() =>
                          setOrphanSel((s) => {
                            const next = new Set(s);
                            if (next.has(key)) next.delete(key);
                            else next.add(key);
                            return next;
                          })
                        }
                        label={`Выбрать «${o.title}»`}
                      />}
                    </span>
                    <span className={clsx("flex-1 min-w-0 truncate max-sm:text-xs max-sm:text-muted max-sm:self-end", !showChecks && "-ml-9 mr-9 max-sm:-ml-7 max-sm:mr-0")} title={o.title}>
                      <SearchName title={o.title} query={search?.query} hint={search?.hits.get(o)}/>
                    </span>
                    <div className={clsx("flex-1 min-w-0 max-sm:col-start-2 max-sm:row-start-2 max-sm:self-start", !showChecks && "max-sm:-ml-7")}>
                      {bindingTitle ? (
                        <div className="flex items-center gap-2 min-h-8 px-2 text-muted max-sm:px-0" aria-busy="true">
                          <LoaderCircle aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
                          <span className="truncate">Привязка к «{bindingTitle}»</span>
                        </div>
                      ) : <CounterpartySuggestion payee={o.title} value={target} statementMatch={statementMatch} options={options} pending={pendingTitles} layoutRef={host}
                        onPick={choice => setChoices(previous => new Map(previous).set(o.title, choice))} />}
                    </div>
                    <span className="shrink-0 text-right max-sm:max-w-7 max-sm:row-span-2" style={{ width: scaledWidth("6rem") }}>
                      <button onClick={openOrphan} title="Показать операции этого получателя"
                        className="tabular-nums hover:underline px-1 -mr-1 rounded">
                        {formatNum(o.count)}
                      </button>
                    </span>
                    {!hideActions && <span className="shrink-0 w-28 max-sm:w-8 flex justify-center max-sm:row-span-2">
                      <button type="button" disabled={adopting || changing || recipient === null}
                        onClick={() => adoptPayees([o], { kind: "single", useAssignment: !!target })}
                        title={action} aria-label={action}
                        className="btn-icon gap-1.5 text-xs font-medium text-accent">
                        {create ? <UserPlus className="size-4" /> : <Link2 className="size-4" />}
                        <span className="max-sm:hidden">{create ? "Создать" : "Привязать"}</span>
                      </button>
                    </span>}
                  </div>
                );
              }}
            </DirectoryRows>
          </div>
        </CounterpartyList>
      )}

      {orphanOnly && history.log.saved.length > 0 && (
        <SavedMatches saved={history.log.saved} query={query} titles={titlesById} forget={history.forget} />
      )}
      {view === "unused" && (
        <CounterpartyUnused key={query} rows={unused} search={search} busy={changing || adopting || pushing}
          onRestore={id => void restoreCounterparty(id)}
          onDelete={cleanup => void changeDirectory({ cleanup },
            `Удаление контрагентов без операций: ${formatNum(Object.keys(cleanup).length)}`)} />
      )}

      {table && (
      <CounterpartyList view={view} search={search} count={rows.length} operations={rows.reduce((sum, row) => sum + row.count, 0)}>
        <div style={{ fontSize: "var(--tbl-font)" }}>
          <div className="list-head sticky sticky-under-toolbar z-10 bg-panel flex items-center gap-3 px-3 py-2 max-sm:gap-1 max-sm:px-1.5">
            <span className="w-6 shrink-0 flex items-center justify-center">
              <Checkbox
                checked={allSelected}
                indeterminate={selectedHere > 0 && !allSelected}
                disabled={changing || adopting || !selectable.length}
                onChange={toggleAll}
                label="Выделить все"
              />
            </span>
            <span className="flex flex-1 min-w-0"><DirectoryHeader column="title" sort={sort} onChange={orderBy} /></span>
            <span className="hidden md:flex w-[26%]"><DirectoryHeader column="category" sort={sort} onChange={orderBy} /></span>
            <span className="hidden lg:flex w-48"><DirectoryHeader column="last" sort={sort} onChange={orderBy} /></span>
            <span className="flex justify-end w-28 max-sm:w-14"><DirectoryHeader column="count" sort={sort} onChange={orderBy} /></span>
            {!hideActions && <span className="w-9 shrink-0 text-center md:w-28">
              <span className="max-md:sr-only">Действия</span>
            </span>}
          </div>

          {rows.length === 0 ? (
            <SectionEmpty variant="compact">
              {view === "pending" && !lists.pending.length ? "Нет изменений для отправки."
                : !query.trim() && view === "stale" ? "Нет контрагентов с последней операцией более года назад."
                : !query.trim() && view === "recent" ? "За последние 30 дней новых контрагентов нет."
                : !query.trim() && view === "once" ? "Нет контрагентов с одной операцией."
                : allRows.length === 0 ? "Контрагенты не найдены."
                : "Ничего не найдено."}
            </SectionEmpty>
          ) : (
            <DirectoryRows items={rows} withHint={rows.some(row => search?.hits.get(row))}>
              {(row) => {
                // A merged row is on its way out too — same struck-through
                // treatment as a delete, but it says where the operations went.
                const gone = row.isDeleted || row.mergedInto !== undefined;
                const locked = destinations.has(row.id);
                const blocked = gone || locked || changing || adopting;
                const destination = row.mergedInto && titlesById.get(row.mergedInto);
                const buttons: (RowAction & { hint?: string })[] = gone ? [
                  { label: row.mergedInto ? "Отменить объединение" : "Отменить удаление", icon: Undo2,
                    disabled: pushing || changing || adopting, run: () => void restoreCounterparty(row.id) },
                ] : [
                  { label: "Переименовать контрагента", icon: Pencil, disabled: changing || adopting, run: () => setModal({ kind: "rename", row }) },
                  { label: "Перенести операции на другого контрагента", icon: Combine, disabled: (!row.count && !row.hasPlan) || blocked || row.isNew,
                    hint: row.hasPlan ? "Перенести операции и планы к другому контрагенту" : !row.count ? "Нет операций для переноса"
                      : row.isNew ? "Сначала отправьте нового контрагента в Дзен-мани" : "Перенести операции к другому контрагенту и удалить эту запись",
                    run: () => transferOne(row) },
                  { label: "Удалить контрагента", icon: Trash2, danger: true, disabled: blocked || row.hasPlan, hint: row.hasPlan ? PLAN_BLOCK : undefined, run: () => deleteRows([row]) },
                ];
                const actions: RowAction[] = [
                  { label: "Показать операции", icon: List, disabled: !row.count, run: () => openOperations(row) },
                  ...buttons,
                ];
                return (
                <div
                  key={row.id}
                  {...tableRowMenu(actions)}
                  onDoubleClick={(e) => onRowDoubleClick(e, row)}
                  className={clsx(
                    "flex items-center gap-3 px-3 py-1.5 hover:bg-panel2/40 select-none max-sm:gap-1 max-sm:px-1.5",
                    selected.has(row.id) && "bg-accent/5",
                    gone && "opacity-50"
                  )}
                >
                  <span className="w-6 shrink-0 flex items-center justify-center">
                    <Checkbox
                      disabled={blocked}
                      checked={!gone && !locked && selected.has(row.id)}
                      onChange={(_, gesture) => toggleOne(row.id, gesture.shift)}
                      title={locked ? "Сначала отправьте или отмените объединение" : blocked ? undefined
                        : "Чтобы выбрать несколько строк подряд, удерживайте Shift и нажмите на флажок в последней строке"}
                      label={`Выбрать ${row.title}`}
                    />
                  </span>
                  <span className="flex items-center gap-2 min-w-0 flex-1">
                    {row.isRenamed && !gone && (
                      <span className="w-1.5 h-1.5 rounded-full bg-warn shrink-0" />
                    )}
                    <button className={clsx("truncate text-left hover:text-accent hover:underline", gone && "line-through")}
                      title={"Открыть карточку «" + row.title + "»"} onClick={e => {
                        clearTimeout(cardTimer.current);
                        if (!e.detail) setDetail(row.id);
                        else if (e.detail === 1) cardTimer.current = window.setTimeout(() => setDetail(row.id),250);
                      }} onDoubleClick={() => {
                        clearTimeout(cardTimer.current);
                        if (!gone && !changing && !adopting) setModal({kind:"rename",row});
                      }}>
                      <SearchName title={row.title} query={search?.query} hint={search?.hits.get(row)}/>
                    </button>
                    {row.hasPlan && <CounterpartyPlanLink row={row} disabled={changing || adopting || saving} />}
                    {view === "pending" && !gone && !row.isNew && !locked && <Badge tone="neutral">
                      {row.isRenamed ? "Переименование" : "Правка операций"}</Badge>}
                    {row.isNew && !gone && (
                      <Badge tone="accent" className="shrink-0">
                        Новый
                      </Badge>
                    )}
                    {locked && <Badge tone="neutral" title="Сначала отправьте или отмените объединение">Принимает операции</Badge>}
                    {row.isDeleted && (
                      <Badge tone="expense" className="shrink-0">
                        Удалён
                      </Badge>
                    )}
                    {row.mergedInto && (
                      <Badge tone="accent" className="max-w-[50%]" title={destination ? `После отправки изменений операции перейдут к контрагенту «${destination}»` : "Объединение ожидает отправки"}>
                        <span className="truncate">→ {destination ?? "Объединение"}</span>
                      </Badge>
                    )}
                  </span>
                  <span className="hidden md:block w-[26%] min-w-0 text-muted"><MainCategory name={row.category} /></span>
                  <span className="hidden lg:block w-48 text-muted tabular-nums">{row.last ? formatDate(row.last) : "—"}</span>
                  <span className="flex items-center justify-end w-28 max-sm:w-14">
                    {row.count ? <button onClick={() => openOperations(row)} title="Показать операции контрагента"
                      className="tabular-nums hover:underline px-1 -mr-1 rounded">{formatNum(row.count)}</button>
                      : <span className="text-muted">—</span>}
                  </span>
                  {!hideActions && <span className="flex justify-center w-9 shrink-0 md:w-28">
                    {!gone && <button type="button" aria-label={`Действия с «${row.title}»`} aria-haspopup="menu"
                      className="btn-icon md:hidden" title="Действия" onClick={e => openTableRowMenu(e, actions)}>
                      <Ellipsis className="size-4" />
                    </button>}
                    {buttons.map(({label, icon: Icon, disabled, danger, run, hint}) =>
                      <button key={label} type="button" aria-label={label} disabled={disabled}
                        title={gone && pushing ? "Дождитесь окончания отправки"
                          : disabled && locked ? "Сначала отправьте или отмените объединение"
                          : hint ?? label}
                        className={clsx(danger ? "btn-icon-danger" : "btn-icon", !gone && "max-md:hidden")}
                        onClick={e => run(e.currentTarget)}>
                        <Icon className="size-4" />
                      </button>)}
                  </span>}
                </div>
                );
              }}
            </DirectoryRows>
          )}
        </div>
      </CounterpartyList>
      )}
      {view === "pending" && history.log.events.length > 0 && (
        <PendingGroups log={history.log} cache={cache} query={query}
          remember={history.remember} undo={history.undo} />
      )}

      {card && <CounterpartyCard row={card} transactions={transactionsById} matches={[...matches.exact,...matches.similar]}
        planned={planned.has(card.id)} rules={rules} onClose={() => setDetail(undefined)}
        onRename={card.isDeleted || card.mergedInto || changing || adopting ? undefined :
          () => {setDetail(undefined);setModal({kind:"rename",row:card});}}
        onCompare={setDetail} onOpen={(target, filter) => {setDetail(undefined);openOperations(target, filter);}}/>}
      {modal?.kind === "merge" && (
        <CounterpartyMergeModal rows={modal.rows} similar={modal.similar}
          onClose={() => setModal(null)}
          onMerge={(keep, sources) => {
            if (modal.rows.some(r => !stillAvailable(r))) {
              setModal(null);
              toast("Справочник изменился. Проверьте список ещё раз.");
              return;
            }
            void changeDirectory(
              { pairs: sources.map(r => ({ id: r.id, survivorId: keep.id })) },
              `Объединение в «${keep.title}»`
            );
          }} />
      )}
      {modal && modal.kind !== "delete" && modal.kind !== "transfer" && modal.kind !== "merge" && (
        <CounterpartyModal
          busy={adopting || changing}
          record={history.record}
          row={modal.kind === "rename" ? modal.row : undefined}
          payee={modal.kind === "adopt" ? modal.payee : undefined}
          existing={available.map((r) => ({ id: r.id, title: r.title }))}
          onAdopt={(title) =>
            modal.kind === "adopt" ? adoptPayees([modal.payee], { kind: "single", renameTo: title }) : undefined
          }
          onClose={() => setModal(null)}
        />
      )}
      {(modal?.kind === "delete" || modal?.kind === "transfer") &&
        (() => {
          // Окно одно на обе задачи: механика переноса та же, что при удалении
          // с переездом, — меняются только вопрос и обязательность цели.
          const picked = modal.rows;
          return (
            <CounterpartyDeleteModal
              mode={modal.kind}
              targets={picked.map((r) => ({
                id: r.id,
                title: r.title,
                count: r.count,
                isNew: r.isNew,
                hasPlan: planned.has(r.id),
              }))}
              options={transferTargets(picked)}
              onApply={destination => {
                if (picked.some(r => !stillAvailable(r))) {
                  setModal(null);
                  toast("Справочник изменился. Проверьте список ещё раз.");
                  return;
                }
                const newTarget = destination && "newTitle" in destination
                  ? {id: crypto.randomUUID(), title: destination.newTitle} : undefined;
                const targetId = destination && "id" in destination ? destination.id : newTarget?.id;
                const pairs = targetId ? picked.map(r => ({ id: r.id, survivorId: targetId })) : [];
                const removeIds = targetId ? [] : picked.map(r => r.id);
                void changeDirectory({ pairs, removeIds, newTarget }, targetId ? "Перенос операций и объединение" : "Удаление контрагентов");
              }}
              onClose={() => setModal(null)}
            />
          );
        })()}
      </CounterpartyPlanProvider>
    </div>
  );
}

/** Create / rename dialog — a single «Название» field, in the app's style.
 *  В режиме привязки (`payee`) то же поле отвечает на другой вопрос: под каким
 *  именем получатель попадёт в справочник и в операции. */
function CounterpartyModal({
  record,
  busy,
  row,
  payee,
  existing,
  onAdopt,
  onClose,
}: {
  record: ReturnType<typeof useDirectoryHistory>["record"];
  busy: boolean;
  row?: Row;
  payee?: OrphanPayee;
  existing: { id: string; title: string }[];
  onAdopt?: (title: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [title, setTitle] = useState(row?.title ?? payee?.title ?? "");

  // Фокус сразу в поле названия; вернуть его на место при закрытии — забота
  // `Modal`.
  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, []);

  const trimmed = title.trim();
  const matches = existing.filter(
    (e) => e.id !== row?.id && dupKey(e.title) === dupKey(trimmed)
  );
  const duplicate = matches.length > 0;
  const ambiguous = matches.length > 1;
  // При привязке совпадение с существующим — не ошибка, а второй сценарий:
  // операции уедут на уже заведённого контрагента, нового не появится.
  const canSave = !busy && (payee
    ? trimmed.length > 0 && !ambiguous
    : trimmed.length > 0 && !duplicate && trimmed !== row?.title);

  async function save() {
    if (!canSave || saving.current) return;
    saving.current = true;
    try {
      if (payee) {
        onClose();
        await onAdopt?.(trimmed);
        return;
      }
      const store = useCounterpartyEditsStore.getState();
      if (row) {
        await renameCounterparty(row.id, row.title, trimmed);
        // Правила ссылаются на контрагента ТЕКСТОМ, а не записью справочника.
        // Не перепиши мы их здесь — правило продолжило бы требовать старое имя,
        // которого в справочнике уже нет: правка не приживается, а «ждут записи»
        // не гаснет (issue #60).
        await useCategoryRulesStore.getState().renamePayee(row.title, trimmed);
        await record({label: "Переименование «" + row.title + "» → «" + trimmed + "»",count:row.count,
          rename:{id:row.id,before:row.title,after:trimmed},removed:[],additions:[],links:[]});
      } else {
        const item = {id:crypto.randomUUID(),title:trimmed};
        await store.addNew(item);
        await record({label:"Создание «" + trimmed + "»",count:0,links:[],removed:[],additions:[item]});
      }
      onClose();
    } catch {
      toast("Не удалось сохранить контрагента. Проверьте очередь правок.", { tone: "err", aboveModal: true });
    } finally {
      saving.current = false;
    }
  }

  return (
    <Modal onClose={onClose} width="md" initialFocus={false}>
      <ModalHeader
        icon={payee ? UserPlus : row ? Pencil : Plus}
        title={
          payee
            ? "Привязать получателя"
            : row
              ? "Редактирование контрагента"
              : "Новый контрагент"
        }
      />

      <ModalBody gap={0}>
        {payee && (
          <p className="text-xs text-muted mb-3">
            Получатель в операции — «{payee.title}».
            Выберите контрагента из справочника или введите новое название.
            К этому контрагенту мы привяжем {formatNum(payee.count)}{" "}
            {pluralRu(payee.count, ["операцию", "операции", "операций"])}.
          </p>
        )}
        <label htmlFor="cp-name" className="label block mb-1">
          Название
        </label>
        {/* В привязке — с подсказками из справочника: чаще всего банковскую
            строку нужно свести к уже существующему контрагенту. */}
        {payee ? (
          <Combobox
            ariaLabel="Название"
            value={title}
            options={existing.map((e) => e.title)}
            onChange={setTitle}
            placeholder="Например, Ёлочка у дома"
          />
        ) : (
          <input
            id="cp-name"
            ref={inputRef}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && save()}
            placeholder="Например, Ёлочка у дома"
            autoComplete="off"
            className="input w-full text-sm"
          />
        )}
        <p role="status" className={clsx("text-xs mt-1 overflow-auto", payee ? "h-12 sm:h-8" : "h-8 sm:h-4",
          duplicate && !payee ? "text-warn" : "text-muted")}>
          {busy ? "Дождитесь завершения предыдущего действия."
            : !trimmed ? null
            : payee ? ambiguous ? "Несколько совпадений. Выберите запись в таблице или укажите другое название."
              : duplicate ? `Привяжем операции к «${matches[0].title}» из справочника.`
              : "Создадим контрагента и привяжем к нему операции."
            : duplicate ? "Контрагент с таким названием уже есть." : null}
        </p>
      </ModalBody>

      <ModalFooter>
        <button type="button" onClick={onClose} className="btn-ghost text-sm">
          Отмена
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!canSave}
          className="btn-primary text-sm"
        >
          {payee ? "Привязать" : row ? "Сохранить" : "Создать"}
        </button>
      </ModalFooter>
    </Modal>
  );
}
