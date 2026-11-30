import { useCallback, useState, type MouseEvent } from "react";
import type { Transaction } from "../types";

interface OperationMenuPoint {
  anchor: HTMLElement;
  x: number;
  y: number;
  underAppHeader: boolean;
  previousFocus: HTMLElement | null;
}

export interface OperationContextTarget extends OperationMenuPoint {
  transaction: Transaction;
}

/** Сохраняем браузерное меню, когда пользователь выделил текст в строке. */
export function operationMenuPoint(event: MouseEvent<HTMLElement>): OperationMenuPoint | null {
  if (event.target instanceof Element && event.target.closest("input:not([type=checkbox]), textarea, select, [contenteditable], a[href]")) {
    return null;
  }
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.anchorNode &&
    event.currentTarget.contains(selection.anchorNode)) return null;
  event.preventDefault();
  const rect = event.currentTarget.getBoundingClientRect();
  const active = document.activeElement;
  return {
    anchor: event.currentTarget,
    x: event.clientX ? event.clientX - rect.left : 8,
    y: event.clientY ? event.clientY - rect.top : rect.height,
    underAppHeader: event.currentTarget.closest("main") !== null,
    previousFocus: active instanceof HTMLElement && active !== document.body
      ? active : event.currentTarget.tabIndex >= 0 ? event.currentTarget : event.currentTarget.querySelector("button"),
  };
}

export function useOperationContextMenu() {
  const [target, setTarget] = useState<OperationContextTarget | null>(null);
  const show = useCallback((transaction: Transaction, event: MouseEvent<HTMLElement>) => {
    const point = operationMenuPoint(event);
    if (point) setTarget({ transaction, ...point });
  }, []);

  const close = useCallback(() => {
    setTarget(null);
  }, []);
  return { target, show, close };
}
