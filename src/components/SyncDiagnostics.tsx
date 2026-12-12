import { usePendingIssues } from "../hooks/usePendingIssues";
import { usePendingReviewStore } from "../store/usePendingReviewStore";
import { DataSettingsDisclosure } from "./DataSettingsDisclosure";
import { useEffect, useState } from "react";
import { appErrors } from "../lib/appErrors";
import { toast } from "../store/useToastStore";
import { ClipboardCopy, Stethoscope } from "lucide-react";
import { autoSyncToMs, useZenmoneyStore, type PushMode } from "../store/useZenmoneyStore";
import { useCloudSettingsStore } from "../store/useCloudSettingsStore";
import { useSyncLogStore } from "../store/useSyncLogStore";
import { usePendingChanges } from "../hooks/usePendingChanges";
import { loadZenCache } from "../lib/zenmoneyCache";
import { readProfiles } from "../lib/profiles";
import {
  STAGE_LABEL,
  formatSyncReport,
  explainFailure,
  failureImpact,
  isFailureActive,
  nextAutoRetryAt,
  type SyncFailure,
} from "../lib/syncDiagnostics";


const PUSH_MODE_LABEL: Record<PushMode, string> = {
  off: "Выключена",
  manual: "Вручную",
  auto: "Авто",
  "on-sync": "При синхронизации",
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("ru-RU") : "—");

/**
 * «Диагностика синхронизации»: что с синхронизацией прямо сейчас и отчёт,
 * который человек копирует одной кнопкой и присылает автору. В отчёте —
 * состояние и счётчики, без токена, сумм и названий.
 */
