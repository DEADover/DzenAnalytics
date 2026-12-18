import clsx from "clsx";
import { MainCategory } from "./CounterpartyColumns";
import { useId, useMemo, useState } from "react";
import { ArrowRightLeft, Combine, Undo2, Unlink } from "lucide-react";
import { formatNum } from "../lib/format";
import { pluralOps } from "../lib/plural";
import { directorySearch } from "../lib/counterpartyDetails";
import { confidenceLabels, type MatchGroup, type MatchRow } from "../lib/counterpartyMatches";
import { Checkbox } from "./Checkbox";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { Segmented } from "./Segmented";
import { useLazyList } from "../hooks/useLazyList";

type Kind = "exact" | "similar" | "excluded";

export function CounterpartyDuplicates<T extends MatchRow>({
  matches, query, busy, onMerge, onTransfer, onMergeAll, onOpen, onMark,
}: {
  matches: Record<Kind, MatchGroup<T>[]>;
  query: string;
  busy: boolean;
  onMerge: (keep: T, sources: T[]) => void;
  onTransfer: (rows: T[]) => void;
  onMergeAll: (groups: MatchGroup<T>[]) => void;
  onOpen: (row: T) => void;
  onMark: (a: string, b: string, different: boolean) => void;
}) {
  const match = useMemo(() => directorySearch(query), [query]);
  const filtered = useMemo(() => {
    const filter = (g: MatchGroup<T>) => g.rows.some(match);
    return {
      exact: matches.exact.filter(filter), similar: matches.similar.filter(filter),
      excluded: matches.excluded.filter(filter),
    };
  }, [matches, match]);
  const mergeable = filtered.exact.filter(group => group.total > 0);
  const [kind, setKind] = useState<Kind>(() => filtered.exact.length ? "exact"
    : filtered.similar.length || !filtered.excluded.length ? "similar" : "excluded");
  const [choosing, setChoosing] = useState<MatchGroup<T> | null>(null);
  const similar = kind === "similar";
  const groups = filtered[kind];
  // При объединении и автоотправке не размонтируем уже открытые группы ниже первой страницы.
  const { visible, hasMore, attachSentinel } = useLazyList(groups, 20, kind + ":" + query);

  return (
    <div className="border border-border rounded-lg overflow-clip">
      <div className="flex flex-wrap gap-2 items-center justify-between px-3 pt-3 pb-2">
        <Segmented<Kind>
          size="sm" label="Совпадения контрагентов" value={kind} onChange={setKind}
          options={[
            { value: "exact", label: "Одинаковые", count: filtered.exact.length },
            { value: "similar", label: "Похожие", count: filtered.similar.length },
            { value: "excluded", label: "Исключения", count: filtered.excluded.length },
          ]}
        />
        {kind === "exact" && (
          <button onClick={() => onMergeAll(mergeable)} disabled={busy || !mergeable.length}
            title={mergeable.length ? "Объединить одинаковые записи в группах с операциями" : "Нет групп с операциями для объединения"}
            className="btn-primary text-sm disabled:opacity-40 disabled:cursor-not-allowed">
            <Combine className="w-4 h-4" />
            {query.trim() ? "Объединить найденные" : "Объединить все"}
          </button>
        )}
      </div>
      <p className="px-3 pb-3 text-xs text-muted">
        {kind === "excluded"
          ? groups.length ? "Мы не предлагаем объединять эти пары. Чтобы вернуть пару в подсказки, снимите отметку."
            : query.trim() ? "По вашему запросу исключений нет." : "Здесь появятся пары, для которых вы выберете «Не объединять»."
          : !groups.length
          ? query.trim() ? "По вашему запросу совпадений нет." : "В этой группе совпадений больше нет."
          : similar
            ? "Отметьте записи и выберите, какую оставить. Если ни одна не подходит, нажмите «Перенести к другому». После переноса исходные записи будут удалены."
            : "Отметьте записи и выберите, какую оставить. При массовом объединении в каждой группе останется запись с наибольшим числом операций. Группы без операций пропустим."}
      </p>
      {visible.map(g => {
        const first = g.rows.find(match);
        const rows = first && first !== g.rows[0] ? [first, ...g.rows.filter(r => r !== first)] : g.rows;
        return <MatchSection key={kind + JSON.stringify(g.rows.map(r => r.id).sort())}
          group={g} rows={rows} kind={kind} busy={busy} onOpen={onOpen} onMerge={onMerge} onTransfer={onTransfer}
          onRestore={() => onMark(g.rows[0].id, g.rows[1].id, false)}
          onExclude={() => g.rows.length === 2 ? onMark(g.rows[0].id, g.rows[1].id, true) : setChoosing(g)} />;
      })}
      {hasMore && <div ref={attachSentinel} className="h-1" />}
      {choosing && matches[kind].includes(choosing) && (
        <DifferentCounterparties rows={choosing.rows} onClose={() => setChoosing(null)}
          onChoose={(a, b) => { setChoosing(null); onMark(a, b, true); }} />
      )}
    </div>
  );
}

