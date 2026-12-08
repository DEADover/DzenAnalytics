import { useEffect, useState, useRef, type ReactNode } from "react";
import { BackupSettings } from "./settings/BackupSettings";
import { ProcessingSettings } from "./settings/ProcessingSettings";
import { InterfaceSettings } from "./settings/InterfaceSettings";
import { sendPendingWithNotification, syncWithNotification, useSyncCommands } from "../hooks/useSyncCommands";
import { Switch } from "../components/Switch";
import { SyncActions } from "./settings/SyncActions";
import { CurrentZenToken, ZenTokenForm } from "./settings/ZenTokenForm";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Clock3, Files, ListChecks, Upload, CheckCircle2, AlertTriangle, Trash2, Replace, Layers, Database, Cloud, Loader2, Link as LinkIcon, Settings, CloudUpload, Calculator, ALargeSmall, ArrowLeftRight, ArrowRight, UsersRound, Stethoscope, type LucideIcon } from "lucide-react";
import { parseCsv } from "../lib/csv";
import { isOAuthConfigured, startOAuth } from "../lib/oauth";
import { SyncLog } from "../components/SyncLog";
import { useSyncLogStore } from "../store/useSyncLogStore";
import { SyncDiagnostics } from "../components/SyncDiagnostics";
import { isAuthExpired, isFailureActive } from "../lib/syncDiagnostics";
import { OperationsSettings } from "../components/OperationsSettings";
import { DataSettingsDisclosure } from "../components/DataSettingsDisclosure";
import { SettingsSectionHeader } from "../components/SettingsSectionHeader";
import { AccountsSettings } from "../components/AccountsSettings";
import { PendingChangesModal } from "../components/PendingChangesModal";
import { CloudSettingsCard } from "../components/CloudSettingsCard";
import { InfoPopover, InfoTerm } from "../components/InfoPopover";
import { Segmented } from "../components/Segmented";
import { Select } from "../components/Select";
import { useDataStore } from "../store/useDataStore";
import { getZenUsersFromCache, useZenmoneyStore } from "../store/useZenmoneyStore";
import { useCloudSettingsStore } from "../store/useCloudSettingsStore";
import type { ZenUserOption } from "../lib/zenUsers";
import { isSyncBusy } from "../lib/syncDecisions";
import { useCloudSnapshotStore } from "../store/useCloudSnapshotStore";
import { confirm } from "../store/useConfirmStore";
import { toast } from "../store/useToastStore";
import { pluralRu } from "../lib/plural";
import { useBackupStore } from "../store/useBackupStore";
import { useReportPeriodStore } from "../store/useReportPeriodStore";
import { UsersSettings } from "../components/UsersSettings";
import { PageHeader } from "../components/PageHeader";
import { formatNum, formatDate } from "../lib/format";
import { usePendingChanges } from "../hooks/usePendingChanges";
import * as db from "../lib/db";
import { ImportXlsxCard } from "../components/ImportXlsxCard";
import { useProfiles } from "../hooks/useProfiles";
import { profileLabel } from "../lib/profiles";

type Mode = "replace" | "merge";

/** CSV прочитался, но ни одной операции в нём не нашлось. */
const CSV_NO_ROWS = "В файле не нашлось ни одной операции. Проверьте, что это CSV-выгрузка из Дзен-мани.";

function DataSectionSummary({ id, title, icon: Icon, children }: {
  id: string;
  title: string;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <div className="data-source-info data-section-summary flex items-center py-2.5">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="data-source-icon">
          <Icon className="h-6 w-6" />
        </span>
        <div className="min-w-0 pt-0.5">
          <h2 id={id} className="text-lg font-semibold leading-tight tracking-tight">{title}</h2>
          <div className="mt-1 space-y-0.5 break-words text-xs tabular-nums text-muted">{children}</div>
        </div>
      </div>
    </div>
  );
}

