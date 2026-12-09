import { ChoiceMenu } from "../../ChoiceMenu";
import { useAccountDirectory } from "../../../hooks/useAccountDirectory";
import { usePlanActions } from "../../../hooks/usePlanActions";
import { useMemo, useState } from "react";
import { dayAndMonth } from "../../../lib/dayLabel";
import { BlockTitle } from "./shared";
import { pluralRu } from "../../../lib/plural";
import { Archive, ChevronDown, Target, TrendingUp, ArrowUpRight, ArrowLeftRight, Clock, Lightbulb, Sigma } from "lucide-react";
import { CategoryDot } from "../../CategoryDot";
import { AccountLogo } from "../../AccountLogo";
import { accountKindLabel } from "../../../lib/accountType";
import { formatMoney, formatNum, formatPct, formatDate, monthLabel } from "../../../lib/format";
import { sumMoney } from "../../../lib/money";
import type { freeAccountBalance } from "../../../lib/freeMoney";
import type { DashboardAccount, DashboardModel } from "../../../hooks/useDashboardModel";
import type { PlannedOp } from "../../../lib/plannedOps";
import { SectionEmpty } from "../../SectionEmpty";
import { FreeRow } from "./freeMoney";
import type { BalancesMode } from "../../../lib/dashboardLayout";
import { ProgressBar } from "../../ProgressBar";


/* ─────────────────────────────  списки  ───────────────────────────── */

/**
 * «Балансы счетов»: совокупный баланс и остаток на каждом счёте.
 *
 * Счета вне баланса здесь включаются своим переключателем в шапке — он меняет
 * только этот виджет (#116: «все счета и так живут в "Капитале"», хочется
 * выбирать). Итоги и отчёты сервиса по-прежнему решает настройка «Счета вне
 * баланса» в «Расчётах»; пока в виджете ничего не выбрано, он следует ей.
 *
 * Третий режим — «Свободные»: баланс счетов минус запланированные платежи и
 * накопительные счета, то есть сколько можно тратить, не трогая ни
 * запланированное, ни отложенное.
 */
