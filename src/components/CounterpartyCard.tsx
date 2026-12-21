import { CounterpartyPlanLink } from "./CounterpartyPlans";
import { List, Pencil, Store } from "lucide-react";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { MainCategory } from "./CounterpartyColumns";
import { directoryStats, directoryTransactions, relatedRules, type DirectoryFilter } from "../lib/counterpartyDetails";
import { describeRule, type CategoryRuleV2 } from "../lib/ruleEngine";
import type { MatchGroup, MatchRow } from "../lib/counterpartyMatches";
import { formatDate, formatMoney, formatNum } from "../lib/format";
import { pluralOps } from "../lib/plural";
import { useDataStore } from "../store/useDataStore";
import type { Transaction } from "../types";

export function CounterpartyCard({row, transactions, matches, rules, planned, onClose, onRename, onOpen, onCompare}: {
  row: MatchRow; transactions: ReadonlyMap<string, Transaction>; matches: MatchGroup<MatchRow>[];
  rules: CategoryRuleV2[]; planned: boolean; onClose: () => void; onRename?: () => void;
  onOpen: (target: MatchRow, filter?: DirectoryFilter) => void; onCompare: (id:string) => void;
}) {
  const base = useDataStore(s => s.rates.base);
  const stats = directoryStats(directoryTransactions(row.txIds, transactions));
  const links = relatedRules([row.title],rules);
  const similar = new Map(matches.filter(g => g.rows.includes(row)).flatMap(g =>
    g.rows.filter(r => r !== row).map(r => [r.id,r] as const)));
  function count(target: MatchRow, n = target.count, filter?: DirectoryFilter) {
    const label = formatNum(n) + " " + pluralOps(n);
    if (!n) return <span className="text-muted whitespace-nowrap">{label}</span>;
    const context = filter ? (filter.by === "category" ? "Категория" : "Название в выписке") + " «" + filter.value + "»"
      : "Контрагент «" + target.title + "»";
    return <button type="button" className="hover:underline tabular-nums whitespace-nowrap rounded"
      aria-label={label + " · " + context} onClick={() => onOpen(target, filter)}>{label}</button>;
  }
  return <Modal side width="lg" onClose={onClose} label="Карточка контрагента">
    <ModalHeader icon={Store} overline="Контрагент" title={<span className="break-words">{row.title}</span>}
      actions={onRename && <button className="btn-icon" onClick={onRename} aria-label="Переименовать" title="Переименовать"><Pencil className="size-4" /></button>} />
    <ModalBody scroll>
      <div className="divide-y divide-border text-sm">
        <section className="space-y-3 pb-4">
          <div className="flex items-center justify-between">
            <span className="font-medium">{count(row)}</span>
            {planned && <CounterpartyPlanLink row={row} />}
          </div>
          {stats.last && <>
            <div className="grid grid-cols-2 gap-3 tabular-nums">
              <div><p className="text-xs text-muted mb-1">Расходы с учётом возвратов</p>
                <p className="font-semibold text-lg text-expense break-words">{formatMoney(stats.expense,base)}</p></div>
              <div><p className="text-xs text-muted mb-1">Доходы</p>
                <p className="font-semibold text-lg text-income break-words">{formatMoney(stats.income,base)}</p></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><p className="text-xs text-muted">Первая операция</p>{formatDate(stats.first)}</div>
              <div><p className="text-xs text-muted">Последняя операция</p>{formatDate(stats.last)}</div>
            </div>
          </>}
        </section>
        {stats.categories.length > 0 && <section className="py-4 space-y-2">
          <h3 className="font-semibold">Основные категории</h3>
          {stats.categories.slice(0,5).map(([name,n]) => <div key={name} className="flex justify-between gap-2">
            <MainCategory name={name}/>{count(row, n, {by: "category", value: name})}
          </div>)}
        </section>}
        {stats.names.length > 0 && <section className="py-4 space-y-2">
          <h3 className="font-semibold">Названия в выписках</h3>
          {stats.names.map(([name,n]) => <div key={name} className="flex justify-between gap-3">
            <span className="min-w-0 break-words">{name}</span>{count(row, n, {by: "statement", value: name})}
          </div>)}
        </section>}
        <section className="py-4 space-y-2">
          <h3 className="font-semibold">Похожие контрагенты</h3>
          {!similar.size && <p className="text-muted">Совпадений нет</p>}
          {[...similar.values()].map(item => <div key={item.id} className="flex justify-between gap-3">
            <button type="button" className="text-accent min-w-0 break-words text-left hover:underline"
              onClick={() => onCompare(item.id)}>{item.title}</button>
            {count(item)}
          </div>)}
        </section>
        <section className="py-4 space-y-2">
          <h3 className="font-semibold">Связанные правила</h3>
          {!links.length && <p className="text-muted">Нет связанных правил</p>}
          {links.map(rule => <p key={rule.id} className="break-words">{describeRule(rule)}{!rule.enabled && " · Выключено"}</p>)}
        </section>
      </div>
    </ModalBody>
    <ModalFooter><button className="btn-primary text-sm w-full disabled:opacity-50" onClick={() => onOpen(row)} disabled={!row.count}>
      <List className="size-4"/> Показать операции
    </button></ModalFooter>
  </Modal>;
}
