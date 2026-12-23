import { CounterpartyPlanLink } from "./CounterpartyPlans";
import clsx from "clsx";
import { MainCategory } from "./CounterpartyColumns";
import { useId, useMemo, useState } from "react";
import { Combine, Undo2, Unlink } from "lucide-react";
import { formatNum } from "../lib/format";
import { pluralOps, pluralRu } from "../lib/plural";
import { SearchName, type DirectorySearch } from "./CounterpartySearch";
import { confidenceLabels, type CounterpartyPair, type MatchGroup, type MatchRow } from "../lib/counterpartyMatches";
import { applyRangeToggle } from "../lib/rangeSelection";
import { useEscapeLayer } from "../lib/escapeStack";
import { useDrillStore } from "../store/useDrillStore";
import { SelectionBar } from "./SelectionBar";
import { CounterpartySelectionActions, selectionButton } from "./CounterpartySelectionActions";
import { CounterpartyList } from "./CounterpartyList";
import { SectionEmpty } from "./SectionEmpty";
import { Checkbox } from "./Checkbox";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { useLazyList } from "../hooks/useLazyList";

type Kind = "exact" | "similar" | "excluded";
export type MergeSelection<T> = { keep: T; sources: T[] };

// При поиске порядок строк может меняться, но ключ группы остаётся прежним.
function groupKey({rows}: MatchGroup<MatchRow>) {
  return JSON.stringify(rows.map(row => row.id).sort());
}

function pairOf({rows}: MatchGroup<MatchRow>): CounterpartyPair {
  return [rows[0].id, rows[1].id];
}

function useExclusionSelection(groups: MatchGroup<MatchRow>[]) {
  const [ids, setIds] = useState(new Set<string>());
  const [anchor, setAnchor] = useState<string | null>(null);
  const order = useMemo(() => groups.map(groupKey), [groups]);
  const picked = groups.filter((_, i) => ids.has(order[i]));
  const all = picked.length > 0 && picked.length === groups.length;
  // Не возвращаем скрытое выделение после очистки поиска или обновления из другой вкладки.
  if (picked.length !== ids.size) setIds(new Set(order.filter(id => ids.has(id))));

  function clear() {
    setIds(new Set());
    setAnchor(null);
  }
  useEscapeLayer(picked.length > 0, () => {
    if (!useDrillStore.getState().open) clear();
  });
  function toggleAll() {
    setIds(new Set(all ? [] : order));
    setAnchor(null);
  }
  function toggle(id: string, shift: boolean) {
    setIds(applyRangeToggle(ids, order, anchor, id, shift));
    setAnchor(id);
  }
  return {ids, picked, all, clear, toggleAll, toggle};
}

