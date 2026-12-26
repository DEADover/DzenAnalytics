import { useEffect, useState, useRef } from "react";
import { Link } from "react-router-dom";
import { Palette, ChevronsLeftRight, ChevronsRightLeft, Funnel, List, PanelTop, RotateCcw, Table2 } from "lucide-react";
import { SettingsSectionHeader } from "../../components/SettingsSectionHeader";
import { useColumnWidthsStore } from "../../store/useColumnWidthsStore";
import { SettingRow } from "../../components/SettingRow";
import { InfoTerm } from "../../components/InfoPopover";
import { Switch } from "../../components/Switch";
import { Segmented } from "../../components/Segmented";
import { schemeName } from "../../lib/themeSchemes";
import { useDataStore } from "../../store/useDataStore";
import { useZenmoneyStore, getZenUsersFromCache } from "../../store/useZenmoneyStore";
import { pluralRu } from "../../lib/plural";
import { useMembersStore } from "../../store/useMembersStore";
import { formatNum, formatMoneyExample } from "../../lib/format";
import { useFilterMemoryStore } from "../../store/useFilterMemoryStore";
import { useFiltersStore } from "../../store/useFiltersStore";
import { useTagModeStore } from "../../store/useTagModeStore";
import { TABLE_FONT_LABELS, useDisplayStore, type TableFontLevel } from "../../store/useDisplayStore";
import { useThemeStore } from "../../store/useThemeStore";
import { useThemeModalStore } from "../../store/useThemeModalStore";
import { useHeaderNavStore } from "../../store/useHeaderNavStore";
import { toast } from "../../store/useToastStore";
import { headerSections } from "../../lib/headerNav";
import { MAX_UNDO_SECONDS, undoTimeLabel } from "../../lib/undoTimer";
import { SettingRange } from "../../components/Slider";
import { withViewTransition } from "../../lib/viewTransition";
import {
  CONTENT_WIDTH_MAX,
  CONTENT_WIDTH_MIN,
  CONTENT_WIDTH_SLIDER_FULL,
  CONTENT_WIDTH_STEP,
  contentWidthToSlider,
  formatContentWidth,
  sliderToContentWidth,
} from "../../lib/contentWidth";
import { useMediaQuery } from "../../hooks/useMediaQuery";

const TAG_MODE_SETTINGS = "/settings?tab=processing#operation-tags";
const HASH_CATEGORY_SETTING_LABEL = "Переносить категории с # в фильтр «Теги»";

/**
 * Вкладка «Оформление» настроек: тема, плотность, шрифт таблиц, ширина сервиса и прочий вид. Вынесена из страницы настроек — у каждой вкладки свой файл.
 */
