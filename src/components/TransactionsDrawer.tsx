import { AMOUNT_WITH_BASE_WIDTH } from "../hooks/useAmountColumns";
import { useRangeToggle } from "../hooks/useRangeToggle";
import type { SelectGesture } from "../lib/rangeSelection";
import { useScrollLock } from "../hooks/useScrollLock";
import { txAccountKey, txInKey } from "../lib/accountKey";
import { useAccountDirectory } from "../hooks/useAccountDirectory";
import { AccountName } from "./AccountName";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Download,
  Sparkles,
  Tag,
  User,
  ListChecks,
  Pencil,
  Trash2,
} from "lucide-react";
import { useDrillStore } from "../store/useDrillStore";
import { ScrollTopButton } from "./ScrollTopButton";
import { ExitGhost } from "./ExitGhost";
import { useDataStore } from "../store/useDataStore";
import { useEditsStore } from "../store/useEditsStore";
import type { TransactionEdit } from "../store/useEditsStore";
import { useDraftsStore } from "../store/useDraftsStore";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { Tooltip } from "./Tooltip";
import { EditTransactionModal } from "./EditTransactionModal";
import { BulkEditModal } from "./BulkEditModal";
import { deleteWithUndo } from "../lib/undoable";
import { formatMoney, formatDate, formatNum, displayPayee, payeeSearchText, transferCounterparty } from "../lib/format";
import { kindLabel, operationTone } from "../lib/txKindStyle";
import { DataTable, type Column, type SortState } from "./DataTable";
import {
  OperationActions,
  OperationAmount,
  OperationCategory,
  OperationPayee,
  OperationComment,
} from "./operations/OperationCells";
import { operationMarkClass, operationTime } from "../lib/operationMarks";
import { adjacentOperation } from "../lib/operationOrder";
import { useDisplayStore } from "../store/useDisplayStore";
import { buildCsv, csvFileName, downloadCsv, sortRows, TONE_CLASS } from "./table/tableKit";
import { OperationListRow } from "./operations/OperationList";
import { Checkbox } from "./Checkbox";
import { NARROW_QUERY, useMediaQuery } from "../hooks/useMediaQuery";
import type { Transaction } from "../types";
import { SearchInput } from "./SearchInput";
import { SplitTransactionModal } from "./SplitTransactionModal";
import { MakeRecurringModal } from "./operations/MakeRecurringModal";
import { useSplitTransaction } from "../hooks/useSplitTransaction";
import { SelectionBar } from "./SelectionBar";
import { MergeSelectionAction } from "./operations/MergeSelectionAction";
import { kindTotals } from "../lib/aggregations";
import { queryMatcher } from "../lib/keyboardLayout";
import { OperationContextMenu } from "./operations/OperationContextMenu";
import { useOperationContextMenu } from "../hooks/useOperationContextMenu";


