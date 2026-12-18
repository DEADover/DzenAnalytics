import { useEffect, useState } from "react";
import { loadJSON, updateJSON, updateMetaTogether } from "../lib/db";
import { onForeignWrite, EVERYTHING_KEY } from "../lib/tabChannel";
import { getZenCache } from "../lib/zenCacheMemo";
import { zenExclusive } from "../lib/zenLock";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import { EDIT_STORE_KEYS, useEditsStore, type EditsSnapshot } from "../store/useEditsStore";
import { useDraftsStore } from "../store/useDraftsStore";
import { useDataStore } from "../store/useDataStore";
import { noticeError } from "../lib/noticeText";
import { toast } from "../store/useToastStore";
import { hasUnsavedAliases, appendEvent, emptyLog, saveAliases, undoEvent, type DirectoryEvent, type DirectoryLog,
  type DirectoryQueue } from "../lib/counterpartyHistory";
import { recordSeen, type Seen } from "../lib/counterpartyDetails";
import type { ZenCache } from "../lib/zenmoneyCache";
import type { ZenTransaction } from "../lib/zenmoney";

const LOG = "counterpartyHistory";
const SEEN = "counterpartySeen";
export function useDirectoryHistory(cache:ZenCache|null|undefined) {
  const [log,setLog] = useState(emptyLog);
  const [seen,setSeen] = useState<Seen>({});
  const created = useCounterpartyEditsStore(s => s.created);
  const merchants = cache?.merchants;
  useEffect(() => {
    if (!merchants) return;
    let active = true;
    let next: Seen;
    void updateJSON<Seen>(SEEN, prev => {
      next = recordSeen(prev, merchants.map(m => m.id), created.map(m => m.id), Date.now());
      return next;
    }).then(() => { if (active) setSeen(next); }).catch(() => {
      if (active) toast("Не удалось обновить даты добавления контрагентов.", {tone:"err"});
    });
    return () => {active = false;};
  },[merchants,created]);
  useEffect(() => {
    let active = true;
    function read() {
      void loadJSON<DirectoryLog>(LOG).then(value => {
        if (active) setLog(value ?? emptyLog);
      }).catch(() => toast("Не загрузились группы правок и сохранённые соответствия.",{tone:"err"}));
    }
    read();
    const off = onForeignWrite(keys => {if (keys.includes(LOG) || keys.includes(EVERYTHING_KEY)) read();});
    return () => {active = false; off();};
  },[]);

  async function update(fn:(s:DirectoryLog)=>DirectoryLog) {
    let result = emptyLog;
    await updateJSON<DirectoryLog>(LOG, prev => {
      result = fn(prev ?? emptyLog);
      return result;
    });
    setLog(result);
  }
  async function record(input:Omit<DirectoryEvent,"id"|"at">, message?: string) {
    const event = {...input,id:crypto.randomUUID(),at:Date.now()};
    try {
      await update(s => appendEvent(s,event));
      if (!message) return;
      toast(message, hasUnsavedAliases(log, event) ? {
        detail: "Запомнить соответствия для будущих подсказок?",
        duration: 10000,
        action: {label: "Запомнить", run: () => void remember(event.id)},
      } : undefined);
    } catch {
      toast("Правки сохранены. Групповая отмена недоступна.", { tone: "err" });
    }
  }
  async function remember(id:string) {
    try {
      await update(s => {
        const event = s.events.find(e => e.id === id && !e.cancelled && !e.superseded);
        if (!event) throw new Error();
        return saveAliases(s,event);
      });
      toast("Соответствия сохранены только в этом профиле.");
    } catch {toast("Не удалось сохранить соответствия.",{tone:"err"});}
  }
  async function undo(id:string) {
    try {
      await zenExclusive(async () => {
        const current = await getZenCache();
        if (!current || current !== cache) throw new Error("Справочник изменился. Проверьте правки перед отменой.");
        let next = emptyLog;
        await updateMetaTogether([LOG,"counterpartyEdits",...EDIT_STORE_KEYS,"pendingTransactions"],values => {
          const [data,queue,edits,origins,bases,drafts] = values as [DirectoryLog,DirectoryQueue,
            EditsSnapshot["edits"],EditsSnapshot["origins"],EditsSnapshot["bases"],Record<string,ZenTransaction>];
          const event = data.events.find(e => e.id === id);
          if (!event) throw new Error("Группа правок недоступна. Проверьте очередь.");
          const q = queue ?? {created:[],renames:{},deleted:[],merges:{},cleanup:{}};
          const meta = {edits:edits ?? {},origins:origins ?? {},bases:bases ?? {}};
          const local = {queue:q,edits:meta.edits as ReturnType<typeof useEditsStore.getState>["edits"],drafts:drafts ?? {}};
          undoEvent(event,current,local,meta);
          event.cancelled = true;
          next = {...data,saved:data.saved.filter(s => s.event !== id)};
          return [next,q,meta.edits,meta.origins,meta.bases,local.drafts];
        });
        setLog(next);
        await Promise.all([useCounterpartyEditsStore.getState().hydrate(),useEditsStore.getState().hydrate(),
          useDraftsStore.getState().hydrate()]);
        await useDataStore.getState().refresh();
        toast("Все правки в группе отменены.");
      });
    } catch (error) {
      toast(noticeError(error, "Не удалось отменить группу правок. Проверьте очередь."),{tone:"err"});
    }
  }
  const forget = (from:string) => update(s => ({...s,saved:s.saved.filter(a => a.from !== from)}))
    .catch(() => toast("Не удалось удалить соответствие.",{tone:"err"}));
  return {log,seen,record,remember,forget,undo};
}