export function AccountsBlock({
  m,
  offBalance,
  free,
  accountFunds,
  onModeChange,
  onAccount,
  picked = false,
}: {
  m: DashboardModel;
  /**
   * Счета уже отобраны снаружи (общим фильтром на «Обзоре месяца»): виджет
   * показывает их как есть, а переключателя «в балансе / все» у него нет.
   */
  picked?: boolean;
  /** Выбор виджета; `undefined` — как в «Расчётах». */
  offBalance: boolean | undefined;
  /** Выбран режим «Свободные». */
  free: boolean | undefined;
  /** Расчёт для режима «Свободные», когда есть план и показаны все счета. */
  accountFunds: ReturnType<typeof freeAccountBalance> | null;
  onModeChange: (mode: BalancesMode) => void;
  onAccount?: (key: string, label: string) => void;
}) {
  const show = offBalance ?? m.includeOffBalance;
  const hasOff = !picked && m.accountsAll.some((a) => a.offBalance);
  const canFree = accountFunds !== null;
  const breakdown = free === true ? accountFunds : null;
  // «Свободные» считаются от счетов в балансе: вне баланса деньги не для
  // повседневных трат, их и Дзен-мани в свободные не берёт.
  const accounts = picked
    ? m.accounts
    : show && !breakdown
      ? m.accountsAll
      : m.accountsAll.filter((a) => !a.offBalance);
  // Итог — сумма тех самых строк, что под ним, до копейки. Раньше он брался из
  // истории остатков и поправлялся на счета вне баланса: число то же по
  // смыслу, но сложенное другим путём, и копейки со строками не сходились.
  const shown = breakdown?.free ?? sumMoney(accounts.map((a) => a.balanceBase));
  const savingsAccounts = breakdown ? accounts.filter((a) => a.savings) : [];

  const options = [
    ...(hasOff
      ? [
          { value: "in", label: "В балансе", title: "Только счета в балансе" },
          { value: "all", label: "Все", title: "Со счетами вне баланса" },
        ]
      : [{ value: "in", label: "Счета", title: "Остаток на каждом счёте" }]),
    ...(canFree
      ? [
          {
            value: "free",
            label: "Свободные",
            title: "Баланс счетов минус запланированные траты и накопительные счета",
          },
        ]
      : []),
  ];
  const mode: BalancesMode = breakdown ? "free" : hasOff && show ? "all" : "in";
  return (
    <>
      <BlockTitle
        title="Балансы счетов"
        info={
          hasOff || canFree ? (
            <>
              {hasOff && (
                <p>
                  Счета вне баланса — накопительные, брокерские, всё, что в
                  Дзен-мани помечено «вне баланса». Переключатель в шапке решает,
                  показывать ли их здесь и прибавлять ли к сумме, — только в этом
                  виджете. В итоги и отчёты они входят по настройке «Счета вне
                  баланса» в «Расчётах».
                </p>
              )}
              {canFree && (
                <p>
                  «Свободные» — сколько можно тратить, не трогая ни
                  запланированное, ни отложенное: баланс счетов в балансе минус
                  запланированные траты и остаток на накопительных счетах.
                  Здесь вычитаются предстоящие и просроченные расходы из
                  «Запланированных операций» в режиме «Дзен-мани».
                </p>
              )}
            </>
          ) : undefined
        }
        right={
          options.length > 1 ? (
            <ChoiceMenu
              label="Что показывать"
              value={mode}
              onChange={(v) => onModeChange(v as BalancesMode)}
              options={options}
              className="ml-auto"
            />
          ) : undefined
        }
        rightSmall
        to="/accounts"
        linkLabel="Счета"
      />
      {/* Черта под итогом — та же, что делит строки списка: без неё
          крупное число и первая строка счёта читались как одно целое. */}
      <div
        className={`font-mono tabular-nums font-semibold text-2xl 3xl:text-3xl leading-none pb-3 mb-1 border-b border-border ${
          shown < 0 ? "text-expense" : ""
        }`}
        style={{ wordSpacing: "-0.22em" }}
      >
        {formatMoney(shown, m.base)}
      </div>
      {breakdown && (
        <div data-balances-free className="space-y-1 pt-1.5 pb-2.5 mb-1 border-b border-border">
          <FreeRow
            label="Баланс счетов"
            value={breakdown.balance}
            base={m.base}
            sign={breakdown.balance < 0 ? "−" : undefined}
          />
          <FreeRow label="Запланированные траты" value={breakdown.plannedExpense} base={m.base} sign="−" muted />
          {savingsAccounts.length > 0 && (
            <FreeRow
              label={savingsAccounts.length === 1 ? "Накопительный счёт" : "Накопительные счета"}
              value={breakdown.savings}
              base={m.base}
              sign={breakdown.savings < 0 ? "+" : "−"}
              muted
            />
          )}
        </div>
      )}
      <AccountsList m={m} accounts={accounts} onAccount={onAccount} />
    </>
  );
}

