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
import { CounterpartyDuplicates, CounterpartyMergeModal } from "./CounterpartyDuplicates";
import { CounterpartyLinkSettings } from "../pages/settings/CounterpartyLinkSettings";
import { CounterpartySuggestion } from "./CounterpartySuggestion";
import { dupKey, applyCounterpartyExclusions, findCounterpartyMatches, suggestPayees, type PayeeSuggestion, type MatchRow, type MatchGroup } from "../lib/counterpartyMatches";
import { readCounterpartyExclusions, useCounterpartyExclusions } from "../hooks/useCounterpartyExclusions";
import { CounterpartyUnused } from "./CounterpartyUnused";
import { CounterpartyViewMenu, type CounterpartyView } from "./CounterpartyViewMenu";
import { counterpartyUsage, plannedCounterparties } from "../lib/unusedCounterparties";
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
  ArrowRightLeft,
  UserPlus,
  Timer,
  TimerOff,
  LoaderCircle,
  CloudUpload,
  Monitor,
  XSquare,
} from "lucide-react";
import clsx from "clsx";
import { useZenmoneyStore, type PushMode } from "../store/useZenmoneyStore";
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
import { undoNotice, undoTimeLabel } from "../lib/undoTimer";
import { toast, waitForUndoWindow } from "../store/useToastStore";
import { confirm } from "../store/useConfirmStore";
import { zenExclusive } from "../lib/zenLock";
import { snapshotStores } from "../lib/storeSnapshot";
import { formatNum, formatDate } from "../lib/format";
import { pluralOps, pluralRu } from "../lib/plural";
import { Combobox } from "./Combobox";
import { CounterpartyHelp } from "./CounterpartyHelp";
import { directoryOrder, summarizeCounterparty, type DirectorySort, type CounterpartySummary } from "../lib/counterpartySummary";
import { DirectoryHeader, MainCategory } from "./CounterpartyColumns";
import {
  CounterpartyDeleteModal,
  type TransferTarget,
} from "./CounterpartyDeleteModal";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { SectionEmpty } from "./SectionEmpty";
import { SearchInput } from "./SearchInput";
import { SelectionSurface } from "./SelectionBar";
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

/** Получатель без привязки. В справочнике уже может быть совпадение. */
interface OrphanPayee {
  title: string;
  count: number;
  txIds: string[];
}