export function CounterpartyDuplicates<T extends MatchRow>({
  matches: filtered, allSimilar, search, busy, onMerge, onTransfer, onMergeAll, onOpen, onMark,
}: {
  matches: Record<Kind, MatchGroup<T>[]>;
  allSimilar: MatchGroup<T>[];
  search: DirectorySearch | null;
  busy: boolean;
  onMerge: (keep: T, sources: T[]) => void;
  onTransfer: (rows: T[]) => void;
  onMergeAll: (groups: MergeSelection<T>[], kind: "similar" | "exact") => void;
  onOpen: (row: T) => void;
  onMark: (pairs: CounterpartyPair[], different: boolean) => void;
}) {
  const query = search?.query ?? "";
  // Поиск и ленивая отрисовка не должны менять ни выбор, ни состав конфликтов.
  const [choices, setChoices] = useState(new Map<string, MergeChoice>());
  const conflicts = useMemo(() => {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const group of allSimilar) for (const {id} of group.rows) {
      if (seen.has(id)) repeated.add(id);
      seen.add(id);
    }
    return new Set(allSimilar.filter(g => g.rows.some(r => repeated.has(r.id))));
  }, [allSimilar]);
  const initialKind = filtered.exact.length ? "exact"
    : filtered.similar.length || !filtered.excluded.length ? "similar" : "excluded";
  const [kind, setKind] = useState<Kind>(initialKind);
  const [previousQuery, setPreviousQuery] = useState(query);
  // Пока печатают, не оставляем человека на пустой вкладке при совпадении в соседней.
  if (previousQuery !== query) {
    setPreviousQuery(query);
    if (!filtered[kind].length && filtered[initialKind].length) setKind(initialKind);
  }
  const [choosing, setChoosing] = useState<MatchGroup<T> | null>(null);
  const groups = filtered[kind];
  const selectedOnly = kind === "similar" && choices.size > 0 && groups.some(g => choices.has(groupKey(g)));
  const mergeable = useMemo(() => {
    const result: MergeSelection<T>[] = [];
    if (kind === "excluded") return result;
    for (const group of groups) {
      if (kind === "similar" && conflicts.has(group)) continue;
      const choice = selectedOnly ? choices.get(groupKey(group)) : initialChoice(group.rows);
      if (!choice) continue;
      const {keep, sources, picked} = mergeRows(group.rows, choice);
      if (keep && sources.length && picked.some(row => row.count || row.hasPlan)) {
        result.push({keep, sources});
      }
    }
    return result;
  }, [groups, kind, conflicts, choices, selectedOnly]);
  const selection = useExclusionSelection(kind === "excluded" ? groups : []);
  const selectedCount = selection.picked.length;
  // При объединении и автоотправке не размонтируем уже открытые группы ниже первой страницы.
  const { visible, hasMore, attachSentinel } = useLazyList(groups, 20, kind + ":" + query);

  const tabs = (
    <div role="group" aria-label="Совпадения контрагентов"
      className="flex items-stretch sm:gap-4 lg:gap-6 text-sm max-sm:text-xs max-[360px]:text-[11px]">
      {([["exact", "Одинаковые"], ["similar", "Похожие"], ["excluded", "Исключения"]] as const).map(([key, label]) => (
        <button key={key} type="button" aria-pressed={kind === key} onClick={() => setKind(key)}
          className={clsx("relative flex items-center justify-center gap-2 font-medium transition-colors max-sm:flex-1 max-sm:flex-col max-sm:gap-0.5 max-sm:py-2",
            kind === key ? "text-accent after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-accent" : "text-muted hover:text-text")}>
          {label}
          <span className={clsx("tabular-nums text-xs rounded-md px-1.5 min-w-5 leading-5",
            kind === key ? "bg-accent/10" : "bg-panel2")}>{formatNum(filtered[key].length)}</span>
        </button>
      ))}
    </div>
  );

  const list = (
    <CounterpartyList view="duplicates" search={search} tabs={tabs} count={filtered.exact.length + filtered.similar.length}
      hasResults={!!(filtered.exact.length || filtered.similar.length || filtered.excluded.length)}
      detail={filtered.excluded.length > 0 && formatNum(filtered.excluded.length) + " " +
        pluralRu(filtered.excluded.length, ["исключение", "исключения", "исключений"])}
      actions={
        kind !== "excluded" && (
          <button onClick={() => onMergeAll(mergeable, kind)} disabled={busy || !mergeable.length}
            title={mergeable.length ? `Проверить объединение групп (${mergeable.length})` : "Нет доступных групп для объединения"}
            className={clsx("btn-primary text-xs px-2.5 py-1.5 max-sm:p-1.5 disabled:opacity-40 disabled:cursor-not-allowed",
              kind === "similar" && "md:min-w-48 max-md:p-1.5")}>
            <Combine className="w-4 h-4" />
            <span className={kind === "similar" ? "max-md:sr-only" : "max-sm:sr-only"}>{selectedOnly ? "Объединить выбранные" : query.trim() ? "Объединить найденные" : "Объединить все"}</span>
          </button>
        )
      }>
      {kind === "excluded" && groups.length > 0 && (
        <div className="list-head flex items-center gap-2 sm:gap-4 pl-4 sm:pl-6 pr-2 sm:pr-3 py-2 bg-panel2/50">
          <Checkbox checked={selection.all} indeterminate={selectedCount > 0 && !selection.all}
            onChange={selection.toggleAll} disabled={busy} label="Выбрать все пары"
            title={selection.all ? "Снять выделение" : query.trim() ? "Выбрать найденные пары" : "Выбрать все пары"} />
          <div className="flex-1 flex gap-4">
            <span className="flex-1">Контрагент</span>
            <span className="hidden md:block w-[34%]">Основная категория</span>
            <span className="hidden sm:block w-28 text-right">Операций</span>
          </div>
          <span className="w-28 text-center max-sm:sr-only">Действия</span>
        </div>
      )}
      {!groups.length && <SectionEmpty variant="compact">
        {kind === "excluded"
          ? query.trim() ? "По вашему запросу исключений нет." : "Здесь появятся пары, для которых вы выберете «Не объединять»."
          : query.trim() ? "По вашему запросу совпадений нет." : "В этой группе совпадений больше нет."}
      </SectionEmpty>}
      {visible.map(g => {
        const first = search && g.rows.find(search.matches);
        const rows = first && first !== g.rows[0] ? [first, ...g.rows.filter(r => r !== first)] : g.rows;
        const id = groupKey(g);
        return <MatchSection key={kind + id} search={search}
          conflict={kind === "similar" && conflicts.has(g)}
          choice={kind === "similar" ? choices.get(id) : undefined}
          onChoice={kind === "similar" ? choice => setChoices(previous => {
            const next = new Map(previous);
            if (choice.ids.size) next.set(id, choice);
            else next.delete(id);
            return next;
          }) : undefined}
          group={g} rows={rows} kind={kind} busy={busy} onOpen={onOpen} onMerge={onMerge} onTransfer={onTransfer}
          checked={selection.ids.has(id)} onToggle={shift => selection.toggle(id, shift)}
          onRestore={() => onMark([pairOf(g)], false)}
          onExclude={() => g.rows.length === 2 ? onMark([pairOf(g)], true) : setChoosing(g)} />;
      })}
      {hasMore && <div ref={attachSentinel} className="h-1" />}
      {choosing && filtered[kind].includes(choosing) && (
        <DifferentCounterparties rows={choosing.rows} onClose={() => setChoosing(null)}
          onChoose={(a, b) => { setChoosing(null); onMark([[a, b]], true); }} />
      )}
    </CounterpartyList>
  );

  return (
    <div className={clsx(selectedCount > 0 && "relative after:absolute after:top-full after:h-28 after:w-px after:pointer-events-none")}>
      {selectedCount > 0 && (
        <SelectionBar count={selectedCount} countSuffix={" " + pluralRu(selectedCount, ["пара", "пары", "пар"])}
          onClear={selection.clear}>
          <button type="button" className="btn-primary text-sm" disabled={busy}
            onClick={() => onMark(selection.picked.map(pairOf), false)}>
            <Undo2 className="size-4" /> Снять отметку
          </button>
        </SelectionBar>
      )}
      {list}
    </div>
  );
}

