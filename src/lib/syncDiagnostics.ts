// Диагностика синхронизации с Дзен-мани.
//
// Зачем: когда синхронизация ломается у отдельных людей, раньше от неё
// оставались тост на 5 секунд и строка журнала без подробностей — ни шага, на
// котором упало, ни кода ответа сервера, ни версии. Понять причину по
// скриншоту было нельзя. Здесь — запись об ошибке (что, где, когда, на какой
// версии), понятный человеку текст, пауза перед автоповтором и отчёт, который
// пользователь копирует одной кнопкой. Ни токена, ни сумм, ни названий в
// отчёт не попадает.

import { formatAppErrors, type AppError } from "./appErrors";
import { ZenApiError } from "./zenmoney";

/** Шаг, на котором синхронизация или отправка остановилась. */
export type SyncStage =
  | "request"
  | "plans"
  | "cloud"
  | "save"
  | "apply"
  | "calibrate"
  | "budgets"
  | "finish"
  | "push-prepare"
  | "push-send"
  | "push-apply";

export const STAGE_LABEL: Record<SyncStage, string> = {
  request: "Запрос изменений у Дзен-мани",
  plans: "Запрос планов",
  cloud: "Перенос настроек",
  save: "Сохранение в браузере",
  apply: "Разбор операций и правил",
  calibrate: "Балансы счетов",
  budgets: "Бюджеты и планы",
  finish: "Завершение",
  "push-prepare": "Подготовка правок",
  "push-send": "Отправка правок в Дзен-мани",
  "push-apply": "Приём ответа Дзен-мани",
};

export interface SyncFailure {
  /** Когда случилось, ISO. */
  at: string;
  kind: "pull" | "push";
  stage: SyncStage;
  /** HTTP-статус ответа Дзен-мани; null — до ответа дело не дошло. */
  status: number | null;
  /** Код ошибки из ответа сервера, если он его прислал. */
  code: string | null;
  /** Тип ошибки: ZenApiError, TypeError, QuotaExceededError… */
  name: string;
  message: string;
  /** Первые строки стека — где именно в коде. Без данных пользователя. */
  stack: string | null;
  /** Версия панели, на которой случилось. */
  version: string;
  /** Сколько синхронизаций подряд закончились ошибкой (включая эту). */
  streak: number;
  /** Сколько Дзен-мани просил подождать (429 с `Retry-After`), мс. */
  retryAfterMs?: number | null;
}

/** Разобрать пойманное исключение в запись об ошибке. */
export function describeFailure(
  e: unknown,
  ctx: { kind: SyncFailure["kind"]; stage: SyncStage; streak: number; version: string; now?: Date }
): SyncFailure {
  const err = e instanceof Error ? e : new Error(typeof e === "string" ? e : "Неизвестная ошибка");
  const status = e instanceof ZenApiError ? e.status : null;
  const code = e instanceof ZenApiError ? e.code : null;
  const retryAfterMs = e instanceof ZenApiError ? e.retryAfterMs : null;
  // DOMException (QuotaExceededError и т.п.) — тоже Error, имя берём как есть.
  const stack = err.stack
    ? err.stack
        .split("\n")
        .slice(0, 6)
        .map((l) => l.trim())
        .join("\n")
    : null;
  return {
    at: (ctx.now ?? new Date()).toISOString(),
    kind: ctx.kind,
    stage: ctx.stage,
    status,
    code,
    name: err.name || "Error",
    message: err.message || String(e),
    stack,
    version: ctx.version,
    streak: ctx.streak,
    ...(retryAfterMs ? { retryAfterMs } : {}),
  };
}

/** Похоже на обрыв сети: браузер не получил ответа вовсе. */
function isNetworkError(f: Pick<SyncFailure, "name" | "message" | "status">): boolean {
  if (f.status !== null) return false;
  return (
    f.name === "TypeError" &&
    /failed to fetch|load failed|networkerror|network request failed/i.test(f.message)
  );
}

