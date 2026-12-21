import { createContext, useContext, useState, type ReactNode } from "react";
import { CalendarClock, ChevronRight, Pencil } from "lucide-react";
import { usePlannedCache } from "../hooks/useZenPlanned";
import { isDebtAccountType } from "../lib/accountType";
import { formatDate, formatMoney } from "../lib/format";
import { reminderLabel } from "../lib/planSchedule";
import { ownPlannedOps, plannedOps, planTitle, type PlannedOp } from "../lib/plannedOps";
import type { ZenReminder } from "../lib/zenmoney";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import { useDataStore } from "../store/useDataStore";
import { useMembersStore } from "../store/useMembersStore";
import { usePlanActionsStore } from "../store/usePlanActionsStore";
import { usePlannedDeletionsStore } from "../store/usePlannedDeletionsStore";
import { Combobox } from "./Combobox";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { PlanEditModal } from "./operations/PlanEditModal";
import { Badge } from "./Badge";
import { PLAN_REASON } from "../lib/unusedCounterparties";

type PlanRow = { id: string; title: string };
const OpenPlan = createContext<((row: PlanRow) => void) | null>(null);

// Окно живёт вне прокручиваемых строк и не передаёт Escape группе дублей.
export function CounterpartyPlanProvider({ children }: { children: ReactNode }) {
  const [row, setRow] = useState<PlanRow | null>(null);
  return <OpenPlan.Provider value={setRow}>
    {children}
    {row && <CounterpartyPlans merchantId={row.id} title={row.title} onClose={() => setRow(null)} />}
  </OpenPlan.Provider>;
}

export function CounterpartyPlanLink({ row, disabled }: {
  row: PlanRow; disabled?: boolean;
}) {
  const open = useContext(OpenPlan);
  return (
    <button type="button" className="shrink-0 rounded-full hover:bg-accent/10 disabled:opacity-50"
      aria-label={`Открыть план контрагента «${row.title}»`} aria-haspopup="dialog" disabled={disabled || !open}
      title="Открыть и изменить план. Пока контрагент указан в плане, удалить его нельзя"
      onClick={() => open?.(row)}>
      <Badge icon={CalendarClock} tone="accent" className="max-sm:py-0">
        {PLAN_REASON}<ChevronRight className="size-3" />
      </Badge>
    </button>
  );
}

type Choice = { id: string; date: string; detail: string; amount: string; pending: boolean }
  & ({ op: PlannedOp } | { rule: ZenReminder });

function CounterpartyPlans({ merchantId, title, onClose }: {
  merchantId: string; title: string; onClose: () => void;
}) {
  const cache = usePlannedCache();
  const rates = useDataStore(s => s.rates);
  const ownerId = useMembersStore(s => s.ownerId);
  const deletions = usePlannedDeletionsStore(s => s.deletions);
  const actions = usePlanActionsStore(s => s.actions);
  const { renames, deleted, merges } = useCounterpartyEditsStore();
  const [selected, setSelected] = useState<string | null>(null);

  const choices: Choice[] = [];
  if (cache) {
    // Ищем во всём кэше, независимо от периода отчёта. Названия могут совпадать.
    const markers = new Map(cache.reminderMarkers?.map(m => [m.id, m]));
    const removed = new Set([...markers.values()].filter(m => deletions[m.id]?.wholePlan).map(m => m.reminder));
    const rules = new Map(cache.reminders?.filter(r => r.merchant === merchantId && !removed.has(r.id)).map(r => [r.id, r]));
    const pendingDates = new Set(Object.values(actions).flatMap(a =>
      a.kind === "edit" && a.schedule ? a.schedule.markers.map(m => m.id) : []));
    const allOps = plannedOps(cache, rates, { withProcessed: true });
    const ops = ownPlannedOps(allOps, ownerId);
    const privateRules = new Set(allOps.filter(op => ownerId != null && op.member != null && op.member !== ownerId)
      .map(op => op.reminder));
    const represented = new Set<string>();
    for (const op of ops) {
      if (op.done || removed.has(op.reminder) || deletions[op.id]) continue;
      const marker = markers.get(op.id);
      if ((marker?.merchant ?? rules.get(op.reminder)?.merchant) !== merchantId) continue;
      represented.add(op.reminder);
      choices.push({
        id: op.id, date: op.date, op: { ...op, payee: title },
        detail: [op.account, op.comment || op.category].filter(Boolean).join(" · "),
        amount: formatMoney(op.amount, op.currency),
        pending: !!actions[op.id] || pendingDates.has(op.id),
      });
    }
    for (const rule of rules.values()) {
      if (represented.has(rule.id) || privateRules.has(rule.id)) continue;
      const account = cache.accounts.find(a => a.id === (rule.outcomeAccount ?? rule.incomeAccount));
      if (ownerId != null && account?.role != null && account.role !== ownerId) continue;
      const amount = rule.outcome || rule.income;
      const currency = cache.instruments.find(i => i.id === (rule.outcome ? rule.outcomeInstrument : rule.incomeInstrument));
      choices.push({
        id: rule.id, rule, date: rule.startDate,
        detail: [reminderLabel(rule), account?.title].filter(Boolean).join(" · "),
        amount: amount ? formatMoney(amount, currency?.shortTitle ?? rates.base) : "",
        pending: !!actions[rule.id],
      });
    }
  }

  const current = selected ? choices.find(c => c.id === selected) : choices.length === 1 ? choices[0] : null;
  if (cache && current && !current.pending) {
    const options = new Map(cache.merchants.filter(m => m.id === merchantId || (!deleted.includes(m.id) && !merges[m.id]))
      .map(m => [m.id, renames[m.id] ?? m.title] as const).sort((a,b) => a[1].localeCompare(b[1], "ru")));
    if (!options.has(merchantId)) options.set(merchantId, title);
    if ("op" in current) return <PlanEditModal key={current.id} plan={current.op} title={planTitle(current.op)}
      directory={{ merchantId, options }} onClose={onClose} />;
    const { incomeAccount, outcomeAccount } = current.rule;
    const debt = cache.accounts.some(a => (a.id === incomeAccount || a.id === outcomeAccount) && isDebtAccountType(a.type));
    return <RuleEditor key={current.id} options={options} rule={current.rule} debt={debt}
      detail={[current.detail, current.amount].filter(Boolean).join(" · ")} onClose={onClose} />;
  }

  return (
    <Modal onClose={onClose} width="lg">
      <ModalHeader icon={CalendarClock} title="Планы контрагента" subtitle={title} />
      <ModalBody scroll>
        {!choices.length && <p className="text-sm text-muted">
          {cache === undefined ? "Загрузка…" : "Нет доступных планов. Проверьте неотправленные изменения и синхронизируйте данные."}
        </p>}
        <div className="divide-y divide-border">
          {choices.map(c => (
            <button type="button" key={c.id} disabled={c.pending} onClick={() => setSelected(c.id)}
              className="flex items-center w-full text-left text-sm gap-3 p-3 enabled:hover:bg-panel2 disabled:text-muted">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{"rule" in c && "План с "}{formatDate(c.date)}</span>
                <span className="block truncate text-xs text-muted">
                  {c.detail}{"rule" in c && c.rule.comment && " · " + c.rule.comment}
                </span>
                {c.pending && <span className="block text-xs">Сначала отправьте или отмените правки плана</span>}
              </span>
              <span className="tabular-nums">{c.amount}</span>
              {!c.pending && <Pencil className="w-4 h-4 shrink-0 text-accent" />}
            </button>
          ))}
        </div>
      </ModalBody>
    </Modal>
  );
}

