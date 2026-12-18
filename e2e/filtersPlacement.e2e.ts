import type { Locator, Page } from "@playwright/test";
import { test, expect, connectZen } from "./harness";

test.use({ reducedMotion: "reduce" });

const widths = [1512, 1280, 1366, 1399, 1400, 1920, 1024, 1440];

async function layout(page: Page, content: Locator) {
  const filters = page.locator('[data-tour="filters"]');
  await expect(content).toBeVisible();
  const header = (await page.locator("main h1").locator("xpath=ancestor::div[contains(@class,'-mb-3')][1]").boundingBox())!;
  const panel = (await filters.boundingBox())!;
  const more = (await filters.getByText("Дополнительно", { exact: true }).boundingBox())!;
  const start = (await content.boundingBox())!;
  // На узком экране кнопки шапки могут занять вторую строку.
  return {
    headerY: header.y,
    before: panel.y - header.y - header.height,
    panelHeight: panel.height,
    moreY: more.y - panel.y,
    after: start.y - panel.y - panel.height,
  };
}

async function shot(page: Page, name: string) {
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(5, 5);
    await page.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/${name}.png` });
  }
}

test("Главная, Операции, Счета и Категории сохраняют положение заголовка, фильтров и начала содержимого", async ({ page }) => {
  await connectZen(page, "/");
  await page.getByRole("button", { name: "Настроить главную" }).first().click();
  await page.getByRole("switch", { name: "Фильтры", exact: true }).click();
  await page.getByRole("switch", { name: "Выбор месяца", exact: true }).click();
  await page.getByRole("button", { name: "Готово" }).click();
  const open = async (name: string) => {
    await page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  };
  const summary = page.locator(".accounts-summary");
  const totals = page.locator("main .tray").filter({ has: page.locator(".stat-num") }).first();
  await open("Счета");
  await page.getByRole("radio", { name: "График справа" }).click();
  const widgets = page.locator('[data-tour="widgets"]');
  for (const width of widths) {
    await page.setViewportSize({ width, height: 750 });
    await page.getByRole("tab", { name: "Капитал" }).click();
    const capital = await layout(page, summary);
    await page.getByRole("tab", { name: "Движение" }).click();
    expect.soft(await layout(page, summary), `Движение, ${width}`).toEqual(capital);
    if (width === 1280) await shot(page, "nav-accounts");
    await open("Категории");
    expect.soft(await layout(page, page.locator("main .card-tray.card-pad").first()), `Категории, ${width}`).toEqual(capital);
    if (width === 1280) await shot(page, "nav-categories");
    await open("Операции");
    expect.soft(await layout(page, totals), `Операции, ${width}`).toEqual(capital);
    if (width === 1280) await shot(page, "nav-transactions");
    await open("Главная");
    await expect(page.getByRole("group", { name: "Выбор месяца на главной" })).toBeVisible();
    expect.soft(await layout(page, widgets), `Главная, ${width}`).toEqual(capital);
    if (width === 1280) await shot(page, "nav-home");
    await open("Счета");
  }
  const accounts = await layout(page, summary);
  await open("Главная");
  await page.getByRole("button", { name: "Настроить главную" }).first().click();
  await page.getByRole("switch", { name: "Выбор месяца", exact: true }).click();
  await page.getByRole("button", { name: "Готово" }).click();
  await expect(page.getByRole("group", { name: "Выбор месяца на главной" })).toHaveCount(0);
  expect(await layout(page, widgets)).toEqual(accounts);
});

const filteredSections = [
  "report", "dynamics", "trends", "cashflow", "compare", "top", "counterparties", "calendar",
  "sankey", "digest", "50-30-20", "uncategorized", "anomalies", "tags", "wordcloud", "trash",
];

for (const width of widths) {
  test(`Разделы «Ещё» с общими фильтрами сохраняют отступы «Операций» при ширине ${width}`, async ({ page, zen }) => {
    // В пустой корзине нет панели.
    zen.patchFull = diff => ({
      ...diff,
      transaction: [...diff.transaction, { ...diff.transaction[0], id: "trash-test", deleted: true }],
    });
    await page.setViewportSize({ width, height: 750 });
    await connectZen(page, "/transactions");
    const content = page.locator('main :has(> [data-tour="filters"]) ~ :visible').first();
    const reference = await layout(page, content);
    expect(reference.after).toBe(24);
    if (width >= 1280 && width < 1400) {
      const filters = page.locator('[data-tour="filters"]');
      const extra = (await filters.getByTitle("Дополнительные фильтры", { exact: true }).boundingBox())!;
      const period = (await filters.getByText("Отчётный месяц", { exact: true }).first().boundingBox())!;
      const search = (await filters.getByPlaceholder(/Фильтр: получатель/).boundingBox())!;
      expect(extra.y + extra.height).toBeLessThan(period.y);
      expect(period.y + period.height).toBeLessThan(search.y);
    }
    for (const section of filteredSections) {
      await page.getByRole("navigation").getByRole("button", { name: "Ещё", exact: true }).click();
      await page.locator(`a[href="/${section}"]:visible`).click();
      await expect(page).toHaveURL(url => url.pathname === "/" + section);
      expect.soft(await layout(page, content), section).toEqual(reference);
      if (width === 1024 && section === "anomalies") {
        await shot(page, "nav-anomalies");
        await page.getByRole("tab", { name: /Всплески по категориям/ }).click();
        expect.soft(await layout(page, content), "Всплески").toEqual(reference);
      }
      if (width === 1280 && ["report", "calendar", "tags"].includes(section)) {
        await shot(page, "nav-" + section);
      }
    }
  });
}
