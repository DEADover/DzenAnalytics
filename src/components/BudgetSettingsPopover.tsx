import { useMemo, useRef, useState } from "react";
import { Settings2 } from "lucide-react";
import { useBudgetSettingsStore } from "../store/useBudgetSettingsStore";
import { AccountLogo } from "./AccountLogo";
import { MultiSelect } from "./MultiSelect";
import { Popover } from "./Popover";
import { Segmented } from "./Segmented";
import { InfoTerm } from "./InfoPopover";
import { SettingRow } from "./SettingRow";
import { Switch } from "./Switch";
import { Tooltip } from "./Tooltip";
import { useOffBalanceExcluded } from "../hooks/useInBalanceTransactions";
import { useAccountDirectory } from "../hooks/useAccountDirectory";
import { accountOptions } from "../lib/accountOptions";
import { accountKindLabel } from "../lib/accountType";
import { tagLabel, type TagMode } from "../lib/operationTags";


/**
 * Настройки бюджета: периметр счетов, переводы через его границу, порядок
 * статей, пустые строки и вид по умолчанию.
 *
 * Период и способ расчёта прогноза сюда НЕ вынесены: они нужны только окну
 * «Заполнить по среднему», там и задаются, а выбранное запоминается. Два
 * места для одного вопроса — это два разных ответа при первом же расхождении.
 *
 * Живут на самой странице, а не в общих настройках сервиса: это настройки
 * одного раздела, и менять их хочется, глядя на бюджет.
 */