type MergeChoice = { ids: Set<string>; manualId: string | null };

function initialChoice(rows: MatchRow[]): MergeChoice {
  return { ids: new Set(rows.map(r => r.id)), manualId: null };
}

function mergeRows<T extends MatchRow>(rows: T[], {ids, manualId}: MergeChoice) {
  const picked = rows.filter(r => ids.has(r.id));
  const primary = manualId ?? ids.values().next().value;
  let keep = picked.find(r => r.id === primary) ?? picked[0];
  // Минимум переносов. При равенстве сохраняем первую отмеченную запись.
  if (manualId === null && picked.length > 1) {
    keep = picked.reduce((best, row) => row.count > best.count ? row : best, keep);
  }
  const sources = picked.filter(r => r !== keep);
  return {keep, picked, sources};
}

function useMergeSelection<T extends MatchRow>(rows: T[], initial: boolean, choice?: MergeChoice,
  onChoice?: (next: MergeChoice) => void) {
  const [local, setLocal] = useState(() => initialChoice(initial ? rows : []));
  const state = choice ?? local;
  const update = onChoice ?? setLocal;
  const {ids, manualId} = state;
  const {keep, picked, sources} = mergeRows(rows, state);
  const moving = sources.reduce((n, r) => n + r.count, 0);
  const allSelected = picked.length === rows.length;
  function clear() {
    update(initialChoice([]));
  }
  function toggleAll() {
    if (allSelected) clear();
    else update({ ids: new Set([...ids, ...rows.map(r => r.id)]), manualId });
  }
  function toggle(id: string, on: boolean) {
    const next = new Set(ids);
    if (on) next.add(id);
    else next.delete(id);
    update({ ids: next, manualId: !on && manualId === id ? null : manualId });
  }
  function choose(id: string) {
    update({ ids: new Set(ids).add(id), manualId: id });
  }
  return {ids, picked, keep, sources, moving, allSelected, clear, toggleAll, toggle, choose};
}

