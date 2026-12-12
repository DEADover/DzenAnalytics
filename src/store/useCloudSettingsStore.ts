import { describeFailure, friendlyFailure } from "../lib/syncDiagnostics";
import { isSyncBusy } from "../lib/syncDecisions";
import { toast } from "./useToastStore";
import { create } from "zustand";
import * as db from "../lib/db";
import { fetchDiff, pushDiff, type PushPayload, type ZenDeletion } from "../lib/zenmoney";
import { applyDiffWithPlans, type ZenCache } from "../lib/zenmoneyCache";
import {
  CLOUD_FORMAT_VERSION,
  EMPTY_RULES_META,
  SERVICE_ACCOUNT_TITLE,
  buildDocReminder,
  buildServiceAccount,
  envelopeComment,
  findCloudDocs,
  combineSettingsDocs,
  mergeSettings,
  sanitizeSettingsDoc,
  type SettingsDoc,
  mergeRulesDocs,
  metaFromRulesDoc,
  nextChanged,
  rulesDocFromLocal,
  rulesFromDoc,
  readCollectionMeta,
  sanitizeRulesDoc,
  stableStringify,
  stampRuleChanges,
  type CloudCollectionType,
  type CloudDocType,
  type FieldMap,
  type FoundDoc,
  type RulesDoc,
  type RulesSyncMeta,
} from "../lib/cloudSettings";
import { SYNCED_FIELDS, syncedField } from "./cloudSettingsFields";
import { SYNCED_COLLECTIONS, type CloudItem } from "./cloudSettingsCollections";
import { useMembersStore } from "./useMembersStore";

/**
 * Перенос настроек между устройствами через Дзен-мани (16.09.2026).
 *
 * Чистая часть — формат, поиск, слияние — в `lib/cloudSettings`; какие поля
 * переносятся — в `cloudSettingsFields`. Здесь — связка с приложением:
 *
 *   • СЛЕЖКА. На каждое переносимое поле и на правила — подписка. Правка
 *     помечается временем, и через несколько секунд запускается обычная
 *     синхронизация. Пока хранилище не прочитало своё с диска, его значение не
 *     считается правкой — иначе стандартные значения при запуске затёрли бы
 *     облако.
 *   • ШАГ СИНХРОНИЗАЦИИ (`step`). Его зовёт `useZenmoneyStore.sync` после
 *     применения diff: наши записи из кэша сливаются с локальными, итог
 *     применяется у себя и, если облако отстало, отправляется.
 *
 * ВКЛЮЧАЕТСЯ ЯВНО и на каждом устройстве отдельно: это запись в аккаунт
 * Дзен-мани (служебный счёт в архиве и записи на нём), и режим отправки
 * операций на неё не влияет.
 *
 * УДАЛИЛИ СЛУЖЕБНЫЙ СЧЁТ в Дзен-мани — считаем это отказом: перенос на этом
 * устройстве выключается с пояснением, локальные настройки остаются. Иначе
 * устройства бесконечно воскрешали бы счёт.
 */

const META_KEY = "cloudSettings";
/** Через сколько после правки запускать синхронизацию. */
const PUSH_DELAY_MS = 4000;

/** Что помним о каждом переносимом списке: когда правили, что удаляли. */
type CollectionMeta = Partial<Record<CloudCollectionType, RulesSyncMeta>>;

interface PersistedMeta {
  enabled: boolean;
  /** Когда какое поле меняли на этом устройстве, мс. */
  fieldAt: Record<string, number>;
  /** Метки списков — правил, целей, сохранённых видов, разрезов. */
  collections: CollectionMeta;
  accountId: string | null;
  lastSyncAt: string | null;
  /** Пояснение для человека: почему перенос выключился сам. */
  notice: string | null;
  /**
   * Чьи личные настройки на этом устройстве (номер пользователя Дзен-мани).
   * `undefined` — ещё не синхронизировались с личными.
   */
  personalFor?: number | null;
}

