/**
 * Бюджет по правилам «Планов» Дзен-мани: переводы через границу баланса —
 * строками своих групп, входящий баланс — первой строкой поступлений, а статья
 * открывается окном со сводкой (план, остаток, подкатегории) над операциями.
 */
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { test, expect, connectZen } from "./harness";
import type { ZenDiffResponse, ZenTransaction } from "../src/lib/zenmoney";

type Zen = { patchFull: ((diff: ZenDiffResponse) => ZenDiffResponse) | null };

test("#178 — переводы в накопления видны в будущем году до первого списания", async ({page, zen}) => {
  zen.patchFull = diff => {
    const transfer = {
      ...diff.reminderMarker![0], id: "oct-save", date: "2027-10-10",
      outcomeAccount: "acc-tbank", incomeAccount: "acc-save",
      outcome: 7000, income: 7000, tag: null, payee: "", comment: "#Резерв",
    };
    return {
      ...diff,
      account: diff.account.map(a => a.id === "acc-save" ? {...a, title: "Копилка", inBalance: false} : a),
      reminderMarker: [
        transfer,
        {...transfer, id: "jan-save", date: "2027-01-15", income: 2000, outcome: 2000, comment: ""},
      ],
    };
  };
  await page.setViewportSize({width: 1440, height: 900});
  await connectZen(page, "/budgets");
  await page.getByRole("button", {name: "Год", exact: true}).first().click();
  await page.getByTitle("Следующий год", {exact: true}).click();
  const settings = page.getByRole("button", {name: "Настройки бюджета"});
  const toggle = async (label: string) => {
    await settings.click();
    await page.getByRole("switch", {name: label, exact: true}).click();
    await page.keyboard.press("Escape");
  };
  await toggle("Счета вне баланса в бюджете");
  const rows = page.getByRole("row").filter({has: page.getByText("Переводы", {exact: true})});
  await expect(rows).toHaveCount(0);
  await toggle("Учитывать переводы");
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) {
    const cells = row.locator("td");
    await expect(cells.nth(0)).toContainText(/9\s000/);
    await expect(cells.nth(3)).toContainText(/2\s000/);
    await expect(cells.nth(30)).toContainText(/7\s000/);
    await expect(cells.nth(31)).not.toContainText(/7\s000/);
  }
  await rows.first().getByRole("button", {name: "Показать подкатегории"}).click();
  await expect(page.getByRole("rowheader").filter({hasText: "Копилка"})).toBeVisible();
  if (process.env.E2E_SHOTS) {
    const table = await rows.first().evaluate(el => el.closest("table")!.getBoundingClientRect().bottom);
    await page.screenshot({path: process.env.E2E_SHOTS + "/budget-178.png", animations: "disabled",
      clip: {x: 0, y: 0, width: 1440, height: table + 18}});
  }
  await rows.first().locator("td").nth(3).getByRole("button", {name: /Показать план переводов/}).click();
  const detail = page.locator("[data-budget-cell-planned]");
  await expect(detail).toContainText("Копилка");
  await expect(detail).toContainText(/2\s000/);
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  await toggle("Счета вне баланса в бюджете");
  await expect(rows).toHaveCount(1);
  await settings.click();
  await page.getByRole("button", {name: /^Теги:/}).click();
  const reserve = page.getByRole("checkbox", {name: "#Резерв", exact: true});
  await reserve.click();
  await expect(reserve).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(reserve).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(rows.first().locator("td").first()).toContainText(/7\s000/);
  // По этому тегу есть только перевод. В годовой форме должна быть хотя бы одна страница.
  await page.getByRole("button", { name: "Скачать годовой отчёт" }).click();
  await page.getByRole("menuitem", { name: /Годовая форма PDF/ }).click();
  const pdfRoot = page.locator(".print-year-form-root");
  await expect(pdfRoot).toContainText("Переводы — списания");
  await expect(pdfRoot).toContainText(/7\s000/);
  await expect(pdfRoot).not.toContainText("Переводы — зачисления");
  await expect(pdfRoot.locator(".print-bar-label").first()).toHaveText("Списания");
  await page.getByRole("dialog").getByRole("button", { name: "Скачать PDF" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "По тегу #Резерв", exact: true }).click();
  const file = await download;
  const bytes = await readFile(await file.path());
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  if (process.env.E2E_SHOTS) await file.saveAs(process.env.E2E_SHOTS + "/budget-178-form.pdf");
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("button", {name: "Месяц", exact: true}).first().click();
  const block = page.getByRole("heading", {name: "Переводы", exact: true}).locator("../..");
  await expect(block).toContainText(/План\D*7\s000/);
  const savings = block.getByRole("button", {name: /Копилка/});
  await expect(savings).toContainText(/Факт\s*—/);
  if (process.env.E2E_SHOTS) {
    await block.screenshot({path: process.env.E2E_SHOTS + "/budget-178-month.png", animations: "disabled"});
  }
  await savings.click();
  await expect(detail).toContainText(/7\s000/);
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  await toggle("Учитывать переводы");
  await expect(block).toHaveCount(0);
  await page.getByRole("button", {name: "Год", exact: true}).first().click();
  await expect(rows).toHaveCount(0);
  // План должен быть доступен и без единой фактической операции в ленте.
  await page.evaluate(async () => {
    type Store = { useDataStore: { setState: (patch: object) => void } };
    const { useDataStore } = await (window as unknown as { __store: (n: string) => Promise<Store> }).__store("useDataStore");
    useDataStore.setState({ transactions: [], transactionsRaw: [] });
  });
  await toggle("Учитывать переводы");
  await expect(rows.first().locator("td").first()).toContainText(/7\s000/);
});

