/**
 * Ячейки строки операции — одни для ленты «Операций» и для шторки.
 *
 * Строку операции рисовали две копии, и они разошлись: в ленте у долга свой
 * значок, у непросмотренной операции — отметка «новая», в шторке — нет. Здесь
 * содержимое ячеек; раскладку (сетка ленты или таблица шторки) и цвет суммы
 * задаёт место, где строка стоит.
 */
import { txInKey } from "../../lib/accountKey";
import { useAccountDirectory } from "../../hooks/useAccountDirectory";
import { ArrowLeftRight, Copy, HandCoins, Pencil, Scissors, Trash2 } from "lucide-react";
import type { Transaction } from "../../types";
import { useDisplayStore } from "../../store/useDisplayStore";
import { operationTime } from "../../lib/operationMarks";
import {
  crossCurrencyReceived,
  displayPayee,
  formatMoney,
  secondaryPayee,
  transferCounterparty,
  amountInBase,
  currencySymbol,
  dayTitle,
} from "../../lib/format";
import { kindGlyphClass, kindSignGlyph } from "../../lib/txKindStyle";
import { CategoryDot } from "../CategoryDot";
import { ExtraCategoriesLine } from "../ExtraCategoriesLine";
import { Tooltip } from "../Tooltip";
import { TooltipFacts } from "../TooltipFacts";
import { operationRate } from "../../lib/historicalRates";
import { useDataStore } from "../../store/useDataStore";
import { CounterpartyNoteMark } from "../CounterpartyNote";

/** Ячейка «Время» лент и шторки (настройка «Столбец „Время“»). */
export function OperationTime({ tx }: { tx: Transaction }) {
  return <div className="text-muted tabular-nums whitespace-nowrap">{operationTime(tx)}</div>;
}

/** Категория: значок 28 с отметками, название, подкатегория и вторые категории строками ниже. */
export function OperationCategory({
  tx,
  edited,
  draft = false,
}: {
  tx: Transaction;
  edited: boolean;
  draft?: boolean;
}) {
  // Полоской отмечает сама строка (`operationMarkClass`) — точки не нужны,
  // а смысл отметки остаётся для экранного диктора.
  const strip = useDisplayStore((s) => s.newMark) !== "dot";
  return (
    <div data-cell="category" className="flex items-center gap-2 min-w-0">
      <span className="relative inline-flex shrink-0">
        {/* У операции в подкатегории — значок самой подкатегории, а не родителя. */}
        <CategoryDot
          category={tx.subcategory || tx.category}
          parent={tx.subcategory ? tx.category : undefined}
          size="w-7 h-7"
        />
        {strip && (draft || tx.unseen) && (
          <span className="sr-only">{draft ? "Новая операция — не отправлена" : "Новая операция"}</span>
        )}
        {!strip && draft && (
          <span
            className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-expense border-2 border-panel"
            aria-label="Новая операция — не отправлена"
          />
        )}
        {/* «Новая» — приехала из банка, и в Дзен-мани её ещё не открывали. С
            точкой черновика не сталкивается: у черновиков этой пометки нет. */}
        {!strip && tx.unseen && !draft && (
          <Tooltip content="Новая — вы ещё не открывали её в Дзен-мани">
            <span
              className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-accent border-2 border-panel"
              role="img"
              aria-label="Новая операция"
            />
          </Tooltip>
        )}
      </span>
      <div className="min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="truncate">{tx.category}</span>
          {edited && !draft && (
            <Pencil className="w-3 h-3 text-accent shrink-0" aria-label="Отредактировано" />
          )}
        </div>
        {tx.subcategory && (
          <div className="text-[0.85em] text-muted truncate">{tx.subcategory}</div>
        )}
        {/* Вторые категории — своей строкой (#69). */}
        <ExtraCategoriesLine extras={tx.extraCategories} />
      </div>
    </div>
  );
}

/**
 * Контрагент: имя из справочника Дзен-мани первой строкой, под ним — строка из
 * выписки или свободный текст, если он отличается. Что именно второй строкой —
 * настройка «Оформления».
 */
export function OperationPayee({ tx }: { tx: Transaction }) {
  const statementLine = useDisplayStore((s) => s.statementLine);
  const counterparty = displayPayee(tx);
  const dir = useAccountDirectory();
  // Счёт-получатель перевода — подписью из справочника: у тёзок с уточнением.
  const toAccount = transferCounterparty(tx) ? dir.label(txInKey(tx)) : "";
  const primary = counterparty || toAccount || "";
  const secondary = statementLine ? secondaryPayee(tx, "statement") : null;
  const tooltip = secondary ? `${primary} — ${secondary}` : primary;
  return (
    <div data-cell="payee" className="min-w-0">
      {/* Заметка о контрагенте (#128) — значком у имени, текст в подсказке.
          У перевода имени контрагента нет — и значка тоже. */}
      <div className="flex items-center gap-1 min-w-0">
        <div className="truncate text-muted" title={tooltip}>
          {primary || "—"}
        </div>
        {counterparty && <CounterpartyNoteMark name={counterparty} />}
      </div>
      {secondary && (
        <div className="truncate text-[0.85em] text-text" title={secondary}>
          {secondary}
        </div>
      )}
    </div>
  );
}

