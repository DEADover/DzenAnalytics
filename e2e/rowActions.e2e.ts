import { connectZen, expect, readMeta, test } from "./harness";

test("переключатель скрытия действий меняется после записи настройки", async ({ page }) => {
  await connectZen(page, "/settings?tab=interface");
  const setting = page.getByRole("switch", { name: "Скрыть столбец действий" });
  const time = page.getByRole("switch", { name: "Показывать столбец «Время»" });
  await expect(setting).not.toBeChecked();
  await expect(time).not.toBeChecked();

  // Задерживаем очередь записи IndexedDB, чтобы проверить состояние до коммита.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const opening = indexedDB.open("dzenanalytics");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const transaction = db.transaction("meta", "readwrite");
      const meta = transaction.objectStore("meta");
      let held = true;
      window.addEventListener("release-display-write", () => { held = false; }, { once: true });
      transaction.oncomplete = () => db.close();
      const hold = () => {
        meta.get("displaySettings").onsuccess = () => { if (held) hold(); };
      };
      hold();
      resolve();
    };
  }));
  try {
    await setting.click();
    await expect(setting).not.toBeChecked({ timeout: 1000 });
    await time.click();
    await expect(time).toBeChecked();
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event("release-display-write")));
  }
  await expect(setting).toBeChecked();
  await expect.poll(() => readMeta(page, "displaySettings")).toMatchObject({
    hideActionsColumn: true,
    timeColumn: true,
  });
  await page.reload();
  await expect(setting).toBeChecked();
  await expect(time).toBeChecked();
});

test("скрытый столбец действий сохраняется и меню работает в операциях и счетах", async ({ page }) => {
  const settings = "/settings?tab=interface";
  await connectZen(page, settings);
  const tables = page.locator(".card-tray").filter({ has: page.getByText("Таблицы и списки", { exact: true }) });
  const setting = tables.getByRole("switch", { name: "Скрыть столбец действий" });
  await expect(setting).not.toBeChecked();
  await setting.click();
  await expect(setting).toBeChecked();
  await page.reload();
  await expect(setting).toBeChecked();
  if (process.env.E2E_SHOTS) {
    await setting.locator("xpath=../..").screenshot({ path: `${process.env.E2E_SHOTS}/actions-hidden-setting.png` });
  }

  await page.goto("/transactions");
  const operation = page.locator("main .op-row").filter({ hasText: "Перекрёсток" });
  await expect(operation).toBeVisible();
  await expect(page.locator("main").getByText("Действия", { exact: true })).toHaveCount(0);
  await expect(operation.getByRole("button", { name: "Изменить операцию" })).toHaveCount(0);
  const operationMenu = page.getByRole("menu", { name: "Действия с операцией" });
  await operation.press("Shift+F10");
  await expect(operationMenu.getByRole("menuitem", { name: "Изменить" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(operation).toBeFocused();

  await page.getByRole("button", { name: /^Запланировано/ }).click();
  const plan = page.locator("main .op-row").filter({ hasText: "Фитнес-клуб" }).first();
  await expect(plan.locator("[data-plan-menu]")).toHaveCount(0);
  await plan.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Сохранить как факт" })).toBeVisible();

  await page.goto("/accounts");
  const accounts = page.locator("table.acc-table");
  const account = accounts.locator("tbody tr").filter({ hasText: "Т-Банк" }).first();
  await expect(account).toBeVisible();
  await expect(accounts.getByRole("columnheader", { name: "Действия" })).toHaveCount(0);
  await expect(accounts.getByRole("columnheader", { name: "В аналитике" })).toBeVisible();
  const analytics = account.getByRole("button", { name: /счёт (в|из) аналитик/ });
  await expect(analytics).toHaveAttribute("aria-pressed", "false");
  await analytics.click();
  await expect(analytics).toHaveAccessibleName("Вернуть счёт в аналитику");
  await expect(analytics).toHaveAttribute("aria-pressed", "true");
  await analytics.click();
  await expect(analytics).toHaveAttribute("aria-pressed", "false");
  await expect(account.getByRole("button", { name: "Изменить счёт" })).toHaveCount(0);
  await account.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "К графику" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Изменить счёт" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();

  await page.goto(settings);
  await setting.click();
  await expect(setting).not.toBeChecked();
  await page.reload();
  await expect(setting).not.toBeChecked();
  if (process.env.E2E_SHOTS) {
    await setting.locator("xpath=../..").screenshot({ path: `${process.env.E2E_SHOTS}/actions-visible-setting.png` });
  }
  await page.goto("/accounts");
  await expect(accounts.getByRole("columnheader", { name: "Действия" })).toBeVisible();
  await expect(accounts.getByRole("columnheader", { name: "В аналитике" })).toHaveCount(0);
});

test.describe("сенсорный экран", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("долгое нажатие открывает меню, сохраняя выделение операции", async ({ page, context }) => {
    await connectZen(page, "/transactions");
    const row = page.locator("main .op-row").filter({ hasText: "Перекрёсток" });
    await row.scrollIntoViewIfNeeded();
    const point = await row.getByText("Перекрёсток").boundingBox();
    expect(point).not.toBeNull();
    const { x, y, width, height } = point!;
    const touch = await context.newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
    });
    const menu = page.getByRole("menu", { name: "Действия с операцией" });
    await expect(menu.getByRole("menuitem", { name: "Изменить" })).toBeVisible();
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(row.getByRole("checkbox", { name: "Выбрать операцию" })).not.toBeChecked();
  });
});
