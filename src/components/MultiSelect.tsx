// Dropdown multi-select used by the global filter bar and the accounts page.
//
// Lives on its own because a second copy would drift: the empty-set-means-ALL
// convention, the portal-based menu that floats over tables, and the flip-up
// placement are all easy to re-implement slightly differently — and then two
// filter rows in the same app behave differently on the same click.
//
// Set semantics (shared with useFiltersStore): empty = everything selected,
// {FILTER_NONE} = nothing selected, anything else = that exact subset.

import { useEscapeLayer } from "../lib/escapeStack";
import { Checkbox } from "./Checkbox";
import {
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { SURFACE_ATTR } from "./Popover";
import { popSurfaceProps, usePresence } from "../hooks/usePresence";
import { ChevronDown, type LucideIcon } from "lucide-react";
import clsx from "clsx";
import { FILTER_NONE } from "../store/useFiltersStore";
import { pluralRu } from "../lib/plural";
import { nestedBranches, visibleOptions } from "../lib/nestedOptions";
import { SearchInput } from "./SearchInput";
import { textMatches } from "../lib/keyboardLayout";

/** Потолок высоты меню: длиннее — своя прокрутка внутри. */
const MENU_MAX_H = 360;

export function MultiSelect({
  label,
  options,
  selected,
  onChange,
  icon: Icon,
  renderIcon,
  labelOf,
  nestedOf,
  nestedLabelOf,
  nestedUnitForms,
  unitForms,
  hideMenuCount = false,
  searchPlaceholder,
  menuDescription,
  archivedSet,
  groupOf,
  className,
  menuMinWidth,
  compactSummary,
  defaultSelection,
  summaryMinWidth,
  noneSummary,
  explicitSelection = false,
  namesInSummary,
  variant = "filter",
  id,
}: {
  label: string;
  options: string[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  /**
   * Значок самой кнопки — что за сущность выбирается. Без него ряд фильтров
   * читался как несколько одинаковых серых кнопок, и «Счета» от «Валюты»
   * отличались только подписью.
   */
  icon?: LucideIcon;
  /** Optional leading icon per option (e.g. account logo / category dot). */
  renderIcon?: (opt: string) => ReactNode;
  /**
   * Подпись варианта, если она не совпадает со значением.
   *
   * Нужна там, где значение — составной ключ: у долгового счёта варианты идут
   * парой «счёт → контрагент», а в списке человек ждёт увидеть имя, а не ключ.
   * По умолчанию подпись и есть значение.
   */
  labelOf?: (opt: string) => string;
  /** Короткая подпись вложенной строки. Поиск показывает полный путь. */
  nestedLabelOf?: (opt: string) => string;
  /**
   * Вариант — ветка предыдущего: рисуется с отступом и уголком.
   *
   * Так под долговым счётом идут его контрагенты: они не отдельная группа, а
   * его же разбивка, и отдельный заголовок над ними разрывал бы список там,
   * где нужна вложенность.
   */
  nestedOf?: (opt: string) => boolean;
  /**
   * Чем называть ветки в подсказке переключателя: [1, 2–4, 5+].
   *
   * Ветки свёрнуты, и число на кнопке само по себе ни о чём не говорит:
   * «Показать 12 контрагентов» объясняет, что под счётом спрятано.
   */
  nestedUnitForms?: [string, string, string];
  /** Russian [one, few, many] noun for the count header (e.g. счёт/счёта/счетов). */
  unitForms?: [string, string, string];
  hideMenuCount?: boolean;
  /** Override the search placeholder. */
  searchPlaceholder?: string;
  menuDescription?: string;
  /** Options in this set are «archived» — rendered below an «Архивные»
   *  divider (the caller must place them last in `options`). */
  archivedSet?: Set<string>;
  /** Заголовок группы для варианта — над первым вариантом каждой группы
   *  рисуется разделитель. Список должен быть УЖЕ отсортирован по группам,
   *  иначе один заголовок появится несколько раз. `null` — вариант вне групп
   *  (такие держите в начале списка). */
  groupOf?: (opt: string) => string | null;
  /** Extra classes for the outer wrapper (e.g. `flex-1` to fill a row). */
  className?: string;
  /** Minimum dropdown width in px. Default 288; pass 0 to match the button. */
  menuMinWidth?: number;
  /** Quieter summary for dense toolbars: «все» instead of «Все (12)». The
   *  total only matters once you're choosing from it — before that it's a
   *  number the eye has to skip over on every control in the row. */
  compactSummary?: boolean;
  /** Пустой набор следует настройке. Ручной выбор, включая все варианты,
   * хранится отдельно от этого набора. */
  defaultSelection?: { keys: ReadonlySet<string>; label: string };
  /** Ширина, зарезервированная под текст состояния (CSS-длина, напр. "4.5rem").
   *  Нужна в плотных панелях, где кнопка не должна менять размер при выборе. */
  summaryMinWidth?: string;
  /**
   * Подпись пустого выбора вместо «Ничего».
   *
   * Там, где список — не фильтр, а выбор источников, «ничего не выбрано» —
   * обычное состояние со своим смыслом: у цели это «Сумма вручную».
   */
  noneSummary?: string;
  /** Пустой выбор пропускает все операции, но галочки изначально сняты.
   *  Выбор всех известных тегов всё равно исключает операции без тегов. */
  explicitSelection?: boolean;
  /**
   * Показывать выбранное по именам, а не «2 из 12».
   *
   * Годится для коротких выборов в формах: имена говорят больше числа. Если
   * имена не влезают, кнопка обрежет их многоточием.
   */
  namesInSummary?: boolean;
  /**
   * Как выглядит кнопка. `filter` — кнопка ряда фильтров: ярлык и значение
   * одной строкой. `field` — поле формы в окне: та же рамка и высота, что у
   * `.input` и `Select`, ярлык стоит над полем, а не в нём.
   */
  variant?: "filter" | "field";
  /** id кнопки — чтобы `<label htmlFor>` над полем формы указывал на неё. */
  id?: string;
}) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // Escape закрывает список — раньше с клавиатуры его было не убрать.
  useEscapeLayer(open, () => {
    setOpen(false);
    btnRef.current?.focus();
  });
  const [query, setQuery] = useState("");
  /**
   * Раскрытые ветки — по умолчанию ни одной.
   *
   * Контрагентов у долгового счёта набирается больше, чем всех остальных
   * счетов вместе: раскрытыми они топят список, и фильтр счетов читается как
   * список должников. Под свёрнутым счётом остаётся переключатель с их числом.
   */
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const branches = useMemo(() => nestedBranches(options, nestedOf), [options, nestedOf]);
  // Search appears only for longer lists (currency etc. don't need it).
  const showSearch = explicitSelection ? options.length > 0 : options.length > 8;
  const q = query.trim().toLowerCase();
  const text = (o: string) => labelOf?.(o) ?? o;
  // Ищем по ПОДПИСИ: у составного ключа в значении лежит ещё и имя счёта, и
  // поиск по «Иван» иначе находил бы всех контрагентов этого счёта.
  const filteredOptions = q
    ? options.filter((o) => textMatches(text(o), q))
    : options;
  // Рисуем не всё найденное: у свёрнутого счёта ветки спрятаны. При поиске
  // свёрнутость отменяется — ищут как раз то, что внутри, и прятать найденное
  // значит не найти ничего.
  const visible = q
    ? filteredOptions
    : visibleOptions(filteredOptions, branches, expanded);

  // Set semantics: empty = ALL, {FILTER_NONE} = NONE, else a subset.
  const isDefault = !explicitSelection && selected.size === 0;
  const isNone = selected.has(FILTER_NONE);
  const isChecked = (opt: string) => isDefault ? (defaultSelection?.keys.has(opt) ?? true) : !isNone && selected.has(opt);
  const allChecked = (isDefault && !defaultSelection) || (
    (explicitSelection || defaultSelection !== undefined) && options.length > 0 && options.every(isChecked)
  );

  /** Текущий выбор как обычное множество — без соглашений «пусто = все». */
  const effective = () =>
    isNone ? new Set<string>() : new Set(isDefault ? defaultSelection?.keys ?? options : selected);

  /** Записать выбор, вернув его к каноническому виду: пусто = все,
   *  {FILTER_NONE} = ничего. */
  const commit = (eff: Set<string>) => {
    eff.delete(FILTER_NONE);
    if (explicitSelection) onChange(eff);
    else if (!defaultSelection && eff.size >= options.length && options.every((key) => eff.has(key))) onChange(new Set()); // all → empty
    else if (eff.size === 0) onChange(new Set([FILTER_NONE])); // none
    else onChange(eff);
  };

  /**
   * Ветки варианта — идущие сразу за ним вложенные строки.
   *
   * Вложенность в этом списке одноуровневая и НЕПРЕРЫВНАЯ (см. `nestedOf`),
   * поэтому детей можно не передавать отдельно: это все вложенные строки до
   * следующей невложенной (см. `nestedBranches`).
   */
  const childrenOf = (opt: string): string[] => branches.children.get(opt) ?? [];

  /** Родитель варианта-ветки: ближайшая невложенная строка выше. */
  const parentOf = (opt: string): string | null => branches.parent.get(opt) ?? null;

  /** Раскрыть или свернуть ветки счёта. */
  const toggleBranch = (opt: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(opt)) next.add(opt);
      return next;
    });

  /**
   * Отметка варианта.
   *
   * Ветка — это ЧАСТЬ родителя, и состояния «родитель снят, а ветка отмечена»
   * быть не должно: оно читается как противоречие. Поэтому родитель тянет за
   * собой все свои ветки, а снятая ветка снимает отметку с родителя — он
   * больше не «весь счёт целиком», но остальные его ветки остаются.
   */
  const toggle = (opt: string) => {
    const eff = effective();
    const kids = childrenOf(opt);
    const on = !eff.has(opt);
    if (on) {
      eff.add(opt);
      for (const k of kids) eff.add(k);
    } else {
      eff.delete(opt);
      for (const k of kids) eff.delete(k);
      const parent = parentOf(opt);
      if (parent) eff.delete(parent);
    }
    commit(eff);
  };

  /** Родитель отмечен не целиком: часть веток снята или наоборот. */
  const isPartial = (opt: string) => {
    const kids = childrenOf(opt);
    if (kids.length === 0) return false;
    return isChecked(opt)
      ? !kids.every((k) => isChecked(k))
      : kids.some((k) => isChecked(k));
  };

  /**
   * Ветки, где выбор разошёлся с родителем, — их раскрываем при открытии.
   *
   * Свёрнуть такую ветку значит спрятать сам выбор: на кнопке стоит «3 из 20»,
   * на экране — ни одной отмеченной строки, и снять отметку нечем. Дальше
   * свернуть её человек волен сам.
   */
  const pickedBranches = () =>
    new Set([...branches.children.keys()].filter(isPartial));

  /** Подпись переключателя ветки: сколько под ним и что сделает клик. */
  const branchHint = (count: number, shown: boolean) =>
    `${shown ? "Скрыть" : "Показать"} ${count} ` +
    pluralRu(count, nestedUnitForms ?? ["вариант", "варианта", "вариантов"]);

  /** Отметить или снять сразу группу — по кнопке в её заголовке. */
  const setMany = (opts: string[], on: boolean) => {
    const eff = effective();
    for (const o of opts) {
      if (on) eff.add(o);
      else eff.delete(o);
    }
    commit(eff);
  };

  /**
   * Варианты группы среди НАЙДЕННЫХ.
   *
   * Именно найденных: при поиске список сужен, и кнопка в заголовке должна
   * делать ровно то, что под ней видно, а не трогать спрятанное. Свёрнутые
   * ветки при этом считаются наравне с остальными: «Выбрать все» про группу
   * счетов, а не про то, какие из них сейчас развёрнуты.
   */
  const membersOf = (group: string | null, archived: boolean) =>
    filteredOptions.filter((o) =>
      archived
        ? !!archivedSet?.has(o)
        : !archivedSet?.has(o) && (groupOf?.(o) ?? null) === group
    );

  /** Заголовок группы с кнопкой «Выбрать все / Снять все» на её варианты. */
  const groupHeader = (
    title: string,
    members: string[],
    className?: string
  ) => {
    const allOn = members.length > 0 && members.every(isChecked);
    return (
      <div
        className={clsx(
          "flex items-center justify-between gap-2 px-2 pb-0.5",
          className
        )}
      >
        <span className="caps-label truncate">
          {title}
        </span>
        <button
          type="button"
          onClick={() => setMany(members, !allOn)}
          aria-label={`${allOn ? "Снять все" : "Выбрать все"}: ${title}`}
          className="text-[11px] text-accent hover:underline shrink-0"
        >
          {allOn ? "Снять все" : "Выбрать все"}
        </button>
      </div>
    );
  };

  /**
   * Сколько вариантов считать своими в подписи и в шапке меню.
   *
   * Вложенные строки — не отдельные варианты, а разбивка одного: у долгового
   * счёта это его контрагенты. Считая их наравне, кнопка сообщала «Счета: Все
   * (318)» там, где счетов восемнадцать, — число говорило о чём угодно, кроме
   * счетов.
   */
  const totalCount = useMemo(
    () => (nestedOf && !explicitSelection ? options.filter((o) => !nestedOf(o)).length : options.length),
    [options, nestedOf, explicitSelection]
  );
  const selectedCount = useMemo(() => {
    if (!nestedOf || explicitSelection) return selected.size;
    let n = 0;
    for (const key of selected) if (!nestedOf(key)) n++;
    return n;
  }, [selected, nestedOf, explicitSelection]);

  // Выделяем кнопку, когда выбор сужен. Пустой выбор со своей подписью —
  // обычное состояние, а не фильтр, и акцент ему ни к чему.
  const highlighted = selected.size > 0 && !(isNone && noneSummary);
  const defaultCount = defaultSelection
    ? options.filter((option) => !nestedOf?.(option) && defaultSelection.keys.has(option)).length
    : totalCount;
  const completeLabel = isDefault ? defaultSelection?.label ?? "Все" : "Все";

  const summary = isNone
    ? noneSummary ?? "Ничего"
    : selected.size === 0 || (defaultSelection !== undefined && allChecked)
      ? compactSummary
        ? completeLabel
        : `${completeLabel} (${isDefault ? defaultCount : totalCount})`
      : namesInSummary
        ? [...selected].map(text).join(", ")
        : `${selectedCount} из ${totalCount}`;

  /**
   * Прикидка высоты меню — для выбора стороны и подкрутки страницы.
   *
   * Считаем и заголовки групп («Карта», «Архивные»): без них при поиске
   * прикидка выходила ниже содержимого, и меню с одним найденным счётом
   * открывалось обрезанным, со своей прокруткой (#123). Саму высоту меню
   * прикидка больше не ограничивает — только потолок и место на экране.
   */
  const menuHeightEstimate = () => {
    let headers = 0;
    visible.forEach((opt, i) => {
      const prev = i > 0 ? visible[i - 1] : null;
      if (archivedSet?.has(opt) && (prev === null || !archivedSet.has(prev))) headers++;
      const g = groupOf?.(opt) ?? null;
      if (g !== null && (prev === null || (groupOf?.(prev) ?? null) !== g)) headers++;
    });
    const rows = Math.max(visible.length, 1) * 32 + headers * 32;
    return Math.min(rows + 52 + (showSearch ? 40 : 0) + (menuDescription ? 24 : 0), MENU_MAX_H);
  };

  // The menu renders in a portal (position: fixed) so it floats above the
  // table below — `absolute` left it under a later stacking context. Its
  // left edge lines up with the button; it flips up if there's more room
  // above (and the menu fits there).
  type MenuPos = {
    left: number;
    width: number;
    top?: number;
    bottom?: number;
    maxHeight: number;
  };
  const [pos, setPos] = useState<MenuPos | null>(null);
  const anchorPosition = useRef<{ left: number; top: number; scrollX: number; scrollY: number } | null>(null);
  const { mounted, closing, openKey } = usePresence(open);
  const MENU_W = menuMinWidth ?? 288;

  useLayoutEffect(() => {
    const el = btnRef.current;
    let next: MenuPos | null = null;
    if (open && el) {
      const r = el.getBoundingClientRect();
      anchorPosition.current = { left: r.left, top: r.top, scrollX: window.scrollX, scrollY: window.scrollY };
      const width = Math.max(r.width, MENU_W);
      // Высоту прикидываем по СТРОКАМ НА ЭКРАНЕ: со свёрнутыми ветками список
      // короче, и резервировать под них место — значит открыть меню с пустым
      // хвостом. Раскрыли ветку — прикидка пересчитается, и меню подрастёт.
      const estH = menuHeightEstimate();
      const below = window.innerHeight - r.bottom - 8;
      // Сверху место кончается не у края окна, а у липкой шапки: меню,
      // раскрытое поверх неё, закрывало навигацию и выглядело оторванным от
      // страницы (выбор счетов в карточке цели).
      const headerBottom = Math.max(
        document.querySelector("header")?.getBoundingClientRect().bottom ?? 0,
        0
      );
      const above = r.top - headerBottom - 8;
      // Вниз — по умолчанию: так меню читается продолжением кнопки. Вверх
      // только когда внизу не помещается даже короткий список, а сверху места
      // больше.
      const flipUp = below < Math.min(estH, 240) && above > below && above >= Math.min(estH, 48);
      // Меню шире кнопки, и по левому краю кнопки оно уезжало за правый край
      // экрана — например у кнопки счетов в настройках бюджета: то окно само
      // прижато к правому краю. Прижимаем меню в видимую область, оставляя
      // восемь пикселей поля, как это делает `Popover`.
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      next = flipUp
        ? {
            left,
            width,
            bottom: window.innerHeight - r.top + 4,
            maxHeight: Math.min(MENU_MAX_H, above),
          }
        : {
            left,
            width,
            top: r.bottom + 4,
            maxHeight: Math.min(MENU_MAX_H, below),
          };
    }
    // Закрытое меню ещё доигрывает уход на прежнем месте — координаты не
    // сбрасываем; при следующем открытии они пересчитаются до первого кадра.
    if (next) setPos(next);
    // Прикидка зависит от показанных строк, а их число — в зависимостях;
    // сам массив `visible` новый на каждой отрисовке и зациклил бы эффект.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, visible.length, showSearch, MENU_W, selected]);

  /**
   * Подкрутить страницу, чтобы меню раскрылось ВНИЗ, под кнопкой.
   *
   * У кнопки внизу экрана (выбор счетов в карточке цели) меню уходило вверх и
   * висело над чужими блоками, а сама кнопка оставалась за краем окна — было
   * непонятно, к чему оно относится. Крутим ровно на недостающее, но так,
   * чтобы кнопка не заехала под липкую шапку. Меню ещё закрыто, поэтому его
   * «закрыть при прокрутке» не срабатывает.
   */
  const makeRoomBelow = () => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const want = menuHeightEstimate();
    const lack = r.bottom + 4 + want + 8 - window.innerHeight;
    if (lack <= 0) return;
    const headerBottom = Math.max(
      document.querySelector("header")?.getBoundingClientRect().bottom ?? 0,
      0
    );
    const delta = Math.min(lack, r.top - headerBottom - 8);
    if (delta > 0) window.scrollBy({ top: delta, behavior: "instant" });
  };

  useLayoutEffect(() => {
    const trigger = btnRef.current;
    if (!open || !trigger) return;
    const onScroll = (e: Event) => {
      const t = e.target;
      if (t instanceof Node && menuRef.current?.contains(t)) return;
      const anchor = anchorPosition.current;
      const current = trigger.getBoundingClientRect();
      // Прокрутка может сообщить о себе после открытия или обновления списка,
      // когда меню уже привязано к новой позиции кнопки.
      if (anchor && window.scrollX === anchor.scrollX && window.scrollY === anchor.scrollY &&
        current.left === anchor.left && current.top === anchor.top) return;
      setOpen(false);
    };
    const onResize = () => setOpen(false);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  return (
    <div className={clsx("relative", className)}>
      <button
        ref={btnRef}
        id={id}
        type="button"
        aria-expanded={open}
        onClick={() => {
          // Открываем — раскрываем ветки, в которых что-то уже отмечено:
          // спрятанный выбор ни увидеть, ни снять.
          if (!open) {
            setExpanded(pickedBranches());
            makeRoomBelow();
          }
          setOpen((o) => !o);
          setQuery("");
        }}
        className={clsx(
          variant === "field"
            ? "input h-[38px] flex items-center justify-between gap-2 text-left text-sm"
            : "btn-ghost text-[12.5px] leading-4 w-full justify-between gap-2",
          variant === "filter" && highlighted && "border-accent",
          variant === "field" && open && "border-accent"
        )}
      >
        {Icon && <Icon className="w-3.5 h-3.5 shrink-0 text-muted" aria-hidden="true" />}
        {/* Ярлык тише значения: в ряду из четырёх кнопок глазу нужно значение
            («Все (31)»), а «Счета» он и так знает по значку. */}
        {variant === "field" ? (
          // `w-0 flex-1`: список имён не распирает поле. Без нулевой ширины
          // строка из названий всех отмеченных счетов задавала ширину сетки
          // вокруг, и на узком экране страница уезжала вбок (#114).
          <span className={clsx("w-0 flex-1 truncate", isNone && noneSummary && "text-muted")}>
            {summary}
          </span>
        ) : (
          <span className="truncate max-w-[180px] flex-1 text-left font-normal text-muted">
            {label && <>{label}:{" "}</>}
            <span
              className={clsx(
                "font-medium",
                summaryMinWidth && "inline-block",
                highlighted ? "text-accent" : "text-text"
              )}
              style={summaryMinWidth ? { minWidth: summaryMinWidth } : undefined}
            >
              {summary}
            </span>
          </span>
        )}
        <ChevronDown
          className={clsx(
            "shrink-0",
            variant === "field" ? "w-4 h-4 text-muted transition-transform" : "w-3.5 h-3.5 opacity-60",
            variant === "field" && open && "rotate-180"
          )}
        />
      </button>
      {mounted &&
        pos &&
        createPortal(
          <>
            {!closing && <div className="fixed inset-0 z-[70]" onClick={() => setOpen(false)} />}
            <div
              ref={menuRef}
              {...{ [SURFACE_ATTR]: "" }}
              key={openKey}
              {...popSurfaceProps(closing, pos.bottom != null ? "up" : "down")}
              className="fixed z-[80] overflow-auto card p-2"
              style={{
                left: pos.left,
                width: pos.width,
                top: pos.top,
                bottom: pos.bottom,
                maxHeight: pos.maxHeight,
              }}
            >
              <div className="flex items-center justify-between gap-2 px-2 py-1 mb-1 border-b border-border/60">
                {!hideMenuCount && (
                  <span className="text-xs text-muted">
                    {totalCount}{" "}
                    {pluralRu(totalCount, unitForms ?? ["вариант", "варианта", "вариантов"])}
                  </span>
                )}
                <div className={clsx("flex items-center gap-3", hideMenuCount && "flex-1 justify-end [&>button]:whitespace-nowrap")}>
                  {defaultSelection && (
                    <button
                      type="button"
                      disabled={isDefault}
                      className={clsx(
                        "text-xs text-accent enabled:hover:underline disabled:text-muted disabled:opacity-50 disabled:cursor-not-allowed",
                        hideMenuCount && "mr-auto",
                      )}
                      onClick={() => onChange(new Set())}
                    >
                      По умолчанию
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => commit(new Set(allChecked ? [] : options))}
                    disabled={(explicitSelection || defaultSelection !== undefined) && options.length === 0}
                    className="text-xs text-accent hover:underline"
                  >
                    {allChecked ? "Снять все" : "Выбрать все"}
                  </button>
                </div>
              </div>
              {menuDescription && <p className="px-2 py-1 text-xs text-muted">{menuDescription}</p>}
              {showSearch && (
                <SearchInput
                  variant="menu"
                  size="sm"
                  value={query}
                  onChange={setQuery}
                  placeholder={searchPlaceholder ?? `Поиск: ${label.toLowerCase()}`}
                  autoFocus
                  className="!px-2 mb-1"
                />
              )}
              {visible.length === 0 ? (
                <div className="px-2 py-2 text-xs text-muted">Ничего не найдено</div>
              ) : (
                visible.map((opt, i) => {
                  // First archived option → render an «Архивные» divider above it.
                  const showArchivedHeader =
                    !!archivedSet?.has(opt) &&
                    (i === 0 || !archivedSet.has(visible[i - 1]));
                  // Первый вариант группы → заголовок над ним. Считаем по
                  // ПОКАЗАННОМУ списку, иначе при поиске заголовок остался
                  // бы висеть над пустотой.
                  const group = groupOf?.(opt) ?? null;
                  const showGroupHeader =
                    group !== null &&
                    (i === 0 || (groupOf?.(visible[i - 1]) ?? null) !== group);
                  // Ветки счёта: пока они свёрнуты, на строке стоит их число.
                  const kids = childrenOf(opt);
                  const branchOpen = expanded.has(opt);
                  return (
                    <Fragment key={opt}>
                      {showArchivedHeader &&
                        groupHeader("Архивные", membersOf(null, true), "mt-1 pt-1 border-t border-border")}
                      {showGroupHeader &&
                        groupHeader(
                          group,
                          membersOf(group, false),
                          i > 0 ? "mt-1 pt-1 border-t border-border" : undefined
                        )}
                      <label
                        className={`flex items-center gap-2 px-2 py-1.5 hover:bg-panel2 rounded cursor-pointer text-xs ${
                          nestedOf?.(opt) ? "relative pl-7" : ""
                        }`}
                      >
                        {/* Уголок к строке выше — тот же приём, что и у
                            подкатегорий на дашборде: видно, чья это ветка, и
                            заголовок группы для неё не нужен. */}
                        {nestedOf?.(opt) && (
                          <>
                            <span
                              className={`absolute left-3 -top-1 w-px bg-border ${
                                nestedOf(visible[i + 1] ?? "") ? "-bottom-1" : "bottom-1/2"
                              }`}
                            />
                            <span className="absolute left-3 top-1/2 w-2 h-px bg-border" />
                          </>
                        )}
                        {/* Родитель, у которого отмечена только часть веток,
                            показывается «частично» — иначе на экране стоял бы
                            снятый счёт с отмеченным контрагентом внутри. */}
                        <Checkbox
                          checked={isChecked(opt)}
                          onChange={() => toggle(opt)}
                          indeterminate={isPartial(opt)}
                          label={text(opt)}
                          className="shrink-0"
                        />
                        {renderIcon && (
                          <span className="shrink-0">{renderIcon(opt)}</span>
                        )}
                        <span className="truncate">
                          {!q && nestedOf?.(opt) && nestedLabelOf ? nestedLabelOf(opt) : text(opt)}
                        </span>
                        {/* Переключатель веток. Во время поиска его нет: там
                            найденное показано целиком, и сворачивать нечего.
                            `preventDefault` держит его отдельно от галочки —
                            клик по кнопке внутри `<label>` иначе отобрал бы
                            весь счёт заодно. */}
                        {kids.length > 0 && !q && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              toggleBranch(opt);
                            }}
                            aria-expanded={branchOpen}
                            aria-label={branchHint(kids.length, branchOpen)}
                            title={branchHint(kids.length, branchOpen)}
                            className="ml-auto shrink-0 -my-1 flex items-center gap-1 px-1 py-1 rounded text-[11px] text-muted hover:text-accent hover:bg-panel2"
                          >
                            {kids.length}
                            <ChevronDown
                              className={`w-3.5 h-3.5 transition-transform ${
                                branchOpen ? "" : "-rotate-90"
                              }`}
                            />
                          </button>
                        )}
                      </label>
                    </Fragment>
                  );
                })
              )}
            </div>
          </>,
          document.body
        )}
    </div>
  );
}
