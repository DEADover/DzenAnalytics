import { useEffect, useRef } from "react";
import { CalendarClock, CircleDot, Clock, Sparkles, Check, ChevronDown, Combine, ListFilter, ListMinus, UserPlus, Users } from "lucide-react";
import clsx from "clsx";
import { formatNum } from "../lib/format";
import { Popover } from "./Popover";

const views = [
  { id: "all", label: "Все записи", icon: Users },
  { id: "duplicates", label: "Дубли", icon: Combine },
  { id: "orphans", label: "Без привязки", icon: UserPlus },
  { id: "unused", label: "Без операций", icon: ListMinus },
  { id: "once", label: "С одной операцией", icon: CircleDot },
  { id: "stale", label: "Более года без операций", icon: CalendarClock },
  { id: "recent", label: "Недавно добавленные", icon: Sparkles },
  { id: "pending", label: "Ожидают отправки", icon: Clock },
] as const;

export type CounterpartyView = typeof views[number]["id"];

export function CounterpartyViewMenu({ value, counts, onChange, open, setOpen }: {
  open: boolean;
  setOpen: (open: boolean) => void;
  value: CounterpartyView;
  counts: Record<CounterpartyView, number>;
  onChange: (view: CounterpartyView) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = views.find(v => v.id === value)!;
  const Icon = value === "all" ? ListFilter : current.icon;

  useEffect(() => {
    if (!open) return;
    // В первом кадре Popover ещё скрыт, пока измеряет свободное место.
    const frame = requestAnimationFrame(() => menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  function focusItem(index: number) {
    const items = menu.current?.querySelectorAll<HTMLButtonElement>("button");
    items?.[(index + views.length) % views.length]?.focus();
  }

  return (
    <>
      <button type="button" ref={trigger} aria-haspopup="menu" aria-expanded={open}
        className={clsx("chip chip-md sm:max-w-[45%] max-sm:flex-1 max-sm:px-2 max-sm:gap-1 justify-between min-w-0", value !== "all" && "chip-on")}
        onClick={() => setOpen(!open)}
        onKeyDown={e => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          setOpen(true);
        }}>
        <Icon className="w-4 h-4 shrink-0 max-[380px]:hidden" />
        <span className="truncate">{current.label}</span>
        {value !== "all" && <span className="tabular-nums">{formatNum(counts[value])}</span>}
        <ChevronDown className={clsx("w-4 h-4 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-180")} />
      </button>
      <Popover open={open} onClose={close} anchorRef={trigger} align="right" fitResizableContent
        className="card w-max min-w-[min(20rem,calc(100vw-16px))] max-w-[calc(100vw-16px)] max-h-[65dvh] p-1 overflow-y-auto">
        <div ref={menu} role="menu" aria-label="Что показать в справочнике" onKeyDown={e => {
          const index = Array.from(e.currentTarget.querySelectorAll("button")).indexOf(e.target as HTMLButtonElement);
          if (e.key === "Tab") { close(); return; }
          if (e.key === "ArrowDown") focusItem(index + 1);
          else if (e.key === "ArrowUp") focusItem(index - 1);
          else if (e.key === "Home") focusItem(0);
          else if (e.key === "End") focusItem(-1);
          else return;
          e.preventDefault();
        }}>
          {views.map(({ id, label, icon: ItemIcon }) => (
            <button type="button" key={id} role="menuitemradio" aria-checked={value === id}
              tabIndex={-1}
              className={clsx("flex items-center gap-2.5 px-3 max-[360px]:gap-1.5 max-[360px]:px-2 py-2 w-full text-sm text-left rounded-control-sm hover:bg-panel2 focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-accent/50",
                id === value && "text-accent bg-accent/10")}
              onClick={() => { close(); if (id !== value) onChange(id); }}>
              <ItemIcon className="w-4 h-4 shrink-0" />
              <span className="flex-1">{label}</span>
              <span className="text-xs tabular-nums text-muted">{formatNum(counts[id])}</span>
              <Check className={clsx("w-4 h-4", id !== value && "invisible")} />
            </button>
          ))}
        </div>
      </Popover>
    </>
  );
}
