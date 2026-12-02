import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type InputHTMLAttributes } from "react";
import clsx from "clsx";
import { awaitsValue, completePrefix, completeValue, counterpartyFragment, insertCounterparty, matchCounterparties, queryPieces } from "../lib/textQuery";
import { queryHashtags, queryValueLists } from "../lib/queryValueLists";
import { hashFragment, insertHashtag, matchHashtags, type HashFragment } from "../lib/hashtagInput";
import { InputSuggestionList } from "./InputSuggestionList";

type SuggestionTarget =
  | { kind: "hashtag"; value: string; fragment: HashFragment }
  | { kind: "counterparty"; value: string; fragment: NonNullable<ReturnType<typeof counterpartyFragment>> };

/**
 * Поле текстового поиска, которое понимает условия (#135): подсвечивает
 * «комм:» и минус перед словом, на набранное «комм» предлагает условие по
 * комментарию — Tab подставляет «комм:», — а после «счёт:» и «кат:» дописывает
 * название счёта или категории. На «#» открывает список хэштегов из
 * комментариев — тот же, что в окне операции.
 *
 * В самом `<input>` раскрасить часть текста нельзя, поэтому поверх поля лежит
 * слой с тем же текстом по кускам, а текст поля на это время прозрачен (каретка
 * и выделение остаются). Слой включается, только когда в запросе есть что
 * подсветить или предложить, — обычный поиск идёт через обычное поле.
 *
 * Родитель должен быть `relative`, а поле — занимать его целиком.
 */
export function SyntaxInput({
  value,
  onChange,
  className,
  onKeyDown,
  counterpartyTitles,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string;
  onChange: (next: string) => void;
  counterpartyTitles?: ReadonlySet<string>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [box, setBox] = useState<CSSProperties | null>(null);
  const listId = useId();
  const [target, setTarget] = useState<SuggestionTarget | null>(null);
  const [index, setIndex] = useState(0);

  const pieces = queryPieces(value);
  // Сначала — условие («сумм» → «сумма:»), а после двоеточия — название счёта
  // или категории целиком. Списки названий нужны только в этот момент.
  const completion = focused ? (completePrefix(value) ?? completeValue(value, queryValueLists())) : null;
  const awaits = focused ? awaitsValue(value) : null;
  const active = focused && target?.value === value ? target : null;
  const syntaxHint = completion !== null || awaits !== null;
  const items = useMemo(() => {
    if (active?.kind === "hashtag") return matchHashtags(queryHashtags(), active.fragment.query);
    if (active?.kind === "counterparty" && counterpartyTitles && !syntaxHint) {
      return matchCounterparties(counterpartyTitles, active.fragment.query);
    }
    return [];
  }, [active, counterpartyTitles, syntaxHint]);
  const menuOpen = items.length > 0;
  const activeIndex = Math.min(index, items.length - 1);
  const closeMenu = useCallback(() => setTarget(null), []);

  const syncFragment = (text: string, caret: number) => {
    const hashtag = hashFragment(text, caret);
    const counterparty = !hashtag && counterpartyTitles && caret === text.length
      ? counterpartyFragment(text)
      : null;
    const next = hashtag
      ? { kind: "hashtag", value: text, fragment: hashtag } as const
      : counterparty ? { kind: "counterparty", value: text, fragment: counterparty } as const : null;
    if (next?.kind !== target?.kind || next?.fragment.query !== target?.fragment.query) setIndex(0);
    setTarget(next);
  };

  const pick = (title: string) => {
    if (!active) return;
    closeMenu();
    if (active.kind === "counterparty") {
      onChange(insertCounterparty(value, active.fragment.start, title));
      return;
    }
    const { next, caret } = insertHashtag(value, active.fragment, title);
    onChange(next);
    requestAnimationFrame(() => input.current?.setSelectionRange(caret, caret));
  };
  const overlay = completion !== null || awaits !== null || pieces.some((p) => p.op);

  // Слой повторяет отступы и шрифт поля — иначе буквы разъедутся.
  useLayoutEffect(() => {
    if (!overlay || !input.current) return;
    const cs = getComputedStyle(input.current);
    setBox({
      paddingLeft: `calc(${cs.paddingLeft} + ${cs.borderLeftWidth})`,
      paddingRight: `calc(${cs.paddingRight} + ${cs.borderRightWidth})`,
      fontFamily: cs.fontFamily,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      letterSpacing: cs.letterSpacing,
    });
  }, [overlay]);

  /** Длинный запрос поле прокручивает само — слой едет следом. */
  const follow = () => {
    if (layer.current && input.current) layer.current.scrollLeft = input.current.scrollLeft;
  };
  useLayoutEffect(follow);

  return (
    <>
      <input
        {...rest}
        ref={input}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? listId : undefined}
        aria-activedescendant={menuOpen ? `${listId}-${activeIndex}` : undefined}
        onChange={(e) => {
          onChange(e.target.value);
          syncFragment(e.target.value, e.target.selectionStart ?? e.target.value.length);
        }}
        onClick={(e) => syncFragment(e.currentTarget.value, e.currentTarget.selectionStart ?? 0)}
        onFocus={(e) => {
          setFocused(true);
          rest.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          closeMenu();
          rest.onBlur?.(e);
        }}
        onScroll={follow}
        onSelect={follow}
        onKeyUp={(e) => {
          follow();
          // Каретку двинули стрелками. Esc, Enter и Tab уже всё решили сами:
          // отпущенная клавиша не должна снова открыть закрытый список.
          if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
            syncFragment(e.currentTarget.value, e.currentTarget.selectionStart ?? 0);
          }
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (menuOpen) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setIndex((activeIndex + 1) % items.length);
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setIndex((activeIndex - 1 + items.length) % items.length);
              return;
            }
            if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
              e.preventDefault();
              pick(items[activeIndex]);
              return;
            }
            if (e.key === "Escape") {
              // Закрываем список, а не шторку или окно вокруг поля.
              e.preventDefault();
              e.stopPropagation();
              closeMenu();
              return;
            }
          }
          // Tab дописывает условие, только когда каретка в конце запроса:
          // иначе это обычный переход к следующему полю.
          if (
            e.key === "Tab" &&
            !e.shiftKey &&
            completion !== null &&
            e.currentTarget.selectionStart === value.length
          ) {
            e.preventDefault();
            onChange(completion.next);
            return;
          }
          onKeyDown?.(e);
        }}
        className={clsx(className, overlay && box && "!text-transparent caret-text")}
      />
      {menuOpen && (
        <InputSuggestionList
          anchorRef={input}
          items={items}
          index={activeIndex}
          kind={active?.kind}
          listId={listId}
          onPick={pick}
          onDismiss={closeMenu}
        />
      )}
      {overlay && box && (
        <div
          ref={layer}
          aria-hidden="true"
          data-syntax-layer
          className="absolute inset-0 flex items-center overflow-hidden whitespace-pre pointer-events-none text-text"
          style={box}
        >
          {pieces.map((p, i) =>
            p.op ? (
              <span key={i} className="text-accent bg-accent/10 rounded-[3px]" data-syntax-op>
                {p.text}
              </span>
            ) : (
              <span key={i}>{p.text}</span>
            )
          )}
          {completion !== null && (
            <span className="text-muted" data-syntax-suggest>
              <span className="ml-2 inline-flex items-center gap-1.5 text-[11px]">
                <kbd className="kbd">Tab</kbd>
                {completion.label}
              </span>
            </span>
          )}
          {awaits !== null && (
            <span className="text-muted/70" data-syntax-values>
              {awaits}
            </span>
          )}
        </div>
      )}
    </>
  );
}
