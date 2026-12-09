import { connectZen, expect, test } from "./harness";
import { TODAY } from "./fixtures/zenAccount";

const ACCOUNT = "Резерв на отпуск";
const OTHER_ACCOUNT = "Счёт 25";

test.use({ reducedMotion: "reduce" });

test("«Счета» открываются из меню, пока код раздела загружается", async ({ page }) => {
  let releaseModule = () => {};
  const moduleGate = new Promise<void>((resolve) => { releaseModule = resolve; });
  await page.route(/\/src\/pages\/AccountsPage\.tsx(?:\?|$)/, async (route) => {
    await moduleGate;
    await route.continue();
  });
  await connectZen(page);

  const header = page.getByRole("navigation");
  await header.getByRole("link", { name: "Счета", exact: true }).click();
  try {
    await expect(page).toHaveURL(/\/accounts$/, { timeout: 3500 });
    const loading = page.locator("[data-page-loading]");
    await expect(loading).toHaveText("Загрузка раздела…");
    if (process.env.E2E_SHOTS) {
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/accounts-loading.png`, animations: "disabled" });
    }
  } finally {
    releaseModule();
  }
  await expect(page.getByRole("heading", { name: "Счета", exact: true })).toBeVisible();
  await expect(page.locator("table.acc-table")).toBeVisible();
});

test("«Счета» открываются после сбоя первого запроса кода раздела", async ({ page }) => {
  await connectZen(page);
  const moduleUrl = /\/src\/pages\/AccountsPage\.tsx(?:\?|$)/;
  await page.route(moduleUrl, (route) => route.abort(), { times: 1 });
  const failed = page.waitForEvent("requestfailed", (request) => moduleUrl.test(request.url()));
  await page.getByRole("navigation").getByRole("link", { name: "Счета", exact: true }).click();
  await failed;
  await expect(page).toHaveURL(/\/accounts$/);
  await expect(page.locator("table.acc-table")).toBeVisible();
});

for (const { tab, view, chartName, titlePrefix, shot } of [
  { tab: "Капитал", view: "Таблица", chartName: "График остатков по счетам", titlePrefix: "Остаток по счёту", shot: "capital-table" },
  { tab: "Движение", view: "Таблица", chartName: "График движения по счетам", titlePrefix: "Изменение по счёту", shot: "flow-table" },
  { tab: "Капитал", view: "Карточки", chartName: "График остатков по счетам", titlePrefix: "Остаток по счёту", shot: "capital-cards" },
] as const) {
  test(`«Счета»: выбор, редактор и переход к графику отдельно на «${tab}» в режиме «${view}» (#156)`, async ({ page, zen }) => {
    zen.patchFull = (diff) => {
      const bank = diff.account[0];
      const accounts = Array.from({ length: 48 }, (_, i) => ({
        ...bank,
        id: `acc-navigation-${i}`,
        title: i === 20 ? ACCOUNT : `Счёт ${i + 1}`,
        balance: 10000 + i * 500,
      }));
      return {
        ...diff,
        account: [...diff.account, ...accounts],
        transaction: [...diff.transaction, ...accounts.map((a, i) => ({
          ...diff.transaction[0],
          id: `tx-navigation-${i}`,
          date: TODAY,
          income: a.balance,
          outcome: 0,
          incomeAccount: a.id,
          outcomeAccount: a.id,
          incomeInstrument: a.instrument,
          outcomeInstrument: a.instrument,
        }))],
      };
    };
    await page.setViewportSize({ width: 1440, height: 900 });
    await connectZen(page, "/accounts");
    if (tab === "Движение") await page.getByRole("tab", { name: tab, exact: true }).click();
    if (view === "Карточки") await page.getByRole("button", { name: view, exact: true }).click();

    const table = page.locator("table.acc-table");
    const accountName = view === "Таблица"
      ? table.getByText(ACCOUNT, { exact: true })
      : page.getByRole("button", { name: new RegExp(`^${ACCOUNT}`) });
    const graph = page.getByRole("region", { name: chartName });
    const label = graph.getByText(`${titlePrefix}: ${ACCOUNT}`, { exact: true });
    await accountName.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
    const scrollY = () => page.evaluate(() => window.scrollY);
    const before = await scrollY();
    expect(before).toBeGreaterThan(0);
    await expect(graph).not.toBeInViewport();

    await accountName.click();
    await expect(label).toBeVisible();
    expect(await scrollY()).toBeCloseTo(before, 0);
    await expect(graph).not.toBeInViewport();

    await accountName.dblclick({ delay: 50 });
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("textbox", { name: "Название", exact: true })).toHaveValue(ACCOUNT);
    if (process.env.E2E_SHOTS && shot === "capital-table") {
      await dialog.screenshot({ path: `${process.env.E2E_SHOTS}/account-editor-double-click.png`, animations: "disabled" });
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await scrollY()).toBeCloseTo(before, 0);
    await expect(label).toBeVisible();

    const selectedButton = view === "Таблица"
      ? table.getByRole("row").filter({ hasText: ACCOUNT }).getByRole("button", { name: "К графику", exact: true })
      : accountName.locator("xpath=../..").getByRole("button", { name: "К графику", exact: true });
    if (process.env.E2E_SHOTS) {
      if (view === "Таблица") {
        await selectedButton.hover();
        await expect(page.getByRole("tooltip").filter({ hasText: /^К графику$/ })).toBeVisible();
      }
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/account-chart-${shot}.png`, animations: "disabled" });
    }

    await selectedButton.press("Enter");
    await expect(label).toBeInViewport();
    await expect(graph).toBeFocused();
    if (process.env.E2E_SHOTS && shot === "capital-table") {
      await graph.screenshot({ path: `${process.env.E2E_SHOTS}/account-chart-destination.png`, animations: "disabled" });
    }

    if (view === "Таблица") {
      const other = table.getByRole("row").filter({ has: page.getByText(OTHER_ACCOUNT, { exact: true }) });
      await other.getByRole("button", { name: "К графику", exact: true }).click();
      await expect(graph.getByText(`${titlePrefix}: ${OTHER_ACCOUNT}`, { exact: true })).toBeInViewport();
    }
  });
}
