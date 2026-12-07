import { useAmountColumns } from "../hooks/useAmountColumns";
import { useRangeToggle } from "../hooks/useRangeToggle";
import type { SelectGesture } from "../lib/rangeSelection";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  CheckCircle2,
  Coins,
  List,
  Pencil,
  Sparkles,
  Tag,
  User,
  Wand2,
} from "lucide-react";
import { useDataStore } from "../store/useDataStore";
import { useDisplayStore } from "../store/useDisplayStore";
import { openTableRowMenu } from "../store/useTableRowMenu";
import { EDIT_STORE_KEYS, useEditsStore, type TransactionEdit } from "../store/useEditsStore";
import { applyFilters } from "../store/useFiltersStore";
import { useFiltersWithAvailableAccounts } from "../hooks/useFiltersWithAvailableAccounts";
import { useLocalPeriod } from "../hooks/useLocalPeriod";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { useCategoryRulesStore } from "../store/useCategoryRulesStore";
import { toast } from "../store/useToastStore";
import { snapshotStores } from "../lib/storeSnapshot";
import {
  detectUncategorized,
  kindTotals,
  lastTransactionDate,
  suggestCategoriesForUncategorized,
  type CategorySuggestion,
} from "../lib/aggregations";
import {
  CONFIDENT,
  groupUncategorizedByDay,
  sortUncategorized,
  suggestionKey,
  suggestionReason,
  suggestionStats,
  suggestionsById,
  type UncategorizedSort,
} from "../lib/uncategorized";
import { formatDate, formatMoney, formatNum, formatPct, payeeSearchText } from "../lib/format";
import { pluralRu } from "../lib/plural";
import { operationTone } from "../lib/txKindStyle";
import { TONE_CLASS, buildCsv, csvFileName, downloadCsv } from "../components/table/tableKit";
import { ExportButton } from "../components/table/TableParts";
import { OperationAmount, OperationPayee, OperationComment } from "../components/operations/OperationCells";
import { DayHeader } from "../components/operations/DayHeader";
import {
  LazyListFooter,
  ListHeadCell,
  OperationListHead,
  OperationListRow,
  OperationListTray,
} from "../components/operations/OperationList";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { GlobalFilters } from "../components/GlobalFilters";
import { SearchInput } from "../components/SearchInput";
import { SortMenu, type SortOption } from "../components/SortMenu";
import { SelectionBar } from "../components/SelectionBar";
import { StatCell, StatRow } from "../components/SectionCard";
import { SectionEmpty } from "../components/SectionEmpty";
import { Checkbox } from "../components/Checkbox";
import { BulkEditModal } from "../components/BulkEditModal";
import { EditTransactionModal } from "../components/EditTransactionModal";
import { useLazyList } from "../hooks/useLazyList";
import { useColumnResize, type ResizeColumn } from "../hooks/useColumnResize";
import type { Transaction } from "../types";
import { parseTextQuery, txQueryFields } from "../lib/textQuery";
import { txAccountKey } from "../lib/accountKey";
import { AccountName } from "../components/AccountName";

/**
 * «Без категории» — операции, которым категорию так и не поставили, и разметка
 * их пачкой.
 *
 * Раздел переехал на общий вид ленты (19.09.2026). Прежде он показывал ВСЮ
 * историю сразу, мимо общих фильтров, отдельной таблицей, а подсказки
 * категорий жили над ней своим списком: одни и те же операции были
 * нарисованы дважды, в двух разных видах, и до операции за нужный месяц
 * приходилось долистывать.
 *
 * Теперь это лента «Операций» на общих фильтрах, а подсказка стоит в строке
 * той операции, к которой относится: видно сразу, что предлагается и
 * насколько уверенно. Применение по-прежнему создаёт правило — по получателю,
 * а если его нет, по комментарию, — поэтому размечает и будущие операции.
 */

const PAGE_SIZE = 100;