test("#178 — предстоящие переводы меняют остаток один раз, просроченные видны отдельно", async ({ page, zen }) => {
  zen.patchFull = diff => {
    const marker = {
      ...diff.reminderMarker![0], id: "future", date: "2026-10-25",
      outcomeAccount: "acc-tbank", incomeAccount: "acc-save",
      outcome: 2000, income: 2000, tag: null, payee: "", comment: "",
    };
    return {
      ...diff,
      user: diff.user.map(u => ({ ...u, planBalanceMode: "balance", planSettings: "[]" })),
      account: diff.account.map(a => ({
        ...a, balance: a.id === "acc-tbank" ? 10000 : 0,
        title: ["acc-save", "acc-usd"].includes(a.id) ? "Вклад" : a.title,
        inBalance: a.id === "acc-tbank",
      })),
      budget: [],
      transaction: [{ ...diff.transaction.find(t => t.incomeAccount !== t.outcomeAccount)!,
        date: "2026-10-09", outcome: 500, income: 500, reminderMarker: "done" }],
      reminderMarker: [
        marker,
        { ...marker, id: "late", date: "2026-10-08", outcome: 1000, income: 1000 },
        { ...marker, id: "done", date: "2026-10-09", outcome: 500, income: 500 },
      ],
    };
  };
  await connectZen(page, "/budgets");
  const toggle = async (label: string) => {
    await page.getByRole("button", { name: "Настройки бюджета" }).click();
    await page.getByRole("switch", { name: label, exact: true }).click();
    await page.keyboard.press("Escape");
  };
  await toggle("Учитывать переводы");
  const summary = page.getByTestId("month-plan-summary");
  await expect(summary).toContainText(/7\s000/);
  const payment = page.getByRole("button", { name: /Вклад · RUB/ });
  await expect(payment).toContainText(/3\s500/);
  await payment.click();
  const detail = page.locator("[data-budget-cell-summary]");
  await expect(detail.locator("[data-budget-cell-planned=upcoming]")).toContainText(/Вклад · RUB.*2\s000/);
  await expect(detail.locator("[data-budget-cell-planned=overdue]")).toContainText(/Вклад · RUB.*1\s000/);
  if (process.env.E2E_SHOTS) {
    await detail.screenshot({path: process.env.E2E_SHOTS + "/budget-178-detail.png", animations: "disabled"});
  }
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  await toggle("Счета вне баланса в бюджете");
  await expect(summary).toContainText(/10\s000/);
  await toggle("Счета вне баланса в бюджете");
  await expect(summary).toContainText(/7\s000/);
  const main = page.locator("main");
  await main.locator("button", { has: page.locator("svg.lucide-chevron-right") }).first().click();
  await expect(main.getByRole("button", { name: "Ноябрь 26 г." })).toBeVisible();
  await expect(main.locator(".card", { hasText: "Входящий баланс" }).first()).toContainText(/7\s000/);
  expect(zen.pushes).toHaveLength(0);
});

