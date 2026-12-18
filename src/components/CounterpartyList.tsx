import type { ReactNode } from "react";
import { formatNum } from "../lib/format";
import { pluralOps, pluralRu } from "../lib/plural";
import { CounterpartyHelp } from "./CounterpartyHelp";
import type { CounterpartyView } from "./CounterpartyViewMenu";

/** Шапка остаётся на месте при смене списка. Считаем только результаты поиска. */
export function CounterpartyList({view, count, operations, detail, tabs, actions, children}: {
  view: CounterpartyView;
  count: number;
  operations?: number;
  detail?: ReactNode;
  tabs?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const unit = view === "orphans" ? pluralRu(count, ["получатель", "получателя", "получателей"])
    : view === "duplicates" ? pluralRu(count, ["группа", "группы", "групп"])
    : pluralRu(count, ["контрагент", "контрагента", "контрагентов"]);
  const secondary = detail ?? (operations !== undefined && `${formatNum(operations)} ${pluralOps(operations)}`);
  return (
    <div className="border border-border rounded-lg overflow-clip">
      <div data-directory-summary className="flex items-center justify-between gap-2 min-h-12 px-3 py-1.5 border-b border-border max-sm:min-h-14 max-sm:px-2">
        {tabs && <div className="hidden sm:flex self-stretch -my-1.5">{tabs}</div>}
        <div className={tabs ? "sm:hidden text-xs font-medium tabular-nums" : "min-w-0 text-sm max-sm:text-xs font-medium tabular-nums"} aria-live="polite">
          {formatNum(count)} {unit}
          {secondary && <span className="font-normal text-muted max-sm:block">
            <span className="max-sm:hidden"> · </span>{secondary}
          </span>}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {actions}
          <CounterpartyHelp view={view} />
        </div>
      </div>
      {tabs && <div className="sm:hidden border-b border-border">{tabs}</div>}
      {children}
    </div>
  );
}
