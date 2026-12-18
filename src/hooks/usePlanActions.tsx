import { useEffect, useRef, useState, type MouseEvent } from "react";
import { CalendarCheck, CalendarX, Link2, Pencil, Trash2 } from "lucide-react";
import { formatPlanDate as formatShort, planTitle, plannedAsTransaction, type PlannedOp } from "../lib/plannedOps";
import { usePlannedDeletionsStore } from "../store/usePlannedDeletionsStore";
import { toast } from "../store/useToastStore";
import { EditTransactionModal } from "../components/EditTransactionModal";
import { MenuItem } from "../components/MenuItem";
import { Popover } from "../components/Popover";
import { PlanLinkModal } from "../components/operations/PlanLinkModal";
import { PlanEditModal } from "../components/operations/PlanEditModal";
import { navigateMenu } from "../lib/menuNavigation";
import { operationMenuPoint } from "./useOperationContextMenu";

type PlanMenu = { op: PlannedOp; anchor: HTMLElement; point?: NonNullable<ReturnType<typeof operationMenuPoint>> };

/**
 * Меню запланированной операции и его окна: «Сохранить как факт», «Связать план
 * с фактом», «Изменить», удаление.
 *
 * Одно на всё приложение: им пользуются и строки ленты, и виджет на главной.
 * `overlay` ставится в разметку один раз — там живут меню и окна.
 */
export function usePlanActions() {
  const [menu, setMenu] = useState<PlanMenu | null>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [fact, setFact] = useState<PlannedOp | null>(null);
  const [link, setLink] = useState<PlannedOp | null>(null);
  const [edit, setEdit] = useState<PlannedOp | null>(null);

  // Удаление плана сначала встаёт в очередь на отправку, поэтому окно-вопрос
  // не нужно: «Отменить» на плашке снимает его из очереди (или возвращает
  // прежний выбор, если план там уже стоял).
  async function queueDeletion(p: PlannedOp, wholePlan: boolean, text: string) {
    const store = usePlannedDeletionsStore.getState();
    const before = store.deletions[p.id];
    await store.remove({ id: p.id, wholePlan, date: p.date, title: planTitle(p) });
    toast(text, {
      undo: async () => {
        const cur = usePlannedDeletionsStore.getState();
        if (before) await cur.remove(before);
        else await cur.restore(p.id);
      },
    });
  }

  async function removeDate(p: PlannedOp) {
    const oneOff = p.repeating === false;
    await queueDeletion(p, oneOff, oneOff ? "План удалён" : `План на ${formatShort(p.date)} удалён`);
  }

  async function removeChain(p: PlannedOp) {
    await queueDeletion(p, true, "Удалены все повторения плана");
  }

  const point = menu?.point;
  const anchorRef = { current: menu?.anchor ?? null };
  const m = menu?.op;
  const role = point ? "menuitem" : undefined;
  useEffect(() => {
    if (!point) return;
    const frame = requestAnimationFrame(() => actionsRef.current?.querySelector("button")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [point]);

  function closeMenu() {
    if (point && actionsRef.current?.contains(document.activeElement)) {
      point.previousFocus?.focus({ preventScroll: true });
    }
    setMenu(null);
  }

  const overlay = (
    <>
      <Popover
        open={!!menu}
        anchorRef={anchorRef}
        anchorPoint={point}
        onClose={closeMenu}
        align={point ? "left" : "right"}
        nonModal={!!point}
        className="card p-1 w-max text-[13px] [&_button]:py-1"
      >
        {m && (
          <div
            ref={actionsRef}
            role={point ? "menu" : undefined}
            aria-label={point ? "Действия с запланированной операцией" : undefined}
            onKeyDown={point ? (event) => navigateMenu(event, closeMenu) : undefined}
          >
            <MenuItem
              icon={CalendarCheck}
              role={role}
              onClick={() => {
                closeMenu();
                setFact(m);
              }}
            >
              Сохранить как факт
            </MenuItem>
            <MenuItem
              icon={Link2}
              role={role}
              onClick={() => {
                closeMenu();
                setLink(m);
              }}
            >
              Связать план с фактом
            </MenuItem>
            <MenuItem
              icon={Pencil}
              role={role}
              onClick={() => {
                closeMenu();
                setEdit(m);
              }}
            >
              Изменить
            </MenuItem>
            <hr className="border-t border-border my-1" />
            <MenuItem
              icon={m.repeating === false ? Trash2 : CalendarX}
              role={role}
              danger
              onClick={() => {
                closeMenu();
                void removeDate(m);
              }}
            >
              {m.repeating === false ? "Удалить план" : `Удалить план на ${formatShort(m.date)}`}
            </MenuItem>
            {m.repeating !== false && (
              <MenuItem
                icon={Trash2}
                role={role}
                danger
                onClick={() => {
                  closeMenu();
                  void removeChain(m);
                }}
              >
                Удалить всю цепочку
              </MenuItem>
            )}
          </div>
        )}
      </Popover>

      {fact && (
        <EditTransactionModal
          key={`fact-${fact.id}`}
          template={plannedAsTransaction(fact)}
          planMarker={{ id: fact.id, date: fact.date, title: planTitle(fact) }}
          onClose={() => setFact(null)}
        />
      )}
      {link && <PlanLinkModal plan={link} title={planTitle(link)} onClose={() => setLink(null)} />}
      {edit && <PlanEditModal plan={edit} title={planTitle(edit)} onClose={() => setEdit(null)} />}
    </>
  );

  return {
    openMenu: (op: PlannedOp, anchor: HTMLElement) => setMenu({ op, anchor }),
    openContextMenu: (op: PlannedOp, event: MouseEvent<HTMLElement>) => {
      const point = operationMenuPoint(event);
      if (point) setMenu({ op, anchor: event.currentTarget, point });
    },
    /** План, у которого сейчас открыто меню: его строка подсвечена. */
    menuOpId: menu?.op.id ?? null,
    overlay,
  };
}