const DEBT_PAIR_REJECTION = /debt\s*(?:→|->)\s*debt transaction is not allowed/i;

/** Одно объяснение для уведомления, диагностики и журнала.
 * Текст сервера может содержать значения полей. В подсказки его не подставляем. */
export function explainFailure(f: SyncFailure) {
  const { status, stage, message } = f;
  const sending = stage === "push-send";
  const checkQueue = "Перед повторной отправкой выполните полную синхронизацию и проверьте очередь правок.";
  const retry = sending ? checkQueue : "Повторите попытку через несколько минут.";
  const support = "Если ошибка повторится, скопируйте отчёт из диагностики для поддержки.";
  const explain = (reason: string, action: string) => ({ reason, action });

  if (status !== null) {
    // Статус определяет дальнейшее действие, но не причину отказа.
    // Уточняем причину только по явной формулировке в ответе API.
    if ((status === 400 || status === 422) && DEBT_PAIR_REJECTION.test(message))
      return explain("Дзен-мани отклонил операцию с двумя долговыми счетами.", "Откройте очередь правок и замените один из счетов на обычный.");
    const reason = `Сервер Дзен-мани ответил ошибкой (${status}).`;
    if (status === 401)
      return explain(reason, "Войдите заново в тот же аккаунт. Не нажимайте «Отключить», чтобы сохранить правки.");
    if (status === 429 && f.retryAfterMs)
      return explain(reason, `Подождите не меньше ${Math.ceil(f.retryAfterMs / 1000)} с перед следующей попыткой.`);
    if (status === 429) return explain(reason, "Повторите попытку позже.");
    if (status === 408 || status >= 500) return explain(reason, retry);
    if (stage === "cloud") return explain(reason, "Повторите синхронизацию позже.");
    return explain(reason, "Откройте запись в журнале синхронизаций, чтобы посмотреть ответ сервера.");
  }

  if (stage === "push-prepare" && message.startsWith("Связанные изменения не помещаются"))
    return explain("Панель не смогла собрать связанные изменения в один запрос.", "Проверьте объём правок в очереди. Лимит панели — 100 операций и 250 КБ на запрос.");
  if (f.name === "ZenTimeoutError")
    return explain(`${message}.`, sending ? checkQueue : "Проверьте соединение и повторите попытку.");
  if (isNetworkError(f) || f.name === "NetworkError")
    return explain("Браузер не получил ответ Дзен-мани.", sending
      ? `Проверьте интернет. ${checkQueue}` : "Проверьте интернет, VPN и блокировщики запросов. Затем повторите попытку.");
  if (f.name === "QuotaExceededError")
    return explain("В браузере не хватает места для сохранения данных.", "Освободите место на диске или удалите старые резервные копии в настройках. Не очищайте данные сайта.");
  if (f.name === "SecurityError" || f.name === "NotAllowedError")
    return explain("Браузер ограничил доступ к данным сайта.", "Проверьте разрешения сайта на хранение данных и повторите попытку в этом же профиле браузера.");
  if (f.name === "VersionError")
    return explain("Версия локальной базы не подходит этой версии панели.", "Закройте другие вкладки панели и откройте последнюю версию. Не очищайте данные сайта.");
  if (f.name === "AbortError")
    return explain("Операция прервана до завершения.", sending || stage === "push-apply" ? checkQueue : "Повторите попытку, оставив вкладку открытой.");
  if (f.name === "SyntaxError" && ["request", "plans", "push-send"].includes(stage))
    return explain("Панель не смогла прочитать ответ Дзен-мани.", retry);
  if (stage === "push-prepare" && message.startsWith("Данных из Дзен-мани ещё нет"))
    return explain("В панели ещё нет данных Дзен-мани.", "Сначала выполните синхронизацию, затем отправьте правки.");
  const reasons: Record<SyncStage, string> = {
    request: "Не удалось загрузить изменения из Дзен-мани.",
    plans: "Не удалось загрузить запланированные операции.",
    cloud: "Не удалось обновить настройки на всех подключённых устройствах.",
    save: "Не удалось сохранить обновление в браузере.",
    apply: "Не удалось обработать операции и применить правила.",
    calibrate: "Не удалось пересчитать остатки на счетах.",
    budgets: "Не удалось обновить бюджеты и планы.",
    finish: "Не удалось завершить синхронизацию.",
    "push-prepare": "Не удалось подготовить правки к отправке.",
    "push-send": "Дзен-мани не подтвердил отправку.",
    "push-apply": "Панель получила ответ, но не смогла применить изменения.",
  };
  return explain(reasons[stage], sending || stage === "push-apply" ? checkQueue : `Повторите попытку. ${support}`);
}