export function InterfaceSettings() {
  const rates = useDataStore((s) => s.rates);
  // Для примера нужна валюта, отличная от базовой.
  const exampleCurrency = rates.base === "USD" ? "EUR" : "USD";
  const zenLastSyncAt = useZenmoneyStore((s) => s.lastSyncAt);
  const [membersCount, setMembersCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    getZenUsersFromCache().then((list) => {
      if (!cancelled) setMembersCount(list?.length ?? 0);
    });
    return () => {
      cancelled = true;
    };
  }, [zenLastSyncAt]);
  // Тема: в шапке переключаются только светлая и тёмная, а «как в системе»
  // до этого нигде не выбиралась — жила в хранилище без интерфейса.
  const themeMode = useThemeStore((s) => s.mode);
  const resolvedTheme = useThemeStore((s) => s.resolved);
  const showThemeModal = useThemeModalStore((s) => s.show);
  const headerNavItems = useHeaderNavStore((s) => s.items);
  const headerNavIconsOnly = useHeaderNavStore((s) => s.iconsOnly);
  const headerNavIconWidth = useHeaderNavStore((s) => s.iconWidth);
  const openHeaderNavEditor = useHeaderNavStore((s) => s.openEditor);
  const lightSchemeName = useThemeStore((s) => schemeName(s.lightScheme));
  const darkSchemeName = useThemeStore((s) => schemeName(s.darkScheme));
  const fractionDigits = useDisplayStore((s) => s.fractionDigits);
  const statementLine = useDisplayStore((s) => s.statementLine);
  const rememberFilters = useFilterMemoryStore((s) => s.enabled);
  const setRememberFilters = useFilterMemoryStore((s) => s.setEnabled);
  const setStatementLine = useDisplayStore((s) => s.setStatementLine);
  const commentWrap = useDisplayStore((s) => s.commentWrap);
  const setCommentWrap = useDisplayStore((s) => s.setCommentWrap);
  const timeColumn = useDisplayStore((s) => s.timeColumn);
  const hideActionsColumn = useDisplayStore((s) => s.hideActionsColumn);
  const setHideActionsColumn = useDisplayStore((s) => s.setHideActionsColumn);
  const setTimeColumn = useDisplayStore((s) => s.setTimeColumn);
  const newMark = useDisplayStore((s) => s.newMark);
  const setNewMark = useDisplayStore((s) => s.setNewMark);
  const feedPlanned = useDisplayStore((s) => s.feedPlanned);
  const feedPlannedMode = useDisplayStore((s) => s.feedPlannedMode);
  const setFeedPlannedMode = useDisplayStore((s) => s.setFeedPlannedMode);
  const setFeedPlanned = useDisplayStore((s) => s.setFeedPlanned);
  const filtersMode = useDisplayStore((s) => s.filtersMode);
  const setFiltersMode = useDisplayStore((s) => s.setFiltersMode);
  const showTagFilter = useDisplayStore((s) => s.showTagFilter);
  const setShowTagFilter = useDisplayStore((s) => s.setShowTagFilter);
  const separateHashCategories = useDisplayStore((s) => s.separateHashCategories);
  const setSeparateHashCategories = useDisplayStore((s) => s.setSeparateHashCategories);
  const secondCategoriesMode = useTagModeStore((s) => s.mode === "categories");
  const tagHierarchyVisible = secondCategoriesMode && separateHashCategories;
  const tagsSelected = useFiltersStore((s) => s.tags.size > 0);
  const hideThanks = useDisplayStore((s) => s.hideThanks);
  const quickSettingsOn = useDisplayStore((s) => s.quickSettings);
  const setQuickSettingsOn = useDisplayStore((s) => s.setQuickSettings);
  const undoSeconds = useDisplayStore(s => s.undoSeconds);
  const setUndoSeconds = useDisplayStore(s => s.setUndoSeconds);
  const newYearDecor = useDisplayStore((s) => s.newYearDecor);
  const setNewYearDecor = useDisplayStore((s) => s.setNewYearDecor);
  const hintsOn = useDisplayStore((s) => s.hints);
  const setHintsOn = useDisplayStore((s) => s.setHints);
  const rowClickSelect = useDisplayStore((s) => s.rowClickSelect);
  const setRowClickSelect = useDisplayStore((s) => s.setRowClickSelect);
  const amountInBase = useDisplayStore((s) => s.amountInBase);
  const setAmountInBase = useDisplayStore((s) => s.setAmountInBase);
  const setHideThanks = useDisplayStore((s) => s.setHideThanks);
  const setFractionDigits = useDisplayStore((s) => s.setFractionDigits);
  const tableFontLevel = useDisplayStore((s) => s.tableFontLevel);
  const setTableFontLevel = useDisplayStore((s) => s.setTableFontLevel);
  const columnResize = useDisplayStore((s) => s.columnResize);
  const contentWidth = useDisplayStore((s) => s.contentWidth);
  const setContentWidth = useDisplayStore((s) => s.setContentWidth);
  const contentWidthDraft = useDisplayStore((s) => s.contentWidthDraft);
  const setContentWidthDraft = useDisplayStore((s) => s.setContentWidthDraft);
  // Пока бегунок тянут — показываем выбираемое, иначе — применённое.
  const shownWidth = contentWidthDraft ?? contentWidth;
  const widthCommitTimer = useRef<number | undefined>(undefined);
  // Шире ли экран выбранной колонки: на более узком ограничение ничего не
  // меняет, и об этом честнее сказать в статусе, чем молча двигать бегунок.
  const screenWiderThanColumn = useMediaQuery(`(min-width: ${(shownWidth || CONTENT_WIDTH_MAX) + 1}px)`);
  const setColumnResize = useDisplayStore((s) => s.setColumnResize);
  const customWidthTables = useColumnWidthsStore((s) => Object.keys(s.tables).length);
  const resetColumnWidths = useColumnWidthsStore((s) => s.resetAll);
  const membersOwnerId = useMembersStore((s) => s.ownerId);
  const hideForeignMembers = useMembersStore((s) => s.hideForeignPrivate);
  const setHideForeignMembers = useMembersStore((s) => s.setHideForeignPrivate);
  return (
    <>
      {/* Оформление — четырьмя карточками по тому, к чему настройка относится:
          весь сервис, лента операций, таблицы, фильтры. Одной карточкой на
          восемнадцать строк нужное приходилось искать глазами. */}

      <div className="card-tray card-pad">
        <SettingsSectionHeader icon={Palette} title="Общий вид" className="mb-1" />
        <p className="text-xs text-muted mb-3">Тема, меню и то, как сервис выглядит целиком.</p>

        <SettingRow
          title="Тема"
          status={`Светлая — ${lightSchemeName}, тёмная — ${darkSchemeName} · ${
            themeMode === "auto"
              ? `Как в системе, сейчас ${resolvedTheme === "dark" ? "тёмный" : "светлый"} вид`
              : resolvedTheme === "dark"
                ? "Тёмный вид"
                : "Светлый вид"
          }`}
          help={
            <p>
              В окне темы — вид (светлый, тёмный или как в системе) и по шесть
              тем для каждого вида: галочкой отмечается, какая нравится. Плитка
              «Своя» — копия темы, в которой можно поменять любые цвета. «Как в
              системе» переключается вместе с вашей ОС, в том числе по
              расписанию. Кнопка в шапке переключает светлый и тёмный вид
              напрямую, каждый — со своей темой.
            </p>
          }
          control={
            <button type="button" className="btn-ghost" onClick={showThemeModal}>
              <Palette className="w-4 h-4" />
              Выбрать тему
            </button>
          }
        />

        <SettingRow
          id="new-year"
          title="Новогоднее оформление"
          status={newYearDecor ? "Снег и иней в шапке с 15 декабря по 14 января" : "Выключено"}
          help={
            <p>
              С 15 декабря по 14 января включительно логотип украшает красный колпак.
              В шапке падает снег, по краям появляется иней. Если в системе включено
              уменьшение движения, снежинки остаются неподвижными.
            </p>
          }
          control={
            <Switch
              checked={newYearDecor}
              label="Новогоднее оформление"
              onChange={setNewYearDecor}
            />
          }
        />

        <SettingRow
          title="Основное меню"
          status={
            headerNavItems.length === 0
              ? "Все разделы — в «Ещё»"
              : `${headerNavIconsOnly ? `Только значки${headerNavIconWidth > 0 ? `, ширина ${headerNavIconWidth} из 10` : ""} · ` : ""}${headerSections(headerNavItems)
                  .map((s) => s.label)
                  .join(", ")}`
          }
          help={
            <p>
              Какие разделы стоят в основном меню в шапке и в каком порядке. Любой
              раздел из «Ещё» можно поставить в меню, а основной — убрать в «Ещё».
              Меню можно показывать одними значками — название раздела тогда
              появляется при наведении.
              Если разделы не помещаются в шапку, меню листается вбок. Открыть
              настройку можно и значком с карандашом в панели «Ещё», а если все
              разделы стоят в меню — последним пунктом самого меню.
            </p>
          }
          control={
            <button type="button" className="btn-ghost" onClick={openHeaderNavEditor}>
              <PanelTop className="w-4 h-4" />
              Настроить
            </button>
          }
        />

        <SettingRow
          title="Ширина сервиса"
          status={
            shownWidth === 0
              ? "Во весь экран"
              : `${formatContentWidth(shownWidth)} — ${
                  screenWiderThanColumn ? "колонкой по центру экрана" : "шире этого экрана, сервис и так во весь экран"
                }`
          }
          help={
            <>
              <p>
                На широком мониторе (например, 21:9) сервис растягивается до
                краёв окна, и строки таблиц и графики приходится читать
                поворотом головы. Сдвиньте бегунок влево — шапка, панель
                фильтров и страница встанут колонкой по центру экрана, а фон и
                подложка шапки останутся во всю ширину.
              </p>
              <p className="mt-2">
                Ширина — от {formatNum(CONTENT_WIDTH_MIN)} до{" "}
                {formatNum(CONTENT_WIDTH_MAX)} пикселей; крайнее правое
                положение — «Во весь экран», как по умолчанию. Пока бегунок
                тянут, края будущей колонки показаны линиями, а сервис стоит
                на месте; отпустите — и он плавно встанет в новую ширину.
                Если экран меньше выбранной ширины, ничего не меняется. Боковая
                панель операций и окна остаются своей ширины.
              </p>
            </>
          }
          control={
            <SettingRange
              value={contentWidthToSlider(shownWidth)}
              min={CONTENT_WIDTH_MIN}
              max={CONTENT_WIDTH_SLIDER_FULL}
              step={CONTENT_WIDTH_STEP}
              onChange={(v) => setContentWidthDraft(sliderToContentWidth(v))}
              onCommit={(v, via) => {
                // Стрелки жмут подряд: применяем, когда человек остановился, —
                // иначе каждое нажатие перестраивало бы вёрстку, а нажатие во
                // время смены кадров терялось. Мышь — сразу при отпускании.
                window.clearTimeout(widthCommitTimer.current);
                const apply = () => {
                  const next = sliderToContentWidth(v);
                  setContentWidthDraft(null);
                  if (next === useDisplayStore.getState().contentWidth) return;
                  withViewTransition(() => void setContentWidth(next));
                };
                if (via === "key") widthCommitTimer.current = window.setTimeout(apply, 400);
                else apply();
              }}
              ariaLabel="Ширина сервиса"
              valueText={formatContentWidth(shownWidth)}
              start={<ChevronsRightLeft className="w-3.5 h-3.5" />}
              end={<ChevronsLeftRight className="w-[18px] h-[18px]" />}
            />
          }
        />

        <SettingRow
          title="Дробная часть сумм"
          status={`Например: ${formatMoneyExample(1234.1, rates.base)}`}
          help={
            <p>
              Показывать ли копейки, центы и прочую мелочь. Влияет на все суммы:
              итоги, карточки, таблицы, операции и подсказки. На осях графиков
              суммы всегда компактные — там дробная часть только мешает.
            </p>
          }
          control={
            <Segmented
              label="Дробная часть сумм"
              value={fractionDigits}
              onChange={(v) => setFractionDigits(v)}
              options={[
                { value: 0, label: "1 234", title: "Без дробной части" },
                { value: 2, label: "1 234,10", title: "С дробной частью" },
              ]}
            />
          }
        />

        <SettingRow
          title="Быстрые настройки"
          status={
            quickSettingsOn
              ? "Шестерёнка в шапке открывает панель быстрых настроек"
              : "Шестерёнка в шапке сразу открывает «Настройки»"
          }
          help={
            <p>
              Панель под шестерёнкой — то, что удобно переключать на ходу:
              скрыть суммы, счета вне баланса, дробную часть сумм и другое, что вы
              в неё поставите. Выключите — и шестерёнка снова будет сразу вести
              сюда, в «Настройки». Клавиши H, B и F работают в любом случае.
            </p>
          }
          control={
            <Switch
              checked={quickSettingsOn}
              label="Быстрые настройки"
              onChange={(next) => setQuickSettingsOn(next)}
            />
          }
        />

        <SettingRow
          title="Всплывающие подсказки"
          status={
            hintsOn
              ? "Пояснения появляются при наведении на кнопки и значки"
              : "Пояснения скрыты. Заметки о контрагентах доступны при наведении"
          }
          help={
            <p>
              Отключите подсказки, чтобы скрыть пояснения к кнопкам и значкам.
              При наведении по-прежнему можно прочитать заметки о контрагентах,
              увидеть значения на графиках и полный текст обрезанных подписей.
              Справка открывается по нажатию на «?».
            </p>
          }
          control={
            <Switch
              checked={hintsOn}
              label="Всплывающие подсказки"
              onChange={(next) => setHintsOn(next)}
            />
          }
        />

        <SettingRow
          title="Таймер отмены"
          status={undoSeconds ? undoTimeLabel(undoSeconds) : "Выключен. Изменения применяются без ожидания."}
          help={
            <p>
              Столько времени после действия доступна кнопка «Отменить». Пока идёт отсчёт,
              автоматическая отправка правок ждёт. При нуле быстрая отмена отключена.
              Режим отправки в Дзен-мани не меняется.
            </p>
          }
          control={
            <SettingRange
              value={undoSeconds}
              min={0}
              max={MAX_UNDO_SECONDS}
              onChange={setUndoSeconds}
              ariaLabel="Таймер отмены"
              valueText={undoTimeLabel(undoSeconds)}
              start={<span className="text-xs">0</span>}
              end={<span className="text-xs whitespace-nowrap">{MAX_UNDO_SECONDS} с</span>}
            />
          }
        />

        <SettingRow
          title="Убрать значок благодарности"
          status={
            hideThanks
              ? "Сердечко скрыто"
              : "Сердечко «Поддержать проект» — в шапке рядом со справкой"
          }
          help={
            <p>
              Значок с сердечком ведёт на страницу, где можно оставить автору
              чаевые. Если он мешает — включите, и значок пропадёт из шапки и из
              меню. Больше ничего не меняется.
            </p>
          }
          control={
            <Switch
              checked={hideThanks}
              label="Убрать значок благодарности"
              onChange={(next) => setHideThanks(next)}
            />
          }
        />
      </div>

      <div className="card-tray card-pad">
        <SettingsSectionHeader icon={List} title="Лента операций" className="mb-1" />
        <p className="text-xs text-muted mb-3">Что видно в строках «Операций» и в шторке операций.</p>

        <SettingRow
          title="Запланированные в ленте"
          status={
            !feedPlanned
              ? "Не показываются — они есть в «Запланированных»"
              : feedPlannedMode === "inline"
                ? "В ленте среди операций — до конца выбранного периода"
                : "Строкой над лентой «Операций» — клик показывает одни планы"
          }
          help={
            <>
              <p>
                <strong>Строкой.</strong> Над лентой «Операций» стоит строка
                «Запланировано»: сколько запланированных операций Дзен-мани
                просрочено и сколько осталось до конца месяца, до конца года и
                всего. Клик по ней показывает ленту одних запланированных — все,
                какие есть, как «Будущие» в приложении.
              </p>
              <p>
                <strong>В ленте.</strong> Запланированные стоят прямо среди
                операций, на своих датах, и подчиняются тем же фильтрам. Сколько
                вперёд — решает период: за отчётный месяц видны планы до его
                конца, за год — до конца года, за всё время — все. В итоги ленты
                планы не входят — только проведённые операции.
              </p>
              <p>
                В обоих видах кнопкой «⋯» план можно сохранить как факт, связать
                с уже проведённой операцией, изменить или удалить.
              </p>
            </>
          }
          control={
            <Segmented
              label="Запланированные в ленте"
              value={feedPlanned ? feedPlannedMode : "off"}
              onChange={(v) => {
                if (v === "off") void setFeedPlanned(false);
                else {
                  void setFeedPlannedMode(v);
                  if (!feedPlanned) void setFeedPlanned(true);
                }
              }}
              options={[
                { value: "off" as const, label: "Скрыть", title: "Не показывать запланированные" },
                { value: "bar" as const, label: "Строкой", title: "Строкой «Запланировано» над лентой" },
                { value: "inline" as const, label: "В ленте", title: "Среди операций, до конца выбранного периода" },
              ]}
            />
          }
        />

        <SettingRow
          title="Отметка новых операций"
          status={
            newMark === "fill"
              ? "Строка подсвечена, слева полоска"
              : newMark === "strip"
                ? "Полоска по левому краю строки"
                : "Точка на значке категории"
          }
          help={
            <>
              <p>
                Так в лентах помечены операции, которые пришли из банка и ещё не
                открывались в Дзен-мани, и созданные здесь, но ещё не
                отправленные.
              </p>
              <p>
                <strong>Точка</strong> — маленький кружок на значке категории.{" "}
                <strong>Полоска</strong> — цветная черта во всю высоту строки у
                её левого края: на большом мониторе её видно сразу.{" "}
                <strong>Подсветка</strong> — та же полоска, и вся строка слегка
                закрашена её цветом: новые операции читаются одним блоком. Цвета
                те же:
                новые — цветом акцента, неотправленные — красным.
              </p>
            </>
          }
          control={
            <Segmented
              label="Отметка новых операций"
              value={newMark}
              onChange={(v) => void setNewMark(v)}
              options={[
                { value: "dot" as const, label: "Точка", title: "Точкой на значке категории" },
                { value: "strip" as const, label: "Полоска", title: "Полоской по левому краю строки" },
                { value: "fill" as const, label: "Подсветка", title: "Полоской и заливкой всей строки" },
              ]}
            />
          }
        />

        <SettingRow
          title="Столбец «Время»"
          status={timeColumn ? "Показывается перед «Счётом»" : "Скрыт — время видно в окне операции"}
          help={
            <p>
              В ленте «Операций» и в шторке операций можно показать время
              каждой операции — столбцом перед «Счётом». Удобно, когда за день
              много операций и важен их порядок. У операций, загруженных из
              файла выписки без времени, ячейка остаётся пустой.
            </p>
          }
          control={
            <Switch
              checked={timeColumn}
              label="Показывать столбец «Время»"
              onChange={(next) => setTimeColumn(next)}
            />
          }
        />

        <SettingRow
          title="Строка из выписки"
          status={
            statementLine
              ? "Показывается под контрагентом"
              : "Скрыта — только название контрагента"
          }
          help={
            <>
              <p>
                Под названием контрагента можно показывать то, что напечатал
                банк, — поле <InfoTerm>«В выписке»</InfoTerm> из редактора
                операции. Строка появляется только у операций с заполненным{" "}
                <InfoTerm>«Местом платежа»</InfoTerm> и только когда текст банка
                отличается от названия контрагента.
              </p>
              <p>
                Пригодится, когда банк печатает не то, что вы видите в
                контрагенте: у магазина в выписке может стоять номер терминала
                («MARKET 1234 MOSCOW»), а у перевода по СБП — тот, кому деньги
                ушли на самом деле. Если это только мешает — выключите, и в
                списках останется одно название.
              </p>
            </>
          }
          control={
            <Switch
              checked={statementLine}
              label="Показывать строку из выписки"
              onChange={(next) => setStatementLine(next)}
            />
          }
        />

        <SettingRow
          title="Длинные комментарии"
          status={
            commentWrap
              ? "До двух строк, с переносом по словам"
              : "В одну строку — остальное в подсказке"
          }
          help={
            <p>
              В лентах «Операций», «Без категории», «Удалённых», «Дубликатов» и в
              шторке операций длинный комментарий можно показывать в две
              строки — тогда видно, что в нём написано, но строки ленты
              получаются разной высоты. В одну строку лента ровнее, а полный
              текст — в подсказке при наведении.
            </p>
          }
          control={
            <Switch
              checked={commentWrap}
              label="Переносить длинные комментарии на вторую строку"
              onChange={(next) => setCommentWrap(next)}
            />
          }
        />

        <SettingRow
          title="Пересчёт в базовую валюту"
          status={
            amountInBase
              ? `Например: ${formatMoneyExample(100, exampleCurrency)} (${formatMoneyExample(9240, rates.base)})`
              : `Например: ${formatMoneyExample(100, exampleCurrency)}`
          }
          help={
            <p>
              Если операция не в базовой валюте, рядом с её суммой в скобках
              появится пересчёт по курсу на день операции. Работает в лентах
              операций и в шторке операций. Курс и его дата видны при
              наведении на сумму.
            </p>
          }
          control={
            <Switch
              checked={amountInBase}
              label="Показывать пересчёт в базовую валюту"
              onChange={(next) => setAmountInBase(next)}
            />
          }
        />

        <SettingRow
          title="Выделение строки кликом"
          status={
            rowClickSelect
              ? "Клик по операции отмечает её, двойной — открывает"
              : "Клик по операции ничего не делает: отмечать — галочкой, открывать — двойным кликом"
          }
          help={
            <p>
              В лентах операций — «Операции», «Без категории», «Дубликаты»,
              «Удалённые» и шторка операций — один клик по строке
              отмечает её для действий над выбранными. Если строки
              отмечаются случайно, когда вы просто кликаете по ленте,
              выключите: отмечать можно галочкой в начале строки, открывать
              операцию — двойным кликом, как и раньше.
            </p>
          }
          control={
            <Switch
              checked={rowClickSelect}
              label="Выделение строки кликом"
              onChange={(next) => setRowClickSelect(next)}
            />
          }
        />
      </div>

      <div className="card-tray card-pad">
        <SettingsSectionHeader icon={Table2} title="Таблицы и списки" className="mb-1" />
        <p className="text-xs text-muted mb-3">Размер текста, ширина столбцов и показ действий в строках.</p>

        <SettingRow
          title="Размер текста в таблицах"
          status={`${TABLE_FONT_LABELS[tableFontLevel]} (${tableFontLevel}/5)`}
          help={
            <p>
              Размер шрифта в списках операций: лента «Операции», поиск, окно
              операций, дубликаты, удалённые и подобные таблицы. Остальной
              интерфейс не меняется.
            </p>
          }
          control={
            <SettingRange
              value={tableFontLevel}
              min={1}
              max={5}
              onChange={(v) => setTableFontLevel(v as TableFontLevel)}
              ariaLabel="Размер текста в таблицах"
              valueText={TABLE_FONT_LABELS[tableFontLevel]}
              start={<span className="text-[12px]">А</span>}
              end={<span className="text-[18px]">А</span>}
            />
          }
        >
          {/* Живой пример — на той же CSS-переменной, что и таблицы, поэтому
              масштабируется прямо во время перетаскивания. */}
          <div className="mt-3 rounded-lg border border-border bg-panel2/40 px-3 py-2 flex items-center justify-between gap-3">
            <span
              className="text-muted truncate"
              style={{ fontSize: "var(--tbl-font)" }}
            >
              01.06.2026 · Ёлочка · Еда дома
            </span>
            <span
              className="tabular-nums font-medium text-expense whitespace-nowrap"
              style={{ fontSize: "var(--tbl-font)" }}
            >
              {formatMoneyExample(-1234, rates.base)}
            </span>
          </div>
        </SettingRow>

        <SettingRow
          title="Своя ширина столбцов"
          status={
            !columnResize
              ? "Выключено — ширины колонок подбираются сами"
              : customWidthTables > 0
                ? `Своя ширина — в ${formatNum(customWidthTables)} ${pluralRu(customWidthTables, [
                    "таблице",
                    "таблицах",
                    "таблицах",
                  ])}`
                : "Потяните границу между колонками в шапке любой таблицы"
          }
          help={
            <>
              <p>
                Когда настройка включена, между колонками в шапке
                таблиц и лент операций видны тонкие границы. Потяните границу
                мышью — две колонки по её сторонам поделят место между собой,
                остальные останутся на месте. Таблица всегда во всю ширину,
                прокрутки вбок нет.
              </p>
              <p className="mt-2">
                Ширины запоминаются для каждой таблицы отдельно и растут вместе
                с размером текста. Уже подписи и сумм колонку не сжать —
                заголовки и числа не обрезаются, а длинный текст сокращается
                многоточием и на вторую строку не переносится (кроме
                комментариев, если включены «Длинные комментарии»). Двойной
                клик по границе возвращает таблице ширины
                по умолчанию, а кнопка здесь — всем таблицам сразу. Границу
                можно двигать и с клавиатуры: Tab до неё, затем стрелки влево и
                вправо.
              </p>
            </>
          }
          control={
            <div className="flex items-center gap-3">
              {columnResize && customWidthTables > 0 && (
                <button
                  type="button"
                  className="btn-ghost text-xs"
                  onClick={resetColumnWidths}
                  aria-label="Сбросить ширины столбцов во всех таблицах"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden />
                  Сбросить
                </button>
              )}
              <Switch
                checked={columnResize}
                label="Своя ширина столбцов"
                onChange={(next) => setColumnResize(next)}
              />
            </div>
          }
        />

        <SettingRow
          title="Скрыть столбец действий"
          status={hideActionsColumn ? "Действия доступны из меню строки" : "Кнопки действий видны в таблицах"}
          help={
            <>
              <p>Скрывает столбец с кнопками действий, чтобы освободить место в списках операций, счетов, справочниках и других таблицах.</p>
              <p>Щёлкните правой кнопкой мыши по нужной строке. В меню появятся доступные для неё команды, например «Изменить», «Копировать» или «Удалить».</p>
              <p>В «Счетах» на месте столбца «Действия» появится «В аналитике». Значок глаза показывает, учитывается ли счёт в активном разрезе, и позволяет изменить это прямо в таблице.</p>
            </>
          }
          control={
            <Switch
              checked={hideActionsColumn}
              label="Скрыть столбец действий"
              onChange={(on) => {
                void setHideActionsColumn(on).catch(() => {
                  toast("Не удалось сохранить вид столбца действий.", { tone: "err" });
                });
              }}
            />
          }
        />
      </div>

      <div className="card-tray card-pad">
        <SettingsSectionHeader icon={Funnel} title="Фильтры" className="mb-1" />
        <p className="text-xs text-muted mb-3">Настройка работы глобального (общего) фильтра.</p>

        <SettingRow
          tourId="filters-mode"
          title="Панель фильтров"
          status={
            filtersMode === "button"
              ? "По кнопке в шапке — не занимает места"
              : "На странице — всегда на виду"
          }
          help={
            <>
              <p>
                <strong>По кнопке.</strong> Откройте панель кнопкой с ползунками
                в шапке. Точка на кнопке означает, что заданы фильтры.
              </p>
              <p className="mt-2">
                <strong>На странице.</strong> Панель видна над содержимым раздела.
              </p>
            </>
          }
          control={
            <Segmented
              label="Панель фильтров"
              value={filtersMode}
              onChange={(m) => setFiltersMode(m)}
              options={[
                { value: "button", label: "По кнопке" },
                { value: "page", label: "На странице" },
              ]}
            />
          }
        />

        <SettingRow
          title="Показывать фильтр «Теги»"
          status={showTagFilter
            ? "Показывается в панели фильтров"
            : tagHierarchyVisible
              ? "Показывается для категорий с #"
              : tagsSelected ? "Показывается, пока выбраны теги" : "Скрыт"}
          help={
            <p>
              Фильтр отбирает операции по хэштегам из комментариев или по вторым категориям.
              Если выбрать несколько тегов, достаточно совпадения с одним из них.
              Источник можно изменить в <Link to={TAG_MODE_SETTINGS} className="text-accent hover:underline">настройке «Теги операций»</Link>.
            </p>
          }
          control={
            <Switch
              checked={showTagFilter}
              onChange={(on) => void setShowTagFilter(on)}
              label="Показывать фильтр «Теги»"
            />
          }
        />

        <SettingRow
          title={HASH_CATEGORY_SETTING_LABEL}
          status={secondCategoriesMode
            ? separateHashCategories ? "Скрыты из «Категорий» и видны деревом в «Тегах»" : "Видны в фильтре «Категории»"
            : <>
                Выберите «Вторые категории» в настройке{" "}
                <Link to={TAG_MODE_SETTINGS} className="text-accent hover:underline">«Теги операций»</Link>
              </>}
          help={
            <p>
              Категории с # в начале названия и их подкатегории скрываются из
              фильтра «Категории». Фильтр «Теги» показывает их деревом и позволяет
              выбрать целую ветку или отдельную подкатегорию.
            </p>
          }
          control={
            <Switch
              checked={tagHierarchyVisible}
              disabled={!secondCategoriesMode}
              onChange={(on) => void setSeparateHashCategories(on)}
              label={HASH_CATEGORY_SETTING_LABEL}
            />
          }
        />

        <SettingRow
          title="Запоминать фильтры"
          status={
            rememberFilters
              ? "Сохраняются между сессиями"
              : "Ручной выбор сбрасывается"
          }
          help={
            <>
              <p>
                После перезагрузки восстановятся фильтры и текст поиска,
                заданные без пресета. Ручной выбор также войдёт в резервную копию.
              </p>
              <p>
                Активный пресет восстанавливается отдельно. Чтобы вернулись
                и его даты, включите «Сохранять вместе с периодом» при сохранении.
              </p>
            </>
          }
          control={
            <Switch
              checked={rememberFilters}
              label="Запоминать фильтры между сессиями"
              onChange={(next) => setRememberFilters(next)}
            />
          }
        />

        {/* Совместный доступ: сама настройка про то, ЧТО показывать, поэтому
            живёт здесь, а не рядом со списком участников.

            На личном аккаунте строка остаётся, но не работает: убирать её
            совсем — значит скрывать от человека, что такая возможность вообще
            есть. А без второго участника прятать не у кого. Нет синхронизации
            с Дзен-мани вовсе (`membersCount === 0`) — тогда строки нет: речь о
            чужих счетах в чужом сервисе, к выписке из файла это не относится. */}
        {membersCount > 0 && (
          <SettingRow
            title="Скрывать чужие личные счета"
            status={
              membersCount < 2
                ? "Доступно на общем аккаунте: сейчас в аккаунте вы один"
                : membersOwnerId == null
                  ? "Начнёт действовать, когда вы отметите себя в «Данных»"
                  : hideForeignMembers
                    ? "Операции по личным счетам других участников скрыты"
                    : "Видны операции по всем счетам, включая чужие личные"
            }
            help={
              <>
                <p>
                  Скрывает операции по личным счетам других участников общего
                  аккаунта Дзен-мани. Ваши личные и общие счета видны.
                </p>
                <p>Чтобы включить настройку, отметьте себя на вкладке «Данные».</p>
              </>
            }
            control={
              <Switch
                // Показываем ДЕЙСТВУЮЩЕЕ состояние, а не сохранённое: пока
                // прятать не у кого или человек не отметил себя, не скрыто
                // ничего — и переключатель во «включено» противоречил бы и
                // подписи под ним, и тому, что видно в данных.
                checked={membersCount > 1 && membersOwnerId != null && hideForeignMembers}
                disabled={membersCount < 2 || membersOwnerId == null}
                label="Скрывать личные счета других участников"
                onChange={(next) => setHideForeignMembers(next)}
              />
            }
          />
        )}
      </div>

    </>
  );
}
