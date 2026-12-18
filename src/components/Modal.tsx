import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEventHandler,
  type ReactNode,
} from "react";
import { SURFACE_ATTR } from "./Popover";
import { useEscapeLayer } from "../lib/escapeStack";
import { createPortal } from "react-dom";
import { X, type LucideIcon } from "lucide-react";
import clsx from "clsx";
import { ScrollTopButton } from "./ScrollTopButton";
import { dropGhost, leaveGhost } from "../lib/exitGhost";

/**
 * Модальное окно — одна оболочка на весь сервис.
 *
 * Прежде каждое окно собирало её само, и за два десятка копий они разошлись:
 * радиус 12 и 16, тень `xl` и `2xl`, высота 85, 88 и 90 % экрана, крестик без
 * полей — шестнадцать пикселей, в которые трудно попасть. Хуже того, каждое
 * окно слушало Escape на `window`, и у вложенных (редактор операции поверх
 * списка правок) одно нажатие закрывало оба — окна поверх приходилось
 * проверять вручную, а где забыли, так и закрывалось.
 *
 * Здесь: Escape закрывает только верхнее окно; клик мимо — только если и
 * нажали, и отпустили на подложке (выделение текста, закончившееся за краем
 * окна, его не закрывает); фокус уходит в окно и возвращается туда, откуда
 * пришёл. Пока идёт работа (`busy`), окно не закрывается ничем.
 *
 * Вид — по дизайн-системе: радиус 16, кант, тень `2xl`, поля 20 / 16.
 */

const WIDTH = {
  md: "max-w-md",
  lg: "max-w-lg",
  xl: "max-w-xl",
  "2xl": "max-w-2xl",
  "3xl": "max-w-3xl",
  "5xl": "max-w-5xl",
  "7xl": "max-w-7xl",
} as const;

/** Что может получить фокус с клавиатуры — для круга Tab внутри окна. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/** Открытые окна — пока есть хоть одно, под ними выключено размытие. Escape — в `lib/escapeStack`. */
const stack: string[] = [];

/**
 * Когда закрылось последнее окно. Окно, открытое в ТОМ ЖЕ кадре, — это смена
 * одного окна другим (листание операций стрелками: карточка пересоздаётся с
 * ключом новой операции), и подложка у него не проявляется заново.
 */
let lastClosed = { id: "", at: -Infinity };
/** Окно открылось не позже стольких мс после закрытия другого — это замена. */
const SWAP_MS = 50;

interface ModalCtx {
  titleId: string;
  onClose: () => void;
  busy: boolean;
}
const Ctx = createContext<ModalCtx | null>(null);

