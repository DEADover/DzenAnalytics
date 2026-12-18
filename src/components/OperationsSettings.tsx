import { useSearchParams } from "react-router-dom";
import { Tags, Users, ArrowLeftRight } from "lucide-react";
import { CategoryManager } from "./CategoryManager";
import { CounterpartyManager } from "./CounterpartyManager";
import { SettingsSectionHeader } from "./SettingsSectionHeader";
import { useDictionaryCounts } from "../hooks/useDictionaries";
import { Segmented } from "./Segmented";
import { useMountAfter } from "../hooks/useMountAfter";

type SubTab = "categories" | "counterparties";

/**
 * «Справочники» settings section — the dictionaries behind operations:
 * категории and контрагенты, each on its own sub-tab.
 *
 * Laid out as ONE card with an icon + title + description header, exactly like
 * every other Settings tab («Источник данных», «Формат сумм», …); the sub-tabs
 * and the active manager live inside it. The managers therefore render bare
 * content (no card of their own) — nesting cards would break that rhythm.
 */
export function OperationsSettings() {
  const [params, setParams] = useSearchParams();
  const sub: SubTab = params.get("dictionary") === "counterparties" ? "counterparties" : "categories";
  const counts = useDictionaryCounts();
  // Справочник — сотни строк: вставляем его, когда доиграло переключение
  // вкладки, иначе её подсветка застревала на полпути (см. useMountAfter).
  const ready = useMountAfter(sub);

  const tabs: { id: SubTab; label: string; icon: typeof Tags; count: number | null }[] =
    [
      { id: "categories", label: "Категории", icon: Tags, count: counts.categories },
      {
        id: "counterparties",
        label: "Контрагенты",
        icon: Users,
        count: counts.counterparties,
      },
    ];

  return (
    <div className="card-tray card-pad">
      <SettingsSectionHeader
        icon={ArrowLeftRight}
        title={
          <>
            Работа со справочниками
            <span className="block text-xs text-muted font-normal mt-1">
              Здесь можно добавлять и редактировать категории и контрагентов.
            </span>
          </>
        }
        right={
          <Segmented
            tabs
            size="sm"
            label="Разделы справочников"
            className="max-[380px]:[&_svg]:hidden max-[380px]:[&_.seg-item]:px-1.5 max-[380px]:[&_.seg-item]:gap-1"
            value={sub}
            onChange={(next) => {
              const updated = new URLSearchParams(params);
              updated.set("dictionary", next);
              setParams(updated, { replace: true });
            }}
            options={tabs.map((t) => ({
              value: t.id,
              label: t.label,
              icon: t.icon,
              count: t.count ?? undefined,
            }))}
          />
        }
        className="mb-4"
      />

      {/* Пока список не вставлен — пустое место его высоты, чтобы карточка
          не схлопывалась и не прыгала; список проявляется мягко. */}
      {!ready ? (
        <div className="min-h-[60vh]" aria-busy="true" />
      ) : (
        <div className="animate-fade">
          {sub === "categories" && <CategoryManager />}
          {sub === "counterparties" && <CounterpartyManager />}
        </div>
      )}
    </div>
  );
}
