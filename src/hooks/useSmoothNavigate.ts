import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { withViewTransition } from "../lib/viewTransition";
import { lazyPageFor } from "../lazyPages";

/**
 * Перейти в раздел плавно: старый экран гаснет, новый проявляется
 * (`withViewTransition`), и новый раздел открывается с начала страницы.
 *
 * `after` выполняется в том же кадре, что и переход, — туда кладут закрытие
 * панели или меню, из которых перешли: тогда они тают вместе со старым экраном.
 */
export function useSmoothNavigate() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return useCallback(
    (to: string, after?: () => void) => {
      const update = () => {
        if (to !== pathname) {
          navigate(to);
          // Без этого новый раздел открывался на той же высоте, до которой
          // пролистали прежний, — и часто где-то в середине.
          window.scrollTo(0, 0);
        }
        after?.();
      };
      // У ещё не загруженного раздела смена адреса запускает загрузку.
      // Ожидание и ошибки показывает сам раздел.
      const page = to !== pathname ? lazyPageFor(to) : undefined;
      if (page && !page.loaded()) update();
      else withViewTransition(update);
    },
    [navigate, pathname]
  );
}