export function TransactionsDrawer() {
  const { open, title, subtitle, transactions, header, close, show } = useDrillStore();
  const dir = useAccountDirectory();
  const scrollRef = useRef<HTMLDivElement>(null);
  const base = useDataStore((s) => s.rates.base);
  const allTransactions = useDataStore((s) => s.transactions);
  const refresh = useDataStore((s) => s.refresh);
  const setEditMany = useEditsStore((s) => s.setEditMany);

  // Без окна «Удалить?» — сразу, с плашкой «Отменить» (lib/undoable).
  async function handleDelete(tx: Transaction) {
    await deleteWithUndo([tx.id]);
  }

  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortState>({ key: "date", dir: "desc" });
  const [editing, setEditing] = useState<Transaction | null>(null);
  // Копия операции (issue #78) — та же кнопка, что и в ленте: список операций
  // здесь тот же самый, только показан сбоку.
  const [copying, setCopying] = useState<Transaction | null>(null);
  // Разделение — та же кнопка-ножницы, что в ленте «Операций».
  const [splitting, setSplitting] = useState<Transaction | null>(null);
  const [recurring, setRecurring] = useState<Transaction | null>(null);
  const { applySplit } = useSplitTransaction();
  const apiConnected = useZenmoneyStore((s) => !!s.token);
  const { target: contextTarget, show: showContext, close: closeContext } = useOperationContextMenu();

  // ── Bulk selection + edit ──────────────────────────────────────────
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const narrow = useMediaQuery(NARROW_QUERY);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);

  async function applyBulk(patch: TransactionEdit) {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    await setEditMany(ids, patch);
    await refresh();
    setSelected(new Set());
    setBulkOpen(false);
  }

  async function deleteBulk() {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    await deleteWithUndo(ids);
    setSelected(new Set());
  }

  const edits = useEditsStore((s) => s.edits);
  const drafts = useDraftsStore((s) => s.drafts);
  const timeColumn = useDisplayStore((s) => s.timeColumn);
  const newMark = useDisplayStore((s) => s.newMark);
  const editsLoaded = useEditsStore((s) => s.loaded);
  const hydrateEdits = useEditsStore((s) => s.hydrate);
  useEffect(() => {
    if (!editsLoaded) hydrateEdits();
  }, [editsLoaded, hydrateEdits]);

  // Escape отрабатывает по одной ступени за нажатие: сперва снимает выделение,
  // и только следующим нажатием закрывает сам список. Закрывать всё разом
  // нельзя — человек выделил десяток строк, промахнулся мимо кнопки и одним
  // Escape потерял бы и выделение, и список.
  //
  // Пока сверху открыто окно правки или массовой правки, обработчик вообще не
  // ставим: Escape всегда принадлежит самому верхнему окну, а их обработчики
  // висят на том же `window`, где `stopPropagation` соседей не глушит.
  //
  // Живёт это отдельным эффектом от блокировки прокрутки ниже: у него свои
  // поводы перезапускаться (выделение меняется на каждый клик), а перезапускать
  // из-за них блокировку прокрутки незачем.
  const escOnTop =
    Boolean(editing) || Boolean(copying) || Boolean(splitting) || Boolean(recurring) ||
    bulkOpen || mergeOpen || contextTarget !== null;
  useEffect(() => {
    if (!open || escOnTop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (selected.size > 0) {
        setSelected(new Set());
        return;
      }
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, escOnTop, selected, close]);

  // Страница под шторкой стоит на месте.
  useScrollLock(open);

  // Reset search every time the drawer re-opens — implemented via the
  // "adjust state on prior props" pattern (no setState-in-effect).
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (contextTarget) closeContext();
    if (open) {
      setSearch("");
      if (selected.size > 0) setSelected(new Set());
    }
  }

  // The "Похожие" shortcuts re-drill in place (new `transactions` snapshot
  // without closing the drawer). Drop a stale selection when that happens.
  const [prevTx, setPrevTx] = useState(transactions);
  if (transactions !== prevTx) {
    setPrevTx(transactions);
    if (contextTarget) closeContext();
    if (selected.size > 0) setSelected(new Set());
  }

  // Drill store keeps a snapshot of transactions taken at the moment the drawer
  // was opened. After an inline edit the canonical `useDataStore.transactions`
  // is the source of truth, so we re-derive a fresh list by id-lookup.
  const liveTransactions = useMemo(() => {
    const byId = new Map(allTransactions.map((t) => [t.id, t]));
    // Строки, достроенные аналитикой (комиссия перевода), — это та операция,
    // из которой они взяты: показываем и открываем её.
    const seen = new Set<string>();
    const out: Transaction[] = [];
    for (const t of transactions) {
      const real = byId.get(t.sourceId ?? t.id) || t;
      if (seen.has(real.id)) continue;
      seen.add(real.id);
      out.push(real);
    }
    return out;
  }, [transactions, allTransactions]);

  const filtered = useMemo(() => {
    const q = search.trim();
    if (!q) return liveTransactions;
    const match = queryMatcher(q);
    return liveTransactions.filter((t) =>
      match(
        `${payeeSearchText(t)} ${t.comment} ${t.categoryFull} ${(t.extraCategories ?? []).join(" ")} ${t.account}`
      )
    );
  }, [liveTransactions, search]);

  const amountWithBase = useDisplayStore((s) => s.amountInBase);
  const columns: Column<Transaction>[] = [
    {
      key: "date",
      type: "date",
      width: "7rem",
      label: "Дата",
      sortValue: (t) => t.date,
      render: (t) => formatDate(t.date, "full"),
    },
    {
      key: "category",
      type: "text",
      // Со столбцом «Время» категория и контрагент чуть уже — иначе
      // комментарию не хватало места даже на подпись.
      width: timeColumn ? "14rem" : "16rem",
      label: "Категория",
      sortValue: (t) => t.categoryFull,
      cellTitle: () => "",
      render: (t) => <OperationCategory tx={t} edited={!!edits[t.id]} draft={!!drafts[t.id]} />,
    },
    // «Время» — перед счётом, как в ленте «Операций» (настройка в «Оформлении», #139).
    ...(timeColumn
      ? [
          {
            key: "time",
            type: "date",
            // Подпись со значком сортировки целиком: в 5rem она обрезалась.
            width: "6.5rem",
            label: "Время",
            sortValue: (t) => operationTime(t),
            render: (t) => operationTime(t),
          } satisfies Column<Transaction>,
        ]
      : []),
    {
      key: "account",
      type: "text",
      muted: true,
      width: "11rem",
      label: "Счёт",
      sortValue: (t) => t.account,
      render: (t) => <AccountName accountKey={txAccountKey(t)} title={t.account} />,
    },
    {
      key: "payee",
      type: "text",
      width: timeColumn ? "12rem" : "14rem",
      label: "Контрагент",
      sortValue: (t) => displayPayee(t) || transferCounterparty(t) || "",
      cellTitle: () => "",
      render: (t) => <OperationPayee tx={t} />,
    },
    {
      key: "comment",
      type: "text",
      muted: true,
      label: "Комментарий",
      sortValue: (t) => t.comment || "",
      render: (t) => <OperationComment text={t.comment} />,
    },
    {
      key: "amount",
      type: "main",
      tone: operationTone,
      // С пересчётом рядом — две суммы в одной строке.
      width: amountWithBase ? AMOUNT_WITH_BASE_WIDTH : "10rem",
      label: "Сумма",
      sortValue: (t) => t.amountBase,
      cellTitle: (t) => (t.kind === "refund" ? "Возврат — уменьшает расход категории" : ""),
      render: (t) => <OperationAmount tx={t} />,
    },
    {
      key: "actions",
      type: "actions",
      // Четыре кнопки по 28 px с зазорами — 118 px, плюс поля ячейки по 12.
      width: "9rem",
      label: "Действия",
      render: (t) => (
        <OperationActions
          onEdit={() => setEditing(t)}
          onCopy={apiConnected ? () => setCopying(t) : undefined}
          onSplit={apiConnected ? () => setSplitting(t) : undefined}
          onDelete={() => handleDelete(t)}
        />
      ),
    },
  ];

  // Порядок строк — для выгрузки: CSV идёт в той же сортировке, что на экране.
  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sort.key);
    return col?.sortValue ? sortRows(filtered, col.sortValue, sort.dir) : filtered;
    // Колонки пересобираются на каждый рендер, но порядок зависит только от ключа.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, sort]);

  const totals = useMemo(() => {
    let inc = 0;
    let exp = 0;
    for (const t of filtered) {
      if (t.kind === "income") inc += t.amountBase;
      else if (t.kind === "expense") exp += t.amountBase;
      // Refunds net out of the drawer's expense total — so when the
      // user drills into «category X» and sees both a purchase and
      // its refund, the footer says net spend, not double-counted.
      else if (t.kind === "refund") exp -= t.amountBase;
    }
    return { inc, exp, net: inc - exp };
  }, [filtered]);

  const rowOrder = useMemo(() => sorted.map((t) => t.id), [sorted]);
  const toggleRow = useRangeToggle(rowOrder, setSelected);

  // Sums of the currently-selected rows, split by kind — shown in the bulk bar.
  const selectedTotals = useMemo(
    () => kindTotals(filtered.filter((t) => selected.has(t.id))),
    [filtered, selected]
  );
  const selectedTxs = useMemo(
    () => allTransactions.filter((t) => selected.has(t.id)),
    [allTransactions, selected]
  );

  function exportCsv() {
    const text = buildCsv(
      ["Дата", "Тип", "Категория", "Получатель", "Комментарий", "Счёт", "Сумма", "Валюта"],
      sorted.map((t) => [
        t.date,
        kindLabel(t.kind),
        t.categoryFull,
        t.payee || "",
        t.comment || "",
        t.account,
        t.amount,
        t.currency,
      ])
    );
    downloadCsv(csvFileName(title), text);
  }

  if (!open) return null;

  return (
    <>
    {/* Не полотно во весь экран, а большая карточка над затемнением.
        Разница не в красоте: это не страница, а взгляд вглубь — открыли с
        виджета, посмотрели операции за числом и вернулись. Полноэкранное
        полотно прятало, откуда пришли, и возвращение ощущалось переходом
        куда-то, а не закрытием. Затемнение сохраняет контекст, а карточка
        наконец говорит на том же языке, что и остальной продукт: скругление,
        кант, мягкая тень. */}
    <div data-exit-root className="fixed inset-0 z-50 flex items-center justify-center p-3 md:p-6">
      <ExitGhost />
      <div
        className="drawer-backdrop absolute inset-0 bg-black/50 backdrop-blur-sm animate-fade"
        onClick={close}
        aria-hidden
      />
      <aside
        data-exit-panel
        className="relative w-[96vw] max-w-[1800px] h-[94vh] card overflow-hidden flex flex-col animate-modal-in"
      >
      {/* Шапка — одной строкой: название и, мелко, откуда список открыт
          («Категория», «Получатель»). Пояснение, которое повторяет название
          («Расходы месяца» при «Расходы · Нояб. 25 г.»), не пишем — раньше
          одно и то же стояло двумя строками. */}
      {/* На узком экране — две строки: название с крестиком, под ними счётчик и
          итоги (листаются пальцем). В одну строку они наезжали друг на друга. */}
      <div className="px-4 md:px-5 py-2.5 border-b border-border flex items-center justify-between gap-x-3 gap-y-1.5 max-sm:flex-wrap bg-panel">
        <div className="min-w-0 flex items-center gap-2.5">
          <span className="shrink-0 w-7 h-7 rounded-lg bg-panel2 border border-border grid place-items-center">
            <ListChecks className="w-4 h-4 text-accent" />
          </span>
          <div className="min-w-0 flex items-baseline gap-2">
            <span className="text-base font-semibold tracking-tight truncate" title={title}>
              {title}
            </span>
            {drawerContext(title, subtitle) && (
              <span className="text-[13px] text-muted whitespace-nowrap">
                · {drawerContext(title, subtitle)}
              </span>
            )}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-4 text-sm tabular-nums whitespace-nowrap min-w-0 overflow-hidden max-sm:order-last max-sm:basis-full max-sm:ml-0 max-sm:scroll-soft-x">
          <span className="text-muted">
            Операций{" "}
            <span className="font-semibold text-text">
              {filtered.length === transactions.length
                ? formatNum(transactions.length)
                : `${formatNum(filtered.length)} из ${formatNum(transactions.length)}`}
            </span>
          </span>
          <span className="flex items-center gap-4 border-l border-border pl-4">
            <span className="text-muted">
              Доходы <span className="font-semibold text-income">{formatMoney(totals.inc, base)}</span>
            </span>
            <span className="text-muted">
              Расходы <span className="font-semibold text-expense">{formatMoney(totals.exp, base)}</span>
            </span>
            <span className="text-muted">
              Разница{" "}
              <span className={`font-semibold ${totals.net >= 0 ? "text-income" : "text-expense"}`}>
                {formatMoney(totals.net, base, { signed: true })}
              </span>
            </span>
          </span>
        </div>
        <Tooltip content="Закрыть (Esc)">
          <button onClick={close} className="btn-icon shrink-0" aria-label="Закрыть (Esc)">
            <X className="w-4 h-4" />
          </button>
        </Tooltip>
      </div>

        {header && (
          <div className="px-5 md:px-6 py-3 border-b border-border bg-panel">{header}</div>
        )}

        {transactions.length === 1 && (
          <div className="px-5 py-2 border-b border-border flex items-center gap-2 flex-wrap text-xs bg-accent/5">
            <span className="flex items-center gap-1 text-muted">
              <Sparkles className="w-3 h-3 text-accent" />
              Похожие:
            </span>
            <button
              onClick={() => {
                const t = transactions[0];
                const sim = allTransactions.filter(
                  (x) => x.kind === t.kind && x.categoryFull === t.categoryFull
                );
                show(`Категория: ${t.categoryFull}`, sim, "Похожие операции");
              }}
              className="btn-ghost text-xs"
            >
              <Tag className="w-3.5 h-3.5" />
              По категории «{transactions[0].categoryFull}»
            </button>
            {transactions[0].payee && (
              <button
                onClick={() => {
                  const t = transactions[0];
                  const sim = allTransactions.filter(
                    (x) => x.kind === t.kind && x.payee === t.payee
                  );
                  show(`Получатель: ${t.payee}`, sim, "Похожие операции");
                }}
                className="btn-ghost text-xs"
              >
                <User className="w-3.5 h-3.5" />
                По получателю «{transactions[0].payee}»
              </button>
            )}
          </div>
        )}

        {/* Поиск — на всю ширину, выгрузка справа. Число операций и
            итоги — в шапке, рядом с названием: это сводка по списку, а не
            инструмент. */}
        <div className="px-5 md:px-6 py-3 border-b border-border flex items-center gap-3">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Поиск по получателю, комментарию, категории и счёту"
            className="flex-1"
          />
          <button onClick={exportCsv} className="btn-ghost whitespace-nowrap">
            <Download className="w-4 h-4" />
            CSV
          </button>
        </div>

        {/* Таблица лежит в поддоне — так же, как на «Операциях» и в «Отчёте».
            Здесь она была голой: заголовки и строки прямо на подложке окна, без
            канта, хотя это ровно такая же таблица операций. */}
        <div className="flex-1 min-h-0 px-5 md:px-6 pt-3 pb-5">
        <div ref={scrollRef} className="card-tray h-full overflow-y-auto">
          {/* Список прокручивается внутри шторки — и «Наверх» у него свой. */}
          <ScrollTopButton container={scrollRef} threshold={400} />
          {narrow ? (
            // Телефон: строки ленты вместо таблицы на семь колонок — категория,
            // под ней день и контрагент, сумма и правка (`.op-row` в index.css).
            sorted.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted">
                {transactions.length === 0 ? "Нет операций" : "По запросу ничего не найдено"}
              </p>
            ) : (
              <div>
                {sorted.map((t) => {
                  const on = selected.has(t.id);
                  const toggle = (gesture?: SelectGesture) => toggleRow(t.id, gesture);
                  const who = displayPayee(t) || (transferCounterparty(t) ? dir.label(txInKey(t)) : null);
                  return (
                    <OperationListRow
                      key={t.id}
                      template="auto"
                      selected={on}
                      onToggleSelect={toggle}
                      onOpen={() => setEditing(t)}
                      onContextMenu={(event) => showContext(t, event)}
                      className={operationMarkClass(newMark, t, !!drafts[t.id])}
                    >
                      <Checkbox checked={on} stopPropagation onChange={(_, gesture) => toggle(gesture)} label="Выбрать операцию" />
                      <OperationCategory tx={t} edited={!!edits[t.id]} draft={!!drafts[t.id]} />
                      <div data-cell="payee" className="min-w-0 text-muted">
                        <span className="truncate">
                          {formatDate(t.date, "short")}
                          {who && ` · ${who}`}
                        </span>
                      </div>
                      <div
                        data-cell="amount"
                        className={`text-right tabular-nums font-medium whitespace-nowrap ${TONE_CLASS[operationTone(t)]}`}
                      >
                        <OperationAmount tx={t} />
                      </div>
                      <OperationActions onEdit={() => setEditing(t)} onDelete={() => handleDelete(t)} />
                    </OperationListRow>
                  );
                })}
              </div>
            )
          ) : (
          <DataTable<Transaction>
            bare
            stickyHead
            fixed
            // Шторка открывается с любой страницы — ширины одни на все.
            widthsId="drawer-operations"
            minWidth="64rem"
            data={filtered}
            columns={columns}
            rowKey={(t) => t.id}
            sort={sort}
            onSortChange={setSort}
            onRowDoubleClick={(t) => setEditing(t)}
            onRowContextMenu={showContext}
            rowClassName={(t) => operationMarkClass(newMark, t, !!drafts[t.id])}
            selection={{ selected, onChange: setSelected, label: "Выбрать все операции" }}
            exportable={false}
            emptyText={transactions.length === 0 ? "Нет операций" : "По запросу ничего не найдено"}
          />
          )}
        </div>
        </div>
        </aside>
    </div>

      {contextTarget && (
        <OperationContextMenu
          target={contextTarget}
          onClose={closeContext}
          onEdit={setEditing}
          onCopy={apiConnected ? setCopying : undefined}
          onSplit={apiConnected ? setSplitting : undefined}
          onRecurring={apiConnected ? setRecurring : undefined}
          onMarkSeen={async (tx) => {
            await setEditMany([tx.id], { unseen: false });
            await refresh();
          }}
          onDelete={handleDelete}
        />
      )}

      {selected.size > 0 && (
        <SelectionBar
          count={selected.size}
          totals={selectedTotals}
          base={base}
          onClear={() => setSelected(new Set())}
          overDrawer
        >
          <button onClick={() => setBulkOpen(true)} className="btn-primary text-sm">
            <Pencil className="w-4 h-4" />
            Изменить
          </button>
          <MergeSelectionAction
            txs={selectedTxs}
            onMerged={() => setSelected(new Set())}
            onOpenChange={setMergeOpen}
          />
          <button onClick={deleteBulk} className="btn-danger text-sm">
            <Trash2 className="w-4 h-4" />
            Удалить
          </button>
        </SelectionBar>
      )}

      {bulkOpen && (
        <BulkEditModal
          count={selected.size}
          allTransactions={allTransactions}
          onApply={applyBulk}
          onClose={() => setBulkOpen(false)}
        />
      )}

      {editing && (
        <EditTransactionModal
          key={editing.id}
          tx={editing}
          onClose={() => setEditing(null)}
          onCopy={
            apiConnected
              ? () => {
                  setEditing(null);
                  setCopying(editing);
                }
              : undefined
          }
          onSplit={
            apiConnected
              ? () => {
                  setEditing(null);
                  setSplitting(editing);
                }
              : undefined
          }
          onMakeRecurring={
            apiConnected
              ? () => {
                  setEditing(null);
                  setRecurring(editing);
                }
              : undefined
          }
          onNavigate={(direction) => {
            const next = adjacentOperation(filtered, editing.id, direction);
            if (!next) return false;
            setEditing(next);
            return true;
          }}
        />
      )}

      {copying && (
        <EditTransactionModal
          key={`copy-${copying.id}`}
          template={copying}
          onClose={() => setCopying(null)}
        />
      )}

      {recurring && <MakeRecurringModal tx={recurring} onClose={() => setRecurring(null)} />}

      {splitting && (
        <SplitTransactionModal
          tx={splitting}
          onClose={() => setSplitting(null)}
          onSplit={(parts, payee, account) => applySplit(splitting, parts, payee, account)}
        />
      )}
    </>
  );
}

/**
 * Пояснение к названию шторки — откуда список открыт. Пусто, если оно
 * повторяет название: «Расходы месяца» при «Расходы · Нояб. 25 г.»
 * (совпадает первое слово).
 */
function drawerContext(title: string, subtitle?: string): string | null {
  const sub = subtitle?.trim();
  if (!sub) return null;
  const first = sub.split(/\s+/)[0].toLowerCase();
  return title.toLowerCase().includes(first) ? null : sub;
}
