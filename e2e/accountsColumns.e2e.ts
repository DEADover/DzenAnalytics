/**
 * Таблица «Счета»: владелец и пометки — своими столбцами, а не чипами у
 * названия. «Владелец» есть только при совместном доступе: на личном
 * аккаунте у всех счетов он один.
 */
import { test, expect, connectZen, readMeta } from "./harness";
import type { Locator } from "@playwright/test";

const SPOUSE = 1002;
const SHOW_ZERO = "Показать с нулевым остатком";

async function screenshot(locator: Locator, name: string) {
  if (!process.env.E2E_SHOTS) return;
  await locator.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, animations: "disabled" });
}

test("личный аккаунт: столбца «Владелец» нет", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/accounts");
  const head = page.locator("table.acc-table thead");
  await expect(head.getByText("Счёт", { exact: true })).toBeVisible();
  await expect(head.getByText("Владелец", { exact: true })).toHaveCount(0);
});

test("совместный доступ: «Владелец» столбцом, у счёта без владельца — «Общий»", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    user: [...diff.user, { ...diff.user[0], id: SPOUSE, login: "spouse" }],
    account: diff.account.map((a, i) => ({ ...a, role: i === 0 ? null : a.id === "acc-sber" ? SPOUSE : diff.user[0].id })),
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/accounts");
  const table = page.locator("table.acc-table");
  await expect(table.locator("thead").getByText("Владелец", { exact: true })).toBeVisible();
  await expect(table.locator("tbody").getByText("Общий", { exact: true }).first()).toBeVisible();
  await expect(table.locator("tbody").getByText("spouse", { exact: true }).first()).toBeVisible();
});

test("«Капитал»: счёт с нулём и без операций доступен; сброс фильтров не включает архив", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    account: [
      ...diff.account,
      { ...diff.account[0], id: "acc-empty", title: "Пустой кошелёк", type: "emoney", balance: 0, startBalance: 0, archive: false },
    ],
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/accounts");
  const table = page.locator("table.acc-table");
  await expect(table.getByText("Пустой кошелёк", { exact: true })).toHaveCount(0);
  await page.evaluate(async () => {
    const store = (window as unknown as {
      __store: (n: string) => Promise<typeof import("../src/store/useAccountsViewStore")>;
    }).__store;
    const { useAccountsViewStore } = await store("useAccountsViewStore");
    await useAccountsViewStore.getState().patch({ typeFilter: ["Кошелёк"] });
  });
  await page.getByRole("button", { name: SHOW_ZERO, exact: true }).click();
  await expect(table.getByText("Пустой кошелёк", { exact: true })).toBeVisible();

  // Фильтры, под которые не подходит ни один счёт, → «Сбросить фильтры».
  await page.evaluate(async () => {
    type S = { getState: () => { patch: (p: Record<string, unknown>) => Promise<void> } };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
    const { useAccountsViewStore } = await store("useAccountsViewStore");
    await useAccountsViewStore.getState().patch({ balanceScope: "out", onlySavings: true, showArchived: false });
  });
  await page.getByRole("button", { name: "Сбросить фильтры", exact: true }).click();
  await expect(table.getByText("Пустой кошелёк", { exact: true })).toHaveCount(0);
  const showArchived = await page.evaluate(async () => {
    type S = { getState: () => { showArchived: boolean } };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
    const { useAccountsViewStore } = await store("useAccountsViewStore");
    return useAccountsViewStore.getState().showArchived;
  });
  expect(showArchived).toBe(false);
});

test("«Счета»: кнопка сброса фильтров списка рядом с группировкой", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/accounts");
  const reset = page.getByRole("button", { name: "Сбросить фильтры списка счетов" });
  await expect(reset).toBeDisabled();
  await page.evaluate(async () => {
    type S = { getState: () => { patch: (p: Record<string, unknown>) => Promise<void> } };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
    const { useAccountsViewStore } = await store("useAccountsViewStore");
    await useAccountsViewStore.getState().patch({ onlySavings: true });
  });
  await expect(reset).toBeEnabled();
  await reset.click();
  await expect(reset).toBeDisabled();
});

