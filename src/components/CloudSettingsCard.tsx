import { MonitorSmartphone } from "lucide-react";
import { DataSettingsDisclosure } from "./DataSettingsDisclosure";
import { SettingRow } from "./SettingRow";
import { Switch } from "./Switch";
import { InfoTerm } from "./InfoPopover";
import { useCloudSettingsStore } from "../store/useCloudSettingsStore";
import { SERVICE_ACCOUNT_TITLE } from "../lib/cloudSettings";

/**
 * «Настройки на всех устройствах» — перенос своих настроек через Дзен-мани
 * (`useCloudSettingsStore`). Карточка есть только при подключённом Дзен-мани:
 * без него переносить не через что.
 *
 */
export function CloudSettingsCard() {
  const enabled = useCloudSettingsStore((s) => s.enabled);
  const error = useCloudSettingsStore((s) => s.error);
  const lastSyncAt = useCloudSettingsStore((s) => s.lastSyncAt);
  const notice = useCloudSettingsStore((s) => s.notice);
  const setEnabled = useCloudSettingsStore((s) => s.setEnabled);
  const dismissNotice = useCloudSettingsStore((s) => s.dismissNotice);

  const lastSync = lastSyncAt && new Date(lastSyncAt).toLocaleString("ru-RU", {
    day: "numeric", month: "long", hour: "2-digit", minute: "2-digit",
  });
  const summary = notice ? "Служебный счёт удалён" : enabled ? "Включено" : "Выключено";

  return (
    <DataSettingsDisclosure
      icon={MonitorSmartphone}
      tourId="cloud"
      title="Настройки на всех устройствах"
      status={summary}
      warning={Boolean(notice || error)}
    >
      <SettingRow
        dense
        title="Переносить настройки через Дзен-мани"
        status={notice ? (
          <button type="button" className="text-accent hover:underline" onClick={() => void dismissNotice()}>
            Понятно
          </button>
        ) : enabled && lastSync ? `Последняя синхронизация · ${lastSync}` : undefined}
        help={
          <>
            {notice && <p>{notice}</p>}
            {error && <p>Последняя ошибка переноса настроек · {error}</p>}
            <p>
              <InfoTerm>Что переносится</InfoTerm> — только то, чего нет в самом
              Дзен-мани: правила, цели, сохранённые фильтры, разрезы данных,
              настройки бюджета (периметр счетов, переводы, вид и прогноз),
              настройки расчётов (теги, счета вне баланса, свободные деньги,
              свой первый день месяца, счета вне FIRE), оформление (тема,
              копейки, размер текста, строка из выписки, панель фильтров, вид
              месяца), имена участников, раскладка главной и основное меню.
            </p>
            <p>
              <InfoTerm>На общем аккаунте</InfoTerm> «Счета вне баланса» и
              «Скрывать чужие личные счета» у каждого участника свои: они
              переносятся только между устройствами того, кто отмечен «Это я».
              Само «Это я» не переносится — его отмечают на каждом устройстве.
            </p>
            <p>
              <InfoTerm>Что нет</InfoTerm> — то, что и так живёт в Дзен-мани
              (бюджеты, категории, первый день месяца), неотправленные правки
              операций и настройки этого устройства: режим отправки,
              автосинхронизация, резервные копии.
            </p>
            <p>
              <InfoTerm>Как</InfoTerm> — в вашем Дзен-мани появится служебный
              счёт «{SERVICE_ACCOUNT_TITLE}»: в архиве, вне баланса, с нулём,
              на суммы и отчёты не влияет. В DzenAnalytics он скрыт. Настройки
              лежат в записях на нём и приходят вместе с обычной
              синхронизацией. Удалите счёт — перенос выключится, в браузере
              всё останется.
            </p>
            <p>
              Включать нужно на каждом устройстве. На втором настройки
              берутся из Дзен-мани, а списки — правила, цели, фильтры, разрезы —
              объединяются с теми, что уже есть. Дальше побеждает более поздняя
              правка: по каждой настройке и каждому элементу списка отдельно.
            </p>
          </>
        }
        control={
          <Switch
            checked={enabled}
            label="Переносить настройки через Дзен-мани"
            onChange={(on) => void setEnabled(on)}
          />
        }
      />
    </DataSettingsDisclosure>
  );
}
