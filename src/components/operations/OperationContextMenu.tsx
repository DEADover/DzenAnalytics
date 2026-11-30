import { Copy, Eye, Pencil, Repeat, Scissors, Trash2, type LucideIcon } from "lucide-react";
import type { OperationContextTarget } from "../../hooks/useOperationContextMenu";
import type { Transaction } from "../../types";
import { RowActionPopup } from "../TableRowMenu";

type Action = (transaction: Transaction) => void;

export function OperationContextMenu({
  target, onClose, onEdit, onCopy, onSplit, onRecurring, onMarkSeen, onDelete,
}: {
  target: OperationContextTarget;
  onClose: () => void;
  onEdit: Action;
  onCopy?: Action;
  onSplit?: Action;
  onRecurring?: Action;
  onMarkSeen: Action;
  onDelete: Action;
}) {
  const { transaction } = target;
  const actions: [label: string, Icon: LucideIcon, action: Action | undefined][] = [
    ["Изменить", Pencil, onEdit],
    ["Копировать", Copy, onCopy],
    ["Разделить", Scissors, onSplit],
    ["Сделать регулярной", Repeat, onRecurring],
    ["Отметить просмотренной", Eye, transaction.unseen ? onMarkSeen : undefined],
    ["Удалить", Trash2, onDelete],
  ];

  return (
    <RowActionPopup
      target={target} label="Действия с операцией" onClose={onClose}
      actions={actions.flatMap(([label, icon, action]) => action ? [{
        label, icon, run: () => action(transaction), danger: action === onDelete,
      }] : [])}
    />
  );
}
