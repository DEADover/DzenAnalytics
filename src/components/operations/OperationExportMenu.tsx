import { useId, useRef, useState } from "react";
import { Download, LoaderCircle } from "lucide-react";
import type { OperationExportFormat, OperationExportSummary } from "../../lib/operationsExport";
import { navigateMenu } from "../../lib/menuNavigation";
import { toast } from "../../store/useToastStore";
import type { Transaction } from "../../types";
import { Popover } from "../Popover";

const formats = { csv: "CSV", xlsx: "Excel", pdf: "PDF" } satisfies Record<OperationExportFormat, string>;
const options = Object.keys(formats) as OperationExportFormat[];

export function OperationExportMenu({
  transactions, summary, timeColumn, open, onOpenChange, plannedOnly,
}: {
  transactions: readonly Transaction[];
  summary: OperationExportSummary;
  timeColumn: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plannedOnly: boolean;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [exporting, setExporting] = useState(false);
  const unavailable = exporting || plannedOnly;

  function close() {
    if (menu.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
    onOpenChange(false);
  }

  function focusOption(index: number) {
    menu.current?.querySelectorAll("button")[index]?.focus({ preventScroll: true });
  }

  function openAt(index: number) {
    onOpenChange(true);
    requestAnimationFrame(() => focusOption(index));
  }

  async function exportAs(format: OperationExportFormat) {
    close();
    setExporting(true);
    try {
      const { downloadOperations } = await import("../../lib/operationsExport");
      await downloadOperations(transactions, format, timeColumn, summary);
    } catch {
      toast(`Не удалось выгрузить операции в ${formats[format]}. Попробуйте ещё раз.`, { tone: "err" });
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="relative shrink-0" ref={anchor}>
      <button
        ref={trigger}
        type="button"
        aria-label="Выгрузить операции"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-disabled={unavailable || undefined}
        aria-busy={exporting || undefined}
        title={exporting ? "Готовим файл…" : plannedOnly ? "Выгрузка доступна в ленте операций" : "Выгрузить операции"}
        className="btn-ghost text-xs !px-2 aria-expanded:!text-accent aria-expanded:!bg-accent/10 aria-disabled:opacity-50"
        onClick={(event) => {
          if (unavailable) return;
          if (open) close();
          else if (event.detail === 0) openAt(0);
          else onOpenChange(true);
        }}
        onKeyDown={(event) => {
          if (open && event.key === "Tab") {
            close();
            return;
          }
          if (unavailable || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
          event.preventDefault();
          openAt(event.key === "ArrowDown" ? 0 : options.length - 1);
        }}
      >
        {exporting ? <LoaderCircle className="w-4 h-4 animate-spin" aria-hidden /> : <Download className="w-4 h-4" aria-hidden />}
      </button>
      <Popover open={open} anchorRef={anchor} onClose={close} align="left" className="card w-max p-1">
        <div ref={menu} id={menuId} role="menu" aria-label="Формат выгрузки" onKeyDown={(event) => navigateMenu(event, close)}>
          {options.map((format) => (
            <button
              key={format}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="block w-full rounded-md px-2.5 py-1 text-left text-xs hover:bg-panel2 focus-visible:bg-panel2 focus-visible:outline-none"
              onClick={() => void exportAs(format)}
            >
              {formats[format]}
            </button>
          ))}
        </div>
      </Popover>
    </div>
  );
}