export function SyncDiagnostics() {
  const lastSyncAt = useZenmoneyStore((s) => s.lastSyncAt);
  const pullFailure = useZenmoneyStore((s) => s.pullFailure);
  const pushFailure = useZenmoneyStore((s) => s.pushFailure);
  const loginMethod = useZenmoneyStore((s) => s.loginMethod);
  const pending = usePendingChanges();
  const issues = usePendingIssues();
  const [manualText, setManualText] = useState<string | null>(null);

  // Текущее время — состоянием: «следующая автопопытка» сравнивается с ним, а
  // читать часы прямо при отрисовке нельзя. Раз в 30 секунд — достаточно.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const failing = isFailureActive(pullFailure);
  const interval = useZenmoneyStore((s) => s.autoSyncEnabled && s.token
    ? autoSyncToMs(s.autoSyncValue, s.autoSyncUnit) : null);
  const retryAt = failing && interval !== null
    ? Math.max(nextAutoRetryAt(pullFailure) ?? 0, lastSyncAt ? Date.parse(lastSyncAt) + interval : 0)
    : null;

  async function buildReport(): Promise<string> {
    const z = useZenmoneyStore.getState();
    const cache = await loadZenCache().catch(() => null);
    let bytes: number | null = null;
    try {
      if (cache) bytes = new Blob([JSON.stringify(cache)]).size;
    } catch {
      /* слишком большой кэш для строки — размер просто не покажем */
    }
    const estimate = await navigator.storage?.estimate?.().catch(() => null);
    return formatSyncReport({
      version: __APP_VERSION__,
      origin: location.origin,
      userAgent: navigator.userAgent,
      now: new Date(),
      loginMethod: z.loginMethod,
      pushMode: PUSH_MODE_LABEL[z.pushMode],
      autoSync: z.autoSyncEnabled ? `каждые ${z.autoSyncValue} ${z.autoSyncUnit === "min" ? "мин" : z.autoSyncUnit === "hour" ? "ч" : "дн"}` : "выключена",
      cloudSettings: useCloudSettingsStore.getState().enabled ? "включён" : "выключен",
      lastSyncAt: z.lastSyncAt,
      serverTimestamp: z.serverTimestamp,
      pullFailure: z.pullFailure,
      pushFailure: z.pushFailure,
      appErrors: appErrors(),
      cache: cache
        ? {
            transactions: cache.transactions.length,
            accounts: cache.accounts.length,
            tags: cache.tags.length,
            bytes,
          }
        : null,
      pending: {
        операции: pending.edits,
        новые: pending.drafts,
        удаления: pending.deleted,
        категории: pending.categories,
        контрагенты: pending.counterparties,
        счета: pending.accounts,
        планы: pending.plans,
        бюджеты: pending.budgets,
      },
      storage:
        estimate && typeof estimate.usage === "number" && typeof estimate.quota === "number"
          ? { usage: estimate.usage, quota: estimate.quota }
          : null,
      profiles: Math.max(1, readProfiles().length),
      log: useSyncLogStore.getState().entries,
    });
  }

  async function copyReport() {
    const text = await buildReport();
    try {
      await navigator.clipboard.writeText(text);
      setManualText(null);
      toast("Отчёт скопирован", { tone: "ok" });
    } catch {
      // Буфер обмена недоступен (нет разрешения, не https) — показываем текст,
      // чтобы скопировать руками.
      setManualText(text);
      toast("Буфер обмена недоступен. Скопируйте текст отчёта вручную.", { tone: "err" });
    }
  }

  return (
    <DataSettingsDisclosure id="sync-diagnostics" icon={Stethoscope} title="Диагностика синхронизации"
      status={failing || isFailureActive(pushFailure) ? "Есть ошибка" : issues.size ? "Проверьте очередь" : undefined} warning>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">Отчёт для поддержки. Токен, суммы и названия в него не входят.</p>
        <button type="button" onClick={copyReport} className="btn-ghost text-sm">
          <ClipboardCopy className="w-4 h-4" /> Скопировать отчёт
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 border-t border-border/70 pt-3 text-sm lg:grid-cols-4">
        <div>
          <div className="label mb-1">Последняя удачная</div>
          <div>{when(lastSyncAt)}</div>
        </div>
        {retryAt !== null && (
          <div>
            <div className="label mb-1">Автоповтор не раньше</div>
            <div>{retryAt > now ? when(new Date(retryAt).toISOString()) : "По расписанию"}</div>
          </div>
        )}
        <div>
          <div className="label mb-1">Вход</div>
          <div>{loginMethod === "oauth" ? "Через Дзен-мани" : loginMethod === "token" ? "Токен" : "—"}</div>
        </div>
        <div>
          <div className="label mb-1">Версия</div>
          <div className="tabular-nums">{__APP_VERSION__}</div>
        </div>
      </div>

      <div className="grid gap-3 border-t border-border/70 pt-3 text-sm lg:grid-cols-2">
        <FailureFact title="Ошибка синхронизации" failure={pullFailure} active={failing} />
        <FailureFact
          title="Ошибка отправки"
          failure={pushFailure}
          active={isFailureActive(pushFailure)}
        />
      </div>

      {issues.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3 text-sm">
          <span>Операций для проверки в очереди: {issues.size}</span>
          <button type="button" className="btn-ghost text-accent" onClick={() => usePendingReviewStore.getState().open()}>
            Проверить операции
          </button>
        </div>
      )}
      {manualText !== null && (
        <textarea
          readOnly
          value={manualText}
          aria-label="Отчёт о синхронизации"
          className="input w-full h-48 font-mono text-[11px]"
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
    </DataSettingsDisclosure>
  );
}

/** Факт об ошибке: когда, что и на каком шаге; «Нет» — если не было. */
function FailureFact({
  title,
  failure,
  active,
}: {
  title: string;
  failure: SyncFailure | null;
  active: boolean;
}) {
  const explanation = failure && explainFailure(failure);
  return (
    <div className="min-w-0 break-words">
      <div className="label mb-1">{title}</div>
      {!failure ? (
        <div>Нет</div>
      ) : (
        <div className={active ? "text-expense" : "text-muted"}>
          <div>
            {when(failure.at)}
            {failure.streak > 1 && active && ` · Подряд ${failure.streak}`}
            {!active && " · Уже прошла"}
          </div>
          <p className="mt-1 font-medium">{explanation?.reason}</p>
          {active && (
            <div className="mt-1 space-y-1 text-text">
              <p>{failureImpact(failure)}</p>
              <p>{explanation?.action}</p>
            </div>
          )}
          <p className="mt-2 text-xs text-muted">
            {STAGE_LABEL[failure.stage]} · {failure.status !== null ? `HTTP ${failure.status}` : failure.name}
            {failure.code && ` · ${failure.code}`} · Версия {failure.version}
          </p>
        </div>
      )}
    </div>
  );
}
