import { Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Routes, Route, Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { isViewTransitionUpdate } from "./lib/viewTransition";
import { TopNav } from "./components/TopNav";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { TransactionsDrawer } from "./components/TransactionsDrawer";
import { TableRowMenu } from "./components/TableRowMenu";
import { CommandPalette } from "./components/CommandPalette";
import { ThemeModal } from "./components/ThemeModal";
import { HeaderNavModal } from "./components/HeaderNavModal";
import { QuickSettingsModal } from "./components/QuickSettingsModal";
import { usePrivacyStore } from "./store/usePrivacyStore";
import { startAmountSpoiler } from "./lib/amountSpoiler";
import { preloadZenUsers } from "./hooks/useZenUsers";
import { stripAmountMarks } from "./lib/format";
import { useQuickSettingsStore } from "./store/useQuickSettingsStore";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { HistRatesProgress } from "./components/HistRatesProgress";
import { Toaster } from "./components/Toaster";
import { PendingChangesHost } from "./components/PendingChangesModal";
import { ConnectZenDialog } from "./components/ConnectZenDialog";
import { connectZen } from "./store/useConnectStore";
import { pushHoldLeft } from "./lib/pushHold";
import { pushGate } from "./lib/syncDecisions";
import { hydrateSafely } from "./lib/appErrors";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useTourStore } from "./store/useTourStore";
import { TourHub } from "./components/tour/TourHub";
import { TourOverlay } from "./components/tour/TourOverlay";
import { DashboardPage } from "./pages/DashboardPage";
import {
  ImportPage,
  RecurringPage,
  ComparePage,
  BudgetsPage,
  AnomaliesPage,
  SearchPage,
  GoalsPage,
  DuplicatesPage,
  UncategorizedPage,
  DeletedPage,
  HelpPage,
  RulesPage,
  HealthPage,
  WhatIfPage,
  YearReviewPage,
  DigestPage,
  TransactionsPage,
  CashflowPage,
  CategoriesPage,
  ReportPage,
  DynamicsPage,
  AccountsPage,
  CalendarPage,
  TagsPage,
  TopPage,
  CounterpartiesPage,
  TrendsPage,
  SankeyPage,
  WordcloudPage,
  Budget503020Page,
  preloadAllPages,
} from "./lazyPages";
import { restoreEmptyFeed, useDataStore } from "./store/useDataStore";
import { useThemeStore } from "./store/useThemeStore";
import { useBackupStore } from "./store/useBackupStore";
import { useZenmoneyStore, hasPendingPush, pushInBackground } from "./store/useZenmoneyStore";
import { useEditsStore } from "./store/useEditsStore";
import { useDeletedStore } from "./store/useDeletedStore";
import { useDeletedPayloadsStore } from "./store/useDeletedPayloadsStore";
import { useDraftsStore } from "./store/useDraftsStore";
import { useTagEditsStore } from "./store/useTagEditsStore";
import { useAccountEditsStore } from "./store/useAccountEditsStore";
import { useBudgetEditsStore } from "./store/useBudgetEditsStore";
import { installNativeTooltips, setHintsEnabled } from "./lib/nativeTooltips";
import { useColumnWidthsStore } from "./store/useColumnWidthsStore";
import { useDiffModeStore } from "./store/useDiffModeStore";
import { useDisplayStore } from "./store/useDisplayStore";
import { useReportPeriodStore } from "./store/useReportPeriodStore";
import { useCloudSettingsStore } from "./store/useCloudSettingsStore";
import { useCategoryRulesStore } from "./store/useCategoryRulesStore";
import { useOffBalanceStore } from "./store/useOffBalanceStore";
import { useSlicesStore } from "./store/useSlicesStore";
import { useNewCategoriesStore } from "./store/useNewCategoriesStore";
import {
  useCounterpartyEditsStore,
  countCounterpartyPending,
} from "./store/useCounterpartyEditsStore";
import { useTagDeletionsStore } from "./store/useTagDeletionsStore";
import { usePlannedDeletionsStore } from "./store/usePlannedDeletionsStore";
import { usePlanActionsStore } from "./store/usePlanActionsStore";
import { useFilterMemoryStore } from "./store/useFilterMemoryStore";
import { useSplitGroupsStore } from "./store/useSplitGroupsStore";
import { useAccountDirectorySync } from "./hooks/useAccountDirectory";
import { useAccountRefUpgrade } from "./hooks/useAccountRefUpgrade";
import { startCrossTabSync } from "./lib/crossTab";
import { ContentWidthGuide } from "./components/ContentWidthGuide";
import { ScrollTopButton } from "./components/ScrollTopButton";
import { DemoBanner } from "./components/DemoBanner";
import { useDuplicateExclusionsStore } from "./store/useDuplicateExclusionsStore";
import { useAccountsViewStore } from "./store/useAccountsViewStore";
import { useMembersStore } from "./store/useMembersStore";
import { useFreeMoneyStore } from "./store/useFreeMoneyStore";
import { useTagModeStore } from "./store/useTagModeStore";
import { useHeaderNavStore } from "./store/useHeaderNavStore";
import { useBudgetSettingsStore } from "./store/useBudgetSettingsStore";
import { useBenchmarksStore } from "./store/useBenchmarksStore";
import { useGoalsStore } from "./store/useGoalsStore";
import { useCounterpartyNotesStore } from "./store/useCounterpartyNotesStore";
import { activeViewWithPeriod, periodSignature, useSavedViewsStore } from "./store/useSavedViewsStore";
import { useFireStore } from "./store/useFireStore";
import { useWhatIfStore } from "./store/useWhatIfStore";
import { useDashboardLayoutStore } from "./store/useDashboardLayoutStore";
import { useFiltersStore } from "./store/useFiltersStore";
import { useImportBatchesStore } from "./store/useImportBatchesStore";
import { endSwitch } from "./lib/switchOverlay";

