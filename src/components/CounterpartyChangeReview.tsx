import { ListFilter, UserCheck, UserPlus } from "lucide-react";
import { useLazyList } from "../hooks/useLazyList";
import { formatNum } from "../lib/format";
import { pluralOps, pluralRu } from "../lib/plural";

type Source = { id: string; title: string; count: number; plans?: number };
export type MergeGroup = Source & { isNew: boolean; sources: Source[] };

function operations(count: number) {
  return `${formatNum(count)} ${pluralOps(count)}`;
}

function MergeTable({ group }: { group: MergeGroup }) {
  const TargetIcon = group.isNew ? UserPlus : UserCheck;
  return (
    <div className="rounded-xl border border-border overflow-hidden">
      <div className="flex items-center justify-between gap-3 bg-accent/10 px-3 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <TargetIcon aria-hidden className="size-5 shrink-0 text-accent max-sm:hidden" />
          <div className="min-w-0">
            <div className="text-xs text-muted">{group.isNew ? "Создадим" : "Останется"}</div>
            <div className="font-semibold">{group.title}</div>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-xs text-muted">Итого</div>
          <div className="font-semibold tabular-nums">{operations(group.count)}</div>
        </div>
      </div>
      <table aria-label={`Перенос в «${group.title}»`} className="w-full text-left border-t border-border">
        <thead className="text-xs text-muted">
          <tr>
            <th className="px-3 pt-2.5 pb-1 font-normal">Удалим из справочника</th>
            <th className="px-3 pt-2.5 pb-1 font-normal text-right">Перенесём</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {group.sources.map(source => (
            <tr key={source.id}>
              <td className="px-3 py-2">{source.title}</td>
              <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{operations(source.count)}
                {!!source.plans && <div className="text-xs text-accent">{formatNum(source.plans)} {pluralRu(source.plans, ["план", "плана", "планов"])}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DeletionTitle({ count }: { count: number }) {
  return count === 1 ? "Удалить контрагента?"
    : `Удалить ${formatNum(count)} ${pluralRu(count, ["запись", "записи", "записей"])}?`;
}

export function DeletionTable({ rows }: { rows: Source[] }) {
  const { visible, hasMore, attachSentinel } = useLazyList(rows, 50, String(rows.length));
  const showCounts = rows.some(row => row.count > 0);
  return (
    <div className="max-h-[min(14rem,30dvh)] overflow-y-auto overscroll-contain rounded-xl border border-border">
      <table aria-label="Контрагенты к удалению" className="w-full text-left text-sm">
        {showCounts && (
          <thead className="sticky top-0 bg-panel2 text-xs text-muted">
            <tr>
              <th className="px-3 py-2.5 font-medium">Удалим из справочника</th>
              <th className="px-3 py-2.5 text-right font-medium">Операций</th>
            </tr>
          </thead>
        )}
        <tbody className="divide-y divide-border">
          {visible.map(row => (
            <tr key={row.id}>
              <td className="px-3 py-2.5 font-medium [overflow-wrap:anywhere]">{row.title}</td>
              {showCounts && <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">{formatNum(row.count)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {hasMore && <div ref={attachSentinel} className="h-px" />}
    </div>
  );
}

interface ReviewProps {
  groups: MergeGroup[];
  bulk?: "exact" | "similar";
  removed: number;
  moved: number;
  plans: number;
  affected: Source[];
  ruleCount: number;
}

export function CounterpartyChangeReview({ groups, bulk, removed, moved, plans, affected, ruleCount }: ReviewProps) {
  return (
    <div className="space-y-3">
      {!groups.length && <DeletionTable rows={affected} />}
      {bulk === "similar" && <p className="text-muted">
        Проверьте, что записи в каждой группе относятся к одному контрагенту.
      </p>}
      {bulk === "exact" && <p className="text-muted">
        В каждой группе оставим запись с наибольшим числом операций. Пропустим похожие названия и группы без операций и планов.
      </p>}
      {groups.length > 0 && (bulk || removed > 1) && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 font-medium tabular-nums">
          {bulk && <span>{formatNum(groups.length)} {pluralRu(groups.length, ["группа", "группы", "групп"])}</span>}
          <span>Удалим {formatNum(removed)} {pluralRu(removed, ["запись", "записи", "записей"])}</span>
          <span>Перенесём {formatNum(moved)} {pluralRu(moved, ["операцию", "операции", "операций"])}</span>
        </div>
      )}
      {plans > 0 && <p className="text-sm">
        Перенесём <strong>{formatNum(plans)} {pluralRu(plans, ["план", "плана", "планов"])}</strong>.
        Изменим только связанные правила и открытые даты. Перед удалением проверим результат в Дзен-мани.
      </p>}
      {groups.map(group => <MergeTable key={group.id} group={group} />)}
      {ruleCount > 0 && (
        <div className="space-y-2 bg-warn/10 rounded-xl p-3 text-xs leading-relaxed">
          <div className="flex gap-2">
            <ListFilter aria-hidden className="size-4 mt-0.5 shrink-0 text-warn" />
            <p><strong className="font-semibold">Связанных правил: {formatNum(ruleCount)}.</strong> Проверьте условия и действия. В них могут остаться прежние названия.</p>
          </div>
        </div>
      )}
    </div>
  );
}
