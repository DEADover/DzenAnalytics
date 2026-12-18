import { test, expect, connectZen, FAKE_TOKEN } from "./harness";

test("Назад из справочников восстанавливает ленту из локальной базы без синхронизации", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  const rows = page.locator(".op-row");
  await expect(rows.first()).toBeVisible();
  const first = await rows.first().innerText();
  const pulls = zen.pulls;
  await page.getByRole("button", { name: "Быстрые настройки" }).click();
  await page.getByRole("button", { name: "Все настройки" }).click();
  await page.getByRole("tab", { name: "Справочники" }).click();
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);

  // В памяти осталась пустая лента, на диске по-прежнему есть операции.
  await page.evaluate(async () => {
    type Store = { useDataStore: { setState: (patch: object) => void } };
    const { useDataStore } = await (window as unknown as { __store: (n: string) => Promise<Store> }).__store("useDataStore");
    useDataStore.setState({ transactions: [], transactionsRaw: [] });
  });
  await page.goBack();
  await expect(page).toHaveURL(/\/transactions$/);
  await expect(rows.first()).toHaveText(first, { useInnerText: true });
  await expect(page.getByText("С чего начнём?")).toHaveCount(0);
  await page.goForward();
  await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
  await page.goBack();
  await expect(rows.first()).toHaveText(first, { useInnerText: true });
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ path: process.env.E2E_SHOTS + "/history-return.png", animations: "disabled" });
  }
  expect(zen.pulls).toBe(pulls);
  expect(zen.pushes).toHaveLength(0);
});

test("подключённый аккаунт без операций после возврата позволяет добавить первую", async ({ page, zen }) => {
  zen.patchFull = diff => ({ ...diff, transaction: [] });
  await page.goto("/transactions");
  await page.getByRole("button", { name: /Подключить Дзен-мани/ }).click();
  const dialog = page.getByRole("dialog", { name: "Подключить Дзен-мани" });
  await dialog.getByLabel("Токен Дзен-мани").fill(FAKE_TOKEN);
  await dialog.getByRole("button", { name: "Подключить" }).click();
  await expect(dialog).toHaveCount(0);
  await page.goto("/settings");
  await page.getByRole("tab", { name: "Справочники" }).click();
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  const pulls = zen.pulls;
  await page.goBack();
  await expect(page).toHaveURL(/\/transactions$/);
  await expect(page.getByRole("button", { name: "Добавить", exact: true })).toBeVisible();
  await expect(page.getByText("С чего начнём?")).toHaveCount(0);
  expect(zen.pulls).toBe(pulls);
  expect(zen.pushes).toHaveLength(0);
});

test("возврат сохранённой браузером страницы подхватывает подключение и операции", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  const rows = page.locator(".op-row");
  await expect(rows.first()).toBeVisible();
  const pulls = zen.pulls;
  // Имитируем сохранённое состояние страницы до подключения. База не меняется.
  await page.evaluate(async () => {
    type Store = { setState: (patch: object) => void };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, Store>> }).__store;
    (await store("useZenmoneyStore")).useZenmoneyStore.setState({ token: null });
    (await store("useDataStore")).useDataStore.setState({ transactions: [], transactionsRaw: [], importMeta: null });
  });
  await expect(page.getByText("С чего начнём?")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(rows.first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Добавить", exact: true })).toBeVisible();
  expect(zen.pulls).toBe(pulls);
  expect(zen.pushes).toHaveLength(0);
});
