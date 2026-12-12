import { localToday } from "../lib/period";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Download, FileSpreadsheet, Loader2, Undo2, Upload } from "lucide-react";
import { useDataStore } from "../store/useDataStore";
import { useDraftsStore } from "../store/useDraftsStore";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { useImportBatchesStore } from "../store/useImportBatchesStore";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import { loadZenCache } from "../lib/zenmoneyCache";
import { liveCategoryNodes } from "../lib/categoryTree";
import { accountKindLabel, isDebtAccountType } from "../lib/accountType";
import { accountKeyOf } from "../lib/accountKey";
import { getAccountDirectory } from "../hooks/useAccountDirectory";
import { exportImportTemplate } from "../lib/importTemplate";
import ImportCheckWorker from "../lib/importXlsx.worker?worker&inline";
import type { ImportCheckContext, ImportCheckRequest, ImportCheckResponse } from "../lib/importXlsxCheck";
import { merchantKey } from "../lib/zenmoneyPush";
import { reconcileNewCounterparties } from "../lib/counterparties";
import {
  rowToVerdict,
  type AccountRef,
  type ImportDicts,
  type ImportPlan,
  type PlanRow,
} from "../lib/importRows";
import type { CategoryNode } from "./CategoryCascadePicker";
import type { ZenCache } from "../lib/zenmoneyCache";
import { NO_CATEGORY } from "../lib/zenmoneyMap";
import { ImportXlsxModal } from "./ImportXlsxModal";
import { formatDate, formatNum } from "../lib/format";
import { toast } from "../store/useToastStore";
import { snapshotStores } from "../lib/storeSnapshot";
import { DataSettingsDisclosure } from "./DataSettingsDisclosure";
import { Tooltip } from "./Tooltip";

const NO_DICTS = "Справочники Дзен-мани ещё не загружены — синхронизируйтесь и попробуйте ещё раз.";

/**
 * Импорт операций из Excel — карточка на странице настроек.
 *
 * Вся связка живёт здесь: справочники для шаблона, чтение файла, отчёт проверки
 * и запись партии. Логики разбора в компоненте нет — она в `importRows`, потому
 * что DOM в тестах проекта нет, а проверять надо именно разбор.
 *
 * Импорт создаёт НАСТОЯЩИЕ новые операции Дзен-мани (те же черновики, что
 * рождаются кнопкой «Добавить»), поэтому без подключённого облака он невозможен:
 * операцию нужно привязать к настоящим id счёта, категории и валюты.
 */