const SORT_OPTIONS: SortOption<UncategorizedSort>[] = [
  { value: "date-desc", label: "Дата ↓", icon: Calendar, dir: "desc" },
  { value: "date-asc", label: "Дата ↑", icon: Calendar, dir: "asc" },
  { value: "amount-desc", label: "Сумма ↓", icon: Coins, dir: "desc" },
  { value: "amount-asc", label: "Сумма ↑", icon: Coins, dir: "asc" },
  { value: "payee-asc", label: "Контрагент", icon: User, dir: "asc" },
  { value: "confidence-desc", label: "Подсказка ↓", icon: Sparkles, dir: "desc" },
];

/** Колонки ленты. Категории среди них нет — её тут нет по определению. */
/** Колонки ленты; сетку из них строит `useColumnResize` (своя ширина столбцов). */
const COLUMNS: ResizeColumn[] = [
  { key: "select", size: "20px", resizable: false },
  { key: "date", label: "Дата", size: "84px" },
  { key: "account", label: "Счёт", size: "minmax(0, 1fr)" },
  { key: "payee", label: "Контрагент", size: "minmax(0, 1.3fr)" },
  { key: "comment", label: "Комментарий", size: "minmax(0, 2fr)" },
  { key: "hint", label: "Подсказка", size: "minmax(0, 1.4fr)" },
  { key: "amount", label: "Сумма", size: "140px" },
  { key: "actions", size: "72px", resizable: false },
];

