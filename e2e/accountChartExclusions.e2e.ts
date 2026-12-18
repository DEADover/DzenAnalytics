import type { Locator, Page } from "@playwright/test";
import { connectZen, expect, test } from "./harness";

test.use({ reducedMotion: "reduce" });

const balanceChart = (page: Page) => page.getByRole("region", { name: "График остатков по счетам" });
const accountRow = (page: Page, name: string) =>
  page.locator("table.acc-table").getByRole("row").filter({ has: page.getByText(name, { exact: true }) });
const exclude = (row: Locator) => row.getByRole("button", { name: "Исключить счёт из аналитики" });
const restore = (row: Locator) => row.getByRole("button", { name: "Вернуть счёт в аналитику" });

async function showLatestBalance(page: Page, chart: Locator, amount: RegExp) {
  const grid = chart.locator(".recharts-cartesian-grid");
  await grid.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await grid.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.move(x + width - 1, y + height / 2);
  const tooltip = chart.locator(".recharts-tooltip-wrapper");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText("15 окт. 2026 г.");
  await expect(tooltip).toContainText(amount);
  return tooltip;
}

async function screenshot(chart: Locator, name: string) {
  if (process.env.E2E_SHOTS) {
    await chart.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, animations: "disabled" });
  }
}

for (const [mode, file] of [["По счетам", "by-account"], ["Совокупно", "combined"]] as const) {
  test(`глаз сразу меняет остатки в режиме «${mode}» и второй клик их восстанавливает`, async ({ page }) => {
    await connectZen(page, "/accounts");
    await page.getByRole("button", { name: "Всё", exact: true }).click();
    const chart = balanceChart(page);
    await chart.getByRole("button", { name: mode, exact: true }).click();
    const savings = accountRow(page, "Накопительный счёт");
    await showLatestBalance(page, chart, /480\s150/);

    await exclude(savings).press("Enter");
    await expect(restore(savings)).toHaveAttribute("aria-pressed", "true");
    await expect(savings).toContainText(/250\s000/);
    await expect(chart).toHaveAccessibleDescription("Без счетов, исключённых из аналитики");
    const tooltip = await showLatestBalance(page, chart, /230\s150/);
    await expect(tooltip).not.toContainText("Накопительный счёт");
    await screenshot(chart, `eye-exclusion-${file}`);

    const accountFilter = chart.getByRole("button", { name: /^Счета/ });
    await accountFilter.click();
    const menu = page.getByText("4 счёта", { exact: true }).locator("xpath=../..");
    await expect(menu.getByText("Накопительный счёт")).toHaveCount(0);
    await accountFilter.click();
    await restore(savings).click();
    await showLatestBalance(page, chart, /480\s150/);
  });
}

test("исключение временно ограничивает сохранённый выбор и отдельный график счёта", async ({ page }) => {
  await connectZen(page, "/accounts");
  const chart = balanceChart(page);
  const savings = accountRow(page, "Накопительный счёт");
  await chart.getByRole("button", { name: "Накопления", exact: true }).click();
  await showLatestBalance(page, chart, /250\s000/);
  await exclude(savings).click();
  await expect(chart.getByText("Выбранные счета исключены из аналитики.")).toBeVisible();
  await expect(chart.locator(".recharts-surface")).toHaveCount(0);
  await screenshot(chart, "eye-exclusion-saved-filter");
  await restore(savings).click();
  await showLatestBalance(page, chart, /250\s000/);

  await savings.getByRole("button", { name: "К графику", exact: true }).click();
  await exclude(savings).click();
  await expect(chart.getByText("Счёт исключён из аналитики. Верните его в таблице счетов.")).toBeVisible();
  await expect(chart.locator(".recharts-surface")).toHaveCount(0);
  await screenshot(chart, "eye-exclusion-single-account");

  await chart.getByRole("button", { name: "Все счета", exact: true }).click();
  await chart.getByRole("button", { name: "Показать все", exact: true }).click();
  for (const name of ["Т-Банк", "Сбер", "Наличные", "Валютный счёт"]) {
    const row = accountRow(page, name);
    await exclude(row).click();
    await expect(restore(row)).toHaveAttribute("aria-pressed", "true");
  }
  await expect(chart.getByText(/Все счета для графика исключены из аналитики/)).toBeVisible();
  await expect(chart.locator(".recharts-surface")).toHaveCount(0);
  await expect(chart.getByRole("button", { name: "Показать все" })).toHaveCount(0);
  await screenshot(chart, "eye-exclusion-all-accounts");
});

test("учёт внебалансовых на графике подчиняется исключениям разреза", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    account: [
      ...diff.account,
      { ...diff.account[0], id: "acc-outside", title: "Резерв вне баланса", inBalance: false, balance: 100_000 },
    ],
  });
  await connectZen(page, "/accounts");
  await page.getByRole("button", { name: "Всё", exact: true }).click();
  const chart = balanceChart(page);
  const outside = accountRow(page, "Резерв вне баланса");
  const showOffBalance = chart.getByRole("button", { name: "С внебалансовыми" });
  await showOffBalance.click();
  await showLatestBalance(page, chart, /580\s150/);
  await exclude(outside).click();
  await expect(showOffBalance).toHaveAttribute("aria-pressed", "true");
  await showLatestBalance(page, chart, /480\s150/);
  await chart.getByRole("button", { name: "Совокупно", exact: true }).click();
  await showLatestBalance(page, chart, /480\s150/);
  await restore(outside).click();
  await showLatestBalance(page, chart, /580\s150/);
});

test("CSV: исключение счёта сохраняет сторону перевода, зачисленную на другой счёт", async ({ page }) => {
  await page.goto("/settings?source=csv");
  const csv = [
    "date;income;incomeAccountName;incomeCurrencyShortTitle;outcome;outcomeAccountName;outcomeCurrencyShortTitle",
    "2026-10-10;1000;Карта;RUB;0;Карта;RUB",
    "2026-10-13;300;Наличные;RUB;300;Карта;RUB",
    "2026-10-15;0;Наличные;RUB;50;Наличные;RUB",
  ].join("\n");
  await page.locator('input[type="file"][accept*=".csv"]').setInputFiles({
    name: "accounts.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/accounts");
  const chart = balanceChart(page);
  await exclude(accountRow(page, "Карта")).click();
  await showLatestBalance(page, chart, /250\s*₽/);
  await chart.getByRole("button", { name: "Совокупно", exact: true }).click();
  await showLatestBalance(page, chart, /250\s*₽/);
});
