import type { Page } from "@playwright/test";
import { connectZen, expect, test, type FakeZen } from "./harness";

const panelOf = (page: Page) => page.locator('[data-tour="filters"]');
const filterMenu = (page: Page) => panelOf(page).getByTitle("Фильтры", { exact: true });
const hierarchySetting = (page: Page) =>
  page.getByRole("switch", { name: "Переносить категории с # в фильтр «Теги»", exact: true });

async function saveFilter(page: Page, name: string, withPeriod = false) {
  await filterMenu(page).click();
  await page.getByRole("button", { name: /Сохранить как/ }).click();
  await page.getByPlaceholder("Имя фильтра").fill(name);
  if (withPeriod) await page.getByRole("checkbox", { name: "Сохранять вместе с периодом" }).check();
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(filterMenu(page)).toContainText(name);
}

for (const [section, route] of [["Тренды", "/trends"], ["Cash-flow", "/cashflow"]]) {
  test(`${section}: общий сброс возвращает отчётный месяц после локального сдвига`, async ({ page }) => {
    await connectZen(page, route);
    const panel = panelOf(page);
    const dates = panel.locator("div.seg-track").filter({ hasText: /\d\d\.\d\d\.\d\d/ }).first();
    const presets = panel.getByRole("group", { name: "Период" });
    await presets.getByRole("button", { name: "365 дней", exact: true }).click();
    await page.getByRole("button", { name: "30 дней", exact: true }).click();
    await dates.getByRole("button").first().click();
    const shiftedDates = await dates.innerText();

    const reset = panel.getByRole("button", { name: "Сбросить все фильтры" });
    await expect(reset).toBeEnabled();
    await reset.click();
    await expect(presets.getByRole("button", { name: "Отчётный месяц" })).toHaveAttribute("aria-pressed", "true");
    await expect(dates).not.toHaveText(shiftedDates, { useInnerText: true });
    await expect(reset).toBeDisabled();
  });

  test(`${section}: фильтр возвращает сдвинутый период и условия после перезагрузки и бэкапа`, async ({ page }) => {
    await connectZen(page, route);
    const panel = panelOf(page);
    const extra = panel.getByTitle("Дополнительные фильтры", { exact: true });
    const dates = panel.locator("div.seg-track").filter({ hasText: /\d\d\.\d\d\.\d\d/ }).first();
    await panel.getByRole("group", { name: "Период" }).getByRole("button", { name: "365 дней", exact: true }).click();
    await page.getByRole("button", { name: "30 дней", exact: true }).click();
    await dates.getByRole("button").first().click();
    const expectedDates = await dates.innerText();
    await extra.click();
    await page.getByPlaceholder("От", { exact: true }).fill("100");
    await page.getByRole("checkbox", { name: "Только новые", exact: true }).check();
    await page.keyboard.press("Escape");
    await saveFilter(page, "Предыдущие 30 дней", true);

    await extra.click();
    await page.getByRole("checkbox", { name: "Только новые", exact: true }).uncheck();
    await page.keyboard.press("Escape");
    await filterMenu(page).click();
    const update = page.getByRole("button", { name: "Обновить «Предыдущие 30 дней»" });
    await expect(update).toBeEnabled();
    await filterMenu(page).click();

    await page.evaluate(async () => {
      const lib = (name: string) => "/src/lib/" + name + ".ts";
      const backup = (await import(/* @vite-ignore */ lib("backup"))) as typeof import("../src/lib/backup");
      const db = (await import(/* @vite-ignore */ lib("db"))) as typeof import("../src/lib/db");
      const json = JSON.stringify(await backup.buildBackupPayload());
      await db.saveJSON("savedViews", []);
      await backup.restoreBackupPayload(backup.parseAndValidateBackup(json));
    });
    await page.reload();
    await expect(filterMenu(page)).toHaveText("Предыдущие 30 дней");
    await expect(dates).toHaveText(expectedDates, { useInnerText: true });
    await expect(extra).toContainText("2");
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByPlaceholder("Команда / страница / категория / получатель…").fill("Предыдущие 30 дней");
    await page.locator("[data-exit-panel]").getByRole("button", { name: "Предыдущие 30 дней", exact: true }).click();
    await expect(dates).toHaveText(expectedDates, { useInnerText: true });
    await expect(extra).toContainText("2");

    await filterMenu(page).click();
    await page.getByRole("button", { name: "Без фильтрации", exact: true }).click();
    await extra.click();
    await expect(page.getByPlaceholder("От", { exact: true })).toHaveValue("");
    await expect(page.getByRole("checkbox", { name: "Только новые", exact: true })).not.toBeChecked();
    await expect(dates).toHaveText(expectedDates, { useInnerText: true });
    await page.reload();
    await expect(filterMenu(page)).toHaveText("Без фильтрации");
    await expect(dates).not.toHaveText(expectedDates, { useInnerText: true });
  });
}

