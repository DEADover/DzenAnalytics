// Backup helpers — gather the full IndexedDB snapshot into a JSON blob and
// trigger a browser download. Used by both manual «Backup» button on the
// /import page and the scheduled backup store.
//
// Token-like secrets are explicitly excluded. The Zenmoney access token and
// raw entity cache are intentionally NOT exported — those should never leave
// the device unencrypted.

import { downloadBlob } from "./downloadBlob";
import * as db from "./db";
import { compressText } from "./snapshotFile";

// Версия 2 добавила настройки и правки, которых в списке не было: правки
// счетов, контрагентов и категорий, планы бюджета, разрезы данных, оформление.
// Старые бэкапы (version 1) читаются как раньше — недостающие ключи просто
// пропускаются при восстановлении.
// Версия 3 добавила то, что живёт не в IndexedDB: тему оформления. Она лежит
// в localStorage, и сторож полноты её не видел — бэкап молча не восстанавливал
// светлую/тёмную. Старые бэкапы читаются по-прежнему: недостающего раздела
// просто нет.
export const BACKUP_VERSION = 3;

/**
 * Ключи, которые в бэкап НЕ идут, и почему.
 *
 * Список нужен не для кода, а для теста-сторожа: он сверяет всё, что
 * приложение пишет в базу, с суммой «в бэкапе» и «здесь». Появился новый
 * стор — тест упадёт и заставит принять решение. Раньше такого датчика не
 * было, и список бэкапа отстал на десяток ключей: пользователи теряли правки
 * счетов, контрагентов, настройки бюджета и разрезы данных.
 */
export const BACKUP_EXCLUDED_KEYS: Record<string, string> = {
  // Секреты — не должны покидать устройство в открытом JSON.
  zenmoneyToken: "токен доступа",
  zenmoneyCache: "сырой кэш сущностей Дзен-мани, тянет за собой весь объём",
  // Режим экрана, а не настройка данных: восстановленный бэкап не должен
  // внезапно прятать или открывать суммы на новом устройстве.
  hideAmounts: "«Скрыть суммы» — режим этого экрана, не переносится",
  activeSavedViewId: "выбранный пресет на этом устройстве, сами пресеты входят в копию",
  // Метки времени и точки синхронизации: привязаны к токену и к конкретной
  // машине, восстанавливать в них нечего.
  zenmoneyLastSyncAt: "метка времени, восстанавливать нечего",
  zenmoneyLastPushAt: "метка времени, восстанавливать нечего",
  zenmoneyServerTimestamp: "точка синхронизации, привязана к токену",
  zenmoneyFeedStamp: "из какого кэша собрана лента — про это устройство; без неё лента один раз соберётся заново",
  // Диагностика синхронизации — про ЭТО устройство и его попытки: перенесённая
  // на другое, чужая ошибка показала бы «Войти заново» там, где всё в порядке.
  zenmoneyPullFailure: "последняя ошибка синхронизации на этом устройстве",
  zenmoneyPendingIssues: "ошибки отдельных правок на этом устройстве",
  zenmoneyPushFailure: "последняя ошибка отправки на этом устройстве",
  zenmoneyLoginMethod: "как подключён токен, а сам токен в бэкап не входит",
  // Производное: восстановится само.
  cloudSnapshotIndex: "снимки облака, их объём в бэкапе неуместен",
  syncLog: "журнал синхронизаций",
  // Согласие на перенос и точка слияния — про ЭТО устройство и этот аккаунт.
  // Восстановленное на другом устройстве, оно само включило бы запись в
  // Дзен-мани и спутало бы слияние чужими временами правок.
  cloudSettings: "перенос настроек через Дзен-мани: согласие и точка слияния этого устройства",
  // Учится человек за этим компьютером: восстановленный на другом, прогресс
  // спрятал бы там знакомство от того, кто панель ещё не видел.
  "dzenanalytics:tour": "пройденные главы обучения — про человека за этим устройством",
};