async function setup(page: Page, zen: Zen, mode: string, settings: string[] = []) {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((t) => t.outcomeAccount !== t.incomeAccount)!;
    const back: ZenTransaction = {
      ...sample,
      id: "tx-from-save",
      date: "2026-10-07",
      outcome: 5_000,
      income: 5_000,
      outcomeAccount: "acc-save",
      incomeAccount: "acc-tbank",
      comment: "Из накоплений",
    };
    return {
      ...diff,
      // Накопительный счёт — вне баланса: переводы на него становятся строками.
      account: diff.account.map((a) => (a.id === "acc-save" ? { ...a, inBalance: false } : a)),
      transaction: [...diff.transaction, back],
      user: diff.user.map((u) => ({ ...u, planBalanceMode: mode, planSettings: JSON.stringify(settings) })),
    };
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/budgets");
}

test("«Баланс vs Расходы»: накопления строками и входящий баланс", async ({ page, zen }) => {
  await setup(page, zen, "balance");
  const main = page.locator("main");
  // Одинаковые подписи с обеих сторон, как в приложении: «Накопления» — и
  // перевод на накопительный (расход), и с него (поступление).
  await expect(main.getByRole("button", { name: "Накопления", exact: true })).toHaveCount(2);
  await expect(main.getByText("Входящий баланс", { exact: true })).toBeVisible();
  // С входящим балансом сторона поступлений — «Деньги на месяц», как в приложении.
  await expect(main.getByText(/деньги на месяц/i).first()).toBeVisible();

  // Строку перевода нельзя запланировать: в Дзен-мани плана у неё нет.
  // Поступления теперь над расходами (как в «Планах») — строку расходов
  // («в копилку», 20 000) берём по сумме, а не первой по порядку.
  const row = main
    .locator(".card", { has: page.getByRole("button", { name: "Накопления", exact: true }) })
    .filter({ hasText: "20 000" });
  await expect(row).toHaveCount(1);

  // Окно статьи: сводка над операциями.
  await main.getByRole("button", { name: "Продукты", exact: true }).click();
  const summary = page.locator("[data-budget-cell-summary]");
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("План");
  await expect(summary).toContainText("Потрачено");
  await expect(summary).toContainText("Остаток");
});

test("будущий месяц: входящий баланс — прогнозом", async ({ page, zen }) => {
  await setup(page, zen, "balance");
  const main = page.locator("main");
  await expect(main.getByText("Входящий баланс", { exact: true })).toBeVisible();
  const next = main.locator("button", { has: page.locator("svg.lucide-chevron-right") }).first();
  await next.click();
  await expect(main.getByRole("button", { name: "Ноябрь 26 г." })).toBeVisible();
  // В будущем месяце строка есть — прогноз остатка на конец текущего.
  const row = main.locator(".card", { hasText: "Входящий баланс" }).first();
  await expect(row).toBeVisible();
  await expect(row).not.toContainText(/^\s*0 ₽/);
});

test("«Доходы vs Расходы»: выключенная группа и без входящего баланса", async ({ page, zen }) => {
  await setup(page, zen, "excludeOpeningBalance", ["excludeTransferToSavings"]);
  const main = page.locator("main");
  // Перевод НА накопительный выключен — осталась только строка поступления.
  await expect(main.getByRole("button", { name: "Накопления", exact: true })).toHaveCount(1);
  await expect(main.getByText("Входящий баланс", { exact: true })).toHaveCount(0);
  // Без входящего баланса — «Поступления», как в «Планах» Дзен-мани.
  await expect(main.getByText(/поступления за месяц/i).first()).toBeVisible();
  await expect(main.getByText("Деньги на месяц", { exact: true })).toHaveCount(0);
});

