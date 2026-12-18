import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useEscapeLayer } from "../lib/escapeStack";
import { createPortal } from "react-dom";
import { popSurfaceProps, usePresence } from "../hooks/usePresence";
import { useScrollLock } from "../hooks/useScrollLock";
import { HelpCircle } from "lucide-react";
import clsx from "clsx";
import { SURFACE_ATTR } from "./Popover";

/** ПРЕДЕЛ ширины панели, а не сама ширина: короткое пояснение в одну строку
 *  растягивалось на весь предел и выглядело нелепо рядом со своим значком.
 *  Панель считается по содержимому и упирается в этот предел.
 *
 *  40rem были явно много: строка при 12px набирала под сто двадцать знаков —
 *  вдвое больше удобной длины, глаз не находил начало следующей строки. Но и
 *  26rem оказались тесноваты: длинное пояснение вытягивалось в узкий столбец
 *  во весь экран и накрывало собой то, к чему относится. 30rem — около
 *  восьмидесяти знаков в строке: ещё комфортно читать, но панель заметно ниже. */
const WIDTH = 480; // 30rem
const MARGIN = 8;

/** Сколько места снизу считаем достаточным, чтобы раскрыться вниз.
 *
 *  Без порога решение принималось перевесом в считанные пиксели: снизу 315,
 *  сверху 325 — и панель уезжала вверх, накрывая пол-страницы, хотя вниз она
 *  помещалась почти целиком. Панель прокручивается внутри себя, так что «вниз»
 *  работает всегда; вверх идём, только когда снизу и правда негде — кнопка у
 *  самого низа экрана. */
const MIN_BELOW = 240;

/**
 * Знак вопроса, раскрывающий объяснение «как это считается».
 *
 * Одна разметка на весь сервис: раньше она была скопирована в справочники и в
 * «Динамику», и ширина у них уже начала расходиться. Текст — `children`, чтобы
 * в объяснении можно было выделять названия кнопок и колонок.
 *
 * Панель рисуется порталом с фиксированными координатами и прижимается к краям
 * экрана: якорь бывает и у левого края (в «Аномалиях» знак вопроса уезжает под
 * заголовок), и панель в 640px, привязанная к правому краю кнопки, уходила бы
 * за пределы окна. Тот же приём, что у `Tooltip`.
 */