/**
 * Every `meta`-store key that's part of a full local snapshot — the SINGLE
 * source of truth so backup (build) and restore never drift. Each is a
 * `db.loadJSON`/`db.saveJSON` blob; transactions / rates / importMeta have
 * their own stores and are handled explicitly.
 *
 * Includes the user's UN-PUSHED local changes (edits, drafts, deletions, tag
 * edits) so a restore brings back work not yet synced to the cloud — the whole
 * point of "restore if the browser dies". Secrets (Zenmoney token, raw entity
 * cache) are deliberately excluded — they must never leave the device in a
 * plain JSON backup.
 */
export const BACKUP_META_KEYS = [
  // settings / analytics config
  "budgets", // legacy flat budgets (Record<category, number>)
  "budgetsV2", // plan/fact budget lines (BudgetLine[])
  // Исторические курсы ЦБ по датам. Формально это кэш, и раньше он в бэкап не
  // шёл — «подтянется заново». Но тянется он теперь не быстрее одного запроса
  // в секунду (условия сервиса курсов), то есть три года валютной истории это
  // минут двенадцать ожидания, а при недоступном зеркале суммы не сойдутся
  // вовсе. Цена вопроса — 0,6 МБ на те же три года, и она того стоит.
  "histDayRates",
  // Версия правила, по которому найдены эти курсы: едет вместе с ними, иначе
  // восстановленный старый индекс не прошёл бы разовую чистку.
  "histDayRatesRule",
  "goals",
  "counterpartyNotes", // заметки о контрагентах и должниках (#119)
  "calibration",
  "fireExcludedAccounts",
  "whatIfScenario", // сценарии «Что-если» и их допущения
  "includeOffBalance",
  "savedViews",
  "annotations", // legacy — feature archived (see archive/annotations); data preserved
  "categoryFlags", // legacy — kept so old backups round-trip
  "inflation", // legacy — feature removed; kept so old backups round-trip
  "userAliases", // как звать людей на общем аккаунте Дзен-мани (#92)
  "userOwner", // кого из них считать собой (#92)
  "membersShowForeign", // показывать ли чужие личные счета — хранится обратным, см. useMembersStore (#95)
  "reportPeriod",
  "categoryRules",
  "duplicateExclusions",
  "counterpartySeen", // даты первого появления в справочнике
  "counterpartyHistory", // история групп и подтверждённые соответствия
  "counterpartyExclusions", // пары разных контрагентов
  "budgetSettings", // периметр счетов, переводы, вид и прогноз бюджета
  "healthBenchmarks", // «Ориентиры» в «Финансовом здоровье»: категории, счета, пороги
  "ruleHints", // журнал ручных исправлений для подсказок правил и спрятанные подсказки
  "dataSlices", // разрезы данных
  "displaySettings", // оформление: размер текста в таблицах, копейки и т.п.
  "columnWidths", // свои ширины столбцов по таблицам
  "diffModes", // столбцы разницы: «₽», «%» или «₽ и %» — по таблицам
  "freeMoneySettings", // виджет «Свободные деньги»: метод деления по дням и резерв (#96)
  "tagMode", // что считать тегами: хэштеги из комментария или вторые категории (#69)
  "accountsView", // как настроена страница «Счета»: вкладка, фильтры, порядок
  "dashboardLayout", // как разложены виджеты на главной
  "headerNav", // какие разделы стоят в меню шапки, а какие — в «Ещё»
  "headerNavIconsOnly", // меню шапки одними значками
  "headerNavIconWidth", // ширина кнопок меню одними значками
  "quickSettings", // что стоит в панели быстрых настроек (шестерёнка)
  "analyticsExcludedCategories", // категории, убранные из аналитики
  "categoryMeta", // иконки и цвета категорий
  "backupInterval", // как часто напоминать о бэкапе
  // Когда сделали бэкап в прошлый раз. Едет вместе с остальным: восстановились
  // из файла — значит бэкап у вас есть, и напоминать о нём сию секунду незачем.
  "backupLastAt",
  // Фильтр, если человек включил его запоминание (issue #79). Период внутрь
  // снимка не входит — см. `useFilterMemoryStore`.
  "filterMemory",
  // Связи разделённых операций: какая часть из какой операции выросла
  // (issue #69). Сами части — обычные операции и приезжают из Дзен-мани, а
  // вот связь между ними живёт только здесь.
  "splitGroups",
  // ── Настройки подключения к Дзен-мани ──────────────────────────────────
  // Едут в бэкап, но восстанавливаются НЕ как есть: `safePushModeOnRestore`
  // снимает автоматику. Токена в бэкапе нет, так что сами по себе они ничего
  // не делают, — опасен именно момент, когда токен появится снова.
  "zenmoneyPushMode",
  "zenmoneyPushEnabled",
  "zenmoneySnapshotPolicy",
  "zenmoneyAutoSyncEnabled",
  "zenmoneyAutoLinkCounterparties",
  "zenmoneyAutoSyncValue",
  "zenmoneyAutoSyncUnit",
  // un-pushed local changes
  "transactionEdits",
  // Кто записал правку — правило или человек. Едет вместе с самими правками:
  // без этой карты после восстановления автоприменение сочло бы ручные правки
  // своими и переписало бы их при первой же синхронизации (issue #75).
  "transactionEditOrigins",
  // От какой версии облака сделана каждая правка: без неё после
  // восстановления изменение с телефона снова перекрывалось бы старой правкой.
  "transactionEditBases",
  // Когда каждое правило с расписанием отработало в прошлый раз. Без него
  // сразу после восстановления все они запустились бы разом.
  "ruleScheduleRuns",
  "pendingTransactions", // drafts (new operations)
  // Какие из черновиков поправили, пока они ехали в облако: без пометки такой
  // черновик после восстановления сочли бы уже отправленным и выбросили.
  "pendingTransactionsResend",
  // Какие черновики родились из какого файла: без этого после восстановления
  // «Отменить импорт» сносило бы всё подряд, а повторную загрузку того же
  // файла нечем было бы узнать.
  "importBatches",
  "deletedTransactions",
  "deletionConflicts",
  "deletedTransactionsAt", // когда спрятаны — порядок в разделе «Удалённые»
  "deletedPayloads",
  "tagEdits",
  "tagDeletions",
  "accountEdits",
  "counterpartyEdits",
  "newCategories",
  "budgetEdits", // планы бюджета, ещё не уехавшие в Дзен-мани
  "plannedDeletions", // просроченные планы, снятые вручную (issue #71)
  "planActions", // факт, связь и правки запланированных из ленты
] as const;