function MatchSection<T extends MatchRow>({group, rows, search, kind, busy, choice, onChoice, conflict, onOpen, onMerge, onTransfer, onExclude, onRestore, checked, onToggle}: {
  search: DirectorySearch | null;
  conflict: boolean;
  choice?: MergeChoice;
  onChoice?: (next: MergeChoice) => void;
  group: MatchGroup<T>; rows: T[]; kind: Kind; busy: boolean;
  onOpen: (row: T) => void; onMerge: (keep: T, sources: T[]) => void;
  onTransfer: (rows: T[]) => void;
  onExclude: () => void; onRestore: () => void;
  checked: boolean; onToggle: (shift: boolean) => void;
}) {
  const radio = useId();
  const excluded = kind === "excluded";
  const {ids, picked, keep, sources, moving, allSelected, clear, toggleAll, toggle, choose} = useMergeSelection(group.rows, false, choice, onChoice);
  const total = picked.reduce((sum, row) => sum + row.count, 0);
  const empty = !total && !picked.some(r => r.hasPlan);
  const actionsDisabled = busy || empty;
  const emptySelectionHint = picked.length && empty ? "У выбранных контрагентов нет операций" : undefined;
  const level = group.confidence ?? "medium";
  return (
    <section data-match-group={kind} onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || busy || !picked.length) return;
      event.stopPropagation();
      event.preventDefault();
      clear();
    }} className={excluded
      ? clsx("flex items-stretch gap-2 sm:gap-4 mx-2 sm:mx-3 my-2 pl-2 sm:pl-3 rounded-lg border",
          checked ? "bg-accent/5 border-accent/40" : "border-border")
      : "px-2 sm:px-3 py-4 space-y-3 [&+section]:border-t border-border"}>
      {excluded && <label className="flex items-center cursor-pointer">
        <Checkbox checked={checked} disabled={busy} onChange={(_, gesture) => onToggle(gesture.shift)}
          label={`Выбрать пару «${rows[0].title}» и «${rows[1].title}»`} />
      </label>}
      {kind === "similar" && <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-xs">
        <span className={clsx("inline-flex gap-1.5 items-center font-medium",
          level === "high" ? "text-income" : level === "low" ? "text-warn" : "text-accent")}>
          <span className="size-1.5 rounded-full bg-current" />{confidenceLabels[level]} уверенность
        </span>
        <span className="break-words">{group.reason}</span>
        {conflict && <span className="text-warn">Есть общие записи с другой группой. Объедините отдельно.</span>}
        {group.support && <span className="text-muted">{group.support}</span>}
      </div>}
      <div className={excluded ? "flex-1 min-w-0" : "rounded-lg border border-border overflow-hidden"}>
        {!excluded && <div className="head-type flex items-center gap-2 sm:gap-4 px-3 py-2 bg-panel2/50">
          <div className="flex flex-1 items-center gap-2.5">
            <Checkbox checked={allSelected} indeterminate={picked.length > 0 && !allSelected}
              onChange={toggleAll} disabled={busy} label="Выбрать всех контрагентов в группе"
              title={allSelected ? "Снять выделение" : "Выбрать все"} />
            Контрагент
          </div>
          <span className="hidden md:block w-[34%]">Основная категория</span>
          <span className="hidden sm:block text-right w-32">Операции</span>
          <span className="w-16 text-center">Оставить</span>
        </div>}
        {rows.map(row => (
          <div key={row.id} className={clsx("flex items-center sm:gap-4 py-2 text-sm border-t max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] first:border-0 border-border/60",
            !excluded && "px-3",
            ids.has(row.id) ? "bg-accent/5" : "hover:bg-panel2/40")}>
            <div className="flex flex-1 min-w-0 items-center gap-2 max-sm:flex-wrap max-sm:gap-y-1">
              <label className="flex items-center gap-2.5 min-w-0">
                {!excluded && <Checkbox checked={ids.has(row.id)} disabled={busy}
                  onChange={on => toggle(row.id, on)} label={`Объединить «${row.title}»`} />}
                <span className="break-words min-w-0"><SearchName title={row.title} query={search?.query} hint={search?.hits.get(row)}/></span>
              </label>
              {row.hasPlan && <CounterpartyPlanLink row={row} disabled={busy} />}
            </div>
            <span className="hidden md:block w-[34%] min-w-0 text-muted"><MainCategory name={row.category} /></span>
            <button disabled={!row.count} onClick={() => onOpen(row)}
              title={row.count ? "Показать операции контрагента" : "У контрагента нет операций"} aria-label={`Операции «${row.title}»: ${formatNum(row.count)} ${pluralOps(row.count)}`}
              className={clsx("text-xs tabular-nums text-accent disabled:text-muted text-right shrink-0 enabled:hover:underline",
                excluded ? "sm:w-28 min-[420px]:max-sm:pl-2 max-[420px]:col-start-1 max-[420px]:row-start-2 max-[420px]:text-left"
                  : "sm:w-32 max-sm:col-start-1 max-sm:row-start-2 max-sm:text-left max-sm:pl-[26px]")}>
              {formatNum(row.count)} <span className={excluded ? "sm:hidden" : undefined}>{pluralOps(row.count)}</span>
            </button>
            {!excluded && <label className="flex justify-center w-16 cursor-pointer py-1 max-sm:col-start-2 max-sm:row-start-1 max-sm:row-span-2">
              <input type="radio" name={radio} checked={keep === row} disabled={busy}
                className="size-4 accent-accent" aria-label={`Оставить «${row.title}»`} onChange={() => choose(row.id)} />
            </label>}
          </div>
        ))}
      </div>
      {excluded ? <div className="w-10 sm:w-28 shrink-0 flex items-center justify-center border-l border-border/60">
        <button type="button" disabled={busy} onClick={onRestore} className="btn-icon"
          aria-label="Снять отметку" title="Снять отметку и вернуть пару в список возможных дублей">
          <Undo2 className="size-4" />
        </button>
      </div> : <div className="flex items-center justify-between gap-3 max-lg:flex-col">
        <div className="flex items-center gap-4 text-sm tabular-nums max-sm:gap-2 max-sm:text-xs" aria-live="polite">
            <span>Выбрано: <strong>{formatNum(picked.length)}</strong> из {formatNum(rows.length)}</span>
            <span className="text-muted border-l border-border pl-4 max-sm:pl-2">{formatNum(total)} {pluralOps(total)}</span>
        </div>
        <div className="flex gap-2 max-md:w-full max-md:max-w-md max-md:grid max-md:grid-cols-2">
          <CounterpartySelectionActions
            merge={{
              onClick: () => onMerge(keep, sources),
              disabled: actionsDisabled || !sources.length,
              title: emptySelectionHint ?? (sources.length ? `Оставить «${keep.title}». Операций к переносу: ${formatNum(moving)}. Остальные отмеченные записи будут удалены.` : "Выберите хотя бы две записи"),
            }}
            transfer={{
              onClick: () => onTransfer(picked),
              disabled: actionsDisabled,
              title: emptySelectionHint ?? (picked.length ? "Перенести все операции отмеченных записей к другому контрагенту, включая операции из строки «Оставить»" : "Отметьте записи для переноса"),
            }}
          />
          <button type="button" disabled={busy} onClick={onExclude}
            title={rows.length === 2 ? "Больше не предлагать объединить эту пару" : "Выбрать пару, которую больше не нужно предлагать для объединения"}
            aria-label="Не объединять — это разные контрагенты"
            className={clsx("btn-ghost max-md:col-span-2 disabled:opacity-40", selectionButton)}>
            <Unlink className="size-4" /> Не объединять
          </button>
        </div>
      </div>}
    </section>
  );
}

