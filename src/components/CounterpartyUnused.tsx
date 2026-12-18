import { useRef, useState } from "react";
import { CalendarClock, ChevronRight, LockKeyhole, Trash2, Undo2 } from "lucide-react";
import clsx from "clsx";
import { PLAN_REASON } from "../lib/unusedCounterparties";
import { formatNum } from "../lib/format";
import { applyRangeToggle } from "../lib/rangeSelection";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { DeletionTitle, DeletionTable } from "./CounterpartyChangeReview";
import { Popover } from "./Popover";
import { DirectoryRows } from "./DirectoryRows";
import { CounterpartyPlans } from "./CounterpartyPlans";
import { Badge } from "./Badge";
import { Checkbox } from "./Checkbox";
import { CounterpartyList } from "./CounterpartyList";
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
  const mode = useZenmoneyStore(s => s.pushMode);
  const [ids, setIds] = useState(new Set<string>());
  const [planRow, setPlanRow] = useState<Entry | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [review, setReview] = useState<{rows: Entry[]; mode: typeof mode} | null>(null);
  const free = rows.filter(r => !r.reason);
  const picked = free.filter(r => ids.has(r.id));
  const all = picked.length > 0 && picked.length === free.length;
  const remove = useRef<HTMLButtonElement>(null);
  const confirming = review?.rows === rows && review.mode === mode;
  function cancel() {
    setReview(null);
    remove.current?.focus({preventScroll: true});
  }

  function toggleAll() {
    setAnchor(null);
    setIds(new Set(all ? [] : free.map(r => r.id)));
  }

  return (
    <div role="region" aria-label="Контрагенты без операций">
      <CounterpartyList view="unused" count={rows.length}
        detail={!rows.length ? undefined : picked.length ? `Выбрано ${formatNum(picked.length)} из ${formatNum(free.length)}`
          : free.length ? `Можно удалить ${formatNum(free.length)} из ${formatNum(rows.length)}`
          : "Нет доступных для удаления записей"}>
        <div className="sticky sticky-under-toolbar z-10 bg-panel border-b border-border flex items-center justify-between gap-2 px-3 max-sm:px-1.5 py-1 min-h-[calc(var(--tbl-font)+1.4375rem)]">
          <div className="flex items-center gap-3 max-sm:gap-1 text-xs">
            <span className="w-6 flex justify-center">
              <Checkbox checked={all} indeterminate={picked.length > 0 && !all}
                disabled={!free.length || busy || confirming} onChange={toggleAll} label="Выделить все доступные" />
            </span>
            <button type="button" onClick={toggleAll} disabled={!free.length || busy || confirming}
              className="font-medium sm:min-w-32 text-left text-accent enabled:hover:underline disabled:text-muted">
              {all ? "Снять выделение" : searching ? "Выбрать найденные" : "Выбрать все"}
            </button>
          </div>
          <button type="button" ref={remove} aria-expanded={confirming}
            className={clsx("text-xs py-1 px-2 disabled:cursor-not-allowed",
              picked.length ? "btn-danger" : "btn-ghost text-muted")}
            disabled={busy || !picked.length} onClick={() => setReview(confirming ? null : {rows, mode})}>
            <Trash2 className="w-3.5 h-3.5 max-[380px]:hidden" />
            <span>Удалить<span className="max-sm:sr-only"> выбранные</span></span>
          </button>
          <Popover open={confirming} anchorRef={remove} onClose={cancel} align="right" initialFocus="button" fitResizableContent
            className="card w-[min(26rem,calc(100vw-16px))] overflow-y-auto overscroll-contain text-sm">
            <div role="region" aria-label="Подтверждение удаления">
              <div className="space-y-3 p-4 max-sm:p-3">
                <div className="flex items-center gap-2.5 font-semibold text-base">
                  <span className="grid size-8 shrink-0 place-items-center rounded-full bg-expense/10 text-expense">
                    <Trash2 aria-hidden className="size-4" />
                  </span>
                  <DeletionTitle count={picked.length} />
                </div>
                <DeletionTable rows={picked} />
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-border bg-panel2/40 px-4 py-3 max-sm:px-3">
                <button className="btn-ghost text-sm max-sm:text-xs max-sm:px-2" onClick={cancel}>Отмена</button>
                <button className="btn-danger text-sm max-sm:text-xs max-sm:px-2" disabled={busy || !picked.length || !confirming}
                  onClick={() => {
                    setReview(null);
                    onDelete(Object.fromEntries(picked.map(r => [r.id, r.title])));
                    setIds(new Set());
                    setAnchor(null);
                  }}>Удалить</button>
              </div>
            </div>
          </Popover>
        </div>
        {!rows.length && <SectionEmpty variant="compact">
          {searching ? "По вашему запросу ничего не найдено." : "У всех контрагентов есть операции."}
        </SectionEmpty>}
        <DirectoryRows items={rows}>
          {row => {
            const checked = !row.reason && ids.has(row.id);
            const Row = row.reason ? "div" : "label";
            return (
              <div key={row.id} style={{ fontSize: "var(--tbl-font)" }} className={clsx("flex items-center px-3 max-sm:px-1.5 gap-2", checked ? "bg-accent/5" : "hover:bg-panel2/40")}>
                <Row className={clsx("min-w-0 flex-1 flex items-center h-full gap-3 max-sm:gap-1", !row.reason && "cursor-pointer")}>
                  <span className="w-6 shrink-0 flex justify-center">
                    <Checkbox checked={checked} disabled={!!row.reason || busy || confirming}
                      label={`Выбрать ${row.title}`} title={row.reason}
                      onChange={(_, gesture) => {
                        setIds(applyRangeToggle(ids, free.map(r => r.id), anchor, row.id, gesture.shift));
                        setAnchor(row.id);
                      }} />
                  </span>
                  <span className="min-w-0 flex-1 flex items-center justify-between gap-2 max-sm:flex-col max-sm:items-start max-sm:gap-0">
                    <span className="max-w-full truncate max-sm:leading-5" title={row.title}>{row.title}</span>
                    {row.reason && (
                      <span className="flex items-center gap-2 text-muted text-xs min-w-0 max-w-full sm:max-w-[55%]">
                        {row.hasPlan && (
                          <button type="button" className="shrink-0 rounded-full hover:bg-accent/10 disabled:opacity-50"
                            aria-label={`Открыть план контрагента «${row.title}»`} disabled={busy || confirming}
                            title="Открыть и изменить план. Пока контрагент указан в плане, удалить его здесь нельзя"
                            onClick={() => setPlanRow(row)}>
                            <Badge icon={CalendarClock} tone="accent" className="max-sm:py-0">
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
                {row.isDeleted && <button disabled={busy || confirming} className="btn-icon"
                  aria-label="Отменить удаление" title="Отменить удаление" onClick={() => onRestore(row.id)}>
                  <Undo2 className="w-4 h-4" />
                </button>}
              </div>
            );
          }}
        </DirectoryRows>
      </CounterpartyList>
      {planRow && <CounterpartyPlans merchantId={planRow.id} title={planRow.title} onClose={() => setPlanRow(null)} />}
    </div>
  );
}
