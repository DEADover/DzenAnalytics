import { useState } from "react";
import { CalendarClock, ChevronRight, LockKeyhole, Trash2, Undo2 } from "lucide-react";
import clsx from "clsx";
import { useEscapeLayer } from "../lib/escapeStack";
import { PLAN_REASON } from "../lib/unusedCounterparties";
import { applyRangeToggle } from "../lib/rangeSelection";
import { DirectoryRows } from "./DirectoryRows";
import { CounterpartyPlans } from "./CounterpartyPlans";
import { Badge } from "./Badge";
import { Checkbox } from "./Checkbox";
import { CounterpartyList } from "./CounterpartyList";
import { SelectionBar } from "./SelectionBar";
import { SectionEmpty } from "./SectionEmpty";

interface Entry {
  id: string;
  title: string;
  count: number;
  hasPlan: boolean;
  reason?: string;
  isDeleted: boolean;
}

export function CounterpartyUnused({ rows, searching, busy, onDelete, onRestore }: {
  rows: Entry[];
  searching: boolean;
  busy: boolean;
  onDelete: (cleanup: Record<string, string>) => void;
  onRestore: (id: string) => void;
}) {
  const [ids, setIds] = useState(new Set<string>());
  const [planRow, setPlanRow] = useState<Entry | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const free = rows.filter(r => !r.reason);
  const picked = free.filter(r => ids.has(r.id));
  const all = picked.length > 0 && picked.length === free.length;

  function clearSelection() {
    setIds(new Set());
    setAnchor(null);
  }
  useEscapeLayer(picked.length > 0 && !planRow, clearSelection);

  function remove(targets: Entry[]) {
    if (busy || !targets.length || targets.some(row => row.reason)) return;
    onDelete(Object.fromEntries(targets.map(r => [r.id, r.title])));
    const removed = new Set(targets.map(r => r.id));
    setIds(new Set(picked.filter(r => !removed.has(r.id)).map(r => r.id)));
    setAnchor(null);
  }

  function toggleAll() {
    setAnchor(null);
    setIds(new Set(all ? [] : free.map(r => r.id)));
  }

  return (
    <div role="region" aria-label="Контрагенты без операций"
      className={clsx(picked.length > 0 && "relative after:absolute after:top-full after:h-28 after:w-px after:pointer-events-none")}>
      {picked.length > 0 && (
        <SelectionBar count={picked.length} onClear={clearSelection}>
          <button type="button" className="btn-danger text-sm" disabled={busy}
            onClick={() => remove(picked)}>
            <Trash2 className="size-4" /> Удалить
          </button>
        </SelectionBar>
      )}
      <CounterpartyList view="unused" count={rows.length}>
        <div role="table" aria-label="Контрагенты без операций" style={{ fontSize: "var(--tbl-font)" }}>
          <div role="row" className="list-head sticky sticky-under-toolbar z-10 bg-panel flex items-center gap-3 px-3 py-2 max-sm:gap-1 max-sm:px-1.5">
            <div role="columnheader" className="flex items-center flex-1 min-w-0 gap-3 max-sm:gap-1">
              <span className="w-6 shrink-0 flex justify-center">
                <Checkbox checked={all} indeterminate={picked.length > 0 && !all}
                  disabled={!free.length || busy} onChange={toggleAll} label="Выделить все доступные"
                  title={all ? "Снять выделение" : searching ? "Выбрать найденные" : "Выбрать все"} />
              </span>
              Контрагент
            </div>
            <span role="columnheader" className="w-28 max-sm:w-20 max-[380px]:w-7 shrink-0 text-center">
              <span className="max-[380px]:sr-only">Действия</span>
            </span>
          </div>
          {!rows.length && <SectionEmpty variant="compact">
            {searching ? "По вашему запросу ничего не найдено." : "У всех контрагентов есть операции."}
          </SectionEmpty>}
          <DirectoryRows items={rows}>
            {row => {
              const checked = !row.reason && ids.has(row.id);
              const Row = row.reason ? "div" : "label";
              return (
                <div key={row.id} role="row" className={clsx("flex items-center px-3 max-sm:px-1.5 gap-3 max-sm:gap-1", checked ? "bg-accent/5" : "hover:bg-panel2/40")}>
                  <div role="cell" className="min-w-0 flex-1 h-full">
                    <Row className={clsx("flex items-center h-full gap-3 max-sm:gap-1", !row.reason && "cursor-pointer")}>
                      <span className="w-6 shrink-0 flex justify-center">
                        <Checkbox checked={checked} disabled={!!row.reason || busy}
                          label={`Выбрать ${row.title}`} title={row.reason}
                          onChange={(_, gesture) => {
                            setIds(applyRangeToggle(ids, free.map(r => r.id), anchor, row.id, gesture.shift));
                            setAnchor(row.id);
                          }} />
                      </span>
                      <span className="min-w-0 flex-1 flex items-center justify-between gap-2 max-sm:flex-col max-sm:items-start max-sm:gap-0">
                        <span className="max-w-full truncate max-sm:leading-5" title={row.title}>{row.title}</span>
                        {row.reason && (
                          <span className={clsx("flex items-center gap-2 text-muted text-xs min-w-0 max-w-full sm:max-w-[55%]",
                            row.hasPlan && row.reason !== PLAN_REASON && "max-[450px]:gap-1 max-[450px]:text-[11px] max-[450px]:[&_svg]:hidden")}>
                            {row.hasPlan && (
                              <button type="button" className="shrink-0 rounded-full hover:bg-accent/10 disabled:opacity-50"
                                aria-label={`Открыть план контрагента «${row.title}»`} disabled={busy}
                                title="Открыть и изменить план. Пока контрагент указан в плане, удалить его здесь нельзя"
                                onClick={() => setPlanRow(row)}>
                                <Badge icon={CalendarClock} tone="accent" className={clsx("max-sm:py-0",
                                  row.reason !== PLAN_REASON && "max-[450px]:px-1 max-[450px]:text-[11px]")}>
                                  Есть план<ChevronRight className="w-3 h-3" />
                                </Badge>
                              </button>
                            )}
                            {row.reason !== PLAN_REASON && (
                              <span className="flex items-center gap-1.5 min-w-0" title={row.reason}>
                                {!row.isDeleted && <LockKeyhole className="w-3.5 h-3.5 shrink-0" />}
                                <span className="truncate">{row.reason}</span>
                              </span>
                            )}
                          </span>
                        )}
                      </span>
                    </Row>
                  </div>
                  <div role="cell" className="flex justify-center w-28 max-sm:w-20 max-[380px]:w-7 shrink-0">
                    {row.isDeleted ? <button type="button" disabled={busy} className="btn-icon"
                      aria-label="Отменить удаление" title="Отменить удаление" onClick={() => onRestore(row.id)}>
                      <Undo2 className="size-4" />
                    </button> : <button type="button" className="btn-icon-danger" disabled={busy || !!row.reason}
                      title={row.reason ?? "Удалить"} aria-label={`Удалить «${row.title}»`}
                      onClick={() => remove([row])}>
                      <Trash2 className="size-4" />
                    </button>}
                  </div>
                </div>
              );
            }}
          </DirectoryRows>
        </div>
      </CounterpartyList>
      {planRow && <CounterpartyPlans merchantId={planRow.id} title={planRow.title} onClose={() => setPlanRow(null)} />}
    </div>
  );
}
