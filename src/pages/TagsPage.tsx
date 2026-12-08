import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { List, Hash, Pencil, Cloud } from "lucide-react";
import { useDataStore } from "../store/useDataStore";
import { useFiltersStore, applyFilters } from "../store/useFiltersStore";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { useDrillStore } from "../store/useDrillStore";
import {
  groupByHashtag,
  hashtagCategoryTrees,
  NO_PAYEE_LABEL,
  computeKPI,
  tagReturn,
} from "../lib/aggregations";
import { displayPayee, formatMoney, formatNum, formatPct } from "../lib/format";
import { pluralRu } from "../lib/plural";
import { EmptyState } from "../components/EmptyState";
import { CategoryDot } from "../components/CategoryDot";
import { GlobalFilters } from "../components/GlobalFilters";
import { PageHeader } from "../components/PageHeader";
import { Segmented } from "../components/Segmented";
import { DataTable, type Column, type SortState } from "../components/DataTable";
import { sortRows, toneOfSigned } from "../components/table/tableKit";
import { HashtagRenameModal } from "../components/HashtagRenameModal";
import { useTagModeStore } from "../store/useTagModeStore";
import { tagLabel, tagsOf, type TagMode } from "../lib/operationTags";
import type { Transaction } from "../types";
import { CardHeader } from "../components/CardHeader";
import { FileExportMenu } from "../components/FileExportMenu";
import { TooltipFacts } from "../components/TooltipFacts";
import { WordCloud } from "../components/WordCloud";
import { SectionEmpty } from "../components/SectionEmpty";
import { SectionControls } from "../components/SectionControls";
import { useInBalanceTransactions } from "../hooks/useInBalanceTransactions";

/**
 * Значок тега. Хэштег — решёткой, как его набирают в комментарии. Вторая
 * категория — своим значком и цветом из справочника: это та же категория, что
 * и в остальном сервисе, и узнаваться она должна так же.
 */
function TagMark({ tag, mode, size = "w-3 h-3" }: { tag: string; mode: TagMode; size?: string }) {
  if (mode === "hashtags") return <Hash className={`${size} text-accent shrink-0`} />;
  const [parent, ...rest] = tag.split(/\s*\/\s*/);
  const leaf = rest.join(" / ");
  return leaf ? (
    <CategoryDot category={leaf} parent={parent} size="w-4 h-4" />
  ) : (
    <CategoryDot category={parent} size="w-4 h-4" />
  );
}

/**
 * Что считать тегами — в ряду контролов раздела, под общим фильтром: выбор
 * меняет всю страницу ниже. В шапке он стоял в правом углу мелкой ступенью.
 */
function TagModeSwitch() {
  const mode = useTagModeStore((s) => s.mode);
  const setMode = useTagModeStore((s) => s.setMode);
  const options: { value: TagMode; label: string }[] = [
    { value: "hashtags", label: "Хэштеги" },
    { value: "categories", label: "Вторые категории" },
  ];
  return (
    <Segmented
      label="Что считать тегами"
      value={mode}
      onChange={(next) => void setMode(next)}
      options={options}
    />
  );
}

/**
 * Итог по тегу: доход минус расход. Знак несёт цвет, поэтому «+» рисуем сами —
 * без него плюс и минус различались бы только оттенком.
 */
/** Доход минус расход — со знаком; ноль — прочерк. */
function netText(value: number, base: string): string {
  if (Math.abs(value) < 0.005) return "—";
  return `${value > 0 ? "+" : "−"}${formatMoney(Math.abs(value), base)}`;
}

/** Доходность тега. Пусто — расхода не было, и делить не на что. */
function rateText(rate: number | null): string {
  if (rate === null) return "—";
  return `${rate > 0 ? "+" : ""}${formatPct(rate, 1)}`;
}

const TAG_SORT_LABELS: Record<string, string> = {
  tag: "По имени тега",
  expense: "По расходу",
  income: "По доходу",
  net: "По разнице доходов и расходов",
  rate: "По доходности",
  total: "По доле от расходов",
  incomeShare: "По доле от дохода",
  count: "По числу операций",
};

/**
 * Строка дерева тегов: тег, категория, подкатегория или получатель.
 */
