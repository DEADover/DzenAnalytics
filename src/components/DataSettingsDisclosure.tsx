import { useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { ChevronRight, type LucideIcon } from "lucide-react";
import clsx from "clsx";
import { tourChapter } from "../lib/tour";
import { useTourStore } from "../store/useTourStore";

interface RowProps {
  icon: LucideIcon;
  title: string;
  status?: string;
  warning?: boolean;
}

/** Одинаковая область нажатия у нативного details и разделов с сохранённым состоянием. */
export function DataSettingsRow({ icon: Icon, title, status, warning, expanded, onClick }: RowProps & {
  expanded?: boolean;
  onClick?: () => void;
}) {
  const Trigger = onClick ? "button" : "summary";
  return (
    <Trigger type={onClick ? "button" : undefined} onClick={onClick} aria-expanded={expanded}
      className="flex min-h-[var(--data-settings-row-height,3rem)] w-full cursor-pointer list-none items-center gap-2.5 rounded-control px-3 py-2 text-left text-sm hover:bg-panel2/70 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
      <Icon className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
      <span className="min-w-0 flex-1 font-medium">{title}</span>
      {status && <span className={clsx("max-w-[48%] break-words text-right text-xs", warning ? "text-warn" : "text-muted")}>{status}</span>}
      <ChevronRight className={clsx("h-4 w-4 shrink-0 text-muted transition-transform motion-reduce:transition-none", expanded && "rotate-90")} aria-hidden="true" />
    </Trigger>
  );
}

/** Раскрываемая строка второстепенных настроек на вкладке «Данные». */
export function DataSettingsDisclosure({
  icon, title, status, warning, id, tourId, children,
}: RowProps & {
  id?: string;
  tourId?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const location = useLocation();
  const onTourStep = useTourStore((s) => Boolean(
    tourId && s.chapter && tourChapter(s.chapter)?.steps[s.step]?.target?.[0] === tourId
  ));

  // Ссылка из шапки работает и при повторном переходе на уже открытой вкладке.
  useEffect(() => {
    const row = ref.current;
    if (!row || !id || !location.hash) return;
    const target = document.getElementById(location.hash.slice(1));
    if (target && row.contains(target)) {
      row.open = true;
      target.scrollIntoView({ block: "start" });
    }
  }, [id, location.hash, location.key]);

  useEffect(() => {
    const row = ref.current;
    if (onTourStep && row && !row.open) {
      row.open = true;
      return () => { row.open = false; };
    }
  }, [onTourStep]);

  return (
    <details ref={ref} id={id} data-tour={tourId}
      className="settings-disclosure min-w-0 scroll-mt-24 rounded-control transition-colors duration-300 motion-reduce:transition-none open:bg-panel2/60 [&[open]>summary>svg:last-child]:rotate-90">
      <DataSettingsRow icon={icon} title={title} status={status} warning={warning} />
      <div className="min-h-0 overflow-clip">
        <div className="min-w-0 space-y-3 pb-4 pl-[2.375rem] pr-3 pt-2">{children}</div>
      </div>
    </details>
  );
}
