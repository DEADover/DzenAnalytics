/**
 * Журнал синхронизаций: итог записи («Без изменений», «+N новых/изменённых»,
 * «Отправлено: N») — своим столбцом «Результат», а не хвостом к типу.
 */
import { test, expect, connectZen } from "./harness";

test("журнал: тип и результат — разными столбцами, в одну строку", async ({ page }) => {
  await connectZen(page, "/settings");
  const debug = page.getByRole("region", { name: "Отладка" });
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  await expect(journal).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ width: 1280, height: 900 });
  await journal.press("Space");
  await expect(journal).toHaveAttribute("aria-expanded", "true");
  const table = page.locator("table", { has: page.getByRole("columnheader", { name: /Результат/ }) });
  await expect(table).toBeVisible();
  const row = table.locator("tbody tr").first();
  const cells = row.locator("td");
  await expect(cells.nth(0)).toHaveText(/синхронизация/i);
  await expect(cells.nth(1)).not.toHaveText(/синхронизация/i);
  const clear = debug.getByRole("button", { name: "Очистить", exact: true });
  const debugBox = (await debug.boundingBox())!;
  const clearBox = (await clear.boundingBox())!;
  expect(clearBox.x + clearBox.width).toBeLessThanOrEqual(debugBox.x + debugBox.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await page.setViewportSize({ width: 1440, height: 900 });
  const lastColumn = (await table.getByRole("columnheader", { name: "Статус" }).boundingBox())!;
  const bounds = (await debug.boundingBox())!;
  expect(lastColumn.x + lastColumn.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
  // Ни одна ячейка строки не переносится на вторую строку.
  const heights = await cells.evaluateAll((tds) => tds.map((td) => Math.round(td.getBoundingClientRect().height)));
  expect(new Set(heights).size).toBe(1);
  await page.reload();
  await expect(journal).toHaveAttribute("aria-expanded", "true");
  await expect(table).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ fullPage: true, animations: "disabled", path: `${process.env.E2E_SHOTS}/sync-log.png` });
  }
});

test("история синхронизаций доступна в разделе отладки после отключения", async ({ page }) => {
  await connectZen(page, "/settings?tab=source&source=api");
  const source = page.getByRole("region", { name: "Источник данных", exact: true });
  const debug = page.getByRole("region", { name: "Отладка" });
  const disconnect = source.getByRole("button", { name: "Отключить", exact: true });
  await disconnect.click();
  await page.getByRole("dialog").getByRole("button", { name: "Отключить", exact: true }).click();
  await expect(source.getByText(/Подключите аккаунт/)).toBeVisible();

  await page.reload();
  await expect(debug).toBeVisible();
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  await expect(debug.getByText("Диагностика синхронизации")).toHaveCount(0);
  await expect(disconnect).toBeHidden();
  await journal.click();
  const table = debug.getByRole("table");
  await expect(table.getByRole("columnheader", { name: /Результат/ })).toBeVisible();
  await expect(table.locator("tbody tr").first().locator("td").first()).toHaveText(/синхронизация/i);
});
