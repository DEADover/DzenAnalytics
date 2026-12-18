import { useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { BadgeCheck, BadgePlus, Check, ChevronDown, Link2, LockKeyhole, Undo2, UserCheck, UserPlus } from "lucide-react";
import { payeeKey } from "../lib/payeeDirectory";
import { otherUnlinkedOperations, type PayeeBinding } from "../lib/undoable";
import { formatDate, formatNum } from "../lib/format";
import { pluralOps, pluralRu } from "../lib/plural";
import type { Transaction } from "../types";
import { useRangeToggle } from "../hooks/useRangeToggle";
import { useLazyList } from "../hooks/useLazyList";
import { kindColorClass } from "../lib/txKindStyle";
import { OperationAmount } from "./operations/OperationCells";
import { Collapse } from "./Collapse";
import { Checkbox } from "./Checkbox";
import { Popover } from "./Popover";

export function CounterpartyStatus({ value, directory, linkedTitle }: {
  value: string;
  directory: ReadonlyMap<string, {title: string}> | null;
  linkedTitle?: string;
}) {
  const key = payeeKey(value);
  if (!key || !directory) return null;
  const existing = directory.get(key);
  const match = linkedTitle ? { title: linkedTitle } : existing;
  if (match) return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs text-income"
      title={`Контрагент в справочнике — «${match.title}»`}>
      <BadgeCheck className="size-3.5 shrink-0" aria-label="Есть в справочнике контрагентов" />
      {match.title !== value.trim() && <span className="truncate">«{match.title}»</span>}
    </span>
  );
  return (
    <span className="inline-flex items-center gap-1 text-xs text-accent truncate"
      title="При сохранении добавим контрагента в справочник и привяжем к нему операции.">
      <BadgePlus className="size-3.5 shrink-0" aria-label="Новый контрагент — заведём в справочнике" />
      Новый контрагент
    </span>
  );
}