export function Modal({
  onClose,
  busy = false,
  width = "lg",
  side = false,
  label,
  describedBy,
  tone = "default",
  layer = "modal",
  initialFocus = true,
  closeOnEscape = true,
  onKeyDown,
  className,
  tourId,
  children,
}: {
  onClose: () => void;
  /** Идёт работа — Escape, клик мимо и крестик не закрывают окно. */
  busy?: boolean;
  width?: keyof typeof WIDTH;
  side?: boolean;
  /** Подпись для скринридера, если в окне нет `ModalHeader`. */
  label?: string;
  /** id текста, поясняющего окно, — у подтверждений это вопрос целиком. */
  describedBy?: string;
  /** Кант цветом риска — у подтверждений опасных действий. */
  tone?: "default" | "danger" | "warning";
  /** `confirm` — над всеми окнами: подтверждение спрашивают и из них. */
  layer?: "modal" | "confirm";
  /**
   * Переводить фокус в окно. Отключают, когда фокус ставит само окно —
   * например, на кнопку подтверждения.
   */
  initialFocus?: boolean;
  /**
   * Закрываться по Escape. Выключают, пока внутри открыт свой редактор: там
   * этой клавишей закрываются списки и календарь, и окно уезжало бы с ними.
   */
  closeOnEscape?: boolean;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  /** Доп. классы окна: фиксированная высота и т. п. */
  className?: string;
  /** Метка для обучения (`data-tour`) — окно подсвечивает тур. */
  tourId?: string;
  children: ReactNode;
}) {
  const id = useId();
  const titleId = `${id}-title`;
  const panelRef = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  // Подложка проявляется при открытии окна, но не при его замене: иначе
  // листание операций стрелками гасило экран до прозрачного и снова
  // затемняло на каждой операции — экран моргал. Решается до отрисовки
  // кадра: закрытие старого окна в этом же обновлении уже учтено.
  const backdropRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Своё же закрытие не в счёт: в разработке React монтирует эффекты
    // дважды, и окно «закрывалось» перед собственным открытием.
    dropGhost(id);
    if (lastClosed.id !== id && performance.now() - lastClosed.at < SWAP_MS) {
      // Замена окна — ни ухода старого, ни появления нового: карточка
      // просто меняет содержимое на месте.
      dropGhost();
      backdropRef.current?.classList.remove("animate-fade");
      panelRef.current?.classList.remove("animate-modal-in");
    }
    const backdrop = backdropRef.current;
    return () => {
      lastClosed = { id, at: performance.now() };
      leaveGhost(backdrop, id);
    };
  }, [id]);
  // Свежие значения для слушателя, который вешается один раз.
  const latest = useRef({ onClose, busy, closeOnEscape });
  useEffect(() => {
    latest.current = { onClose, busy, closeOnEscape };
  });

  useEffect(() => {
    stack.push(id);
    // Пока открыто хоть одно окно, размытие под ним выключено (см.
    // `.modal-open` в index.css): иначе Chromium на действиях и прокрутке в
    // окне перерисовывал стекло шапки под затемнением и моргал белым.
    document.documentElement.classList.add("modal-open");
    return () => {
      const i = stack.lastIndexOf(id);
      if (i >= 0) stack.splice(i, 1);
      if (stack.length === 0) document.documentElement.classList.remove("modal-open");
    };
  }, [id]);

  // Escape — общим стеком слоёв: список или календарь, открытый в окне,
  // закрывается первым, окно — следующим нажатием. Занятое окно клавишу
  // забирает, но не закрывается.
  useEscapeLayer(true, () => {
    const { busy: isBusy, closeOnEscape: canEscape, onClose: close } = latest.current;
    if (!isBusy && canEscape) close();
  });

  // Tab ходит по кругу внутри верхнего окна: раньше после последней кнопки
  // фокус уходил на страницу под затемнением, и с клавиатуры было не понять,
  // где он. Списки и календарь, открытые из окна, живут в портале — там Tab
  // остаётся их делом.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || stack[stack.length - 1] !== id) return;
      const panel = panelRef.current;
      if (!panel) return;
      const active = document.activeElement;
      if (active instanceof Element && !panel.contains(active) && active.closest(`[${SURFACE_ATTR}], [role="dialog"]`))
        return;
      const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
      if (items.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const inside = active instanceof Node && panel.contains(active);
      if (e.shiftKey && (!inside || active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || active === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [id]);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // Поле с `autoFocus` уже забрало фокус — не отнимаем его.
    const t = initialFocus
      ? setTimeout(() => {
          const panel = panelRef.current;
          if (panel && !panel.contains(document.activeElement)) panel.focus();
        }, 30)
      : undefined;
    return () => {
      clearTimeout(t);
      if (prev && document.contains(prev)) prev.focus();
    };
    // Только при открытии и закрытии окна.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <div
      ref={backdropRef}
      className={clsx(
        // Подложка — ровное затемнение без размытия: `backdrop-blur` на весь
        // экран поверх графиков заставлял Chromium на кадр показывать белый
        // фон корня при открытии.
        "fixed inset-0 flex items-center p-4 bg-black/50 animate-fade",
        side ? "justify-end" : "justify-center",
        layer === "confirm" ? "z-[100]" : "z-[60]"
      )}
      onMouseDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && downOnBackdrop.current && !busy) onClose();
        downOnBackdrop.current = false;
      }}
    >
      <div
        ref={panelRef}
        data-tour={tourId}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        data-exit-panel
        aria-labelledby={label ? undefined : titleId}
        aria-label={label}
        aria-describedby={describedBy}
        onKeyDown={onKeyDown}
        className={clsx(
          "w-full flex flex-col max-h-[calc(100dvh-2rem)] rounded-2xl border bg-panel shadow-2xl outline-none animate-modal-in",
          WIDTH[width],
          side && "h-full",
          tone === "danger"
            ? "border-expense/40"
            : tone === "warning"
              ? "border-warn/40"
              : "border-border",
          className
        )}
      >
        <Ctx.Provider value={{ titleId, onClose, busy }}>{children}</Ctx.Provider>
      </div>
    </div>,
    document.body
  );
}

const CHIP_TONE = {
  accent: "bg-accent/10 text-accent",
  expense: "bg-expense/10 text-expense",
  warn: "bg-warn/10 text-warn",
  income: "bg-income/10 text-income",
  muted: "bg-panel2 text-muted",
} as const;