export function BudgetSettingsPopover({
  tagOptions, selectedTags, tagMode, onTagsChange,
}: {
  tagOptions: string[];
  selectedTags: Set<string>;
  tagMode: TagMode;
  onTagsChange: (tags: Set<string>) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const s = useBudgetSettingsStore();
  const tagHint = selectedTags.size
    ? "Теги: " + [...selectedTags].map((tag) => tagLabel(tag, tagMode)).join(", ")
    : undefined;

  // Счета — из справочника: все счета Дзен-мани, в том числе без единой
  // операции (новая карта, вклад без движения), плюс известные только по
  // операциям (CSV). Тёзки — разными строками с уточнением.
  const dir = useAccountDirectory();
  const kinds = useMemo(
    () => new Map(dir.list.map((e) => [e.key, e.type ? accountKindLabel(e.type, e.savings) : ""])),
    [dir]
  );
  const accounts = useMemo(() => {
    const archived = new Set(dir.list.filter((e) => e.archive).map((e) => e.key));
    return accountOptions(
      dir.list.map((e) => e.key),
      [],
      { archived, kinds, labelOf: dir.label }
    );
  }, [dir, kinds]);
  const archivedSet = useMemo(
    () => new Set(dir.list.filter((e) => e.archive).map((e) => e.key)),
    [dir]
  );

  // Старые настройки помнят счета названиями — читаем их как все счета с
  // этим названием, сохраняем уже ключами.
  const selected = useMemo(() => dir.resolve(s.accounts), [s.accounts, dir]);
  // Пустой выбор — все счета; пока счета вне баланса не считаются, без них.
  const offBalance = useOffBalanceExcluded();
  const allAccounts = selected.size === 0 && (s.includeOffBalance || !offBalance?.size);
  /** Есть ли вообще счета вне баланса — иначе переключатель ни на что не влияет. */
  const hasOffBalance = useMemo(() => dir.list.some((e) => e.live && !e.inBalance), [dir]);

  return (
    <div ref={anchorRef} className="relative">
      <Tooltip content={tagHint ?? "Настройки бюджета"}>
        <button
          onClick={() => setOpen((o) => !o)}
          // Ростом с соседями по строке шапки: переключателем вида, выбором
          // месяца и «Заполнить по среднему».
          className="btn-ghost btn-square-lg relative"
          aria-label="Настройки бюджета"
          aria-description={tagHint}
          aria-expanded={open}
        >
          <Settings2 className="w-4 h-4" />
          {tagHint && <span aria-hidden className="absolute top-1 right-1 h-2 w-2 rounded-full bg-accent" />}
        </button>
      </Tooltip>
      <Popover
        open={open}
        anchorRef={anchorRef}
        onClose={() => setOpen(false)}
        align="right"
        // Уже и плотнее обычной карточки: настроек немного, и окно в
        // 30rem с полем в 20 пикселей вокруг выглядело полупустым.
        className="w-[26rem] card p-3.5 shadow-lg"
      >
        <div className="label mb-0.5">Настройки бюджета</div>

        <SettingRow
          dense
          title="Счета"
          help={
            <>
              <p>
                Ограничивает ФАКТ: в план и факт идут только операции выбранных
                счетов. Сам план от счетов не зависит — он задан на статью.
              </p>
              <p>
                Пустой выбор означает все счета — то же соглашение, что и у
                фильтров в остальном сервисе. Счета вне баланса в «все» не
                входят — так же считает сам Дзен-мани. Включите их строкой ниже
                или выберите такой счёт явно.
              </p>
            </>
          }
          control={
            <MultiSelect
              className="w-52"
              label="Счета"
              options={accounts}
              selected={selected}
              onChange={(next) => void s.update({ accounts: [...next] })}
              renderIcon={(key) => <AccountLogo title={dir.byKey.get(key)?.title ?? key} size={18} />}
              labelOf={dir.label}
              groupOf={(key) => (archivedSet.has(key) ? null : kinds.get(key) || null)}
              archivedSet={archivedSet}
              unitForms={["счёт", "счёта", "счетов"]}
              searchPlaceholder="Поиск счёта"
            />
          }
        />

        {hasOffBalance && (
          <SettingRow
            dense
            title="Счета вне баланса"
            help={
              <>
                <p>
                  Считать в бюджете и счета вне баланса — как будто они в
                  балансе: их траты и поступления идут в факт статей, а переводы
                  между ними и остальными счетами становятся внутренними, а не
                  строками «Накопления» или «На кредиты».
                </p>
                <p>
                  По умолчанию выключено: так считают «Планы» в Дзен-мани, и
                  цифры бюджета совпадают с приложением. Настройка только для
                  бюджета — остальные итоги решает «Счета вне баланса» в
                  Настройках → Расчёты.
                </p>
              </>
            }
            control={
              <Switch
                checked={s.includeOffBalance}
                onChange={(v) => void s.update({ includeOffBalance: v })}
                label="Счета вне баланса в бюджете"
              />
            }
          />
        )}

        <SettingRow
          dense
          title="Теги"
          help={
            <p>
              В бюджет попадут фактические и назначенные операции хотя бы с одним
              из выбранных тегов. Если вы задали план статьи вручную, его сумма сохранится.
              Снимите все отметки, чтобы снова видеть все операции.
            </p>
          }
          control={
            <MultiSelect
              className="w-52"
              label="Теги"
              options={tagOptions}
              selected={selectedTags}
              onChange={onTagsChange}
              labelOf={(tag) => tagLabel(tag, tagMode)}
              menuDescription={tagMode === "hashtags" ? "Хэштеги из комментариев" : "Теги из категорий операций"}
              unitForms={["тег", "тега", "тегов"]}
              searchPlaceholder="Поиск тега"
              namesInSummary
              compactSummary
              explicitSelection
            />
          }
        />

        <SettingRow
          dense
          title="Учитывать переводы"
          help={
            <>
              <p>
                С включённой настройкой перевод виден обеими сторонами: списание
                попадает в расходы, зачисление — в доходы, статьёй «Переводы», а
                подкатегория — счёт по ту сторону. Назначенные переводы видны
                в плане даже до первого списания. В факт попадают только
                проведённые операции.
              </p>
              <p>
                Поэтому итог расходов показывается двумя строками. «Итого
                расходы» отвечает на вопрос «сколько потрачено», а «Расход,
                включая переводы» — «сколько прошло по счетам»: перекладывание
                денег между своими картами раздувает вторую сумму, но тратой не
                является. На разницу «доходы − расходы» переводы внутри бюджета
                не влияют — стороны гасят друг друга.
              </p>
              {!allAccounts && (
                <p>
                  {selected.size === 0
                    ? "Счета вне баланса в бюджет не входят: "
                    : "Бюджет сужен до части счетов: "}
                  сторона перевода считается,
                  только если её счёт входит в бюджет. Перевод наружу — чистый
                  отток, перевод внутрь — поступление.
                </p>
              )}
            </>
          }
          control={
            <Switch
              checked={s.perimeterTransfers}
              onChange={(v) => void s.update({ perimeterTransfers: v })}
              label="Учитывать переводы"
            />
          }
        />

        <SettingRow
          dense
          title="Порядок статей"
          help={
            <>
              <p>
                По алфавиту — по названию, как в справочнике категорий: у статьи
                всегда одно место. По сумме — сверху те, на которые ушло больше.
              </p>
              <p>
                Действует везде: в месяце, в годовом своде, на дашборде и в
                выгрузках в Excel и PDF.
              </p>
              <p>
                Переводы при любом порядке идут последними — это не статья
                расходов в ряду прочих, а оборот по счетам.
              </p>
            </>
          }
          control={
            <Segmented
              size="sm"
              label="Порядок статей"
              value={s.rowOrder}
              onChange={(v) => void s.update({ rowOrder: v })}
              options={[
                { value: "alpha" as const, label: "По алфавиту" },
                { value: "amount" as const, label: "По сумме" },
              ]}
            />
          }
        />

        <SettingRow
          dense
          title="Категории в месяце"
          help={
            <>
              <p>
                <InfoTerm>Нужные</InfoTerm> — в списке месяца только статьи с
                планом, с назначенной операцией или с тратами и поступлениями.
              </p>
              <p>
                <InfoTerm>Все</InfoTerm> — ещё и все остальные категории из
                справочника, даже без плана и без операций: им сразу можно
                задать план карандашом, не ища через «+». Они стоят под
                разделителем «Без трат в этом месяце», и он открыт.
              </p>
            </>
          }
          control={
            <Segmented
              size="sm"
              label="Категории в месяце"
              value={s.allCategories ? "all" : "used"}
              onChange={(v) => void s.update({ allCategories: v === "all" })}
              options={[
                { value: "used" as const, label: "Нужные" },
                { value: "all" as const, label: "Все" },
              ]}
            />
          }
        />

        <SettingRow
          dense
          title="Статьи без операций"
          help={
            <>
              <p>
                В <InfoTerm>годовом своде</InfoTerm> «Скрывать» убирает только
                статьи и подстатьи без плана, факта и назначенных операций.
                Если план уже есть, строка видна до первой операции.
              </p>
              <p>Итоги раздела считаются по всем статьям, включая скрытые.</p>
            </>
          }
          control={
            <Segmented
              size="sm"
              label="Статьи без операций"
              value={s.hideEmptyRows ? "hide" : "show"}
              onChange={(v) => void s.update({ hideEmptyRows: v === "hide" })}
              options={[
                { value: "hide" as const, label: "Скрывать" },
                { value: "show" as const, label: "Показывать" },
              ]}
            />
          }
        />

        <SettingRow
          dense
          title="Колонка «За год»"
          help={
            <>
              <p>
                Где в <InfoTerm>годовом своде</InfoTerm> стоят итоги года.{" "}
                <InfoTerm>В начале</InfoTerm> — сразу за названием статьи.
              </p>
              <p>
                <InfoTerm>В конце</InfoTerm> — после декабря, как в обычных
                таблицах бюджета.
              </p>
              <p>Выгрузка в Excel от настройки не зависит: там итог всегда в конце.</p>
            </>
          }
          control={
            <Segmented
              size="sm"
              label="Колонка «За год»"
              value={s.yearTotalPlace}
              onChange={(v) => void s.update({ yearTotalPlace: v })}
              options={[
                { value: "start" as const, label: "В начале" },
                { value: "end" as const, label: "В конце" },
              ]}
            />
          }
        />

        <SettingRow
          dense
          title="Закреплять «За год»"
          help={
            <p>
              На широком экране колонка не уезжает при прокрутке месяцев: в
              начале держится у левого края, в конце — у правого, а месяцы
              листаются под ней. На узком окне не закрепляется — статья и год
              вместе заняли бы полэкрана.
            </p>
          }
          control={
            <Switch
              checked={s.yearTotalPinned}
              onChange={(v) => void s.update({ yearTotalPinned: v })}
              label="Закреплять «За год»"
            />
          }
        />

        <SettingRow
          dense
          title="Вид по умолчанию"
          help={
            <>
              <p>
                С какого вида открывается раздел. <InfoTerm>Месяц</InfoTerm> —
                план и факт выбранного месяца, <InfoTerm>Год</InfoTerm> —
                помесячная сетка со всеми статьями,{" "}
                <InfoTerm>Дашборд</InfoTerm> — сводка по году: показатели,
                выполнение плана и статьи диаграммами.
              </p>
              <p>
                Переключатель наверху страницы это не отменяет — он работает до
                ухода из раздела, а настройка задаёт, с чего начинать.
              </p>
            </>
          }
          control={
            <Segmented
              size="sm"
              label="Вид по умолчанию"
              value={s.defaultView}
              onChange={(v) => void s.update({ defaultView: v })}
              // Тем же порядком, что и переключатель в шапке раздела.
              options={[
                { value: "dashboard" as const, label: "Дашборд" },
                { value: "month" as const, label: "Месяц" },
                { value: "year" as const, label: "Год" },
              ]}
            />
          }
        />

      </Popover>
    </div>
  );
}
