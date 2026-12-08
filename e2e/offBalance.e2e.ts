/**
 * Счета вне баланса — одно правило на весь сервис: пока переключатель в
 * «Расчётах» выключен, их операции не входят ни в какие итоги. Раньше
 * «Категории» считали их, а главная и «Сравнение» — нет.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect, connectZen, readMeta } from "./harness";
import type { ZenTransaction } from "../src/lib/zenmoney";

const BROKER = "acc-broker";
const FEE = "Комиссии брокера";

async function go(page: Page, to: string) {
  await page.evaluate((path) => {
    history.pushState(null, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }, to);
  await page.waitForTimeout(400);
}

async function setInclude(page: Page, on: boolean) {
  await page.evaluate(async (v) => {
    type S = { getState: () => { setIncludeOffBalance: (v: boolean) => Promise<void> } };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
    const { useOffBalanceStore } = await store("useOffBalanceStore");
    await useOffBalanceStore.getState().setIncludeOffBalance(v);
  }, on);
}

test("операции счёта вне баланса — везде одинаково", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((t) => t.outcome > 0 && t.income === 0)!;
    const fee: ZenTransaction = {
      ...sample,
      id: "tx-broker-fee",
      date: "2026-10-08",
      outcome: 7_000,
      income: 0,
      outcomeAccount: BROKER,
      incomeAccount: BROKER,
      tag: ["tag-fee"],
      payee: "Брокер",
      comment: null,
    };
    return {
      ...diff,
      account: [...diff.account, { ...diff.account[0], id: BROKER, title: "Брокерский счёт", inBalance: false, balance: 50_000 }],
      tag: [...diff.tag, { ...diff.tag[0], id: "tag-fee", title: FEE, parent: null }],
      transaction: [...diff.transaction, fee],
    };
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/categories");

  // Выключено (по умолчанию): трата брокера не считается нигде.
  await expect(page.getByText("Продукты").first()).toBeVisible();
  await expect(page.getByText(FEE)).toHaveCount(0);
  await go(page, "/compare");
  await expect(page.getByText("Продукты").first()).toBeVisible();
  await expect(page.getByText(FEE)).toHaveCount(0);
  // Отбора-двойника в фильтрах больше нет.
  await expect(page.getByText("Без внебалансовых счетов")).toHaveCount(0);

  // Включено: считается везде.
  await setInclude(page, true);
  await go(page, "/categories");
  await expect(page.getByText(FEE).first()).toBeVisible();
  await go(page, "/compare");
  await expect(page.getByText(FEE).first()).toBeVisible();
});

const accountFilter = (page: Page) => page.getByRole("button", { name: /^Счета: / });

test("можно добавить внебалансовый счёт, даже если без него аналитика пуста", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const card = diff.account[0];
    const sample = diff.transaction.find((t) => t.outcome > 0 && t.income === 0)!;
    return {
      ...diff,
      account: [{ ...card, id: BROKER, title: "Брокерский счёт", inBalance: false }],
      tag: [{ ...diff.tag[0], id: "tag-fee", title: FEE, parent: null }],
      transaction: [{
        ...sample, date: "2026-10-10", tag: ["tag-fee"], outcomeAccount: BROKER, incomeAccount: BROKER,
      }],
    };
  };
  await connectZen(page, "/categories");
  const picker = accountFilter(page);
  await expect(picker).toHaveText("Счета: В балансе (0)");
  await expect(page.getByText(FEE, { exact: true })).toHaveCount(0);
  await picker.click();
  const broker = page.getByRole("checkbox", { name: "Брокерский счёт", exact: true });
  await expect(broker).not.toBeChecked();
  await broker.check();
  await page.keyboard.press("Escape");
  await expect(page.getByText(FEE, { exact: true }).first()).toBeVisible();
});

async function setQuickInclude(page: Page, include: boolean) {
  await page.getByRole("button", { name: "Быстрые настройки", exact: true }).click();
  const toggle = page.getByRole("switch", { name: /^Счета вне баланса/ });
  await expect(toggle).toHaveAttribute("aria-checked", String(!include));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(include));
  await page.keyboard.press("Escape");
  await expect(toggle).toBeHidden();
}

test("подпись глобального фильтра счетов помещается в обоих режимах (#159)", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    account: [
      ...diff.account,
      ...Array.from({ length: 100 }, (_, index) => ({
        ...diff.account[0], id: `acc-extra-${index}`, title: `Счёт ${index + 1}`, inBalance: true,
      })),
      { ...diff.account[0], id: BROKER, title: "Брокерский счёт", inBalance: false },
    ],
  });
  await connectZen(page, "/transactions?month=2026-10");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  const picker = accountFilter(page);
  await expect(picker).toBeVisible();
  const initialBox = await picker.boundingBox();
  for (const [mode, summary] of [["in-balance", "В балансе ("], ["all", "Все ("], ["back", "В балансе ("]]) {
    if (mode !== "in-balance") await setQuickInclude(page, mode === "all");
    const label = picker.locator(":scope > span");
    await expect(label).toContainText(summary);
    await expect(label).toHaveText(/\(\d{3}\)$/);
    await expect.poll(() => label.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    expect(await picker.boundingBox()).toEqual(initialBox);
    if (process.env.E2E_SHOTS && mode !== "back") {
      await page.locator('[data-tour="filters"]').screenshot({
        path: `${process.env.E2E_SHOTS}/account-filter-label-${mode}.png`, animations: "disabled",
      });
    }
  }
});

test("глобальный фильтр позволяет выбрать и сохранить любые счета в обоих режимах", async ({ page, zen }) => {
  const brokerTitle = "Брокерский счёт";
  const unusedTitle = "Новая карта";
  const offBalanceTitles = ["Валютный счёт", "Накопительный счёт", "Резерв", "Совместная карта", "Старая карта", "Счёт для целей"];
  const offBalanceIds = [BROKER, ...offBalanceTitles.map((_, index) => `acc-off-${index}`)];
  zen.patchFull = (diff) => {
    const [card, sber] = diff.account;
    const sample = diff.transaction.find((t) => t.outcome > 0 && t.income === 0)!;
    const expense = (id: string, accountId: string, amount: number, payee = "Обычная покупка"): ZenTransaction => ({
      ...sample, id, date: "2026-10-10", outcome: amount, income: 0,
      incomeAccount: accountId, outcomeAccount: accountId,
      payee,
    });
    return {
      ...diff,
      account: [
        card, sber, { ...card, id: "acc-unused", title: unusedTitle, balance: 0 },
        { ...card, id: BROKER, title: brokerTitle, type: "checking", inBalance: false },
        ...offBalanceTitles
          .map((title, index) => ({ ...card, id: `acc-off-${index}`, title, inBalance: false, archive: title === "Старая карта" })),
      ],
      transaction: [
        expense("tx-card", card.id, 1500), expense("tx-sber", sber.id, 200),
        expense("tx-broker", BROKER, 4100, "Покупка у брокера"),
        expense("tx-foreign", "acc-off-0", 800, "Покупка по валютному счёту"),
      ],
      reminder: [],
      reminderMarker: [],
    };
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/digest?month=2026-10");
  const picker = accountFilter(page);
  const checkbox = (name: string) => page.getByRole("checkbox", { name, exact: true });
  const everything = (name: string) => page.getByRole("button", { name, exact: true });
  const menu = page.locator('[data-tour="filters"]').getByTitle("Фильтры", { exact: true });
  const accountMenu = page.locator("[data-popover-surface]").filter({ has: page.getByPlaceholder("Поиск счёта") });
  const resetAccounts = accountMenu.getByRole("button", { name: "По умолчанию", exact: true });
  const toggleAllAccounts = accountMenu.getByRole("button", { name: /^(Выбрать все|Снять все)$/ });
  const expense = (amount: string) => page.locator(".stat-num").filter({ hasText: amount }).first();
  const shot = async (label: string, target: Page | Locator = page) => {
    if (process.env.E2E_SHOTS) {
      await target.screenshot({ path: `${process.env.E2E_SHOTS}/account-filter-${label}.png`, animations: "disabled" });
    }
  };
  const save = async (name: string) => {
    await menu.click();
    await page.getByRole("button", { name: /Сохранить как/ }).click();
    await page.getByPlaceholder("Имя фильтра").fill(name);
    await everything("Сохранить").click();
    await expect(menu).toContainText(name);
  };
  const apply = async (name: string) => {
    await menu.click();
    await page.locator("[data-popover-surface]").getByRole("button", { name, exact: true }).click();
    await expect(menu).toContainText(name);
  };
  const allAccounts = "Все счета";
  const offBalanceOnly = "Только внебалансовые";

  await expect(picker).toHaveText("Счета: В балансе (3)");
  await expect(expense("1 700")).toBeVisible();
  await picker.click();
  await expect(accountMenu.getByText("10 счетов", { exact: true })).toHaveCount(0);
  await expect(resetAccounts).toBeVisible();
  await expect(resetAccounts).toBeDisabled();
  await expect(toggleAllAccounts).toHaveAccessibleName("Выбрать все");
  await expect(checkbox(unusedTitle)).toBeChecked();
  await expect(checkbox(brokerTitle)).not.toBeChecked();
  await shot("default-with-menu");
  await shot("menu-default", accountMenu);
  await checkbox(brokerTitle).check();
  await expect(picker).toHaveText("Счета: 4 из 10");
  await expect(expense("5 800")).toBeVisible();
  await expect(resetAccounts).toBeEnabled();
  await expect(toggleAllAccounts).toHaveAccessibleName("Выбрать все");
  const actions = resetAccounts.or(toggleAllAccounts);
  const textTops = await actions.evaluateAll((buttons) => buttons.flatMap((button) => {
    const text = document.createRange();
    text.selectNodeContents(button);
    return Array.from(text.getClientRects(), (rect) => rect.top);
  }));
  expect(textTops).toHaveLength(2);
  expect(new Set(textTops).size).toBe(1);
  expect(await accountMenu.evaluate((menu) => menu.scrollWidth - menu.clientWidth)).toBe(0);
  await shot("added-off-balance");

  await toggleAllAccounts.click();
  await expect(picker).toHaveText("Счета: Все (10)");
  await expect(toggleAllAccounts).toHaveAccessibleName("Снять все");
  await shot("menu-all", accountMenu);
  await page.keyboard.press("Escape");
  await save(allAccounts);
  await picker.click();
  await toggleAllAccounts.click();
  await expect(toggleAllAccounts).toHaveAccessibleName("Выбрать все");
  await expect(resetAccounts).toBeEnabled();
  await expect(page.getByText("Под фильтры не попала ни одна операция", { exact: true })).toBeVisible();
  await accountMenu.getByRole("button", { name: "Выбрать все: Вне баланса", exact: true }).click();
  await accountMenu.getByRole("button", { name: "Выбрать все: Архивные", exact: true }).click();
  await page.keyboard.press("Escape");
  await save(offBalanceOnly);
  await expect(picker).toHaveText("Счета: 7 из 10");
  await expect(expense("4 900")).toBeVisible();
  await shot("off-balance-preset");
  const savedAccountSets = async () => {
    const views = await readMeta<{ name: string; accounts: string[] }[]>(page, "savedViews");
    return views?.map(({ name, accounts }) => ({ name, accounts: [...accounts].sort() }));
  };
  const expectedSets = [
    { name: allAccounts, accounts: ["acc-tbank", "acc-sber", "acc-unused", ...offBalanceIds].sort() },
    { name: offBalanceOnly, accounts: [...offBalanceIds].sort() },
  ];
  await expect.poll(savedAccountSets).toEqual(expectedSets);

  for (const preset of [
    { name: allAccounts, summary: "Все (10)", checked: 10, total: "6 600", screenshot: "reloaded-all" },
    { name: offBalanceOnly, summary: "7 из 10", checked: 7, total: "4 900", screenshot: "reloaded-off-balance" },
  ]) {
    const expectSelection = async () => {
      await expect(menu).toHaveText(preset.name);
      await expect(menu.getByTitle("Есть несохранённые изменения в этом фильтре")).toHaveCount(0);
      await expect(picker).toHaveText(`Счета: ${preset.summary}`);
      await expect(expense(preset.total)).toBeVisible();
      await picker.click();
      await expect(resetAccounts).toBeEnabled();
      await expect(accountMenu.getByRole("checkbox", { checked: true })).toHaveCount(preset.checked);
      await expect(checkbox(brokerTitle)).toBeChecked();
      await expect(checkbox(unusedTitle)).toBeChecked({ checked: preset.name === allAccounts });
      await page.keyboard.press("Escape");
    };
    await apply(preset.name);
    for (const include of [true, false]) {
      await setQuickInclude(page, include);
      await expectSelection();
      await page.reload();
      await expectSelection();
    }
    await shot(preset.screenshot);
  }
  expect(await savedAccountSets()).toEqual(expectedSets);

  await page.goto("/transactions?month=2026-10");
  const operations = page.locator(".op-row");
  await apply(allAccounts);
  await expect(operations).toHaveCount(4);
  await apply(offBalanceOnly);
  await expect(operations).toHaveCount(2);
  await expect(operations.filter({ hasText: "Покупка у брокера" })).toBeVisible();
  await expect(operations.filter({ hasText: "Покупка по валютному счёту" })).toBeVisible();
  await picker.click();
  await resetAccounts.click();
  await expect(picker).toHaveText("Счета: В балансе (3)");
  await expect(resetAccounts).toBeDisabled();
  await expect(toggleAllAccounts).toHaveAccessibleName("Выбрать все");
  await page.keyboard.press("Escape");
  await expect(page.locator(".op-row")).toHaveCount(2);
  await expect(page.locator(".op-row").filter({ hasText: "Покупка у брокера" })).toHaveCount(0);
  await page.getByRole("button", { name: "Сбросить все фильтры" }).click();
  await page.reload();
  await expect(menu).toHaveText("Без фильтрации");
  await expect(picker).toHaveText("Счета: В балансе (3)");
  await expect(operations).toHaveCount(2);

  await go(page, "/settings?tab=processing");
  const fullSetting = page.getByRole("switch", { name: "Учитывать счета вне баланса" });
  await fullSetting.click();
  await expect(fullSetting).toBeChecked();
  await go(page, "/digest?month=2026-10");
  await apply(allAccounts);
  await expect(expense("6 600")).toBeVisible();
  await picker.click();
  await resetAccounts.click();
  await expect(picker).toHaveText("Счета: Все (10)");
  await expect(resetAccounts).toBeDisabled();
  await expect(toggleAllAccounts).toHaveAccessibleName("Снять все");
});

test("счета из CSV остаются доступны в обоих режимах (#159)", async ({ page }) => {
  await page.goto("/settings?source=csv");
  const csv = [
    "date;income;incomeAccountName;incomeCurrencyShortTitle;outcome;outcomeAccountName;outcomeCurrencyShortTitle",
    "2026-10-10;100;Карта из CSV;RUB;0;Карта из CSV;RUB",
    "2026-10-11;0;Наличные из CSV;RUB;100;Наличные из CSV;RUB",
  ].join("\n");
  await page.locator('input[type="file"][accept*=".csv"]').setInputFiles({
    name: "accounts.csv", mimeType: "text/csv", buffer: Buffer.from(csv),
  });
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/digest?month=2026-10");
  for (const include of [false, true]) {
    if (include) await setQuickInclude(page, true);
    await expect(accountFilter(page)).toHaveText("Счета: Все (2)");
    await accountFilter(page).click();
    await expect(page.getByRole("checkbox", { name: "Карта из CSV" })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Наличные из CSV" })).toBeChecked();
    await page.keyboard.press("Escape");
  }
});
