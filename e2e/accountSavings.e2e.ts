import type { Locator, Page } from "@playwright/test";
import { connectZen, expect, setPushMode, test, type FakeZen } from "./harness";

const RESERVE = "Резерв на отпуск";
const DEPOSIT = "Вклад «На год»";

function setupAccounts(zen: FakeZen) {
  zen.patchFull = (diff) => {
    const bank = diff.account.find((a) => a.id === "acc-tbank")!;
    const accounts = [
      ...diff.account.map((a) => {
        if (a.id === bank.id) return { ...a, title: RESERVE, type: "checking", balance: 80000 };
        if (a.id === "acc-sber") return { ...a, savings: true, balance: -2500 };
        if (a.id === "acc-save") return { ...a, inBalance: false };
        if (a.id === "acc-cash") {
          // Поле savings может отсутствовать в ответе API.
          const cash = { ...a };
          Reflect.deleteProperty(cash, "savings");
          return cash;
        }
        return a;
      }),
      {
        ...bank,
        id: "acc-deposit",
        title: DEPOSIT,
        type: "deposit",
        savings: true,
        balance: 300000,
        startBalance: 300000,
        startDate: "2026-09-01",
        percent: 16,
        capitalization: true,
        endDateOffset: 12,
        endDateOffsetInterval: "month" as const,
        payoffStep: 1,
        payoffInterval: "month" as const,
      },
    ];
    const saved = new Map(zen.pushes.flatMap((p) => p.account ?? []).map((a) => [a.id, a]));
    return { ...diff, account: accounts.map((a) => saved.get(a.id) ?? a) };
  };
}

const accountRow = (page: Page, title: string) =>
  page.locator("table.acc-table").getByRole("row").filter({ hasText: title });

async function openEditor(page: Page, title: string) {
  await accountRow(page, title).getByRole("button", { name: "Изменить счёт", exact: true }).click();
  return page.getByRole("dialog");
}

