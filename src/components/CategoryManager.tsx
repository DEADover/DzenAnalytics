import { useDisplayStore } from "../store/useDisplayStore";
import { tableRowMenu, type RowAction } from "../store/useTableRowMenu";
// Editor for a category's «обязательная» (`tag.required`) flag — the field
// Zenmoney uses to mark mandatory expenses, and the source the 50/30/20 page
// reads to split needs vs wants. Edits are optimistic locally (the split
// updates instantly) and ride to the cloud through the normal Push flow
// (same modes / snapshot safety as transaction edits).
//
// Semantics: `null` (not set) and `true` both mean «обязательная» (default —
// mandatory); only an explicit `false` is «необязательная». So the control is
// a two-state Обязательные / Необязательные toggle, and the 50/30/20 page
// treats `required !== false` as a need.

import { useEffect, useMemo, useState } from "react";
import { categoryKeysOf, categoryRootsOf, hasCategory } from "../lib/operationTags";
import { subscribeZenCache } from "../lib/zenCacheMemo";
import { useLazyList } from "../hooks/useLazyList";
import { Link } from "react-router-dom";
import {
  Archive,
  ArchiveRestore,
  List,
  RotateCcw,
  Eye,
  EyeOff,
  Pencil,
  Check,
  Plus,
  Trash2,
  Undo2,
} from "lucide-react";
import clsx from "clsx";
import {
  categoryArchivePatch,
  getCategoryTagsFromCache,
  type CategoryTag,
} from "../store/useZenmoneyStore";
import { useTagEditsStore } from "../store/useTagEditsStore";
import { useCategoryMetaStore } from "../store/useCategoryMetaStore";
import { useSlicesStore, activeSlice } from "../store/useSlicesStore";
import { useNewCategoriesStore, type NewCategory } from "../store/useNewCategoriesStore";
import { useTagDeletionsStore } from "../store/useTagDeletionsStore";
import { useDataStore } from "../store/useDataStore";
import { useDrillStore } from "../store/useDrillStore";
import { toast } from "../store/useToastStore";
import { colorForCategory } from "../lib/categoryColor";
import { NO_CATEGORY } from "../lib/zenmoneyMap";
import { formatNum } from "../lib/format";
import { CategoryDot } from "./CategoryDot";
import { CategoryEditModal } from "./CategoryEditModal";
import {
  CategoryDeleteModal,
  type ReplacementOption,
} from "./CategoryDeleteModal";
import { InfoPopover } from "./InfoPopover";
import { CountSortHeader, type SortMode } from "./CountSortHeader";
import { SectionEmpty } from "./SectionEmpty";
import { SearchInput } from "./SearchInput";
import { StickyToolbar } from "./StickyToolbar";
import { Badge } from "./Badge";
import { queryMatcher } from "../lib/keyboardLayout";
import { scaledWidth } from "./table/tableKit";

const STATUS_COLUMN = "hidden sm:flex shrink-0 items-center";
const STATUS_COLUMN_STYLE = { width: scaledWidth("7rem") };
const ACTIONS_COLUMN_STYLE = { width: scaledWidth("6.75rem") };

function CategoryStatus({ archive }: { archive?: boolean }) {
  return (
    <span className={STATUS_COLUMN} style={STATUS_COLUMN_STYLE}>
      {archive === undefined ? (
        <span className="text-muted">—</span>
      ) : (
        <Badge tone={archive ? "neutral" : "income"}>{archive ? "Архив" : "Активная"}</Badge>
      )}
    </span>
  );
}

function CategoryArchiveButton({ action }: { action: RowAction }) {
  if (action.disabled) return null;
  return (
    <button
      type="button"
      onClick={(event) => action.run(event.currentTarget)}
      title={action.label}
      aria-label={action.label}
      className="btn-icon"
    >
      <action.icon className="w-4 h-4" />
    </button>
  );
}

/** What the edit/create modal is currently doing. */
type ModalState =
  | { kind: "create"; parent: string | null }
  | { kind: "edit"; tag: CategoryTag }
  | { kind: "edit-new"; draft: NewCategory }
  | { kind: "delete"; tag: CategoryTag }
  | null;

/** «Обязательная» if `required` is not explicitly `false` (null/true → true). */
function isObligatory(required: boolean | null): boolean {
  return required !== false;
}