export function UncategorizedPage() {
  const transactions = useDataStore((s) => s.transactions);
  const base = useDataStore((s) => s.rates.base);
  const applyRulesNow = useDataStore((s) => s.applyRulesNow);
  const refresh = useDataStore((s) => s.refresh);
  const setEditMany = useEditsStore((s) => s.setEditMany);
  const filters = useFiltersWithAvailableAccounts();
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);

  const addRule = useCategoryRulesStore((s) => s.add);
  const addManyRules = useCategoryRulesStore((s) => s.addMany);
  const rulesLoaded = useCategoryRulesStore((s) => s.loaded);
  const rulesHydrate = useCategoryRulesStore((s) => s.hydrate);
  useEffect(() => {
    if (!rulesLoaded) rulesHydrate();
  }, [rulesLoaded, rulesHydrate]);

  const [pageSearch, setPageSearch] = useState("");
  const [sortMode, setSortMode] = useState<UncategorizedSort>("date-desc");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [applied, setApplied] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editing, setEditing] = useState<Transaction | null>(null);

  // Свой период, по умолчанию «Всё»: задача раздела — разнести всё, что
  // осталось без категории, а не только за текущий месяц. На общем «месяце»
  // раздел открывался пустым («ничего не найдено, всего — 2»), а расширенный
  // здесь период оставался потом во всём приложении. Свой период общего не
  // трогает; сохранённый фильтр с датами, применённый где угодно, он
  // подхватывает, как «Доходы и расходы». Остальные фильтры — общие.
  const lp = useLocalPeriod("all");
  const effectiveFilters = useMemo(
    () => ({ ...filters, preset: lp.preset, windowShift: lp.windowShift, monthYM: lp.monthYM, from: lp.from, to: lp.to }),
    [filters, lp.preset, lp.windowShift, lp.monthYM, lp.from, lp.to]
  );

  // Скользящие периоды («30 дней», «12 мес») считаются от последней операции
  // ВСЕЙ ленты, как на соседних страницах с тем же фильтром.
  const maxDate = useMemo(() => lastTransactionDate(transactions), [transactions]);
  const scoped = useMemo(
    () => applyFilters(transactions, effectiveFilters, monthStartDay, { maxDate: maxDate || undefined }),
    [transactions, effectiveFilters, monthStartDay, maxDate]
  );

  /** Всё без категории — за всю историю и под фильтрами. */
  const allUncategorized = useMemo(() => detectUncategorized(transactions), [transactions]);
  const list = useMemo(() => detectUncategorized(scoped), [scoped]);

  // Подсказки строятся по ВСЕЙ истории (корпус тем богаче, чем больше
  // размеченных операций), а показываются для того, что сейчас в ленте.
  const suggestions = useMemo<CategorySuggestion[]>(
    () => suggestCategoriesForUncategorized(transactions, list, 7),
    [transactions, list]
  );
  const suggestionOf = useMemo(() => suggestionsById(suggestions), [suggestions]);
  const stats = useMemo(() => suggestionStats(suggestions, applied), [suggestions, applied]);

  const searched = useMemo(() => {
    const q = pageSearch.trim();
    if (!q) return list;
    const parsed = parseTextQuery(q);
    return list.filter((t) => parsed.test(`${payeeSearchText(t)} ${t.comment} ${t.account}`, t.comment, txQueryFields(t)));
  }, [list, pageSearch]);

  const sorted = useMemo(
    () => sortUncategorized(searched, sortMode, (t) => suggestionOf.get(t.id)?.confidence ?? 0),
    [searched, sortMode, suggestionOf]
  );
  const lazy = useLazyList(sorted, PAGE_SIZE);
  const visible = useMemo(() => sorted.slice(0, lazy.shown), [sorted, lazy.shown]);
  const days = useMemo(() => groupUncategorizedByDay(visible, sortMode), [visible, sortMode]);

  const totals = useMemo(() => kindTotals(list), [list]);
  const allFlows = useMemo(
    () => scoped.filter((t) => t.kind !== "transfer").reduce((s, t) => s + Math.abs(t.amountBase), 0),
    [scoped]
  );
  const sum = list.reduce((s, t) => s + Math.abs(t.amountBase), 0);
  const share = allFlows > 0 ? sum / allFlows : 0;

  const selectedTxs = useMemo(() => sorted.filter((t) => selected.has(t.id)), [sorted, selected]);
  const selectedTotals = useMemo(() => kindTotals(selectedTxs), [selectedTxs]);
  /** Из выделенного — то, что можно разметить подсказкой одним нажатием. */
  const selectedSuggestions = useMemo(
    () =>
      selectedTxs
        .map((t) => suggestionOf.get(t.id))
        .filter((s): s is CategorySuggestion => !!s && !applied.has(s.txId) && !!suggestionKey(s)),
    [selectedTxs, suggestionOf, applied]
  );

  const allSelected = sorted.length > 0 && selected.size === sorted.length;
  const someSelected = selected.size > 0 && !allSelected;

  const selectOrder = useMemo(() => sorted.map((t) => t.id), [sorted]);
  const toggleSelect = useRangeToggle(selectOrder, setSelected);

  function toggleAll() {
    setSelected((prev) => (prev.size === sorted.length ? new Set() : new Set(sorted.map((t) => t.id))));
  }

  /** Выделить те, где подсказка достаточно уверенная: с них и начинают. */
  function selectConfident() {
    const ids = suggestions
      .filter((s) => s.confidence >= CONFIDENT && !applied.has(s.txId) && suggestionKey(s))
      .map((s) => s.txId)
      .filter((id) => sorted.some((t) => t.id === id));
    setSelected(new Set(ids));
  }

  async function applySuggestions(items: readonly CategorySuggestion[]) {
    if (items.length === 0 || busy) return;
    const rules = items.flatMap((s) => {
      const key = suggestionKey(s);
      return key ? [{ key, category: s.suggested, txId: s.txId }] : [];
    });
    if (rules.length === 0) return;

    // Без вопроса: созданные правила и разметку операций вернёт «Отменить» на
    // плашке — снимок правок и правил до применения.
    const undo = await snapshotStores([
      [useEditsStore, EDIT_STORE_KEYS],
      [useCategoryRulesStore, ["categoryRules"]],
    ]);
    const txIds = rules.map((r) => r.txId);

    setBusy(true);
    try {
      const newRule = (r: (typeof rules)[number]) => ({
        enabled: true,
        field: r.key.field,
        op: "contains" as const,
        value: r.key.value,
        caseInsensitive: true,
        category: r.category,
      });
      const ids =
        rules.length === 1
          ? [await addRule(newRule(rules[0]))]
          : await addManyRules(rules.map(newRule));
      // Созданное правило само по себе историю не трогает — оно размечает
      // только то, что придёт потом. Здесь человек просит разметить именно эти
      // операции, поэтому применяем правила сразу, как кнопка «Проверить и
      // применить» в разделе «Правила».
      await applyRulesNow(ids);
      setApplied((prev) => new Set([...prev, ...txIds]));
      setSelected(new Set());
      toast(
        rules.length === 1
          ? "Подсказка применена, правило создано"
          : `${pluralRu(rules.length, ["Применена", "Применены", "Применено"])} ${rules.length} ${pluralRu(rules.length, ["подсказка", "подсказки", "подсказок"])}`,
        {
          undo: async () => {
            await undo();
            await refresh();
            setApplied((prev) => new Set([...prev].filter((id) => !txIds.includes(id))));
          },
        }
      );
    } finally {
      setBusy(false);
    }
  }

  /** Массовая правка — то же окно, что в «Операциях»: категория, счёт, комментарий. */
  async function applyBulk(patch: TransactionEdit) {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    await setEditMany(ids, patch);
    await refresh();
    setSelected(new Set());
    setBulkOpen(false);
  }

  function exportCsv() {
    const text = buildCsv(
      ["Дата", "Счёт", "Контрагент", "Комментарий", "Сумма", "Валюта", "Подсказка", "Уверенность"],
      sorted.map((t) => {
        const s = suggestionOf.get(t.id);
        return [
          t.date.slice(0, 10),
          t.account,
          t.payee || "",
          t.comment || "",
          t.amount,
          t.currency,
          s?.suggested ?? "",
          s ? formatPct(s.confidence, 0) : "",
        ];
      })
    );
    downloadCsv(csvFileName("uncategorized"), text);
  }

  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  const resize = useColumnResize("uncategorized", useAmountColumns(
    hideActions ? COLUMNS.filter((column) => column.key !== "actions") : COLUMNS
  ), { mode: "grid" });
  const template = resize.template;

  if (transactions.length === 0) return <EmptyState />;

  const renderRow = (t: Transaction) => (
    <Row
      key={t.id}
      tx={t}
      template={template}
      suggestion={suggestionOf.get(t.id)}
      applied={applied.has(t.id)}
      busy={busy}
      selected={selected.has(t.id)}
      onToggleSelect={(gesture) => toggleSelect(t.id, gesture)}
      onOpen={() => setEditing(t)}
      onApply={(s) => void applySuggestions([s])}
    />
  );

  // «К следующей» в окне операции: разбор идёт по одной, в порядке ленты.
  // Следующая — та, что ниже; у последней — та, что выше. Сохранённая с
  // категорией из ленты уйдёт сама, поэтому соседа берём заранее.
  const nextAfter = (t: Transaction): Transaction | null => {
    const i = sorted.findIndex((x) => x.id === t.id);
    if (i < 0) return sorted[0] ?? null;
    return sorted[i + 1] ?? sorted[i - 1] ?? null;
  };

  return (
    <div className="space-y-6">
      <PageHeader icon={Tag} title="Без категории" />
      <GlobalFilters period={lp} />

      <StatRow>
        <StatCell
          label="Операций"
          value={formatNum(list.length)}
          icon={<List className="w-4 h-4" />}
          note={
            list.length < allUncategorized.length
              ? `из ${formatNum(allUncategorized.length)} за всё время`
              : undefined
          }
        />
        <StatCell
          label="Расходы"
          value={formatMoney(totals.exp, base)}
          tone="expense"
          icon={<ArrowDown className="w-4 h-4" />}
        />
        <StatCell
          label="Доходы"
          value={formatMoney(totals.inc, base)}
          tone="income"
          icon={<ArrowUp className="w-4 h-4" />}
        />
        <StatCell
          label="Доля от потоков"
          value={formatPct(share, 1)}
          tone={share > 0.1 ? "warn" : "default"}
          tooltip="Сколько из доходов и расходов за период осталось без категории. Переводы между своими счетами не в счёт"
        />
        <StatCell
          label="С подсказкой"
          value={formatNum(stats.applicable)}
          tone={stats.confident > 0 ? "accent" : "default"}
          icon={<Sparkles className="w-4 h-4" />}
          note={stats.confident > 0 ? `явных ${formatNum(stats.confident)}` : undefined}
        />
      </StatRow>

      <OperationListTray
        toolbar={
          <>
            <SearchInput
              size="sm"
              value={pageSearch}
              onChange={setPageSearch}
              placeholder="Быстрый поиск по таблице…"
              syntax
              title={"Быстрый поиск по этой таблице\nИщет по контрагенту, комментарию и счёту. Не сохраняется и на другие страницы не влияет."}
              className="flex-1 min-w-[220px]"
            />
            {stats.confident > 0 && (
              <button
                type="button"
                onClick={selectConfident}
                className="btn-ghost text-xs shrink-0"
                title={`Отметить операции, у которых подсказка совпала на ${formatPct(CONFIDENT, 0)} и выше\nПрименить их можно разом, кнопкой в панели выделения: для каждой создастся правило, и такие же операции будут размечаться дальше сами.`}
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden />
                Явные совпадения ({formatNum(stats.confident)})
              </button>
            )}
            <SortMenu options={SORT_OPTIONS} value={sortMode} onChange={setSortMode} />
            <ExportButton rows={sorted.length} onClick={exportCsv} />
          </>
        }
      >
        {sorted.length === 0 ? (
          <SectionEmpty
            variant="inline"
            action={
              // Короткий путь к остальным: раньше их приходилось искать самому,
              // перебирая период.
              allUncategorized.length > 0 && lp.preset !== "all" ? (
                <button type="button" className="btn-ghost text-sm" onClick={() => lp.setPreset("all")}>
                  Показать за всё время
                </button>
              ) : undefined
            }
          >
            {allUncategorized.length === 0
              ? "Все операции размечены — категория есть у каждой."
              : lp.preset !== "all"
                ? `За выбранный период таких операций нет. Всего без категории —\u00a0${formatNum(allUncategorized.length)}.`
                : `По текущим фильтрам ничего не найдено. Всего без категории —\u00a0${formatNum(
                    allUncategorized.length
                  )}: сбросьте фильтры.`}
          </SectionEmpty>
        ) : (
          <div>
            <OperationListHead template={template}>
              <Checkbox
                checked={allSelected}
                indeterminate={someSelected}
                onChange={toggleAll}
                title="Выбрать всё (под фильтрами)"
                label="Выбрать все операции без категории"
              />
              <ListHeadCell col="date" resize={resize.handle("date")}>
                Дата
              </ListHeadCell>
              <ListHeadCell col="account" resize={resize.handle("account")}>
                Счёт
              </ListHeadCell>
              <ListHeadCell col="payee" resize={resize.handle("payee")}>
                Контрагент
              </ListHeadCell>
              <ListHeadCell col="comment" resize={resize.handle("comment")}>
                Комментарий
              </ListHeadCell>
              <ListHeadCell col="hint" resize={resize.handle("hint")}>
                Подсказка
              </ListHeadCell>
              <ListHeadCell col="amount" className="text-right">
                Сумма
              </ListHeadCell>
              {!hideActions && <div className="text-center">Действия</div>}
            </OperationListHead>
            {days
              ? days.map((day) => (
                  <div key={day.key}>
                    <DayHeader
                      ymd={day.ymd}
                      txs={day.txs}
                      base={base}
                      showTransfers={!filters.excludeTransfers}
                    />
                    {day.txs.map(renderRow)}
                  </div>
                ))
              : visible.map(renderRow)}
          </div>
        )}

        {lazy.hasMore && (
          <LazyListFooter shown={lazy.shown} total={lazy.total} sentinelRef={lazy.attachSentinel} />
        )}
      </OperationListTray>

      {selected.size > 0 && (
        <SelectionBar
          count={selected.size}
          totals={selectedTotals}
          base={base}
          onClear={() => setSelected(new Set())}
        >
          <button onClick={() => setBulkOpen(true)} className="btn-primary text-sm">
            <Pencil className="w-4 h-4" />
            Задать категорию
          </button>
          {selectedSuggestions.length > 0 && (
            <button
              onClick={() => void applySuggestions(selectedSuggestions)}
              disabled={busy}
              className="btn-ghost text-sm"
              title="Создаст правило по контрагенту (или комментарию) и разметит похожие операции"
            >
              <Wand2 className="w-4 h-4" />
              Применить подсказки
              <span className="tabular-nums text-muted">({selectedSuggestions.length})</span>
            </button>
          )}
        </SelectionBar>
      )}

      {bulkOpen && (
        <BulkEditModal
          count={selected.size}
          allTransactions={transactions}
          onApply={applyBulk}
          onClose={() => setBulkOpen(false)}
        />
      )}

      {editing && (
        <EditTransactionModal
          key={editing.id}
          tx={editing}
          onClose={() => setEditing(null)}
          onSaveNext={nextAfter(editing) ? () => setEditing(nextAfter(editing)) : undefined}
        />
      )}

    </div>
  );
}

