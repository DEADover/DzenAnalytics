import type { ComponentType, ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { sectionGroupTitle } from "../lib/navSections";
import { setHeaderSlot } from "../store/useHeaderSlotStore";

interface Props {
  /**
   * Page title. Always rendered as `<h1>`.
   */
  title: string;
  /**
   * Optional Lucide icon (or any component that accepts `className`).
   * When present, renders alongside the title; the icon is the
   * page's identity-tag at-a-glance.
   */
  icon?: ComponentType<{ className?: string }>;
  /**
   * «?» о разделе — `InfoPopover`. Стоит сразу за названием: пояснение
   * относится к названию, а у правого края оно оказывалось в другом конце
   * экрана.
   */
  info?: ReactNode;
  /**
   * Правый угол — действия над разделом целиком («Новая цель»,
   * «Удалить окончательно»).
   *
   * Настройки показанного — сторону, вкладку, вид, год, бегунок — сюда
   * передавать не нужно: `SectionControls` сам встаёт в шапку, перед этим
   * углом (решение 26.10.2026: отдельный ряд под фильтром оставлял пустую
   * полосу через всю ширину).
   */
  right?: ReactNode;
  /** Оставить компактное действие рядом с заголовком над переключателями на телефоне. */
  compactRight?: boolean;
}

/**
 * Шапка раздела — одна на все страницы.
 *
 * Одна тонкая строка: значок 16, крошки «Группа / Раздел» и «?» — всё в
 * ряд. Прежде здесь стоял блок в два этажа со значком 52 в плашке, и
 * пользователи справедливо сказали, что до первых чисел остаётся полэкрана
 * (16.09.2026, выбран вариант 1 из пяти на холсте). Теперь шапка занимает
 * строку и читается как хлебные крошки, а не как обложка.
 *
 * Группа слева от названия — не украшение: у разделов из «Ещё» в дорожке меню
 * подсвечена только кнопка «Ещё», и по одному названию не понять, куда ты
 * попал. «Аналитика / Календарь» отвечает на это сразу.
 *
 * Подписи о том, что в разделе, здесь нет: она живёт только в меню «Ещё»
 * (`navSections`), где помогает выбрать раздел. В самом разделе строка
 * серого текста повторяла очевидное и отнимала место (решение 16.09.2026).
 */
export function PageHeader({
  title,
  icon: Icon,
  info,
  right,
  compactRight,
}: Props) {
  const { pathname } = useLocation();
  const group = sectionGroupTitle(pathname);

  return (
    // `-mb-3` съедает половину шага `space-y-6`, на котором собраны все
    // страницы: крошки — не блок содержимого, и отбивать их от первой карточки
    // наравне с остальными блоками незачем.
    //
    // `pl-1.5` — на ширину рамки поддона (`.tray` p-1.5, `.card-tray` 6 px):
    // вровень с внешним краем карточки строка казалась выдвинутой влево, глаз
    // меряет от белой поверхности внутри рамки, а не от скруглённого канта.
    //
    // `min-h-[42px]` — ступень кнопок в шапке (`SectionControls`): строка
    // одной высоты на всех страницах, с кнопками и без. Иначе крошки и общий
    // фильтр под ними стояли на 18 px выше там, где кнопок нет.
    <div className="-mb-3 pl-1.5 min-h-[42px] flex items-center flex-wrap gap-x-3 gap-y-1">
      <div className="min-w-0 flex items-center gap-2">
        {Icon && <Icon aria-hidden className="w-4 h-4 shrink-0 text-accent" />}
        <div className="min-w-0 flex items-center gap-1.5 text-[15px] leading-6">
          {group && (
            <>
              {/* Группа и слэш — приглушённые: ведёт название, крошки только
                  подсказывают, откуда раздел. */}
              <span className="text-muted shrink-0">{group}</span>
              <span aria-hidden className="text-border shrink-0">
                /
              </span>
            </>
          )}
          <h1 className="font-semibold truncate">{title}</h1>
        </div>
        {info}
      </div>

      {/* Настройки раздела (`SectionControls`) — порталом сюда, справа. На
          телефоне — своей строкой во всю ширину под крошками: справа от них
          длинные вкладки не помещались и тащили страницу вбок. */}
      <div
        ref={setHeaderSlot}
        className={`peer ml-auto min-w-0 max-w-full flex flex-wrap items-center justify-end gap-3 empty:hidden max-sm:ml-0 max-sm:basis-full max-sm:justify-start ${compactRight ? "max-sm:order-last" : ""}`}
      />
      {right && <div className={compactRight ? "shrink-0 flex peer-empty:ml-auto max-sm:ml-auto" : "shrink-0"}>{right}</div>}
    </div>
  );
}