test("фильтр тегов сохраняет источник и отбирает операции после смены настройки", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((tx) => tx.outcome > 0 && tx.income === 0)!;
    const operation = (id: string, payee: string, tag: string[], comment = "", account = "acc-tbank") => ({
      ...sample, id, date: "2026-10-10", payee, tag, comment,
      outcomeAccount: account,
      outcomeInstrument: diff.account.find((a) => a.id === account)!.instrument,
    });
    return {
      ...diff,
      account: diff.account.map((a) => a.id === "acc-usd" ? { ...a, role: 2 } : a),
      transaction: [
        operation("filter-hash", "По хэштегу", ["tag-food"], "#Дом"),
        operation("filter-fx", "По хэштегу в USD", ["tag-food"], "#Дом", "acc-usd"),
        operation("filter-primary", "Основная категория", ["tag-home"]),
        operation("filter-third", "Третья категория", ["tag-food", "tag-cafe", "tag-home"]),
      ],
    };
  };
  await connectZen(page, "/settings?tab=interface");
  const visibility = page.getByRole("switch", { name: "Показывать фильтр «Теги»" });
  const goToTransactions = () => page.getByRole("banner").getByRole("link", { name: "Операции", exact: true }).click();
  await visibility.click();
  await expect(visibility).toBeChecked();
  await goToTransactions();
  const panel = panelOf(page);
  const tags = panel.getByRole("button", { name: /^Теги:/ });
  const currency = panel.getByRole("button", { name: /^Валюта:/ });
  const members = panel.getByRole("button", { name: /^Участники:/ });
  const search = panel.getByRole("combobox", { name: "Фильтр: получатель, комментарий" });
  await expect(tags).toBeVisible();
  await expect(currency).toBeVisible();
  await expect(members).toBeVisible();
  const setTags = (count: number) => page.evaluate(async (size) => {
    const w = window as unknown as {
      __store: (name: string) => Promise<typeof import("../src/store/useFiltersStore")>;
    };
    const { useFiltersStore } = await w.__store("useFiltersStore");
    const selection = size ? ["Дом", ...Array.from({ length: size - 1 }, (_, i) => "тег-" + i)] : [];
    useFiltersStore.getState().setTagFilter(new Set(selection), "hashtags");
  }, count);
  await setTags(999);
  const maxCount = tags.getByText("999 из 999", { exact: true });
  await expect(maxCount).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const boxes = await Promise.all([currency, tags, members, search].map((control) => control.boundingBox()));
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i - 1]!.x).toBeLessThan(boxes[i]!.x);
      expect(Math.abs(boxes[i - 1]!.y - boxes[i]!.y)).toBeLessThan(2);
    }
    expect(await maxCount.evaluate((span) => {
      const label = span.parentElement!;
      return label.scrollWidth - label.clientWidth;
    })).toBe(0);
  }
  await setTags(0);

  await tags.press("Enter");
  const tagSearch = page.getByPlaceholder("Поиск тега", { exact: true });
  await expect(tagSearch).toBeFocused();
  // Событие прокрутки может прийти уже после открытия, когда кнопка на месте.
  await page.evaluate(() => document.dispatchEvent(new Event("scroll")));
  await expect(tags).toHaveAttribute("aria-expanded", "true");
  await tagSearch.fill("Дом");
  const hashtag = page.getByRole("checkbox", { name: "#Дом", exact: true });
  await expect(hashtag).not.toBeChecked();
  await hashtag.press("Space");
  await expect(hashtag).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(tags).toBeFocused();
  const rows = page.locator(".op-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "По хэштегу" })).toHaveCount(2);
  await saveFilter(page, "Дом по хэштегу");

  await page.goto("/settings?tab=processing");
  await page.getByRole("button", { name: "Вторые категории", exact: true }).click();
  await page.getByRole("tab", { name: "Оформление", exact: true }).click();
  await expect(visibility).toBeChecked();
  await visibility.click();
  await goToTransactions();
  await expect(filterMenu(page)).toHaveText("Дом по хэштегу");
  await expect(tags).toBeVisible();
  await expect(rows.filter({ hasText: "По хэштегу" })).toHaveCount(2);
  await tags.click();
  await expect(page.getByText("Хэштеги из комментариев", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: "Сбросить все фильтры" }).click();
  await expect(tags).toHaveCount(0);
  await expect(rows).toHaveCount(4);
});