test("«Счета вне баланса» в настройках бюджета: накопления — внутренний перевод, трата с него — в факт", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const food = diff.transaction.find((t) => t.tag?.[0] === "tag-food" && t.outcome > 0 && !t.income)!;
    const spend: ZenTransaction = {
      ...food,
      id: "tx-off-spend",
      date: "2026-10-08",
      outcome: 7_777,
      outcomeAccount: "acc-save",
      incomeAccount: "acc-save",
      comment: "С накопительного",
    };
    return {
      ...diff,
      account: diff.account.map((a) => (a.id === "acc-save" ? { ...a, inBalance: false } : a)),
      transaction: [...diff.transaction, spend],
      user: diff.user.map((u) => ({ ...u, planBalanceMode: "balance", planSettings: "[]" })),
    };
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/budgets");
  const main = page.locator("main");
  // По умолчанию — как в Дзен-мани: перевод на накопительный строкой.
  await expect(main.getByRole("button", { name: "Накопления", exact: true })).toHaveCount(1);
  const expenseCard = main.getByText("Расходы за месяц").locator("xpath=ancestor::*[contains(@class,'card') or contains(@class,'tray-core')][1]");
  const before = await expenseCard.innerText();

  await page.getByRole("button", { name: "Настройки бюджета" }).click();
  const sw = page.getByRole("switch", { name: "Счета вне баланса в бюджете" });
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  // Накопительный теперь внутри: строк «Накопления» нет, трата с него — в факте.
  await expect(main.getByRole("button", { name: "Накопления", exact: true })).toHaveCount(0);
  await expect(expenseCard).not.toHaveText(before);
});

test("поступления — над расходами, как в «Планах»", async ({ page, zen }) => {
  await setup(page, zen, "balance");
  const main = page.locator("main");
  const income = main.locator("h2", { hasText: /^(Деньги на месяц|Поступления)$/ }).first();
  const expense = main.locator("h2", { hasText: /^Расходы$/ }).first();
  expect((await income.boundingBox())!.y).toBeLessThan((await expense.boundingBox())!.y);
});

test("строки как в «Планах»: группы переводов, затем «Вне плана» свёрнутой строкой; «Платежи на …» у группы", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const markers = diff.reminderMarker ?? [];
    const m = markers[0];
    // Назначенный перевод на накопительный вне баланса — «Платежи на …».
    const toSave = {
      ...m,
      id: "mk-to-save",
      date: "2026-10-28",
      outcome: 7_000,
      income: 7_000,
      outcomeAccount: "acc-tbank",
      incomeAccount: "acc-save",
      tag: null,
      reminder: m.reminder,
      payee: "",
      comment: "В копилку",
    };
    return {
      ...diff,
      account: diff.account.map((a) => (a.id === "acc-save" ? { ...a, inBalance: false } : a)),
      reminderMarker: [...markers, toSave],
      user: diff.user.map((u) => ({ ...u, planBalanceMode: "balance", planSettings: "[]" })),
    };
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/budgets");
  const main = page.locator("main");
  const savings = main.getByRole("button", { name: "Накопления", exact: true }).first();
  const outOfPlan = main.getByRole("button", { name: /Вне плана/ }).first();
  await expect(outOfPlan).toBeVisible();
  await expect(outOfPlan).toHaveAttribute("aria-expanded", "false");
  // «Вне плана» — после групп переводов.
  expect((await outOfPlan.boundingBox())!.y).toBeGreaterThan((await savings.boundingBox())!.y);
  // У группы — назначенное на остаток месяца.
  await expect(main.getByText(/Платежи на \u2060?7\s000/).first()).toBeVisible();
  // Раскрывается — внутри сами статьи без плана.
  await outOfPlan.click();
  await expect(outOfPlan).toHaveAttribute("aria-expanded", "true");
});