/** Для отклонённой строки нет отдельной записи о сбое всего запроса.
 * Сохраняем ответ API в причине пропуска, не добавляя догадки о полях. */
export function rejectedTransactionReason(f: SyncFailure): string {
  const { reason, action } = explainFailure(f);
  if (DEBT_PAIR_REJECTION.test(f.message))
    return `${reason} ${action}`;
  const message = f.message.trim();
  return message && message !== `HTTP ${f.status}`
    ? `Ответ Дзен-мани (HTTP ${f.status}) «${message}»`
    : reason;
}

export function friendlyFailure(f: SyncFailure): string {
  const { reason, action } = explainFailure(f);
  return `${reason} ${action}`;
}

/** В плашке оставляем ближайшее действие. Полное объяснение хранится в журнале. */
export function failureNotice(f: SyncFailure): string {
  const { status, stage, name } = f;
  if (stage === "cloud") {
    const { action } = explainFailure(f);
    if (status !== null) return `Не удалось перенести настройки (${status}). ${action}`;
    if (isNetworkError(f) || name === "NetworkError" || name === "ZenTimeoutError")
      return "Не удалось перенести настройки. Проверьте подключение к интернету.";
    if (!["QuotaExceededError", "SecurityError", "NotAllowedError", "VersionError"].includes(name))
      return "Не удалось перенести настройки. Повторите синхронизацию позже.";
  }
  const sending = stage === "push-send" || stage === "push-apply";
  const check = "Перед повтором выполните полную синхронизацию и проверьте очередь.";
  if (status !== null) {
    if (status === 401) return "Войдите снова в тот же аккаунт Дзен-мани. Не отключайте его, чтобы сохранить правки.";
    if (status === 429) return f.retryAfterMs
      ? `Слишком много запросов. Повторите через ${Math.ceil(f.retryAfterMs / 1000)} с.`
      : "Слишком много запросов. Повторите позже.";
    if ((status === 400 || status === 422) && DEBT_PAIR_REJECTION.test(f.message))
      return "В операции два долговых счёта. Замените один из них на обычный.";
    if (status === 408 || status >= 500)
      return `Ошибка Дзен-мани (${status}). ${sending ? check : "Повторите через несколько минут."}`;
    return `Ошибка Дзен-мани (${status}). Подробности в журнале синхронизаций.`;
  }
  if (name === "QuotaExceededError") return "Нет места для сохранения. Освободите место на диске. Не очищайте данные сайта.";
  if (name === "SecurityError" || name === "NotAllowedError") return "Разрешите браузеру сохранять данные этого сайта.";
  if (name === "VersionError") return "Закройте другие вкладки приложения и обновите страницу. Не очищайте данные сайта.";
  if (stage === "push-prepare" && f.message.startsWith("Связанные изменения не помещаются"))
    return "Разделите правки на группы до 100 операций и 250 КБ.";
  if (stage === "push-prepare" && f.message.startsWith("Данных из Дзен-мани ещё нет"))
    return "Перед отправкой загрузите данные из Дзен-мани.";
  if (isNetworkError(f) || name === "NetworkError" || name === "ZenTimeoutError")
    return sending ? `Дзен-мани не подтвердил отправку. ${check}` : "Нет ответа от Дзен-мани. Проверьте подключение к интернету.";
  if (!sending && name === "AbortError") return "Синхронизация прервалась. Повторите попытку и оставьте вкладку открытой.";
  if (!sending && name === "SyntaxError" && (stage === "request" || stage === "plans"))
    return "Не удалось прочитать ответ Дзен-мани. Повторите попытку позже.";
  if (sending) return `${stage === "push-apply" ? "Не удалось применить ответ Дзен-мани." : "Дзен-мани не подтвердил отправку."} ${check}`;
  return `${explainFailure(f).reason} Повторите попытку.`;
}

