// Перенос объединяет записи с выбранным контрагентом. Только при удалении
// можно явно отказаться от переноса и потерять названия из выписок.

import { useMemo, useState } from "react";
import { Check, Combine, Link2Off, Trash2, UserPlus } from "lucide-react";
import { formatNum } from "../lib/format";
import { pluralOps, pluralRu } from "../lib/plural";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { dupKey, transferMatcher } from "../lib/counterpartyMatches";
import { useLazyList } from "../hooks/useLazyList";
import { DeletionTitle, DeletionTable } from "./CounterpartyChangeReview";
import { Collapse } from "./Collapse";
import { SearchInput } from "./SearchInput";

export interface TransferTarget {
  id: string;
  title: string;
  count: number;
  unavailable?: string;
}

interface Props {
  mode: "delete" | "transfer";
  targets: { id: string; title: string; count: number; isNew: boolean }[];
  options: TransferTarget[];
  onClose: () => void;
  onApply: (destination: TransferTarget | { newTitle: string } | null) => void;
}

export function CounterpartyDeleteModal({ mode, targets, options, onClose, onApply }: Props) {
  const [query, setQuery] = useState("");
  const [targetId, setTargetId] = useState<string | null>(null);
  const [withoutTransfer, setWithoutTransfer] = useState(false);
  const moving = mode === "transfer";
  const [newSelected, setNewSelected] = useState(false);
  const newTitle = query.trim();
  const key = dupKey(newTitle);
  const affected = targets.reduce((n, t) => n + t.count, 0);
  const emptyDeletion = !moving && affected === 0;
  const draftsOnly = targets.every(t => t.isNew);
  const mixed = !draftsOnly && targets.some(t => t.isNew);
  const showTransfer = !emptyDeletion && !draftsOnly;
  const destination = showTransfer && !mixed ? options.find(o => o.id === targetId && !o.unavailable) : null;
  const canDelete = !moving && (!showTransfer || withoutTransfer);
  const choices = useMemo(() => moving ? options : options.filter(o => !o.unavailable), [moving, options]);
  const filtered = useMemo(() => {
    if (!showTransfer || mixed) return [];
    const match = transferMatcher(query);
    const normalized = dupKey(query);
    const collator = new Intl.Collator("ru", { numeric: true });
    return choices.filter(o => dupKey(o.title) === normalized || match(o.title)).sort((a, b) =>
      Number(!!a.unavailable) - Number(!!b.unavailable) ||
      Number(dupKey(b.title) === normalized) -
      Number(dupKey(a.title) === normalized) ||
      collator.compare(a.title, b.title));
  }, [choices, query, showTransfer, mixed]);
  const { visible, hasMore, attachSentinel } = useLazyList(filtered, 60);
  // Исходные записи исчезнут после переноса. Новое написание их названия
  // допустимо, пока такое имя не занято за пределами выбранной группы.
  const sameName = key ? filtered.filter(o => dupKey(o.title) === key) : [];
  const sourceIds = new Set(targets.map(t => t.id));
  const onlySources = sameName.length > 0 && sameName.every(o => sourceIds.has(o.id));
  const unchanged = onlySources && sameName.some(o =>
    o.title.trim().replace(/\s+/g, " ") === newTitle.replace(/\s+/g, " "));
  const offerNew = moving && !draftsOnly && !mixed && !!key &&
    (!sameName.length || (onlySources && !unchanged));
  const creating = offerNew && !targetId && (newSelected || !filtered.length || onlySources);
  const n = targets.length;
  return (
    <Modal onClose={onClose} width={emptyDeletion ? "md" : "xl"} initialFocus={false}>
      <ModalHeader
        icon={moving ? Combine : Trash2}
        tone={moving ? "accent" : "expense"}
        title={moving ? "Перенос операций" : <span className="block whitespace-normal"><DeletionTitle count={n} /></span>}
        subtitle={emptyDeletion ? "Нет связанных операций" :
          `${formatNum(n)} ${pluralRu(n, ["контрагент", "контрагента", "контрагентов"])} · ${formatNum(affected)} ${pluralOps(affected)}`}
      />
      <ModalBody scroll gap={3} className="max-sm:px-3">
        {moving ? (
          <div className="text-sm break-words max-h-20 overflow-y-auto">
            {targets.map(t => t.title).join(", ")}
          </div>
        ) : <DeletionTable rows={targets} />}
        {showTransfer && <div>
          {!moving && (
            <div className={withoutTransfer ? "rounded-xl bg-warn/10 p-3" : "py-1"}>
              <label className="flex items-start gap-2 text-sm font-medium cursor-pointer">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-accent" checked={withoutTransfer}
                  onChange={e => { setWithoutTransfer(e.target.checked); setTargetId(null); }} />
                Удалить без переноса операций
              </label>
              {withoutTransfer && (
                <div className="mt-2 flex gap-2 text-xs leading-relaxed">
                  <Link2Off aria-hidden className="size-4 shrink-0 mt-0.5 text-warn" />
                  <p>Операции останутся без привязки. Название получателя тоже может исчезнуть.</p>
                </div>
              )}
            </div>
          )}
          <Collapse open={!withoutTransfer} className={moving ? undefined : "pt-3"}>
            {mixed ? <p className="text-sm text-warn">Для переноса сначала отправьте новых контрагентов в Дзен-мани или снимите с них выделение.</p>
              : !moving && !choices.length ? <p className="text-sm text-muted">Нет доступных контрагентов для переноса.</p> : <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{moving ? "Выберите контрагента или введите новое название" : "Кому передать операции"}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted">{formatNum(filtered.length)} из {formatNum(choices.length)}</span>
                </div>
                <SearchInput value={query} onChange={v => {
                  setQuery(v);
                  setTargetId(null);
                  setNewSelected(false);
                }} placeholder="Поиск по всему справочнику…" inputProps={{
                  onKeyDown: e => {
                    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.repeat || !creating) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onApply({ newTitle });
                  },
                }} />
                <div key={query} role="region" aria-label="Контрагенты для переноса"
                  className="mt-2 max-h-[min(13rem,30dvh)] overflow-y-auto rounded-lg border border-border divide-y divide-border/60"
                  style={{ height: moving ? "13rem" : `calc(${Math.min(choices.length, 6)} * (2.25rem + 1px) + 2px)` }}>
                  {offerNew && (
                    <button type="button" aria-pressed={creating}
                      onClick={() => { setTargetId(null); setNewSelected(true); }}
                      className="flex items-center gap-2 w-full text-left text-sm px-3 py-2 text-accent hover:bg-panel2 aria-pressed:bg-accent/10">
                      <UserPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="flex-1 min-w-0 break-words">Создать «{newTitle}»</span>
                      <Check aria-hidden className={`w-4 h-4 shrink-0 ${creating ? "" : "invisible"}`} />
                    </button>
                  )}
                  {visible.map(o => (
                    <button key={o.id} type="button" disabled={!!o.unavailable}
                      onClick={() => { setTargetId(o.id); setNewSelected(false); }}
                      aria-pressed={o.id === targetId}
                      className="flex items-center gap-2 w-full text-left text-sm px-3 py-2 enabled:hover:bg-panel2 disabled:text-muted aria-pressed:bg-accent/10 aria-pressed:text-accent">
                      <span className="flex-1 min-w-0 break-words">{o.title}</span>
                      <span className="text-xs text-muted tabular-nums max-w-[50%]">
                        {o.unavailable ?? `${formatNum(o.count)} ${pluralOps(o.count)}`}
                      </span>
                      <Check aria-hidden className={`w-4 h-4 shrink-0 ${o.id === targetId ? "" : "invisible"}`} />
                    </button>
                  ))}
                  {hasMore && <div ref={attachSentinel} className="h-1" />}
                  {!filtered.length && !offerNew && <p className="text-sm text-muted p-3">Ничего не найдено</p>}
                </div>
            </div>}
          </Collapse>
        </div>}
        {draftsOnly && <p className="text-sm text-muted">Эти записи есть только на этом устройстве.</p>}
        {moving && <p className="text-sm text-muted break-words h-24 sm:h-[3.75rem] overflow-auto">
          {unchanged && !destination ? "Так уже называется одна из исходных записей. Измените написание или выберите другого контрагента."
            : <>Все операции перейдут {creating ? <>к новому контрагенту <strong className="text-text">«{newTitle}»</strong></>
              : destination ? <>к контрагенту <strong className="text-text">«{destination.title}»</strong></> : "к выбранному контрагенту"}.
              {n === 1 ? " Исходная запись будет удалена из справочника." : " Исходные записи будут удалены из справочника."}</>}
        </p>}
      </ModalBody>
      <ModalFooter className="flex-wrap bg-panel2/40 max-sm:px-3 max-sm:[&>button]:px-2 max-sm:[&>button]:text-xs">
        <button type="button" onClick={onClose} className="btn-ghost text-sm">Отмена</button>
        <button type="button" disabled={!canDelete && !destination && !creating}
          onClick={() => onApply(creating ? { newTitle } : destination ?? null)}
          className={`text-sm disabled:opacity-40 ${moving ? "sm:min-w-[13rem]" : ""} ${canDelete ? "btn-danger" : "btn-primary"}`}>
          {canDelete || mixed ? "Удалить" : creating ? "Создать и перенести" : "Перенести и объединить"}
        </button>
      </ModalFooter>
    </Modal>
  );
}
