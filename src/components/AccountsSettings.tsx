import { useState } from "react";
import { Camera, Check, LogIn, Pencil, Plus, Trash2, Users, X } from "lucide-react";
import clsx from "clsx";
import { profileLabel, renameProfile } from "../lib/profiles";
import { createProfile, deleteProfile, switchProfile, useProfiles } from "../hooks/useProfiles";
import { confirm } from "../store/useConfirmStore";
import { DataSettingsDisclosure } from "./DataSettingsDisclosure";
import { pluralRu } from "../lib/plural";
import { Tooltip } from "./Tooltip";
import { ProfileAvatar } from "./ProfileAvatar";
import { AvatarModal } from "./AvatarModal";

/**
 * Аккаунты устройства: у каждого своя база в браузере — свои операции, токен
 * Дзен-мани, правки и настройки. Здесь их заводят, переименовывают и удаляют;
 * переключаться быстрее из шапки.
 */
export function AccountsSettings() {
  const { profiles, activeId } = useProfiles();
  const [adding, setAdding] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  // Фото аккаунта — своим окном: загрузить, выбрать кадр, удалить.
  const [avatarFor, setAvatarFor] = useState<string | null>(null);
  const avatarProfile = profiles.find((p) => p.id === avatarFor) ?? null;

  async function remove(id: string) {
    const p = profiles.find((x) => x.id === id);
    // Текущий удалить нельзя — кнопка погашена, но клик до неё доходит.
    if (!p || id === activeId) return;
    const ok = await confirm({
      title: `Удалить аккаунт «${profileLabel(p)}»?`,
      message:
        "С этого устройства удалятся его операции, токен Дзен-мани, правки, правила и настройки. В самом Дзен-мани ничего не изменится — аккаунт можно подключить заново.",
      confirmLabel: "Удалить",
      tone: "danger",
    });
    if (ok) await deleteProfile(id);
  }

  function saveName() {
    if (!editing) return;
    renameProfile(editing.id, editing.name);
    setEditing(null);
  }

  return (
    <DataSettingsDisclosure
      id="accounts"
      tourId="accounts"
      icon={Users}
      title="Аккаунты"
      status={`${profiles.length} ${pluralRu(profiles.length, ["аккаунт", "аккаунта", "аккаунтов"])}`}
    >
      <p className="text-xs text-muted">У каждого аккаунта свои операции и настройки на этом устройстве.</p>

      <ul className="divide-y divide-border/70">
        {profiles.map((p) => {
          const current = p.id === activeId;
          const isEditing = editing?.id === p.id;
          return (
            <li key={p.id} className="flex items-center gap-3 py-2">
              <Tooltip content={p.avatar ? "Сменить фото" : "Поставить фото"}>
                <button
                  type="button"
                  onClick={() => setAvatarFor(p.id)}
                  className="relative shrink-0 rounded-full group/av focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  aria-label={`${p.avatar ? "Сменить" : "Поставить"} фото «${profileLabel(p)}»`}
                >
                  <ProfileAvatar profile={p} size={40} />
                  {/* Камера — по наведению; на сенсорном экране аватар и так
                      нажимается, а значок поверх фото только мешал бы. */}
                  <span className="absolute inset-0 rounded-full bg-black/45 text-white grid place-items-center opacity-0 group-hover/av:opacity-100 group-focus-visible/av:opacity-100 transition-opacity">
                    <Camera className="w-4 h-4" aria-hidden />
                  </span>
                </button>
              </Tooltip>
              <div className="min-w-0 flex-1">
                {isEditing ? (
                  <input
                    autoFocus
                    value={editing.name}
                    onChange={(e) => setEditing({ id: p.id, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveName();
                      if (e.key === "Escape") setEditing(null);
                    }}
                    placeholder={p.login ?? "Название аккаунта"}
                    className="input text-sm w-full max-w-xs"
                    aria-label="Название аккаунта"
                  />
                ) : (
                  <>
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate text-sm font-medium">{profileLabel(p)}</span>
                      {current && (
                        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-accent">
                          <Check className="h-3.5 w-3.5" aria-hidden />
                          <span className="max-sm:sr-only">Текущий</span>
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-muted truncate">
                      {p.login
                        ? p.name.trim()
                          ? `Дзен-мани: ${p.login}`
                          : "Дзен-мани подключён"
                        : current
                          ? "Дзен-мани не подключён"
                          : "Логин пока неизвестен"}
                    </div>
                  </>
                )}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {isEditing ? (
                  <>
                    <button type="button" onClick={saveName} className="btn-icon" aria-label="Сохранить название">
                      <Check className="w-4 h-4" />
                    </button>
                    <button type="button" onClick={() => setEditing(null)} className="btn-icon" aria-label="Отменить">
                      <X className="w-4 h-4" />
                    </button>
                  </>
                ) : (
                  <>
                    {!current && (
                      // На телефоне — один значок: подпись съедала имя аккаунта до «Ра…».
                      <button
                        type="button"
                        onClick={() => switchProfile(p.id)}
                        className="btn-ghost text-xs max-sm:!px-2.5"
                        aria-label={`Перейти в «${profileLabel(p)}»`}
                      >
                        <LogIn className="w-3.5 h-3.5" />
                        <span className="max-sm:hidden">Перейти</span>
                      </button>
                    )}
                    <Tooltip content="Переименовать">
                      <button
                        type="button"
                        onClick={() => setEditing({ id: p.id, name: p.name })}
                        className="btn-icon"
                        aria-label={`Переименовать «${profileLabel(p)}»`}
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                    </Tooltip>
                    <Tooltip content={current ? "Текущий аккаунт удалить нельзя — сначала перейдите в другой" : "Удалить аккаунт и его данные с этого устройства"}>
                      <button
                        type="button"
                        onClick={() => void remove(p.id)}
                        aria-disabled={current}
                        className={clsx("btn-icon-danger", current && "opacity-40 pointer-events-auto cursor-not-allowed")}
                        aria-label={`Удалить «${profileLabel(p)}»`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </Tooltip>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {avatarProfile && <AvatarModal profile={avatarProfile} onClose={() => setAvatarFor(null)} />}

      <form
        className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          createProfile(adding);
        }}
      >
        <input
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          placeholder="Название нового аккаунта"
          className="input text-sm flex-1 min-w-0 max-w-sm max-sm:max-w-none max-sm:basis-full"
          aria-label="Название нового аккаунта"
        />
        <button type="submit" className="btn-ghost text-sm">
          <Plus className="w-4 h-4" />
          Добавить и перейти
        </button>
      </form>
    </DataSettingsDisclosure>
  );
}
