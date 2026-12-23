import { useEffect, useState } from "react";
import { AlertTriangle, Check, Lightbulb, Undo2, X } from "lucide-react";
import { pluralRu } from "../lib/plural";
import { useSmoothNavigate } from "../hooks/useSmoothNavigate";
import { setPendingRulePrefill } from "../lib/ruleFromTransaction";
import { useToastStore, type Toast } from "../store/useToastStore";
import { popSurfaceProps, usePresence } from "../hooks/usePresence";

/** Шаг отсчёта: кольцо и число секунд обновляются десять раз в секунду. */
const TICK_MS = 100;

/**
 * Плашка-отклик внизу по центру: «Операция удалена · Отменить», итог
 * синхронизации и отправки, «Дзен-мани подключён».
 *
 * Ставится ОДИН раз в корне приложения. Центр — туда смотрят после действия,
 * и там же стоит панель выделения; пока она видна, плашка встаёт над ней
 * (`--selection-stack`, см. SelectionBar).
 *
 * Слой — над шторкой операций (z-50), но ПОД окнами (z-60): открытое окно
 * правки плашка не заслоняет, она ждёт за ним.
 *
 * У плашки с отменой — кольцо-отсчёт с числом секунд: видно, сколько ещё
 * можно передумать. Пока на плашку наведена мышь, отсчёт стоит: человек
 * тянется к «Отменить», и исчезнуть у него из-под курсора было бы нечестно.
 * ⌘Z (Ctrl+Z) вне полей ввода — то же «Отменить».
 */
