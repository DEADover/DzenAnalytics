import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Clock3, CloudDownload, Loader2, RefreshCw } from "lucide-react";
import { useEscapeLayer } from "../../lib/escapeStack";
import { navigateMenu } from "../../lib/menuNavigation";

const labels = {
  idle: "Синхронизировать",
  queued: "В очереди",
  syncing: "Синхронизирую…",
};

export function SyncActions({ busy, queued, onSync, onFullSync }: {
  busy: boolean;
  queued: boolean;
  onSync: () => void;
  onFullSync: () => void;
}) {
  const [side, setSide] = useState<"above" | "below" | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const option = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const open = side !== null && !busy;
  const state = queued ? "queued" : busy ? "syncing" : "idle";
  const Icon = queued ? Clock3 : busy ? Loader2 : RefreshCw;

  function close() {
    if (document.activeElement === option.current) trigger.current?.focus({ preventScroll: true });
    setSide(null);
  }

  function show() {
    const rect = group.current?.getBoundingClientRect();
    if (rect) setSide(window.innerHeight - rect.bottom < rect.height ? "above" : "below");
  }

  useEscapeLayer(open, close);
  useEffect(() => {
    if (!open) return;
    option.current?.focus({ preventScroll: true });
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !group.current?.contains(event.target)) setSide(null);
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const joint = open ? side === "above" ? "!rounded-t-none" : "!rounded-b-none" : "";

  return (
    <div ref={group} role="group" aria-label="Синхронизация с Дзен-мани" data-tour="sync-actions"
      className="relative inline-flex shrink-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setSide(null);
      }}>
      <button type="button" onClick={() => { close(); onSync(); }} disabled={busy}
        aria-label={queued ? "Ожидает синхронизации" : labels[state]}
        className={`btn-primary !rounded-r-none active:!scale-100 ${joint}`}>
        <Icon aria-hidden="true" className={`h-4 w-4 shrink-0 ${state === "syncing" ? "animate-spin" : ""}`} />
        <span aria-hidden="true" className="inline-grid whitespace-nowrap">
          {Object.entries(labels).map(([key, text]) => (
            <span key={key} className={`col-start-1 row-start-1 ${key === state ? "" : "invisible"}`}>{text}</span>
          ))}
        </span>
      </button>
      <button type="button" ref={trigger} disabled={busy}
        className={`btn-primary !rounded-l-none !border-l-accent-fg/30 !px-2 active:!scale-100 ${joint}`}
        title="Другие действия синхронизации" aria-label="Другие действия синхронизации"
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => open ? close() : show()}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); show(); }
        }}>
        <ChevronDown className={`h-4 w-4 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div role="menu" id={menuId} aria-label="Действия синхронизации"
          className={`absolute inset-x-0 z-20 h-full ${side === "above" ? "bottom-full" : "top-full"}`}
          onKeyDown={(event) => navigateMenu(event, close)}>
          <button type="button" ref={option} role="menuitem" tabIndex={-1}
            onClick={() => { close(); onFullSync(); }}
            className={`btn-primary h-full w-full whitespace-nowrap !justify-start active:!scale-100 focus-visible:!ring-1 focus-visible:!ring-inset focus-visible:!ring-accent-fg/70 focus-visible:!ring-offset-0
              ${side === "above" ? "!rounded-b-none !border-b-accent-fg/30" : "!rounded-t-none !border-t-accent-fg/30"}`}>
            <CloudDownload className="h-4 w-4 shrink-0" aria-hidden="true" />
            Полная синхронизация
          </button>
        </div>
      )}
    </div>
  );
}
