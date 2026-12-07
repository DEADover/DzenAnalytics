import { connectZen, expect, test } from "./harness";

test("CSV можно выбрать с клавиатуры, а сведения о загрузке доступны в локальных данных", async ({ page }) => {
  await page.goto("/settings?tab=source&source=csv");
  const choose = page.getByRole("button", { name: /Выберите CSV-файл/ });
  const input = page.getByRole("region", { name: "Источник CSV" }).locator('input[type="file"]');
  const initialBox = await choose.boundingBox();
  await input.setInputFiles({ name: "empty.csv", mimeType: "text/csv", buffer: Buffer.from("date;income") });
  await expect(page.locator("[data-toast]")).toContainText("В файле не нашлось ни одной операции");
  expect(await choose.boundingBox()).toEqual(initialBox);
  const picker = page.waitForEvent("filechooser");
  await choose.press("Enter");
  await (await picker).setFiles({
    name: "test.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([
      "date;income;incomeAccountName;incomeCurrencyShortTitle;outcome;outcomeAccountName;outcomeCurrencyShortTitle",
      "2026-10-10;100;Карта;RUB;0;Карта;RUB",
    ].join("\n")),
  });
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("[data-toast]")).toContainText("Загружено 1 операция");
  await page.goto("/settings?tab=source&source=csv");
  const files = page.getByRole("region", { name: "Файлы и хранение" });
  const local = files.getByText("Локальные данные", { exact: true });
  await expect(files.getByText("1 операция", { exact: true })).toBeVisible();
  const clear = files.getByRole("button", { name: "Очистить локальные данные" });
  await expect(clear).toBeHidden();
  await local.click();
  await expect(files.getByText("CSV-файл", { exact: true })).toBeVisible();
  await expect(clear).toBeVisible();
  await clear.click();
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(local).toBeVisible();
});

test("импорт из Excel открывается в разделе файлов и выдаёт шаблон", async ({ page }) => {
  await connectZen(page, "/settings?tab=source");
  const files = page.getByRole("region", { name: "Файлы и хранение" });
  const download = files.getByRole("button", { name: "Скачать шаблон" });
  await expect(download).toBeHidden();
  const excel = files.locator("summary").filter({ hasText: "Импорт из Excel" });
  const accounts = page.locator("#accounts");
  await excel.press("Enter");
  await accounts.locator("summary").press("Space");
  await expect(accounts.getByRole("button", { name: "Добавить" })).toBeVisible();
  const titleBox = await excel.getByText("Импорт из Excel").boundingBox();
  const buttonBox = await download.boundingBox();
  expect(Math.abs(titleBox!.x - buttonBox!.x)).toBeLessThanOrEqual(1);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ fullPage: true, animations: "disabled", path: `${process.env.E2E_SHOTS}/files-accounts-expanded.png` });
  }
  await accounts.locator("summary").press("Space");
  const file = page.waitForEvent("download");
  await download.click();
  expect((await file).suggestedFilename()).toMatch(/\.xlsx$/i);
});
