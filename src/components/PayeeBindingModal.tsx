import clsx from "clsx";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Link2, ListChecks, Users } from "lucide-react";
import { useDebouncedField } from "../hooks/useDebouncedField";
import { dupKey, pendingNames } from "../lib/counterpartyMatches";
import { formatNum } from "../lib/format";
import { pluralOps, pluralRu } from "../lib/plural";
import { Segmented, type SegmentedOption } from "./Segmented";
import { CounterpartyPicker, type CounterpartyAssignment, type CounterpartyChoice, type CounterpartyOption } from "./CounterpartySuggestion";
import { Combobox } from "./Combobox";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";

export interface OrphanPayee {
  title: string;
  count: number;
  txIds: string[];
}

interface Merchant { title: string; id: string }
export interface BindingTarget {
  item: OrphanPayee;
  title: string;
  id?: string;
  assigned?: boolean;
  ambiguous?: boolean;
}

export interface BindingPreview {
  items: OrphanPayee[];
  assignments: ReadonlyMap<string, CounterpartyAssignment>;
  options: CounterpartyOption[];
  byName: ReadonlyMap<string, Merchant | null>;
  finish: (targets: BindingTarget[] | null) => void;
}

type BindingMethod = "one" | "table";
const methods: SegmentedOption<BindingMethod>[] = [
  { value: "one", label: "К одному", icon: Users },
  { value: "table", label: "Из таблицы", icon: ListChecks },
];

type Overrides = Map<string, CounterpartyChoice | null>;

function tableTargets({ items, assignments, byName }: BindingPreview, overrides: Overrides): BindingTarget[] {
  // Несколько строк могут создать одного контрагента. Для записи и показа
  // используем одинаковое написание даже при разном регистре и пробелах.
  const pending = new Map<string, string>();
  return items.map(item => {
    const chosen = overrides.has(item.title) ? overrides.get(item.title) : assignments.get(item.title);
    if (chosen?.id) return { item, title: chosen.title, id: chosen.id, assigned: true };
    const title = chosen?.title ?? item.title;
    const key = dupKey(title);
    const match = byName.get(key);
    if (match === undefined && !pending.has(key)) pending.set(key, title);
    return { item, title: match?.title ?? pending.get(key) ?? title, id: match?.id,
      assigned: !!chosen, ambiguous: match === null };
  });
}

function TargetLabel({target}: {target: BindingTarget}) {
  return (
    <span className="min-w-0 flex-1">
      {target.title || <span className="text-muted">—</span>}
      {target.ambiguous
        ? <span className="block text-xs font-normal text-expense">Несколько совпадений</span>
        : target.title && (
          <span className={clsx("block text-xs font-normal", target.id ? "text-muted" : "text-accent")}>
            {target.id ? "Есть в справочнике" : "Создадим"}
          </span>
        )}
    </span>
  );
}

export function PayeeBindingReview({ target, ignoresAssignment }: { target: BindingTarget; ignoresAssignment: boolean }) {
  const { item } = target;
  return <>
    <dl className="grid sm:grid-cols-2 overflow-hidden rounded-xl border border-border">
      <div className="min-w-0 p-4 sm:pr-6">
        <dt className="text-xs text-muted">Получатель</dt>
        <dd className="mt-1 font-medium">{item.title}</dd>
        <dd className="mt-0.5 text-xs text-muted">{formatNum(item.count)} {pluralOps(item.count)}</dd>
      </div>
      <div className="relative min-w-0 border-border border-t sm:border-t-0 sm:border-l bg-accent/10 p-4 sm:pl-6">
        <dt className="text-xs text-muted">
          <span aria-hidden className="absolute top-0 left-1/2 sm:top-1/2 sm:left-0 grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-border bg-panel text-accent">
            <ArrowRight className="size-4 max-sm:rotate-90" />
          </span>
          Контрагент
        </dt>
        <dd className="mt-1 font-semibold">{target.title}</dd>
        <dd className="mt-0.5 text-xs text-muted">{target.id ? "Есть в справочнике" : "Создадим"}</dd>
      </div>
    </dl>
    {ignoresAssignment && <p className="mt-3 text-xs text-muted">Выбор в столбце «Контрагент» не учитывается.</p>}
  </>;
}