async function saveEditor(dialog: Locator) {
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function sendAccountChanges(page: Page) {
  await page.getByTitle("Отправить изменения в Дзен-мани", { exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.getByTitle("Нет изменений, ожидающих отправки", { exact: true })).toHaveText("0");
}

async function screenshot(locator: Locator, filename: string) {
  if (!process.env.E2E_SHOTS) return;
  await locator.screenshot({ path: `${process.env.E2E_SHOTS}/${filename}.png`, animations: "disabled" });
}

test("признак «Накопительный» меняется отдельно от вида счёта и проходит синхронизацию (#154)", async ({ page, zen }) => {
  setupAccounts(zen);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/accounts");
  await setPushMode(page, "manual");
  const savingsSwitch = page.getByRole("switch", { name: "Накопительный счёт", exact: true });
  const accountType = page.getByRole("button", { name: "Вид счёта", exact: true });
  const flagsButton = page.getByRole("button", { name: /^Признаки/ });
  const savingsFilter = page.getByRole("checkbox", { name: "Только накопительные", exact: true });

  await flagsButton.click();
  await expect(savingsFilter.locator("..")).toHaveText("Только накопительные");
  await savingsFilter.check();
  await expect(accountRow(page, RESERVE)).toHaveCount(0);
  await expect(accountRow(page, DEPOSIT)).toBeVisible();
  await expect(accountRow(page, "Сбер")).toBeVisible();
  await savingsFilter.uncheck();
  await page.keyboard.press("Escape");

  const dialog = await openEditor(page, RESERVE);
  await expect(accountType).toHaveText("Банковский счёт");
  await expect(savingsSwitch).toHaveAccessibleDescription("В отчётах учитывать переводы на этот счёт как сбережения.");
  await expect(savingsSwitch).not.toBeChecked();
  await savingsSwitch.press("Space");
  await expect(savingsSwitch).toBeChecked();
  await expect(accountType).toHaveText("Банковский счёт");
  await screenshot(dialog, "savings-editor-enabled");
  await saveEditor(dialog);

  const review = page.getByTitle(/^Просмотреть изменения перед отправкой/);
  await expect(review).toHaveText("1");
  await review.click();
  await expect(dialog.getByText("Накопительный счёт", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Вид счёта", { exact: true })).toHaveCount(0);
  await dialog.getByText(RESERVE, { exact: true }).click();
  await expect(dialog.getByText("Накопительный счёт:", { exact: true }).locator("..")).toHaveText(/Нет\s*Да/);
  await screenshot(dialog, "savings-pending-change");
  await page.keyboard.press("Escape");
  await sendAccountChanges(page);
  expect(zen.pushes[0].account).toEqual([
    expect.objectContaining({ id: "acc-tbank", type: "checking", savings: true }),
  ]);
  await connectZen(page, "/accounts");

  await flagsButton.click();
  await savingsFilter.check();
  await expect(accountRow(page, RESERVE)).toBeVisible();
  await expect(accountRow(page, "Наличные")).toHaveCount(0);
  await screenshot(savingsFilter.locator("xpath=../.."), "savings-filter");
  await savingsFilter.uncheck();
  await page.keyboard.press("Escape");

  await page.goto("/");
  await page.evaluate(async () => {
    const store = (window as unknown as {
      __store: (name: string) => Promise<typeof import("../src/store/useDashboardLayoutStore")>;
    }).__store;
    await (await store("useDashboardLayoutStore")).useDashboardLayoutStore.getState().setHidden("capital", false);
  });
  const capital = page.locator('[data-tour="widget-capital"]');
  const savingsAmount = capital.getByText("Накопления", { exact: true }).locator("xpath=following-sibling::dd[1]");
  await expect(savingsAmount).toHaveText(/380\s000/);
  await expect(capital).toContainText("Отрицательные остатки");
  await screenshot(capital, "savings-capital");

  const settings = page.getByRole("button", { name: "Быстрые настройки", exact: true });
  const offBalance = page.getByRole("switch", { name: /^Счета вне баланса/ });
  await settings.click();
  await offBalance.click();
  await expect(offBalance).toBeChecked();
  await expect(savingsAmount).toHaveText(/630\s000/);
  await offBalance.click();
  await expect(offBalance).not.toBeChecked();
  await page.keyboard.press("Escape");

  await page.goto("/accounts");
  await openEditor(page, RESERVE);
  await expect(savingsSwitch).toBeChecked();
  await savingsSwitch.click();
  await screenshot(dialog, "savings-editor-disabled");
  await saveEditor(dialog);
  await sendAccountChanges(page);
  expect(zen.pushes[1].account).toEqual([
    expect.objectContaining({ id: "acc-tbank", type: "checking", savings: false }),
  ]);
  await connectZen(page, "/");
  await expect(savingsAmount).toHaveText(/300\s000/);
});

test("у наличных и карт отметка доступна, у вклада она сохраняется вместе с параметрами (#154)", async ({ page, zen }) => {
  setupAccounts(zen);
  await page.setViewportSize({ width: 1440, height: 1120 });
  await connectZen(page, "/accounts");
  await setPushMode(page, "manual");
  const savingsSwitch = page.getByRole("switch", { name: "Накопительный счёт", exact: true });
  for (const [title, checked] of [["Наличные", false], ["Сбер", true]] as const) {
    const dialog = await openEditor(page, title);
    await expect(savingsSwitch).toBeChecked({ checked });
    await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
  }
  const dialog = await openEditor(page, DEPOSIT);
  await expect(dialog.getByRole("button", { name: "Вид счёта", exact: true })).toHaveText("Депозит");
  await expect(savingsSwitch).toHaveCount(0);
  await expect(dialog.getByLabel("Ставка (%)")).toHaveValue("16");
  await screenshot(dialog, "savings-deposit");
  await dialog.getByLabel("Название", { exact: true }).fill("Вклад «На год» · обновлён");
  await saveEditor(dialog);
  await sendAccountChanges(page);
  expect(zen.pushes[0].account).toEqual([
    expect.objectContaining({
      id: "acc-deposit",
      title: "Вклад «На год» · обновлён",
      type: "deposit",
      savings: true,
      percent: 16,
      endDateOffset: 12,
      capitalization: true,
      payoffStep: 1,
      payoffInterval: "month",
    }),
  ]);
});
