/**
 * «Отчёт» в «Дайджесте»: выбор формата, выгрузка в PDF, HTML и Excel за выбранный
 * период, запрет выгрузки при скрытых суммах.
 */
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import type { Page } from "@playwright/test";
import { test, expect, connectZen } from "./harness";

const dialog = (page: Page) => page.getByRole("dialog").filter({ hasText: "Отчёт за" });

async function download(page: Page, format: "PDF" | "HTML" | "Excel") {
  await page.locator("[data-digest-report]").click();
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole("radio", { name: new RegExp(`^${format}`) }).click();
  const [file] = await Promise.all([page.waitForEvent("download"), dialog(page).locator("[data-report-download]").click()]);
  await expect(dialog(page)).toHaveCount(0);
  return file;
}

test("отчёт за месяц: PDF — файл PDF, HTML — самостоятельная страница с блоками отчёта", async ({ page }) => {
  await connectZen(page, "/digest");
  await page.locator("[data-digest-report]").click();
  await expect(dialog(page)).toContainText("Отчёт за октябрь 2026");
  await expect(dialog(page).getByRole("radio")).toHaveCount(3);
  await dialog(page).getByRole("button", { name: "Отмена" }).click();

  const pdf = await download(page, "PDF");
  expect(pdf.suggestedFilename()).toMatch(/^DzenAnalytics — отчёт 01\.10\.2026–31\.10\.2026\.pdf$/);
  expect((await readFile((await pdf.path())!)).subarray(0, 5).toString()).toBe("%PDF-");

  const html = await download(page, "HTML");
  const text = await readFile((await html.path())!, "utf8");
  expect(text.startsWith("<!doctype html>")).toBe(true);
  expect(text).toContain("Октябрь 2026");
  expect(text).toContain("@font-face");
  expect(text).toMatch(/<img[^>]* src="data:image\/png;base64,/);
  expect(text).not.toMatch(/[⁠⁣]/);
  // Листы за краем экрана после закрытия окна убраны.
  await expect(page.locator("[data-report-offscreen]")).toHaveCount(0);

  const file = await page.context().newPage();
  await file.setViewportSize({ width: 900, height: 1200 });
  await file.setContent(text);
  const sheets = file.locator(".pr-page");
  await expect(sheets.first()).toBeVisible();
  const n = await sheets.count();
  expect(n).toBeGreaterThanOrEqual(2);
  await expect(sheets.first().locator(".pr-foot")).toContainText(`1 / ${n}`);
  await expect(file.locator("[data-report-section=cover] .pr-kpi")).toHaveCount(4);
  // «Главное» — той же фразой, что в «Дайджесте».
  const headline = (await page.getByText(/^За \d+ дн/).first().innerText()).replace(/[⁠⁣]/g, "");
  expect((await file.locator("[data-report-headline]").innerText()).trim()).toBe(headline.trim());
  // Оформление графиков — атрибутами: снимок для PDF теряет стили классов
  // внутри SVG (подсказки ложились на график чёрной плашкой).
  expect(await file.locator(".pr-tip").evaluateAll((els) => els.every((e) => e.getAttribute("opacity") === "0"))).toBe(true);
  expect(await file.locator(".pr-chart text").evaluateAll((els) => els.every((e) => e.hasAttribute("font-size") || e.hasAttribute("fill")))).toBe(true);
  for (const key of ["days", "categories", "budget"]) await expect(file.locator(`[data-report-section=${key}]`)).toHaveCount(1);
  for (let i = 0; i < n; i++) {
    expect(await sheets.nth(i).locator("[data-report-section]").count()).toBeGreaterThan(0);
    expect(await sheets.nth(i).evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    if (process.env.E2E_SHOTS) await sheets.nth(i).screenshot({ path: `${process.env.E2E_SHOTS}/digest-report-${i + 1}.png` });
  }
  await file.close();
});

test("отчёт за месяц в Excel: листы по разделам, суммы — числами", async ({ page }) => {
  await connectZen(page, "/digest");
  const xlsx = await download(page, "Excel");
  expect(xlsx.suggestedFilename()).toMatch(/^DzenAnalytics — отчёт 01\.10\.2026–31\.10\.2026\.xlsx$/);
  if (process.env.E2E_SHOTS) await xlsx.saveAs(`${process.env.E2E_SHOTS}/digest-report.xlsx`);
  const zip = unzipSync(new Uint8Array(await readFile((await xlsx.path())!)));
  const workbook = strFromU8(zip["xl/workbook.xml"]);
  for (const name of ["Итоги", "По дням", "Категории", "Получатели", "Самое дорогое", "Бюджет"]) expect(workbook).toContain(`name="${name}"`);
  // Суммы — числами (<v>), а не текстом: по ним в Excel считаются формулы.
  const sheets = Object.keys(zip).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k));
  expect(sheets.some((k) => /<c r="B\d+"[^>]*><v>\d/.test(strFromU8(zip[k])))).toBe(true);
  // Листы для снимка PDF Excel не нужны — и после закрытия их нет.
  await expect(page.locator("[data-report-offscreen]")).toHaveCount(0);
});

