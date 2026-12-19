import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ArrowDown, ArrowLeftRight, ArrowUp, X } from "lucide-react";
import clsx from "clsx";
import { formatMoney, formatNum } from "../lib/format";

/**
 * Плавающая панель выделения внизу экрана: сколько выбрано, их суммы по видам
 * и действия над ними. Появляется, пока выбрана хоть одна строка.
 *
 * Одна на ленту «Операций», шторку операций, «Удалённые», «Поиск» и
 * «Дубликаты» — прежде ленту и шторку верстали двумя одинаковыми копиями, а
 * «Поиск» и «Дубликаты» — своей однострочной, без сумм.
 *
 * Две строки: первая — число и суммы, вторая — кнопки в один ряд, последним
 * всегда крестик «Снять выделение».
 */
export function SelectionBar({
  count,
  countSuffix,
  detail,
  totals,
  base,
  onClear,
  overDrawer = false,
  children,
}: {
  count: number;
  countSuffix?: ReactNode;
  detail?: ReactNode;
  onClear: () => void;
  /**
   * Над шторкой операций (у неё z-50), но под окном правки (z-60): панель
   * выделения шторки иначе пряталась бы под ней самой.
   */
  overDrawer?: boolean;
  /** Действия над выделенным — перед «Снять выделение». */
  children: ReactNode;
} & (
  | { totals?: { inc: number; exp: number; xfer: number }; base: string }
  | { totals?: never; base?: never }
)) {
  const sums = totals && (totals.inc > 0 || totals.exp > 0 || totals.xfer > 0) ? totals : null;
  return (
    <SelectionSurface overDrawer={overDrawer}>
      <div className="flex items-center justify-center gap-x-4 gap-y-1 flex-wrap px-4 pt-2.5 pb-2 text-sm">
        <span>
          Выбрано: <strong className="tabular-nums">{formatNum(count)}</strong>{countSuffix}
        </span>
        {detail && <span className="tabular-nums text-muted border-l border-border pl-4">{detail}</span>}
        {sums && (
          <span className="flex items-center gap-3 tabular-nums border-l border-border pl-4">
            {sums.inc > 0 && (
              <span className="flex items-center gap-1 text-income">
                <ArrowUp className="w-3.5 h-3.5" />
                {formatMoney(sums.inc, base)}
              </span>
            )}
            {sums.exp > 0 && (
              <span className="flex items-center gap-1 text-expense">
                <ArrowDown className="w-3.5 h-3.5" />
                {formatMoney(sums.exp, base)}
              </span>
            )}
            {sums.xfer > 0 && (
              <span className="flex items-center gap-1 text-muted">
                <ArrowLeftRight className="w-3.5 h-3.5" />
                {formatMoney(sums.xfer, base)}
              </span>
            )}
          </span>
        )}
      </div>
      <SelectionActions onClear={onClear}>{children}</SelectionActions>
    </SelectionSurface>
  );
}

/** Общий ряд действий с кнопкой снятия выделения. */
function SelectionActions({ children, onClear }: { children: ReactNode; onClear: () => void }) {
  return (
    <div className="flex items-center justify-center gap-2 flex-wrap px-4 pb-2.5 pt-2 border-t border-border [&>button]:whitespace-nowrap">
      {children}
      <button
        type="button"
        onClick={onClear}
        className="btn-ghost text-sm !p-0 w-[38px] h-[38px] shrink-0 text-muted"
        title="Снять выделение (Esc)"
        aria-label="Снять выделение"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

/** Общая рамка панелей выделения. Уведомления располагаются над кнопками. */
function SelectionSurface({children, overDrawer = false}: {children: ReactNode; overDrawer?: boolean}) {
  // Пока панель на экране, плашка «Отменить» встаёт над ней, а не на неё:
  // обе живут внизу по центру (см. Toaster).
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const previous = root.style.getPropertyValue("--selection-stack");
    const apply = () => root.style.setProperty("--selection-stack", `${el.offsetHeight + 12}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.setProperty("--selection-stack", previous);
    };
  }, []);
  return (
    <div
      ref={ref}
      role="region"
      aria-label="Массовые действия"
      className={clsx(
        // `w-max`: сдвинутая на середину панель иначе сжималась до правой
        // половины экрана (ширина от `left-1/2` до края) и переносила кнопки.
        "fixed bottom-5 left-1/2 -translate-x-1/2 w-max rounded-xl border border-border bg-panel shadow-xl max-w-[calc(100vw-1.5rem)] overflow-hidden",
        overDrawer ? "z-[55]" : "z-40"
      )}
    >
      {children}
    </div>
  );
}