/**
 * Ключи `localStorage`, которые тоже часть локального состояния.
 *
 * Всё остальное приложение хранит в IndexedDB, но тема выбирается до того,
 * как база успевает открыться (иначе страница мигала бы светлым), и живёт
 * отдельно. В бэкапе она едет своим разделом — вместе с выбранными светлой и
 * тёмной темой и цветами своих тем.
 */
export const BACKUP_LOCAL_KEYS = [
  "dzen.theme",
  "dzen.lightScheme",
  "dzen.darkScheme",
  "dzen.customLight",
  "dzen.customDark",
] as const;

export interface BackupPayload {
  version: number;
  exportedAt: string;
  transactions: unknown;
  rates: unknown;
  importMeta: unknown;
  /** All `BACKUP_META_KEYS` blobs (budgets, edits, drafts, rules, …). */
  [key: string]: unknown;
}

export async function buildBackupPayload(): Promise<BackupPayload> {
  const payload: BackupPayload = {
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    transactions: await db.loadTransactions(),
    rates: await db.loadRates(),
    importMeta: await db.loadImportMeta(),
  };
  for (const k of BACKUP_META_KEYS) {
    payload[k] = await db.loadJSON(k);
  }
  payload.local = readLocal();
  return payload;
}

/**
 * Снимок нужных ключей `localStorage`.
 *
 * Через try/catch, как и в самом хранилище темы: `localStorage` бывает не
 * только отсутствующим, но и объявленным-но-бросающим — в приватном режиме
 * некоторых браузеров и в Node без файла хранилища. Бэкап из-за темы падать
 * не должен.
 */
function readLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const k of BACKUP_LOCAL_KEYS) {
      const v = localStorage.getItem(k);
      if (v !== null) out[k] = v;
    }
  } catch {
    // ignore
  }
  return out;
}

/**
 * Режим отправки, с которым безопасно восстановиться.
 *
 * «Авто» и «При синхронизации» отправляют изменения в облако САМИ. После
 * восстановления это опаснее всего: локальные правки из файла — не обязательно
 * то, что должно уехать в Дзен-мани. Восстановились не из того файла или на
 * чужой машине — и облако молча переписано.
 *
 * Поэтому автоматику снимаем, а сам факт «отправка включена» сохраняем:
 * «Авто» и «При синхронизации» становятся «Ручным», а «Выключено» остаётся
 * выключенным. Человек видит режим, понимает, что его понизили, и включает
 * обратно сам — уже посмотрев, что восстановилось.
 */
export function safePushModeOnRestore(mode: unknown): "off" | "manual" {
  return mode === "off" || mode == null ? "off" : "manual";
}

/** Write a (validated) backup payload back into IndexedDB, restoring every
 *  section. Stores still need re-hydrating afterwards (caller's job) so the
 *  in-memory state matches the freshly-written disk state. */
export async function restoreBackupPayload(
  dump: Record<string, unknown>
): Promise<void> {
  // Всё одной транзакцией (см. `db.writeAll`): оборвись запись посреди —
  // остаётся прежнее состояние целиком, а не смесь бэкапа с тем, что было.
  const meta: Record<string, unknown> = {};
  if (dump.rates) meta.rates = dump.rates;
  if (dump.importMeta) meta.import = dump.importMeta;
  for (const k of BACKUP_META_KEYS) {
    if (dump[k] !== undefined) meta[k] = dump[k];
  }
  // Отправку в Дзен-мани восстанавливаем ПОНИЖЕННОЙ — см. `safePushModeOnRestore`.
  if (dump.zenmoneyPushMode !== undefined) {
    const mode = safePushModeOnRestore(dump.zenmoneyPushMode);
    meta.zenmoneyPushMode = mode;
    meta.zenmoneyPushEnabled = mode !== "off";
  }
  await db.writeAll({
    transactions: dump.transactions ? (dump.transactions as never) : undefined,
    meta,
  });
  // Раздела `local` нет у бэкапов версии 2 и старше — тогда просто нечего
  // восстанавливать, тема останется текущей.
  const local = dump.local;
  if (local && typeof local === "object") {
    try {
      for (const k of BACKUP_LOCAL_KEYS) {
        const v = (local as Record<string, unknown>)[k];
        if (typeof v === "string") localStorage.setItem(k, v);
      }
    } catch {
      // ignore
    }
  }
}

// ── Import validation ──────────────────────────────────────────────────
//
// A restore reads an arbitrary user-supplied JSON file and writes it
// straight into IndexedDB. We harden that path:
//   • reject anything that isn't a versioned object;
//   • type-check the few sections we know the shape of;
//   • strip prototype-pollution keys (`__proto__` / `constructor` /
//     `prototype`) from every nested object, so a crafted file can't
//     poison Object.prototype when sections are later merged;
//   • bound nesting depth and array sizes against decompression-style
//     blow-ups.

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_DEPTH = 12;
const MAX_TRANSACTIONS = 1_000_000;

/** Recursively rebuild a JSON value, dropping dangerous keys and
 *  bounding nesting depth. Returns a clean copy (never the original). */
function deepSanitize(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    return value.map((v) => deepSanitize(v, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      out[k] = deepSanitize(v, depth + 1);
    }
    return out;
  }
  return value; // primitive
}

