import type { ComponentProps } from "react";
import clsx from "clsx";
import { ArrowRightLeft, Combine } from "lucide-react";

export const selectionButton = "text-sm max-[540px]:text-xs max-[540px]:h-[38px] max-[540px]:px-2 max-[380px]:px-1";

type Action = Required<Pick<ComponentProps<"button">, "onClick" | "disabled" | "title">>;

/** Общие действия нижней панели и отдельной группы дублей. */
export function CounterpartySelectionActions({merge, transfer}: {merge: Action; transfer: Action}) {
  return (
    <>
      <button type="button" {...merge} className={clsx("btn-primary disabled:opacity-40", selectionButton)}>
        <Combine className="size-4 max-[540px]:hidden" /> Объединить
      </button>
      <button type="button" {...transfer} className={clsx("btn-ghost disabled:opacity-40", selectionButton)}>
        <ArrowRightLeft className="size-4 max-[540px]:hidden" />
        <span>Перенести<span className="max-sm:sr-only"> операции</span></span>
      </button>
    </>
  );
}