test("«Капитал»: показ нулевых остатков сохраняется и действует в таблице и карточках (#155)", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    account: [
      ...diff.account.map((a) => a.id === "acc-sber" ? { ...a, balance: -2000 } : a),
      { ...diff.account[0], id: "acc-zero", title: "Карта без остатка", balance: 0 },
      { ...diff.account[0], id: "acc-archived-zero", title: "Архивная карта без остатка", balance: 0, archive: true },
      { ...diff.account[0], id: "acc-archived-funded", title: "Архивная карта с остатком", balance: 500, archive: true },
    ],
  });
  await page.setViewportSize({ width: 1440, height: 1100 });
  await connectZen(page, "/accounts");
  const flags = page.getByRole("button", { name: /^Признаки/ });
  const list = page.locator(".card-tray").filter({ has: flags });
  const account = (name: string) => list.getByText(name, { exact: true });
  const showZero = page.getByRole("checkbox", { name: SHOW_ZERO, exact: true });
  const reset = page.getByRole("button", { name: "Сбросить фильтры списка счетов" });

  await expect(account("Карта без остатка")).toHaveCount(0);
  await expect(account("Т-Банк")).toBeVisible();
  await expect(account("Сбер")).toBeVisible();
  await expect(reset).toBeDisabled();
  await flags.click();
  await expect(showZero).not.toBeChecked();
  await screenshot(list, "accounts-zero-balances-hidden");
  await showZero.check();
  await expect(flags).toHaveText("Признаки1");
  await expect(account("Карта без остатка")).toBeVisible();
  await screenshot(list, "accounts-zero-balances-shown");
  await expect.poll(() => readMeta<{ showZeroBalances: boolean }>(page, "accountsView"))
    .toMatchObject({ showZeroBalances: true });

  await page.reload();
  await expect(flags).toHaveText("Признаки1");
  await expect(account("Карта без остатка")).toBeVisible();
  await flags.click();
  await expect(showZero).toBeChecked();
  await page.getByRole("checkbox", { name: "Показать архивные", exact: true }).check();
  await expect(account("Архивная карта без остатка")).toBeVisible();
  await expect(account("Архивная карта с остатком")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Группировка", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "По типу счёта", exact: true }).click();
  await list.getByRole("button", { name: "Карточки", exact: true }).click();
  await expect(list.locator("table.acc-table")).toHaveCount(0);
  await expect(account("Карта без остатка")).toBeVisible();
  await expect(account("Т-Банк")).toBeVisible();
  await expect(account("Сбер")).toBeVisible();
  await expect(account("Архивная карта без остатка")).toBeVisible();
  await expect(account("Архивная карта с остатком")).toBeVisible();
  await screenshot(list, "accounts-cards-zero-balances-shown");

  await flags.click();
  await showZero.uncheck();
  await expect(account("Карта без остатка")).toHaveCount(0);
  await expect(account("Архивная карта без остатка")).toHaveCount(0);
  await expect(account("Архивная карта с остатком")).toBeVisible();
  await page.keyboard.press("Escape");
  await reset.click();
  await expect(reset).toBeDisabled();
  await expect(account("Карта без остатка")).toHaveCount(0);
  await expect(account("Архивная карта с остатком")).toHaveCount(0);
  await expect(list.getByRole("button", { name: "По типу счёта", exact: true })).toBeVisible();
});

test("«Капитал»: скрытие нулевых остатков оставляет счета из CSV с неизвестным остатком (#155)", async ({ page }) => {
  await page.goto("/settings?source=csv");
  const csv = [
    "date;income;incomeAccountName;incomeCurrencyShortTitle;outcome;outcomeAccountName;outcomeCurrencyShortTitle",
    "2026-10-10;100;Карта из CSV;RUB;0;Карта из CSV;RUB",
    "2026-10-11;0;Карта из CSV;RUB;100;Карта из CSV;RUB",
  ].join("\n");
  await page.locator('input[type="file"][accept*=".csv"]').setInputFiles({
    name: "accounts.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/accounts");
  const imported = page.locator("table.acc-table").getByRole("row").filter({ hasText: "Карта из CSV" });
  await expect(imported).toContainText(/0\s*₽/);
  await page.getByRole("button", { name: /^Признаки/ }).click();
  await expect(page.getByRole("checkbox", { name: SHOW_ZERO, exact: true })).not.toBeChecked();
  await expect(imported).toBeVisible();
});

test("«Капитал»: отсутствующий и ненулевой валютный остатки не скрываются (#155)", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const missing = { ...diff.account[0], id: "acc-unknown", title: "Счёт без данных об остатке" };
    Reflect.deleteProperty(missing, "balance");
    return {
      ...diff,
      account: [...diff.account.map((a) => a.id === "acc-usd" ? { ...a, balance: 0.00001 } : a), missing],
    };
  };
  await connectZen(page, "/accounts");
  const table = page.locator("table.acc-table");
  await expect(table.getByText("Счёт без данных об остатке", { exact: true })).toBeVisible();
  await expect(table.getByText("Валютный счёт", { exact: true })).toBeVisible();
});