function prepareTagHierarchy(zen: FakeZen) {
  zen.patchFull = (diff) => {
    const tag = diff.tag[0]!;
    const sample = diff.transaction.find((tx) => tx.outcome > 0 && tx.income === 0)!;
    const operation = (id: string, payee: string, tags: string[], outcome: number) => ({
      ...sample, id, date: "2026-10-10", payee, tag: tags, outcome, income: 0,
    });
    return {
      ...diff,
      tag: [
        ...diff.tag,
        { ...tag, id: "trip", title: "#Поездка", parent: null },
        { ...tag, id: "ticket", title: "#Билеты", parent: "trip" },
        { ...tag, id: "hotel", title: "#Отели", parent: "trip" },
        { ...tag, id: "gifts", title: "#Сувениры", parent: "trip" },
        { ...tag, id: "refund", title: "#Вернуть", parent: "tag-food" },
      ],
      transaction: [
        operation("hierarchy-ticket", "Железнодорожные билеты", ["tag-transport", "ticket"], 7200),
        operation("hierarchy-hotel", "Отель у моря", ["hotel"], 14500),
        operation("hierarchy-trip", "Страховка поездки", ["tag-home", "trip"], 900),
        operation("hierarchy-food", "Супермаркет", ["tag-food", "refund"], 2750),
      ],
    };
  };
}

test("категории с решёткой выбираются веткой или подкатегорией в фильтре «Теги»", async ({ page, zen }) => {
  prepareTagHierarchy(zen);
  await connectZen(page, "/settings?tab=processing");
  await page.getByRole("button", { name: "Вторые категории", exact: true }).click();
  await page.getByRole("tab", { name: "Оформление", exact: true }).click();
  const setting = hierarchySetting(page);
  await expect(setting).not.toBeChecked();
  await setting.click();
  await expect(setting).toBeChecked();
  if (process.env.E2E_SHOTS) {
    await setting.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/tag-filter-setting.png`, animations: "disabled" });
  }

  await page.getByRole("banner").getByRole("link", { name: "Операции", exact: true }).click();
  const panel = panelOf(page);
  const categories = panel.getByRole("button", { name: /^Категории:/ });
  await categories.click();
  const categorySearch = page.getByPlaceholder("Поиск категории и подкатегории");
  const categoryMenu = page.locator("[data-popover-surface]").filter({ has: categorySearch });
  await categorySearch.fill("#");
  await expect(categoryMenu.getByText("Ничего не найдено", { exact: true })).toBeVisible();
  await categorySearch.fill("Продукты");
  await expect(categoryMenu.getByText("Продукты", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  const tags = panel.getByRole("button", { name: /^Теги:/ });
  const rows = page.locator(".op-row");
  await expect(rows).toHaveCount(4);
  await tags.click();
  const trip = page.getByRole("checkbox", { name: "#Поездка", exact: true });
  await trip.check();
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "Отель у моря" })).toBeVisible();
  await expect(rows.filter({ hasText: "Страховка поездки" })).toBeVisible();
  const branch = trip.locator("xpath=ancestor::label").getByRole("button", { name: "Показать 3 подтега" });
  await branch.click();
  const ticket = page.getByRole("checkbox", { name: "#Поездка / #Билеты", exact: true });
  const hotel = page.getByRole("checkbox", { name: "#Поездка / #Отели", exact: true });
  await expect(ticket).toBeChecked();
  await expect(hotel).toBeChecked();
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/tag-filter-hierarchy.png`, animations: "disabled" });
  }
  await trip.uncheck();
  await ticket.check();
  await expect(tags).toContainText("1 из");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Железнодорожные билеты");
  await page.keyboard.press("Escape");
  await saveFilter(page, "Билеты в поездке");
  await page.reload();
  await expect(filterMenu(page)).toHaveText("Билеты в поездке");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Железнодорожные билеты");

  await page.goto("/settings?tab=interface");
  await expect(setting).toBeChecked();
  await setting.click();
  await page.getByRole("banner").getByRole("link", { name: "Операции", exact: true }).click();
  await categories.click();
  await categorySearch.fill("#Поездка");
  await expect(categoryMenu.getByText("#Поездка", { exact: true })).toBeVisible();
});

