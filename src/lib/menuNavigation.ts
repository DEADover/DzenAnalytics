import type { KeyboardEvent } from "react";

export function navigateMenu(event: KeyboardEvent<HTMLElement>, close: () => void): void {
  if (event.key === "Tab") {
    close();
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[role=menuitem]:not(:disabled)"));
  if (items.length === 0) return;
  const index = items.findIndex((item) => item === document.activeElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : (index + step + items.length) % items.length;
  event.preventDefault();
  items[next]?.focus({ preventScroll: true });
}