function useMergeSelection<T extends MatchRow>(rows: T[], initial: boolean) {
  const [ids, setIds] = useState(() => new Set(initial ? rows.map(r => r.id) : []));
  const [primary, setPrimary] = useState(rows[0].id);
  const picked = rows.filter(r => ids.has(r.id));
  const keep = picked.find(r => r.id === primary) ?? picked[0];
  const sources = picked.filter(r => r !== keep);
  const moving = sources.reduce((n, r) => n + r.count, 0);
  const allSelected = picked.length === rows.length;
  function toggleAll() {
    setIds(new Set(allSelected ? [] : rows.map(r => r.id)));
    setPrimary(allSelected ? "" : keep?.id ?? rows[0].id);
  }
  function toggle(id: string, on: boolean) {
    const next = new Set(ids);
    if (on) next.add(id);
    else next.delete(id);
    setIds(next);
    if (!next.has(primary)) setPrimary(next.values().next().value ?? "");
  }
  function choose(id: string) {
    setPrimary(id);
    setIds(new Set(ids).add(id));
  }
  return {ids, picked, keep, sources, moving, allSelected, toggleAll, toggle, choose};
}

function MatchSection<T extends MatchRow>({group, rows, kind, busy, onOpen, onMerge, onTransfer, onExclude, onRestore}: {
  group: MatchGroup<T>; rows: T[]; kind: Kind; busy: boolean;
  onOpen: (row: T) => void; onMerge: (keep: T, sources: T[]) => void;
  onTransfer: (rows: T[]) => void;
  onExclude: () => void; onRestore: () => void;
}) {
  const radio = useId();
  const excluded = kind === "excluded";
  const {ids, picked, keep, sources, moving, allSelected, toggleAll, toggle, choose} = useMergeSelection(group.rows, false);
  const total = picked.reduce((sum, row) => sum + row.count, 0);
  const actionsDisabled = busy || total === 0;
  const emptySelectionHint = picked.length && !total ? "У выбранных контрагентов нет операций" : undefined;
  const level = group.confidence ?? "medium";
  return (
    <section data-match-group={kind} className="border-t border-border px-3 sm:px-4 py-3 space-y-2">
      {!excluded && <div className="flex items-center flex-wrap gap-x-3 gap-y-1 text-xs">
        {kind === "similar" && <span className={clsx("inline-flex gap-1.5 items-center font-medium",
          level === "high" ? "text-income" : level === "low" ? "text-warn" : "text-accent")}>
          <span className="size-1.5 rounded-full bg-current" />{confidenceLabels[level]} уверенность
        </span>}
        <span className="break-words">{group.reason}</span>
        {group.support && <span className="text-muted">{group.support}</span>}
      </div>}
      <div className="rounded-lg border border-border/80 overflow-hidden">
        {!excluded && <div className="flex items-center gap-2 sm:gap-4 px-2.5 py-1.5 text-xs text-muted bg-panel2/50">
          <button type="button" className="flex-1 text-left text-accent hover:underline disabled:opacity-50" onClick={toggleAll} disabled={busy}>
            {allSelected ? "Снять выделение" : "Выбрать все"}
          </button>
          <span className="hidden md:block w-[26%]">Основная категория</span>
          <span className="hidden sm:block text-right w-32">Операции</span>
          <span className="w-16 text-center">Оставить</span>
        </div>}
        {rows.map(row => (
          <div key={row.id} className={clsx("flex items-center gap-2 sm:gap-4 px-2.5 py-1.5 text-sm border-t first:border-0 border-border/60",
            ids.has(row.id) ? "bg-accent/5" : "hover:bg-panel2/40")}>
            <label className="flex items-center gap-2.5 flex-1 min-w-0">
              {!excluded && <Checkbox checked={ids.has(row.id)} disabled={busy}
                onChange={on => toggle(row.id, on)} label={`Объединить «${row.title}»`} />}
              <span className="break-words min-w-0">{row.title}</span>
            </label>
            <span className="hidden md:block w-[26%] min-w-0 text-muted"><MainCategory name={row.category} /></span>
            <button disabled={!row.count} onClick={() => onOpen(row)}
              title={row.count ? "Показать операции контрагента" : "У контрагента нет операций"} aria-label={`Операции «${row.title}»: ${formatNum(row.count)} ${pluralOps(row.count)}`}
              className="text-xs tabular-nums disabled:text-muted sm:w-32 text-right shrink-0 enabled:hover:underline">
              {formatNum(row.count)} {pluralOps(row.count)}
            </button>
            {!excluded && <label className="flex justify-center w-16 cursor-pointer py-1">
              <input type="radio" name={radio} checked={keep === row} disabled={busy}
                className="size-4 accent-accent" aria-label={`Оставить «${row.title}»`} onChange={() => choose(row.id)} />
            </label>}
          </div>
        ))}
      </div>
      {excluded ? <button disabled={busy} onClick={onRestore} className="btn-ghost text-xs">
        <Undo2 className="size-4" /> Снять отметку
      </button> : <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="flex flex-1 min-w-0 max-md:basis-full items-center gap-2 text-xs text-muted tabular-nums" aria-live="polite">
          <span className="shrink-0">Выбрано {picked.length} из {rows.length}</span>
          <span className="truncate">· {formatNum(total)} {pluralOps(total)}</span>
        </div>
        <button disabled={busy} onClick={onExclude} title={rows.length === 2 ? "Больше не предлагать объединить эту пару" : "Выбрать пару, которую больше не нужно предлагать для объединения"} aria-label="Не объединять — это разные контрагенты"
          className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-accent py-1.5 max-sm:basis-full">
          <Unlink className="size-3.5" /> Не объединять
        </button>
        <button type="button" disabled={actionsDisabled} onClick={() => onTransfer(picked)}
          title={emptySelectionHint ?? (picked.length ? "Перенести все операции отмеченных записей к другому контрагенту, включая операции из строки «Оставить»" : "Отметьте записи для переноса")}
          className="btn-ghost text-xs max-sm:flex-1 max-sm:px-1 disabled:opacity-50">
          <ArrowRightLeft className="size-3.5 max-sm:hidden" /> Перенести к другому
        </button>
        <button disabled={actionsDisabled || !sources.length} onClick={() => onMerge(keep, sources)}
          title={emptySelectionHint ?? (sources.length ? `Оставить «${keep.title}». Операций к переносу: ${formatNum(moving)}. Остальные отмеченные записи будут удалены.` : "Выберите хотя бы две записи")}
          className="btn-primary text-xs sm:min-w-40 max-sm:px-2 max-sm:min-w-32 disabled:opacity-50 disabled:cursor-not-allowed">
          <Combine className="size-3.5" />
          <span className="relative tabular-nums">
            <span aria-hidden="true" data-label={`Объединить (${rows.length})`}
              className="invisible whitespace-nowrap before:content-[attr(data-label)]" />
            <span className="absolute inset-0 whitespace-nowrap text-center">Объединить{picked.length > 1 && ` (${picked.length})`}</span>
          </span>
        </button>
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
  const hasOperations = picked.some(r => r.count > 0);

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
            <label className="flex-1 min-w-0 flex gap-2 items-center cursor-pointer">
              <Checkbox checked={ids.has(row.id)} label={`Объединить «${row.title}»`}
                onChange={on => toggle(row.id, on)} />
              <span className="min-w-0 break-words">{row.title}</span>
            </label>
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
