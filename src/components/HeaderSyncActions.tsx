import { usePendingIssues } from "../hooks/usePendingIssues";
import { useEffect, type ReactNode } from "react";
import { RefreshCw, CloudDownload, UploadCloud, ListChecks, KeyRound, Clock3 } from "lucide-react";
import clsx from "clsx";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { useSyncCommands, sendPendingWithNotification } from "../hooks/useSyncCommands";
import { formatNum } from "../lib/format";
import { usePendingChanges } from "../hooks/usePendingChanges";
import { usePendingReviewStore } from "../store/usePendingReviewStore";
import { useSmoothNavigate } from "../hooks/useSmoothNavigate";
import { friendlyFailure, isAuthExpired, isFailureActive } from "../lib/syncDiagnostics";

/**
 * Header quick-actions for Zenmoney sync.
 *
 * Layout: a single bordered "segmented" container holds the two
 * icon-buttons (incremental + full re-sync), separated by a thin
 * divider. It reads as one cluster, like a button group in
 * the macOS toolbar style.
 *
 *   • RefreshCw — incremental sync (`sync()`), the everyday button.
 *   • CloudDownload — full re-sync (`sync({force: true})`), behind a
 *     confirm() because it drops the local cache. Useful after mass
 *     renames in the mobile app, or when data feels stale.
 *
 * Both buttons are hidden when there's no Zenmoney token configured —
 * the Settings page is where you connect a token, so hiding here
 * keeps the header tidy for CSV-mode users.
 *
 * Итог синхронизации и отправки — общей плашкой внизу по центру
 * (`toast`, см. Toaster), той же, что «Отменить».
 */