/** Строка ленты: операция и подсказка к ней. */
function Row({
  tx,
  template,
  suggestion,
  applied,
  busy,
  selected,
  onToggleSelect,
  onOpen,
  onApply,
}: {
  tx: Transaction;
  template: string;
  suggestion?: CategorySuggestion;
  applied: boolean;
  busy: boolean;
  selected: boolean;
  onToggleSelect: (gesture?: SelectGesture) => void;
  onOpen: () => void;
  onApply: (s: CategorySuggestion) => void;
}) {
  const key = suggestion ? suggestionKey(suggestion) : null;
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  return (
    <OperationListRow
      template={template}
      selected={selected}
      onToggleSelect={onToggleSelect}
      onOpen={onOpen}
      onContextMenu={(event) => openTableRowMenu(event, [
        ...(suggestion && !applied && key ? [{
          label: "Применить подсказку", icon: CheckCircle2, disabled: busy, run: () => onApply(suggestion),
        }] : []),
        { label: "Открыть операцию", icon: Pencil, run: onOpen },
      ])}
    >
      <Checkbox checked={selected} stopPropagation onChange={(_, gesture) => onToggleSelect(gesture)} label="Выбрать операцию" />
      <div className="text-muted tabular-nums whitespace-nowrap">{formatDate(tx.date, "full")}</div>
      <AccountName className="truncate text-muted block" accountKey={txAccountKey(tx)} title={tx.account} />
      {/* На узком экране получатель — главной строкой (категории тут нет), подсказка — под ним. */}
      <div data-cell="category" className="min-w-0">
        <OperationPayee tx={tx} />
      </div>
      <OperationComment text={tx.comment} />
      <div data-cell="payee" className="min-w-0">
        <SuggestionCell suggestion={suggestion} applied={applied} />
      </div>
      <div
        data-cell="amount"
        className={`text-right tabular-nums font-medium whitespace-nowrap ${TONE_CLASS[operationTone(tx)]}`}
      >
        <OperationAmount tx={tx} />
      </div>
      {!hideActions && <div data-cell="actions" className="flex items-center justify-center gap-0.5">
        {suggestion && !applied && key && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onApply(suggestion);
            }}
            disabled={busy}
            className="btn-icon"
            title={`Применить подсказку «${suggestion.suggested}» — правилом по ${
              key.field === "payee" ? "контрагенту" : "комментарию"
            }`}
            aria-label="Применить подсказку"
          >
            <CheckCircle2 className="w-4 h-4" />
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
          className="btn-icon"
          title="Открыть операцию и задать категорию"
          aria-label="Открыть операцию"
        >
          <Pencil className="w-4 h-4" />
        </button>
      </div>}
    </OperationListRow>
  );
}

/**
 * Подсказка в строке: категория и насколько ей можно верить.
 *
 * Уверенность — цветом, а не только числом: глазу нужно отличить «почти точно»
 * от «наугад», не читая процентов в каждой строке.
 */
function SuggestionCell({
  suggestion,
  applied,
}: {
  suggestion?: CategorySuggestion;
  applied: boolean;
}) {
  if (applied) {
    return (
      <div className="flex items-center gap-1.5 text-income truncate">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">Размечено</span>
      </div>
    );
  }
  if (!suggestion) return <div className="text-muted">—</div>;
  const tone =
    suggestion.confidence >= CONFIDENT
      ? "text-income"
      : suggestion.confidence >= 0.4
        ? "text-warn"
        : "text-muted";
  return (
    <div
      className="flex items-center gap-1.5 min-w-0"
      title={suggestionReason(suggestion)}
    >
      <Sparkles className="w-3.5 h-3.5 shrink-0 text-accent" />
      <span className="truncate">{suggestion.suggested}</span>
      <span className={`tabular-nums shrink-0 ${tone}`}>{formatPct(suggestion.confidence, 0)}</span>
    </div>
  );
}