export function AccountsList({
  m,
  accounts = m.accounts,
  onAccount,
}: {
  m: DashboardModel;
  /** Какие счета показать; по умолчанию — по настройке «Счета вне баланса». */
  accounts?: DashboardAccount[];
  onAccount?: (key: string, label: string) => void;
}) {
  const [archiveOpen, setArchiveOpen] = useState(false);
  if (accounts.length === 0) {
    return <SectionEmpty variant="compact">Счетов пока нет</SectionEmpty>;
  }
  // Архивные с деньгами в итоге остаются (Дзен-мани их считает), но в списке
  // свёрнуты в одну строку: закрытые счета мешали читать рабочие. Сумма
  // строки — их общий остаток, так что итог по-прежнему складывается из
  // видимых строк.
  const active = accounts.filter((a) => !a.archive);
  const archived = accounts.filter((a) => a.archive);
  const archivedTotal = sumMoney(archived.map((a) => a.balanceBase));

  const amount = (value: number, native?: { value: number; currency: string }) => (
    <span className="text-right shrink-0">
      <span
        className={`block font-mono tabular-nums font-semibold text-[15px] ${
          value < 0 ? "text-expense" : ""
        }`}
      >
        {formatMoney(value, m.base)}
      </span>
      {native && native.currency !== m.base && (
        <span className="block font-mono tabular-nums text-[12px] text-muted">
          {formatMoney(native.value, native.currency)}
        </span>
      )}
    </span>
  );

  const rowClass =
    "flex h-[56px] shrink-0 items-center justify-between gap-3 border-b border-border last:border-0 text-left group rounded-lg px-2 transition-colors duration-200 hover:bg-panel2/70 active:bg-panel2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40";

  const row = (a: DashboardAccount) => {
    // Тип известен только из кэша Дзен-мани; в режиме CSV его нет.
    // И не повторяем его, когда он слово в слово совпал с названием счёта
    // («Наличные — Наличные»).
    const label = a.type ? accountKindLabel(a.type, a.savings) : "";
    const kind =
      label && label !== "—" && label.toLowerCase() !== a.title.trim().toLowerCase()
        ? label
        : "";
    return (
      <button
        key={a.key}
        type="button"
        onClick={() => onAccount?.(a.key, a.title)}
        className={rowClass}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <AccountLogo title={a.title} type={a.type} size={28} />
          <span className="min-w-0">
            <span className="block truncate text-[15px] group-hover:text-accent">{a.title}</span>
            {/* Тип известен только из кэша Дзен-мани. В режиме CSV его нет, и
                строка-прочерк была бы шумом — тогда её просто не рисуем. */}
            {kind && (
              <span className="block text-[12px] text-muted truncate">
                {kind}
                {a.offBalance && " · Вне баланса"}
                {a.archive && " · Архив"}
              </span>
            )}
          </span>
        </span>
        {amount(a.balanceBase, { value: a.nativeBalance, currency: a.nativeCurrency })}
      </button>
    );
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Список прокручивается внутри карточки: счетов бывает и двенадцать, а
          обрезать их числом значило бы врать итогом внизу. */}
      <div className="scroll-soft flex flex-col flex-1 min-h-0 -mx-2 px-2">
        {active.map(row)}
        {archived.length > 0 && (
          <button
            type="button"
            data-archived-group
            aria-expanded={archiveOpen}
            onClick={() => setArchiveOpen((v) => !v)}
            className={rowClass}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <span className="grid place-items-center w-7 h-7 rounded-full bg-panel2 text-muted shrink-0">
                <Archive className="w-3.5 h-3.5" aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-1 text-[15px] group-hover:text-accent">
                  <span className="truncate">Архивные счета</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 shrink-0 text-muted transition-transform duration-200 ${
                      archiveOpen ? "rotate-180" : ""
                    }`}
                    aria-hidden
                  />
                </span>
                <span className="block text-[12px] text-muted truncate">
                  {formatNum(archived.length)}{" "}
                  {pluralRu(archived.length, ["счёт", "счёта", "счетов"])} с остатком
                </span>
              </span>
            </span>
            {amount(archivedTotal)}
          </button>
        )}
        {archiveOpen && archived.length > 0 && (
          <div data-archived-list className="flex flex-col pl-3 opacity-80">
            {archived.map(row)}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * На что уходит в этом месяце.
 *
 * Точка отвечает за «кто» (её цвет — из справочника категорий), длина и
 * насыщенность полосы — за «сколько». На старой главной эти два кодирования
 * спорили: точка была цветная, а полоса у всех одинаково красная.
 */
export function CategoriesList({
  m,
  onCategory,
  kind = "expense",
}: {
  m: Pick<DashboardModel, "categories" | "ym" | "base" | "month">;
  onCategory?: (name: string) => void;
  /** Что показывать: расходы статей (как на главной) или их доходы. */
  kind?: "expense" | "income";
}) {
  const rows = useMemo(
    () =>
      m.categories
        .map((c) => ({ category: c.category, expense: c[kind] }))
        .filter((c) => c.expense > 0)
        .sort((a, b) => b.expense - a.expense),
    [m.categories, kind]
  );
  if (rows.length === 0) {
    // «Ещё не было» — только про идущий месяц: у прошедшего ждать нечего.
    const tail = m.month.running ? "ещё не было" : "не было";
    return (
      <SectionEmpty variant="compact">
        За {monthLabel(m.ym)} {kind === "expense" ? "расходов" : "доходов"} {tail}
      </SectionEmpty>
    );
  }
  // Полоса меряется от САМОЙ КРУПНОЙ статьи — так видно соотношение между
  // ними, — а процент считается от ВСЕХ расходов месяца, как на «Категориях».
  // Раньше процент тоже шёл от крупнейшей, и у верхней строки всегда стояло
  // «100%»: число, которое ничего не сообщало и расходилось с тем же разрезом
  // на своей странице.
  const top = rows[0].expense || 1;
  const total = rows.reduce((sum, c) => sum + c.expense, 0) || 1;
  return (
    <div className="flex flex-col flex-1 min-h-0" data-categories-list>
      <div className="scroll-soft flex flex-col gap-3 flex-1 min-h-0 -mx-2 px-2">
      {rows.map((c) => {
        const frac = c.expense / top;
        return (
          <button
            key={c.category}
            type="button"
            onClick={() => onCategory?.(c.category)}
            // Значок стоит ПЕРЕД полосой, а не над ней: полоса живёт в той же
            // колонке, что и название, и начинается от одного с ним края —
            // так же, как в представлении «Bars» на «Категориях». Раньше она
            // шла во всю ширину строки, подныривая под значок, и левый край у
            // полос и названий не совпадал.
            className="w-full shrink-0 text-left group flex items-center gap-2 py-0.5 rounded-lg px-2 transition-colors duration-200 hover:bg-panel2/70 active:bg-panel2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <CategoryDot category={c.category} size="w-7 h-7" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-[15px] flex-1 group-hover:text-accent">
                  {c.category}
                </span>
                <span className="font-mono tabular-nums text-[12px] text-muted">
                  {formatPct(c.expense / total, 1)}
                </span>
                <span className="font-mono tabular-nums text-[14px] font-medium shrink-0">
                  {formatMoney(c.expense, m.base)}
                </span>
              </div>
              <ProgressBar
                value={frac}
                tone={kind}
                fillStyle={{ opacity: 0.35 + 0.65 * frac }}
                className="mt-1"
              />
            </div>
          </button>
        );
      })}
      </div>
    </div>
  );
}

/** Что ещё спишется до конца месяца. Итог — в базовой валюте. */
export function UpcomingList({ m }: { m: DashboardModel }) {
  if (m.upcoming.length === 0) {
    return (
      <SectionEmpty variant="compact">
        До конца месяца регулярных платежей не ждём
      </SectionEmpty>
    );
  }
  return (
    // Все платежи, а не первые несколько: список обрезался числом, а итог в
    // шапке считался по всем — суммы на экране не сходились.
    <div className="scroll-soft flex flex-col flex-1 min-h-0 -mx-2 px-2">
      {m.upcoming.map((p) => (
        <div
          key={p.payee + p.currency + p.date}
          className="flex h-[56px] shrink-0 items-center justify-between gap-3 border-b border-border last:border-0"
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <i
              className={`w-[3px] h-6 rounded-sm shrink-0 block ${
                p.inDays <= 1 ? "bg-warn" : "bg-border"
              }`}
            />
            <span className="min-w-0">
              <span className="block text-[14.5px] font-medium truncate">{p.payee}</span>
              {/* Дата и комментарий одной строкой: с двумя строка платежа была
                  выше строки счёта, и списки в соседних карточках не сходились. */}
              <span className="block text-[12px] text-muted truncate">
                {formatDate(p.date, "short")} ·{" "}
                {p.inDays === 0 ? "сегодня" : p.inDays === 1 ? "завтра" : `через ${p.inDays} дн.`}
                {p.comment ? ` · ${p.comment}` : ""}
              </span>
            </span>
          </span>
          <span className="text-right shrink-0">
            {/* Без минуса: тратами здесь всё и так, знак повторял бы то, что уже
                сказано красным и самим названием карточки. */}
            <span className="block font-mono tabular-nums font-semibold text-[15px] text-expense">
              {formatMoney(p.amount, p.currency)}
            </span>
            {p.currency !== m.base && (
              <span className="block font-mono tabular-nums text-[12px] text-muted">
                {formatMoney(p.amountBase, m.base)}
              </span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * Что заметно: наблюдения одним списком.
 *
 * Раньше это были два разных блока — узкая карточка «Что разогналось» на две
 * строки и панель из шести плиток-наблюдений. Первая пустовала, во второй
 * половина плиток была шумом.
 *
 * Фильтр и порядок задаёт `buildNotices`; здесь только подача.
 */
/**
 * Планы Дзен-мани до конца месяца — второй вид «Запланированных операций».
 *
 * Расход и доход различаем цветом и знаком. У перевода показываем направление
 * между счетами и суммы в валютах перевода.
 *
 * Прогноз Дзен-мани от плана, поставленного руками, отличаем подписью: первое —
 * догадка по регулярному платежу, второе — намерение человека.
 */
export function ZenPlannedList({
  rows,
  base,
  today,
  until,
}: {
  rows: PlannedOp[] | null;
  base: string;
  today: string;
  /** Последний день окна, ISO. Нужен пустому состоянию: без него «планов
   *  нет» звучит как «нет вообще», хотя вперёд мы смотрим только до этой даты. */
  until: string;
}) {
  // Меню и окна живут выше списка: последний план, сохранённый как факт,
  // сменяет список пустым состоянием, и окно при этом закрываться не должно.
  const actions = usePlanActions();
  const { byKey } = useAccountDirectory();
  if (rows === null) {
    return (
      <SectionEmpty variant="compact">
        Планы приезжают из Дзен-мани — подключите синхронизацию
      </SectionEmpty>
    );
  }
  if (rows.length === 0) {
    return (
      <>
        <SectionEmpty variant="compact">
          {/* Называем последний день окна, а не «конец месяца»: виджет смотрит
              вперёд ровно до этой даты, и точное число не оставляет вопроса,
              что именно проверили. Прежнее «ни впереди, ни просроченных»
              читалось как «планов нет вообще». */}
          Планов по {dayAndMonth(until)} нет — и ничего просроченного
        </SectionEmpty>
        {actions.overlay}
      </>
    );
  }
  return (
    <>
    <div className="scroll-soft flex flex-col flex-1 min-h-0 -mx-2">
      {rows.map((p) => {
        const days = Math.round((Date.parse(p.date) - Date.parse(today)) / 86400000);
        // Просроченный план — тот, что человек поставил сам и никто не
        // исполнил. Он не «через −5 дней», он ждёт действия, и полоска у него
        // красная, а не жёлтая (issue #87).
        const overdue = days < 0;
        const inDays = Math.max(0, days);
        const active = actions.menuOpId === p.id;
        const transfer = p.kind === "transfer";
        const detail = p.forecast ? "Прогноз" : p.comment;
        const from = byKey.get(p.accountKey ?? "")?.label || p.account || "Счёт списания";
        const to = byKey.get(p.toAccountKey ?? "")?.label || p.toAccount || "Счёт зачисления";
        const title = transfer
          ? `${from} → ${to}`
          : p.payee || p.category || "Без названия";
        const receipt = transfer && p.toAmount !== null && p.toCurrency &&
          (p.toCurrency !== p.currency || p.toAmount !== p.amount)
          ? formatMoney(p.toAmount, p.toCurrency)
          : null;
        return (
          <button
            key={p.id}
            type="button"
            data-plan-row={p.id}
            aria-expanded={active}
            onClick={(e) => actions.openMenu(p, e.currentTarget)}
            className={`flex w-full h-[56px] shrink-0 items-center justify-between gap-3 border-b border-border last:border-0 text-left group rounded-lg px-2 transition-colors duration-200 hover:bg-panel2/70 active:bg-panel2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
              active ? "bg-panel2/70" : ""
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <i
                className={`w-[3px] h-6 rounded-sm shrink-0 block ${
                  overdue ? "bg-expense" : inDays <= 1 ? "bg-warn" : "bg-border"
                }`}
              />
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-[14.5px] font-medium group-hover:text-accent">
                  {transfer && <ArrowLeftRight className="w-3.5 h-3.5 text-muted shrink-0" aria-hidden />}
                  <span className="truncate" title={transfer ? title : undefined}>{title}</span>
                </span>
                <span className="block text-[12px] text-muted truncate">
                  {formatDate(p.date, "short")} ·{" "}
                  {overdue ? (
                    <span className="text-expense font-medium">
                      Просрочен на {-days} {pluralRu(-days, ["день", "дня", "дней"])}
                    </span>
                  ) : inDays === 0 ? (
                    "Сегодня"
                  ) : inDays === 1 ? (
                    "Завтра"
                  ) : (
                    `Через ${inDays} дн.`
                  )}
                  {detail ? ` · ${detail}` : ""}
                </span>
              </span>
            </span>
            <span
              className={`block text-right font-mono tabular-nums font-semibold text-[15px] shrink-0 ${
                transfer ? "text-muted" : p.kind === "income" ? "text-income" : "text-expense"
              }`}
            >
              {transfer ? formatMoney(p.amount, p.currency) : (
                <>{p.kind === "income" ? "+" : "−"}{formatMoney(p.amountBase, base)}</>
              )}
              {receipt && <span className="block text-xs font-normal">→ {receipt}</span>}
            </span>
          </button>
        );
      })}
    </div>
    {actions.overlay}
    </>
  );
}

