import { useMemo, useState } from "react";
import { Bookmark, Undo2, X } from "lucide-react";
import { aliasKey, hasUnsavedAliases, directoryIndex, directoryStatus, type DirectoryEvent, type DirectoryLog } from "../lib/counterpartyHistory";
import { transferMatcher } from "../lib/counterpartyMatches";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import { useEditsStore } from "../store/useEditsStore";
import { useDraftsStore } from "../store/useDraftsStore";
import { useZenmoneyStore } from "../store/useZenmoneyStore";
import { formatNum } from "../lib/format";
import { pluralOps } from "../lib/plural";
import { confirm } from "../store/useConfirmStore";
import type { ZenCache } from "../lib/zenmoneyCache";
import { DataSettingsDisclosure } from "./DataSettingsDisclosure";

export function SavedMatches({saved, query, titles, forget}: {
  saved: DirectoryLog["saved"]; query: string; titles: Map<string,string>; forget: (from:string) => void;
}) {
  const match = transferMatcher(query);
  const aliases = saved.filter(s => match(s.from) || match(titles.get(s.target) ?? s.to));
  if (!aliases.length) return null;
  return <DataSettingsDisclosure icon={Bookmark} title="Сохранённые соответствия" status={formatNum(aliases.length)}>
    <p className="text-xs text-muted">По этим названиям из выписок мы подсказываем контрагентов. Если убрать подсказку, операции не изменятся.</p>
    <div className="divide-y divide-border max-h-64 overflow-auto text-sm">
      {aliases.map(a => <div key={a.from} className="flex items-center justify-between gap-3 py-1">
        <span className="min-w-0 break-words">{a.from} → {titles.get(a.target) ?? a.to + " (недоступен)"}</span>
        <button className="btn-icon" title="Удалить сохранённую подсказку. Операции останутся без изменений." aria-label={"Забыть " + a.from} onClick={() => forget(a.from)}>
          <X className="size-4"/>
        </button>
      </div>)}
    </div>
  </DataSettingsDisclosure>;
}

export function PendingGroups({log, cache, query, remember, undo}: {
  log: DirectoryLog; cache: ZenCache; query: string;
  remember: (id:string) => void; undo: (id:string) => Promise<void>;
}) {
  const [busy,setBusy] = useState(false);
  const index = useMemo(() => directoryIndex(cache),[cache]);
  const queue = useCounterpartyEditsStore();
  const edits = useEditsStore(s => s.edits);
  const drafts = useDraftsStore(s => s.drafts);
  const pushing = useZenmoneyStore(s => s.pushStatus === "syncing");
  const pending = useMemo(() => log.events.filter(e => !e.rename &&
    directoryStatus(e, {queue, edits, drafts}, index) === "В очереди"), [log.events, queue, edits, drafts, index]);
  const match = transferMatcher(query);
  const events = pending.filter(e => !query.trim() || e.links.some(l => match(l.to)) ||
    e.removed.some(r => match(r.title)) || e.additions.some(r => match(r.title)));
  if (!events.length) return null;

  async function rollback(e: DirectoryEvent, creation: boolean) {
    setBusy(true);
    try {
      if (await confirm({
        title: creation ? "Отменить создание контрагента?" : "Отменить группу изменений?",
        message: creation ? "Запись «" + e.additions[0].title + "» исчезнет из справочника."
          : e.label + "\n\nИз очереди будут удалены только правки этой группы. Остальные изменения сохранятся.",
        confirmLabel: creation ? "Отменить создание" : "Отменить группу",
        tone: "warning",
      })) await undo(e.id);
    } finally {setBusy(false);}
  }
  return <section className="rounded-lg border border-border divide-y divide-border text-sm" aria-label="Группы изменений">
    {events.map(e => {
      const creation = e.additions.length === 1 && !e.links.length && !e.removed.length;
      const names = e.links.map(l => l.from + " → " + l.to);
      if (!names.length) names.push(...e.removed.map(r => r.title));
      const hasAliases = e.links.some(l => aliasKey(l.from) !== aliasKey(l.to));
      const canSave = hasAliases && hasUnsavedAliases(log, e);
      return <div key={e.id} className="flex flex-wrap gap-3 p-3 items-center">
        <div className="min-w-0 flex-1 basis-64 space-y-1">
          <div className="font-medium break-words">{e.label}</div>
          {names.length > 0 && <div className="text-xs text-muted break-words max-h-32 overflow-auto">
            {names.map((name,i) => <div key={i}>{name}</div>)}
          </div>}
          {e.count > 0 && <div className="text-xs text-muted">{formatNum(e.count)} {pluralOps(e.count)}</div>}
        </div>
        {hasAliases && <button className="btn-ghost text-xs min-w-32 disabled:text-muted"
          title={canSave ? "Запомнить соответствия для будущих подсказок" : "Соответствия уже сохранены в этом профиле"}
          disabled={!canSave} onClick={() => remember(e.id)}>
          <Bookmark className="size-4"/> {canSave ? "Запомнить" : "Сохранено"}
        </button>}
        <button className="btn-ghost text-xs disabled:opacity-50" disabled={busy || pushing}
          onClick={() => rollback(e, creation)}>
          <Undo2 className="size-4"/> {creation ? "Отменить создание" : "Отменить группу"}
        </button>
      </div>;
    })}
  </section>;
}
