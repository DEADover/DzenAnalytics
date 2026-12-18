import { useRef, useState } from "react";
import { ChevronDown, Link2 } from "lucide-react";
import { Popover } from "../../components/Popover";
import { isSyncBusy } from "../../lib/syncDecisions";
import { Switch } from "../../components/Switch";
import { formatNum } from "../../lib/format";
import { pluralOps, pluralRu } from "../../lib/plural";
import { confirm } from "../../store/useConfirmStore";
import { toast } from "../../store/useToastStore";
import { previewCounterpartyLinks, useZenmoneyStore } from "../../store/useZenmoneyStore";

const linkHint = "Имя получателя (payee) может совпадать с названием контрагента. Пока поле merchant пусто, Дзен-мани не связывает их.\n\n"
  + "Автопривязка заполняет merchant у новых операций при единственном точном совпадении имён. "
  + "Текст выписки (originalPayee) не меняется.";

export function CounterpartyLinkSettings({ busy }: { busy: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const syncing = useZenmoneyStore(s => isSyncBusy(s.status));
  const enabled = useZenmoneyStore(s => s.autoLinkCounterparties);
  const setEnabled = useZenmoneyStore(s => s.setAutoLinkCounterparties);
  const [checking, setChecking] = useState(false);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  async function checkHistory() {
    close();
    setChecking(true);
    try {
      const preview = await previewCounterpartyLinks();
      if (!preview) {
        toast("Сначала загрузите операции из Дзен-мани.");
        return;
      }
      const { links, pushMode } = preview;
      if (!links.length) {
        toast("В истории нет новых совпадений для привязки.");
        return;
      }
      const names = new Map<string, number>();
      for (const { title } of links) names.set(title, (names.get(title) ?? 0) + 1);
      const count = links.length;
      const operations = `${formatNum(count)} ${pluralRu(count, ["операцию", "операции", "операций"])}`;
      const delivery = {
        auto: "После подтверждения панель автоматически отправит изменения в Дзен-мани.",
        "on-sync": "Панель отправит изменения в Дзен-мани при следующей синхронизации.",
        manual: "Изменения останутся в очереди до ручной отправки в Дзен-мани.",
        off: "Отправка выключена. Изменения сохранятся на этом устройстве.",
      }[pushMode];
      const ok = await confirm({
        title: `Привязать ${operations} из истории?`,
        message: (
          <div className="space-y-3">
            <p>У каждого получателя ровно одно совпадение в справочнике. Новых контрагентов не создадим.</p>
            <ul className="max-h-48 divide-y divide-border overflow-y-auto text-text">
              {Array.from(names, ([title, n]) => (
                <li key={title} className="flex justify-between gap-3 py-1.5">
                  <span className="break-all">{title}</span>
                  <span className="shrink-0 text-muted">{formatNum(n)} {pluralOps(n)}</span>
                </li>
              ))}
            </ul>
            <p>{delivery}</p>
          </div>
        ),
        confirmLabel: `Привязать ${operations}`,
        tone: "primary",
      });
      if (!ok) return;
      const linked = await preview.apply();
      if (linked === null) {
        toast("Условия привязки изменились. Проверьте историю ещё раз.");
        return;
      }
      toast(`${pluralRu(linked, ["Привязана", "Привязаны", "Привязано"])} ${formatNum(linked)} ${pluralOps(linked)}.`);
    } catch {
      toast("Не удалось привязать операции. Проверьте очередь правок и повторите попытку.", { tone: "err" });
    } finally {
      setChecking(false);
    }
  }

  return (
    <>
      <button ref={trigger} type="button" aria-label="Автопривязка" aria-expanded={open}
        title={`${enabled ? "Автопривязка включена" : "Автопривязка выключена"}\n${linkHint}`}
        className={`chip sm:chip-sm max-sm:px-2 max-sm:gap-1 shrink-0 ${enabled ? "chip-on" : ""}`}
        onClick={() => setOpen(!open)}>
        <Link2 className="size-4" aria-hidden="true" />
        <span className="max-[400px]:sr-only">Автопривязка</span>
        <ChevronDown className={`size-4 ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      <Popover open={open} onClose={close} anchorRef={trigger} align="right" initialFocus='[role="switch"]'
        fitResizableContent className="card w-[22rem] max-w-[calc(100vw-16px)] overflow-y-auto p-4">
        <div role="group" aria-label="Привязка контрагентов" className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-medium">Автопривязка новых операций</h3>
            <Switch label="Автопривязка контрагентов" checked={enabled}
              onChange={on => void setEnabled(on).catch(() => toast("Не удалось сохранить настройку.", { tone: "err" }))} />
          </div>
          <p className="text-xs leading-relaxed text-muted">
            При синхронизации панель сама выберет контрагента, если в справочнике есть ровно одна запись
            с таким же именем, как у получателя. Заглавные и строчные буквы должны совпадать.
          </p>
          <div className="border-t border-border pt-3 space-y-2">
            <p className="text-xs leading-relaxed text-muted">
              Для уже загруженных операций сначала покажем список совпадений. Вы решите, применять ли их.
            </p>
            <button type="button" className="btn-ghost w-full text-sm" disabled={checking || busy || syncing} onClick={checkHistory}>
              Проверить историю
            </button>
          </div>
        </div>
      </Popover>
    </>
  );
}
