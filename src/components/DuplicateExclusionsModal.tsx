import { DataTable } from "./DataTable";
import { useMemo, useState } from "react";
import { ShieldOff, X, Trash2 } from "lucide-react";
import { useDuplicateExclusionsStore } from "../store/useDuplicateExclusionsStore";
import { toast } from "../store/useToastStore";
import { formatDate, formatMoney } from "../lib/format";
import { kindLabel } from "../lib/txKindStyle";
import { Modal, ModalBody, ModalHeader } from "./Modal";
import { SectionEmpty } from "./SectionEmpty";
import { SearchInput } from "./SearchInput";
import { queryMatcher } from "../lib/keyboardLayout";

/**
 * Manage the «не дубликаты» exclusion rules. A modal (not an inline list) so a
 * long list scrolls on its own and stays searchable. Mirrors the app's modal
 * shell (portal + solid scrim, Esc / backdrop close).
 */
export function DuplicateExclusionsModal({ onClose }: { onClose: () => void }) {
  const rules = useDuplicateExclusionsStore((s) => s.rules);
  const remove = useDuplicateExclusionsStore((s) => s.remove);
  const clearAll = useDuplicateExclusionsStore((s) => s.clearAll);
  const [search, setSearch] = useState("");

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    const arr = Object.values(rules).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    if (!q) return arr;
    const match = queryMatcher(q);
    return arr.filter(
      (r) =>
        match(r.payee || "без получателя") ||
        match(r.category || "") ||
        String(Math.round(r.amount)).includes(q)
    );
  }, [rules, search]);

  const total = Object.keys(rules).length;

  // Без вопроса: все правила «Не дубликаты» вернёт «Отменить» на плашке.
  async function handleClearAll() {
    const before = useDuplicateExclusionsStore.getState().rules;
    await clearAll();
    toast(`Удалены все правила «Не дубликаты»: ${total}`, {
      undo: () => useDuplicateExclusionsStore.getState().replaceAll(before),
    });
    // Список пуст — окно закрываем: плашка с «Отменить» живёт под окнами.
    onClose();
  }

  return (
    <Modal onClose={onClose} width="3xl">
      <ModalHeader
        icon={ShieldOff}
        tone="muted"
        title="Не дубликаты"
        subtitle={`Всего: ${total}`}
      />

      <div className="px-5 py-3 border-b border-border shrink-0 flex items-center gap-3">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Поиск по получателю или сумме"
          autoFocus
          className="flex-1"
        />
        {total > 0 && (
          <button onClick={handleClearAll} className="btn-ghost text-xs text-expense whitespace-nowrap">
            <Trash2 className="w-3.5 h-3.5" />
            Очистить все
          </button>
        )}
      </div>

      <ModalBody scroll list gap={0}>
        {total === 0 ? (
          <SectionEmpty variant="inline">
            Пока нет правил. Отметьте группу «Не дубликаты» на странице — правило
            появится здесь.
          </SectionEmpty>
        ) : list.length === 0 ? (
          <SectionEmpty variant="inline">
            По запросу ничего не найдено.
          </SectionEmpty>
        ) : (
          <DataTable<(typeof list)[number]>
            rowActions={(r) => [{ label: "Удалить правило", icon: X, danger: true, run: () => void remove(r.signature) }]}
            bare
            exportable={false}
            data={list}
            rowKey={(r) => r.signature}
            defaultSortKey="created"
            defaultSortDir="desc"
            columns={[
              {
                key: "payee",
                type: "text",
                // Свободное место — имени: остальные колонки по содержимому.
                // Прежде таблица была с жёсткими ширинами в окне 2xl, и на
                // имя оставалось около ста пикселей — «Московский ме…».
                width: "100%",
                label: "Получатель",
                sortValue: (r) => r.payee || "",
                render: (r) => r.payee || "Без получателя",
              },
              {
                key: "kind",
                type: "text",
                muted: true,
                label: "Тип",
                sortValue: (r) => kindLabel(r.kind),
                render: (r) => capitalizeFirst(kindLabel(r.kind)),
              },
              {
                key: "category",
                type: "text",
                muted: true,
                label: "Категория",
                sortValue: (r) => r.category || "",
                render: (r) => r.category || "—",
              },
              {
                key: "amount",
                type: "money",
                label: "Сумма",
                sortValue: (r) => r.amount,
                render: (r) => formatMoney(r.amount, r.currency),
              },
              {
                key: "created",
                type: "date",
                muted: true,
                label: "Отмечено",
                headerTitle: "Когда группу отметили «Не дубликаты»",
                sortValue: (r) => r.createdAt,
                render: (r) => formatDate(r.createdAt, "full"),
              },
              {
                key: "actions",
                type: "actions",
                width: "6rem",
                label: "Действия",
                render: (r) => (
                  <button
                    onClick={() => remove(r.signature)}
                    className="btn-icon-danger"
                    title="Удалить правило — снова проверять эту группу"
                    aria-label="Удалить правило"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ),
              },
            ]}
          />
        )}
      </ModalBody>
    </Modal>
  );
}

/** «расход» → «Расход»: вид операции стоит в ячейке самостоятельной подписью. */
function capitalizeFirst(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}