const DEFAULT_META: PersistedMeta = {
  enabled: false,
  fieldAt: {},
  collections: {},
  accountId: null,
  lastSyncAt: null,
  notice: null,
  personalFor: undefined,
};

interface State extends PersistedMeta {
  loaded: boolean;
  busy: boolean;
  error: string | null;
  hydrate: () => Promise<void>;
  setEnabled: (on: boolean) => Promise<void>;
  dismissNotice: () => Promise<void>;
  /** Шаг обычной синхронизации: слить, применить, при нужде отправить. */
  step: (ctx: { token: string; cache: ZenCache; deletions: ZenDeletion[] }) => Promise<ZenCache>;
}

async function persist(patch: Partial<PersistedMeta>): Promise<void> {
  useCloudSettingsStore.setState(patch);
  const s = useCloudSettingsStore.getState();
  const meta: PersistedMeta = {
    enabled: s.enabled,
    fieldAt: s.fieldAt,
    collections: s.collections,
    accountId: s.accountId,
    lastSyncAt: s.lastSyncAt,
    notice: s.notice,
    personalFor: s.personalFor,
  };
  await db.saveJSON(META_KEY, meta);
}

/* ─────────────────────────────  слежка за правками  ───────────────────────────── */

/** Последнее увиденное значение поля — чтобы отличить правку от шума подписки. */
const baseline = new Map<string, string>();
/** То же для списков: сравниваем по ссылке, хранилища меняют её только на правку. */
const listBaseline = new Map<CloudCollectionType, readonly CloudItem[]>();
/** Применяем пришедшее из облака — это не правка человека. */
let applyingDepth = 0;
let unsubscribers: (() => void)[] = [];
let pushTimer: ReturnType<typeof setTimeout> | null = null;

async function applying(fn: () => Promise<void>): Promise<void> {
  applyingDepth += 1;
  try {
    await fn();
  } finally {
    // Подписки срабатывают синхронно на `set`, но у некоторых хранилищ `set`
    // идёт после записи на диск — даём им отработать до снятия флага.
    await Promise.resolve();
    observeFields();
    observeCollections();
    applyingDepth -= 1;
  }
}

function observeFields(): void {
  const s = useCloudSettingsStore.getState();
  if (!s.loaded) return;
  const now = Date.now();
  let fieldAt = s.fieldAt;
  for (const f of SYNCED_FIELDS) {
    if (!f.ready()) continue;
    const value = stableStringify(f.read());
    const before = baseline.get(f.key);
    baseline.set(f.key, value);
    if (before === undefined || before === value || applyingDepth > 0) continue;
    if (fieldAt === s.fieldAt) fieldAt = { ...s.fieldAt };
    // Устройство могло получить правку с опережающих часов. Новая правка
    // должна быть строго новее уже принятой, иначе при слиянии она откатится.
    fieldAt[f.key] = Math.max(now, (s.fieldAt[f.key] ?? 0) + 1);
  }
  if (fieldAt !== s.fieldAt) {
    void persist({ fieldAt });
    schedulePush();
  }
}

function collectionMeta(s: PersistedMeta, type: CloudCollectionType): RulesSyncMeta {
  return s.collections[type] ?? EMPTY_RULES_META;
}

function observeCollections(): void {
  const s = useCloudSettingsStore.getState();
  if (!s.loaded) return;
  const now = Date.now();
  let collections = s.collections;
  for (const c of SYNCED_COLLECTIONS) {
    if (!c.ready()) continue;
    const items = c.read();
    const before = listBaseline.get(c.type);
    listBaseline.set(c.type, items);
    // Первый проход только запоминает: сравнивать не с чем, и правкой это не
    // является.
    if (before === undefined || items === before || applyingDepth > 0) continue;
    const meta = stampRuleChanges(before, items, collectionMeta(s, c.type), now);
    if (meta === collectionMeta(s, c.type)) continue;
    if (collections === s.collections) collections = { ...s.collections };
    collections[c.type] = meta;
  }
  if (collections !== s.collections) {
    void persist({ collections });
    schedulePush();
  }
}