/** Читаем настройку и при открытом окне, как и при запуске waitForUndoWindow. */
function BindingTiming({ mode }: { mode: PushMode }) {
  const seconds = useDisplayStore(s => s.undoSeconds);
  const ClockIcon = seconds ? Timer : TimerOff;
  const DeliveryIcon = mode === "off" ? Monitor : CloudUpload;
  const delivery = {
    auto: "После привязки автоматически отправим изменения в Дзен-мани.",
    "on-sync": "Отправим изменения в Дзен-мани при следующей синхронизации.",
    manual: "Изменения останутся в очереди, пока вы не отправите их в Дзен-мани.",
    off: "Изменения сохранятся только на этом устройстве.",
  }[mode];
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        <ClockIcon aria-hidden className="size-4 mt-0.5 shrink-0" />
        <div>
          <div className="font-medium text-text">
            {seconds ? `Таймер отмены — ${undoTimeLabel(seconds)}` : "Таймер отмены выключен"}
          </div>
          {seconds ? "До конца отсчёта можно нажать «Отменить». Затем применим изменения."
            : "Привязка выполнится сразу после подтверждения. Кнопки «Отменить» не будет."}
        </div>
      </div>
      <div className="flex items-start gap-2">
        <DeliveryIcon aria-hidden className="size-4 mt-0.5 shrink-0" />
        <p>{delivery}{mode !== "off" && " После отправки отменить привязку одной кнопкой нельзя."}</p>
      </div>
    </div>
  );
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
  const undoSeconds = useDisplayStore(s => s.undoSeconds);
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
  const drafts = useDraftsStore(s => s.loaded ? s.drafts : null);
  const plans = usePlanActionsStore(s => s.loaded ? s.actions : null);
  const payloads = useDeletedPayloadsStore(s => s.loaded ? s.payloads : null);
  const hidden = useDeletedStore(s => s.loaded ? s.deletedSet : null);
  const resend = useDraftsStore(s => s.resend);
  const links = useMemo(() => cache && counterpartyLinks(
    cache, created, edits ?? {}, drafts ?? {}, resend, hidden ?? new Set(), renames, merges
  ), [cache, created, edits, drafts, resend, hidden, renames, merges]);
  const host = useRef<HTMLDivElement>(null);
  const [changing, setChanging] = useState(false);
  const [query, setQuery] = useState("");
  const [modal, setModal] = useState<ModalState>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [sort, setSort] = useState<DirectorySort>({key: "title", dir: "asc"});
  function orderBy(next: DirectorySort) {
    resetList(true);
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
  const adopting = binding !== null;
  const [orphanSel, setOrphanSel] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!loaded) hydrate();
  }, [loaded, hydrate]);

  useEffect(() => { void getZenCache(); }, []);

  const transactionsById = useMemo(() => new Map(transactions.map(t => [t.id, t])), [transactions]);
  const destinations = useMemo(() => new Set(Object.values(merges)), [merges]);
  const deletedSet = useMemo(() => new Set(deleted), [deleted]);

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
  }, [cache, links, renames, created, deletedSet, merges, transactionsById]);
  const allRows = useMemo(() => [...entries].sort(directoryOrder(sort)), [entries, sort]);

  const planned = useMemo(() => cache && plans ? plannedCounterparties(cache,plans) : new Set<string>(),[cache,plans]);
  const pending = useMemo(() => {
    const ids = new Set([...deleted, ...Object.keys(merges), ...destinations, ...Object.keys(renames), ...created.map(m => m.id)]);
    for (const row of allRows) if (row.txIds.some(id => edits?.[id]?.brand !== undefined || drafts?.[id])) ids.add(row.id);
    return ids;
  },[allRows, deleted,merges,destinations,renames,created,edits,drafts]);
  const lists = useMemo(() => {
    const now = new Date();
    const cutoff = yearAgo(now);
    const recent = now.getTime() - 30 * 86400000;
    return {
      all: allRows,
      stale: allRows.filter(r => r.last && r.last < cutoff),
      recent: allRows.filter(r => r.isNew || history.seen[r.id] >= recent),
      once: allRows.filter(r => r.count === 1),
      pending: allRows.filter(r => pending.has(r.id)),
    };
  },[allRows,history.seen,pending]);
  const table = view === "all" || view === "stale" || view === "recent" || view === "once" || view === "pending";
  const list = table ? lists[view] : allRows;
  const matchesTitle = useMemo(() => query.trim() ? directorySearch(query) : null, [query]);
  const rows = useMemo(() => matchesTitle ? list.filter(matchesTitle) : list, [list, matchesTitle]);
  const card = detail ? allRows.find(r => r.id === detail) : undefined;

  const available = useMemo(() => allRows.filter(r => !r.isDeleted && !r.mergedInto), [allRows]);
  // Счётчик и список включают все нулевые строки, даже когда удалить их нельзя.
  const zeroRows = useMemo(() => allRows.filter(r => !r.count), [allRows]);
  const unused = useMemo(() => {
    if (view !== "unused") return [];
    const usage = cache && edits && drafts && plans && payloads && hidden
      ? counterpartyUsage(cache, edits, drafts, plans, Object.values(payloads).filter(t => !hidden.has(t.id)))
      : null;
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
  }, [view, cache, edits, drafts, plans, payloads, hidden, zeroRows, destinations, planned]);
  const filteredUnused = useMemo(() => matchesTitle ? unused.filter(matchesTitle) : unused, [unused, matchesTitle]);
  const titlesById = useMemo(() => new Map(allRows.map(r => [r.id, r.title])), [allRows]);
  const availableById = useMemo(() => new Map(available.map(r => [r.id, r])), [available]);
  function stillAvailable(row: Row) {
    const current = availableById.get(row.id);
    return current && current.title === row.title && current.isNew === row.isNew &&
      sameOperations(row.txIds, current.txIds);
  }
  const { pairs: exclusions, saving, mark } = useCounterpartyExclusions();
  // Разбор комментариев за всю историю нужен только для «Дублей» и их
  // счётчика в открытом меню. Обычная правка в Drawer его не запускает.
  const needMatches = dupOnly || menuOpen || !!card;
  const candidates = useMemo(() => needMatches
    ? findCounterpartyMatches(available.filter(r => !r.isNew && !destinations.has(r.id)), transactionsById)
    : null, [needMatches, available, destinations, transactionsById]
  );
  const matches = useMemo(() => candidates && exclusions
    ? applyCounterpartyExclusions(candidates, available, exclusions)
    : { exact: [], similar: [], excluded: [] }, [candidates, available, exclusions]);
  const matchCount = matches.exact.length + matches.similar.length;

  // Обратная сторона справочника: получатели, которые есть в операциях, но
  // контрагента под собой не имеют. В Дзен-мани у операции два поля — ссылка на
  // контрагента (`merchant`, у нас `brand`) и свободный текст от банка
  // (`payee`). Пока ссылки нет, получатель живёт строкой: его не переименовать
  // разом, не объединить с дублями и не найти в справочнике.
  const allOrphans = useMemo(() => [...groupPayees(links?.payees, transactionsById).values()].sort(
    (a, b) => b.count - a.count || a.title.localeCompare(b.title, "ru")
  ), [links, transactionsById]);

  const [choices, setChoices] = useState(new Map<string, string | null>());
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
    const out = new Map(suggestions);
    const saved = new Map(history.log.saved.map(a => [aliasKey(a.from),a.target]));
    if (saved.size) for (const payee of allOrphans) {
      const id = saved.get(aliasKey(payee.title));
      const row = id && byId.get(id);
      if (row) out.set(payee.title,{id:row.id,title:row.title,reason:"Сохранённое соответствие"});
    }
    for (const [payee, id] of choices) {
      const chosen = id && byId.get(id);
      if (chosen) out.set(payee, {id: chosen.id, title: chosen.title, reason: "Ваш выбор"});
      else out.delete(payee);
    }
    return out;
  }, [options, suggestions, choices, history.log.saved, allOrphans]);

  const orphanPayees = useMemo(() => matchesTitle ? allOrphans.filter(matchesTitle) : allOrphans,
    [allOrphans, matchesTitle]);
  const selectedOrphans = orphanPayees.filter(o => orphanSel.has(dupKey(o.title)));
  const showChecks = allOrphans.length > 1 || hideActions;
  const showBulk = orphanOnly && selectedOrphans.length >= (hideActions ? 1 : 2);
  const ready = selectedOrphans.filter(o => assignments.has(o.title));
  const sameTargets = ready.length === selectedOrphans.length && ready.every(o =>
    assignments.get(o.title)?.id === byStatementName.get(dupKey(o.title))?.id);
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
  function resetList(keepSelection = false) {
    anchor.current = null;
    if (!keepSelection) setSelected(new Set());
    setOrphanSel(new Set());
    const top = host.current?.getBoundingClientRect().top;
    const header = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--app-header-h")) || 0;
    if (top !== undefined && top < header) window.scrollBy({ top: top - header - 8, behavior: "instant" });
  }
  const selectedOps = selectedRows.reduce((n, r) => n + r.count, 0);
  const bulkTransferDisabled = selectedOps === 0 || changing || adopting || hasDrafts;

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

  function removeOne(row: Row) {
    setModal({ kind: "delete", rows: [row] });
  }

  function transferOne(row: Row) {
    setModal({ kind: "transfer", rows: [row] });
  }

  // Сохраняем состав операций и справочника до открытия подтверждения.
  // Пока видна отмена, ни одна часть действия не попадает в очередь.
  async function changeDirectory(changes: CounterpartyChanges, summary: string, warning?: string) {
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
      if (affected.some(row => row.isNew && (row.count || planned.has(row.id)))) {
        setModal(null);
        toast("Сначала отвяжите операции или смените контрагента в плане.");
        return;
      }
      const count = affected.reduce((sum,row) => sum + row.count,0);
      const removed = affected.map(row => ({id:row.id,title:row.title,target:targets.get(row.id),
        local:row.isNew,rename:renames[row.id]}));
      const links = pairs.map(({id,survivorId}) => ({from:titlesById.get(id)!,to:targetTitle(survivorId),target:survivorId,ids:[]}));
      const related = relatedRules(affected.map(r => r.title),rules);
      const withPlan = affected.filter(r => planned.has(r.id));
      if (warning || pairs.length || related.length || withPlan.length) {
        const totals = new Map<string,number>();
        for (const id of targets.values()) totals.set(id,0);
        for (const row of allRows) {
          const id = targets.get(row.id) ?? row.id;
          if (totals.has(id)) totals.set(id, totals.get(id)! + row.count);
        }
        const notes = [
          warning || (pairs.length ? "Записей к удалению: " + formatNum(pairs.length) + ". Операций к переносу: " + formatNum(count) + "." : summary),
          `${undoNotice(undoSeconds)} ${{
            auto: "Отправим изменения в Дзен-мани автоматически.",
            "on-sync": "Отправим изменения при следующей синхронизации.",
            manual: "Изменения останутся в очереди до ручной отправки.",
            off: "Изменения сохранятся только на этом устройстве.",
          }[mode]}`,
          related.length ? "Связанных правил: " + related.length + ". В правилах могут остаться прежние названия. Проверьте условия и действия." : "",
          withPlan.length ? "Есть запланированные операции у " + withPlan.map(r => "«" + r.title + "»").join(", ") + ". Проверьте эти планы перед подтверждением." : "",
          mode !== "off" && pairs.length ? "После отправки отменить объединение одной кнопкой нельзя." : "",
          [...totals].map(([id,total]) => (newTarget ? "Будет создан контрагент «" : "Останется «") + targetTitle(id) + "» · " +
            formatNum(total) + " " + pluralOps(total)).join("\n"),
          links.map(l => "«" + l.from + "» → «" + l.to + "»").join("\n"),
        ];
        if (!await confirm({
          title: warning ? "Объединить одинаковые записи?" : pairs.length ? "Проверка объединения" : "Проверка перед удалением",
          message: notes.filter(Boolean).join("\n\n"),
          confirmLabel: pairs.length ? "Объединить" : "Подтвердить удаление",
          tone: "warning",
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
          pending.resend, removedOps.deletedSet, current.renames, current.merges);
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
        if (affected.some(r => planned.has(r.id) !== livePlans.has(r.id)) ||
            !sameEntry(related, relatedRules(affected.map(r => r.title), ruleStore.rules))) {
          toast("Изменились связанные планы или правила. Проверьте их и повторите действие.");
          return;
        }
        if (changes.cleanup) {
          const usage = counterpartyUsage(latest, original.edits, pending.drafts, planStore.actions,
            Object.values(restored.payloads).filter(t => !removedOps.deletedSet.has(t.id)));
          if (affected.some(r => usage.has(r.id) || changes.cleanup?.[r.id] !== r.title)) {
            toast("Список контрагентов без операций изменился. Выберите записи для удаления заново.");
            return;
          }
        }
        await current.applyChanges(changes, current);
        await history.record({label:summary,count,links,removed,additions:newTarget ? [newTarget] : [],serverLinks},
          mode === "off" ? "Справочник обновлён на этом устройстве." : "Правки справочника в очереди на отправку.");
        setSelected(new Set());
      });
    } catch {
      toast("Не удалось изменить справочник. Проверьте очередь правок.", { tone: "err" });
    } finally {
      setChanging(false);
    }
  }

  function mergeAllGroups(groups: MatchGroup<Row>[]) {
    const pairs = groups.flatMap(({ rows }) => rows.slice(1).map(r => ({ id: r.id, survivorId: rows[0].id })));
    if (!pairs.length) return;
    const moving = groups.reduce((n, g) => n + g.total - g.rows[0].count, 0);
    void changeDirectory({ pairs }, `Объединение групп: ${formatNum(groups.length)}`,
      `Групп: ${formatNum(groups.length)}. Записей к удалению: ${formatNum(pairs.length)}. Операций к переносу: ${formatNum(moving)}.\n\nВ каждой группе останется запись с наибольшим числом операций. Группы без операций и похожие названия пропустим.`);
  }

  /**
   * Завести контрагентов под выбранных получателей и привязать к ним операции.
   *
   * Две записи, а не одна: контрагент уходит в справочник, а операции получают
   * правку «Получатель» — тем же слоем, что и правка из редактора операции,
   * поэтому её видно в списке на отправку и можно откатить построчно. Если
   * контрагент с таким названием уже есть, заводим только связь.
   */
  async function adoptPayees(items: OrphanPayee[], renameTo?: string, useAssignments = false) {
    if (!items.length || adopting || changing || !cache || !links || !drafts) return;
    const currentItems = new Map(allOrphans.map(item => [dupKey(item.title), item]));
    if (items.some(item => !samePayee(item, currentItems.get(dupKey(item.title))))) {
      toast("Список операций изменился. Выберите получателей заново и повторите привязку.", { tone: "err" });
      return;
    }
    const { pushMode: mode, token } = useZenmoneyStore.getState();
    // Для отправки нужно точное написание названия из справочника.
    const targets = items.map(item => {
      const chosen = useAssignments ? assignments.get(item.title) : undefined;
      const title = chosen?.title ?? (renameTo?.trim() || item.title);
      const existing = chosen ?? byStatementName.get(dupKey(title));
      return { item, title: existing?.title ?? title, create: !existing, id: existing?.id, ambiguous: existing === null };
    });
    if (targets.some(t => t.ambiguous || (useAssignments && !t.id))) {
      toast("Названия совпадают. Выберите контрагента из списка.");
      return;
    }
    const toCreate = targets.filter((t) => t.create);
    const ops = items.reduce((n, o) => n + o.count, 0);
    const count = formatNum(ops);
    const operationCount = `${count} ${pluralRu(ops, ["операцию", "операции", "операций"])}`;
    const bindingTitles = new Map(targets.map(t => [dupKey(t.item.title), t.title]));
    setBinding({ titles: bindingTitles });
    try {
      if (!renameTo) {
        const single = targets.length === 1 ? targets[0] : null;
        const existingCount = targets.length - toCreate.length;
        const ignoresChoice = !useAssignments && targets.some(t => assignments.has(t.item.title));
        const ok = await confirm({
          title: single?.create ? "Создать контрагента?" : `Привязать ${operationCount}?`,
          message: (
            <div className="space-y-4">
              <div>
                {single ? (
                  single.create
                    ? <>Добавим в справочник контрагента <strong className="text-text">«{single.title}»</strong> и привяжем к нему {operationCount}.</>
                    : <>Привяжем {operationCount} к контрагенту <strong className="text-text">«{single.title}»</strong> из справочника.
                      {single.item.title !== single.title && ` Получатель в операции — «${single.item.title}».`}</>
                ) : useAssignments ? "Привяжем операции к выбранным контрагентам из справочника." : (
                  <>
                    Используем имена получателей.
                    {toCreate.length > 0 && ` Новых контрагентов: ${formatNum(toCreate.length)}.`}
                    {existingCount > 0 && ` Уже есть в справочнике: ${formatNum(existingCount)}.`}
                  </>
                )}
                {ignoresChoice && " Выбор в столбце «Контрагент» не учитывается."}
              </div>
              <BindingTiming mode={mode} />
              {!single && <div>{targets.map(t =>
                `«${t.item.title}»${useAssignments ? ` → «${t.title}»` : t.create ? " · создадим" : " · есть в справочнике"} · ${formatNum(t.item.count)} ${pluralOps(t.item.count)}`
              ).join("\n")}</div>}
            </div>
          ),
          confirmLabel: single?.create ? "Создать и привязать" : `Привязать ${operationCount}`,
          tone: "warning",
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
          pending.resend, useDeletedStore.getState().deletedSet, dictionary.renames, dictionary.merges);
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
        const additions = toCreate.map(({ title }) => ({ id: crypto.randomUUID(), title }));
        const newIds = new Set<string>(additions.map(m => m.id));
        const index = editedMerchantIndex(latest.merchants, [...dictionary.created, ...additions], dictionary.renames, latest.transactions);
        const changes: DirectoryEvent["links"] = [];
        const patches: Record<string, TransactionEdit> = {};
        const updatedDrafts: ZenTransaction[] = [];
        for (const { item, title, id: expectedId } of targets) {
          const merchant = index.get(title.trim());
          const matches = names.get(dupKey(title)) ?? [];
          const valid = expectedId
            ? merchant === expectedId && matches.includes(expectedId) && (useAssignments || matches.length === 1)
            : merchant && matches.length === 0 && newIds.has(merchant);
          if (!merchant || !valid) {
            toast("Справочник изменился. Выберите контрагента заново и повторите привязку.", { tone: "err" });
            return;
          }
          changes.push({from:item.title,to:title,target:merchant,ids:item.txIds});
          for (const id of item.txIds) {
            // Черновик отправляется целиком, обычные правки по его id не применяются.
            if (live.draftIds.has(id)) updatedDrafts.push({ ...pending.drafts[id], merchant });
            else patches[id] = { brand: title };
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
          await useEditsStore.getState().setEditEach(patches);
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
      <StickyToolbar>
        <SearchInput
          value={query}
          onChange={v => { resetList(true); setQuery(v); }}
          placeholder={orphanOnly ? "Поиск получателя…" : "Поиск контрагента…"}
          className="flex-1 min-w-0 max-sm:basis-full"
          endAction={orphanOnly ? null : <CounterpartyHelp view={view} />}
        />

        <CounterpartyViewMenu value={view} open={menuOpen} setOpen={setMenuOpen}
          counts={{ all: allRows.length, duplicates: matchCount, orphans: allOrphans.length, unused: zeroRows.length,
            stale:lists.stale.length, recent:lists.recent.length, once:lists.once.length,
            pending:lists.pending.length }}
          onChange={next => {
            resetList();
            setQuery("");
            setChoices(new Map());
            setView(next);
          }} />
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

      {/* Floating bulk-action bar — same shape as Операции and the drawer:
          pinned bottom-centre, count on top, actions underneath. */}
      {selectedRows.length > 0 && !changing && (
        <SelectionSurface>
          {/* Row 1: how many rows, and how many operations they hold — the
              latter is what actually gets its получатель cleared. */}
          <div className="flex items-center justify-center gap-x-4 gap-y-1 flex-wrap px-4 pt-2.5 pb-2 text-sm">
            <span>
              Выбрано:{" "}
              <strong className="tabular-nums">{formatNum(selectedRows.length)}</strong>
              {selectedHere < selectedRows.length && ` (вне поиска: ${formatNum(selectedRows.length - selectedHere)})`}
            </span>
            <span className="tabular-nums text-muted border-l border-border pl-4">
              {formatNum(selectedOps)} {pluralOps(selectedOps)}
            </span>
          </div>
          {/* Row 2: actions. */}
          <div className="flex items-center justify-center gap-2 flex-wrap px-4 pb-2.5 pt-2 border-t border-border">
            <button onClick={() => setModal({ kind: "merge", rows: selectedRows, similar: false })}
              disabled={bulkTransferDisabled || selectedRows.length < 2}
              title={selectedRows.length < 2 ? "Выберите хотя бы двух контрагентов" : selectedOps === 0 ? "У выбранных контрагентов нет операций"
                : hasDrafts ? "Сначала отправьте новых контрагентов в Дзен-мани" : "Выберите, кого из отмеченных контрагентов оставить. К нему перейдут операции остальных."}
              className="btn-primary text-sm disabled:opacity-40">
              <Combine className="w-4 h-4" /> Объединить
            </button>
            <button disabled={bulkTransferDisabled}
              title={selectedOps === 0 ? "Нет операций для переноса"
                : hasDrafts ? "Сначала отправьте новых контрагентов в Дзен-мани" : "Перенести операции к другому контрагенту и удалить выбранные записи"}
              onClick={() => setModal({ kind: "transfer", rows: selectedRows })}
              className="btn-ghost text-sm disabled:opacity-40">
              <ArrowRightLeft className="w-4 h-4" /> Перенести операции
            </button>
            <button disabled={changing || adopting} onClick={() => setModal({ kind: "delete", rows: selectedRows })} className="btn-danger text-sm">
              <Trash2 className="w-3.5 h-3.5" />
              Удалить
            </button>
            <button
              onClick={() => setSelected(new Set())}
              className="btn-ghost text-sm text-muted"
            >
              <XSquare className="w-3.5 h-3.5" />
              Снять выделение
            </button>
          </div>
        </SelectionSurface>
      )}

      {dupOnly && (
        <CounterpartyDuplicates matches={matches} query={query} busy={changing || adopting || saving}
          onMark={mark}
          onOpen={openOperations} onMergeAll={mergeAllGroups}
          onTransfer={rows => setModal({kind: "transfer", rows})}
          onMerge={(keep, sources) => {
            if (!stillAvailable(keep) || sources.some(r => !stillAvailable(r))) return;
            void changeDirectory({ pairs: sources.map(r => ({ id: r.id, survivorId: keep.id })) },
              `Объединение в «${keep.title}». Записей к удалению: ${sources.length}`);
          }} />
      )}

      {showBulk && !adopting && (
        <SelectionSurface>
          <div className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <strong>Выбрано получателей — {formatNum(selectedOrphans.length)}</strong>
            <button type="button" className="btn-icon" aria-label="Снять выделение" onClick={() => setOrphanSel(new Set())}>
              <XSquare className="size-4" />
            </button>
          </div>
          <div className="border-t border-border p-2 flex flex-col gap-1">
            {ready.length > 0 && (
              <button type="button" className="flex items-center gap-3 text-left rounded-control-sm px-3 py-2 hover:bg-panel2 disabled:opacity-50"
                disabled={changing} onClick={() => adoptPayees(ready, undefined, true)}>
                <Link2 className="size-4 text-accent shrink-0" />
                <span className="text-sm font-medium">Привязать к существующим ({formatNum(ready.length)})…
                  <span className="block text-xs font-normal text-muted">Только строки с выбранным контрагентом или подсказкой</span>
                </span>
              </button>
            )}
            {!sameTargets && (
              <button type="button" className="flex items-center gap-3 text-left rounded-control-sm px-3 py-2 hover:bg-panel2 disabled:opacity-50"
                disabled={changing} onClick={() => adoptPayees(selectedOrphans)}>
                <UserPlus className="size-4 text-accent shrink-0" />
                <span className="text-sm font-medium">Использовать имена получателей…
                  <span className="block text-xs font-normal text-muted">Создадим недостающих контрагентов. Выбор в таблице не учитывается.</span>
                </span>
              </button>
            )}
          </div>
        </SelectionSurface>
      )}
      {orphanOnly && (
        <div className="border border-border rounded-lg overflow-clip">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {allOrphans.length > 0 ? (
                <div className="font-medium tabular-nums" aria-live="polite">
                  {formatNum(orphanPayees.length)} {pluralRu(orphanPayees.length, ["получатель", "получателя", "получателей"])}
                  <span className="text-muted font-normal"> · {formatNum(orphanCount)} {pluralOps(orphanCount)}</span>
                </div>
              ) : <span className="text-muted">Нет получателей без привязки.</span>}
              {binding?.stopWaiting ? (
                <span className="text-xs text-muted">
                  Ждём синхронизации.{" "}
                  <button type="button" className="text-accent hover:underline" onClick={binding.stopWaiting}>Отменить привязку</button>
                </span>
              ) : allOrphans.length > 0 && (
                <span className="text-xs text-muted">Имя получателя указано, но связь с контрагентом ещё не установлена.</span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <CounterpartyLinkSettings busy={changing || adopting || pushing} />
              <CounterpartyHelp view={view} />
            </div>
          </div>
          {allOrphans.length > 0 && (
            <div className="border-t border-border"
              style={{ fontSize: "var(--tbl-font)" }}
            >
              <div className="list-head sticky sticky-under-toolbar z-10 bg-panel flex items-center gap-3 px-3 py-2 max-sm:gap-1 max-sm:px-1.5">
                <span className="w-6 shrink-0 flex items-center justify-center">
                  {showChecks && <Checkbox
                    checked={
                      orphanPayees.length > 0 && selectedOrphans.length === orphanPayees.length
                    }
                    onChange={() =>
                      setOrphanSel((s) =>
                        s.size === orphanPayees.length
                          ? new Set()
                          : new Set(orphanPayees.map((o) => dupKey(o.title)))
                      )
                    }
                    label="Выделить все"
                  />}
                </span>
                <span className={clsx("flex-1 min-w-0 truncate", !showChecks && "-ml-9 mr-9 max-sm:-ml-7 max-sm:mr-7")}>Получатель<span className="max-md:hidden"> в операции</span><span className="sm:hidden"> → Контрагент</span></span>
                <span className="flex-1 min-w-0 truncate pl-2 max-sm:hidden">Контрагент</span>
                <span className="shrink-0 text-right max-sm:sr-only" style={{ width: scaledWidth("6rem") }}>Операций</span>
                {!hideActions && <span className="shrink-0 w-28 max-sm:sr-only text-center">Действия</span>}
              </div>
              {!orphanPayees.length && <SectionEmpty variant="compact">Ничего не найдено.</SectionEmpty>}
              <DirectoryRows items={orphanPayees} roomy>
                {(o) => {
                  const key = dupKey(o.title);
                  const target = assignments.get(o.title);
                  const statementMatch = byStatementName.get(key);
                  const recipient = target ?? statementMatch;
                  const create = recipient === undefined;
                  const action = create ? `Создать контрагента «${o.title}» и привязать к нему операции`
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
                      <span className={clsx("flex-1 min-w-0 truncate max-sm:text-xs max-sm:text-muted max-sm:self-end", !showChecks && "-ml-9 mr-9 max-sm:-ml-7 max-sm:mr-0")} title={o.title}>{o.title}</span>
                      <div className={clsx("flex-1 min-w-0 max-sm:col-start-2 max-sm:row-start-2 max-sm:self-start", !showChecks && "max-sm:-ml-7")}>
                        {bindingTitle ? (
                          <div className="flex items-center gap-2 min-h-8 px-2 text-muted max-sm:px-0" aria-busy="true">
                            <LoaderCircle aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
                            <span className="truncate">Привязка к «{bindingTitle}»</span>
                          </div>
                        ) : <CounterpartySuggestion payee={o.title} value={target} statementMatch={statementMatch} options={options} layoutRef={host}
                          onPick={id => setChoices(previous => new Map(previous).set(o.title, id))}
                          onCreate={() => setModal({kind: "adopt", payee: o})} />}
                      </div>
                      <span className="shrink-0 text-right max-sm:max-w-7 max-sm:row-span-2" style={{ width: scaledWidth("6rem") }}>
                        <button onClick={openOrphan} title="Показать операции этого получателя"
                          className="tabular-nums hover:underline px-1 -mr-1 rounded">
                          {formatNum(o.count)}
                        </button>
                      </span>
                      {!hideActions && <span className="shrink-0 w-28 max-sm:w-8 flex justify-center max-sm:row-span-2">
                        <button type="button" disabled={adopting || changing || recipient === null}
                          onClick={() => adoptPayees([o], undefined, !!target)}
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
          )}
        </div>
      )}

      {orphanOnly && history.log.saved.length > 0 && (
        <SavedMatches saved={history.log.saved} query={query} titles={titlesById} forget={history.forget} />
      )}
      {view === "unused" && (
        <CounterpartyUnused key={query} rows={filteredUnused} searching={!!query.trim()} busy={changing || adopting || pushing}
          onRestore={id => void restoreCounterparty(id)}
          onDelete={cleanup => void changeDirectory({ cleanup },
            `Удаление контрагентов без операций: ${formatNum(Object.keys(cleanup).length)}`)} />
      )}

      {view === "recent" && <p className="text-xs text-muted">Контрагенты, которые впервые появились в этом профиле за последние 30 дней.</p>}
      {view === "pending" && history.log.events.length > 0 && (
        <PendingGroups log={history.log} cache={cache} query={query}
          remember={history.remember} undo={history.undo} />
      )}
      {table && (
      <div className="border border-border rounded-lg overflow-clip">
        <div style={{ fontSize: "var(--tbl-font)" }}>
          <div className="list-head sticky sticky-under-toolbar z-10 bg-panel flex items-center gap-3 px-3 py-2">
            <span className="w-6 shrink-0 flex items-center justify-center">
              <Checkbox
                checked={allSelected}
                indeterminate={selectedHere > 0 && !allSelected}
                disabled={changing || adopting || !selectable.length}
                onChange={toggleAll}
                label="Выделить все"
              />
            </span>
            <span className="flex-1 min-w-0"><DirectoryHeader column="title" sort={sort} onChange={orderBy} /></span>
            <span className="hidden md:flex w-[26%]"><DirectoryHeader column="category" sort={sort} onChange={orderBy} /></span>
            <span className="hidden lg:flex w-48"><DirectoryHeader column="last" sort={sort} onChange={orderBy} /></span>
            <span className="flex justify-end w-28 max-sm:w-20"><DirectoryHeader column="count" sort={sort} onChange={orderBy} /></span>
            {!hideActions && <span className="w-9 shrink-0 text-center md:w-28">
              <span className="max-md:sr-only">Действия</span>
            </span>}
          </div>

          {rows.length === 0 ? (
            <SectionEmpty variant="compact">
              {view === "pending" && !lists.pending.length ? "Нет изменений для отправки."
                : allRows.length === 0 ? "Контрагенты не найдены."
                : "Ничего не найдено."}
            </SectionEmpty>
          ) : (
            <DirectoryRows items={rows}>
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
                  { label: "Перенести операции на другого контрагента", icon: Combine, disabled: !row.count || blocked || row.isNew,
                    hint: !row.count ? "Нет операций для переноса"
                      : row.isNew ? "Сначала отправьте нового контрагента в Дзен-мани" : "Перенести операции к другому контрагенту и удалить эту запись",
                    run: () => transferOne(row) },
                  { label: "Удалить контрагента", icon: Trash2, danger: true, disabled: blocked, run: () => removeOne(row) },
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
                    "flex items-center gap-3 px-3 py-1.5 hover:bg-panel2/40 select-none",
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
                      {row.title}
                    </button>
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
                  <span className="flex items-center justify-end w-28 max-sm:w-20">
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
      </div>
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
            modal.kind === "adopt" ? adoptPayees([modal.payee], title) : undefined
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
