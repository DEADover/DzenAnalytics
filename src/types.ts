export type Currency = "RUB" | "USD" | "CNY" | "TRY" | string;

/**
 * Kinds of money movement we track.
 *
 *   • expense  — money out, classifies into expense KPIs and category totals.
 *   • income   — money in, classifies into income KPIs.
 *   • transfer — between two of the user's own accounts, neutral on net.
 *   • refund   — money back from a previous expense (returned purchase,
 *                cashback within an expense category, etc.). Renders as
 *                an inflow on the account, but aggregates as a *negative
 *                expense* on the original category — i.e. it shrinks the
 *                category's spend, never inflates income totals.
 *                Zenmoney encodes refunds as `income > 0` transactions
 *                tagged with an *expense* category (a tag whose
 *                `showOutcome` flag is on). See `zenmoneyMap.ts`.
 */
export type TxKind = "expense" | "income" | "transfer" | "refund";

export interface RawRow {
  date: string;
  categoryName: string;
  payee: string;
  comment: string;
  outcomeAccountName: string;
  outcome: string;
  outcomeCurrencyShortTitle: string;
  incomeAccountName: string;
  income: string;
  incomeCurrencyShortTitle: string;
  createdDate: string;
  changedDate: string;
  qrCode: string;
}

export interface Transaction {
  id: string;
  date: string;
  category: string;
  subcategory: string | null;
  categoryFull: string;
  categoryOriginal?: string;
  subcategoryOriginal?: string | null;
  categoryFullOriginal?: string;
  payee: string;
  payeeOriginal?: string;
  /**
   * Raw payee text exactly as the bank printed it
   * (`ZenTransaction.originalPayee` from the API). Immutable —
   * never modified by any pipeline. Useful as a "trust but verify"
   * hint in the Edit modal when the user wonders where a weird name
   * came from. Null on CSV imports (we only see one already-cleaned
   * column there) and on transactions that pre-date Zenmoney's
   * `originalPayee` field.
   */
  payeeRaw?: string | null;
  /**
   * Counterparty title from the user's OWN Zenmoney merchant dictionary
   * (`ZenTransaction.merchant` → `ZenMerchant.title`) — Дзен has no global
   * brand catalogue, so this is whatever the user accumulated. Different from
   * `payee` — payee is the text on the operation, brand is the
   * specific merchant entity the user / Zenmoney tagged the
   * transaction with. Null when there's no brand attached. CSV
   * imports always have null — only the API populates this field.
   */
  brand?: string | null;
  /** ID из облачной операции до применения локальных правок. */
  originalMerchantId?: string;
  comment: string;
  outcomeAccount: string;
  outcomeAmount: number;
  outcomeCurrency: Currency;
  incomeAccount: string;
  incomeAmount: number;
  incomeCurrency: Currency;
  kind: TxKind;
  amount: number;
  currency: Currency;
  account: string;
  /**
   * Номера счетов в Дзен-мани (`ZenAccount.id`) — к названиям выше.
   *
   * Названия счетов в Дзен-мани не уникальны: у человека бывает два счёта
   * «Т-Банк» или «Наличные» в разных валютах. Отбирать, группировать и
   * отправлять в облако по названию значит склеивать такие счета и уводить
   * правку не на тот. Поэтому тождество счёта — номер, а название — подпись.
   * `undefined` у операций из CSV: там счёт известен только по названию (см.
   * `accountKey`).
   */
  accountId?: string;
  outcomeAccountId?: string;
  incomeAccountId?: string;
  /**
   * Ключи счетов — тождество для отбора, группировки и запоминания (см.
   * `lib/accountKey`): номер счёта, у долговых — общее название. Читать
   * через `txAccountKey` / `txOutKey` / `txInKey`: без ключа — название.
   */
  accountKey?: string;
  outcomeAccountKey?: string;
  incomeAccountKey?: string;
  amountBase: number;
  /** Bank-original operation amount when the bank converted currencies
   *  (e.g. 5 000 TRY on a USD account). Null when op currency = account currency. */
  opAmount: number | null;
  /** ISO code of the bank-original operation currency. */
  opCurrency: string | null;
  createdAt: string;
  /**
   * «Новая» операция — Дзен-мани помечает так всё, что приехало из банка и
   * чего пользователь ещё не открывал (поле `viewed: false` в API). В самом
   * Дзене такие подсвечены; здесь мы их показываем и даём отобрать.
   * `undefined` у операций из CSV — там этого понятия нет.
   */
  unseen?: boolean;
  /**
   * Чей счёт, на котором лежит операция, — участник общего аккаунта (#92, #95).
   *
   * ЭТО НЕ `ZenTransaction.user`. Проверено на живом общем аккаунте: `user`
   * стоит один и тот же у ВСЕХ записей — это владелец подписки, а не тот, кто
   * завёл операцию. Даже у операций, созданных с дополнительного аккаунта.
   * Различает участников единственное поле — `role` у СЧЁТА:
   *
   *   • `null`   — общий счёт, виден всем;
   *   • номер    — личный счёт этого участника, остальным Дзен-мани его не
   *                показывает (а по API всё равно отдаёт — отсюда #95).
   *
   * У перевода берём ту ногу, что личная: перевод, коснувшийся личного счёта,
   * — дело его хозяина. `undefined` у операций из CSV.
   */
  member?: number | null;
  /**
   * Строка, которую аналитика достроила из настоящей операции (комиссия
   * перевода — см. `stripFromAnalytics`): id той операции. Списки открывают по
   * нему её саму — своей записи у такой строки нет.
   */
  sourceId?: string;
  /**
   * Трата в категории «только доход» (у тега включены доходы и выключены
   * расходы) — по правилу Дзен-мани это возврат дохода: она уменьшает доход
   * своей категории, а не считается расходом (режим разницы «только для
   * категорий с возвратами»). Зеркало `kind: "refund"`. Ставится при разборе
   * данных Дзен-мани; в ленте операция остаётся обычной тратой.
   */
  incomeRefund?: boolean;
  /**
   * Вторая и следующие категории операции (#69) — полными названиями, как
   * `categoryFull`: «Отпуск» или «Путешествия / Отпуск».
   *
   * Дзен-мани разрешает поставить операции несколько категорий. Первая —
   * основная, по ней ведётся вся аналитика; остальные многие используют как
   * теги («Отпуск», «Ремонт»). Раньше мы брали только первую, а остальные
   * отбрасывали: такой категории не было ни в фильтре, ни в поиске, а в
   * справочнике у неё стояло ноль операций.
   *
   * В суммах по категориям эти названия не участвуют — операция считается один
   * раз, по основной. `undefined` у операций из CSV: в выгрузке Дзен-мани
   * категория одна.
   */
  extraCategories?: string[];
}

export interface CurrencyRates {
  base: Currency;
  rates: Record<Currency, number>;
}

export type DataSource = "csv" | "api";

export interface ImportMeta {
  importedAt: string;
  fileName: string;
  totalRows: number;
  parsed: number;
  skipped: number;
  /** Where this data came from. CSV-imported and API-synced datasets are mutually exclusive. */
  source?: DataSource;
}