export function ImportXlsxCard() {
  const token = useZenmoneyStore((s) => s.token);
  const pushMode = useZenmoneyStore((s) => s.pushMode);
  const setPushMode = useZenmoneyStore((s) => s.setPushMode);
  const refresh = useDataStore((s) => s.refresh);
  const addMany = useDraftsStore((s) => s.addMany);
  const clearMany = useDraftsStore((s) => s.clearMany);
  const batches = useImportBatchesStore((s) => s.batches);
  const cpCreated = useCounterpartyEditsStore((s) => s.created);
  const addCounterparties = useCounterpartyEditsStore((s) => s.addManyNew);
  const removeCounterparties = useCounterpartyEditsStore((s) => s.removeManyNew);
  const addBatch = useImportBatchesStore((s) => s.add);
  const removeBatch = useImportBatchesStore((s) => s.remove);

  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    fileName: string;
    fingerprint: string;
    plan: ImportPlan;
    seenBefore?: { at: string; count: number };
    context: Omit<ImportCheckContext, "existing" | "counterparties">;
    debtAccounts: Set<string>;
    nodes: CategoryNode[];
  } | null>(null);

  const lastBatch = batches.find((b) => !b.pushedAt);

  async function dictsFromCache(cached?: ZenCache): Promise<ImportDicts & { base: string; nodes: CategoryNode[]; rich: {
    accounts: { title: string; currency: string; kind: string }[];
  } }> {
    const cache = cached ?? await loadZenCache();
    if (!cache) throw new Error(NO_DICTS);
    const instruments = new Map(cache.instruments.map((i) => [i.id, i.shortTitle]));
    const live = cache.accounts.filter((a) => !a.archive);
    // Тёзки в шаблоне — подписями с уточнением («Т-Банк · Сбербанк»): по
    // одному названию не понять, на какой из них класть операцию.
    const dir = getAccountDirectory();
    const refs = new Map<string, AccountRef>();
    const rich = {
      accounts: live.map((a) => {
        const label = dir.label(accountKeyOf(a));
        if (label !== a.title) refs.set(label, { title: a.title, id: a.id });
        return {
          title: label,
          currency: instruments.get(a.instrument) ?? "RUB",
          kind: accountKindLabel(a.type, a.savings),
        };
      }),
    };
    const nodes = liveCategoryNodes(cache.tags);
    const categories = nodes.flatMap((n) =>
      n.subs.length > 0 ? [n.name, ...n.subs.map((s) => `${n.name} / ${s}`)] : [n.name]
    );
    return {
      accounts: rich.accounts.map((a) => a.title),
      refs,
      categories,
      // Первым пунктом «Без категории» — как в форме создания: снять категорию
      // осознанно надо уметь и здесь, а тега для этого в Дзен-мани нет.
      nodes: [{ name: NO_CATEGORY, subs: [] }, ...nodes],
      payees: cache.merchants.map((m) => m.title.trim()).filter(Boolean).sort((a, b) => a.localeCompare(b, "ru")),
      base: useDataStore.getState().rates.base,
      rich,
    };
  }

  async function downloadTemplate() {
    setBusy("template");
    try {
      const d = await dictsFromCache();
      await exportImportTemplate(
        { accounts: d.rich.accounts, categories: d.categories, payees: d.payees, base: d.base },
        localToday()
      );
    } catch (e) {
      toast(
        e instanceof Error && e.message === NO_DICTS
          ? NO_DICTS
          : `Шаблон не собрался. Обновите страницу и попробуйте ещё раз${
              e instanceof Error && e.message ? ` (${e.message})` : ""
            }`,
        { tone: "err" }
      );
    } finally {
      setBusy(null);
    }
  }

  async function handleFile(file: File) {
    setBusy("read");
    try {
      const cache = await loadZenCache();
      if (!cache) throw new Error(NO_DICTS);
      const { accounts, refs, categories, payees, nodes } = await dictsFromCache(cache);
      const { instruments, tags, merchants, user } = cache;
      const context = {
        dicts: { accounts, refs, categories, payees },
        cache: { accounts: cache.accounts, instruments, tags, merchants, user },
        stamp: Math.floor(Date.now() / 1000),
      };
      const { plan, fingerprint } = await checkImport({
        context: { ...context, ...currentImportHistory() },
        source: { file },
      });
      const seen = useImportBatchesStore.getState().batches.find((b) => b.id === fingerprint);
      setPending({
        debtAccounts: new Set(cache.accounts.filter((a) => isDebtAccountType(a.type))
          .map((a) => getAccountDirectory().label(accountKeyOf(a)))),
        fileName: file.name,
        fingerprint,
        plan,
        seenBefore: seen
          ? { at: formatDate(seen.importedAt), count: seen.draftIds.length }
          : undefined,
        context,
        nodes,
      });
    } catch (e) {
      // Свои проверки бросают готовую фразу по-русски; чужое (сбой чтения
      // файла, базы) — общей фразой с подробностью в скобках.
      const raw = e instanceof Error ? e.message.trim() : "";
      toast(
        /[А-Яа-яЁё]/.test(raw)
          ? raw
          : `Файл не прочитался. Проверьте, что это заполненный шаблон .xlsx, и попробуйте ещё раз${raw ? ` (${raw})` : ""}`,
        { tone: "err" }
      );
    } finally {
      setBusy(null);
    }
  }

  async function createRows(rows: PlanRow[], hold: boolean) {
    if (rows.length === 0 || !pending) return;
    // Придерживаем автоотправку ДО записи: подписка срабатывает на появление
    // черновиков, и переключить режим после было бы поздно.
    if (hold && pushMode === "auto") await setPushMode("manual");

    // Контрагенты — только по ОТМЕЧЕННЫМ строкам: снятая галочка не должна
    // заводить запись в справочнике.
    const minted = [
      ...new Map(
        rows.flatMap((r) =>
          r.verdict.ok && r.verdict.newCounterparty
            ? [[r.verdict.newCounterparty.id, r.verdict.newCounterparty] as const]
            : []
        )
      ).values(),
    ];
    // Пока человек смотрел отчёт, того же контрагента могли завести руками или
    // он мог приехать синхронизацией — тогда ссылаемся на него, а не заводим
    // второго.
    const { txs, toCreate } = reconcileNewCounterparties(
      rows.flatMap((r) => (r.verdict.ok ? [r.verdict.zen] : [])),
      minted,
      pending.context.cache.merchants,
      useCounterpartyEditsStore.getState().created
    );

    // Справочник записываем ПЕРВЫМ: лишняя запись без операций безобидна, а
    // операция со ссылкой в никуда — нет.
    if (toCreate.length > 0) await addCounterparties(toCreate);
    await addMany(txs);
    await addBatch({
      id: pending.fingerprint,
      fileName: pending.fileName,
      importedAt: new Date().toISOString(),
      draftIds: txs.map((z) => z.id),
      counterpartyIds: toCreate.map((c) => c.id),
    });
    await refresh();
    setPending(null);
    toast(
      `Создано ${formatNum(txs.length)} — операции ждут отправки в Дзен-мани` +
        (toCreate.length > 0
          ? `. Заведено контрагентов: ${formatNum(toCreate.length)}`
          : ""),
      { tone: "ok" }
    );
  }

  async function undoLast() {
    if (!lastBatch) return;
    const cps = lastBatch.counterpartyIds ?? [];
    // «Отменить импорт» — само по себе отмена, переспрашивать её незачем. Если
    // нажали зря, плашка вернёт операции, контрагентов и сам импорт: в облако
    // они ещё не уехали, всё лежит в этих трёх хранилищах.
    const undo = await snapshotStores([
      [useDraftsStore, ["pendingTransactions"]],
      [useCounterpartyEditsStore, ["counterpartyEdits"]],
      [useImportBatchesStore, ["importBatches"]],
    ]);
    await clearMany(lastBatch.draftIds);
    if (cps.length > 0) await removeCounterparties(cps);
    await removeBatch(lastBatch.id);
    await refresh();
    toast(cps.length > 0
      ? "Импорт отменён — операции и заведённые контрагенты удалены"
      : "Импорт отменён — созданные операции удалены", {
      undo: async () => {
        await undo();
        await refresh();
      },
    });
  }

  /**
   * Есть ли такой контрагент в справочнике — для пометок в отчёте и редакторе.
   *
   * Смотрит и в облачный кэш, и в локально заведённое: контрагент, заведённый
   * пять минут назад в «Справочниках», для человека уже существует.
   */
  const payeeStatus = (name: string): "none" | "existing" | "new" => {
    const key = merchantKey(name);
    if (!key) return "none";
    const known = [...(pending?.context.cache.merchants ?? []), ...cpCreated];
    return known.some((m) => merchantKey(m.title) === key) ? "existing" : "new";
  };

  return (
    <DataSettingsDisclosure icon={FileSpreadsheet} title="Импорт из Excel"
      status={lastBatch ? lastBatch.fileName : token ? undefined : "Нужно подключение"}>
      {token && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={downloadTemplate}
            disabled={busy !== null}
            className="btn-ghost text-sm"
          >
            <Download className="w-4 h-4" />
            {busy === "template" ? "Собираю…" : "Скачать шаблон"}
          </button>
          <button type="button" className="btn-ghost text-sm" disabled={busy !== null} aria-busy={busy === "read"}
            onClick={() => fileInput.current?.click()}>
            {busy === "read" ? <Loader2 className="w-4 h-4 motion-safe:animate-spin" /> : <Upload className="w-4 h-4" />}
            {busy === "read" ? "Проверяю файл…" : "Загрузить заполненный шаблон"}
          </button>
          <input ref={fileInput}
            type="file"
            accept=".xlsx"
            className="hidden"
            disabled={busy !== null}
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Сброс значения: иначе повторный выбор ТОГО ЖЕ файла не
              // вызовет событие, и кнопка будет выглядеть сломанной.
              e.target.value = "";
              if (file) void handleFile(file);
            }}
          />
          {lastBatch && (
            <Tooltip content={`Из файла «${lastBatch.fileName}» — ${formatDate(lastBatch.importedAt)}`}>
              <button type="button" onClick={undoLast} className="btn text-sm text-muted hover:bg-panel hover:text-text">
                <Undo2 className="w-4 h-4" />
                Отменить импорт ({formatNum(lastBatch.draftIds.length)})
              </button>
            </Tooltip>
          )}
        </div>
      )}

      {!token && (
        <div className="text-xs text-muted">
          Для импорта нужны счета и категории из Дзен-мани.{" "}
          <Link to="/settings?tab=source&source=api#data-source" className="text-accent hover:underline">
            Подключить Дзен-мани
          </Link>
        </div>
      )}


      {pending && (
        <ImportXlsxModal
          fileName={pending.fileName}
          plan={pending.plan}
          seenBefore={pending.seenBefore}
          autoPush={pushMode === "auto"}
          accounts={pending.context.dicts.accounts}
          debtAccounts={pending.debtAccounts}
          payees={pending.context.dicts.payees}
          categories={pending.nodes}
          payeeStatus={payeeStatus}
          check={(row) =>
            rowToVerdict(row, pending.context.dicts, pending.context.cache, pending.context.stamp)
          }
          revise={async (rows) => (
            await checkImport({
              context: { ...pending.context, ...currentImportHistory() },
              source: { rows, fingerprint: pending.fingerprint },
            })
          ).plan
          }
          onCreate={createRows}
          onClose={() => setPending(null)}
        />
      )}
    </DataSettingsDisclosure>
  );
}

/** В фоновую проверку передаём только поля, участвующие в поиске дублей. */
function currentImportHistory() {
  const existing = useDataStore.getState().transactions.map(({ kind, brand, payee, amount, currency, account, date }) =>
    ({ kind, brand, payee, amount, currency, account, date })
  );
  return { existing, counterparties: useCounterpartyEditsStore.getState().created };
}

async function checkImport(request: ImportCheckRequest): Promise<Exclude<ImportCheckResponse, { error: string }>> {
  const worker = new ImportCheckWorker();
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<ImportCheckResponse>) => {
        if ("error" in data) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        reject(new Error(event.message || "Не удалось запустить проверку файла."));
      };
      worker.onmessageerror = () => reject(new Error("Не удалось получить результаты проверки файла."));
      worker.postMessage(request);
    });
  } finally {
    worker.terminate();
  }
}

