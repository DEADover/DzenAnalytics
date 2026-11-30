import type { MouseEvent } from "react";
import type { LucideIcon } from "lucide-react";
import { create } from "zustand";
import { operationMenuPoint } from "../hooks/useOperationContextMenu";
import { rowMenuInput } from "../lib/rowMenuInput";

export interface RowAction {
  label: string;
  icon: LucideIcon;
  danger?: boolean;
  disabled?: boolean;
  run: (anchor: HTMLElement) => void;
}

type Target = NonNullable<ReturnType<typeof operationMenuPoint>>;

export const useTableRowMenu = create<{
  menu: { target: Target; actions: readonly RowAction[] } | null;
}>(() => ({ menu: null }));

export function closeTableRowMenu() {
  useTableRowMenu.setState({ menu: null });
}

export function openTableRowMenu(event: MouseEvent<HTMLElement>, actions: readonly RowAction[]) {
  const items = actions.filter((action) => !action.disabled);
  if (items.length === 0) return;
  const target = operationMenuPoint(event);
  if (target) {
    event.stopPropagation();
    useTableRowMenu.setState({ menu: { target, actions: items } });
  }
}

export function tableRowMenu<T extends HTMLElement>(
  actions: readonly RowAction[] | ((event: MouseEvent<T>) => readonly RowAction[]),
  focusable = true
) {
  return rowMenuInput<T>((event) => openTableRowMenu(event, typeof actions === "function" ? actions(event) : actions), focusable);
}
