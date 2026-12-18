import { BadgeCheck, BadgePlus } from "lucide-react";
import { payeeKey } from "../lib/payeeDirectory";
import { InfoPopover, InfoTerm } from "./InfoPopover";

export function CounterpartyStatus({ value, directory, unlinked = false, linkedTitle }: {
  value: string;
  directory: ReadonlyMap<string, {title: string}> | null;
  unlinked?: boolean;
  linkedTitle?: string;
}) {
  const key = payeeKey(value);
  if (!key || !directory) return null;
  if (unlinked) return (
    <span className="inline-flex min-w-0 items-center gap-0.5 text-xs text-muted">
      <span title="Карточка показывает имя из операции. Чтобы связать её с контрагентом, выберите его из списка и сохраните операцию.">
        Без привязки
      </span>
      <InfoPopover label="Почему поле заполнено, а привязки нет?" preferAbove>
        <p>
          <InfoTerm>Почему поле уже заполнено?</InfoTerm><br />
          Дзен-мани сохранил имя <strong className="text-text break-words">«{value}»</strong> в самой операции.
          Пока контрагент из справочника не выбран, карточка показывает это имя.
          В справочнике уже может быть запись с таким же названием.
        </p>
        <p>
          <InfoTerm>Как привязать?</InfoTerm> Выберите контрагента из списка и сохраните операцию.
          Даже если имя останется прежним, операция появится в карточке контрагента.
          Если изменить только категорию или комментарий, привязки не будет.
        </p>
      </InfoPopover>
    </span>
  );
  const match = linkedTitle ? { title: linkedTitle } : directory.get(key);
  if (match) return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs text-income"
      title={`Контрагент в справочнике — «${match.title}»`}>
      <BadgeCheck className="size-3.5 shrink-0" aria-label="Есть в справочнике контрагентов" />
      {match.title !== value.trim() && <span className="truncate">«{match.title}»</span>}
    </span>
  );
  return (
    <span className="inline-flex items-center gap-1 text-xs text-accent truncate"
      title="При сохранении добавим контрагента в справочник и привяжем к нему операции.">
      <BadgePlus className="size-3.5 shrink-0" aria-label="Новый контрагент — заведём в справочнике" />
      Новый контрагент
    </span>
  );
}
