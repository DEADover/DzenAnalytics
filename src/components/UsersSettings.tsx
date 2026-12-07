import { useMemo } from "react";
import { Link } from "react-router-dom";
import { UserRound } from "lucide-react";
import { DataSettingsDisclosure } from "./DataSettingsDisclosure";
import { pluralRu } from "../lib/plural";
import { InfoPopover } from "./InfoPopover";
import {
  likelyOwnerId,
  membersInData,
  userLabel,
  type ZenUserOption,
} from "../lib/zenUsers";
import { useMembersStore } from "../store/useMembersStore";
import { useDataStore } from "../store/useDataStore";

/**
 * Участники общего аккаунта Дзен-мани (issues #92, #95).
 *
 * Карточки нет, пока участник один: на личном аккаунте настраивать нечего.
 *
 * ПОЧЕМУ ЗДЕСЬ ВОПРОС, А НЕ ДОГАДКА. По ответу API владельца токена не
 * отличить — `user[]` у разных участников совпадает байт в байт (проверено на
 * живом общем аккаунте). А от ответа зависит приватность: перепутав, сервис
 * спрятал бы своё и показал чужое. Поэтому пока человек не ответил, не
 * прячется ничего и на виду висит предупреждение.
 */
export function UsersSettings({ users }: { users: ZenUserOption[] }) {
  const transactions = useDataStore((s) => s.transactions);
  const aliases = useMembersStore((s) => s.aliases);
  const ownerId = useMembersStore((s) => s.ownerId);
  const hideForeign = useMembersStore((s) => s.hideForeignPrivate);
  const setAlias = useMembersStore((s) => s.setAlias);
  const setOwnerId = useMembersStore((s) => s.setOwnerId);

  // Показываем всех из справочника аккаунта — включая участника без единого
  // личного счёта: назвать его и отметить собой всё равно может понадобиться.
  // Порядок по числу операций на личных счетах, чтобы заметный стоял первым.
  const ordered = useMemo(() => {
    const byActivity = membersInData(transactions);
    const rank = new Map(byActivity.map((id, i) => [id, i]));
    return [...users].sort(
      (a, b) => (rank.get(a.id) ?? 1e6) - (rank.get(b.id) ?? 1e6) || a.id - b.id
    );
  }, [users, transactions]);

  const suggested = likelyOwnerId(users);

  if (ordered.length < 2) return null;

  return (
    <DataSettingsDisclosure
      icon={UserRound}
      title="Совместный доступ"
      status={ownerId == null
        ? "Отметьте себя · Видны все личные счета"
        : `${ordered.length} ${pluralRu(ordered.length, ["участник", "участника", "участников"])}`}
      warning={ownerId == null}
    >
      <div className="flex items-center gap-2">
        <h3 id="settings-owner-title" className="text-sm font-semibold">Кто вы в этом аккаунте?</h3>
        <InfoPopover label="Откуда берутся участники">
          <p>
            Для общего аккаунта Дзен-мани передаёт список участников и их личные
            счета. Отметьте себя на каждом устройстве, чтобы управлять видимостью
            личных счетов в DzenAnalytics.
          </p>
          <p>Имена из этого списка используются в фильтрах и отчётах DzenAnalytics.</p>
        </InfoPopover>
      </div>
      <p className="text-xs text-muted">
        {ownerId == null && suggested != null && <>Похоже, что вы {userLabel(suggested, users, aliases)}. </>}
        Имя для фильтров и отчётов можно изменить прямо в списке.
      </p>

      <div role="radiogroup" aria-labelledby="settings-owner-title" className="divide-y divide-border/70">
        {ordered.map((u) => (
          <div
            key={u.id}
            className="grid grid-cols-[1rem_minmax(0,24rem)] items-center gap-x-3 py-2.5"
          >
            <input
              type="radio"
              name="zen-owner"
              checked={u.id === ownerId}
              onChange={() => setOwnerId(u.id)}
              className="h-4 w-4 cursor-pointer accent-accent"
              aria-label={`Это я — ${userLabel(u.id, users, aliases)}`}
            />
            <input
              className="input h-[34px] w-full min-w-0 text-sm placeholder:text-text"
              placeholder={u.login ?? `Пользователь ${u.id}`}
              defaultValue={aliases[String(u.id)] ?? ""}
              onBlur={(e) => setAlias(u.id, e.target.value)}
              aria-label={`Как называть участника ${u.id}`}
            />
            {aliases[String(u.id)] && u.login && (
              <p className="col-start-2 mt-1 break-words text-xs text-muted">{u.login}</p>
            )}
          </div>
        ))}
      </div>

      {/* Сам переключатель переехал в «Оформление» — он про то, ЧТО
          показывать. Здесь остаётся указатель: человек, отметивший себя,
          логично ищет продолжение рядом. */}
      <p className="text-xs text-muted border-t border-border pt-3">
        {hideForeign && ownerId != null
          ? "Личные счета других участников сейчас скрыты."
          : "Личные счета других участников сейчас видны."}{" "}
        <Link to="/settings?tab=interface" className="text-accent hover:underline">Оформление →</Link>
      </p>
    </DataSettingsDisclosure>
  );
}