/**
 * Шапка окна. Два вида:
 *
 * - окно действия — значок в плашке, заголовок и строка пояснения. С
 *   пояснением плашка 40 — ровно в высоту двух строк (заголовок 24 и подпись
 *   16), как значок шапки раздела: блок текста не выше значка. Без пояснения —
 *   прежняя 28 в рост одной строки;
 * - карточка сущности (правило, счёт, категория) — задан `overline`: плашка
 *   44, над названием подпись типа, шапка на `panel2/50`.
 *
 * `badge` заменяет плашку своей — логотипом счёта, цветом категории.
 */
export function ModalHeader({
  icon: Icon,
  tone = "accent",
  badge,
  overline,
  title,
  subtitle,
  actions,
  children,
}: {
  icon?: LucideIcon;
  tone?: keyof typeof CHIP_TONE;
  badge?: ReactNode;
  overline?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Кнопки и подсказки справа, перед крестиком. */
  actions?: ReactNode;
  /** Сразу за заголовком в той же строке — знак вопроса и т. п. */
  children?: ReactNode;
}) {
  const ctx = useContext(Ctx);
  const entity = overline !== undefined;
  const plate =
    badge ??
    (Icon && (
      <span
        className={clsx(
          "shrink-0 flex items-center justify-center",
          entity ? "w-11 h-11 rounded-xl" : subtitle ? "w-10 h-10 rounded-xl" : "p-1.5 rounded-lg",
          CHIP_TONE[tone]
        )}
      >
        <Icon className={entity || subtitle ? "w-5 h-5" : "w-4 h-4"} aria-hidden="true" />
      </span>
    ));
  return (
    <div
      className={clsx(
        "shrink-0 flex items-center gap-3 max-sm:flex-wrap max-sm:gap-y-2.5 px-5 py-4 border-b border-border rounded-t-2xl",
        entity && "bg-panel2/50"
      )}
    >
      {plate}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 min-w-0">
          {/* Имя окна для скринридера — подпись типа и название вместе:
              «Заполнение бюджета, сентябрь 2026», а не один месяц. */}
          <div id={ctx?.titleId} className="min-w-0">
            {entity && (
              <div className="text-[11px] uppercase tracking-wider text-muted truncate">{overline}</div>
            )}
            <div className="font-semibold truncate">{title}</div>
          </div>
          {children}
        </div>
        {subtitle && <div className="text-xs text-muted">{subtitle}</div>}
      </div>
      {/* На узком экране действия — второй строкой под заголовком, крестик
          остаётся справа в первой: в одну строку они вылезали за край окна. */}
      {actions && (
        <div className="shrink-0 flex items-center gap-2 max-sm:order-last max-sm:basis-full max-sm:justify-end max-sm:flex-wrap">
          {actions}
        </div>
      )}
      {ctx && (
        <button
          type="button"
          onClick={ctx.onClose}
          disabled={ctx.busy}
          className="btn-icon shrink-0 -mr-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
          aria-label="Закрыть"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

const GAP = { 0: "", 2: "space-y-2", 3: "space-y-3", 4: "space-y-4", 5: "space-y-5" } as const;

/**
 * Тело окна: поля 20 / 16, между блоками 16. `scroll` — прокручивается само,
 * шапка и подвал остаются на месте; `list` — поля сверху и снизу 8, для
 * списков, где строки уже со своими полями.
 */
export function ModalBody({
  scroll = false,
  list = false,
  gap = 4,
  className,
  children,
}: {
  scroll?: boolean;
  list?: boolean;
  gap?: keyof typeof GAP;
  className?: string;
  children: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={scroll ? scrollRef : undefined}
      className={clsx(
        "px-5",
        list ? "py-2" : "py-4",
        GAP[gap],
        scroll && "flex-1 min-h-0 overflow-y-auto",
        className
      )}
    >
      {children}
      {/* Длинный список в окне («Исключения», превью импорта, журнал
          изменений) — «Наверх» в углу окна. Коротким окнам она не видна:
          появляется, только если тело прокрутили дальше 400 px. */}
      {scroll && <ScrollTopButton container={scrollRef} threshold={400} />}
    </div>
  );
}

/**
 * Подвал с действиями: главное — справа последним. `between` — когда слева
 * своё: «Удалить», «Назад», итог разбивки.
 */
export function ModalFooter({
  justify = "end",
  className,
  children,
}: {
  justify?: "end" | "between";
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={clsx(
        "shrink-0 flex items-center gap-2 px-5 py-4 border-t border-border rounded-b-2xl",
        justify === "between" ? "justify-between" : "justify-end",
        className
      )}
    >
      {children}
    </div>
  );
}
