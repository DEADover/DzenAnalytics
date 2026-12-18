import { useEffect, useRef } from "react";
import { AlertTriangle, X } from "lucide-react";
import clsx from "clsx";
import { useConfirmStore } from "../store/useConfirmStore";
import { Modal, ModalFooter } from "./Modal";

/**
 * Application-wide replacement for `window.confirm`. Renders nothing
 * when the confirm store is closed; otherwise renders a centred
 * `Modal` over every other window.
 *
 * Mount this ONCE in the root layout (App.tsx). All `confirm()` calls
 * from anywhere in the app re-use this single instance — no Provider
 * needed, no per-page boilerplate.
 *
 * Keyboard:
 *   • Escape → cancel
 *   • Enter  → confirm  (Cmd/Ctrl+Enter also) — кроме случая, когда фокус
 *     стоит на «Отмена» или крестике: тогда Enter нажимает их
 * Backdrop click → cancel.
 * Confirm button is autofocused, so Enter "just works".
 */
export function ConfirmDialog() {
  const isOpen = useConfirmStore((s) => s.isOpen);
  const options = useConfirmStore((s) => s.options);
  const close = useConfirmStore((s) => s.close);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);

  // Keyboard handlers (Escape, Enter) registered while the dialog is
  // mounted. Trap them at window level so they win over any other
  // handlers (e.g. EditTransactionModal's Escape).
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        // Escape = закрыть без выбора (не путать с кнопкой «Нет»/«Отмена»).
        close(null);
      } else if (e.key === "Enter") {
        // Don't hijack Enter when the user is typing in an input/
        // textarea — they'd lose mid-edit context. Anywhere else,
        // Enter = confirm.
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        // Фокус на другой кнопке окна («Отмена», крестик) — Enter нажимает
        // её, а не подтверждает: иначе «Отмена» с клавиатуры удаляла бы.
        const confirmBtn = confirmBtnRef.current;
        const button = target?.closest("button, a");
        if (button && button !== confirmBtn && confirmBtn?.closest('[role="dialog"]')?.contains(button)) {
          return;
        }
        e.stopPropagation();
        // Без этого Enter ещё и «нажал» бы кнопку под фокусом вторым действием.
        e.preventDefault();
        close(true);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isOpen, close]);

  // Фокус — на кнопку подтверждения, чтобы Enter сразу срабатывал. Вернуть
  // его туда, откуда открыли (например, на кнопку удаления в строке), —
  // забота `Modal`.
  useEffect(() => {
    if (!isOpen) return;
    const t = setTimeout(() => confirmBtnRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [isOpen]);

  if (!isOpen || !options) return null;

  const tone = options.tone || "primary";
  const confirmClass =
    tone === "danger" ? "btn-danger" : tone === "warning" ? "btn-warn" : "btn-primary";

  return (
    <Modal
      onClose={() => close(null)}
      layer="confirm"
      tone={tone === "danger" ? "danger" : tone === "warning" ? "warning" : "default"}
      // Шире обычной ступени: длинный текст в узкой колонке уходил вниз
      // простынёй, и окно переставало помещаться по высоте.
      width="xl"
      initialFocus={false}
      label={options.title || "Подтверждение"}
      describedBy="confirm-dialog-message"
    >
      {/* Вопрос заголовком, последствие строкой ниже — без черты между ними:
          это одна мысль, а не шапка и содержимое. */}
      <div className={clsx("flex gap-3 p-5 pb-3", options.fullWidthMessage
        ? "items-center shrink-0 max-sm:px-3 max-sm:gap-2" : "items-start")}>
        <div
          className={clsx(
            "shrink-0 w-8 h-8 rounded-full flex items-center justify-center",
            tone === "danger"
              ? "bg-expense/10 text-expense"
              : tone === "warning"
                ? "bg-warn/10 text-warn"
                : "bg-accent/10 text-accent"
          )}
        >
          {options.icon ?? <AlertTriangle className="w-4 h-4" />}
        </div>
        <div className="flex-1 min-w-0">
          {options.title && (
            <div className={clsx("font-semibold text-text break-words", !options.fullWidthMessage && "mb-1")}>{options.title}</div>
          )}
          {/* Каждый абзац через \n — своей строкой. */}
          {!options.fullWidthMessage && <div
            id="confirm-dialog-message"
            className="text-sm text-muted whitespace-pre-line break-words max-h-[45dvh] overflow-y-auto"
          >
            {options.message}
          </div>}
        </div>
        <button
          type="button"
          onClick={() => close(null)}
          className={clsx("btn-icon shrink-0 -mr-1.5", !options.fullWidthMessage && "-mt-1")}
          aria-label="Закрыть"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      {options.fullWidthMessage && (
        <div id="confirm-dialog-message" className="min-h-0 overflow-y-auto px-5 max-sm:px-3 pb-4 text-sm text-text [overflow-wrap:anywhere]">
          {options.message}
        </div>
      )}

      {/* Главное действие справа — как привыкли по macOS, iOS и вебу. */}
      <ModalFooter className={clsx("bg-panel2/40", options.fullWidthMessage &&
        "max-sm:px-3 max-sm:flex-wrap max-[375px]:[&>button]:px-2 max-[375px]:[&>button]:text-xs")}>
        <button type="button" onClick={() => close(false)} className="btn-ghost text-sm">
          {options.cancelLabel || "Отмена"}
        </button>
        <button
          ref={confirmBtnRef}
          type="button"
          onClick={() => close(true)}
          className={confirmClass + " text-sm"}
        >
          {options.confirmLabel || "Подтвердить"}
        </button>
      </ModalFooter>
    </Modal>
  );
}