test("старый пресет с тегом в категориях сохраняет операции после включения дерева и перезагрузки", async ({ page, zen }) => {
  prepareTagHierarchy(zen);
  await connectZen(page, "/settings?tab=processing");
  await page.getByRole("button", { name: "Вторые категории", exact: true }).click();
  const goToTransactions = () => page.getByRole("banner").getByRole("link", { name: "Операции", exact: true }).click();
  await goToTransactions();

  const categories = panelOf(page).getByRole("button", { name: /^Категории:/ });
  const categorySearch = page.getByPlaceholder("Поиск категории и подкатегории");
  const categoryMenu = page.locator("[data-popover-surface]").filter({ has: categorySearch });
  const rows = page.locator(".op-row");
  await categories.click();
  await categoryMenu.getByRole("button", { name: "Снять все", exact: true }).click();
  await categorySearch.fill("#Билеты");
  await categoryMenu.getByRole("checkbox", { name: "Выбрать подкатегорию", exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Железнодорожные билеты");
  await saveFilter(page, "Билеты по категориям");

  await page.goto("/settings?tab=interface");
  await hierarchySetting(page).click();
  await goToTransactions();
  await expect(categories).toContainText("С тегами");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Железнодорожные билеты");

  await page.reload();
  await expect(filterMenu(page)).toHaveText("Билеты по категориям");
  const summary = categories.getByText("С тегами", { exact: true });
  await expect(summary).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(await summary.evaluate((span) => span.parentElement!.scrollWidth - span.parentElement!.clientWidth)).toBe(0);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Железнодорожные билеты");
  await categories.click();
  await categorySearch.fill("#Билеты");
  await expect(categoryMenu.getByText("Ничего не найдено", { exact: true })).toBeVisible();
  await expect(categoryMenu.getByText("Отбор учитывает скрытые категории с #", { exact: true })).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await categorySearch.fill("");
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/tag-filter-legacy-preset.png`, animations: "disabled" });
  }
  await categoryMenu.getByRole("button", { name: "Выбрать все", exact: true }).click();
  await expect(rows).toHaveCount(4);
});

test("старый пресет «всё кроме тега с #» сохраняет исключение после включения дерева и перезагрузки", async ({ page, zen }) => {
  prepareTagHierarchy(zen);
  await connectZen(page, "/settings?tab=processing");
  await page.getByRole("button", { name: "Вторые категории", exact: true }).click();
  const goToTransactions = () => page.getByRole("banner").getByRole("link", { name: "Операции", exact: true }).click();
  await goToTransactions();

  const categories = panelOf(page).getByRole("button", { name: /^Категории:/ });
  const categorySearch = page.getByPlaceholder("Поиск категории и подкатегории");
  const categoryMenu = page.locator("[data-popover-surface]").filter({ has: categorySearch });
  const rows = page.locator(".op-row");
  await expect(rows).toHaveCount(4);
  await categories.click();
  await categorySearch.fill("#Билеты");
  await categoryMenu.getByRole("checkbox", { name: "Выбрать подкатегорию", exact: true }).uncheck();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "Железнодорожные билеты" })).toHaveCount(0);
  const resultRows = async () => (await rows.allTextContents()).sort();
  const remaining = await resultRows();
  await saveFilter(page, "Всё кроме билетов");

  // Версия до появления новой настройки сохраняла только список галочек.
  await page.evaluate(async () => {
    const path = "/src/lib/db.ts";
    const db = (await import(/* @vite-ignore */ path)) as typeof import("../src/lib/db");
    const views = await db.loadJSON<{ categoryFilterScope?: string }[]>("savedViews");
    await db.saveJSON("savedViews", views?.map(({ categoryFilterScope: _scope, ...view }) => view));
  });
  await page.goto("/settings?tab=interface");
  await hierarchySetting(page).click();
  await goToTransactions();
  await expect(categories).toContainText("С тегами");
  await expect.poll(resultRows).toEqual(remaining);

  await page.reload();
  await expect(filterMenu(page)).toHaveText("Всё кроме билетов");
  await expect(categories).toContainText("С тегами");
  await expect.poll(resultRows).toEqual(remaining);
  await categories.click();
  await categorySearch.fill("#Билеты");
  await expect(categoryMenu.getByText("Ничего не найдено", { exact: true })).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await categorySearch.fill("");
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/tag-filter-legacy-exclusion.png`, animations: "disabled" });
  }
});