function RelatedOperations({ current, rows, selected, setSelected }: {
  current: Transaction;
  rows: Transaction[];
  selected: ReadonlySet<string>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
}) {
  const order = useMemo(() => rows.map(tx => tx.id), [rows]);
  const toggle = useRangeToggle(order, setSelected);
  const { visible, hasMore, attachSentinel } = useLazyList(rows, 30);
  return (
    <div tabIndex={0} role="region" aria-label="Операции для привязки"
      className="max-h-[min(14rem,26dvh)] sm:max-h-[min(18rem,32dvh)] overflow-y-auto overscroll-contain rounded-lg border border-border">
      <ul className="divide-y divide-border">
        {[current, ...visible].map(tx => {
          const fixed = tx.id === current.id;
          const checked = fixed || selected.has(tx.id);
          const date = formatDate(tx.date, "full");
          const name = tx.comment.trim() || tx.categoryFull;
          return (
            <li key={tx.id} aria-current={fixed || undefined}
              className={fixed ? "bg-accent/10" : checked ? "bg-accent/5" : "hover:bg-panel2/50"}>
              <label className={`flex items-center gap-3 px-3 py-2 ${fixed ? "cursor-default" : "cursor-pointer"}`}>
                <span className="relative inline-flex shrink-0">
                  <Checkbox checked={checked} disabled={fixed} onChange={(_, gesture) => toggle(tx.id, gesture)}
                    className={fixed ? "appearance-none rounded-sm bg-muted disabled:!opacity-100" : undefined}
                    label={`${fixed ? "Текущая операция · " : ""}${date} · ${name} · ${tx.account}`} />
                  {fixed && <Check aria-hidden className="pointer-events-none absolute inset-0 size-4 text-panel" strokeWidth={3} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 text-xs">
                    <time dateTime={tx.date} className="text-muted tabular-nums">{date}</time>
                    {fixed && <span className="inline-flex items-center gap-1 font-medium text-accent">
                      <LockKeyhole aria-hidden className="size-3" />Текущая
                    </span>}
                  </span>
                  <span className="block">{name}</span>
                  <span className="block text-xs text-muted">{[tx.account, tx.comment.trim() && tx.categoryFull].filter(Boolean).join(" · ")}</span>
                </span>
                <span className={`max-w-[45%] text-right tabular-nums font-medium ${kindColorClass(tx.kind)}`}>
                  <OperationAmount tx={tx} />
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {hasMore && <div ref={attachSentinel} className="h-px" />}
    </div>
  );
}

export function PayeeLinkButton({ getCurrent, source, target, match, touched, binding, disabled, onApply, onReset }: {
  getCurrent: () => Transaction;
  source: string;
  target: string;
  match?: { id: string; title: string };
  touched: boolean;
  binding: PayeeBinding | null;
  disabled: boolean;
  onApply: (binding: PayeeBinding) => void;
  onReset: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const [preview, setPreview] = useState<{ current: Transaction; others: Transaction[] } | null>(null);
  const others = preview?.others ?? [];
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState(() => new Set<string>());
  const n = others.length;
  // Текущая операция сохраняется отдельно. В selected входят только дополнительные строки.
  const chosen = selected.size + 1;
  const partial = selected.size > 0 && selected.size < n;
  const total = 1 + (binding?.otherIds.length ?? 0);
  const scope = `${formatNum(total)} ${pluralOps(total)}`;
  const status = match ? "Есть в справочнике" : "Создадим контрагента при сохранении";
  const label = "Привязать к контрагенту";
  const Icon = match ? UserCheck : UserPlus;
  const count = (num: number) => `${formatNum(num)} ${pluralRu(num, ["операцию", "операции", "операций"])}`;
  const option = selected.size === n ? "Снять выбор с остальных операций" : "Выбрать все операции";
  function close() {
    setPreview(null);
    trigger.current?.focus({ preventScroll: true });
  }
  if (!target) return (
    <button type="button" className="btn-icon btn-icon-sm" disabled={disabled}
      aria-label="Вернуть исходного получателя" title="Вернуть исходного получателя" onClick={onReset}>
      <Undo2 className="size-4" />
    </button>
  );
  return <>
    <button ref={trigger} type="button"
      className={`btn-icon btn-icon-sm text-accent focus-visible:ring-inset ${touched ? "group px-0 py-0.5 hover:bg-transparent" : ""}`}
      aria-label={touched ? `${label} · ${scope} · ${status}` : label} aria-expanded={preview !== null} disabled={disabled}
      title={touched ? `${target} · ${status}. Изменить привязку` : "Без привязки. Привязать к контрагенту"}
      onClick={() => {
        const current = getCurrent();
        const rows = otherUnlinkedOperations(current.id, source);
        // Восстанавливаем только подтверждённые операции, которые всё ещё доступны.
        const previous = new Set(binding?.merchantId === (match?.id ?? null) ? binding?.otherIds : []);
        setSelected(new Set(rows.filter(tx => previous.has(tx.id)).map(tx => tx.id)));
        setExpanded(false);
        setPreview({ current, others: rows });
      }}>
      {touched ? <span className="inline-flex items-center gap-1 bg-accent/10 group-hover:bg-accent/15 rounded-md px-1.5 py-0.5 text-xs font-medium tabular-nums">
        <Link2 aria-hidden className="size-3.5" />
        {total >= 100 ? `${formatNum(total)} оп.` : scope}
      </span> : <Link2 aria-hidden className="size-4" />}
    </button>
    <Popover open={preview !== null} onClose={close} anchorRef={trigger} initialFocus="[data-preview], [data-apply]"
      fitResizableContent className="card w-[23rem] max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain">
      <div role="group" aria-label="Привязка операции" className="px-4 text-sm [overflow-wrap:anywhere]">
        <div className="flex items-center gap-3 py-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
            <Icon className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="font-semibold">{target}</p>
            <p className="text-xs text-muted">{status}</p>
          </div>
        </div>
        {n > 0 && preview && <div className="border-t border-border pt-2">
          {source !== target && <p className="text-xs text-muted">Получатель — «{source}»</p>}
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <label className="flex items-center gap-2 cursor-pointer py-1">
              <Checkbox checked={selected.size === n} indeterminate={partial} label={option} title={option}
                onChange={checked => setSelected(new Set(checked ? others.map(tx => tx.id) : []))} />
              <span aria-live="polite" className="tabular-nums">Выбрано {formatNum(chosen)} из {formatNum(n + 1)}</span>
            </label>
            <button type="button" data-preview aria-expanded={expanded} aria-controls={listId}
              onClick={() => setExpanded(!expanded)}
              className="ml-auto inline-flex items-center gap-1 py-1 text-xs font-medium text-accent hover:underline">
              {expanded ? "Скрыть" : "Показать"}
              <ChevronDown aria-hidden className={`size-3.5 motion-safe:transition-transform ${expanded ? "rotate-180" : ""}`} />
            </button>
          </div>
          <div id={listId}>
            <Collapse open={expanded} className="pt-2">
              <RelatedOperations current={preview.current} rows={others} selected={selected} setSelected={setSelected} />
            </Collapse>
          </div>
        </div>}
        <div className="sticky bottom-0 flex items-center gap-2 bg-panel py-3">
          {touched && <button type="button" className="btn-icon" title="Вернуть исходного получателя"
            aria-label="Вернуть исходного получателя" onClick={() => { onReset(); close(); }}><Undo2 className="size-4" /></button>}
          <button type="button" data-apply className="btn-primary flex-1 text-sm" onClick={() => {
            onApply({ payee: source, otherIds: [...selected], merchantId: match?.id ?? null });
            close();
          }}>
            <Link2 aria-hidden className="size-4" />
            {n ? `Привязать ${count(chosen)}` : "Привязать эту операцию"}
          </button>
        </div>
      </div>
    </Popover>
  </>;
}