export function HeaderSyncActions({ leading }: { leading?: ReactNode }) {
  const token = useZenmoneyStore((s) => s.token);
  const error = useZenmoneyStore((s) => s.error);
  const lastSyncAt = useZenmoneyStore((s) => s.lastSyncAt);
  const loaded = useZenmoneyStore((s) => s.loaded);
  const hydrate = useZenmoneyStore((s) => s.hydrate);
  const { busy, queued, runIncremental, runFull } = useSyncCommands();
  // Push side of the header (issue #50): in «Вручную» the only way to send
  // edits used to be a trip into Настройки, which is slow and easy to forget.
  const pushMode = useZenmoneyStore((s) => s.pushMode);
  const pushStatus = useZenmoneyStore((s) => s.pushStatus);
  const pending = usePendingChanges();
  const issues = usePendingIssues();
  const openReview = usePendingReviewStore((s) => s.open);
  // Последний сбой — из хранилища, поэтому переживает перезагрузку: раньше
  // красная рамка и причина пропадали вместе со страницей, и через минуту
  // было уже не понять, что синхронизация стоит.
  const pullFailure = useZenmoneyStore((s) => s.pullFailure);
  const pushFailure = useZenmoneyStore((s) => s.pushFailure);
  const navigate = useSmoothNavigate();


  // Hydrate the token from IndexedDB on first mount so the buttons
  // appear straight away if the user is already connected (header
  // mounts before /import is ever visited).
  useEffect(() => {
    if (!loaded) hydrate();
  }, [loaded, hydrate]);


  // Без Дзен-мани обмениваться с облаком нечем, но слот в начале дорожки —
  // переключатель аккаунта и разреза — остаётся: из пустого нового аккаунта
  // иначе нельзя было бы вернуться в прежний прямо из шапки.
  if (!loaded || !token) {
    return leading ? (
      <div className="relative inline-flex items-center shrink-0">
        <div className="seg-track">{leading}</div>
      </div>
    ) : null;
  }

  const lastSyncHuman = lastSyncAt
    ? `Последняя синхронизация: ${new Date(lastSyncAt).toLocaleString("ru-RU")}`
    : "Ещё не синхронизировано на этом устройстве";
  const failing = isFailureActive(pullFailure);
  const lastErrorHuman = failing && pullFailure ? `\nПоследняя синхронизация не прошла. ${friendlyFailure(pullFailure)}` : "";
  // Токен больше не принимается: без нового входа ничего не заработает —
  // поэтому кнопка входа стоит в шапке постоянно, пока вход не восстановлен.
  const authExpired = isAuthExpired(pullFailure) || isAuthExpired(pushFailure);

  // One shared class for the inner icon-buttons. They sit inside the
  // bordered container, so they themselves don't carry a border — just
  // a hover/focus background tint and the error-state colour when the
  // store is in `error` and we don't have a flash up at the moment.
  // Кнопки дорожки — общий `.seg-icon`: 32 в дорожке 42, как у значков шапки.
  const innerBtn = "seg-icon seg-icon-md group";
  // Крупный шрифт может перенести даже обычную синхронизацию на новую
  // строку. На узком экране не оставляем разделитель в конце прежней.
  const divider = "hidden lg:block w-px h-5 bg-border mx-0.5 self-center";
  const syncStatus = queued ? "Ожидает синхронизации" : busy ? "Синхронизация выполняется" : "";

  // Which push controls the header shows, per the mode:
  //   • «Выключено» — nothing: edits never leave the device.
  //   • «Авто»      — доступ к очереди, в том числе после закрытия уведомления.
  //   • «При синке» — review only; the sync button already sends them.
  //   • «Вручную»   — review + send, the whole point of the issue.
  // В «Вручную» кластер виден ВСЕГДА, даже когда отправлять нечего: кнопка не
  // должна появляться и исчезать, сдвигая привычные иконки под курсором.
  // Ширину компенсирует поле «Команды…» — оно в этом режиме уже (см. TopNav).
  // В «При синке» показываем только просмотр и только когда есть что смотреть.
  const manual = pushMode === "manual";
  const canReview = manual || (pushMode !== "off" && pending.total > 0);
  const canPush = manual;
  const nothingToSend = pending.total === 0;
  /** Есть что отправить — панель подсвечивается акцентом. */
  const hasPending = (canReview || canPush) && pending.total > 0;
  const pushing = pushStatus === "syncing";


  return (
    // `inline-flex items-center` on the wrapper instead of plain
    // block — without this the surrounding header `items-center` row
    // aligns the wrapper as a block element and the segmented control
    // ends up a hair higher than the gear/help icons next to it.
    <div data-tour="sync" className="inline-flex items-center shrink-0 max-w-full">
      {/* Одна панель на всё, что общается с облаком: отправку и загрузку.
          Рамка подсвечивается акцентом, только когда есть что отправлять, —
          в спокойном состоянии панель не тянет на себя внимание. */}
      <div
        className={clsx(
          // Общая дорожка, как у меню и значков рядом. Прежде это была
          // обойма со своим скруглением — в ряду, где всё остальное одного
          // вида, она читалась деталью из другого набора.
          "seg-track flex-wrap justify-end",
          (error || failing) && !busy
            ? "!border-expense/40"
            : hasPending && "!border-accent/40 bg-accent/5 sync-pending"
        )}
      >
        {/* Слот в начале дорожки — сюда шапка кладёт переключатель разреза:
            он про те же данные, и держать его отдельной обоймой значило бы
            плодить в ряду ещё один предмет. */}
        {leading}
        {leading && <div className={divider} />}
        {authExpired && (
          <>
            <button
              type="button"
              onClick={() => navigate("/settings?tab=source&source=api")}
              title="Дзен-мани вернул HTTP 401. Войдите заново — данные и неотправленные правки сохранятся"
              className={clsx(innerBtn, "gap-1.5 text-expense")}
            >
              <KeyRound className="w-4 h-4" />
              <span className="text-xs font-medium max-sm:hidden">Войти заново</span>
            </button>
            <div className={divider} />
          </>
        )}
        {(canReview || canPush) && (
          <>
            {canReview && (
              <button
                type="button"
                onClick={() => openReview()}
                disabled={nothingToSend}
                title={
                  nothingToSend
                    ? "Нет изменений, ожидающих отправки"
                    : `Просмотреть изменения перед отправкой (${formatNum(pending.total)})${issues.size ? ` · Нужно проверить: ${issues.size}` : ""}`
                }
                className={clsx(innerBtn, "gap-1.5", issues.size ? "text-expense" : "text-accent")}
              >
                <ListChecks className="w-4 h-4" />
                {/* min-w держит ширину кластера постоянной, чтобы соседние
                    иконки не дёргались при 1 → 10 → 100 изменениях. */}
                <span className="text-xs tabular-nums font-medium min-w-[1.1em] text-left">
                  {formatNum(pending.total)}
                </span>
              </button>
            )}
            {canPush && (
              <button
                type="button"
                onClick={() => void sendPendingWithNotification(pending.total)}
                disabled={pushing || nothingToSend}
                title={
                  nothingToSend
                    ? "Нет изменений для отправки"
                    : "Отправить изменения в Дзен-мани"
                }
                className={clsx(innerBtn, "text-accent")}
              >
                <UploadCloud className={clsx("w-4 h-4", pushing && "animate-pulse")} />
              </button>
            )}
            <div className={divider} />
          </>
        )}
        <button
          type="button"
          onClick={runIncremental}
          disabled={busy}
          aria-busy={busy}
          aria-label="Синхронизация с Дзен-мани (только изменения)"
          title={`Синхронизация с Дзен-мани (только изменения)\n${syncStatus ? `${syncStatus}\n` : ""}${lastSyncHuman}${lastErrorHuman}`}
          className={clsx(innerBtn, busy && "text-accent")}
        >
          {queued
            ? <Clock3 className="w-4 h-4" aria-hidden />
            : <RefreshCw className={clsx("w-4 h-4", busy && "motion-safe:animate-spin")} aria-hidden />}
        </button>

        {/* На телефоне полная синхронизация — в меню: в шапку шириной 375
            вместе со знаком, поиском и меню она уже не помещалась, а нужна
            редко. Обычная синхронизация остаётся — это главное действие. */}
        <button
          type="button"
          onClick={runFull}
          disabled={busy}
          title="Полная синхронизация (сбросить кэш и заново скачать всё)"
          className={clsx(innerBtn, "max-sm:hidden")}
        >
          <CloudDownload className="w-4 h-4" />
        </button>
      </div>

      {/* Плашка помещается между кнопками шапки и первым рядом фильтров. */}
      <div role="status" className={queued ? "pointer-events-none absolute right-0 top-full z-10 mt-0.5 card px-[6px] py-0.5 text-xs leading-tight whitespace-nowrap text-muted shadow-sm" : "sr-only"}>
        {syncStatus}
      </div>


    </div>
  );
}