function DifferentCounterparties({ rows, onChoose, onClose }: {
  rows: MatchRow[];
  onChoose: (a: string, b: string) => void;
  onClose: () => void;
}) {
  const [ids, setIds] = useState<string[]>([]);
  return (
    <Modal onClose={onClose} width="xl">
      <ModalHeader icon={Unlink} title={rows.length === 2 ? "Больше не предлагать объединить эту пару" : "Выбрать пару, которую больше не нужно предлагать для объединения"}
        subtitle="Выберите две записи. Мы больше не предложим объединить эту пару. Остальные совпадения сохраним." />
      <ModalBody gap={0}>
        {rows.map(row => (
          <label key={row.id} className="flex items-center gap-2 py-2 border-b border-border text-sm last:border-0">
            <Checkbox label={row.title} checked={ids.includes(row.id)}
              disabled={ids.length === 2 && !ids.includes(row.id)}
              onChange={on => setIds(on ? [...ids, row.id] : ids.filter(id => id !== row.id))} />
            <span className="flex-1 min-w-0 break-words">{row.title}</span>
            <span className="tabular-nums text-muted">{formatNum(row.count)} {pluralOps(row.count)}</span>
          </label>
        ))}
      </ModalBody>
      <ModalFooter>
        <button className="btn-ghost text-sm" onClick={onClose}>Отмена</button>
        <button className="btn-primary text-sm disabled:opacity-40" disabled={ids.length !== 2}
          onClick={() => onChoose(ids[0], ids[1])}>Не предлагать объединение</button>
      </ModalFooter>
    </Modal>
  );
}