/**
 * All routes use the same outer layout now. Pages that need global filters
 * render `<GlobalFilters />` themselves AFTER `<PageHeader>` — this keeps the
 * page title visually above the filter bar (which the user expects) and makes
 * each route's structure explicit.
 */
function PlainLayout() {
  // Re-key the boundary on the route so a crash on one page is cleared the
  // moment you navigate elsewhere (the boundary remounts fresh).
  const { pathname } = useLocation();
  // Играть ли появление — решаем ОДИН раз на адрес, в той отрисовке, что
  // сменила страницу. Переход плавной сменой кадров уже проявил её целиком, и
  // своя анимация была бы лишней. Раньше её гасила пометка на <html> на время
  // перехода: пометку снимали — анимация запускалась заново, и страница
  // «открывалась» второй раз.
  const [enter, setEnter] = useState({ path: pathname, animate: true });
  if (enter.path !== pathname) {
    setEnter({ path: pathname, animate: !isViewTransitionUpdate() });
  }
  return (
    <ErrorBoundary key={pathname}>
      {/* Обёртка нужна только ради появления: ключ по адресу заставляет её
          пересоздаваться на каждом переходе, а с новым узлом заново
          проигрывается и анимация. */}
      <div key={pathname} className={enter.animate ? "page-enter" : undefined}>
        <Suspense fallback={
          <div className="min-h-[70vh] pt-10 text-center text-sm text-muted" role="status" data-page-loading>
            Загрузка раздела…
          </div>
        }>
          <Outlet />
        </Suspense>
      </div>
    </ErrorBoundary>
  );
}

