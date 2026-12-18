import { useEffect, useState } from "react";
import { loadJSON, updateJSON } from "../lib/db";
import { EVERYTHING_KEY, onForeignWrite } from "../lib/tabChannel";
import { parseCounterpartyPairs, type CounterpartyPair } from "../lib/counterpartyMatches";
import { toast } from "../store/useToastStore";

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

  async function mark(a: string, b: string, different: boolean) {
    setSaving(true);
    try {
      const pair: CounterpartyPair = a < b ? [a, b] : [b, a];
      let next: CounterpartyPair[] = [];
      await updateJSON<CounterpartyPair[]>(KEY, raw => {
        next = parseCounterpartyPairs(raw).filter(([x, y]) => x !== pair[0] || y !== pair[1]);
        if (different) next.unshift(pair);
        return next;
      });
      setPairs(next);
      toast(different ? "Больше не предложим их объединить. Вернуть пару можно в «Исключениях»." : "Пара удалена из исключений.");
    } catch {
      toast("Не удалось сохранить исключения. Попробуйте ещё раз.", { tone: "err" });
    } finally {
      setSaving(false);
    }
  }
  return { pairs, saving, mark };
}
