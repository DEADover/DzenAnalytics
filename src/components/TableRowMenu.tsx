import { useEffect, useRef, type ComponentPropsWithoutRef } from "react";
import type { LucideIcon } from "lucide-react";
import type { operationMenuPoint } from "../hooks/useOperationContextMenu";
import { navigateMenu } from "../lib/menuNavigation";
import { closeTableRowMenu, tableRowMenu, useTableRowMenu, type RowAction } from "../store/useTableRowMenu";
import { MenuItem } from "./MenuItem";
import { Popover } from "./Popover";

export function RowActionPopup({ target, label = "Действия со строкой", actions, onClose }: {
  target: NonNullable<ReturnType<typeof operationMenuPoint>>;
  label?: string;
  actions: readonly RowAction[];
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [target]);

  function close() {
    if (menu.current?.contains(document.activeElement)) target.previousFocus?.focus({ preventScroll: true });
    onClose();
  }

  return (
    <Popover open anchorRef={{ current: target.anchor }} anchorPoint={target} onClose={close}
      nonModal className="card w-max max-w-[calc(100vw-1rem)] p-1 text-xs shadow-lg"
    >
      <div ref={menu} role="menu" aria-label={label} onKeyDown={(event) => navigateMenu(event, close)}>
        {actions.map(({ label, icon, danger, disabled, run }, i) => (
          <MenuItem key={i} role="menuitem" icon={icon} danger={danger} disabled={disabled} onClick={() => {
            close();
            run(target.anchor);
          }}>
            {label}
          </MenuItem>
        ))}
      </div>
    </Popover>
  );
}

export function TableRowMenu() {
  const menu = useTableRowMenu((state) => state.menu);
  return menu && <RowActionPopup {...menu} onClose={closeTableRowMenu} />;
}

export function ClickableTableRow({ actionLabel, actionIcon, onActivate, ...props }: ComponentPropsWithoutRef<"tr"> & {
  actionLabel: string;
  actionIcon: LucideIcon;
  onActivate: () => void;
}) {
  return <tr {...props} {...tableRowMenu<HTMLTableRowElement>([{ label: actionLabel, icon: actionIcon, run: onActivate }])} onClick={onActivate} />;
}
