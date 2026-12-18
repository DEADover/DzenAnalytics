import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useEscapeLayer } from "../lib/escapeStack";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { popSurfaceProps, usePresence } from "../hooks/usePresence";

/**
 * Метка всплывающей поверхности.
 *
 * Всплывающие списки живут в портале на `body`, то есть в дереве они не внутри
 * окна, которое их открыло, — и отличить «прокрутили список внутри окна» от
 * «прокрутили страницу под окном» по `contains` нельзя. Метка это и решает:
 * любая поверхность, помеченная ею, считается своей.
 */
export const SURFACE_ATTR = "data-popover-surface";

interface Props {
  open: boolean;
  /** Trigger element to position against. Put it on the trigger's WRAPPER, not
   *  inside a <Tooltip> (Tooltip clones the child and overrides its ref). */
  anchorRef: RefObject<HTMLElement | null>;
  /** Переместить меню вместе с полем, если соседние строки изменили высоту списка. */
  layoutRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Which horizontal edge aligns with the anchor. Default "left". */
  align?: "left" | "right";
  /** Force the popover width to equal the anchor's width (dropdowns/selects). */
  matchWidth?: boolean;
  /** Для широкого поля выбора растягиваем меню, у узкого сохраняем место для поиска. */
  minWidth?: number;
  /** Если снизу помещается рабочая часть списка, оставляем его под полем. */
  preferBelow?: boolean;
  /** Переводим фокус после измерения, когда меню уже не скрыто. */
  initialFocus?: string;
  /** Choose the roomier side once and let its contents scroll when needed. */
  fitResizableContent?: boolean;
  /** Точка внутри якоря. При прокрутке меню следует за строкой. */
  anchorPoint?: { x: number; y: number; underAppHeader?: boolean };
  /** Закрывать по клику снаружи, пропуская сам клик на страницу. */
  nonModal?: boolean;
  /** Styling for the popover surface (e.g. "card p-1"). */
  className?: string;
  children: ReactNode;
}

/**
 * Anchored popover / menu rendered in a portal on <body> with FIXED
 * positioning — so it's never clipped by a card, an `overflow-hidden` wrapper,
 * or the viewport edge. It flips ABOVE the trigger when there isn't room below,
 * clamps horizontally into the viewport, closes on outside-click / scroll /
 * resize, and measures its own size first (rendered hidden) so the flip
 * decision uses the real height.
 */