/**
 * Parse + validate + sanitize a backup file's text. Throws an Error
 * with a user-facing Russian message on anything malformed. On success
 * returns a sanitized object safe to write into IndexedDB.
 */
export function parseAndValidateBackup(text: string): BackupPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("Выберите резервную копию DzenAnalytics в формате JSON.", { cause: e });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Выберите файл резервной копии DzenAnalytics.");
  }
  const obj = parsed as Record<string, unknown>;
  if (!obj.version) {
    // Похоже на облачный снимок? Их легко перепутать: оба файла — JSON, оба
    // лежат в разделе «Резервные копии» и оба скачиваются кнопкой, только на соседних
    // подвкладках. Скажем, куда нести, вместо «не похоже на бэкап
    // DzenAnalytics» — про файл, внутри которого написано ровно обратное
    // (issue #93).
    //
    // Проверяем ТОЛЬКО когда `version` нет: `diff` — обычное слово, и бэкап,
    // у которого такое поле просто есть, обязан пройти.
    const meta = obj._meta as Record<string, unknown> | null | undefined;
    const looksLikeSnapshot =
      (!!meta && typeof meta === "object" && meta.schema === "cloud-snapshot/v1") ||
      (obj.diff != null && typeof obj.diff === "object" && !Array.isArray(obj.diff));
    if (looksLikeSnapshot) {
      throw new Error(
        "Это снимок аккаунта. В разделе «Снимки аккаунта Дзен-мани» выберите «Восстановить» → «Загрузить файл»."
      );
    }
    throw new Error("Выберите файл резервной копии DzenAnalytics.");
  }
  // transactions, if present, must be an array of bounded length.
  if (obj.transactions !== undefined) {
    if (!Array.isArray(obj.transactions)) {
      throw new Error("Повреждён список операций. Выберите другую копию.");
    }
    if (obj.transactions.length > MAX_TRANSACTIONS) {
      throw new Error("В копии слишком много операций. Выберите другую копию.");
    }
  }
  // rates, if present, must be an object (base + rates map).
  if (
    obj.rates !== undefined &&
    obj.rates !== null &&
    (typeof obj.rates !== "object" || Array.isArray(obj.rates))
  ) {
    throw new Error("Повреждены данные о курсах валют. Выберите другую копию.");
  }
  return deepSanitize(obj) as BackupPayload;
}

export function backupFileName(
  now: Date = new Date(),
  tag?: string,
  compressed = false
): string {
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  const stamp =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const suffix = tag ? `-${tag}` : "";
  // `.json.gz`, а не `.gz`: имя должно говорить, что внутри именно json —
  // иначе в папке загрузок это просто «архив непонятно чего».
  const ext = compressed ? ".json.gz" : ".json";
  return `dzenanalytics-backup-${stamp}${suffix}${ext}`;
}

/**
 * Собрать копию и отдать её браузеру на скачивание.
 *
 * Копия уезжает сжатой: это тот же JSON, только в разы меньше, а папка
 * загрузок у человека копится месяцами — при расписании «каждый час» тем
 * более. Восстановление распаковывает обратно само (`readSnapshotFile`), так
 * что руками с архивом делать ничего не нужно.
 *
 * Если браузер сжимать не умеет, кладём как раньше: копия важнее экономии.
 *
 * Возвращает размер того, что реально ушло в файл, и его имя.
 */
export async function downloadBackup(tag?: string): Promise<{
  size: number;
  fileName: string;
}> {
  const payload = await buildBackupPayload();
  // Без отступов: файл читает наш же импорт, а «красивый» JSON — это лишняя
  // треть объёма ещё до сжатия.
  const json = JSON.stringify(payload);
  const gz = await compressText(json);
  const blob = gz
    ? new Blob([gz as BlobPart], { type: "application/gzip" })
    : new Blob([json], { type: "application/json" });
  const fileName = backupFileName(new Date(), tag, gz != null);
  downloadBlob(blob, fileName);
  return { size: gz ? gz.byteLength : new Blob([json]).size, fileName };
}
