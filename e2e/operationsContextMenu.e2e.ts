import { connectZen, expect, test } from "./harness";

test("правый клик в ленте показывает действия с операцией и сохраняет выделение", async ({ page }) => {
  await connectZen(page, "/transactions");
  await page.getByRole("button", { name: "Только новые операции" }).click();
  const row = page.locator(".op-row").filter({ hasText: "Перекрёсток" });
  const selected = row.getByRole("checkbox", { name: "Выбрать операцию" });
  await selected.check();
  await row.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Действия с операцией" });
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Изменить", "Копировать", "Разделить", "Сделать регулярной", "Отметить просмотренной", "Удалить",
  ]);
  await expect(menu.getByRole("menuitem", { name: "Изменить" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(selected).toBeChecked();

  await row.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Отметить просмотренной" }).click();
  await expect(row).toHaveCount(0);
  await expect(page.locator(".op-row").filter({ hasText: "Кофейня у дома" })).toBeVisible();
});

test("при прокрутке шапка сервиса перекрывает контекстное меню и скрывает его за строкой", async ({ page }) => {
  await connectZen(page, "/transactions");
  await page.locator('[data-tour="filters"]').getByRole("button", { name: "Всё", exact: true }).click();
  const row = page.locator("main .op-row").filter({ hasText: "Перекрёсток" });
  await row.click({ button: "right", position: { x: 90, y: 5 } });
  const menu = page.getByRole("menu", { name: "Действия с операцией" });
  await expect(menu).toBeVisible();

  await menu.evaluate(async (element) => {
    await Promise.all(element.parentElement!.getAnimations().map((animation) => animation.finished));
    const header = document.querySelector(".app-header")!.getBoundingClientRect();
    // Проверяем перекрытие в одной точке при любой высоте строки и отступах меню.
    const menuTop = element.getBoundingClientRect().top;
    window.scrollBy({ top: menuTop - header.bottom + 12, behavior: "instant" });
  });
  await expect.poll(() => menu.evaluate((element) => {
    const boundary = document.querySelector(".app-header")!.getBoundingClientRect().bottom;
    const rect = element.getBoundingClientRect();
    if (rect.top >= boundary - 7) return null;
    const x = rect.left + rect.width / 2;
    return {
      above: element.contains(document.elementFromPoint(x, boundary - 6)),
      below: element.contains(document.elementFromPoint(x, boundary + 8)),
    };
  })).toEqual({ above: false, below: true });

  await row.evaluate((element) => {
    const header = document.querySelector(".app-header")!.getBoundingClientRect();
    window.scrollBy({ top: element.getBoundingClientRect().bottom - header.bottom + 8, behavior: "instant" });
  });
  await expect(menu).toHaveCount(0);
});

for (const width of [1440, 390]) {
  test(`правый клик открывает действия в шторке операций (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await connectZen(page, "/");
    await page.evaluate(async () => {
      type Stores = {
        useDataStore: { getState(): { transactions: unknown[] } };
        useDrillStore: { getState(): { show(title: string, transactions: unknown[]): void } };
      };
      const store = (window as unknown as { __store<K extends keyof Stores>(name: K): Promise<Pick<Stores, K>> }).__store;
      const { useDataStore } = await store("useDataStore");
      const { useDrillStore } = await store("useDrillStore");
      useDrillStore.getState().show("Все операции", useDataStore.getState().transactions);
    });
    const drawer = page.getByRole("complementary");
    const row = drawer.locator("tbody tr, .op-row").filter({ hasText: "Перекрёсток" }).first();
    await row.click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Действия с операцией" });
    await expect(menu.getByRole("menuitem", { name: "Изменить" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(drawer).toBeVisible();

    await row.click({ button: "right" });
    const scroll = drawer.locator(".card-tray").first();
    const initialRow = (await row.boundingBox())!;
    const initialMenu = (await menu.boundingBox())!;
    await scroll.evaluate((el) => { el.scrollTop += 36; });
    await expect.poll(async () => {
      const movedRow = (await row.boundingBox())!;
      const movedMenu = await menu.boundingBox();
      if (!movedMenu || Math.abs(movedRow.y - initialRow.y) < 20) return Infinity;
      return Math.abs((movedRow.y - initialRow.y) - (movedMenu.y - initialMenu.y));
    }).toBeLessThan(2);
    await scroll.evaluate((el) => { el.scrollTop += 300; });
    await expect(menu).toHaveCount(0);
    await expect(drawer).toBeVisible();

    await row.click({ button: "right" });
    await expect(menu.getByRole("menuitem", { name: "Изменить" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem", { name: "Копировать" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(page.getByText("Копия операции", { exact: true })).toBeVisible();
  });
}

for (const path of ["/transactions", "/recurring"]) {
  test(`правый клик открывает меню повторяющегося плана (${path})`, async ({ page }) => {
    await connectZen(page, path);
    if (path === "/transactions") await page.getByRole("button", { name: /^Запланировано/ }).click();
    const row = page.locator(".op-row").filter({ has: page.locator('[data-plan-menu="mk-2026-10"]') });
    await row.click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Действия с запланированной операцией" });
    await expect(menu.getByRole("menuitem", { name: "Сохранить как факт" })).toBeFocused();
    await expect(menu.getByRole("menuitem", { name: "Связать план с фактом" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^Удалить план на/ })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Удалить всю цепочку" })).toBeVisible();
    await menu.getByRole("menuitem", { name: "Изменить" }).click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("dialog").getByRole("button", { name: "Вся цепочка", exact: true })).toBeVisible();
  });
}