export function Toaster() {
  const navigate = useSmoothNavigate();
  const current = useToastStore((s) => s.toast);
  const undoing = useToastStore((s) => s.undoing);
  const dismiss = useToastStore((s) => s.dismiss);
  const runUndo = useToastStore((s) => s.runUndo);

  // Уходящая плашка дорисовывается со своим текстом, хотя в сторе её уже нет.
  const [shown, setShown] = useState<Toast | null>(current);
  const [hover, setHover] = useState(false);
  // Сколько осталось, мс. Свой счёт, а не таймер на весь срок: его надо
  // останавливать на наведении и показывать.
  const [left, setLeft] = useState(current?.duration ?? 0);
  if (current && current !== shown) {
    setShown(current);
    if (current.id !== shown?.id || !current.undo) setLeft(current.duration);
    // Прежняя плашка снята из-под курсора — «уход мыши» она уже не получит.
    if (current.id !== shown?.id) setHover(false);
  }
  const { mounted, closing } = usePresence(!!current);

  useEffect(() => {
    if (!current || hover || (current.undo && undoing)) return;
    const t = window.setInterval(() => setLeft((l) => l - TICK_MS), TICK_MS);
    return () => window.clearInterval(t);
  }, [current, hover, undoing]);
  useEffect(() => {
    if (current && left <= 0) dismiss(current.id);
  }, [current, left, dismiss]);

  // ⌘Z / Ctrl+Z — отменить, пока плашка с отменой на экране. В поле ввода
  // клавиша остаётся полю: там она отменяет набранный текст.
  const undoable = !!current?.undo && !undoing;
  useEffect(() => {
    if (!undoable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "z" && e.code !== "KeyZ") return;
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      const ae = document.activeElement as HTMLElement | null;
      if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.isContentEditable)) return;
      e.preventDefault();
      void runUndo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undoable, runUndo]);

  if (!mounted || !shown) return null;
  const undoLabel = shown.restoreMessage ? "Восстановить" : "Отменить";
  return (
    // Внешний слой только ставит плашку по центру: сдвиг на середину через
    // `transform` спорил бы с анимацией появления, которая тоже им двигает.
    <div
      className={`fixed inset-x-0 flex justify-center px-4 pointer-events-none ${shown.aboveModal ? "z-[65]" : "z-[55]"}`}
      style={{ bottom: "calc(var(--selection-stack, 0px) + 1.25rem)" }}
    >
      <div
        // Ключ — номер плашки: новая сменяет прежнюю заметно, а не подменой текста.
        key={shown.id}
        {...popSurfaceProps(closing, "up")}
        data-toast
        role="status"
        aria-live="polite"
        // После закрытия формы плашка может появиться прямо под кнопкой
        // сохранения. Неподвижный курсор не должен блокировать автоотправку.
        onPointerMove={(event) => {
          if (event.pointerType === "mouse" && !hover) setHover(true);
        }}
        onPointerLeave={() => setHover(false)}
        className="pointer-events-auto rounded-xl border border-border bg-panel shadow-xl pl-3 pr-1.5 py-1.5 text-sm text-text max-w-[min(30rem,100%)]"
      >
        <div className="flex items-center gap-3">
          {shown.undo && <Countdown left={Math.max(0, left)} total={shown.duration} paused={hover} />}
          {/* Итог — значком тона, как прежде у плашки синхронизации в шапке. */}
          {!shown.undo && shown.tone === "ok" && (
            <Check className="w-4 h-4 shrink-0 text-income" aria-hidden />
          )}
          {!shown.undo && shown.tone === "err" && (
            <AlertTriangle className="w-4 h-4 shrink-0 text-expense" aria-hidden />
          )}
          <span className={`min-w-0 [overflow-wrap:anywhere] py-1 ${shown.undo || shown.tone ? "" : "pl-0.5"}`}>
            {shown.text}
            {shown.detail && <span className="block text-xs text-muted">{shown.detail}</span>}
          </span>
          {shown.action && (
            <button type="button" className="btn-ghost text-sm text-accent shrink-0"
              onClick={() => {
                dismiss(shown.id);
                shown.action?.run();
              }}>
              {shown.action.label}
            </button>
          )}
          {shown.undo && (
            <button
              type="button"
              className="btn-ghost text-sm shrink-0"
              onClick={() => void runUndo()}
              disabled={undoing}
              title={`${undoLabel} (⌘Z или Ctrl+Z)`}
            >
              <Undo2 className="w-3.5 h-3.5" aria-hidden />
              {undoLabel}
            </button>
          )}
          {!shown.onDismiss && <button
            type="button"
            className="btn-icon btn-icon-sm shrink-0"
            onClick={() => dismiss(shown.id)}
            aria-label="Закрыть"
          >
            <X className="w-3.5 h-3.5" aria-hidden />
          </button>}
        </div>
        {shown.rule && (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-2 pb-1 pr-1.5">
            <div className="flex min-w-0 flex-1 basis-36 items-center gap-2">
              <Lightbulb className="size-4 shrink-0 text-accent" aria-hidden />
              <div className="min-w-0">
                <div className="text-xs text-muted">{shown.rule.field === "category" ? "Меняли категорию" : "Меняли имя"} {shown.rule.count} {pluralRu(shown.rule.count, ["раз", "раза", "раз"])}</div>
                <div className="line-clamp-2 [overflow-wrap:anywhere]">{shown.rule.matchValue} → {shown.rule.to}</div>
              </div>
            </div>
            <button type="button" className="btn-primary text-sm ml-auto" disabled={!current || undoing}
              onClick={() => {
                if (!shown.rule || useToastStore.getState().toast !== shown) return;
                setPendingRulePrefill(shown.rule.draft);
                dismiss(shown.id);
                navigate("/rules");
              }}>
              Создать правило
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Кольцо, которое убывает к нулю, и число оставшихся секунд в нём. На паузе
 * (мышь на плашке) кольцо бледнеет: отсчёт стоит.
 */
function Countdown({ left, total, paused }: { left: number; total: number; paused: boolean }) {
  const r = 9;
  const c = 2 * Math.PI * r;
  const share = total > 0 ? left / total : 0;
  const seconds = Math.ceil(left / 1000);
  return (
    <span
      className="relative w-6 h-6 shrink-0 grid place-items-center"
      data-countdown={seconds}
      aria-label={`Осталось ${seconds} с`}
      role="timer"
    >
      <svg viewBox="0 0 24 24" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="12" cy="12" r={r} fill="none" strokeWidth="2" className="stroke-border" />
        <circle
          cx="12"
          cy="12"
          r={r}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - share)}
          className={`stroke-accent transition-[stroke-dashoffset,opacity] duration-100 ease-linear ${paused ? "opacity-40" : ""}`}
        />
      </svg>
      <span className="relative text-[11px] font-semibold tabular-nums leading-none">{seconds}</span>
    </span>
  );
}
