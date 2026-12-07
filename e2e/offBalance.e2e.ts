/**
 * Счета вне баланса — одно правило на весь сервис: пока переключатель в
 * «Расчётах» выключен, их операции не входят ни в какие итоги. Раньше
 * «Категории» считали их, а главная и «Сравнение» — нет.
 */
import type { Page } from "@playwright/test";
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

test("глобальный фильтр счетов учитывает режим и восстанавливает сохранённый выбор (#159)", async ({ page, zen }) => {
  const brokerTitle = "Брокерский счёт";
  const unusedTitle = "Новая карта";
  zen.patchFull = (diff) => {
    const [card, sber] = diff.account;
    const sample = diff.transaction.find((t) => t.outcome > 0 && t.income === 0)!;
    const expense = (id: string, accountId: string, amount: number): ZenTransaction => ({
      ...sample, id, date: "2026-10-10", outcome: amount, income: 0,
      incomeAccount: accountId, outcomeAccount: accountId, payee: "Тестовая покупка",
    });
    return {
      ...diff,
      account: [
        card, sber, { ...card, id: "acc-unused", title: unusedTitle, balance: 0 },
        { ...card, id: BROKER, title: brokerTitle, type: "checking", inBalance: false },
        ...["Валютный счёт", "Накопительный счёт", "Резерв", "Совместная карта", "Старая карта", "Счёт для целей"]
          .map((title, index) => ({ ...card, id: `acc-off-${index}`, title, inBalance: false, archive: title === "Старая карта" })),
      ],
      transaction: [expense("tx-card", card.id, 1500), expense("tx-sber", sber.id, 200), expense("tx-broker", BROKER, 4100)],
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
  const resetAccounts = page.getByRole("button", { name: "Сбросить выбор счетов" });
  const empty = page.getByText("Под фильтры не попала ни одна операция", { exact: true });
  const expense = (amount: string) => page.locator(".stat-num").filter({ hasText: amount }).first();
  const shot = async (label: string) => {
    if (process.env.E2E_SHOTS) {
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/account-filter-${label}.png`, animations: "disabled" });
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

  await expect(picker).toHaveText("Счета: В балансе (3)");
  await expect(expense("1 700")).toBeVisible();
  await picker.click();
  await expect(page.getByText("3 счёта", { exact: true })).toBeVisible();
  await expect(checkbox(unusedTitle)).toBeChecked();
  await expect(checkbox(brokerTitle)).toHaveCount(0);
  await shot("in-balance");
  await everything("Снять все").click();
  await expect(empty).toBeVisible();
  await everything("Выбрать все").click();
  await expect(picker).toHaveText("Счета: В балансе (3)");
  await expect(expense("1 700")).toBeVisible();
  await page.keyboard.press("Escape");

  await setQuickInclude(page, true);
  await expect(picker).toHaveText("Счета: Все (10)");
  await expect(expense("5 800")).toBeVisible();
  await picker.click();
  await expect(page.getByText("10 счетов", { exact: true })).toBeVisible();
  await expect(checkbox(brokerTitle)).toBeChecked();
  await shot("all");
  await everything("Снять все").click();
  await everything("Выбрать все").click();
  await expect(checkbox(brokerTitle)).toBeChecked();
  await expect(picker).toHaveText("Счета: Все (10)");
  await everything("Снять все").click();
  await checkbox("Т-Банк").check();
  await checkbox(brokerTitle).check();
  await page.keyboard.press("Escape");
  await save("Карта и брокер");
  await expect(expense("5 600")).toBeVisible();

  await setQuickInclude(page, false);
  await expect(picker).toHaveText("Счета: 1 из 3");
  await expect(expense("1 500")).toBeVisible();
  await apply("Карта и брокер");
  await expect(picker).toHaveText("Счета: 1 из 3");
  await expect(menu.getByTitle("Есть несохранённые изменения в этом фильтре")).toHaveCount(0);
  await expect.poll(() => readMeta(page, "savedViews")).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: "Карта и брокер", accounts: expect.arrayContaining(["acc-tbank", BROKER]) }),
  ]));

  await go(page, "/settings?tab=processing");
  const fullSetting = page.getByRole("switch", { name: "Учитывать счета вне баланса" });
  await fullSetting.click();
  await expect(fullSetting).toBeChecked();
  await go(page, "/digest?month=2026-10");
  await apply("Карта и брокер");
  await expect(picker).toHaveText("Счета: 2 из 10");
  await expect(expense("5 600")).toBeVisible();
  await picker.click();
  await checkbox("Т-Банк").uncheck();
  await page.keyboard.press("Escape");
  await save("Брокер отдельно");
  await expect(expense("4 100")).toBeVisible();

  await setQuickInclude(page, false);
  await expect(picker).toHaveText("Счета: Недоступны");
  await expect(picker).toHaveAccessibleDescription(/Выбранные счета вне баланса/);
  await expect(empty).toBeVisible();
  await expect(resetAccounts).toBeVisible();
  await shot("unavailable");
  await go(page, "/transactions");
  await expect(picker).toHaveText("Счета: Недоступны");
  await expect(page.locator(".op-row")).toHaveCount(0);
  await go(page, "/digest?month=2026-10");
  await resetAccounts.click();
  await expect(picker).toBeFocused();
  await expect(picker).toHaveText("Счета: В балансе (3)");
  await expect(expense("1 700")).toBeVisible();
  await apply("Брокер отдельно");
  await expect(empty).toBeVisible();
  await setQuickInclude(page, true);
  await expect(picker).toHaveText("Счета: 1 из 10");
  await expect(expense("4 100")).toBeVisible();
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