export function ImportPage() {
  const nav = useNavigate();
  const setTransactions = useDataStore((s) => s.setTransactions);
  const mergeTransactions = useDataStore((s) => s.mergeTransactions);
  const clearAll = useDataStore((s) => s.clearAll);
  const rates = useDataStore((s) => s.rates);
  const transactions = useDataStore((s) => s.transactions);
  const meta = useDataStore((s) => s.importMeta);
  const { profiles, activeId } = useProfiles();
  const activeProfile = profiles.find((p) => p.id === activeId) ?? profiles[0];
  const cloudSettingsEnabled = useCloudSettingsStore((s) => s.enabled);

  // Zenmoney API sync state
  const zenToken = useZenmoneyStore((s) => s.token);
  const { busy: zenBusy, queued, runIncremental, runFull } = useSyncCommands();
  const zenLastSyncAt = useZenmoneyStore((s) => s.lastSyncAt);


  const zenLoaded = useZenmoneyStore((s) => s.loaded);
  const zenHydrate = useZenmoneyStore((s) => s.hydrate);
  const zenValidateAndSave = useZenmoneyStore((s) => s.validateAndSaveToken);
  const zenPullFailure = useZenmoneyStore((s) => s.pullFailure);
  const zenPushFailure = useZenmoneyStore((s) => s.pushFailure);
  const zenRemoveToken = useZenmoneyStore((s) => s.removeToken);
  const autoSyncEnabled = useZenmoneyStore((s) => s.autoSyncEnabled);
  const autoSyncValue = useZenmoneyStore((s) => s.autoSyncValue);
  const autoSyncUnit = useZenmoneyStore((s) => s.autoSyncUnit);
  const setAutoSync = useZenmoneyStore((s) => s.setAutoSync);

  // Push (Phase 1) — opt-in two-way sync state from useZenmoneyStore.
  const pushMode = useZenmoneyStore((s) => s.pushMode);
  const pushStatus = useZenmoneyStore((s) => s.pushStatus);
  // Push errors and per-push results aren't mirrored here any more — each push
  // writes a journal row (with a red «Ошибка» badge / expandable reasons), so
  // repeating them above the table only made the block jump around.
  const lastPushAt = useZenmoneyStore((s) => s.lastPushAt);
  const setPushMode = useZenmoneyStore((s) => s.setPushMode);
  const snapshotPolicy = useZenmoneyStore((s) => s.snapshotPolicy);
  const setSnapshotPolicy = useZenmoneyStore((s) => s.setSnapshotPolicy);
  const pending = usePendingChanges();
  const pendingAll = pending.total;
  const [pendingModalOpen, setPendingModalOpen] = useState(false);

  useEffect(() => {
    if (!zenLoaded) zenHydrate();
  }, [zenLoaded, zenHydrate]);

  // Cloud snapshots — safety net for future push-to-cloud work.
  // Available only in API mode (no point taking a snapshot of nothing).
  const cloudSnapshots = useCloudSnapshotStore((s) => s.snapshots);
  const cloudSnapshotsLoaded = useCloudSnapshotStore((s) => s.loaded);
  const hydrateCloudSnapshots = useCloudSnapshotStore((s) => s.hydrate);
  const pruneForeignSnapshots = useCloudSnapshotStore((s) => s.pruneForeign);
  // Справочник участников нужен и для совместного доступа, и для привязки снимков к аккаунту.
  const [zenUsers, setZenUsers] = useState<ZenUserOption[]>([]);
  const currentUserId = zenUsers[0]?.id ?? null;
  const familyStatus = zenUsers.length > 1
    ? `${formatNum(zenUsers.length)} ${pluralRu(zenUsers.length, ["участник", "участника", "участников"])}`
    : zenUsers.length === 1 ? "Нет" : "Нет данных";
  useEffect(() => {
    let cancelled = false;
    getZenUsersFromCache().then((users) => {
      if (!cancelled) setZenUsers(users ?? []);
    });
    return () => {
      cancelled = true;
    };
    // `cloudSnapshots` is in the deps so we refresh the lookup when
    // a sync or restore alters the cache user record.
  }, [cloudSnapshots, transactions, zenLastSyncAt, zenToken]);
  // Подключили другой аккаунт — снимки прежнего выбрасываем. Слотов пять, и
  // занимать их копиями чужой базы незачем: восстановить в текущий аккаунт из
  // них всё равно нельзя без переноса, а место под свою страховку они съедают.
  // Копии без привязки к аккаунту (старые) не трогаем — они могут быть своими.
  useEffect(() => {
    if (currentUserId == null || !cloudSnapshotsLoaded) return;
    const foreign = cloudSnapshots.some(
      (s) => s.userId != null && s.userId !== currentUserId
    );
    if (foreign) void pruneForeignSnapshots(currentUserId);
  }, [cloudSnapshots, cloudSnapshotsLoaded, currentUserId, pruneForeignSnapshots]);
  useEffect(() => {
    if (!cloudSnapshotsLoaded) hydrateCloudSnapshots();
  }, [cloudSnapshotsLoaded, hydrateCloudSnapshots]);

  const [tokenDraft, setTokenDraft] = useState("");

  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("tab");
  const settingsTab = tab === "operations" || tab === "interface" || tab === "processing" ? tab : "source";

  // Active tab in the unified "data source" card. Defaults to
  // whichever source the user is most likely interested in:
  //   • API tab — if the token is connected (online sync is in use)
  //   • CSV tab — if there's CSV-imported data and no token
  //   • API tab — for fresh installs (most users connect via API)
  type SourceTab = "api" | "csv";
  const [sourceTab, setSourceTab] = useState<SourceTab>(() => {
    // The empty-state cards deep-link here with ?source=api|csv — honour
    // that first so the user lands on the source they picked.
    const q = searchParams.get("source");
    if (q === "api" || q === "csv") return q;
    if (zenToken) return "api";
    if (meta?.source === "csv" && transactions.length > 0) return "csv";
    return "api";
  });
  // Ссылка из шапки («Войти заново») ведёт сюда же, когда страница уже открыта.
  useEffect(() => {
    const q = searchParams.get("source");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (q === "api" || q === "csv") setSourceTab(q);
  }, [searchParams]);
  const sourceRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (location.hash === "#data-source" && settingsTab === "source" && sourceTab === "api") {
      sourceRef.current?.scrollIntoView({ block: "start" });
    }
    if (location.hash === "#operation-tags" && settingsTab === "processing") {
      document.getElementById("operation-tags")?.scrollIntoView({ block: "center" });
    }
  }, [location.hash, location.key, settingsTab, sourceTab]);
  const hasSyncHistory = useSyncLogStore((s) => s.entries.length > 0);
  useEffect(() => {
    const log = useSyncLogStore.getState();
    if (settingsTab === "source" && !log.loaded) void log.hydrate();
  }, [settingsTab]);
  const hasSyncFailure = isFailureActive(zenPullFailure) || isFailureActive(zenPushFailure);
  // Дзен-мани перестал принимать токен — предлагаем войти заново, не отключая.
  const zenAuthExpired =
    isAuthExpired(zenPullFailure) || isAuthExpired(zenPushFailure);

  /**
   * Спросить, можно ли заменить CSV-данные на API.
   * `false` — CSV нет, спрашивать не о чем; `true` — согласились; `null` —
   * отказались.
   */
  async function confirmReplaceCsv(): Promise<boolean | null> {
    if (!(meta?.source === "csv" && transactions.length > 0)) return false;
    const ok = await confirm({
      title: "Заменить данные из CSV?",
      message: `У вас сейчас ${formatNum(transactions.length)} ${pluralRu(transactions.length, ["операция", "операции", "операций"])} из CSV (${meta.fileName}). Синхронизация заменит их данными из Дзен-мани. Бюджеты, цели и правила сохранятся.`,
      confirmLabel: "Заменить",
      tone: "warning",
    });
    return ok ? true : null;
  }

  /** Подготовить подключение по токену: при согласии CSV стирается сразу. */
  async function prepareApiSource(): Promise<boolean> {
    const replace = await confirmReplaceCsv();
    if (replace === null) return false;
    if (replace) await clearAll();
    return true;
  }

  async function connectToken() {
    if (!(await prepareApiSource())) return;
    if (await saveTokenDraft()) await syncWithNotification(true);
  }

  async function saveTokenDraft() {
    if (!(await zenValidateAndSave(tokenDraft))) {
      toast(useZenmoneyStore.getState().error || "Не удалось подключить Дзен-мани", { tone: "err" });
      return false;
    }
    setTokenDraft("");
    return true;
  }

  async function replaceToken() {
    if (await saveTokenDraft()) await runIncremental();
  }

  async function connectProvider() {
    // Только спрашиваем: стирать CSV здесь нельзя — вход у провайдера может
    // сорваться. Согласие уходит вместе с попыткой входа, а данные стираются
    // после возврата с проверенным токеном (`main.tsx`).
    const replace = await confirmReplaceCsv();
    if (replace === null) return;
    startOAuth({ replaceCsv: replace });
  }

  async function disconnectToken() {
    // Считаем очередь ДО отключения: она будет очищена вместе с подключением,
    // и человек должен увидеть, сколько именно правок он теряет.
    const pendingNow = pendingAll;
    const ok = await confirm({
      title: "Отключить токен Дзен-мани?",
      message:
        "Операции останутся в этом браузере, но синхронизация станет недоступна. " +
        "Локальный кэш Дзен-мани будет очищен: балансы счетов, банки, типы счетов " +
        "и признаки категорий пропадут до следующего подключения." +
        (pendingNow > 0
          ? ` Неотправленных изменений: ${pendingNow} — они будут удалены, ` +
            "потому что относятся к этому подключению. В облаке Дзен-мани ничего не тронется."
          : ""),
      confirmLabel: "Отключить",
      tone: "danger",
    });
    if (!ok || isSyncBusy(useZenmoneyStore.getState().status)) return;
    await zenRemoveToken();
    toast("Дзен-мани отключён", { tone: "ok" });
  }

  const reportPeriodLoaded = useReportPeriodStore((s) => s.loaded);
  const reportPeriodHydrate = useReportPeriodStore((s) => s.hydrate);
  useEffect(() => {
    if (!reportPeriodLoaded) reportPeriodHydrate();
  }, [reportPeriodLoaded, reportPeriodHydrate]);

  // Scheduled backup
  const backupLoaded = useBackupStore((s) => s.loaded);
  const backupHydrate = useBackupStore((s) => s.hydrate);
  const lastBackupAt = useBackupStore((s) => s.lastBackupAt);
  useEffect(() => {
    if (!backupLoaded) backupHydrate();
  }, [backupLoaded, backupHydrate]);

  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<Mode>(transactions.length > 0 ? "merge" : "replace");
  const fileRef = useRef<HTMLInputElement>(null);




  async function handleFile(file: File) {
    // Guard: API token connected → confirm before mixing.
    if (zenToken) {
      const ok = await confirm({
        title: "Импортировать CSV поверх данных Дзен-мани?",
        message:
          "У вас подключён Дзен-мани. Импорт CSV может затереть синхронизированные данные. Если импорт нужен, советуем сначала отключить Дзен-мани на этой странице, чтобы избежать путаницы.",
        confirmLabel: "Продолжить",
        tone: "warning",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const text = await file.text();
      const result = await parseCsv(text, rates);
      if (result.parsed === 0) {
        throw new Error(CSV_NO_ROWS);
      }
      const importMeta = {
        importedAt: new Date().toISOString(),
        fileName: file.name,
        totalRows: result.totalRows,
        parsed: result.parsed,
        skipped: result.skipped,
        source: "csv" as const,
      };
      if (mode === "merge" && transactions.length > 0) {
        const r = await mergeTransactions(result.transactions, importMeta);
        toast(
          `Добавлено ${r.added} новых, пропущено ${r.duplicates} дубликатов. Всего: ${formatNum(transactions.length + r.added)}.`, { tone: "ok" }
        );
      } else {
        await setTransactions(result.transactions, importMeta);
        toast(`Загружено ${formatNum(result.parsed)} ${pluralRu(result.parsed, ["операция", "операции", "операций"])}.`, { tone: "ok" });
      }
      nav("/");
    } catch (e) {
      toast(
        e instanceof Error && e.message === CSV_NO_ROWS
          ? CSV_NO_ROWS
          : `Файл не прочитался. Проверьте, что это CSV-выгрузка из Дзен-мани, и попробуйте ещё раз${
              e instanceof Error && e.message ? ` (${e.message})` : ""
            }`,
        { tone: "err" }
      );
    } finally {
      setBusy(false);
    }
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  }

  if (tab === "backups") {
    const params = new URLSearchParams(searchParams);
    params.set("tab", "source");
    return <Navigate to={{ search: params.toString(), hash: "#backups" }} replace />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Settings}
        title="Настройки"
      />

      <Segmented
        tabs
        label="Разделы настроек"
        value={settingsTab}
        onChange={(next) => {
          const params = new URLSearchParams(searchParams);
          params.set("tab", next);
          setSearchParams(params);
        }}
        className="self-start -mt-1 scroll-soft-x max-w-full"
        options={[
          { value: "source", label: "Данные", icon: Database },
          { value: "interface", label: "Оформление", icon: ALargeSmall },
          { value: "processing", label: "Расчёты", icon: Calculator },
          { value: "operations", label: "Справочники", icon: ArrowLeftRight },
        ]}
      />

      {settingsTab === "source" && (
      <div className="grid w-full min-w-0 gap-4">
      <section ref={sourceRef} id="data-source" data-tour="source" aria-label="Источник данных" className="card-tray card-pad min-w-0 scroll-mt-24 space-y-4">
        {/* Source tabs. A small green dot on the tab whose source
            is actually populated lets the user tell at a glance
            which mode they're in even if the active tab is the
            other one (e.g. browsing CSV settings while connected
            via API). */}
        <SettingsSectionHeader
          icon={Database}
          title="Источник данных"
          right={
          <Segmented
            size="sm"
            tabs
            label="Источник данных"
            value={sourceTab}
            onChange={setSourceTab}
            options={[
              {
                value: "api",
                label: "Дзен-мани",
                icon: Cloud,
                title: "Онлайн-синхронизация с Дзен-мани по токену",
                dot: zenToken ? "Источник активен" : undefined,
              },
              {
                value: "csv",
                label: "CSV-файл",
                icon: Upload,
                title: "Офлайн-импорт CSV-выгрузки из мобильного приложения",
                dot:
                  meta?.source === "csv" && transactions.length > 0
                    ? "Источник активен"
                    : undefined,
              },
            ]}
          />
          }
        />

        {/* ── API panel ────────────────────────────────────────── */}
        {sourceTab === "api" && (
          <section aria-label="Подключение Дзен-мани"
            className="data-settings-grid">
            <div className="data-source-info">
              <div className="flex items-center gap-3">
                <span aria-hidden="true" className="data-source-icon">
                  <Cloud className="h-6 w-6" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold tracking-tight">Дзен-мани</h2>
                  {zenToken ? (
                    <span className="mt-0.5 inline-flex items-center gap-1.5 text-xs text-muted">
                      {hasSyncFailure ? (
                        <AlertTriangle className="h-3.5 w-3.5 text-warn" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-income" />
                      )}
                      {zenAuthExpired ? "Нужно войти заново" : hasSyncFailure ? "Ошибка синхронизации" : "Подключено"}
                      {hasSyncFailure && (
                        <Link to="/settings?tab=source&source=api#sync-diagnostics" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                          Открыть диагностику <ArrowRight className="h-3 w-3" />
                        </Link>
                      )}
                    </span>
                  ) : (
                    <p className="mt-1 text-sm text-muted">Подключите аккаунт, чтобы загружать операции и отправлять правки обратно.</p>
                  )}
                </div>
              </div>
              {zenToken && (
                <>
                  {zenLastSyncAt && <p className="text-xs text-muted">Обновлено {new Date(zenLastSyncAt).toLocaleString("ru-RU", {
                    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
                  })}</p>}
                  <div className="border-t border-border pt-3">
                    <CurrentZenToken key={zenToken} token={zenToken} busy={zenBusy} onDisconnect={disconnectToken} />
                  </div>
                </>
              )}
            </div>

            {!zenToken && (
              <div className="min-w-0 space-y-3">
                <h2 className="border-b border-border pb-3 text-base font-semibold">Подключение аккаунта</h2>
                {isOAuthConfigured() && (
                  <button onClick={connectProvider} disabled={zenBusy} className="btn-primary">
                    <LinkIcon className="h-4 w-4" /> Войти через Дзен-мани
                  </button>
                )}
                <ZenTokenForm value={tokenDraft} onChange={setTokenDraft} onSubmit={connectToken}
                  busy={zenBusy} alternate={isOAuthConfigured()} />
              </div>
            )}

            {zenToken && (
              <div className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                  <h2 className="text-base font-semibold">Синхронизация</h2>
                  {!zenAuthExpired && (
                    <SyncActions busy={zenBusy} queued={queued} onSync={runIncremental} onFullSync={runFull} />
                  )}
                </div>
                <div data-tour="autosync" className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-border/70 py-2.5">
                  <span className="inline-flex items-center gap-2 text-sm font-medium">
                    <Clock3 className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                    Частота синхронизации
                  </span>
                  <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
                    {autoSyncEnabled && (
                      <div className="flex items-center gap-2">
                        <input type="number" min={1} max={999} value={autoSyncValue}
                          aria-label="Период синхронизации"
                          onChange={(e) => {
                            const n = e.currentTarget.valueAsNumber;
                            if (Number.isInteger(n) && n > 0) void setAutoSync(true, n, autoSyncUnit);
                          }}
                          className="input w-16 !px-2.5 text-xs tabular-nums" />
                        <Select size="sm" className="w-24" value={autoSyncUnit}
                          onChange={(unit) => setAutoSync(true, autoSyncValue, unit)}
                          options={[
                            { value: "min", label: "мин" }, { value: "hour", label: "час" }, { value: "day", label: "день" },
                          ]}
                          ariaLabel="Единица времени для синхронизации" />
                      </div>
                    )}
                    <Switch checked={autoSyncEnabled} onChange={(on) => setAutoSync(on, autoSyncValue, autoSyncUnit)}
                      label="Частота синхронизации" />
                  </div>
                </div>
                <div data-tour="push-mode" className="min-w-0">
                  <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 py-2.5">
                    <h3 className="inline-flex items-center gap-2 text-sm font-medium">
                      <CloudUpload className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                      Отправка правок в Дзен-мани
                    </h3>
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                      <button type="button" disabled={!pendingAll}
                        onClick={() => setPendingModalOpen(true)}
                        aria-label={`Посмотреть и откатить изменения в очереди (${pendingAll})`}
                        title={`В очереди: ${pendingAll}. Новых операций: ${pending.drafts}. Изменений справочников: ${pending.dictionaries}.`}
                        className={`btn-ghost text-xs tabular-nums ${!pendingAll && pushMode !== "manual" ? "invisible" : ""}`}>
                        {pushStatus === "syncing" ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Отправка правок" /> : <ListChecks className="h-4 w-4" aria-hidden="true" />}
                        {formatNum(pendingAll)}
                      </button>
                      {pushMode === "manual" && (
                        <button type="button" onClick={() => void sendPendingWithNotification(pendingAll)}
                          disabled={pushStatus === "syncing" || !pendingAll || zenAuthExpired}
                          aria-label="Отправить в облако" title="Отправить в облако" className="btn-icon">
                          <CloudUpload className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                      <Select value={pushMode} onChange={setPushMode} size="sm" ariaLabel="Отправка правок в Дзен-мани" className="w-48"
                        options={[
                          { value: "off", label: "Выключена" }, { value: "manual", label: "Вручную" },
                          { value: "auto", label: "Авто" }, { value: "on-sync", label: "При синхронизации" },
                        ]} />
                    </div>
                  </div>
                  {pushMode !== "off" && (
                    <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2">
                      <span className="inline-flex items-center gap-2 text-sm font-medium">
                        <Files className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                        Копия облака перед отправкой
                      </span>
                      <Select value={snapshotPolicy} onChange={setSnapshotPolicy} size="sm"
                        ariaLabel="Копия облака перед отправкой" className="w-48"
                        options={[
                          { value: "always", label: "Каждый раз" }, { value: "daily", label: "Раз в день" },
                          { value: "never", label: "Никогда" },
                        ]} />
                    </div>
                  )}
                </div>
              </div>
            )}

            {zenToken && zenAuthExpired && (
              <div className="space-y-3 rounded-xl border border-warn/30 bg-warn/5 p-4 md:col-span-2">
                {isOAuthConfigured() && (
                  <button onClick={() => startOAuth({ replaceCsv: false })} disabled={zenBusy} className="btn-primary text-sm">
                    Войти через Дзен-мани
                  </button>
                )}
                <ZenTokenForm replacement value={tokenDraft} onChange={setTokenDraft} onSubmit={replaceToken}
                  busy={zenBusy} alternate={isOAuthConfigured()} />
              </div>
            )}

          </section>
        )}

        {/* ── CSV panel ────────────────────────────────────────── */}
        {sourceTab === "csv" && (
          <section aria-label="Источник CSV" className="data-settings-grid">
            <div className="data-source-info">
              <div className="flex items-center gap-3">
                <span aria-hidden="true" className="data-source-icon"><Upload className="h-5 w-5" /></span>
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold">CSV-файл</h2>
                  <p className="mt-0.5 text-xs text-muted">Выгрузка из Дзен-мани</p>
                </div>
              </div>
              <p className="break-words text-sm text-muted">
                {meta?.source === "csv" && meta.fileName ? meta.fileName : "Файл обрабатывается в этом браузере."}
              </p>
              {transactions.length > 0 && (
                <p className="border-t border-border pt-3 text-xs text-muted">
                  Операций в сервисе <strong className="ml-1 font-medium tabular-nums text-text">{formatNum(transactions.length)}</strong>
                </p>
              )}
            </div>
            <div className="min-w-0 space-y-3">
              <div className="flex min-h-10 flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold">Импорт из CSV</h2>
                  <InfoPopover label="Как это работает">
                    <p>
                      Офлайн-путь для тех, кому не нужен токен: берём CSV-выгрузку
                      из приложения Дзен-мани. Файл разбирается прямо в браузере и
                      никуда не отправляется — ни к нам, ни в Дзен-мани.
                    </p>
                    <p>
                      <InfoTerm>Что за файл.</InfoTerm> CSV с шапкой, разделитель —
                      точка с запятой. Колонки читаются по названиям:{" "}
                      <code className="pill">date</code>,{" "}
                      <code className="pill">categoryName</code>,{" "}
                      <code className="pill">payee</code>,{" "}
                      <code className="pill">outcome</code> /{" "}
                      <code className="pill">income</code>,{" "}
                      <code className="pill">outcomeAccountName</code> /{" "}
                      <code className="pill">incomeAccountName</code> и валюты этих
                      счетов. Строки без даты и без сумм пропускаются.
                    </p>
                    <p>
                      <InfoTerm>Дополнить</InfoTerm> — возьмёт из файла только те
                      строки, которых ещё нет. Своих номеров у операций в выгрузке
                      нет, поэтому строка узнаётся по дате, месту в файле и
                      получателю: повторная загрузка того же файла ничего не
                      задвоит, а вот та же операция из ДРУГОЙ выгрузки приедет
                      второй раз.
                    </p>
                    <p>
                      <InfoTerm>Заменить</InfoTerm> — сотрёт загруженные операции и
                      положит вместо них файл целиком. Настройки, правила и бюджеты
                      останутся; локальные правки операций держатся за их номера,
                      поэтому часть из них после замены может остаться без своей
                      операции.
                    </p>
                    <p>
                      Если подключена онлайн-синхронизация, класть CSV поверх неё не
                      стоит — приложение переспросит перед загрузкой.
                    </p>
                  </InfoPopover>
                </div>
                {transactions.length > 0 && (
                  <Segmented
                    size="sm"
                    label="Как загрузить файл"
                    value={mode}
                    onChange={setMode}
                    options={[
                      {
                        value: "merge",
                        label: "Дополнить",
                        icon: Layers,
                        title: "Добавить операции, которых ещё нет в сервисе",
                      },
                      {
                        value: "replace",
                        label: "Заменить",
                        icon: Replace,
                        title: "Заменить текущий список операций данными из файла",
                      },
                    ]}
                  />
                )}
              </div>

              <button type="button" disabled={busy}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDrop}
                onClick={() => fileRef.current?.click()}
                className={`cursor-pointer transition-colors w-full flex items-center justify-center gap-2 px-4 py-8 rounded-xl border border-dashed text-sm ${
                  dragOver
                    ? "border-accent bg-accent/5 text-accent"
                    : "border-border hover:border-accent/50 hover:bg-panel2/40 text-muted"
                }`}
              >
                <Upload className="w-4 h-4" />
                <span className="font-medium">
                  {busy ? "Обрабатываю…" : "Выберите CSV-файл или перетащите его сюда"}
                </span>
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) handleFile(file);
                }}
              />
            </div>
          </section>
        )}

      </section>

      <div className="card-tray card-pad min-w-0">
        <section aria-labelledby="data-files-title" className="data-settings-grid pb-3">
          <DataSectionSummary id="data-files-title" title="Файлы и хранение" icon={Files}>
            <p>{transactions.length > 0
              ? <>Локально · <span>{formatNum(transactions.length)} {pluralRu(transactions.length, ["операция", "операции", "операций"])}</span></>
              : "Локальных операций пока нет"}</p>
            <p>{lastBackupAt ? `Последняя копия · ${new Date(lastBackupAt).toLocaleString("ru-RU")}` : "Копий пока нет"}</p>
          </DataSectionSummary>
          <div className="data-settings-rows min-w-0">
            <ImportXlsxCard />
            {meta && transactions.length > 0 && (
              <DataSettingsDisclosure
                title="Локальные данные"
                icon={Database}
              >
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-muted">Источник</dt>
                    <dd>{meta.source === "api" ? "Дзен-мани" : "CSV-файл"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">Период операций</dt>
                    <dd>
                      {formatDate(transactions.reduce((m, t) => t.date < m ? t.date : m, transactions[0].date))}
                      {" — "}
                      {formatDate(transactions.reduce((m, t) => t.date > m ? t.date : m, transactions[0].date))}
                    </dd>
                  </div>
                  {meta.source === "csv" && (
                    <div>
                      <dt className="text-xs text-muted">Дата импорта</dt>
                      <dd>{formatDate(meta.importedAt)}</dd>
                    </div>
                  )}
                </dl>
                <button
                  onClick={async () => {
                    const ok = await confirm({
                      title: "Очистить локальные данные?",
                      message:
                        "Удалятся ВСЕ локальные данные из этого браузера: операции, кэш, правки, черновики, исключения дубликатов, калибровка, бюджеты, правила и т. п. Подключение к Дзен-мани и настройки сохранятся, данные в облаке НЕ пострадают. Страница перезагрузится.",
                      confirmLabel: "Очистить",
                      tone: "danger",
                    });
                    if (!ok) return;
                    // Allow-list: keep only the connection + preferences. Everything
                    // else (incl. duplicate exclusions, categoryMeta, server
                    // timestamp & cache) is wiped, so the next sync is a clean FULL
                    // re-pull and nothing «resurrects».
                    await db.clearAllExcept([
                      "zenmoneyToken",
                      "zenmoneyPushEnabled",
                      "zenmoneyPushMode",
                      "zenmoneySnapshotPolicy",
                      "zenmoneyAutoSyncEnabled",
                      "zenmoneyAutoSyncValue",
                      "zenmoneyAutoSyncUnit",
                      "displaySettings",
                      "columnWidths",
                      "diffModes",
                      "dashboardLayout",
                      "reportPeriod",
                      "includeOffBalance",
                      "backupInterval",
                      "backupLastAt",
                      "rates",
                    ]);
                    window.location.reload();
                  }}
                  className="btn-danger mt-4 text-sm"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Очистить локальные данные
                </button>
              </DataSettingsDisclosure>
            )}
            <BackupSettings currentUserId={currentUserId} />
          </div>
        </section>

        <section aria-labelledby="data-accounts-title" className="data-settings-grid border-t border-border py-3 last:pb-0">
          <DataSectionSummary id="data-accounts-title" title="Аккаунты и устройства" icon={UsersRound}>
            <p>Текущий аккаунт · <span className="font-medium text-text">{profileLabel(activeProfile)}</span></p>
            <p>Настройки на всех устройствах · <span className="font-medium text-text">{!zenToken ? "Недоступны" : cloudSettingsEnabled ? "Включено" : "Выключено"}</span></p>
            <p>Семейный доступ · <span className="font-medium text-text">{zenToken ? familyStatus : "Недоступен"}</span></p>
          </DataSectionSummary>
          <div className="data-settings-rows min-w-0">
            <AccountsSettings />
            {zenToken && (
              <>
                <UsersSettings users={zenUsers} />
                <CloudSettingsCard />
              </>
            )}
          </div>
        </section>

        {(zenToken || hasSyncHistory) && (
          <section aria-labelledby="sync-debug-title" data-tour="sync-debug"
            className="data-settings-grid !gap-y-0 border-t border-border pt-3 [&>.collapse-box]:grid-cols-1 md:[&>.collapse-box]:col-span-2">
            <DataSectionSummary id="sync-debug-title" title="Отладка" icon={Stethoscope}>
              {zenToken ? (
                <p>{lastPushAt ? `Последняя отправка · ${new Date(lastPushAt).toLocaleString("ru-RU")}` : "Правки ещё не отправлялись"}</p>
              ) : <p>Дзен-мани отключён</p>}
            </DataSectionSummary>
            {zenToken && (
              <div className="data-settings-diagnostics min-w-0 md:col-start-2">
                <SyncDiagnostics />
              </div>
            )}
            <SyncLog />
          </section>
        )}
      </div>

      </div>)}

      {settingsTab === "operations" && <OperationsSettings />}

      {settingsTab === "interface" && <InterfaceSettings />}

      {/* Currency (base + rates) lives in the «Расчёты» tab — it's an input to
          how every amount is computed, alongside the reporting period and
          data-scope toggles. Rendered before the main processing block below, so
          it sits first in the tab. */}
      {settingsTab === "processing" && <ProcessingSettings />}

      {pendingModalOpen && (
        <PendingChangesModal onClose={() => setPendingModalOpen(false)} />
      )}
    </div>
  );
}