const Changes = memo(function Changes({ targets, preview, overrides, onChange }: {
  targets: BindingTarget[];
  preview?: BindingPreview;
  overrides: Overrides;
  onChange: (payee: string, value: CounterpartyChoice | null | undefined) => void;
}) {
  // Одна панель поиска на весь список, в том числе для тысяч получателей.
  const anchor = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<BindingTarget | null>(null);
  const payee = editing?.item.title;
  const pending = useMemo(() => pendingNames(preview ? targets : []), [preview, targets]);
  return <>
    <div role="region" aria-label="Изменения" tabIndex={0}
      className={clsx("max-h-[min(42dvh,26rem)] overflow-y-auto rounded-lg border border-border focus-visible:outline-accent",
        targets.length > 2 ? "min-h-36" : "shrink-0")}>
      <table className="w-full table-fixed text-left text-sm max-sm:text-xs max-sm:[&_th]:px-1.5 max-sm:[&_td]:px-1.5">
        <thead className="sticky top-0 bg-panel2 text-xs text-muted">
          <tr>
            <th className="px-3 py-2.5 font-medium">Получатель</th>
            <th aria-hidden className="w-5 max-sm:w-4 max-sm:!px-0" />
            <th className="px-2 py-2.5 font-medium max-sm:w-[43%]">Контрагент</th>
            <th className="w-12 sm:w-24 pr-3 py-2.5 text-right font-medium">
              <span className="max-sm:sr-only">Операций</span><span className="sm:hidden" aria-hidden>Опер.</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border [overflow-wrap:anywhere]">
          {targets.map(target => (
            <tr key={target.item.title}>
              <td className="px-3 py-2.5">{target.item.title}</td>
              <td className="max-sm:!px-0"><ArrowRight aria-hidden className="size-3.5 text-muted mx-auto" /></td>
              <td className={clsx("px-2 font-medium", preview ? "py-1.5" : "py-2.5")}>
                {preview ? (
                  <button type="button" aria-expanded={editing === target}
                    aria-label={`Контрагент для «${target.item.title}» — ${target.title}`}
                    onClick={e => { anchor.current = e.currentTarget; setEditing(target); }}
                    className="flex items-center gap-1 w-full text-left px-2 py-1 max-sm:px-1 max-sm:gap-0.5 rounded-control-sm border border-border bg-panel2/50 hover:border-accent/50 aria-expanded:border-accent focus-visible:outline-accent">
                    <TargetLabel target={target} />
                    <ChevronDown aria-hidden className="size-3.5 max-sm:size-3 shrink-0 text-muted" />
                  </button>
                ) : <TargetLabel target={target} />}
              </td>
              <td className="pr-3 py-2.5 text-right tabular-nums">{formatNum(target.item.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {preview && <CounterpartyPicker anchorRef={anchor} open={!!editing} onClose={() => setEditing(null)}
      options={preview.options} pending={pending} selectedId={editing?.id} canClear={!!editing?.assigned}
      onPick={choice => { if (payee) onChange(payee, choice); }}
      onReset={payee && overrides.has(payee) && preview.assignments.has(payee)
        ? () => onChange(payee, undefined) : undefined} />}
  </>;
});

function sharedTargets(preview: BindingPreview, title: string) {
  const match = preview.byName.get(dupKey(title));
  const sharedTitle = match === null ? "" : match?.title ?? title;
  return preview.items.map(item => ({ item, title: sharedTitle, id: match?.id }));
}

export function PayeeBindingModal({ preview }: { preview: BindingPreview }) {
  const [method, setMethod] = useState<BindingMethod>("one");
  const [previewInput, setPreviewInput] = useState("");
  const [input, setInput] = useDebouncedField(previewInput, setPreviewInput, 300);
  const [overrides, setOverrides] = useState<Overrides>(new Map());
  const editRow = useCallback((payee: string, choice: CounterpartyChoice | null | undefined) => {
    setOverrides(previous => {
      const next = new Map(previous);
      if (choice === undefined) next.delete(payee);
      else next.set(payee, choice);
      return next;
    });
  }, []);
  const names = useMemo(() => [...new Set(preview.options.map(o => o.title))], [preview]);
  const title = input.trim();
  const match = preview.byName.get(dupKey(title));
  const targets = useMemo<BindingTarget[]>(() => {
    if (method === "table") return tableTargets(preview, overrides);
    return sharedTargets(preview, previewInput.trim());
  }, [method, preview, previewInput, overrides]);
  const pendingPreview = method === "one" && title !== previewInput.trim();
  const disabled = method === "one"
    ? !title || match === null || pendingPreview
    : targets.some(t => t.ambiguous);
  const creating = method === "one" && !!title && match === undefined;
  const count = preview.items.length;
  const ops = preview.items.reduce((sum, item) => sum + item.count, 0);
  const operationCount = `${formatNum(ops)} ${pluralRu(ops, ["операцию", "операции", "операций"])}`;
  const close = () => preview.finish(null);
  function submit() {
    if (disabled) return;
    // Подтверждаем ровно те строки, которые видны в предпросмотре.
    preview.finish(targets);
  }

  return (
    // Верх окна зависит от исходного выбора. При смене способа растёт только низ.
    <Modal width="2xl" onClose={close} className={clsx(
      "self-start mt-[var(--binding-top)] !max-h-[calc(100dvh-2rem-var(--binding-top))]",
      preview.items.length <= 3 ? "[--binding-top:max(0px,50dvh_-_21rem)]" : "[--binding-top:max(0px,50dvh_-_25rem)]"
    )}>
      <ModalHeader icon={Link2} title={<span className="block whitespace-normal">Привязка получателей</span>}
        subtitle={<span aria-live="polite">{formatNum(count)} {pluralRu(count, ["получатель", "получателя", "получателей"])} · {formatNum(ops)} {pluralOps(ops)}</span>} />
      <ModalBody scroll className="flex flex-col text-sm max-sm:px-3">
        <Segmented block label="Способ привязки" options={methods} value={method} onChange={setMethod}
          className="shrink-0 max-sm:[&>button]:px-1 max-sm:[&>button]:text-xs" />
        {method === "one" ? (
          <div className="space-y-2">
            <p>Привяжем все операции выбранных получателей к одному контрагенту.</p>
            <Combobox variant="search" portal clearable ariaLabel="Общий контрагент" value={input}
              onChange={v => setInput(v, !v.trim())} onSelectOption={v => setInput(v, true)}
              onBlur={() => setInput(input, true)}
              options={names} placeholder="Найти или создать контрагента" />
            <p aria-live="polite" className="text-xs text-muted">
              {match !== null ? "Выберите запись из справочника или введите новое название."
                : <span className="text-expense">В справочнике несколько совпадений. Уточните название или объедините дубли.</span>}
            </p>
          </div>
        ) : (
          <p>
            Нажмите на контрагента, чтобы выбрать другую запись или создать новую.
            {disabled && (
              <span className="block mt-1 text-expense">У некоторых получателей несколько совпадений. Уточните выбор в таблице или объедините дубли.</span>
            )}
          </p>
        )}
        <Changes key={method} targets={targets} preview={method === "table" ? preview : undefined} overrides={overrides} onChange={editRow} />
      </ModalBody>
      <ModalFooter className="max-sm:px-3">
        <button type="button" className="btn-ghost max-sm:px-2 max-sm:text-xs" onClick={close}>Отмена</button>
        {/* Нажатие на неактивную кнопку вызывает blur поля. После обновления
            таблицы отпускание мыши не должно подтвердить её тем же кликом. */}
        <button key={pendingPreview ? "pending" : "ready"} type="button"
          className="btn-primary max-sm:px-2 max-sm:text-xs" disabled={disabled} onClick={submit}>
          {creating ? "Создать и привязать" : `Привязать ${operationCount}`}
        </button>
      </ModalFooter>
    </Modal>
  );
}
