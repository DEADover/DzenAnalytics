import { useMemo, useRef, useState, type RefObject } from "react";
import { Check, ChevronDown, Plus, Undo2, X } from "lucide-react";
import { dupKey, transferMatcher, type MatchRow } from "../lib/counterpartyMatches";
import { useLazyList } from "../hooks/useLazyList";
import { Popover } from "./Popover";
import { SearchInput } from "./SearchInput";
import { formatNum } from "../lib/format";
import { pluralOps } from "../lib/plural";

export type CounterpartyOption = MatchRow & { ambiguous: boolean };
export interface CounterpartyChoice { title: string; id?: string }
export interface CounterpartyAssignment extends CounterpartyChoice { reason: string; ambiguous?: boolean }

export function CounterpartySuggestion({payee, value, statementMatch, options, pending, layoutRef, onPick}: {
  payee: string; value?: CounterpartyAssignment; options: CounterpartyOption[];
  statementMatch: {title: string} | null | undefined;
  pending: ReadonlyMap<string, string>;
  layoutRef: RefObject<HTMLElement | null>;
  onPick: (choice: CounterpartyChoice | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const recipient = value ?? statementMatch;
  const title = recipient?.title ?? (recipient === null ? "Выбрать" : payee);
  const reason = value?.reason ?? (statementMatch === null ? "Несколько совпадений"
    : statementMatch ? "Есть в справочнике" : "Создадим по имени получателя");
  const hint = recipient === null ? "Есть несколько совпадений. Выберите контрагента или укажите другое название."
    : `«${title}» · ${reason}. Нажмите, чтобы выбрать контрагента или указать другое название.`;
  return <>
    <button ref={ref} type="button" className="flex items-center gap-2 min-w-0 w-full min-h-8 hover:bg-panel2 aria-expanded:bg-accent/10 aria-expanded:ring-1 aria-expanded:ring-accent/50 rounded-control-sm text-left px-2 max-sm:px-0 max-sm:gap-1 py-0.5"
      title={hint}
      aria-label={`Контрагент для «${payee}» — ${title}, ${reason}`}
      aria-expanded={open} onClick={() => setOpen(true)}>
      <span className="flex-1 min-w-0 truncate">
        <span className={value?.id ? "text-text" : "text-accent"}>{title}</span>
        <span className="block truncate text-xs leading-4 text-muted">
          {recipient === undefined ? <>
            <span className="max-lg:hidden">{reason}</span>
            <span className="lg:hidden max-[380px]:hidden">Создадим с этим именем</span>
            <span className="min-[380px]:hidden">Создадим</span>
          </> : reason}
        </span>
      </span>
      <ChevronDown className={`size-3.5 shrink-0 ${open ? "rotate-180 text-accent" : "text-muted"}`} />
    </button>
    <CounterpartyPicker anchorRef={ref} layoutRef={layoutRef} open={open} onClose={() => setOpen(false)}
      options={options} pending={pending} selectedId={value?.id} canClear={!!value} onPick={onPick} />
  </>;
}

/** Выбор меняет только строку. Запись в справочнике появится при подтверждении привязки. */
export function CounterpartyPicker({anchorRef, layoutRef, open, onClose, options, pending, selectedId, canClear, onPick, onReset}: {
  anchorRef: RefObject<HTMLButtonElement | null>;
  layoutRef?: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  options: CounterpartyOption[];
  selectedId?: string;
  pending: ReadonlyMap<string, string>;
  canClear: boolean;
  onPick: (choice: CounterpartyChoice | null) => void;
  onReset?: () => void;
}) {
  const [query, setQuery] = useState("");
  const title = query.trim().replace(/\s+/g, " ");
  const filtered = useMemo(() => {
    if (!open) return [];
    const match = transferMatcher(query);
    const key = dupKey(query);
    return options.filter(o => match(o.title) || dupKey(o.title) === key);
  }, [open, query, options]);
  const key = dupKey(title);
  const exact = key ? filtered.filter(o => dupKey(o.title) === key) : [];
  const offerName = open && !!title && !exact.length;
  const planned = pending.get(key);
  const proposed = planned ?? title;
  const {visible, hasMore, attachSentinel} = useLazyList(filtered, 50);
  function close() {
    onClose();
    setQuery("");
    anchorRef.current?.focus({preventScroll: true});
  }
  function pick(value: CounterpartyChoice | null) {
    onPick(value);
    close();
  }
  return (
    <Popover anchorRef={anchorRef} layoutRef={layoutRef} open={open} onClose={close} matchWidth minWidth={320} fitResizableContent preferBelow initialFocus="input"
      className="card p-1 flex flex-col text-sm overflow-y-auto overscroll-contain">
      <SearchInput className="shrink-0" variant="menu" placeholder="Поиск по справочнику…" value={query} onChange={setQuery}
        inputProps={{onKeyDown: e => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (exact.length === 1 && !exact[0].ambiguous) pick({id: exact[0].id, title: exact[0].title});
          else if (offerName && !filtered.length) pick({title: proposed});
        }}} />
      <div key={query} className="overflow-y-auto overscroll-contain min-h-10 max-h-56 py-1" role="region" aria-label="Выбор контрагента">
        {visible.map(o => <button key={o.id} type="button" disabled={o.ambiguous}
          title={o.ambiguous ? "В справочнике несколько записей с таким названием. Сначала переименуйте или объедините их." : undefined}
          className="w-full flex items-center gap-2 px-3 py-2 hover:bg-panel2 aria-pressed:bg-accent/10 rounded-control-sm text-left disabled:text-muted"
          aria-pressed={selectedId === o.id}
          onClick={() => pick({id:o.id, title:o.title})}>
          <span className="flex-1 min-w-0 break-words">{o.title}</span>
          <span className="text-xs text-muted whitespace-nowrap tabular-nums">{o.ambiguous ? "Есть дубли" : formatNum(o.count) + " " + pluralOps(o.count)}</span>
          {selectedId && <Check aria-hidden className={`size-4 shrink-0 text-accent ${selectedId === o.id ? "" : "invisible"}`} />}
        </button>)}
        {hasMore && <div ref={attachSentinel} className="h-1" />}
        {offerName && <button type="button" onClick={() => pick({title: proposed})}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-control-sm text-accent hover:bg-accent/10 font-medium text-left">
          {planned ? <Check aria-hidden className="size-4 shrink-0" /> : <Plus aria-hidden className="size-4 shrink-0" />}
          <span className="[overflow-wrap:anywhere]">{planned ? "Выбрать" : "Создать"} «{proposed}»</span>
        </button>}
        {!filtered.length && !offerName && <p className="px-2 py-3 text-muted">Введите название контрагента</p>}
      </div>
      {(canClear || onReset) && <div className="border-t border-border pt-1 shrink-0 flex flex-wrap gap-1">
        {canClear && <button type="button" className="btn-ghost grow text-xs" onClick={() => pick(null)}>
          <X className="size-3.5" /> Снять выбор
        </button>}
        {onReset && <button type="button" className="btn-ghost grow text-xs" onClick={() => { onReset(); close(); }}>
          <Undo2 className="size-3.5" /> Вернуть как в таблице
        </button>}
      </div>}
    </Popover>
  );
}
