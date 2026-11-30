import type { MouseEvent, PointerEvent } from "react";

let press: { row: HTMLElement; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
let longPress: { row: HTMLElement; time: number } | null = null;

function stopPress() {
  if (press) clearTimeout(press.timer);
  press = null;
}

function dispatchMenu(row: HTMLElement, x = 0, y = 0) {
  row.dispatchEvent(new window.MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y,
  }));
}

export function rowMenuInput<T extends HTMLElement>(open: (event: MouseEvent<T>) => void, focusable = true) {
  return {
    tabIndex: focusable ? 0 : undefined,
    onContextMenu: (event: MouseEvent<T>) => {
      if (press?.row === event.currentTarget) longPress = { row: event.currentTarget, time: Date.now() };
      stopPress();
      open(event);
    },
    onKeyDown: (event: React.KeyboardEvent<T>) => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      if (event.target instanceof Element &&
        event.target.closest("input:not([type=checkbox]), textarea, select, [contenteditable], a[href]")) return;
      event.preventDefault();
      event.stopPropagation();
      dispatchMenu(event.currentTarget);
    },
    onPointerDown: (event: PointerEvent<T>) => {
      if (event.pointerType !== "touch" || !(event.target instanceof Element)) return;
      const control = event.target.closest("button, a, input, select, textarea, label");
      if (control && control !== event.currentTarget) return;
      event.stopPropagation();
      stopPress();
      const { currentTarget: row, clientX: x, clientY: y } = event;
      press = { row, x, y, timer: setTimeout(() => {
        press = null;
        if (!row.isConnected) return;
        longPress = { row, time: Date.now() };
        dispatchMenu(row, x, y);
      }, 500) };
    },
    onPointerMove: (event: PointerEvent<T>) => {
      if (press?.row === event.currentTarget && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) stopPress();
    },
    onPointerUp: stopPress,
    onPointerCancel: stopPress,
    onClickCapture: (event: MouseEvent<T>) => {
      if (longPress?.row !== event.currentTarget) return;
      if (Date.now() - longPress.time < 800) {
        event.stopPropagation();
        event.preventDefault();
      }
      longPress = null;
    },
  };
}
