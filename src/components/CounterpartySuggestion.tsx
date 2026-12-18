import { useMemo, useRef, useState, type RefObject } from "react";
import { Check, ChevronDown, Pencil, X } from "lucide-react";
import { transferMatcher, type MatchRow, type PayeeSuggestion } from "../lib/counterpartyMatches";
import { useLazyList } from "../hooks/useLazyList";
import { Popover } from "./Popover";
import { SearchInput } from "./SearchInput";
import { formatNum } from "../lib/format";
import { pluralOps } from "../lib/plural";

export function CounterpartySuggestion({payee, value, statementMatch, options, layoutRef, onPick, onCreate}: {
  payee: string; value?: PayeeSuggestion; options: (MatchRow & {ambiguous: boolean})[];
  statementMatch: {title: string} | null | undefined;
  layoutRef: RefObject<HTMLElement | null>;
  onPick: (id: string | null) => void; onCreate: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLButtonElement>(null);
  const recipient = value ?? statementMatch;
  const title = recipient?.title ?? (recipient === null ? "Выбрать" : payee);
  const reason = value?.reason ?? (statementMatch === null ? "Несколько совпадений"
    : statementMatch ? "Есть в справочнике" : "Создадим по имени получателя");
  const hint = recipient === null ? "Есть несколько совпадений. Выберите контрагента или укажите другое название."
    : `«${title}» · ${reason}. Нажмите, чтобы выбрать контрагента или указать другое название.`;
  const filtered = useMemo(() => {
    if (!open) return [];
    const match = transferMatcher(query);
    return options.filter(o => match(o.title));
  }, [open, query, options]);
  const {visible, hasMore, attachSentinel} = useLazyList(filtered, 50);
  function close() {
    setOpen(false);
    setQuery("");
    ref.current?.focus({preventScroll: true});
  }
  return <>
    <button ref={ref} type="button" className="flex items-center gap-2 min-w-0 w-full min-h-8 hover:bg-panel2 aria-expanded:bg-accent/10 aria-expanded:ring-1 aria-expanded:ring-accent/50 rounded-control-sm text-left px-2 max-sm:px-0 max-sm:gap-1 py-0.5"
      title={hint}
      aria-label={`Контрагент для «${payee}» — ${title}, ${reason}`}
      aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="flex-1 min-w-0 truncate">
        <span className={value ? "text-text" : "text-accent"}>{title}</span>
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
    <Popover anchorRef={ref} layoutRef={layoutRef} open={open} onClose={close} matchWidth minWidth={320} fitResizableContent preferBelow initialFocus="input"
      className="card p-1 flex flex-col text-sm overflow-y-auto overscroll-contain">
      <SearchInput className="shrink-0" variant="menu" placeholder="Поиск по справочнику…" value={query} onChange={setQuery} />
      <div key={query} className="overflow-y-auto overscroll-contain min-h-10 max-h-56 py-1" role="region" aria-label="Выбор контрагента">
        {visible.map(o => <button key={o.id} type="button" disabled={o.ambiguous}
          title={o.ambiguous ? "В справочнике несколько записей с таким названием. Сначала переименуйте или объедините их." : undefined}
          className="w-full flex items-center gap-2 px-3 py-2 hover:bg-panel2 aria-pressed:bg-accent/10 rounded-control-sm text-left disabled:text-muted"
          aria-pressed={value?.id === o.id}
          onClick={() => { onPick(o.id); close(); }}>
          <span className="flex-1 min-w-0 break-words">{o.title}</span>
          <span className="text-xs text-muted whitespace-nowrap tabular-nums">{o.ambiguous ? "Есть дубли" : formatNum(o.count) + " " + pluralOps(o.count)}</span>
          {value && <Check aria-hidden className={`size-4 shrink-0 text-accent ${value.id === o.id ? "" : "invisible"}`} />}
        </button>)}
        {hasMore && <div ref={attachSentinel} className="h-1" />}
        {!filtered.length && <p className="px-2 py-3 text-muted">Ничего не найдено</p>}
      </div>
      <div className="border-t border-border pt-1 shrink-0 flex flex-wrap gap-1">
        {value && <button className="btn-ghost grow text-xs" onClick={() => { onPick(null); close(); }}>
          <X className="size-3.5" /> Снять выбор
        </button>}
        <button className="btn-ghost grow text-xs" onClick={() => { close(); onCreate(); }}>
          <Pencil className="size-3.5" /> Указать другое название
        </button>
      </div>
    </Popover>
  </>;
}
