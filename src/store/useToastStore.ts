import type { RuleSuggestion } from "../lib/ruleSuggestions";
import { create } from "zustand";
import { useDisplayStore } from "./useDisplayStore";
import { holdPush, releasePush } from "../lib/pushHold";

/**
 * Плашка-отклик внизу по центру: «Операция удалена · Отменить», итог
 * синхронизации, «Дзен-мани подключён».
 *
 * Одна на всё приложение и одна за раз: новое действие сменяет прежнюю
 * плашку, как в почте, — отменить можно только последнее, так человек всегда
 * видит, что именно он отменяет. Исключение — плашка с «Отменить»: простое
 * сообщение (итог синхронизации, пришедший по таймеру) её не сбивает, а ждёт
 * и показывается сразу после неё.
 */
export interface Toast {
  id: number;
  text: string;
  /** Вернуть всё как было. Есть — на плашке кнопка «Отменить». */
  undo?: () => Promise<void> | void;
  /** Что именно вернулось после нажатия «Отменить». */
  undoMessage?: string;
  detail?: string;
  rule?: RuleSuggestion;
  /** Для возврата уже отменённых правок кнопка называется «Восстановить». */
  restoreMessage?: string;
  /** Отложенная запись разрешена только после закрытия плашки без отмены. */
  onDismiss?: (apply: boolean) => void;
  action?: { label: string; run: () => void };
  /** Итог: «ok» — галочка, «err» — предупреждение. Нет — без значка. */
  tone?: "ok" | "err";
  /** Результат действия в открытом диалоге. */
  aboveModal?: boolean;
  /** Сколько висит, мс. */
  duration: number;
}

export interface ToastOptions extends Pick<Toast, "action" | "undo" | "undoMessage" | "detail" | "restoreMessage" | "onDismiss" | "tone" | "aboveModal"> {
  duration?: number;
}

const PLAIN_MS = 2500;
/** Итог синхронизации — как и прежде под кнопками шапки. */
const RESULT_MS = 5000;
/** Ошибку читают внимательнее, и в ней бывает подсказка, что делать. */
const ERROR_MS = 8000;

interface ToastState {
  toast: Toast | null;
  /** Простое сообщение, пришедшее, пока висела плашка с отменой. */
  queued: Toast | null;
  undoing: boolean;
  show: (text: string, opts?: ToastOptions) => void;
  dismiss: (id?: number) => void;
  /** Нажали «Отменить» (кнопкой или ⌘Z). */
  runUndo: () => Promise<void>;
}

let seq = 0;

function durationOf(text: string, opts?: ToastOptions): number {
  if (opts?.duration) return opts.duration;

  if (opts?.tone === "err") return ERROR_MS;
  if (opts?.tone === "ok" || text.length > 55) return RESULT_MS;
  return PLAIN_MS;
}

export const useToastStore = create<ToastState>((set, get) => ({
  toast: null,
  queued: null,
  undoing: false,

  show: (text, opts) => {
    // Длительность фиксируем при показе. При нуле остаётся обычное уведомление
    // без кнопки, перехвата Ctrl+Z и удержания автоотправки.
    const undoMs = opts?.undo ? useDisplayStore.getState().undoSeconds * 1000 : 0;
    const next: Toast = {
      id: ++seq, text, ...opts, undo: undoMs ? opts?.undo : undefined,
      duration: undoMs || durationOf(text, opts),
    };
    const { toast: current, queued, undoing } = get();
    // Успех фоновой операции не должен вытеснить ожидающее предупреждение.
    if (!next.undo && current?.undo) {
      if (queued?.tone === "err" && next.tone !== "err") return;
      set({ queued: next });
      return;
    }
    current?.onDismiss?.(false);
    // При долгом наведении и в фоновой вкладке отсчёт может занять больше
    // минуты. Отпускаем отправку только вместе с возможностью отмены.
    if (next.undo) holdPush();
    else if (!undoing) releasePush();
    set({ toast: next, queued: queued?.tone === "err" || next.undo ? queued : null });
  },

  dismiss: (id) => {
    const cur = get().toast;
    if (!cur || (id !== undefined && cur.id !== id)) return;
    cur.onDismiss?.(true);
    if (cur.undo && !get().undoing) releasePush();
    const queued = get().queued;
    set({ toast: queued, queued: null });
  },

  runUndo: async () => {
    const cur = get().toast;
    if (!cur?.undo || get().undoing) return;
    // Плашку убираем сразу: второй клик не должен отменить дважды.
    set({ toast: null, undoing: true });
    try {
      await cur.undo();
      // Пока шла запись, пользователь мог уже выполнить новое действие.
      if (!get().toast) get().show(cur.restoreMessage ?? cur.undoMessage ?? "Отменено");
    } catch {
      get().show(cur.restoreMessage ? "Не удалось восстановить данные. Проверьте изменения." : "Не удалось отменить действие. Проверьте изменения.", {
        tone: "err", aboveModal: true,
      });
    } finally {
      set({ undoing: false });
      if (!get().toast?.undo) releasePush();
    }
  },
}));

/** Короткий вызов из обработчиков. */
export function toast(text: string, opts?: ToastOptions): void {
  useToastStore.getState().show(text, opts);
}

/** Пока доступна отмена, правок нет даже в очереди других вкладок.
 * Если другая плашка вытеснила эту до конца отсчёта, запись отменяется. */
export function waitForUndoWindow(text: string): Promise<boolean> {
  if (!useDisplayStore.getState().undoSeconds) return Promise.resolve(true);
  return new Promise((resolve) => {
    toast(text, { undo: () => resolve(false), onDismiss: resolve });
  });
}
