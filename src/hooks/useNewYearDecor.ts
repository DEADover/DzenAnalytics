import { useEffect, useState } from "react";
import { useDisplayStore } from "../store/useDisplayStore";

export function isNewYearSeason(date: Date): boolean {
  const month = date.getMonth();
  return (month === 11 && date.getDate() >= 15) || (month === 0 && date.getDate() <= 14);
}

export function useNewYearDecor(): boolean {
  const enabled = useDisplayStore(s => s.loaded && s.newYearDecor);
  const [season, setSeason] = useState(() => isNewYearSeason(new Date()));

  useEffect(() => {
    if (!enabled) return;
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = new Date();
      setSeason(isNewYearSeason(now));
      // При смене часового пояса открытая вкладка может не получить события.
      // Сверяем часы раз в минуту, а при близкой полуночи — ровно в полночь.
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(refresh, Math.min(60_000, midnight.getTime() - now.getTime()));
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled]);

  return enabled && season;
}