export function InfoPopover({
  label = "Как это считается",
  tone = "default",
  focusable = true,
  preferAbove = false,
  lockScroll = false,
  children,
}: {
  /** Подпись кнопки — она же в подсказке при наведении. */
  label?: string;
  /** `expense` — знак красный: с тем, что он поясняет, сейчас что-то не так. */
  tone?: "default" | "expense";
  /**
   * `false` — копия в двойнике липкой шапки: до неё не дотягивается Tab, а
   * клик не оставляет фокус внутри `aria-hidden`-поддерева.
   */
  focusable?: boolean;
  /** Для подписей полей, когда важно оставить видимым само значение. */
  preferAbove?: boolean;
  /** Пока пояснение открыто, прокручивается только его содержимое. */
  lockScroll?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number; up: boolean } | null>(
    null
  );
  const { mounted, closing, openKey } = usePresence(open);
  useScrollLock(open && lockScroll);

  useLayoutEffect(() => {
    // Сбрасывать `pos` не нужно: список живёт только при `open`, а при
    // следующем открытии `useLayoutEffect` пересчитает координаты ДО того,
    // как браузер нарисует кадр, — старое значение показать некому. Лишний
    // сброс стоил перерисовки на каждом закрытии.
    if (!open) return;
    const place = () => {
      const a = btnRef.current?.getBoundingClientRect();
      if (!a) return;
      // Размеры без scale анимации, иначе при первом скролле край панели сдвигается.
      const panel = panelRef.current;
      const h = panel?.offsetHeight ?? 0;
      const vw = window.innerWidth || WIDTH + MARGIN * 2;
      const vh = window.innerHeight || 0;
      // Ширину берём измеренную: панель теперь по содержимому, и правый край
      // выравнивается по кнопке только если считать по факту, а не по пределу.
      const width = Math.min(panel?.offsetWidth || WIDTH, vw - MARGIN * 2);
      // По умолчанию — правым краем к кнопке; если не влезает, прижимаем к краю.
      const left = Math.min(Math.max(a.right - width, MARGIN), vw - width - MARGIN);
      // ВНИЗ по умолчанию — так панель не накрывает собой то, к чему относится,
      // и знак вопроса остаётся на виду. Раньше правило было «не помещается
      // снизу — открываем вверх», и длинное пояснение уезжало под потолок,
      // закрывая заголовок и кнопки страницы.
      const below = a.bottom + 6;
      const spaceBelow = vh > 0 ? vh - below - MARGIN : h;
      const spaceAbove = a.top - 6 - MARGIN;
      // Наверх уходим, только когда снизу СОВСЕМ негде (кнопка у нижнего края)
      // и сверху места больше. Во всех остальных случаях — вниз, а слишком
      // длинное содержимое прокручивается внутри панели.
      const flip = (preferAbove && spaceAbove >= h) ||
        (vh > 0 && spaceBelow < MIN_BELOW && spaceAbove > spaceBelow);
      const top = flip ? Math.max(MARGIN, a.top - Math.min(h, spaceAbove) - 6) : below;
      setPos({ left, top, maxH: Math.max(120, flip ? spaceAbove : spaceBelow), up: flip });
    };
    place();
    if (!lockScroll) window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, preferAbove, lockScroll]);

  // Escape закрывает панель. Клика мимо мало: с клавиатуры её было не убрать
  // вовсе, а по всему сервису Escape закрывает любой слой поверх страницы —
  // и здесь он должен работать так же.
  // Только верхнему слою: пояснение в окне закрывается, окно — нет.
  useEscapeLayer(open, () => {
    setOpen(false);
    // Возвращаем фокус на знак вопроса — иначе он повисает в пустоте.
    btnRef.current?.focus();
  });

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={label}
        title={label}
        tabIndex={focusable ? undefined : -1}
        onMouseDown={focusable ? undefined : (e) => e.preventDefault()}
        className={clsx(
          "btn-icon btn-icon-sm shrink-0",
          open
            ? "text-accent bg-accent/10"
            : tone === "expense" && "text-expense hover:text-expense hover:bg-expense/10"
        )}
      >
        {/* 16px, а не 20: рядом со строкой в 14px значок в 20px оказывался выше
            самой строки, а вместе с отступами кнопка выходила 32×32 — заметно
            крупнее того, что ею поясняется. По всему сервису значки в строке
            набраны в 16px, знак вопроса выбивался один. Отступ ужат до 4px,
            область нажатия остаётся 24×24. */}
        <HelpCircle className="w-4 h-4" />
      </button>
      {mounted &&
        createPortal(
          <>
            {!closing && <div className="fixed inset-0 z-[90]" onClick={() => setOpen(false)} />}
            <div
              ref={panelRef}
              key={openKey}
              {...popSurfaceProps(closing, pos?.up ? "up-right" : "right")}
              // Своя прокрутка панели не должна закрывать окно, из которого
              // её открыли (настройки режима правила — это `Popover`).
              {...{ [SURFACE_ATTR]: "" }}
              role="dialog"
              aria-label={label}
              className="fixed z-[91] w-max max-w-[min(30rem,calc(100vw-1rem))] overflow-y-auto border border-border rounded-xl bg-panel p-4 shadow-xl space-y-2.5 text-xs text-muted leading-relaxed"
              style={{
                left: pos?.left ?? -9999,
                top: pos?.top ?? -9999,
                // Предел высоты ставим ТОЛЬКО после замера: до него панель
                // должна вырасти во всю свою высоту, иначе мерить нечего и
                // она сама себя обрежет по стартовому пределу.
                maxHeight: pos ? pos.maxH : undefined,
                visibility: pos ? "visible" : "hidden",
              }}
            >
              {children}
            </div>
          </>,
          document.body
        )}
    </>
  );
}

/** Выделение внутри объяснения — название кнопки, колонки, порога. */
export function InfoTerm({ children }: { children: ReactNode }) {
  return <strong className="text-text">{children}</strong>;
}
