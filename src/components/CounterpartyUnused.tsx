import { useRef, useState } from "react";
import { CalendarClock, ChevronRight, LockKeyhole, Trash2, Undo2 } from "lucide-react";
import clsx from "clsx";
import { PLAN_REASON } from "../lib/unusedCounterparties";
import { formatNum } from "../lib/format";
import { applyRangeToggle } from "../lib/rangeSelection";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { useDisplayStore } from "../store/useDisplayStore";
import { undoNotice } from "../lib/undoTimer";
import { Popover } from "./Popover";
import { DirectoryRows } from "./DirectoryRows";
import { CounterpartyPlans } from "./CounterpartyPlans";
import { Badge } from "./Badge";
import { Checkbox } from "./Checkbox";
import { SectionEmpty } from "./SectionEmpty";

interface Entry {
  id: string;
  title: string;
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
  const undoSeconds = useDisplayStore(s => s.undoSeconds);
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
  const delivery = {
    auto: "Изменения отправятся в Дзен-мани автоматически.",
    "on-sync": "Изменения отправятся при следующей синхронизации.",
    manual: "Удаление вступит в силу после ручной отправки в Дзен-мани.",
    off: "Отправка выключена. Изменения останутся на этом устройстве.",
  }[mode];

  if (!rows.length) return (
    <SectionEmpty variant="inline">
      {searching ? "По вашему запросу ничего не найдено." : "У всех контрагентов есть операции."}
    </SectionEmpty>
  );

  function toggleAll() {
    setAnchor(null);
    setIds(new Set(all ? [] : free.map(r => r.id)));
  }

  return (
    <div role="region" aria-label="Контрагенты без операций" className="border border-border rounded-lg overflow-clip">
      <div className="sticky sticky-under-toolbar z-10 bg-panel border-b border-border">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
          <div className="flex flex-1 items-center gap-x-3 text-xs flex-wrap gap-y-1 max-sm:min-w-36">
            <span className="w-6 flex justify-center">
              <Checkbox checked={all} indeterminate={picked.length > 0 && !all}
                disabled={!free.length || busy || confirming} onChange={toggleAll} label="Выделить все доступные" />
            </span>
            <button type="button" onClick={toggleAll} disabled={!free.length || busy || confirming}
              className="font-medium sm:min-w-32 text-left text-accent enabled:hover:underline disabled:text-muted">
              {all ? "Снять выделение" : searching ? "Выбрать найденные" : "Выбрать все"}
            </button>
            <span className="tabular-nums text-muted max-sm:basis-full max-sm:pl-9" aria-live="polite">
              {picked.length ? `Выбрано ${formatNum(picked.length)} из ${formatNum(free.length)}`
                : free.length ? `Можно удалить ${formatNum(free.length)} из ${formatNum(rows.length)}`
                : "Нет доступных для удаления записей"}
            </span>
          </div>
          <button type="button" ref={remove} aria-expanded={confirming}
            className={clsx("text-xs py-1.5 px-3 disabled:cursor-not-allowed",
              picked.length ? "btn-danger" : "btn-ghost text-muted")}
            disabled={busy || !picked.length} onClick={() => setReview(confirming ? null : {rows, mode})}>
            <Trash2 className="w-3.5 h-3.5" />
            <span>Удалить<span className="max-sm:sr-only"> выбранные</span></span>
          </button>
          <Popover open={confirming} anchorRef={remove} onClose={cancel} align="right" initialFocus="button"
            className="card w-[min(26rem,calc(100vw-16px))] p-4 text-sm">
            <div role="region" aria-label="Подтверждение удаления">
              <strong>Удалить выбранных контрагентов ({formatNum(picked.length)})?</strong>
              <p className="text-xs text-muted mt-1">{delivery} {undoNotice(undoSeconds)}</p>
              <div className="flex flex-wrap justify-end gap-2 mt-3">
                <button className="btn-ghost text-xs py-1.5 px-3" onClick={cancel}>Отмена</button>
                <button className="btn-danger text-xs py-1.5 px-3" disabled={busy || !picked.length || !confirming}
                  onClick={() => {
                    setReview(null);
                    onDelete(Object.fromEntries(picked.map(r => [r.id, r.title])));
                    setIds(new Set());
                    setAnchor(null);
                  }}>Подтвердить удаление</button>
              </div>
            </div>
          </Popover>
        </div>
      </div>
      <DirectoryRows items={rows}>
        {row => {
          const checked = !row.reason && ids.has(row.id);
          const Row = row.reason ? "div" : "label";
          return (
            <div key={row.id} className={clsx("flex items-center px-3 text-sm gap-2", checked ? "bg-accent/5" : "hover:bg-panel2/40")}>
              <Row className={clsx("min-w-0 flex-1 flex items-center h-full gap-3", !row.reason && "cursor-pointer")}>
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
      {planRow && <CounterpartyPlans merchantId={planRow.id} title={planRow.title} onClose={() => setPlanRow(null)} />}
    </div>
  );
}