/** Последствия сбоя зависят от того, успела ли панель отправить запрос. */
export function failureImpact(f: SyncFailure): string {
  if (f.stage === "push-prepare") return "Отправка из очереди ещё не началась.";
  if (f.stage === "push-apply" || (f.stage === "push-send" &&
    (f.status === null || f.status === 408 || f.status >= 500)))
    return "Сервер мог принять часть правок. Не создавайте эти операции заново.";
  if (f.kind === "push") return "Отправка завершилась не для всех правок.";
  return "Данные в панели могут быть неполными или устаревшими.";
}

/** Одна строка для журнала: шаг, код ответа и текст ошибки как есть. */
export function failureDetails(f: SyncFailure): string {
  const parts = [`Шаг: ${STAGE_LABEL[f.stage]}`];
  if (f.status !== null) parts.push(`HTTP ${f.status}${f.code ? ` (${f.code})` : ""}`);
  parts.push(`${f.name}: ${f.message}`);
  parts.push(`Версия ${f.version}`);
  return parts.join(" · ");
}

/**
 * Пауза перед следующей автоматической попыткой после N ошибок подряд:
 * 1 → 2 → 5 → 15 → 30 минут. Без неё автосинхронизация при сбое стучалась
 * каждые 30 секунд: за час затирала журнал (а с ним — момент первого сбоя) и
 * могла сама нарваться на ограничение частоты запросов. Ручная синхронизация
 * паузу не ждёт.
 */
const BACKOFF_MIN = [1, 2, 5, 15, 30];
export function backoffMs(streak: number): number {
  if (streak <= 0) return 0;
  return BACKOFF_MIN[Math.min(streak, BACKOFF_MIN.length) - 1] * 60_000;
}

/** Когда можно следующую автопопытку; null — паузы нет. */
export function nextAutoRetryAt(f: SyncFailure | null): number | null {
  if (!f || f.streak <= 0) return null;
  // Сервер сам сказал, когда можно (429), — раньше этого не стучимся.
  return new Date(f.at).getTime() + Math.max(backoffMs(f.streak), f.retryAfterMs ?? 0);
}

/**
 * Сбой ещё продолжается: после него не было удачной попытки того же рода.
 * Удача обнуляет `streak`, поэтому судим по нему, а не по времени: время
 * удачи и ошибки может совпасть до миллисекунды (часы, подменённые в тестах,
 * или ошибка в ту же секунду), и «новее» на равных отметках ломалось.
 */
export function isFailureActive(f: SyncFailure | null): boolean {
  return !!f && f.streak > 0;
}

/** Токен перестал приниматься и с тех пор ни синхронизация, ни отправка не прошли. */
export function isAuthExpired(f: SyncFailure | null): boolean {
  return isFailureActive(f) && f!.status === 401;
}

/**
 * В консоль браузера — и в рабочей сборке: человек, которого попросили
 * «открыть консоль», должен увидеть там причину. Без токена и данных.
 */
export function logFailure(f: SyncFailure): void {
  console.error(
    `[DzenAnalytics] ${f.kind === "push" ? "Отправка правок" : "Синхронизация"} не удалась — ${failureDetails(f)}`,
    f.stack ? `\n${f.stack}` : ""
  );
}

// ───────────────────────── отчёт ─────────────────────────