export function ObservationsList({
  m,
  limit = 5,
}: {
  m: DashboardModel;
  limit?: number;
}) {
  const rows = m.notices.slice(0, limit);
  const excess = m.spikes
    .filter((s) => s.ym === m.ym)
    .reduce((sum, r) => sum + Math.max(0, r.current - r.baseline), 0);

  if (rows.length === 0) {
    return (
      <div className="text-sm text-muted py-3">
        {m.month.running
          ? "Ничего необычного — месяц идёт в своих обычных пределах"
          : "Ничего необычного — месяц прошёл в своих обычных пределах"}
      </div>
    );
  }

  // Значок наблюдения того же размера, что и кружок категории: мелкая точка
  // рядом с крупным значком читалась как две разные породы строк.
  const badge = {
    plan: { icon: Target, tone: "text-expense", bg: "bg-expense/12" },
    spike: { icon: TrendingUp, tone: "text-expense", bg: "bg-expense/12" },
    price: { icon: ArrowUpRight, tone: "text-warn", bg: "bg-warn/15" },
    missed: { icon: Clock, tone: "text-accent", bg: "bg-accent/12" },
    insight: { icon: Lightbulb, tone: "text-accent", bg: "bg-accent/12" },
  } as const;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex flex-col">
        {rows.map((r) => {
          const b = badge[r.kind];
          const Icon = b.icon;
          return (
            <div
              key={r.id}
              className="flex items-start justify-between gap-3 py-2.5 border-b border-border last:border-0"
            >
              <span className="flex items-start gap-3 min-w-0">
                {r.category ? (
                  <span className="mt-0.5 shrink-0">
                    <CategoryDot category={r.category} size="w-7 h-7" />
                  </span>
                ) : (
                  <span
                    className={`mt-0.5 w-7 h-7 rounded-full shrink-0 grid place-items-center ${b.bg} ${b.tone}`}
                  >
                    <Icon className="w-4 h-4" aria-hidden="true" />
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block text-[14.5px] font-medium truncate">{r.title}</span>
                  <span className="block text-[12.5px] text-muted leading-snug">{r.body}</span>
                </span>
              </span>
              {r.value !== undefined && (
                <span className="font-mono tabular-nums font-semibold text-[14px] shrink-0 pt-1">
                  {formatMoney(r.value, m.base)}
                </span>
              )}
            </div>
          );
        })}

        {excess > 0 && (
          <div className="flex items-start justify-between gap-3 py-2.5 border-b border-border last:border-0">
            <span className="flex items-start gap-3 min-w-0">
              <span className="mt-0.5 w-7 h-7 rounded-full shrink-0 grid place-items-center bg-expense/12 text-expense">
                <Sigma className="w-4 h-4" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-[14.5px] font-medium truncate">
                  Сверх обычного за месяц
                </span>
                <span className="block text-[12.5px] text-muted leading-snug">
                  Суммарно по разогнавшимся статьям
                </span>
              </span>
            </span>
            <span className="font-mono tabular-nums font-semibold text-[14px] shrink-0 pt-1 text-expense">
              +{formatMoney(excess, m.base)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
