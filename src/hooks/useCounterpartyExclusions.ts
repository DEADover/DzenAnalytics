import { useEffect, useState } from "react";
import { loadJSON, updateJSON } from "../lib/db";
import { EVERYTHING_KEY, onForeignWrite } from "../lib/tabChannel";
import { parseCounterpartyPairs, type CounterpartyPair } from "../lib/counterpartyMatches";
import { toast } from "../store/useToastStore";
import { formatNum } from "../lib/format";
import { pluralRu } from "../lib/plural";

const KEY = "counterpartyExclusions";

export async function readCounterpartyExclusions() {
  return parseCounterpartyPairs(await loadJSON(KEY));
}

// Отметки принадлежат профилю панели. Они не попадают в очередь правок Дзен-мани.
export function useCounterpartyExclusions() {
  const [pairs, setPairs] = useState<CounterpartyPair[] | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    function refresh() {
      void readCounterpartyExclusions().then(data => {
        if (active) setPairs(data);
      }).catch(() => {
        if (!active) return;
        setPairs(null);
        toast("Исключения не загрузились. Поиск дублей приостановлен.", { tone: "err" });
      });
    }
    refresh();
    const unsubscribe = onForeignWrite(keys => {
      if (keys.includes(KEY) || keys.includes(EVERYTHING_KEY)) refresh();
    });
    return () => { active = false; unsubscribe(); };
  }, []);

  async function mark(targets: CounterpartyPair[], different: boolean) {
    const changes = parseCounterpartyPairs(targets);
    if (!changes.length) return;
    setSaving(true);
    try {
      const keys = new Set(changes.map(pair => JSON.stringify(pair)));
      let next: CounterpartyPair[] = [];
      let removed = 0;
      await updateJSON<CounterpartyPair[]>(KEY, raw => {
        const current = parseCounterpartyPairs(raw);
        next = current.filter(pair => !keys.has(JSON.stringify(pair)));
        removed = current.length - next.length;
        if (different) next = [...changes, ...next];
        return next;
      });
      setPairs(next);
      if (different) toast("Больше не предложим их объединить. Вернуть пару можно в «Исключениях».");
      else if (!removed) toast("Этих пар уже нет в исключениях.");
      else if (removed === 1) toast("Пара удалена из исключений.");
      else toast(`Из исключений убрали ${formatNum(removed)} ${pluralRu(removed, ["пару", "пары", "пар"])}.`);
    } catch {
      toast("Не удалось сохранить исключения. Попробуйте ещё раз.", { tone: "err" });
    } finally {
      setSaving(false);
    }
  }
  return { pairs, saving, mark };
}