export function CounterpartyMergeModal<T extends MatchRow>({ rows, similar, onClose, onMerge }: {
  rows: T[];
  similar: boolean;
  onClose: () => void;
  onMerge: (keep: T, sources: T[]) => void;
}) {
  const {ids, picked, keep, sources, moving, allSelected, toggleAll, toggle, choose} = useMergeSelection(rows, !similar);
  const hasOperations = picked.some(r => r.count > 0 || r.hasPlan);

  return (
    <Modal onClose={onClose} width="xl">
      <ModalHeader icon={Combine} title="Объединение контрагентов"
        subtitle="Отметьте записи и выберите, какую оставить в справочнике." />
      <ModalBody gap={0}>
        <div className="sticky top-0 z-10 bg-panel">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <button type="button" onClick={toggleAll} className="text-accent hover:underline py-1">
              {allSelected ? "Снять выделение" : "Выбрать все"}
            </button>
            <span className="text-muted tabular-nums" aria-live="polite">
              Выбрано {formatNum(picked.length)} из {formatNum(rows.length)}
            </span>
          </div>
          <div className="list-head flex gap-2 py-2">
            <span className="flex-1">Контрагент</span><span>Операций</span><span className="w-20 text-center">Оставить</span>
          </div>
        </div>
        {rows.map(row => (
          <div key={row.id} className="flex items-center gap-2 py-2 border-t border-border text-sm">
            <div className="flex flex-1 min-w-0 items-center gap-2 max-sm:flex-wrap max-sm:gap-y-1">
              <label className="min-w-0 flex gap-2 items-center cursor-pointer">
                <Checkbox checked={ids.has(row.id)} label={`Объединить «${row.title}»`}
                  onChange={on => toggle(row.id, on)} />
                <span className="min-w-0 break-words">{row.title}</span>
              </label>
              {row.hasPlan && <CounterpartyPlanLink row={row} />}
            </div>
            <span className="tabular-nums text-muted">{formatNum(row.count)}</span>
            <label className="flex justify-center w-20 cursor-pointer py-1">
              <input type="radio" name="keep-merchant" className="w-4 h-4 accent-accent"
                aria-label={`Оставить «${row.title}»`} checked={keep === row}
                onChange={() => choose(row.id)} />
            </label>
          </div>
        ))}
      </ModalBody>
      <ModalFooter className="flex-wrap">
        <p className="basis-full text-sm text-muted min-w-0 tabular-nums" aria-live="polite">
          <span className="flex sm:gap-2 max-sm:flex-col">
            <span className="truncate" title={keep?.title}>
              {sources.length && !hasOperations ? "У выбранных контрагентов нет операций." : sources.length ? <>Останется <strong className="text-text">«{keep.title}»</strong>.</> : "Выберите хотя бы две записи."}
            </span>
          </span>
          <span className="flex sm:gap-1 max-sm:flex-col">
            <span>Операций к переносу: {formatNum(moving)}</span>
            <span className="max-sm:hidden">·</span>
            <span>Записей к удалению: {formatNum(sources.length)}</span>
          </span>
        </p>
        <button className="btn-ghost text-sm" onClick={onClose}>Отмена</button>
        <button className="btn-primary text-sm disabled:opacity-40" disabled={!sources.length || !hasOperations}
          onClick={() => onMerge(keep, sources)}>
          <span className="grid tabular-nums">
            <span aria-hidden="true" data-label={`Объединить (${formatNum(rows.length)})`}
              className="invisible col-start-1 row-start-1 before:content-[attr(data-label)]" />
            <span className="col-start-1 row-start-1">Объединить{picked.length > 1 && ` (${formatNum(picked.length)})`}</span>
          </span>
        </button>
      </ModalFooter>
    </Modal>
  );
}
