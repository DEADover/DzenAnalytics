/**
 * Восстановление из бэкапа пишет операции и настройки ОДНОЙ транзакцией в
 * настоящую IndexedDB: либо всё, либо ничего. Модульные тесты круга бэкапа
 * работают с подменой хранилища и этого не видят.
 */
import { test, expect, connectZen } from "./harness";

test("бэкап: круг через настоящее хранилище возвращает операции, курсы и настройки", async ({ page }) => {
  await connectZen(page, "/transactions");
  const result = await page.evaluate(async () => {
    type Backup = {
      buildBackupPayload: () => Promise<unknown>;
      parseAndValidateBackup: (json: string) => Record<string, unknown>;
      restoreBackupPayload: (dump: Record<string, unknown>) => Promise<void>;
    };
    type Db = {
      loadTransactions: () => Promise<unknown[]>;
      clearTransactions: () => Promise<void>;
      loadRates: () => Promise<unknown>;
      loadJSON: (k: string) => Promise<unknown>;
      saveJSON: (k: string, v: unknown) => Promise<void>;
    };
    // Адрес собираем строкой: это модуль приложения в браузере, а не файл теста.
    const lib = (name: string) => `/src/lib/${name}.ts`;
    const backup = (await import(/* @vite-ignore */ lib("backup"))) as Backup;
    const db = (await import(/* @vite-ignore */ lib("db"))) as Db;

    await db.saveJSON("dataSlices", { slices: [{ id: "s1", name: "Личное", excludedCategories: ["Кафе"], excludedAccounts: [] }], activeId: "s1" });
    const before = (await db.loadTransactions()).length;
    const json = JSON.stringify(await backup.buildBackupPayload());

    // Портим всё, что бэкап должен вернуть.
    await db.clearTransactions();
    await db.saveJSON("dataSlices", null);
    await db.saveJSON("rates", null);

    await backup.restoreBackupPayload(backup.parseAndValidateBackup(json));
    return {
      before,
      after: (await db.loadTransactions()).length,
      rates: (await db.loadRates()) !== null,
      slices: await db.loadJSON("dataSlices"),
    };
  });
  expect(result.before).toBeGreaterThan(100);
  expect(result.after).toBe(result.before);
  expect(result.rates).toBe(true);
  expect(result.slices).toMatchObject({ activeId: "s1", slices: [{ name: "Личное", excludedCategories: ["Кафе"] }] });
});

test("копия сервиса и снимок аккаунта доступны из строки в разделе файлов", async ({ page }, testInfo) => {
  const shots = process.env.E2E_SHOTS;
  if (shots) await page.addInitScript(() => localStorage.setItem("dzen.theme", "dark"));
  await connectZen(page, "/settings");
  const files = page.getByRole("region", { name: "Файлы и хранение" });
  const row = files.locator("summary").filter({ hasText: "Резервные копии" });
  const local = files.getByRole("region", { name: "Копии данных сервиса" });
  const cloud = files.getByRole("region", { name: "Снимки аккаунта Дзен-мани" });
  const interval = local.getByRole("button", { name: "Как часто создавать копию" });
  await expect(page.getByRole("tab", { name: "Бэкапы" })).toHaveCount(0);
  await expect(files.locator(".data-settings-rows > details > summary")).toHaveText([
    "Импорт из Excel", "Локальные данные", "Резервные копии",
  ]);
  await expect(row).toBeVisible();
  await expect(local).toBeHidden();
  if (shots) {
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await files.screenshot({ animations: "disabled", path: shots + "/data-files-order.png" });
  }
  await row.press("Enter");
  await interval.click();
  await page.getByRole("option", { name: "Каждую неделю" }).click();
  const downloading = page.waitForEvent("download");
  await local.getByRole("button", { name: "Создать копию" }).click();
  const file = await downloading;
  const path = testInfo.outputPath(file.suggestedFilename());
  await file.saveAs(path);
  await expect(cloud.getByText("Снимков ещё не было", { exact: true })).toBeVisible();
  await cloud.getByRole("button", { name: "Создать снимок" }).click();
  await expect(cloud.getByRole("button", { name: "Сохранить снимок файлом" })).toBeVisible();
  await expect(cloud.getByText(/Сохранённые снимки|^\d+ из 5$/)).toHaveCount(0);
  if (shots) {
    await expect(page.locator("[data-toast]")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await row.locator("..").screenshot({ animations: "disabled", path: shots + "/backups-expanded.png" });
  }
  await cloud.getByRole("button", { name: "Восстановить из снимка", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Восстановление снимка Дзен-мани", { exact: true })).toBeVisible();
  const dialogSize = () => dialog.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]);
  const dialogBefore = await dialogSize();
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "invalid.json", mimeType: "application/json", buffer: Buffer.from("invalid"),
  });
  const notification = page.locator("[data-toast]");
  await expect(notification.locator("svg.text-expense")).toBeVisible();
  expect(await dialogSize()).toEqual(dialogBefore);
  await notification.getByRole("button", { name: "Закрыть" }).click();
  await dialog.getByRole("button", { name: "Отмена", exact: true }).click();

  // Восстановление скачанного файла возвращает в том числе расписание копий.
  await interval.click();
  await page.getByRole("option", { name: "Не делать" }).click();
  const picker = page.waitForEvent("filechooser");
  await local.getByRole("button", { name: "Восстановить из файла", exact: true }).click();
  await (await picker).setFiles(path);
  const reload = page.waitForEvent("load");
  await dialog.getByRole("button", { name: "Восстановить", exact: true }).click();
  await reload;
  await row.click();
  await expect(interval).toHaveText("Каждую неделю");
});

test("старая ссылка на бэкапы раскрывает раздел и работает без токена", async ({ page }) => {
  await page.goto("/settings?tab=backups&source=csv");
  await expect(page).toHaveURL((url) =>
    url.searchParams.get("tab") === "source" && url.searchParams.get("source") === "csv" && url.hash === "#backups"
  );
  await expect(page.getByRole("tab", { name: "Данные", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Копии данных сервиса" }).getByRole("button", { name: "Восстановить" })).toBeEnabled();
  await page.getByRole("link", { name: "Подключить Дзен-мани" }).click();
  await expect(page.getByRole("region", { name: "Подключение Дзен-мани" })).toBeInViewport();
  await expect(page.getByRole("tab", { name: /^Дзен-мани/ })).toHaveAttribute("aria-selected", "true");
});

test("прямая ссылка раскрывает резервные копии и ведёт к снимкам", async ({ page }) => {
  await connectZen(page, "/settings?tab=source&source=api#cloud-snapshots");
  const cloud = page.getByRole("region", { name: "Снимки аккаунта Дзен-мани" });
  await expect(cloud.getByRole("button", { name: "Создать снимок" })).toBeInViewport();
  await page.reload();
  await expect(cloud.getByRole("button", { name: "Создать снимок" })).toBeInViewport();
});