/**
 * Комментарий операции — одной строкой с многоточием или до двух строк с
 * переносом по словам, как выбрано в «Оформлении». Полный текст — в подсказке.
 * Одна на все ленты и шторку: в каждой была своя копия с `truncate`.
 */
export function OperationComment({ text, className = "" }: { text: string; className?: string }) {
  const wrap = useDisplayStore((s) => s.commentWrap);
  return (
    <div
      data-cell="comment"
      className={`text-muted min-w-0 ${
        wrap ? "whitespace-normal line-clamp-2 break-words" : "truncate"
      } ${className}`}
      title={text || ""}
    >
      {text || ""}
    </div>
  );
}

/** Сумма: знак или значок вида, сумма в валюте операции, полученное в другой валюте — строкой ниже. */
export function OperationAmount({ tx }: { tx: Transaction }) {
  const received = crossCurrencyReceived(tx);
  const rates = useDataStore((s) => s.rates);
  const hist = useDataStore((s) => s.histDayRates);
  const showBase = useDisplayStore((s) => s.amountInBase);
  const base = rates.base;
  const inBase = showBase ? amountInBase(tx, base) : null;
  const used = operationRate(tx, rates, hist);
  // Значение, а не пояснение (`data`): узнать курс операции больше негде.
  const rateTip = used ? (
    <TooltipFacts
      facts={[
        {
          label: "Курс",
          value: `1 ${currencySymbol(tx.currency)} = ${used.rate.toLocaleString("ru-RU", { maximumFractionDigits: 4 })} ${currencySymbol(base)}`,
          strong: true,
        },
        { label: "Дата курса", value: used.date ? dayTitle(used.date) : "Текущий курс" },
        { label: "В базовой валюте", value: formatMoney(Math.abs(tx.amountBase), base) },
      ]}
      note={
        received
          ? "Курс для отчётов. Фактический курс обмена виден по двум суммам перевода."
          : undefined
      }
    />
  ) : null;
  const amount = (
    <>
      {tx.category === "Долг" ? (
        <HandCoins className="inline-block w-3.5 h-3.5 align-[-2px] mr-0.5" aria-hidden />
      ) : tx.kind === "transfer" ? (
        <ArrowLeftRight className="inline-block w-3.5 h-3.5 align-[-2px] mr-0.5" aria-hidden />
      ) : (
        <span className={kindGlyphClass(tx.kind)}>{kindSignGlyph(tx.kind)}</span>
      )}
      <Tooltip data content={rateTip}>
        <span data-amount-main>{formatMoney(tx.amount, tx.currency)}</span>
      </Tooltip>
    </>
  );
  return (
    <>
      {inBase ? (
        // В одну строку; если столбец сузили руками, пересчёт уйдёт вниз целиком.
        <div className="flex flex-wrap justify-end items-baseline gap-x-1">
          <span className="whitespace-nowrap">{amount}</span>
          <Tooltip data content={rateTip}>
            <span className="whitespace-nowrap text-[0.85em] font-normal text-muted/80" data-amount-base>
              ({inBase})
            </span>
          </Tooltip>
        </div>
      ) : (
        amount
      )}
      {received && <div className="text-[0.85em] font-normal text-muted/80">({received})</div>}
    </>
  );
}

/** Действия с операцией: правка, копия, разделение, удаление. Нет обработчика — нет кнопки. */
export function OperationActions({
  onEdit,
  onCopy,
  onSplit,
  onDelete,
}: {
  onEdit: () => void;
  onCopy?: () => void;
  onSplit?: () => void;
  onDelete: () => void;
}) {
  const hideActions = useDisplayStore((s) => s.hideActionsColumn);
  if (hideActions) return null;
  const stop = (fn: () => void) => (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    fn();
  };
  return (
    // На узком экране остаётся одна правка: остальное — в её карточке.
    <div data-cell="actions" className="flex items-center justify-center gap-0.5 [&>[data-op-extra]]:max-sm:hidden">
      <button
        type="button"
        onClick={stop(onEdit)}
        className="btn-icon"
        title="Изменить"
        aria-label="Изменить операцию"
      >
        <Pencil className="w-4 h-4" />
      </button>
      {onCopy && (
        <button
          type="button"
          onClick={stop(onCopy)}
          data-op-extra
          className="btn-icon"
          title="Копировать — та же операция сегодняшним днём"
          aria-label="Копировать операцию"
        >
          <Copy className="w-4 h-4" />
        </button>
      )}
      {onSplit && (
        <button
          type="button"
          onClick={stop(onSplit)}
          data-op-extra
          className="btn-icon"
          title="Разделить — расписать операцию по нескольким статьям"
          aria-label="Разделить операцию"
        >
          <Scissors className="w-4 h-4" />
        </button>
      )}
      <button
        type="button"
        onClick={stop(onDelete)}
          data-op-extra
        className="btn-icon-danger"
        title="Удалить"
        aria-label="Удалить операцию"
      >
        <Trash2 className="w-4 h-4" />
      </button>
    </div>
  );
}