function startWatching(): void {
  for (const off of unsubscribers) off();
  unsubscribers = [
    ...SYNCED_FIELDS.map((f) => f.subscribe(observeFields)),
    ...SYNCED_COLLECTIONS.map((c) => c.subscribe(observeCollections)),
  ];
  observeFields();
  observeCollections();
}

function schedulePush(): void {
  if (!useCloudSettingsStore.getState().enabled) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    void runSync();
  }, PUSH_DELAY_MS);
}

async function runSync(): Promise<void> {
  // Хранилище синхронизации само зовёт наш шаг — поэтому импорт ленивый, без
  // кольца модулей при загрузке.
  const { useZenmoneyStore } = await import("./useZenmoneyStore");
  const z = useZenmoneyStore.getState();
  if (!z.token) return;
  if (isSyncBusy(z.status)) {
    schedulePush();
    return;
  }
  // Служебная синхронизация: неотправленные правки человека вслед не уносим.
  await z.sync({ skipPush: true }).catch(() => {});
}

/* ─────────────────────────────  слияние с облаком  ───────────────────────────── */

/** Каноническая запись типа — с самым поздним `changed`; остальные — дубли. */
function splitDuplicates(docs: FoundDoc[]): { main: FoundDoc | null; extra: FoundDoc[] } {
  if (docs.length === 0) return { main: null, extra: [] };
  const sorted = [...docs].sort((a, b) => (b.reminder.changed ?? 0) - (a.reminder.changed ?? 0));
  return { main: sorted[0], extra: sorted.slice(1) };
}

/**
 * Кто вы на этом аккаунте Дзен-мани — для личных настроек. Один пользователь —
 * он и есть; на общем аккаунте — ответ «Это я», а без ответа — никто: личное
 * тогда не переносится, чтобы не забрать чужое.
 */
function personOf(cache: ZenCache): number | null {
  const users = cache.user ?? [];
  if (users.length === 1) return users[0].id;
  const owner = useMembersStore.getState().ownerId;
  return owner !== null && users.some((u) => u.id === owner) ? owner : null;
}

function withoutPersonal(fieldAt: Record<string, number>): Record<string, number> {
  const out = { ...fieldAt };
  for (const f of SYNCED_FIELDS) if (f.personal) delete out[f.key];
  return out;
}

function newId(): string {
  return crypto.randomUUID();
}