// У правила может не остаться ни одной связанной открытой даты.
// Не придумываем дату и не меняем закрытые операции ради правки контрагента.
function RuleEditor({ options, rule, detail, debt, onClose }: {
  options: ReadonlyMap<string, string>; rule: ZenReminder; detail: string; debt: boolean; onClose: () => void;
}) {
  const [merchant, setMerchant] = useState(rule.merchant ?? "");
  const [comment, setComment] = useState(rule.comment ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const changedMerchant = merchant !== rule.merchant;
  const changedComment = comment !== (rule.comment ?? "");
  const target = options.get(merchant);

  async function save() {
    setSaving(true);
    try {
      await usePlanActionsStore.getState().put({
        kind: "edit", scope: "rule", markerId: rule.id, date: rule.startDate,
        title: options.get(rule.merchant ?? "") ?? detail,
        patch: {
          ...(changedMerchant && { merchant: merchant || null, payee: target ?? null }),
          ...(changedComment && { comment: comment.trim() || null }),
        },
      });
      onClose();
    } catch {
      setError(true);
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} width="lg">
      <ModalHeader icon={CalendarClock} title="Изменить план"
        subtitle={`С ${formatDate(rule.startDate)}${rule.endDate ? " по " + formatDate(rule.endDate) : ""}`} />
      <ModalBody gap={3} scroll>
        <p className="text-sm break-words">{detail}</p>
        <p className="text-sm text-muted">Изменения коснутся только плана. Существующие операции останутся без изменений.</p>
        <div>
          <span className="label block mb-1">Контрагент</span>
          <Combobox ariaLabel="Контрагент" value={merchant} onChange={setMerchant} options={[...options.keys()]}
            labelOf={id => options.get(id) ?? ""} placeholder="Без контрагента" clearable={!debt} searchable portal allowCustom={false} />
        </div>
        <label className="block"><span className="label block mb-1">Комментарий</span>
          <textarea className="input w-full text-sm resize-none" rows={2} value={comment} onChange={e => setComment(e.target.value)} />
        </label>
        {error && <p role="alert" className="text-expense text-sm">Не удалось сохранить план. Попробуйте ещё раз.</p>}
      </ModalBody>
      <ModalFooter>
        <button className="btn-ghost" onClick={onClose}>Отмена</button>
        <button className="btn-primary" disabled={saving || (!changedMerchant && !changedComment) || (!!merchant && !target)}
          onClick={save}>Сохранить</button>
      </ModalFooter>
    </Modal>
  );
}