test("бюджет в отчёте — те же итоги расходов и поступлений, что в карточках раздела «Бюджеты»", async ({ page }) => {
  const clean = (x: string) => x.replace(/[\u2060\u2063]/g, "").replace(/[\u00a0\u202f]/g, " ").trim();
  await connectZen(page, "/budgets");
  const lines = (await page.locator("main").innerText()).split("\n").map(clean).filter(Boolean);
  const card = (title: RegExp) => {
    const i = lines.findIndex((l) => title.test(l));
    return { fact: lines[i + 1], plan: lines[i + 2].replace(/^План /, "") };
  };
  const expense = card(/^РАСХОДЫ ЗА МЕСЯЦ$/);
  const income = card(/^(ПОСТУПЛЕНИЯ|ДЕНЬГИ НА МЕСЯЦ)( ЗА МЕСЯЦ)?$/);
  expect(expense.fact).toMatch(/₽$/);

  await page.goto("/digest");
  const html = await download(page, "HTML");
  const file = await page.context().newPage();
  await file.setContent(await readFile((await html.path())!, "utf8"));
  const budget = clean(await file.locator("[data-report-section=budget]").innerText()).replace(/\s+/g, " ");
  expect(budget).toContain(`Расходы ${expense.fact} из ${expense.plan}`);
  expect(budget).toContain(`${income.fact} из ${income.plan}`);
  await file.close();
});

