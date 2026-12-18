import type { ReactElement } from "react";
import { create } from "zustand";

/**
 * Imperative `confirm()` replacement built on a Zustand store.
 *
 * Instead of a `useConfirm()` hook + Provider boilerplate, this file
 * exposes a plain `confirm({ title, message, tone })` function that
 * returns a `Promise<boolean | null>`:
 *   • `true`  — кнопка подтверждения;
 *   • `false` — кнопка отмены («Нет» / «Отмена»);
 *   • `null`  — закрытие без выбора (крестик, Escape, клик по фону).
 *
 * Для обычных «продолжить / не продолжать» достаточно `if (!ok) return`:
 * и `false`, и `null` отсекают действие. Трёхпозиционный сценарий
 * (Да / Нет / отмена выгрузки) различает `false` и `null` явно.
 *
 *   const ok = await confirm({
 *     title: "Отключить токен Дзен-мани?",
 *     message: "Данные останутся, но автосинк станет недоступен.",
 *     confirmLabel: "Отключить",
 *     tone: "danger",
 *   });
 *   if (!ok) return;
 *
 * One `<ConfirmDialog>` mounted at the root of the app subscribes to
 * the store and renders the modal when `isOpen` is true.
 */

export type ConfirmTone = "primary" | "danger" | "warning";

/** `true` — Да; `false` — Нет/Отмена; `null` — закрыли без выбора. */
export type ConfirmResult = boolean | null;

export interface ConfirmOptions {
  /** Bold one-liner at the top of the dialog. Optional. */
  title?: string;
  /** Optional action icon in place of the warning triangle. */
  icon?: ReactElement;
  /** Body copy. Can include newlines — rendered as paragraphs. */
  message: string | ReactElement;
  /** Show a structured preview below the title, spanning the dialog. */
  fullWidthMessage?: boolean;
  /** Confirm-button label. Defaults to "Подтвердить". */
  confirmLabel?: string;
  /** Cancel-button label. Defaults to "Отмена". */
  cancelLabel?: string;
  /** Visual tone of the Confirm button. Defaults to "primary". */
  tone?: ConfirmTone;
}

interface ConfirmState {
  isOpen: boolean;
  options: ConfirmOptions | null;
  /** Internal — set by `confirm()`, called by close(). */
  _resolve: ((value: ConfirmResult) => void) | null;
  show: (opts: ConfirmOptions) => Promise<ConfirmResult>;
  close: (result: ConfirmResult) => void;
}

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  isOpen: false,
  options: null,
  _resolve: null,
  show: (opts) =>
    new Promise<ConfirmResult>((resolve) => {
      // If another dialog was somehow still in flight, dismiss it as
      // cancelled before opening the new one.
      const prev = get()._resolve;
      if (prev) prev(null);
      set({ isOpen: true, options: opts, _resolve: resolve });
    }),
  close: (result) => {
    const resolve = get()._resolve;
    set({ isOpen: false, options: null, _resolve: null });
    if (resolve) resolve(result);
  },
}));

/**
 * Convenience wrapper so callers can do `await confirm(opts)` without
 * importing the store directly. Mirrors the native `window.confirm`
 * signature shape but with a richer options object.
 */
export function confirm(opts: ConfirmOptions): Promise<ConfirmResult> {
  return useConfirmStore.getState().show(opts);
}