test("«Капитал»: кнопки списка остаются справа при изменении счётчика и суммы (#155)", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const bank = diff.account[0];
    return {
      ...diff,
      account: [
        ...diff.account.map((a, i) => ({
          ...a,
          instrument: bank.instrument,
          balance: i === 0 ? 100000000 - 998 : 1,
        })),
        ...Array.from({ length: 1000 - diff.account.length }, (_, i) => ({
          ...bank,
          id: `acc-layout-${i}`,
          title: `Счёт ${i + 1}`,
          balance: i === 0 ? 0 : 1,
        })),
      ],
    };
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await connectZen(page, "/accounts");
  const controls = page.getByRole("group", { name: "Управление списком счетов" });
  const positions = () => controls.getByRole("button").evaluateAll((buttons) =>
    buttons.map((button) => Math.round(button.getBoundingClientRect().left))
  );
  await expect(controls).toContainText(/999 из 1000/);
  await expect(controls).toContainText(/100\s000\s000\s*₽/);
  await expect(controls.getByRole("button", { name: /^Тип:/ })).toBeVisible();
  const before = await positions();
  await screenshot(controls, "accounts-toolbar-large-totals");

  await controls.getByRole("button", { name: /^Признаки/ }).click();
  await page.getByRole("checkbox", { name: "Только накопительные", exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(controls).toContainText(/1 из 1000/);
  await expect(controls).toContainText(/Общий остаток:[^\d]*1\s*₽/);
  expect(await positions()).toEqual(before);
});

test("«Счета»: фильтры во второй строке, переключатель вида остаётся сверху", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    company: [{ id: 101, title: "Т-Банк" }],
    account: diff.account.map((a, i) => i === 0 ? { ...a, company: 101 } : a),
  });
  await page.setViewportSize({ width: 1486, height: 900 });
  await connectZen(page, "/accounts");
  const controls = page.getByRole("group", { name: "Управление списком счетов" });
  const filters = controls.getByRole("group", { name: "Фильтры и сортировка счетов" });
  const type = filters.getByRole("button", { name: /^Тип:/ });
  const bank = filters.getByRole("button", { name: /^Банк:/ });
  const table = controls.getByRole("button", { name: "Таблица", exact: true });
  const cards = controls.getByRole("button", { name: "Карточки", exact: true });
  const sort = filters.getByRole("button", { name: "По сумме", exact: true });
  const centerY = async (control: Locator) => {
    const box = (await control.boundingBox())!;
    return box.y + box.height / 2;
  };
  await expect(bank).toBeVisible();
  expect(await centerY(table)).toBeLessThan(await centerY(bank));
  expect((await type.boundingBox())!.x).toBeCloseTo((await controls.boundingBox())!.x, 0);
  const tableViewX = (await table.boundingBox())!.x;
  await screenshot(controls, "accounts-table-two-toolbar-rows");

  await cards.click();
  await expect(sort).toBeVisible();
  expect(await centerY(cards)).toBeLessThan(await centerY(sort));
  expect(Math.abs((await centerY(sort)) - (await centerY(bank)))).toBeLessThan(2);
  expect((await table.boundingBox())!.x).toBeCloseTo(tableViewX, 0);
  await screenshot(controls, "accounts-cards-two-toolbar-rows");

  await page.setViewportSize({ width: 1024, height: 900 });
  expect(await centerY(cards)).toBeLessThan(await centerY(bank));
  expect(Math.abs((await centerY(sort)) - (await centerY(bank)))).toBeLessThan(2);
});

test("совместный доступ: при переходе в «Счета» столбцы и владельцы не перескакивают", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    user: [...diff.user, { ...diff.user[0], id: SPOUSE, login: "spouse" }],
    account: diff.account.map((a, i) => ({ ...a, role: i === 0 ? null : a.id === "acc-sber" ? SPOUSE : diff.user[0].id })),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/");
  await page.waitForTimeout(500);
  // Шапка и первые владельцы — в каждом кадре перехода; меняться не должны.
  const seen = await page.evaluate(async () => {
    const a = [...document.querySelectorAll("nav a")].find((x) => x.textContent?.trim() === "Счета") as HTMLElement;
    a.click();
    const out: string[] = [];
    const t0 = performance.now();
    while (performance.now() - t0 < 1200) {
      const th = [...document.querySelectorAll("main table thead th")].map((x) => x.textContent?.trim()).join("|");
      const owners = [...document.querySelectorAll("main table tbody tr")]
        .slice(0, 3)
        .map((r) => r.children[2]?.textContent?.trim())
        .join(",");
      const s = `${th} :: ${owners}`;
      if (th && out[out.length - 1] !== s) out.push(s);
      await new Promise((r) => requestAnimationFrame(r));
    }
    return out;
  });
  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain("Тип|Владелец|Остаток");
  expect(seen[0]).toContain("e2e");
  await screenshot(page.locator("table.acc-table"), "accounts-owners");
});