test("#178 — месячный отчёт с планом только из переводов", async ({ page, zen }) => {
  zen.patchFull = diff => ({
    ...diff,
    user: diff.user.map(u => ({ ...u, planBalanceMode: "excludeOpeningBalance", planSettings: "[]" })),
    budget: [],
    reminderMarker: [{
      ...diff.reminderMarker![0], date: "2026-10-23", outcomeAccount: "acc-tbank", incomeAccount: "acc-save",
      outcome: 7000, income: 7000, tag: null, payee: "", comment: "",
    }],
  });
  await connectZen(page, "/budgets");
  await page.getByRole("button", { name: "Настройки бюджета" }).click();
  await page.getByRole("switch", { name: "Учитывать переводы", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Переводы", exact: true })).toBeVisible();
  await page.goto("/digest");
  const html = await download(page, "HTML");
  const file = await page.context().newPage();
  await file.setContent(await readFile(await html.path(), "utf8"));
  const table = file.locator('table[aria-label="Переводы в бюджете"]');
  for (const name of ["Списания", "Зачисления"]) {
    const row = table.locator("tbody tr").filter({ hasText: name });
    await expect(row.locator("td").nth(1)).toContainText(/7\s000/);
    await expect(row.locator("td").nth(2)).toContainText(/20\s000/);
  }
  if (process.env.E2E_SHOTS) {
    await table.screenshot({path: process.env.E2E_SHOTS + "/budget-178-report.png", animations: "disabled"});
  }
  await file.close();
});

test("отчёт за неделю — без бюджета: план помесячный", async ({ page }) => {
  await connectZen(page, "/digest");
  await page.getByRole("radio", { name: "По неделям" }).or(page.getByRole("button", { name: "По неделям", exact: true })).first().click();
  const pdf = await download(page, "PDF");
  expect(pdf.suggestedFilename()).toMatch(/^DzenAnalytics — отчёт \d\d\.\d\d\.\d{4}–\d\d\.\d\d\.\d{4}\.pdf$/);
  expect((await readFile((await pdf.path())!)).subarray(0, 5).toString()).toBe("%PDF-");
  const html = await download(page, "HTML");
  const text = await readFile((await html.path())!, "utf8");
  expect(text).toMatch(/Неделя \d/);
  expect(text).not.toContain('data-report-section="budget"');
  expect(text).toContain('data-report-section="days"');
  // Неделя ужата: ниже график, без второго графика трат по дням — три листа.
  expect((text.match(/data-report-page="/g) ?? []).length).toBeLessThanOrEqual(3);
  expect(text).not.toContain('aria-label="Траты по дням"');
});

test("«Скрыть суммы» — скачать нельзя, причина в окне", async ({ page }) => {
  await connectZen(page, "/digest");
  await page.evaluate(async () => {
    type S = { usePrivacyStore: { getState: () => { setHideAmounts: (v: boolean) => Promise<void> } } };
    const { usePrivacyStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("usePrivacyStore");
    await usePrivacyStore.getState().setHideAmounts(true);
  });
  await page.locator("[data-digest-report]").click();
  await expect(dialog(page).locator("[data-report-download]")).toBeDisabled();
  await expect(dialog(page).locator("[data-report-blocked]")).toContainText("Скрыть суммы");
});

for (const pick of ["текущий месяц", "Сентябрь 2026", "неделя"] as const) {
  test(`в отчёте — всё, что на странице «Дайджеста» (${pick}): итоги, получатели, впервые, «выстрелило», самое дорогое, наблюдения`, async ({ page }) => {
    await connectZen(page, "/digest");
    if (pick === "неделя") await page.getByRole("radio", { name: "По неделям" }).or(page.getByRole("button", { name: "По неделям", exact: true })).first().click();
    if (pick === "Сентябрь 2026") await page.getByRole("button", { name: /^Сентябрь 2026/ }).first().click();
    const clean = (s: string) => s.replace(/[\u2060\u2063]/g, "").replace(/[\u00a0\u202f]/g, " ").replace(/\s+/g, " ").trim();
    const card = (title: string) => page.locator("section, .card, [class*=card]").filter({ has: page.getByText(title, { exact: true }) }).last();
    const lines = async (title: string) =>
      (await card(title).count()) ? (await card(title).innerText()).split("\n").map(clean).filter(Boolean).slice(1) : [];

    // Что должно попасть в отчёт — прочитано с самой страницы.
    const expected: string[] = [];
    const main = (await page.locator("main").innerText()).split("\n").map(clean).filter(Boolean);
    for (const label of ["ДОХОД", "РАСХОД", "ЧИСТЫЙ ПОТОК", "НОРМА СБЕРЕЖЕНИЙ"]) {
      const i = main.indexOf(label);
      expected.push(main[i + 1], main[i + 2]); // число и подпись под ним
    }
    const names = (ls: string[]) => ls.filter((l) => !/₽|покуп|^[A-ZА-ЯЁ →]+$|%|не было/.test(l));
    expected.push(...names(await lines("Где тратили")), ...names(await lines("Впервые")));
    expected.push(...names(await lines("Категории, где «выстрелило»")));
    const pricey = await lines("Самое дорогое за период");
    for (let i = 0; i + 2 < pricey.length; i += 3) {
      expected.push(pricey[i]);
      const parts = pricey[i + 1].split(" · ");
      if (parts.length > 2) expected.push(parts.slice(2).join(" · ")); // комментарий
    }
    for (const tile of await page.locator("[data-observation]").all()) {
      expected.push((await tile.getAttribute("data-observation"))!);
      expected.push(clean(await tile.locator(".text-2xl").innerText()));
      expected.push(clean(await tile.locator("p").last().innerText()));
    }

    const html = await download(page, "HTML");
    const file = await page.context().newPage();
    await file.setContent(await readFile((await html.path())!, "utf8"));
    const report = clean(await file.locator(".pr-doc").innerText());
    const missing = expected.filter((s) => s && !report.includes(s));
    expect(missing, `нет в отчёте: ${missing.join(" | ")}`).toEqual([]);
    expect(expected.length).toBeGreaterThan(12);
    await file.close();
  });
}