test("пресет с веткой тегов сохраняет операции после выключения дерева и перезагрузки", async ({ page, zen }) => {
  prepareTagHierarchy(zen);
  await connectZen(page, "/settings?tab=interface");
  const setting = hierarchySetting(page);
  await expect(setting).toBeDisabled();
  const sourceLink = page.getByRole("link", { name: "«Теги операций»", exact: true });
  await expect(sourceLink).toHaveAttribute("href", "/settings?tab=processing#operation-tags");
  await page.getByRole("button", { name: "Показывать фильтр «Теги» — подробнее", exact: true }).click();
  await expect(page.getByText(/Фильтр отбирает операции по хэштегам из комментариев или по вторым категориям/)).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/tag-filter-help.png`, animations: "disabled" });
  }
  await page.keyboard.press("Escape");
  if (process.env.E2E_SHOTS) {
    await setting.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/tag-filter-setting-disabled.png`, animations: "disabled" });
  }
  await sourceLink.click();
  await expect(page).toHaveURL(/tab=processing#operation-tags$/);
  const tagMode = page.locator("#operation-tags");
  await expect(tagMode).toBeInViewport();
  await tagMode.getByRole("button", { name: "Вторые категории", exact: true }).click();
  await page.getByRole("tab", { name: "Оформление", exact: true }).click();
  await expect(setting).toBeEnabled();
  const goToTransactions = () => page.getByRole("banner").getByRole("link", { name: "Операции", exact: true }).click();
  await setting.click();
  await expect(setting).toBeChecked();
  await goToTransactions();

  const tags = panelOf(page).getByRole("button", { name: /^Теги:/ });
  const rows = page.locator(".op-row");
  const resultRows = async () => (await rows.allTextContents()).sort();
  await tags.click();
  await page.getByRole("checkbox", { name: "#Поездка", exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "Отель у моря" })).toBeVisible(); // #Отели — основная категория
  await expect(rows.filter({ hasText: "Железнодорожные билеты" })).toBeVisible(); // #Билеты — вторая категория
  await expect(rows.filter({ hasText: "Страховка поездки" })).toBeVisible(); // #Поездка без подкатегории
  const remaining = await resultRows();
  await saveFilter(page, "Вся поездка");

  await page.goto("/settings?tab=interface");
  await setting.click();
  await expect(setting).not.toBeChecked();
  await goToTransactions();
  await expect.poll(resultRows).toEqual(remaining);

  await page.reload();
  await expect(filterMenu(page)).toHaveText("Вся поездка");
  await expect.poll(resultRows).toEqual(remaining);
  await tags.click();
  await expect(page.getByRole("checkbox", { name: "#Поездка / #Отели", exact: true })).toBeChecked();
  await expect(page.getByRole("button", { name: "Показать 3 подтега", exact: true })).toHaveCount(0);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/tag-filter-branch-setting-off.png`, animations: "disabled" });
  }
});