export function Popover({
  open,
  anchorRef,
  layoutRef,
  onClose,
  align = "left",
  matchWidth,
  minWidth = 0,
  preferBelow = false,
  initialFocus,
  fitResizableContent = false,
  anchorPoint,
  nonModal = false,
  className,
  children,
}: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; bottom?: number; maxHeight?: number; width?: number; up: boolean } | null>(
    null
  );
  // Закрытое окно ещё доигрывает уход — до этого оно в дереве.
  const { mounted, closing, openKey } = usePresence(open);
  const underAppHeader = anchorPoint?.underAppHeader ?? false;

  useLayoutEffect(() => {
    // Сбрасывать `pos` не нужно: список живёт только при `open`, а при
    // следующем открытии `useLayoutEffect` пересчитает координаты ДО того,
    // как браузер нарисует кадр, — старое значение показать некому. Лишний
    // сброс стоил перерисовки на каждом закрытии.
    if (!open) return;
    const anchor = anchorRef.current;
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    const header = underAppHeader || preferBelow ? document.querySelector(".app-header") : null;
    const update = () => {
      const rect = anchor.getBoundingClientRect();
      if (header && rect.bottom <= header.getBoundingClientRect().bottom) {
        onClose();
        return;
      }
      const x = rect.left + (anchorPoint?.x ?? 0);
      const y = rect.top + (anchorPoint?.y ?? 0);
      const a = anchorPoint ? { left: x, right: x, top: y, bottom: y, width: 0 } : rect;
      const width = matchWidth ? (minWidth ? Math.min(window.innerWidth - 16, Math.max(minWidth, a.width)) : a.width) : menu.offsetWidth;
      const left = align === "right" ? a.right - width : a.left;
      const below = window.innerHeight - a.bottom - 12;
      const above = a.top - (header?.getBoundingClientRect().bottom ?? 0) - 12;
      const up = fitResizableContent
        ? above > below && (!preferBelow || below < Math.min(244, menu.scrollHeight))
        : below < menu.offsetHeight;
      setPos({
        left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
        top: up && !fitResizableContent ? Math.max(8, a.top - menu.offsetHeight - 4) : a.bottom + 4,
        bottom: fitResizableContent && up ? window.innerHeight - a.top + 4 : undefined,
        maxHeight: fitResizableContent ? Math.max(0, up ? above : below) : undefined,
        width: matchWidth ? width : undefined,
        up,
      });
    };
    update();
    if (layoutRef?.current && !anchorPoint) {
      const observer = new ResizeObserver(update);
      observer.observe(layoutRef.current);
      return () => observer.disconnect();
    }
    if (anchorPoint) {
      const visibility = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) onClose();
      });
      visibility.observe(anchor);
      window.addEventListener("scroll", update, true);
      return () => {
        visibility.disconnect();
        window.removeEventListener("scroll", update, true);
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, align, matchWidth, minWidth, preferBelow, fitResizableContent, anchorPoint, underAppHeader, layoutRef]);

  const positioned = !!pos;
  useLayoutEffect(() => {
    if (open && positioned && initialFocus) {
      menuRef.current?.querySelector<HTMLElement>(initialFocus)?.focus({ preventScroll: true });
    }
  }, [open, positioned, initialFocus]);

  useEffect(() => {
    if (!open) return;
    // Где был якорь, когда окно открылось. Прокрутка, после которой он стоит
    // на месте, окно не закрывает: так бывает, когда содержимое страницы под
    // окном перестроилось и браузер подровнял прокрутку на пиксель-другой —
    // подсказка быстрого поиска от этого мигала и пропадала.
    const start = anchorRef.current?.getBoundingClientRect();
    const close = (e?: Event) => {
      // Окно приклеено к якорю на момент открытия: уехал якорь — уехало и оно,
      // поэтому прокрутка страницы его закрывает. Но прокрутка ВНУТРИ него
      // самого или внутри списка, который оно открыло, якоря не двигает.
      // Обработчик висит в фазе перехвата и ловит любую прокрутку в документе,
      // из-за чего листание списка счетов в настройках бюджета захлопывало сами
      // настройки.
      const target = e?.target;
      if (target instanceof Element && target.closest(`[${SURFACE_ATTR}]`)) return;
      // Прокрутка, которая якорь не двигает, — тоже не повод закрываться:
      // таблица бюджета, пролистанная вбок к текущему месяцу после смены
      // настройки, захлопывала окно настроек, хотя его кнопка стояла на месте.
      // Двигают якорь только прокрутка документа и его собственных предков.
      const anchor = anchorRef.current;
      if (target instanceof Element && anchor && !target.contains(anchor)) return;
      const now = anchor?.getBoundingClientRect();
      if (start && now && Math.abs(now.top - start.top) < 1 && Math.abs(now.left - start.left) < 1)
        return;
      onClose();
    };
    // Изменился размер окна — якорь наверняка переехал, тут закрываем без
    // разбора, кто источник.
    const onResize = () => onClose();
    if (!anchorPoint) window.addEventListener("scroll", close, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, onClose, anchorRef, anchorPoint]);
  // Escape — только верхнему слою: окно под списком остаётся (lib/escapeStack).
  useEscapeLayer(open, onClose);
  useEffect(() => {
    if (!open || !nonModal) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) onClose();
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => document.removeEventListener("pointerdown", dismissOutside, true);
  }, [open, nonModal, onClose]);

  if (!mounted) return null;
  const origin = pos?.up ? (align === "right" ? "up-right" : "up") : align === "right" ? "right" : "down";
  const surface = (
    <div
      ref={menuRef}
      {...{ [SURFACE_ATTR]: "" }}
      key={openKey}
      {...popSurfaceProps(closing, origin)}
      className={clsx(underAppHeader ? "absolute pointer-events-auto" : "fixed z-[80]", className)}
      style={
        pos
          ? {
              left: pos.left,
              top: pos.bottom !== undefined ? undefined : underAppHeader ? `calc(${pos.top}px - var(--app-header-h))` : pos.top,
              bottom: pos.bottom,
              maxHeight: pos.maxHeight,
              width: pos.width,
            }
          : { left: -9999, top: 0, visibility: "hidden" }
      }
    >
      {children}
    </div>
  );
  return createPortal(
    <>
      {/* Уходящее окно кликов уже не перехватывает — щит снимается сразу. */}
      {!closing && !nonModal && <div className="fixed inset-0 z-[70]" onClick={onClose} />}
      {underAppHeader ? (
        // Обрезаем меню по краю шапки, в том числе под её полупрозрачным стеклом.
        <div className="pointer-events-none fixed inset-x-0 bottom-0 top-[var(--app-header-h)] z-[80] overflow-hidden">
          {surface}
        </div>
      ) : surface}
    </>,
    document.body
  );
}