export interface SyncReportInput {
  version: string;
  origin: string;
  userAgent: string;
  now: Date;
  loginMethod: "oauth" | "token" | null;
  pushMode: string;
  autoSync: string;
  cloudSettings: string;
  lastSyncAt: string | null;
  serverTimestamp: number;
  pullFailure: SyncFailure | null;
  pushFailure: SyncFailure | null;
  cache: { transactions: number; accounts: number; tags: number; bytes: number | null } | null;
  pending: Record<string, number>;
  storage: { usage: number; quota: number } | null;
  profiles: number;
  log: { ts: number; kind: string; status: string; title: string; error?: string; repeat?: number }[];
  /** Ошибки приложения вне синхронизации (lib/appErrors). */
  appErrors?: readonly AppError[];
}

const fmtDate = (iso: string | number | null) =>
  iso === null || iso === 0 ? "—" : new Date(iso).toLocaleString("ru-RU");
const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} МБ`;

/** Текст отчёта: только состояние и счётчики, без токена, сумм и названий. */
export function formatSyncReport(r: SyncReportInput): string {
  const lines: string[] = [];
  lines.push("DzenAnalytics — отчёт о синхронизации");
  lines.push(`Составлен: ${r.now.toLocaleString("ru-RU")}`);
  lines.push(`Версия: ${r.version}`);
  lines.push(`Адрес: ${r.origin}`);
  lines.push(`Браузер: ${r.userAgent}`);
  lines.push("");
  lines.push(
    `Вход: ${r.loginMethod === "oauth" ? "кнопкой «Войти через Дзен-мани»" : r.loginMethod === "token" ? "токен вставлен вручную" : "неизвестно (подключено до версии с отчётом)"}`
  );
  lines.push(`Отправка правок: ${r.pushMode}`);
  lines.push(`Автосинхронизация: ${r.autoSync}`);
  lines.push(`Перенос настроек: ${r.cloudSettings}`);
  lines.push(`Последняя удачная синхронизация: ${fmtDate(r.lastSyncAt)}`);
  lines.push(`Метка сервера: ${r.serverTimestamp ? fmtDate(r.serverTimestamp * 1000) : "—"}`);
  lines.push("");
  for (const [label, f] of [
    ["синхронизации", r.pullFailure],
    ["отправки правок", r.pushFailure],
  ] as const) {
    if (!f) {
      lines.push(`Последняя ошибка ${label}: нет`);
      continue;
    }
    const past = isFailureActive(f) ? "" : ", уже прошла";
    lines.push(`Последняя ошибка ${label}: ${fmtDate(f.at)} (подряд: ${f.streak}${past})`);
    lines.push(`  ${failureDetails(f)}`);
    if (f.stack) lines.push(...f.stack.split("\n").map((l) => `  ${l}`));
  }
  lines.push("");
  lines.push(
    r.cache
      ? `Данные Дзен-мани в браузере: операций ${r.cache.transactions}, счетов ${r.cache.accounts}, категорий ${r.cache.tags}${r.cache.bytes !== null ? `, ${mb(r.cache.bytes)}` : ""}`
      : "Данные Дзен-мани в браузере: нет"
  );
  const pend = Object.entries(r.pending).filter(([, n]) => n > 0);
  lines.push(`Очередь правок: ${pend.length ? pend.map(([k, n]) => `${k} ${n}`).join(", ") : "пусто"}`);
  if (r.appErrors) lines.push(...formatAppErrors(r.appErrors));
  lines.push(
    r.storage ? `Место сайта в браузере: занято ${mb(r.storage.usage)} из ${mb(r.storage.quota)}` : "Место сайта в браузере: неизвестно"
  );
  lines.push(`Профилей (аккаунтов) в панели: ${r.profiles}`);
  lines.push("");
  lines.push("Журнал (последние записи):");
  for (const e of r.log.slice(0, 15)) {
    const rep = e.repeat && e.repeat > 1 ? ` ×${e.repeat}` : "";
    lines.push(`  ${fmtDate(e.ts)} · ${e.title} · ${e.status}${rep}${e.error ? ` · ${e.error}` : ""}`);
  }
  if (r.log.length === 0) lines.push("  пусто");
  return lines.join("\n");
}