export const useCloudSettingsStore = create<State>((set, get) => ({
  ...DEFAULT_META,
  loaded: false,
  busy: false,
  error: null,

  hydrate: async () => {
    const saved = await db.loadJSON<Partial<PersistedMeta>>(META_KEY);
    set({
      enabled: saved?.enabled === true,
      fieldAt: saved?.fieldAt && typeof saved.fieldAt === "object" ? saved.fieldAt : {},
      collections: readCollectionMeta(saved),
      accountId: typeof saved?.accountId === "string" ? saved.accountId : null,
      lastSyncAt: typeof saved?.lastSyncAt === "string" ? saved.lastSyncAt : null,
      notice: typeof saved?.notice === "string" ? saved.notice : null,
      personalFor:
        typeof saved?.personalFor === "number" || saved?.personalFor === null
          ? saved.personalFor
          : undefined,
      loaded: true,
    });
    startWatching();
  },

  setEnabled: async (on) => {
    await persist({ enabled: on, notice: null });
    set({ error: null });
    if (on) void runSync();
  },

  dismissNotice: () => persist({ notice: null }),

  step: async ({ token, cache, deletions }) => {
    const s = get();
    if (!s.loaded || !s.enabled) return cache;
    // Пока хранилища не прочитали своё с диска, их значения стандартные: слить
    // их с облаком значило бы затереть облако. Подождём следующей синхронизации.
    if (!SYNCED_FIELDS.every((f) => f.ready()) || !SYNCED_COLLECTIONS.every((c) => c.ready())) {
      return cache;
    }
    // Правки, сделанные до этой синхронизации, должны быть помечены до слияния.
    observeFields();
    observeCollections();

    if (
      s.accountId &&
      deletions.some((d) => d.object === "account" && String(d.id) === s.accountId)
    ) {
      const notice = `Служебный счёт «${SERVICE_ACCOUNT_TITLE}» удалили в Дзен-мани, поэтому перенос настроек на этом устройстве выключен. Настройки в браузере остались.`;
      await persist({
        enabled: false,
        accountId: null,
        notice,
      });
      toast(notice, { tone: "err" });
      return cache;
    }

    const user = cache.user?.[0];
    if (!user) return cache;

    set({ busy: true, error: null });
    try {
      const found = findCloudDocs(cache);
      const nowMs = Date.now();
      const nowSec = Math.floor(nowMs / 1000);
      const outgoing: { type: CloudDocType; data: unknown; docs: FoundDoc[] }[] = [];

      // ── Списки: правила, цели, сохранённые виды, разрезы ──
      const listMeta: CollectionMeta = {};
      for (const c of SYNCED_COLLECTIONS) {
        const docs = found.byType[c.type];
        const newer = docs.some((d) => d.env.v > CLOUD_FORMAT_VERSION);
        let cloudDoc: RulesDoc | null = null;
        for (const d of docs.filter((x) => x.env.v <= CLOUD_FORMAT_VERSION)) {
          const parsed = sanitizeRulesDoc(d.env.data);
          cloudDoc = cloudDoc ? mergeRulesDocs(cloudDoc, parsed, nowMs).merged : parsed;
        }
        const local = rulesDocFromLocal(c.read(), collectionMeta(get(), c.type));
        const res = mergeRulesDocs<CloudItem>(local, cloudDoc as RulesDoc<CloudItem> | null, nowMs);
        if (res.localChanged) {
          await applying(() => c.replace(rulesFromDoc(res.merged)));
        }
        // Замена могла нормализовать элементы (у правил — привязать ссылки к
        // объектам Дзен-мани): метки берём с итога слияния, а не с того, что
        // было до применения.
        listMeta[c.type] = metaFromRulesDoc(res.merged);
        if (!newer && (res.pushNeeded || docs.length > 1)) {
          outgoing.push({ type: c.type, data: res.merged, docs });
        }
      }

      // ── Настройки: общие поля и личные — свои, под номером человека ──
      const settingsDocs = found.byType.settings;
      const settingsNewer = settingsDocs.some((d) => d.env.v > CLOUD_FORMAT_VERSION);
      let cloudSettings: SettingsDoc | null = null;
      for (const d of settingsDocs.filter((x) => x.env.v <= CLOUD_FORMAT_VERSION)) {
        const doc = sanitizeSettingsDoc(d.env.data);
        cloudSettings = cloudSettings ? combineSettingsDocs(cloudSettings, doc) : doc;
      }
      if (cloudSettings) {
        const combined = cloudSettings.fields["display.homeFilters"];
        if (!cloudSettings.fields["display.homePeriodPicker"] && typeof combined?.v === "boolean") {
          // Старые облачные копии хранят один переключатель для обоих действий.
          cloudSettings.fields["display.homePeriodPicker"] = combined;
        }
      }
      const person = personOf(cache);
      // Сменили «Это я» — личные метки прежнего человека к новому не относятся:
      // его выбор должен прийти из облака, а не затереться здешним.
      const personChanged = person !== null && s.personalFor !== undefined && s.personalFor !== person;
      const shared: FieldMap = {};
      const personal: FieldMap = {};
      for (const f of SYNCED_FIELDS) {
        const at = get().fieldAt[f.key] ?? 0;
        if (f.personal) personal[f.key] = { v: f.read(), at: personChanged ? 0 : at };
        else shared[f.key] = { v: f.read(), at };
      }
      const settingsRes = mergeSettings({
        shared,
        sharedKeys: SYNCED_FIELDS.filter((f) => !f.personal).map((f) => f.key),
        personal,
        person,
        cloud: cloudSettings,
      });
      const toApply = [...settingsRes.applyShared, ...settingsRes.applyPersonal];
      if (toApply.length > 0) {
        await applying(async () => {
          for (const key of settingsRes.applyShared) {
            await syncedField(key)?.write(settingsRes.merged.fields[key].v);
          }
          for (const key of settingsRes.applyPersonal) {
            await syncedField(key)?.write(settingsRes.merged.people[String(person)][key].v);
          }
        });
      }
      const fieldAt: Record<string, number> = {};
      for (const f of SYNCED_FIELDS) {
        const value = f.personal
          ? person !== null
            ? settingsRes.merged.people[String(person)]?.[f.key]
            : personal[f.key]
          : settingsRes.merged.fields[f.key];
        if (value) fieldAt[f.key] = value.at;
      }
      if (!settingsNewer && (settingsRes.pushNeeded || settingsDocs.length > 1)) {
        outgoing.push({ type: "settings", data: settingsRes.merged, docs: settingsDocs });
      }

      // ── Отправка ──
      let nextCache = cache;
      let accountId = found.accountId;
      if (outgoing.length > 0) {
        const payload: PushPayload = { reminder: [], deletion: [] };
        if (!accountId) {
          accountId = newId();
          payload.account = [
            buildServiceAccount({ id: accountId, user: user.id, instrument: user.currency, nowSec }),
          ];
        }
        for (const out of outgoing) {
          const { main, extra } = splitDuplicates(out.docs);
          const serverChanged = Math.max(0, ...out.docs.map((d) => d.reminder.changed ?? 0));
          payload.reminder!.push(
            buildDocReminder({
              id: main?.reminder.id ?? newId(),
              user: user.id,
              accountId,
              instrument: user.currency,
              comment: envelopeComment(out.type, out.data, nowMs),
              changed: nextChanged(serverChanged, nowSec),
            })
          );
          for (const dup of extra) {
            payload.deletion!.push({
              id: dup.reminder.id,
              object: "reminder",
              stamp: nowSec,
              user: user.id,
            } as ZenDeletion);
          }
        }
        if (payload.deletion!.length === 0) delete payload.deletion;
        const response = await pushDiff(token, cache.serverTimestamp, payload);
        // В ответе и чужие изменения с прошлой синхронизации — смена
        // расписания плана в том числе: вливаем с дозапросом дат (#127).
        nextCache = await applyDiffWithPlans(
          cache,
          response,
          (from) => fetchDiff(token, from, undefined, ["reminderMarker"]),
          { rewindOnError: true }
        );
      }

      // Пока шла отправка, человек мог что-то поменять — его пометки уже в
      // состоянии. Итог слияния их не знает, поэтому берём более позднее из
      // двух: иначе правка во время синхронизации терялась бы (у Zerro так).
      const now = get();
      const keepLater = (a: Record<string, number>, b: Record<string, number>) => {
        const out = { ...a };
        for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, v);
        return out;
      };
      const collections: CollectionMeta = { ...now.collections };
      for (const [type, meta] of Object.entries(listMeta) as [CloudCollectionType, RulesSyncMeta][]) {
        const mine = now.collections[type] ?? EMPTY_RULES_META;
        collections[type] = {
          itemAt: keepLater(meta.itemAt, mine.itemAt),
          deleted: keepLater(meta.deleted, mine.deleted),
          orderAt: Math.max(meta.orderAt, mine.orderAt),
        };
      }
      await persist({
        // После смены человека здешние личные метки обнулены — не возвращаем их.
        fieldAt: keepLater(fieldAt, personChanged ? withoutPersonal(now.fieldAt) : now.fieldAt),
        personalFor: person ?? now.personalFor,
        collections,
        accountId,
        lastSyncAt: new Date().toISOString(),
      });
      return nextCache;
    } catch (e) {
      const error = friendlyFailure(describeFailure(e, {
        kind: "pull", stage: "cloud", streak: 1, version: __APP_VERSION__,
      }));
      set({ error });
      toast(`Не удалось перенести настройки. ${error}`, { tone: "err" });
      return cache;
    } finally {
      set({ busy: false });
    }
  },
}));