export function CategoryManager() {
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);

  const tagEdits = useTagEditsStore((s) => s.edits);
  const transactions = useDataStore((s) => s.transactions);
  const showDrill = useDrillStore((s) => s.show);
  const newCats = useNewCategoriesStore((s) => s.items);
  const newCatsLoaded = useNewCategoriesStore((s) => s.loaded);
  const hydrateNewCats = useNewCategoriesStore((s) => s.hydrate);
  const tagDeletions = useTagDeletionsStore((s) => s.deletions);

  const [tags, setTags] = useState<CategoryTag[] | null | "loading">("loading");
  const [query, setQuery] = useState("");
  // The edit/create modal (name/type/parent/colour/icon/обязательность).
  const [modal, setModal] = useState<ModalState>(null);
  const [sort, setSort] = useState<SortMode>("title");
  // Category colours (for the parent→child rail), keyed by title.
  const meta = useCategoryMetaStore((s) => s.meta);

  useEffect(() => {
    if (!newCatsLoaded) hydrateNewCats();
  }, [newCatsLoaded, hydrateNewCats]);

  // Operation count per category leaf, keyed by `categoryFull` (root by title,
  // sub by «Родитель / Подкатегория») — matches how a tag maps to its tx.
  //
  // Вторые категории операции считаются тоже (#69): «Отпуск», который всегда
  // стоит второй, иначе показывал бы ноль операций при сотне настоящих.
  const countByFull = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of transactions) {
      for (const key of categoryKeysOf(t)) m.set(key, (m.get(key) ?? 0) + 1);
    }
    return m;
  }, [transactions]);
  /**
   * Операций во всей ветке родителя — его собственные и всех подкатегорий,
   * каждая один раз. По нему у родителя и число, и сортировка «по числу
   * операций»: прежде считались только операции, где родитель стоит сам, и
   * ветка, где всё разнесено по подкатегориям, уезжала в конец списка с нулём.
   */
  const countByRoot = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of transactions) {
      for (const root of categoryRootsOf(t)) m.set(root, (m.get(root) ?? 0) + 1);
    }
    return m;
  }, [transactions]);
  // «Не учитывать в аналитике» set (#14). Keyed the same way as categoryMeta:
  // root by title, sub by «Родитель / Подкатегория».
  // Галочка правит АКТИВНЫЙ разрез — в шапке колонки написано, какой именно.
  const sliceList = useSlicesStore((s) => s.slices);
  const sliceActiveId = useSlicesStore((s) => s.activeId);
  const toggleExcluded = useSlicesStore((s) => s.toggleCategory);
  const slice = activeSlice({ slices: sliceList, activeId: sliceActiveId });
  const excluded = useMemo(() => new Set(slice.excludedCategories), [slice]);
  const noCategoryExcluded = excluded.has(NO_CATEGORY);
  const noCategoryCount = countByFull.get(NO_CATEGORY) ?? 0;

  // A pull and the following push can share the same server timestamp.
  // Refresh from the cache itself so the status survives clearing the overlay.
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void getCategoryTagsFromCache().then((next) => {
        if (alive) setTags(next);
      });
    };
    const unsubscribe = subscribeZenCache(refresh);
    refresh();
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  // Unpushed new categories, shown alongside the cached ones (with a «новая»
  // badge). Merged into the flattened list so a new sub appears under its parent.
  const newIds = useMemo(() => new Set(newCats.map((c) => c.id)), [newCats]);
  const allTags = useMemo<CategoryTag[]>(() => {
    const base = Array.isArray(tags) ? tags : [];
    const asTag: CategoryTag[] = newCats.map((c) => ({
      id: c.id,
      title: c.title,
      archive: false,
      parent: c.parent,
      required: c.required,
      showIncome: c.showIncome,
      showOutcome: c.showOutcome,
      icon: c.icon,
      color: c.color,
    }));
    return [...base, ...asTag];
  }, [tags, newCats]);

  // Flatten tags into display order: each root followed by its sub-tags
  // (`depth: 1`). When searching, a group survives if the root OR any child
  // matches; within a matched-root group all children show, otherwise only the
  // matching children (the root stays as their header).
  const groups = useMemo(() => {
    if (!Array.isArray(tags)) return [];
    const q = query.trim().toLowerCase();
    const match = queryMatcher(q);
    const hit = (t: CategoryTag) => match(t.title);
    const roots = allTags.filter((t) => !t.parent);
    const kids = new Map<string, CategoryTag[]>();
    for (const t of allTags) {
      if (!t.parent) continue;
      const arr = kids.get(t.parent);
      if (arr) arr.push(t);
      else kids.set(t.parent, [t]);
    }
    const out: { root: CategoryTag; children: CategoryTag[] }[] = [];
    for (const root of roots) {
      const children = kids.get(root.id) ?? [];
      const rootHit = !q || hit(root);
      const anyChildHit = children.some(hit);
      if (q && !rootHit && !anyChildHit) continue;
      // Searching with a non-matching root → keep only matching children
      // (the root stays as their header).
      const shown = q && !rootHit ? children.filter(hit) : children;
      out.push({ root, children: shown });
    }
    if (sort === "title") return out;
    // Count sort applies at BOTH levels — roots among themselves, sub-categories
    // within their parent — with an alphabetical tiebreak so equal counts keep a
    // stable order. Sub-categories always stay under their own root.
    const dir = sort === "count-desc" ? -1 : 1;
    const cmp = (aKey: string, aTitle: string, bKey: string, bTitle: string) => {
      const d = (countByFull.get(aKey) ?? 0) - (countByFull.get(bKey) ?? 0);
      return d !== 0 ? d * dir : aTitle.localeCompare(bTitle, "ru");
    };
    return out
      .map((g) => ({
        ...g,
        children: [...g.children].sort((a, b) =>
          cmp(`${g.root.title} / ${a.title}`, a.title, `${g.root.title} / ${b.title}`, b.title)
        ),
      }))
      .sort((a, b) => {
        const d = (countByRoot.get(a.root.title) ?? 0) - (countByRoot.get(b.root.title) ?? 0);
        return d !== 0 ? d * dir : a.root.title.localeCompare(b.root.title, "ru");
      });
  }, [tags, allTags, query, sort, countByFull, countByRoot]);

  // Строка «Без категории» закреплена первой при любой сортировке; поиск её
  // прячет, как и прочие строки. Если в Дзен-мани завели настоящую категорию
  // с таким названием, вторую строку не рисуем — ключ у них общий.
  const showNoCategory =
    Array.isArray(tags) &&
    queryMatcher(query.trim().toLowerCase())(NO_CATEGORY) &&
    !allTags.some((t) => !t.parent && t.title === NO_CATEGORY);

  // Показываем порциями по мере прокрутки страницы: режем ВЕРХНИЙ уровень,
  // подкатегории едут вместе со своим родителем — иначе группа разорвалась бы
  // посередине. Внутренней прокрутки у списка больше нет, она давала вторую
  // полосу прокрутки поверх страничной.
  // Разбираем результат сразу: правило про ссылки считает обращением к ссылке
  // любое чтение поля у объекта, в котором есть функция-ссылка.
  const {
    visible: visibleGroups,
    shown: shownGroups,
    total: totalGroups,
    hasMore: hasMoreGroups,
    attachSentinel: attachGroupsSentinel,
  } = useLazyList(groups, 60);

  const pendingCount =
    Object.keys(tagEdits).length +
    newCats.length +
    Object.keys(tagDeletions).length;

  /** Subcategories of a root, from the unfiltered list (a search must not
   *  narrow what a delete actually cascades to). */
  const childrenOf = (id: string) => allTags.filter((t) => t.parent === id);

  /** Operations attached to a category and — for a root — its subcategories,
   *  since deleting the root takes them along. */
  function affectedCount(t: CategoryTag): number {
    if (t.parent) {
      const parentTitle = allTags.find((p) => p.id === t.parent)?.title ?? "";
      return countByFull.get(`${parentTitle} / ${t.title}`) ?? 0;
    }
    let n = countByFull.get(t.title) ?? 0;
    for (const c of childrenOf(t.id)) {
      n += countByFull.get(`${t.title} / ${c.title}`) ?? 0;
    }
    return n;
  }

  /** Everything that could inherit the operations — minus the rows going away
   *  with this delete, and minus categories that are themselves queued for
   *  deletion or not in the cloud yet. */
  function replacementOptions(t: CategoryTag): ReplacementOption[] {
    const doomed = new Set([t.id, ...childrenOf(t.id).map((c) => c.id)]);
    const byId = new Map(allTags.map((x) => [x.id, x]));
    return allTags
      .filter(
        (x) =>
          !doomed.has(x.id) &&
          !newIds.has(x.id) &&
          tagDeletions[x.id] === undefined
      )
      .map((x) => ({
        id: x.id,
        title: x.title,
        parentTitle: x.parent ? byId.get(x.parent)?.title : undefined,
      }))
      .sort((a, b) =>
        `${a.parentTitle ?? ""}${a.title}`.localeCompare(
          `${b.parentTitle ?? ""}${b.title}`,
          "ru"
        )
      );
  }

  /** Delete a category. An unpushed draft never reached the cloud, so it's just
   *  dropped; a cached one goes through the «куда перенести операции» dialog. */
  async function onDelete(t: CategoryTag) {
    if (newIds.has(t.id)) {
      // Черновик ещё не в облаке — удаляем без вопроса, вместе с новыми
      // подкатегориями; «Отменить» на плашке вернёт их все.
      const kids = childrenOf(t.id);
      const store = useNewCategoriesStore.getState();
      const ids = new Set([t.id, ...kids.filter((c) => newIds.has(c.id)).map((c) => c.id)]);
      const removed = store.items.filter((c) => ids.has(c.id));
      await store.removeMany([...ids]);
      toast(`Категория «${t.title}» удалена`, {
        undo: async () => {
          const cur = useNewCategoriesStore.getState();
          const have = new Set(cur.items.map((c) => c.id));
          for (const c of removed) if (!have.has(c.id)) await useNewCategoriesStore.getState().add(c);
        },
      });
      return;
    }
    setModal({ kind: "delete", tag: t });
  }

  async function resetEdits() {
    // Clear the local overlay AND any unpushed new categories. The cloud is
    // untouched; the next sync re-derives categoryMeta from the cache.
    await useTagEditsStore.getState().clearAll();
    await useNewCategoriesStore.getState().clear();
    await useTagDeletionsStore.getState().clearAll();
  }

  /** Open the operations of a category leaf in the shared drill drawer. The key
   *  is the same `categoryFull` the count is built from, so what opens matches
   *  the number exactly (a root shows only its own ops, not its subs'). */
  /** Операции всей ветки родителя — его и подкатегорий: столько, сколько в числе. */
  function openBranch(root: string) {
    const txs = transactions.filter((t) => categoryRootsOf(t).includes(root));
    if (txs.length === 0) return;
    showDrill(root, txs, "Категория");
  }

  function openOperations(fullKey: string) {
    const txs = transactions.filter((t) => hasCategory(t, fullKey));
    if (txs.length === 0) return;
    showDrill(fullKey, txs, "Категория");
  }

  /** Double-click a row to edit it — but not when the click landed on a
   *  control inside the row (checkbox, eye, pencil…), which has its own job. */
  function onRowDoubleClick(e: React.MouseEvent, t: CategoryTag) {
    if ((e.target as HTMLElement).closest("button, input, a, select")) return;
    openEdit(t);
  }

  /** Open the modal for a row — as an unpushed-new draft or a cached tag. */
  function openEdit(t: CategoryTag) {
    if (newIds.has(t.id)) {
      const draft = newCats.find((c) => c.id === t.id);
      if (draft) setModal({ kind: "edit-new", draft });
    } else {
      setModal({ kind: "edit", tag: t });
    }
  }

  function archiveAction(tag: CategoryTag, archive: boolean, deleted: boolean): RowAction {
    const name = tag.parent ? "подкатегорию" : "категорию";
    return {
      label: archive ? `Восстановить ${name} из архива` : `Архивировать ${name}`,
      icon: archive ? ArchiveRestore : Archive,
      disabled: deleted || newIds.has(tag.id),
      run: () => void useTagEditsStore.getState().patch(tag.id, {
        archive: categoryArchivePatch(!archive, tag.archive),
      }),
    };
  }

  // CSV mode — no Zenmoney cache, nothing to edit / sync.
  if (tags === null) {
    return (
      <p className="text-sm text-muted">
        Управление категориями (название, тип, иерархия, цвет, значок,
        обязательность, создание) доступно, только когда подключён Дзен-мани, — нужен
        живой список категорий и синхронизация. Подключите Дзен-мани в
        настройках.
      </p>
    );
  }

  // Bare content — the card + heading come from OperationsSettings.
  return (
    <div className="space-y-3">
      {/* Toolbar: search + «?» info popover + pending/reset/push + Добавить.
          Липнет под шапкой при прокрутке длинного списка (StickyToolbar). */}
      <StickyToolbar>
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Поиск категории…"
          className="flex-1 min-w-[200px]"
          endAction={
            <InfoPopover label="Как это работает">
              <p>
                Кнопка <strong className="text-text">карандаша</strong> (или
                двойной клик по строке) открывает редактирование: <strong className="text-text">название</strong>,{" "}
                <strong className="text-text">тип</strong> (расходная/доходная),{" "}
                <strong className="text-text">родительская категория</strong>,{" "}
                <strong className="text-text">цвет</strong>,{" "}
                <strong className="text-text">значок</strong> и{" "}
                <strong className="text-text">обязательность</strong>. Кнопка{" "}
                <strong className="text-text">«Добавить»</strong> создаёт новую
                категорию или подкатегорию. Всё копится локально и уходит в
                Дзен-мани при отправке правок.
              </p>
              <p>
                Кнопка архива меняет статус категории или подкатегории.
                Операции остаются в истории, а статус отправляется в Дзен-мани вместе с правками.
              </p>
              <p>
                <strong className="text-text">Корзина</strong> удаляет категорию.
                Перед этим спросим, куда перенести её операции — в другую
                категорию или оставить без категории. Удаление корневой
                категории забирает с собой и подкатегории: в Дзен-мани
                подкатегория не может остаться без родителя.
              </p>
              <p>
                <strong className="text-text">«Обязательность»</strong> — справочный
                столбец: по умолчанию категории обязательные, необязательными вы
                помечаете исключения (кафе, развлечения). Используется в правиле{" "}
                <Link to="/50-30-20" className="text-accent hover:underline">
                  50/30/20
                </Link>{" "}
                и в оценке финансового здоровья.
              </p>
              <p>
                <strong className="text-text">«В аналитике»</strong> позволяет
                <strong className="text-text"> исключить</strong> категорию из
                сводных виджетов (Цели и FIRE, Здоровье, Что-если, Год в цифрах,
                Дайджест) — удобно для оборотов, взаимозачётов и возмещений.
                Исключение корневой категории охватывает и подкатегории. Первая
                строка, <strong className="text-text">«Без категории»</strong>, —
                операции, которым категорию ещё не назначили: их тоже можно
                исключить. Настройка локальная, в облако не уходит.
              </p>
            </InfoPopover>
          }
        />

        {pendingCount > 0 && (
          <span className="text-xs text-warn tabular-nums shrink-0">
            правок: {pendingCount}
          </span>
        )}
        {pendingCount > 0 && (
          <button
            onClick={resetEdits}
            className="text-xs flex items-center gap-1 text-muted hover:text-text shrink-0"
            title="Сбросить несохранённые правки (облако не меняется)"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Сбросить
          </button>
        )}
        <button
          type="button"
          onClick={() => setModal({ kind: "create", parent: null })}
          className="btn-primary text-sm shrink-0"
        >
          <Plus className="w-4 h-4" />
          Добавить
        </button>
      </StickyToolbar>

      {/* One scroll container holds the sticky header AND the rows, so both
          share the exact same content width and scrollbar gutter — the columns
          line up regardless of whether the list overflows. */}
      <div className="border border-border rounded-lg overflow-clip">
        <div
          // Obeys the «Размер текста в таблицах» slider — rows inherit this.
          style={{ fontSize: "var(--tbl-font)" }}
        >
          <div className="list-head sticky sticky-under-toolbar z-10 bg-panel flex items-center gap-3 px-3 py-2">
            <span className="flex-1 min-w-0">Категория</span>
            <span className="hidden sm:block shrink-0 text-center" style={{ width: scaledWidth("6rem") }}>Расходная</span>
            <span className="hidden sm:block shrink-0 text-center" style={{ width: scaledWidth("6rem") }}>Доходная</span>
            <span className="hidden md:block shrink-0" style={{ width: scaledWidth("9rem") }}>Обязательность</span>
            <span className={STATUS_COLUMN} style={STATUS_COLUMN_STYLE}>Статус</span>
            <span className="hidden lg:flex shrink-0 items-center justify-end" style={{ width: scaledWidth("7rem") }}>
              <CountSortHeader sort={sort} onChange={setSort} />
            </span>
            <span className="shrink-0 text-center whitespace-nowrap" style={{ width: scaledWidth("7rem") }}>В аналитике</span>
            {!hideActions && <span className="shrink-0 text-center whitespace-nowrap" style={ACTIONS_COLUMN_STYLE}>Действия</span>}
          </div>

          {groups.length === 0 && !showNoCategory ? (
            <SectionEmpty variant="compact">
              {tags.length === 0 ? "Категории не найдены." : "Ничего не найдено."}
            </SectionEmpty>
          ) : (
            <div className="divide-y divide-border/60">
              {showNoCategory && (
                // «Без категории» — не тег Дзен-мани, а операции, которым тег не
                // назначен. Править и удалять нечего, а вынести из аналитики
                // (и из разреза) — можно: ключ тот же, что у категории.
                <div data-no-category {...tableRowMenu([
                  { label: "Показать операции без категории", icon: List, disabled: !noCategoryCount, run: () => openOperations(NO_CATEGORY) },
                  { label: noCategoryExcluded ? "Вернуть в аналитику" : "Исключить из аналитики", icon: noCategoryExcluded ? Eye : EyeOff, run: () => toggleExcluded(NO_CATEGORY) },
                ])} className="flex items-center gap-3 px-3 py-1.5 hover:bg-panel2/40 select-none">
                  <span className="flex items-center gap-2 min-w-0 flex-1">
                    <CategoryDot category={NO_CATEGORY} size="w-7 h-7" />
                    <span className="truncate">{NO_CATEGORY}</span>
                  </span>
                  <span className="hidden sm:block shrink-0" style={{ width: scaledWidth("6rem") }} />
                  <span className="hidden sm:block shrink-0" style={{ width: scaledWidth("6rem") }} />
                  <span className="hidden md:block shrink-0 text-muted" style={{ width: scaledWidth("9rem") }}>
                    —
                  </span>
                  <CategoryStatus />
                  <span className="hidden lg:flex shrink-0 items-center justify-end" style={{ width: scaledWidth("7rem") }}>
                    {noCategoryCount ? (
                      <button
                        onClick={() => openOperations(NO_CATEGORY)}
                        title="Показать операции без категории"
                        className="tabular-nums text-muted hover:text-accent hover:underline px-1 -mr-1 rounded"
                      >
                        {formatNum(noCategoryCount)}
                      </button>
                    ) : (
                      <span className="text-muted tabular-nums">—</span>
                    )}
                  </span>
                  <AnalyticsEye
                    excluded={noCategoryExcluded}
                    onToggle={() => toggleExcluded(NO_CATEGORY)}
                    title={
                      noCategoryExcluded
                        ? `Операции без категории не учитываются в аналитике (Разрез «${slice.name}»)`
                        : `Операции без категории учитываются в аналитике (Разрез «${slice.name}»)`
                    }
                    label={
                      noCategoryExcluded
                        ? "Вернуть операции без категории в аналитику"
                        : "Исключить операции без категории из аналитики"
                    }
                  />
                  {!hideActions && <span className="shrink-0" style={ACTIONS_COLUMN_STYLE} />}
                </div>
              )}
              {visibleGroups.map(({ root, children }) => {
                const hasKids = children.length > 0;
                const rail = colorForCategory(root.title, meta);
                const rEdit = tagEdits[root.id];
                const rArchive = rEdit?.archive ?? root.archive;
                const rObl = isObligatory(
                  rEdit?.required !== undefined ? rEdit.required : root.required ?? null
                );
                const rExcluded = excluded.has(root.title);
                const rCount = countByRoot.get(root.title) ?? 0;
                const rOutcome = rEdit?.showOutcome ?? root.showOutcome;
                const rIncome = rEdit?.showIncome ?? root.showIncome;
                const rIsNew = newIds.has(root.id);
                const rDeleted = tagDeletions[root.id] !== undefined;
                const rArchiveAction = archiveAction(root, rArchive === true, rDeleted);
                return (
                  <div key={root.id}>
                    <div
                      {...tableRowMenu([
                        { label: "Изменить категорию", icon: Pencil, disabled: rDeleted, run: () => openEdit(root) },
                        { label: "Показать операции", icon: List, disabled: !rCount, run: () => openBranch(root.title) },
                        { label: rExcluded ? "Вернуть категорию в аналитику" : "Исключить категорию из аналитики", icon: rExcluded ? Eye : EyeOff, run: () => toggleExcluded(root.title) },
                        rArchiveAction,
                        rDeleted
                          ? { label: "Отменить удаление категории", icon: Undo2, run: () => void useTagDeletionsStore.getState().restore(root.id) }
                          : { label: "Удалить категорию", icon: Trash2, danger: true, run: () => void onDelete(root) },
                      ])}
                      onDoubleClick={(e) => onRowDoubleClick(e, root)}
                      title={rDeleted ? undefined : "Двойной клик — редактирование"}
                      className={clsx(
                        "flex items-center gap-3 px-3 py-1.5 hover:bg-panel2/40 select-none",
                        rDeleted && "opacity-50"
                      )}
                    >
                      <span className="flex items-center gap-2 min-w-0 flex-1">
                        {!rIsNew && rEdit && (
                          <span className="w-1.5 h-1.5 rounded-full bg-warn shrink-0" />
                        )}
                        <CategoryDot category={root.title} size="w-7 h-7" />
                        <span className={clsx("truncate", rDeleted && "line-through")}>
                          {rEdit?.title ?? root.title}
                        </span>
                        {rIsNew && !rDeleted && (
                          <Badge tone="accent" className="shrink-0">
                            Новая
                          </Badge>
                        )}
                        {rDeleted && (
                          <Badge tone="expense" className="shrink-0">
                            Удалена
                          </Badge>
                        )}
                      </span>
                      <span className="hidden sm:flex shrink-0 items-center justify-center" style={{ width: scaledWidth("6rem") }}>
                        {rOutcome && <Check className="w-4 h-4 text-muted" />}
                      </span>
                      <span className="hidden sm:flex shrink-0 items-center justify-center" style={{ width: scaledWidth("6rem") }}>
                        {rIncome && <Check className="w-4 h-4 text-muted" />}
                      </span>
                      <span className="hidden md:block shrink-0 text-muted truncate" style={{ width: scaledWidth("9rem") }}>
                        {rObl ? "Обязательная" : "Необязательная"}
                      </span>
                      <CategoryStatus archive={rArchive} />
                      <span className="hidden lg:flex shrink-0 items-center justify-end" style={{ width: scaledWidth("7rem") }}>
                        {rCount ? (
                          <button
                            onClick={() => openBranch(root.title)}
                            title={
                              hasKids
                                ? "Показать операции категории и её подкатегорий"
                                : "Показать операции категории"
                            }
                            className="tabular-nums text-muted hover:text-accent hover:underline px-1 -mr-1 rounded"
                          >
                            {formatNum(rCount)}
                          </button>
                        ) : (
                          <span className="text-muted tabular-nums">—</span>
                        )}
                      </span>
                      <AnalyticsEye
                        excluded={rExcluded}
                        onToggle={() => toggleExcluded(root.title)}
                        title={
                          rExcluded
                            ? `Не учитывается в аналитике вместе с подкатегориями (Разрез «${slice.name}»)`
                            : `Учитывается в аналитике (Разрез «${slice.name}»)`
                        }
                        label={rExcluded ? "Вернуть категорию в аналитику" : "Исключить категорию из аналитики"}
                      />
                      {!hideActions && <span className="shrink-0 flex items-center justify-center gap-0.5" style={ACTIONS_COLUMN_STYLE}>
                        <button
                          onClick={() => openEdit(root)}
                          disabled={rDeleted}
                          title="Изменить категорию"
                          aria-label="Изменить категорию"
                          className="btn-icon disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <CategoryArchiveButton action={rArchiveAction} />
                        {rDeleted ? (
                          <button
                            onClick={() => useTagDeletionsStore.getState().restore(root.id)}
                            title="Отменить удаление"
                            aria-label="Отменить удаление категории"
                            className="btn-icon"
                          >
                            <Undo2 className="w-4 h-4" />
                          </button>
                        ) : (
                          <button
                            onClick={() => onDelete(root)}
                            title="Удалить категорию"
                            aria-label="Удалить категорию"
                            className="btn-icon-danger"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </span>}
                    </div>
                    {hasKids && (
                      <div className="mb-2" style={{ marginLeft: "19px", borderLeft: `3px solid ${rail}` }}>
                        {children.map((c) => {
                          const cEdit = tagEdits[c.id];
                          const cArchive = cEdit?.archive ?? c.archive;
                          const cObl = isObligatory(
                            cEdit?.required !== undefined ? cEdit.required : c.required ?? null
                          );
                          const cKey = `${root.title} / ${c.title}`;
                          const cOwnExcluded = excluded.has(cKey);
                          // A sub is also excluded when its ROOT is excluded (the
                          // selector matches on `tx.category`) — show it as such
                          // and disable its own toggle, since the root covers it.
                          const cExcluded = rExcluded || cOwnExcluded;
                          const cCount = countByFull.get(cKey) ?? 0;
                          const cOutcome = cEdit?.showOutcome ?? c.showOutcome;
                          const cIncome = cEdit?.showIncome ?? c.showIncome;
                          const cIsNew = newIds.has(c.id);
                          // A subcategory is struck through both when deleted on
                          // its own and when its root is going away with it.
                          const cDeleted = rDeleted || tagDeletions[c.id] !== undefined;
                          const cArchiveAction = archiveAction(c, cArchive === true, cDeleted);
                          return (
                            <div
                              key={c.id}
                              {...tableRowMenu([
                                { label: "Изменить подкатегорию", icon: Pencil, disabled: cDeleted, run: () => openEdit(c) },
                                { label: "Показать операции", icon: List, disabled: !cCount, run: () => openOperations(cKey) },
                                { label: cExcluded ? "Вернуть подкатегорию в аналитику" : "Исключить подкатегорию из аналитики",
                                  icon: cExcluded ? Eye : EyeOff,
                                  disabled: rExcluded, run: () => toggleExcluded(cKey) },
                                cArchiveAction,
                                tagDeletions[c.id] !== undefined
                                  ? { label: "Отменить удаление подкатегории", icon: Undo2, run: () => void useTagDeletionsStore.getState().restore(c.id) }
                                  : { label: "Удалить подкатегорию", icon: Trash2, danger: true, disabled: rDeleted, run: () => void onDelete(c) },
                              ])}
                              onDoubleClick={(e) => onRowDoubleClick(e, c)}
                              title={cDeleted ? undefined : "Двойной клик — редактирование"}
                              className={clsx(
                                "flex items-center gap-3 pl-2 pr-3 py-1.5 hover:bg-panel2/40 select-none",
                                cDeleted && "opacity-50"
                              )}
                            >
                              <span className="flex items-center gap-2 min-w-0 flex-1">
                                {!cIsNew && cEdit && (
                                  <span className="w-1.5 h-1.5 rounded-full bg-warn shrink-0" />
                                )}
                                <CategoryDot
                                  category={c.title}
                                  parent={root.title}
                                  fallback={rail}
                                  size="w-6 h-6"
                                />
                                <span
                                  className={clsx(
                                    "truncate text-muted",
                                    cDeleted && "line-through"
                                  )}
                                >
                                  {cEdit?.title ?? c.title}
                                </span>
                                {cIsNew && !cDeleted && (
                                  <Badge tone="accent" className="shrink-0">
                                    Новая
                                  </Badge>
                                )}
                                {cDeleted && (
                                  <Badge tone="expense" className="shrink-0">
                                    Удалена
                                  </Badge>
                                )}
                              </span>
                              <span className="hidden sm:flex shrink-0 items-center justify-center" style={{ width: scaledWidth("6rem") }}>
                                {cOutcome && <Check className="w-4 h-4 text-muted" />}
                              </span>
                              <span className="hidden sm:flex shrink-0 items-center justify-center" style={{ width: scaledWidth("6rem") }}>
                                {cIncome && <Check className="w-4 h-4 text-muted" />}
                              </span>
                              <span className="hidden md:block shrink-0 text-muted truncate" style={{ width: scaledWidth("9rem") }}>
                                {cObl ? "Обязательная" : "Необязательная"}
                              </span>
                              <CategoryStatus archive={cArchive} />
                              <span className="hidden lg:flex shrink-0 items-center justify-end" style={{ width: scaledWidth("7rem") }}>
                                {cCount ? (
                                  <button
                                    onClick={() => openOperations(cKey)}
                                    title="Показать операции подкатегории"
                                    className="tabular-nums text-muted hover:text-accent hover:underline px-1 -mr-1 rounded"
                                  >
                                    {formatNum(cCount)}
                                  </button>
                                ) : (
                                  <span className="text-muted tabular-nums">—</span>
                                )}
                              </span>
                              <AnalyticsEye
                                excluded={cExcluded}
                                locked={rExcluded}
                                onToggle={() => toggleExcluded(cKey)}
                                title={
                                  rExcluded
                                    ? "Исключена вместе с родительской категорией"
                                    : cOwnExcluded
                                      ? `Не учитывается в аналитике (Разрез «${slice.name}»)`
                                      : `Учитывается в аналитике (Разрез «${slice.name}»)`
                                }
                                label={
                                  cExcluded
                                    ? "Вернуть подкатегорию в аналитику"
                                    : "Исключить подкатегорию из аналитики"
                                }
                              />
                              {!hideActions && <span className="shrink-0 flex items-center justify-center gap-0.5" style={ACTIONS_COLUMN_STYLE}>
                                <button
                                  onClick={() => openEdit(c)}
                                  disabled={cDeleted}
                                  title="Изменить подкатегорию"
                                  aria-label="Изменить подкатегорию"
                                  className="btn-icon disabled:opacity-40 disabled:cursor-not-allowed"
                                >
                                  <Pencil className="w-4 h-4" />
                                </button>
                                <CategoryArchiveButton action={cArchiveAction} />
                                {tagDeletions[c.id] !== undefined ? (
                                  <button
                                    onClick={() => useTagDeletionsStore.getState().restore(c.id)}
                                    title="Отменить удаление"
                                    aria-label="Отменить удаление подкатегории"
                                    className="btn-icon"
                                  >
                                    <Undo2 className="w-4 h-4" />
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => onDelete(c)}
                                    disabled={rDeleted}
                                    title={
                                      rDeleted
                                        ? "Удалится вместе с родительской категорией"
                                        : "Удалить подкатегорию"
                                    }
                                    aria-label="Удалить подкатегорию"
                                    className="btn-icon-danger disabled:opacity-40 disabled:cursor-not-allowed"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </span>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
              {hasMoreGroups && (
                <div
                  ref={attachGroupsSentinel}
                  className="px-3 py-3 text-center text-xs text-muted"
                >
                  Показано {shownGroups} из {totalGroups} — прокрутите
                  дальше, чтобы загрузить ещё
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {modal?.kind === "edit" && (
        <CategoryEditModal
          roots={allTags.filter((t) => !t.parent)}
          tag={modal.tag}
          cachedArchive={allTags.find((t) => t.id === modal.tag.id)?.archive}
          pending={tagEdits[modal.tag.id]}
          hasChildren={allTags.some((t) => t.parent === modal.tag.id)}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.kind === "edit-new" && (
        <CategoryEditModal
          roots={allTags.filter((t) => !t.parent)}
          draft={modal.draft}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.kind === "create" && (
        <CategoryEditModal
          roots={allTags.filter((t) => !t.parent)}
          create
          initialParent={modal.parent}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.kind === "delete" && (
        <CategoryDeleteModal
          target={modal.tag}
          subcategories={childrenOf(modal.tag.id)}
          options={replacementOptions(modal.tag)}
          affected={affectedCount(modal.tag)}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  );
}

/** Глаз «В аналитике» — один на категорию, подкатегорию и «Без категории». */
function AnalyticsEye({
  excluded,
  locked = false,
  onToggle,
  title,
  label,
}: {
  excluded: boolean;
  /** Подкатегория под исключённым родителем: правит родитель. */
  locked?: boolean;
  onToggle: () => void;
  title: string;
  label: string;
}) {
  return (
    <span className="shrink-0 flex items-center justify-center" style={{ width: scaledWidth("7rem") }}>
      <button
        onClick={onToggle}
        disabled={locked}
        aria-pressed={excluded}
        title={title}
        aria-label={label}
        className={clsx(
          "btn-icon",
          locked && "opacity-40 cursor-not-allowed",
          excluded && "text-warn bg-warn/10 hover:text-warn"
        )}
      >
        {excluded ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </span>
  );
}
