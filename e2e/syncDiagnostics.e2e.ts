import { test, expect, connectZen, FAKE_TOKEN, readMeta } from "./harness";

/**
 * Синхронизация сломалась у человека: он должен увидеть, что делать, а автор
 * — получить отчёт с причиной. Раньше 401 мелькал тостом на 5 секунд, после
 * перезагрузки от него не оставалось следа, а войти заново можно было только
 * через «Отключить», стирающее кэш и неотправленные правки.
 */

const syncButton = (page: import("@playwright/test").Page) =>
  page.getByTitle(/^Синхронизация с Дзен-мани \(только изменения\)/);

test("токен перестал приниматься: «Войти заново» и замена без потери данных", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  zen.rejected.add(FAKE_TOKEN);

  await syncButton(page).click();
  const relogin = page.getByRole("button", { name: "Войти заново" });
  await expect(relogin).toBeVisible();

  // Сбой хранится, а не живёт до перезагрузки: ждём его в базе.
  await expect.poll(async () => (await readMeta<{ status?: number }>(page, "zenmoneyPullFailure"))?.status).toBe(401);
  await page.reload();
  await expect(relogin).toBeVisible();

  await relogin.click();
  await expect(page).toHaveURL(/\/settings\?tab=source&source=api/);
  await expect(page.getByText("Нужно войти заново")).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ fullPage: true, animations: "disabled", path: `${process.env.E2E_SHOTS}/source-reconnect.png` });
  }

  // Токен другого аккаунта не принимаем: кэш и правки этого уехали бы туда.
  zen.owners.set("other-account-token", 777);
  const input = page.getByLabel("Новый токен Дзен-мани");
  await input.fill("other-account-token");
  await page.getByRole("button", { name: "Заменить токен" }).click();
  await expect(page.locator("[data-toast]")).toContainText("Это токен другого аккаунта");

  // Токен того же аккаунта — принят, синхронизация прошла, данные на месте.
  const pullsBefore = zen.pulls;
  await input.fill("same-account-new-token");
  await page.getByRole("button", { name: "Заменить токен" }).click();
  await expect(relogin).toBeHidden();
  expect(zen.pulls).toBeGreaterThan(pullsBefore);
  await page.goto("/transactions");
  await expect(page.getByText("Пятёрочка").first()).toBeVisible();
});

test("сбой повторяется — одна строка журнала со счётчиком, отчёт с шагом и кодом", async ({ page, zen, context }) => {
  await connectZen(page, "/transactions");
  zen.rejected.add(FAKE_TOKEN);

  await syncButton(page).click();
  await expect(page.getByRole("button", { name: "Войти заново" })).toBeVisible();
  await expect(syncButton(page)).toBeEnabled();
  await syncButton(page).click();
  await expect(syncButton(page)).toBeEnabled();
  // Журнал пишется в базу следом за ошибкой; перезагрузка до конца записи её
  // теряет — ждём, пока «×2» окажется в самой базе.
  await expect
    .poll(async () => (await readMeta<{ repeat?: number }[]>(page, "syncLog"))?.[0]?.repeat ?? 1)
    .toBe(2);

  await page.goto("/settings?tab=source&source=api");
  const debug = page.getByRole("region", { name: "Отладка" });
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  if (await journal.getAttribute("aria-expanded") === "false") await journal.click();
  // Две одинаковые ошибки подряд — одна строка «×2», а не две.
  await expect(page.getByText("· ×2")).toBeVisible();

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const copy = page.getByRole("button", { name: "Скопировать отчёт" });
  const diagnostics = debug.locator("summary").filter({ hasText: "Диагностика синхронизации" });
  await expect(diagnostics).toContainText("Есть ошибка");
  await expect(copy).toBeHidden();
  await page.getByRole("link", { name: "Открыть диагностику" }).click();
  await expect(diagnostics).toBeInViewport();
  await expect(copy).toBeVisible();
  await diagnostics.press("Space");
  await expect(copy).toBeHidden();
  await diagnostics.press("Enter");
  await expect(debug.locator("#sync-diagnostics")).toContainText("Войдите заново в тот же аккаунт");
  await debug.getByRole("row").filter({ hasText: "· ×2" }).click();
  await expect(debug.getByRole("row").filter({ hasText: "HTTP 401" })).toContainText("Не нажимайте «Отключить»");
  if (process.env.E2E_SHOTS) {
    await debug.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/debug-expanded.png` });
  }
  await copy.click();
  await expect(page.locator("[data-toast]")).toHaveText(/Отчёт скопирован/);
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("Шаг: Запрос изменений у Дзен-мани");
  expect(report).toContain("HTTP 401");
  expect(report).toContain("подряд: 2");
  expect(report).not.toContain(FAKE_TOKEN);
});