function App() {
  // Справочник счетов — один на приложение (ключи и подписи тёзок).
  useAccountDirectorySync();
  useAccountRefUpgrade();
  // Другая вкладка того же аккаунта что-то записала — подхватываем, чтобы не
  // затереть её правки своими (см. lib/crossTab).
  useEffect(() => startCrossTabSync(), []);
  // «Назад» внутри панели даёт popstate, а возврат целого документа из
  // кэша браузера — pageshow. Во втором случае могли пропустить подключение.
  useEffect(() => {
    let restoring = false;
    const restore = (event: PageTransitionEvent | PopStateEvent) => {
      const cached = "persisted" in event && event.persisted;
      if (event.type === "pageshow" && !cached) return;
      const data = useDataStore.getState();
      if (restoring || !data.loaded || data.transactions.length) return;
      const zen = useZenmoneyStore.getState();
      if (!cached && !zen.token && !data.importMeta) return;
      restoring = true;
      void hydrateSafely("возврат к операциям", async () => {
        if (cached) await zen.hydrate();
        await restoreEmptyFeed();
      }).finally(() => { restoring = false; });
    };
    window.addEventListener("popstate", restore);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  const hydrate = useDataStore((s) => s.hydrate);
  const loaded = useDataStore((s) => s.loaded);
  const [filtersReady, setFiltersReady] = useState(false);
  const filtersStartup = useRef<Promise<boolean> | null>(null);
  // Ленту не удалось прочитать из браузера и со второго раза.
  const [startupFailed, setStartupFailed] = useState(false);
  const hasData = useDataStore((s) => s.transactions.length > 0);

  // `?connect=1` — «Подключить свой Дзен-мани» из демо: после выхода из демо
  // страница перезагружается, и подключение надо продолжить уже здесь. Данных
  // нет — то же окно, что на первом экране; есть (вернулись в аккаунт с CSV
  // или уже подключённый) — настройки источника, как раньше.
  const location = useLocation();
  const navigate = useNavigate();
  const wantsConnect = new URLSearchParams(location.search).get("connect") === "1";
  useEffect(() => {
    if (!wantsConnect || !loaded) return;
    if (hasData) {
      navigate("/settings?tab=source&source=api", { replace: true });
      return;
    }
    navigate(location.pathname, { replace: true });
    connectZen();
  }, [wantsConnect, loaded, hasData, navigate, location.pathname]);
  const initTheme = useThemeStore((s) => s.init);
  const backupHydrate = useBackupStore((s) => s.hydrate);
  const backupRunIfDue = useBackupStore((s) => s.runIfDue);
  const backupLoaded = useBackupStore((s) => s.loaded);
  const reportPeriodHydrate = useReportPeriodStore((s) => s.hydrate);
  const reportPeriodLoaded = useReportPeriodStore((s) => s.loaded);
  const monthStartDay = useReportPeriodStore((s) => s.monthStartDay);
  const resetToCurrentPeriod = useFiltersStore((s) => s.resetToCurrentPeriod);
  // Subscribing here makes the whole tree re-render when the kopecks
  // toggle flips, so every formatMoney call re-evaluates with the new
  // fraction setting (which lives as a module variable in lib/format).
  useDisplayStore((s) => s.fractionDigits);
  // «Скрыть суммы»: слой сам подменяет текст сумм на месте и возвращает его —
  // страница не перерисовывается (lib/amountSpoiler).
  const hideAmounts = usePrivacyStore((s) => s.hideAmounts);
  const privacyLoaded = usePrivacyStore((s) => s.loaded);
  // До отрисовки кадра: после перезагрузки с включённым режимом цифры не мелькнут.
  useLayoutEffect(() => (hideAmounts ? startAmountSpoiler() : undefined), [hideAmounts]);
  // Участники аккаунта — заранее и заново после каждой синхронизации:
  // «Счета» и общий фильтр рисуются с ними сразу, без перескока имён.
  const allTransactions = useDataStore((s) => s.transactions);
  useEffect(() => preloadZenUsers(), [allTransactions]);
  // Копирование — без невидимых меток сумм: иначе в таблицу вставлялся бы не
  // разбираемый как число текст.
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      const text = window.getSelection()?.toString() ?? "";
      if (!/[\u2060\u2063]/.test(text) || !e.clipboardData) return;
      e.clipboardData.setData("text/plain", stripAmountMarks(text));
      e.preventDefault();
    };
    document.addEventListener("copy", onCopy);
    return () => document.removeEventListener("copy", onCopy);
  }, []);

  // Данные прочитаны — заглушка перехода между аккаунтами растворяется.
  useEffect(() => {
    if (loaded) endSwitch();
  }, [loaded]);

  const [paletteOpen, setPaletteOpen] = useState(false);
  useGlobalShortcuts(() => setPaletteOpen(true));

  // Знакомство — само, один раз: когда в панели впервые появились данные
  // (подключили Дзен-мани, загрузили CSV или открыли демо). Небольшая пауза —
  // чтобы панель успела отрисоваться и было что подсвечивать.
  // Глава, выбранная без данных, ждёт их здесь же (обучение на демо-данных).
  const tourWelcomed = useTourStore((s) => s.welcomed);
  const tourPending = useTourStore((s) => s.pending);
  useEffect(() => {
    if (!loaded || !hasData || (tourWelcomed && !tourPending)) return;
    const t = setTimeout(() => useTourStore.getState().start(tourPending ?? "intro"), 900);
    return () => clearTimeout(t);
  }, [loaded, hasData, tourWelcomed, tourPending]);

  useEffect(() => {
    // Hydrate the deleted-ids set first so the data store's pipeline
    // filters hidden rows from the very first render. (loadDeletedSet
    // falls back to disk anyway, but this populates the in-memory copy
    // that the UI + auto-push subscription read.)
    // Каждое хранилище — через `hydrateSafely`: сбой чтения с диска не
    // теряется молча (lib/appErrors), а непрочитанная лента не держит
    // «Загрузку…» вечно. Порядок важен: удалённые — первыми, чтобы лента с
    // первого кадра не показывала скрытое. Перенос настроек ждёт, пока каждое
    // переносимое хранилище прочитает своё, поэтому все они читаются здесь, а
    // не на своих страницах.
    const stores = [
      ["useDeletedStore", useDeletedStore],
      ["useDeletedPayloadsStore", useDeletedPayloadsStore],
      ["useDraftsStore", useDraftsStore],
      ["useImportBatchesStore", useImportBatchesStore],
      ["useTagEditsStore", useTagEditsStore],
      ["useAccountEditsStore", useAccountEditsStore],
      ["useBudgetEditsStore", useBudgetEditsStore],
      ["useDisplayStore", useDisplayStore],
      ["useColumnWidthsStore", useColumnWidthsStore],
      ["useDiffModeStore", useDiffModeStore],
      ["useOffBalanceStore", useOffBalanceStore],
      ["usePrivacyStore", usePrivacyStore],
      ["useQuickSettingsStore", useQuickSettingsStore],
      ["useSlicesStore", useSlicesStore],
      ["useNewCategoriesStore", useNewCategoriesStore],
      ["useCounterpartyEditsStore", useCounterpartyEditsStore],
      ["useTagDeletionsStore", useTagDeletionsStore],
      ["usePlannedDeletionsStore", usePlannedDeletionsStore],
      ["usePlanActionsStore", usePlanActionsStore],
      ["useDashboardLayoutStore", useDashboardLayoutStore],
      ["useCategoryRulesStore", useCategoryRulesStore],
      ["useCloudSettingsStore", useCloudSettingsStore],
      ["useSplitGroupsStore", useSplitGroupsStore],
      ["useMembersStore", useMembersStore],
      ["useDuplicateExclusionsStore", useDuplicateExclusionsStore],
      ["useAccountsViewStore", useAccountsViewStore],
      ["useFreeMoneyStore", useFreeMoneyStore],
      ["useTagModeStore", useTagModeStore],
      ["useHeaderNavStore", useHeaderNavStore],
      ["useBudgetSettingsStore", useBudgetSettingsStore],
      ["useBenchmarksStore", useBenchmarksStore],
      ["useGoalsStore", useGoalsStore],
      ["useCounterpartyNotesStore", useCounterpartyNotesStore],
      ["useFireStore", useFireStore],
      ["useWhatIfStore", useWhatIfStore],
    ] as const;
    for (const [name, store] of stores) void hydrateSafely(name, () => store.getState().hydrate());
    // Снимок ручных отборов читаем первым. Если выбран пресет, при запуске
    // применяем его сохранённую версию до отрисовки страницы.
    filtersStartup.current ??= hydrateSafely("useFilterMemoryStore", () => useFilterMemoryStore.getState().hydrate())
      .then(() => hydrateSafely("useSavedViewsStore", () => useSavedViewsStore.getState().hydrate()));
    void filtersStartup.current.then(() => setFiltersReady(true));
    void hydrateSafely("useDataStore", hydrate).then((ok) => {
      if (!ok) setStartupFailed(true);
    });
    void hydrateSafely("useBackupStore", backupHydrate);
    void hydrateSafely("useReportPeriodStore", reportPeriodHydrate);
    return initTheme();
  }, [hydrate, backupHydrate, reportPeriodHydrate, initTheme]);

  // Складываем фильтр на диск, пока включена его память. Подписка стоит всегда:
  // сам стор проверяет флажок, и включение настройки начинает работать сразу,
  // без перезагрузки страницы.
  useEffect(() => useFilterMemoryStore.getState().watch(), []);

  // Ask the browser to keep our IndexedDB as PERSISTENT storage, so it isn't
  // silently evicted on a browser update / "clear site data under pressure"
  // (issue #24 — token + budgets + local edits live only in IDB). Best-effort:
  // the prompt-less grant depends on engagement/heuristics, and a user clearing
  // data manually still wipes it. We only ask once, when not already persisted.
  useEffect(() => {
    const s = navigator.storage;
    if (!s?.persist || !s.persisted) return;
    void s.persisted().then((already) => {
      if (!already) void s.persist().catch(() => {});
    }).catch(() => {});
  }, []);

  // Replace every browser-native `title` tooltip with the app's own bubble —
  // one delegated listener covers the whole app (and absorbs the old rule that
  // a truncating cell only gets a tooltip while its text is actually clipped).
  useEffect(() => installNativeTooltips(), []);
  // «Всплывающие подсказки» — мост подсказок живёт вне React, флаг ему передаём.
  const hintsOn = useDisplayStore((s) => s.hints);
  useEffect(() => setHintsEnabled(hintsOn), [hintsOn]);

  // Once the report-period setting is known, reset the filter's "current
  // month" to the matching billing period — so that fresh visits always
  // start with the correct window when startDay != 1. We do this only
  // once on first hydrate to avoid stomping over the user's manual
  // month-step navigation later in the session.
  //
  // День может смениться и ПОСЛЕ первой сверки: при подключённом Дзен-мани он
  // приходит из его настроек позже — из кэша или с синхронизацией. Раньше
  // сверка шла один раз, по своему дню, и «Сентябрь» в фильтре оставался
  // отрезком по старому дню: при другом начале месяца в Дзен-мани аналитика
  // показывала пустой или соседний период, хотя операции были. Теперь текущий
  // месяц идёт за днём — если человек сам период не листал.
  const reconciledStartDay = useRef<number | null>(null);
  const followStartDay = useFiltersStore((s) => s.followStartDay);
  const displayLoaded = useDisplayStore((s) => s.loaded);
  // Ждём и настройки отображения: в них лежит вид месяца, а «текущий период»
  // считается по нему.
  useEffect(() => {
    if (!reportPeriodLoaded || !displayLoaded) return;
    const prev = reconciledStartDay.current;
    reconciledStartDay.current = monthStartDay;
    const active = activeViewWithPeriod(useSavedViewsStore.getState());
    if (active && periodSignature(active) === periodSignature(useFiltersStore.getState())) return;
    if (prev === null) resetToCurrentPeriod(monthStartDay);
    else followStartDay(prev, monthStartDay);
  }, [reportPeriodLoaded, displayLoaded, monthStartDay, resetToCurrentPeriod, followStartDay]);

  // Once backup settings are loaded, check on mount + every 10 minutes.
  useEffect(() => {
    if (!backupLoaded || !loaded) return;
    backupRunIfDue();
    const id = setInterval(() => backupRunIfDue(), 10 * 60 * 1000);
    return () => clearInterval(id);
  }, [backupLoaded, loaded, backupRunIfDue]);

  // Auto-push debouncer. When pushMode === "auto", we observe the
  // overlay edit count: each change kicks a 2-second timer; if no new
  // edits arrive in that window, we flush the pending edits to Zenmoney.
  //
  // Why 2 s: long enough that filling a modal (date → amount → category
  // → save) coalesces into ONE push, short enough that the user feels
  // the sync is "instant" by the time they look at another screen.
  //
  // Ошибка фоновой отправки видна в общей плашке и в журнале синхронизаций.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Shared debounce: any change to either the edit overlay OR the
    // deleted-ids set (re)starts the 2 s countdown and ultimately
    // flushes both via pushPendingEdits (which bundles edits +
    // deletions into one request).
    const schedule = () => {
      const zen = useZenmoneyStore.getState();
      if (zen.pushMode !== "auto" || !zen.token) return;
      // Та же проверка, что у «При синке», — одна на всё приложение.
      if (!hasPendingPush()) return;
      if (timer) clearTimeout(timer);
      const fire = () => {
        timer = null;
        // Плашка «Отменить», смена режима, идущая отправка, отменённые
        // правки — решает общая проверка (та же у «При синхронизации»).
        const live = useZenmoneyStore.getState();
        const gate = pushGate({
          want: "auto",
          mode: live.pushMode,
          holdLeft: pushHoldLeft(),
          pushStatus: live.pushStatus,
          pending: hasPendingPush(),
        });
        if (gate.action === "wait") {
          timer = setTimeout(fire, gate.ms);
          return;
        }
        if (gate.action === "drop") return;
        void pushInBackground();
      };
      timer = setTimeout(fire, 2000);
    };
    // Only schedule on changes that ADD pending work — otherwise the
    // post-push cleanup (clearing an edit from the overlay) would
    // re-trigger and, because the deleted-id set is monotonic, produce
    // spurious "nothing to send" no-op pushes.
    const unsubEdits = useEditsStore.subscribe((s, p) => {
      if (s.edits === p.edits) return;
      // Снятие подтверждённых соседей не должно заново запускать
      // отправку той же отклонённой версии.
      if (!Object.keys(s.edits).some((id) => s.edits[id] !== p.edits[id])) return;
      schedule();
    });
    const unsubDeleted = useDeletedStore.subscribe((s, p) => {
      if (s.deletedIds === p.deletedIds) {
        if (Object.keys(p.conflicts).some(id => !s.conflicts[id] && s.deletedSet.has(id))) schedule();
        return;
      }
      // Fire only when a NEW id was hidden (length grew) — not on
      // restore/clear, and not just because the set is non-empty.
      if (s.deletedIds.length <= p.deletedIds.length) return;
      schedule();
    });
    // New drafts (locally-created operations) push on the same debounce.
    // Fire when a draft was ADDED or EDITED (count grew or stayed) — but not
    // when it shrank: the post-push cleanup that clears sent drafts must not
    // re-trigger a no-op push.
    const unsubDrafts = useDraftsStore.subscribe((s, p) => {
      if (s.drafts === p.drafts) return;
      if (Object.keys(s.drafts).length < Object.keys(p.drafts).length) return;
      schedule();
    });
    // Category-tag edits (the «обязательная» flag) push on the same debounce.
    // Fire on any change to the edits map that leaves something pending — a
    // re-set to the same value still counts as intent to push.
    const unsubTagEdits = useTagEditsStore.subscribe((s, p) => {
      if (s.edits === p.edits) return;
      if (Object.keys(s.edits).length === 0) return;
      schedule();
    });
    // Правки счетов — на том же дебаунсе, что и категории.
    const unsubAccountEdits = useAccountEditsStore.subscribe((s, p) => {
      if (s.edits === p.edits) return;
      if (Object.keys(s.edits).length === 0) return;
      schedule();
    });
    // Plan/budget edits push on the same debounce.
    const unsubBudgetEdits = useBudgetEditsStore.subscribe((s, p) => {
      if (s.edits === p.edits) return;
      if (Object.keys(s.edits).length === 0) return;
      schedule();
    });
    // Справочники — created categories, deleted categories, counterparty
    // changes. These fire only when the queue GREW: a successful push empties
    // it, so a later edit grows it from zero again, while a PARTIAL clear (some
    // entries skipped because they need a re-sync) can't re-trigger itself into
    // a 2-second push loop.
    const unsubNewCats = useNewCategoriesStore.subscribe((s, p) => {
      if (s.items === p.items) return;
      if (s.items.length <= p.items.length) return;
      schedule();
    });
    const unsubTagDeletions = useTagDeletionsStore.subscribe((s, p) => {
      if (s.deletions === p.deletions) return;
      if (Object.keys(s.deletions).length <= Object.keys(p.deletions).length) return;
      schedule();
    });
    const unsubPlannedDeletions = usePlannedDeletionsStore.subscribe((s, p) => {
      if (s.deletions === p.deletions) return;
      if (Object.keys(s.deletions).length <= Object.keys(p.deletions).length) return;
      schedule();
    });
    const unsubPlanActions = usePlanActionsStore.subscribe((s, p) => {
      if (s.actions === p.actions) return;
      // Снятие с очереди (после отправки, откат) — не повод отправлять снова.
      if (Object.keys(s.actions).length < Object.keys(p.actions).length) return;
      if (Object.keys(s.actions).length === 0) return;
      schedule();
    });
    const unsubCpEdits = useCounterpartyEditsStore.subscribe((s, p) => {
      const now = countCounterpartyPending(s);
      if (now === 0 || now <= countCounterpartyPending(p)) return;
      schedule();
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubEdits();
      unsubDeleted();
      unsubDrafts();
      unsubTagEdits();
      unsubAccountEdits();
      unsubBudgetEdits();
      unsubNewCats();
      unsubTagDeletions();
      unsubPlannedDeletions();
      unsubPlanActions();
      unsubCpEdits();
    };
  }, []);

  // Auto-sync poller. We tick every 30 s and ask the Zenmoney store
  // whether a sync is due (it knows the interval setting + last
  // sync timestamp). 30 s is a compromise — fine-grained enough for
  // 1-minute intervals to feel responsive, sparse enough that a
  // suspended tab doesn't burn battery.
  //
  // Pause when the tab is hidden: `runAutoSyncIfDue` is a no-op
  // anyway during an active or queued sync, but skipping the call avoids
  // racing with throttled timers in background tabs.
  useEffect(() => {
    let cancelled = false;
    const zen = useZenmoneyStore.getState();
    // Eager hydrate so the very first tick has the persisted
    // interval/enabled values instead of defaults.
    if (!zen.loaded) zen.hydrate();
    const tick = () => {
      if (cancelled) return;
      if (document.visibilityState !== "visible") return;
      void useZenmoneyStore.getState().runAutoSyncIfDue();
    };
    // Run once on mount and then every 30 s.
    tick();
    const id = setInterval(tick, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  // Правила с расписанием в минутах и часах: срок наступает сам, без
  // синхронизации, — значит кто-то должен на него смотреть, пока вкладка живёт.
  // Дневные и месячные это не трогает: им хватает захода в приложение, а лишний
  // прогон отсекает та же проверка срока.
  //
  // В отличие от автосинка, фоновую вкладку НЕ пропускаем: там работа местная —
  // ни одного запроса в сеть, — а «каждые 15 минут» человек понимает как «пока
  // приложение открыто», даже если вкладка не поверх остальных. Браузер и так
  // придушит такой таймер до одного срабатывания в минуту.
  useEffect(() => {
    let cancelled = false;
    const id = setInterval(() => {
      if (cancelled) return;
      void useDataStore.getState().runDueRules();
    }, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  // Код остальных разделов — в свободную минуту после старта: переход потом
  // ничего не ждёт (см. `lazyPages.ts`). Только в сборке: в разработке
  // кусков нет, и подгрузка лишь заставляла бы Vite готовить все разделы.
  useEffect(() => {
    if (loaded && import.meta.env.PROD) preloadAllPages();
  }, [loaded]);

  // Ждём и «Скрыть суммы»: иначе после перезагрузки цифры мелькнули бы до
  // того, как режим прочитан.
  if (!loaded || !privacyLoaded || !filtersReady) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 text-muted">
        {startupFailed ? (
          <>
            <p className="text-text">Не удалось прочитать данные из браузера.</p>
            <p className="text-sm max-w-md text-center">
              Обычно помогает перезагрузка. Если панель открыта в нескольких вкладках, закройте лишние.
            </p>
            <button type="button" className="btn-primary" onClick={() => window.location.reload()}>
              Перезагрузить
            </button>
          </>
        ) : (
          "Загрузка…"
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <TopNav onOpenPalette={() => setPaletteOpen(true)} hasData={hasData} />
      {/* Сверху воздуха меньше, чем снизу: первая строка страницы — тонкие
          крошки раздела (PageHeader), они читаются как продолжение шапки, и
          отбивать их наравне с остальными блоками незачем.
          Поля по бокам — колонкой сервиса (`app-gutter`): при заданной
          «Ширине сервиса» страница встаёт по центру широкого экрана. */}
      <main className="flex-1 w-full app-gutter pt-3 md:pt-4 pb-4 md:pb-6">
        <DemoBanner />
        <Routes>
          <Route element={<PlainLayout />}>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/settings" element={<ImportPage />} />
            {/* Backwards-compat: the settings page used to live at
                /import. Redirect old bookmarks / shortcuts. */}
            <Route path="/import" element={<Navigate to="/settings" replace />} />
            <Route path="/recurring" element={<RecurringPage />} />
            <Route path="/compare" element={<ComparePage />} />
            <Route path="/budgets" element={<BudgetsPage />} />
            <Route path="/anomalies" element={<AnomaliesPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/goals" element={<GoalsPage />} />
            <Route path="/duplicates" element={<DuplicatesPage />} />
            <Route path="/uncategorized" element={<UncategorizedPage />} />
            <Route path="/trash" element={<DeletedPage />} />
            <Route path="/help" element={<HelpPage />} />
            <Route path="/rules" element={<RulesPage />} />
            <Route path="/health" element={<HealthPage />} />
            <Route path="/whatif" element={<WhatIfPage />} />
            <Route path="/year-review" element={<YearReviewPage />} />
            <Route path="/digest" element={<DigestPage />} />
            {/* Filtered pages: GlobalFilters is rendered INSIDE each page right
                after PageHeader (see TransactionsPage, CashflowPage, etc.) so
                the title sits above the filter bar.

                Раньше они стояли ВНЕ общего слоя — привычка тех времён, когда
                у них была своя обёртка с панелью фильтров. Фильтры давно
                переехали внутрь самих страниц, а страницы так и остались
                снаружи, мимо перезапуска обработчика ошибок и появления при
                переходе. */}
            <Route path="/transactions" element={<TransactionsPage />} />
            <Route path="/cashflow" element={<CashflowPage />} />
            <Route path="/categories" element={<CategoriesPage />} />
            <Route path="/report" element={<ReportPage />} />
            <Route path="/dynamics" element={<DynamicsPage />} />
            <Route path="/accounts" element={<AccountsPage />} />
            <Route path="/calendar" element={<CalendarPage />} />
            <Route path="/tags" element={<TagsPage />} />
            <Route path="/top" element={<TopPage />} />
            <Route path="/counterparties" element={<CounterpartiesPage />} />
            <Route path="/trends" element={<TrendsPage />} />
            <Route path="/sankey" element={<SankeyPage />} />
            <Route path="/wordcloud" element={<WordcloudPage />} />
            <Route path="/50-30-20" element={<Budget503020Page />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <TransactionsDrawer />
      <TableRowMenu />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <TourHub />
      <TourOverlay />
      <ThemeModal />
      <HeaderNavModal />
      <QuickSettingsModal />
      <ConfirmDialog />
      <HistRatesProgress />
      <Toaster />
      <PendingChangesHost />
      <ConnectZenDialog />
      {/* «Наверх» — одна на всё приложение: появляется на любой странице,
          прокрученной дальше первого экрана. */}
      <ScrollTopButton />
      <ContentWidthGuide />
    </div>
  );
}

export default App;
