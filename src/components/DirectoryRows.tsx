import { useLayoutEffect, useRef, useState, type ReactElement } from "react";

// Сохраняем полную высоту списка и обычную прокрутку страницы. Новые строки
// рисуем блоками с запасом в обе стороны, а не заново на каждом пикселе.
const BLOCK = 24;
export function DirectoryRows<T>({ items, children, roomy, withHint }: {
  roomy?: boolean;
  withHint?: boolean;
  items: T[];
  children: (item: T) => ReactElement;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: BLOCK * 3 });
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    let frame = 0;
    let start = -1;
    let end = -1;
    const measure = () => {
      frame = 0;
      const rect = list.getBoundingClientRect();
      if (!rect.height || !items.length) return;
      const blockHeight = rect.height / items.length * BLOCK;
      const next = Math.max(0, Math.floor(-rect.top / blockHeight) - 1) * BLOCK;
      const stop = Math.max(1, Math.ceil((window.innerHeight - rect.top) / blockHeight) + 1) * BLOCK;
      if (next === start && stop === end) return;
      start = next;
      end = stop;
      setRange({ start, end });
    };
    const update = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    const observer = new ResizeObserver(update);
    observer.observe(list);
    observer.observe(document.body);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      cancelAnimationFrame(frame);
    };
  }, [items.length, withHint]);

  return (
    <div ref={ref} data-directory-rows={items.length}
      className={roomy ? "relative [overflow-anchor:none] [--row-h:max(54px,calc(var(--tbl-font)*1.5+32px))] max-sm:[--row-h:max(74px,calc(var(--tbl-font)*1.5+52px))]"
        : "relative [overflow-anchor:none] [--row-h:max(41px,calc(var(--tbl-font)*1.5+14px))]"}
      style={{ height: `calc(var(--row-h) * ${items.length})`, ...(withHint && { "--row-h": roomy
        ? "max(70px, calc(var(--tbl-font) * 1.5 + 60px))" : "max(54px, calc(var(--tbl-font) * 1.5 + 32px))" }) }}>
      <div className="absolute inset-x-0 [&>div]:h-[var(--row-h)] [&>div]:border-b [&>div]:border-border/60"
        style={{ top: `calc(var(--row-h) * ${range.start})` }}>
        {items.slice(range.start, range.end).map(children)}
      </div>
    </div>
  );
}