interface TagRow {
  key: string;
  level: 0 | 1 | 2 | 3;
  name: string;
  tag: string;
  category?: string;
  /** null — операции самой категории. undefined — вместе с подкатегориями. */
  sub?: string | null;
  /** Пустое имя — операции без получателя. */
  payee?: string;
  expense: number;
  income: number;
  count: number;
  children?: TagRow[];
}

function recipientRows(
  payees: readonly { name: string; expense: number; income: number; count: number }[],
  tag: string,
  category: string,
  sub?: string | null
): TagRow[] {
  return payees.map((p) => ({
    ...p,
    key: encodeURIComponent(p.name),
    level: sub === undefined ? 2 : 3,
    name: p.name || NO_PAYEE_LABEL,
    payee: p.name,
    tag,
    category,
    sub,
  }));
}

export function TagsPage() {
  // Без движений по счетам вне баланса, пока они не считаются, — как во всех
  // итогах сервиса (Настройки → Расчёты → «Счета вне баланса»).
  const transactions = useInBalanceTransactions(true);
  const hasData = useDataStore((s) => s.transactions.length > 0);
  const base = useDataStore((s) => s.rates.base);
  const filters = useFiltersStore();
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);
  const showDrill = useDrillStore((s) => s.show);

  const mode = useTagModeStore((s) => s.mode);
  const setMode = useTagModeStore((s) => s.setMode);
  // С главной сюда приходят за конкретным тегом (виджет «Тег под наблюдением»):
  // `?tag=…&mode=…`. Режим раздела подстраивается под тег — хэштег и вторая
  // категория с тем же именем разные вещи, — а строка тега раскрыта и на виду.
  const [searchParams] = useSearchParams();
  const focusTag = searchParams.get("tag") || null;
  const focusMode = searchParams.get("mode");
  useEffect(() => {
    if ((focusMode === "hashtags" || focusMode === "categories") && focusMode !== mode) {
      void setMode(focusMode);
    }
    // Только при входе по ссылке: дальше режим меняет сам человек.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusMode]);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(focusTag ? [focusTag] : [])
  );
  // Довозим страницу до строки тега — один раз, когда она появилась в
  // таблице (режим мог только что переключиться, и теги пересчитались).
  const scrolled = useRef(false);
  // Откуда брать теги (#69): хэштеги из комментария или вторые категории.
  const getTags = useCallback((t: Transaction) => tagsOf(t, mode), [mode]);
  const label = (tag: string) => tagLabel(tag, mode);
  // Переименовать можно только хэштег: он живёт в тексте комментариев. Вторая
  // категория — запись справочника, и переименовывают её там же, в «Справочниках».
  const canRename = mode === "hashtags";

  const filtered = useMemo(() => applyFilters(transactions, filters, monthStartDay), [transactions, filters, monthStartDay]);
  const tags = useMemo(() => groupByHashtag(filtered, getTags), [filtered, getTags]);
  // Разбивка тега по категориям, подкатегориям и получателям.
  const catTrees = useMemo(() => hashtagCategoryTrees(filtered, getTags), [filtered, getTags]);

  useEffect(() => {
    if (!focusTag || scrolled.current) return;
    if (!tags.some((t) => t.tag === focusTag)) return;
    const row = document.querySelector("tr.tag-focus");
    if (!row) return;
    scrolled.current = true;
    row.scrollIntoView({ block: "center" });
  }, [focusTag, tags, mode]);

  // Tagged-only expense sum — shown as «всего» in the header.
  const totalExpense = tags.reduce((s, t) => s + t.expense, 0);
  // Whole-period expense / income (across ALL operations, not just tagged) —
  // the honest denominators for «Доля от расходов» / «Доля от дохода» (#20).
  const periodKpi = useMemo(() => computeKPI(filtered), [filtered]);
  const periodExpense = periodKpi.expense;
  const periodIncome = periodKpi.income;
  const taggedTransactions = useMemo(
    () => filtered.filter((t) => getTags(t).length > 0),
    [filtered, getTags]
  );
  const taggedCount = taggedTransactions.length;

  const [sort, setSort] = useState<SortState>({ key: "total", dir: "desc" });
  const [exportOpen, setExportOpen] = useState(false);

  // Какой тег сейчас переименовывают. Окно берёт операции из стора само —
  // здешний `filtered` для этого не годится: переименовать тег только внутри
  // выбранного периода значит расщепить его надвое.
  const [renaming, setRenaming] = useState<string | null>(null);

  function openTag(tag: string) {
    const txs = filtered.filter((t) => getTags(t).includes(tag));
    showDrill(label(tag), txs, "Операции с тегом");
  }

  function openTagCategory(tag: string, category: string, sub?: string | null, payee?: string) {
    const txs = filtered.filter(
      (t) =>
        t.kind !== "transfer" &&
        t.category === category &&
        (sub === undefined || (t.subcategory || null) === sub) &&
        (payee === undefined || displayPayee(t).trim() === payee) &&
        getTags(t).includes(tag)
    );
    const branch = sub === null ? `${category} / Без подкатегории` : sub ?? category;
    showDrill(
      [label(tag), branch, payee === undefined ? "" : payee || NO_PAYEE_LABEL].filter(Boolean).join(" · "),
      txs,
      payee !== undefined ? "Операции с тегом по получателю"
        : sub ? "Операции с тегом по подкатегории" : "Операции с тегом по категории"
    );
  }

  /**
   * Счётчик операций — кнопка, открывающая список. Клик по строке раскрывает
   * разбивку по категориям, поэтому всплытие обязательно останавливаем: иначе
   * одно нажатие делало бы сразу два дела.
   */
  const countButton = (count: number, onOpen: () => void, title: string) => (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      className="tabular-nums text-muted hover:text-accent hover:underline underline-offset-2"
      title={title}
    >
      {count}
    </button>
  );

  const tagRows = useMemo<TagRow[]>(
    () =>
      tags.map((t) => ({
        key: t.tag,
        level: 0,
        name: t.tag,
        tag: t.tag,
        expense: t.expense,
        income: t.income,
        count: t.count,
        children: (catTrees.get(t.tag) ?? []).map((n) => ({
          key: encodeURIComponent(n.category),
          level: 1,
          name: n.category,
          tag: t.tag,
          category: n.category,
          expense: n.expense,
          income: n.income,
          count: n.count,
          children: n.subs.length === 0
            ? recipientRows(n.own.payees, t.tag, n.category)
            : [
                ...n.subs.map((sub): TagRow => ({
                  key: `sub:${encodeURIComponent(sub.name)}`,
                  level: 2,
                  name: sub.name,
                  tag: t.tag,
                  category: n.category,
                  sub: sub.name,
                  expense: sub.expense,
                  income: sub.income,
                  count: sub.count,
                  children: recipientRows(sub.payees, t.tag, n.category, sub.name),
                })),
                ...(n.own.count > 0 ? [{
                  key: "own",
                  level: 2 as const,
                  name: "Без подкатегории",
                  tag: t.tag,
                  category: n.category,
                  sub: null,
                  expense: n.own.expense,
                  income: n.own.income,
                  count: n.own.count,
                  children: recipientRows(n.own.payees, t.tag, n.category, null),
                }] : []),
              ],
        })),
      })),
    [tags, catTrees]
  );

  const openRow = (r: TagRow) =>
    r.level === 0 ? openTag(r.tag) : openTagCategory(r.tag, r.category!, r.sub, r.payee);

  const operationsTitle = (r: TagRow) => {
    const prefix = `Показать операции с тегом ${label(r.tag)}`;
    if (r.payee !== undefined) return r.payee ? `${prefix} по получателю «${r.name}»` : `${prefix} без получателя`;
    if (r.sub === null) return `${prefix} без подкатегории в «${r.category}»`;
    if (r.level === 1) return `${prefix} в категории «${r.name}»`;
    if (r.sub !== undefined) return `${prefix} в подкатегории «${r.name}»`;
    return prefix;
  };

  const tagColumns: Column<TagRow>[] = [
    {
      key: "tag",
      type: "text",
      label: "Тег",
      // Всё свободное место — названию тега, остальные колонки ужимаются до
      // своей подписи и чисел. Не фиксированными ширинами: при крупном тексте
      // таблиц подписи колонок в них не влезали и обрезались.
      width: "100%",
      sortValue: (r) => r.name,
      render: (r) =>
        r.level === 0 ? (
          <span className="flex items-center gap-1.5 min-w-0">
            <TagMark tag={r.tag} mode={mode} />
            <span className="truncate">{r.name}</span>
          </span>
        ) : r.payee !== undefined ? (
          <button
            type="button"
            className="block max-w-full truncate text-left hover:text-accent hover:underline underline-offset-2"
            title={r.name}
            onClick={() => openRow(r)}
          >
            {r.name}
          </button>
        ) : (
          <span className="flex items-center gap-2 min-w-0">
            {r.sub !== null && (
              <CategoryDot
                category={r.name}
                parent={r.level === 2 ? r.category : undefined}
                size={r.level === 2 ? "w-3.5 h-3.5" : "w-4 h-4"}
              />
            )}
            <span className="truncate">{r.name}</span>
          </span>
        ),
    },
    {
      key: "expense",
      type: "money",
      label: "Расход",
      sortValue: (r) => r.expense,
      render: (r) => (r.expense > 0 ? formatMoney(r.expense, base) : "—"),
    },
    {
      key: "income",
      type: "money",
      label: "Доход",
      sortValue: (r) => r.income,
      render: (r) => (r.income > 0 ? formatMoney(r.income, base) : "—"),
    },
    {
      key: "net",
      type: "main",
      tone: (r) => {
        const net = tagReturn(r).net;
        return Math.abs(net) < 0.005 ? "muted" : toneOfSigned(net);
      },
      label: "Доход − расход",
      sortValue: (r) => tagReturn(r).net,
      render: (r) => netText(tagReturn(r).net, base),
    },
    {
      key: "rate",
      type: "change",
      label: "Доходность",
      // Тег без расхода в сортировке уходит вниз, а не притворяется нулевой
      // доходностью; в выгрузку идёт пусто.
      sortValue: (r) => tagReturn(r).rate,
      render: (r) => rateText(tagReturn(r).rate),
    },
    {
      key: "total",
      type: "pct",
      label: "Доля от расходов",
      sortValue: (r) => (periodExpense > 0 ? r.expense / periodExpense : 0),
      render: (r) =>
        periodExpense > 0 && r.expense > 0 ? formatPct(r.expense / periodExpense, 1) : "—",
    },
    {
      key: "incomeShare",
      type: "pct",
      label: "Доля от дохода",
      sortValue: (r) => (periodIncome > 0 ? r.income / periodIncome : 0),
      render: (r) =>
        periodIncome > 0 && r.income > 0 ? formatPct(r.income / periodIncome, 1) : "—",
    },
    {
      key: "count",
      type: "count",
      label: "Операций",
      sortValue: (r) => r.count,
      render: (r) => countButton(r.count, () => openRow(r), operationsTitle(r)),
    },
    ...(canRename
      ? [
          {
            key: "actions",
            type: "actions",
            label: "Действия",
            width: "6rem",
            // Переименовать можно только тег целиком.
            render: (r: TagRow) =>
              r.level === 0 ? (
                <button
                  type="button"
                  // Клик по строке раскрывает разбивку — не пускаем его туда.
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenaming(r.tag);
                  }}
                  className="btn-icon"
                  title="Переименовать тег или перенести операции в другой"
                  aria-label={`Переименовать тег ${label(r.tag)}`}
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              ) : null,
          } satisfies Column<TagRow>,
        ]
      : []),
  ];

  const sortValue = tagColumns.find((column) => column.key === sort.key)?.sortValue;
  const cloudTags = sortValue ? sortRows(tagRows, sortValue, sort.dir) : tagRows;
  const ascending = sort.dir === "asc";

  if (!hasData) return <EmptyState />;

  // Подпись под заголовком — статичная. Цифры выборки живут рядом с тем, что
  // они описывают: счётчики тегов — в шапке облака, знаменатели процентов — в
  // шапке таблицы. А «тегов нет» — не подпись раздела, а его пустое
  // состояние: оно стоит под фильтрами. Шапка, фильтр и режим тегов — одни на
  // обе ветки, пустую и полную.
  const header = (
    <>
      <PageHeader icon={Hash} title="Теги" />
      <GlobalFilters />
      <SectionControls>
        <TagModeSwitch />
      </SectionControls>
    </>
  );

  if (tags.length === 0) {
    return (
      <div className="space-y-6">
        {header}
        <SectionEmpty
          icon={Hash}
          title={mode === "hashtags" ? "В выборке нет тегов" : "В выборке нет операций со второй категорией"}
        >
          {mode === "hashtags"
            ? "Метки вида #проект в комментариях собирают операции по темам"
            : "Вторая категория операции, например «Отпуск» или «Ремонт», собирает операции по темам"}
        </SectionEmpty>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}

      <div className="card-tray card-pad">
        <CardHeader
          icon={Cloud}
          title="Облако тегов"
          subtitle={
            <>
              {formatNum(tags.length)} {pluralRu(tags.length, ["тег", "тега", "тегов"])} в{" "}
              {formatNum(taggedCount)}{" "}
              {pluralRu(taggedCount, ["операции", "операциях", "операциях"])}
              {" · Общая сумма по тегам "}{formatMoney(totalExpense, base)}
              {" · "}
              <span role="status">
                Сортировка: {TAG_SORT_LABELS[sort.key ?? "total"]}{" "}
                <span aria-hidden>{ascending ? "(↑)" : "(↓)"}</span>
                <span className="sr-only">{ascending ? " по возрастанию" : " по убыванию"}</span>
              </span>
            </>
          }
        />
        {/* То же облако, что в «Облаке слов»: размер — сумма по тегу, числа —
            в подсказке. Раньше здесь был ряд плашек, на облако не похожий. */}
        <WordCloud
          items={cloudTags.map((t) => ({
            key: t.tag,
            text: label(t.tag),
            weight: t.expense + t.income,
            tip: (
              <TooltipFacts
                title={label(t.tag)}
                facts={[
                  ...(t.expense > 0
                    ? [{ label: "Расход", value: formatMoney(t.expense, base), tone: "expense" as const }]
                    : []),
                  ...(t.income > 0
                    ? [{ label: "Доход", value: formatMoney(t.income, base), tone: "income" as const }]
                    : []),
                  { label: "Операций", value: formatNum(t.count) },
                ]}
              />
            ),
            onClick: () => openTag(t.tag),
          }))}
        />
      </div>

      <DataTable<TagRow>
        rowActions={(row) => [
          { label: "Показать операции", icon: List, run: () => openRow(row) },
          ...(canRename && row.level === 0 ? [{ label: "Переименовать тег", icon: Pencil, run: () => setRenaming(row.tag) }] : []),
        ]}
        icon={Hash}
        title="Все теги"
        info={(
          <>
            <p>Раскройте тег, затем категорию или подкатегорию, чтобы увидеть получателей. Нажмите на имя получателя или число операций, чтобы открыть список.</p>
            {periodExpense > 0 && (
              <p>Проценты считаются от всех расходов за период ({formatMoney(periodExpense, base)})
                {periodIncome > 0 && ` и от всех доходов (${formatMoney(periodIncome, base)})`}.</p>
            )}
          </>
        )}
        data={tagRows}
        rowKey={(r) => r.key}
        subRows={(r) => r.children}
        expanded={expanded}
        onExpandedChange={setExpanded}
        rowClassName={(r) => (r.level === 0 && r.tag === focusTag ? "tag-focus bg-accent/5" : undefined)}
        sort={sort}
        onSortChange={setSort}
        exportable={false}
        actions={
          <FileExportMenu
            subject="теги"
            open={exportOpen}
            onOpenChange={setExportOpen}
            onExport={async (format) => {
              const { downloadTags } = await import("../lib/tagsExport");
              await downloadTags({
                rows: cloudTags,
                columns: tagColumns,
                format,
                mode,
                base,
                taggedCount,
                transactions: taggedTransactions,
                sort,
              });
            }}
          />
        }
        columns={tagColumns}
      />

      {canRename && renaming && (
        <HashtagRenameModal
          hashtag={renaming}
          onClose={() => setRenaming(null)}
        />
      )}
    </div>
  );
}
