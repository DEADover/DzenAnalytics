/**
 * Действие бюджета — одна кнопка-значок рядом с настройками: в «Месяце» —
 * «Заполнить план», в «Годе» и на «Дашборде» — меню выгрузки (годовой отчёт
 * или годовая форма PDF). Место постоянное: при переключении видов ничего в
 * шапке не сдвигается.
 */
import type { Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { test, expect, connectZen, setPushMode } from "./harness";

test("кнопка рядом с настройками: «Заполнить план» в месяце, отчёт в году и на дашборде, без сдвигов", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/budgets");
  const settings = page.getByRole("button", { name: "Настройки бюджета" });
  const xOf = async () => (await settings.boundingBox())!.x;
  const segX = async () =>
    (await page.getByRole("button", { name: "Дашборд", exact: true }).first().boundingBox())!.x;

  await page.getByRole("button", { name: "Месяц", exact: true }).first().click();
  const fill = page.getByRole("button", { name: "Заполнить план" });
  await expect(fill).toHaveCount(1);
  const monthX = await xOf();
  const monthSeg = await segX();
  await fill.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // Поступления первыми — как и на странице.
  const text = await dialog.innerText();
  expect(text.search(/Поступления/i)).toBeGreaterThanOrEqual(0);
  expect(text.search(/Расходы/i)).toBeGreaterThan(text.search(/Поступления/i));
  await page.keyboard.press("Escape");

  for (const view of ["Год", "Дашборд"]) {
    await page.getByRole("button", { name: view, exact: true }).first().click();
    await expect(page.getByRole("button", { name: "Заполнить план" })).toHaveCount(0);
    const report = page.getByRole("button", { name: "Скачать годовой отчёт" });
    await expect(report).toHaveCount(1);
    expect(await xOf()).toBe(monthX);
    expect(await segX()).toBe(monthSeg);
    await report.click();
    await expect(page.getByRole("menuitem", { name: /Годовой отчёт/ })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /Годовая форма PDF/ })).toBeVisible();
    await page.getByRole("menuitem", { name: /Годовой отчёт/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // PDF-формы (#165): к месяцу / к году / обе — после выбора PDF.
    await dialog.getByRole("radio", { name: /PDF/i }).click();
    await expect(dialog.getByRole("group", { name: "Форма PDF" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "К месяцу" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "К году" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Обе" })).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

test("годовая форма PDF: факт учитывает выбор в форме (#164)", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((tx) => tx.outcome > 0 && tx.income === 0)!;
    return {
      ...diff,
      transaction: [
        ...diff.transaction,
        {
          ...sample,
          id: "year-form-assets",
          date: "2026-10-05",
          outcome: 217,
          income: 0,
          comment: "Вклад #Assets",
        },
        {
          ...sample,
          id: "year-form-plain",
          date: "2026-10-06",
          outcome: 383,
          income: 0,
          comment: "Без тега",
        },
      ],
    };
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/budgets");
  await page.getByRole("button", { name: "Год", exact: true }).first().click();
  await page.getByRole("button", { name: "Скачать годовой отчёт" }).click();
  await page.getByRole("menuitem", { name: /Годовая форма PDF/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Годовая форма за/)).toBeVisible();
  await expect(dialog.getByLabel("Год формы")).toBeVisible();
  const tags = dialog.getByRole("button", { name: /^Теги/ });
  await expect(tags).toBeVisible();
  await expect(tags).toHaveAccessibleName(/Теги:.*Все/);
  await tags.click();
  const assets = page.getByRole("checkbox", { name: "#Assets" });
  await expect(assets).toBeVisible();
  await expect(assets).not.toBeChecked();
  await assets.check();
  await expect(assets).toBeChecked();
  // Явный выбор одного тега не схлопывается в «Все» (даже если тег в списке один).
  await expect(tags).toHaveAccessibleName(/Теги:.*#Assets/);
  await page.keyboard.press("Escape");
  // Печатный корень уже пересобран: факт по тегу 217, без 383 без тега.
  const printRoot = page.locator(".print-year-form-root");
  await expect(printRoot).toContainText("217");
  await expect(printRoot).not.toContainText("383");
  await expect(printRoot).toContainText("#Assets");
  await expect(dialog.getByRole("group", { name: "Нулевые строки" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Скачать PDF" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("отдельный выбор в форме PDF не меняет настройки бюджета", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const tx = diff.transaction.find((t) => t.tag?.[0] === "tag-food" && t.outcome > 0)!;
    return {
      ...diff,
      transaction: [
        { ...tx, id: "assets", date: "2026-10-10", comment: "#Assets", outcome: 200 },
        { ...tx, id: "other", date: "2026-10-11", comment: "#Other", outcome: 300 },
      ],
      reminder: [],
      reminderMarker: [],
    };
  };
  await connectZen(page, "/budgets");
  await page.getByRole("button", { name: "Год", exact: true }).click();
  await page.getByRole("button", { name: "Скачать годовой отчёт" }).click();
  await page.getByRole("menuitem", { name: /Годовая форма PDF/ }).click();
  const form = page.getByRole("dialog").filter({ hasText: "Годовая форма за" });
  const download = form.getByRole("button", { name: "Скачать PDF" });
  const print = page.locator(".print-year-form-root");
  const fact = print.locator(".print-year-totals").first().locator("div").filter({ hasText: "Итого факт" });
  await expect(fact).toContainText("500");
  const tags = form.getByRole("button", { name: /^Теги/ });
  await tags.click();
  await page.getByRole("checkbox", { name: "#Assets" }).check();
  await page.keyboard.press("Escape");
  await expect(tags).toHaveAccessibleName(/#Assets/);
  if (process.env.E2E_SHOTS) {
    await form.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/budget-pdf-form.png" });
  }
  await expect(fact).toContainText("200");
  await expect(print.locator(".print-head").first()).toContainText("#Assets");
  await download.click();
  const ask = page.getByRole("dialog", { name: "Выгрузить бюджет по тегу #Assets?" });
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await download.click();
  const byTag = ask.getByRole("button", { name: "По тегу #Assets", exact: true });
  await expect(byTag).toBeVisible();
  await expect(ask.getByRole("button", { name: "Полный бюджет" })).toBeVisible();
  await expect(ask).not.toContainText("#Other");
  if (process.env.E2E_SHOTS) {
    await ask.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/budget-pdf-tag.png" });
  }
  const file = page.waitForEvent("download");
  await byTag.click();
  expect((await file).suggestedFilename()).toMatch(/\.pdf$/i);
  await expect(form).toBeHidden();
  await expect(page.getByRole("button", { name: /^Теги/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Скачать годовой отчёт" }).click();
  await page.getByRole("menuitem", { name: /Годовая форма PDF/ }).click();
  await expect(tags).toHaveAccessibleName(/Теги:.*Все/);
  await expect(fact).toContainText("500");
  await tags.click();
  await page.getByRole("checkbox", { name: "#Assets" }).check();
  await page.keyboard.press("Escape");
  await download.click();
  const exported = page.evaluate(() => new Promise<string | null>((resolve) => {
    const observer = new MutationObserver(() => {
      const totals = document.querySelector(".print-export .print-year-totals");
      if (!totals) return;
      observer.disconnect();
      resolve(totals.textContent);
    });
    observer.observe(document.body, { childList: true });
  }));
  const full = page.waitForEvent("download");
  await ask.getByRole("button", { name: "Полный бюджет" }).click();
  await full;
  expect(await exported).toContain("500");
  await expect(form).toBeHidden();
  await page.getByRole("button", { name: "Скачать годовой отчёт" }).click();
  await page.getByRole("menuitem", { name: /Годовой отчёт/ }).click();
  const excel = page.waitForEvent("download");
  await page.getByRole("dialog").getByRole("button", { name: "Скачать", exact: true }).click();
  expect((await excel).suggestedFilename()).toMatch(/\.xlsx$/i);
});

test("фильтр тегов в настройках бюджета сохраняется для всех видов, в PDF выбор независимый", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const tx = diff.transaction.find(t => t.tag?.[0] === "tag-food" && t.outcome > 0)!;
    return {
      ...diff,
      transaction: [
        { ...tx, id: "trip", date: "2026-10-10", comment: "#Поездка", outcome: 12345 },
        { ...tx, id: "home", date: "2026-10-11", comment: "#Дом", outcome: 3210 },
        { ...tx, id: "none", date: "2026-10-12", comment: "", outcome: 2000 },
      ],
      reminder: [], reminderMarker: [],
    };
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/budgets");
  const button = page.getByRole("button", { name: "Настройки бюджета" });
  const settings = page.locator("[data-popover-surface]").filter({ hasText: "Настройки бюджета" });
  const tags = settings.getByRole("button", { name: /^Теги:/ });
  const trip = page.getByRole("checkbox", { name: "#Поездка" });
  const snap = async (name: string) => {
    if (!process.env.E2E_SHOTS) return;
    await page.mouse.move(5, 5);
    await page.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/" + name + ".png" });
  };
  await page.getByRole("button", { name: "Дашборд", exact: true }).first().click();
  await button.click();
  await expect(tags).toHaveAccessibleName(/Теги:.*Все/);
  await tags.click();
  await trip.click();
  await expect(trip).toBeChecked();
  await expect(tags).toHaveAccessibleName(/#Поездка/);
  await snap("budget-tags-open");
  await page.keyboard.press("Escape");
  await expect(trip).toBeHidden();
  await expect(tags).toBeVisible();
  await snap("budget-settings");
  if (process.env.E2E_SHOTS) {
    await settings.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/settings.png" });
  }
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await page.reload();
  await expect(button).toHaveAttribute("aria-description", /#Поездка/);
  for (const view of ["Дашборд", "Месяц", "Год"]) {
    await page.getByRole("button", { name: view, exact: true }).first().click();
    await expect(page.getByRole("button", { name: /^Теги/ })).toHaveCount(0);
    await expect(page.locator("main")).toContainText(/12\s345/);
    await expect(page.locator("main")).not.toContainText(/17\s555/);
    const name = view === "Дашборд" ? "dashboard" : view === "Год" ? "year" : "month";
    await snap("budget-" + name);
  }
  const exportMenu = page.getByRole("button", { name: "Скачать годовой отчёт" });
  await exportMenu.click();
  await page.getByRole("menuitem", { name: /Годовая форма PDF/ }).click();
  const pdfTags = page.getByRole("dialog").getByRole("button", { name: /^Теги/ });
  await expect(pdfTags).toHaveAccessibleName(/#Поездка/);
  await pdfTags.click();
  await trip.uncheck();
  await page.getByRole("checkbox", { name: "#Дом" }).check();
  await page.keyboard.press("Escape");
  await expect(page.locator(".print-year-form-root")).toContainText(/3\s210/);
  await expect(page.locator(".print-year-form-root")).not.toContainText(/12\s345/);
  if (process.env.E2E_SHOTS) {
    await page.getByRole("dialog").screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/pdf-tags.png" });
  }
  await page.keyboard.press("Escape");
  await expect(button).toHaveAttribute("aria-description", /#Поездка/);
  await exportMenu.click();
  await page.getByRole("menuitem", { name: /Годовой отчёт/ }).click();
  const report = page.getByRole("dialog").filter({ hasText: "Годовой отчёт за" });
  await report.getByRole("radio", { name: /PDF/i }).click();
  await report.getByRole("button", { name: "Скачать", exact: true }).click();
  const ask = page.getByRole("dialog", { name: /Выгрузить бюджет по тегу #Поездка/ });
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(report).toBeVisible();
  await report.getByRole("button", { name: "Скачать", exact: true }).click();
  const full = page.waitForEvent("download");
  const content = page.evaluate(() => new Promise<string | null>((resolve) => {
    const observer = new MutationObserver(() => {
      const printed = document.querySelector(".print-export.print-dashboard-root");
      if (!printed) return;
      observer.disconnect();
      resolve(printed.textContent);
    });
    observer.observe(document.body, { childList: true });
  }));
  await ask.getByRole("button", { name: "Полный бюджет" }).click();
  await full;
  expect(await content).toMatch(/17\s555/);
  await expect(button).toHaveAttribute("aria-description", /#Поездка/);
  await expect(page.locator(".print-dashboard-root")).toContainText(/12\s345/);
  await button.click();
  await tags.click();
  await expect(trip).toBeChecked();
  await trip.click();
  await expect(trip).not.toBeChecked();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(button).not.toHaveAttribute("aria-description", /#Поездка/);
  await expect(page.locator("main")).toContainText(/17\s555/);
});

test("годовой бюджет показывает месячные и годовые итоги с выбранной точностью (#145)", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const [expensePlan] = diff.budget ?? [];
    const expense = diff.transaction.find((t) => t.tag?.[0] === "tag-food" && t.outcome > 0 && t.income === 0)!;
    const income = diff.transaction.find((t) => t.tag?.[0] === "tag-salary" && t.income > 0 && t.outcome === 0)!;
    return {
      ...diff,
      budget: [
        { ...expensePlan, date: "2026-09-01", outcome: 200.12 },
        { ...expensePlan, date: "2026-10-01", outcome: 1200.45 },
        { ...expensePlan, date: "2026-09-01", tag: "tag-salary", income: 500.31, incomeLock: true, outcome: 0 },
        { ...expensePlan, date: "2026-10-01", tag: "tag-salary", income: 2300.75, incomeLock: true, outcome: 0 },
      ],
      transaction: [
        { ...expense, id: "sep-expense", date: "2026-09-10", outcome: 100.20 },
        { ...expense, id: "oct-expense", date: "2026-10-10", outcome: 1140.70 },
        { ...income, id: "sep-income", date: "2026-09-10", income: 450.45 },
        { ...income, id: "oct-income", date: "2026-10-10", income: 2460.35 },
      ],
      reminder: [],
      reminderMarker: [],
    };
  };
  await connectZen(page, "/budgets");
  await page.getByRole("button", { name: "Год", exact: true }).click();
  const totals = async (name: string) => {
    const heading = page.getByRole("rowheader", { name, exact: true });
    await expect(heading).toBeVisible();
    const values = (await heading.locator("..").locator("td").allTextContents())
      .map((value) => value.replace(/\s/g, ""));
    // Первые три ячейки — «За год», затем по три ячейки на каждый месяц.
    return { year: values.slice(0, 3), october: values.slice(30, 33) };
  };
  expect(await totals("Итого расходы")).toEqual({
    year: ["1401", "1241", "160"], october: ["1200", "1141", "59"],
  });
  expect(await totals("Итого доходы")).toEqual({
    year: ["2801", "2911", "110"], october: ["2301", "2460", "159"],
  });
  expect(await totals("Доходы − расходы")).toEqual({
    year: ["1400", "1670", "270"], october: ["1100", "1320", "220"],
  });

  await page.evaluate(async () => {
    type DisplayStore = { useDisplayStore: { getState: () => { setFractionDigits: (value: number) => Promise<void> } } };
    const store = (window as unknown as { __store: (name: string) => Promise<DisplayStore> }).__store;
    await (await store("useDisplayStore")).useDisplayStore.getState().setFractionDigits(2);
  });
  await expect.poll(() => totals("Итого расходы")).toEqual({
    year: ["1400,57", "1240,90", "159,67"], october: ["1200,45", "1140,70", "59,75"],
  });
  expect(await totals("Итого доходы")).toEqual({
    year: ["2801,06", "2910,80", "109,74"], october: ["2300,75", "2460,35", "159,60"],
  });
  expect(await totals("Доходы − расходы")).toEqual({
    year: ["1400,49", "1669,90", "269,41"], october: ["1100,30", "1319,65", "219,35"],
  });
});

test("из декабря можно скопировать весь план в несколько месяцев следующего года (#146)", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const [expensePlan] = diff.budget ?? [];
    return {
      ...diff,
      budget: [
        ...(diff.budget ?? []),
        { ...expensePlan, date: "2026-12-01", outcome: 12_345.67 },
        { ...expensePlan, date: "2027-01-01", outcome: 2_000 },
        { ...expensePlan, date: "2027-01-01", tag: "tag-cafe", outcome: 3_000 },
      ],
    };
  };
  await connectZen(page, "/budgets");
  await setPushMode(page, "manual");
  await page.getByRole("button", { name: "Год", exact: true }).click();
  // Клик принимает закреплённый двойник шапки, скрытый от скринридера.
  await page.getByRole("button", { name: /^Копировать план месяца: Декабрь/, includeHidden: true })
    .first().click({ timeout: 10_000 });
  const january = page.getByRole("button", { name: "Январь 2027", exact: true });
  const december = page.getByRole("button", { name: "Декабрь 2027", exact: true });
  const copy = page.getByRole("button", { name: "Копировать", exact: true });
  await expect(january).toHaveAttribute("aria-pressed", "false");
  await expect(copy).toBeDisabled();
  await january.click();
  await december.click();
  await copy.click();

  await page.getByRole("button", { name: "Следующий год", exact: true }).click();
  // План следующего года виден сразу, даже когда операций ещё нет (#168).
  const plan = page.getByRole("button", { name: /^Изменить план: Продукты · Янв/ });
  await plan.click({ timeout: 10_000 });
  await expect(page.getByLabel(/^План на январь/)).toHaveValue("12345,67");
  await page.keyboard.press("Escape");

  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await page.getByRole("dialog").getByRole("button", { name: "Отправить", exact: true }).click();
  await expect.poll(() => zen.pushes.length).toBe(1);
  expect(zen.pushes[0].budget).toHaveLength(3);
  expect(zen.pushes[0].budget).toEqual(expect.arrayContaining([
    expect.objectContaining({ tag: "tag-food", date: "2027-01-01", outcome: 12_345.67 }),
    expect.objectContaining({ tag: "tag-cafe", date: "2027-01-01", outcome: 0 }),
    expect.objectContaining({ tag: "tag-food", date: "2027-12-01", outcome: 12_345.67 }),
  ]));
});

test("план одной декабрьской статьи копируется в выбранные месяцы следующего года (#146)", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const [expensePlan] = diff.budget ?? [];
    return {
      ...diff,
      budget: [...(diff.budget ?? []), { ...expensePlan, date: "2026-12-01", outcome: 12_345.67 }],
    };
  };
  await page.setViewportSize({ width: 1280, height: 570 });
  await connectZen(page, "/budgets");
  await setPushMode(page, "manual");
  await page.getByRole("button", { name: "Год", exact: true }).click();
  const decemberPlan = page.getByRole("button", { name: /^Изменить план: Продукты · Дек/ });
  await decemberPlan.click();
  const copyMonths = page.getByRole("button", { name: "Копировать на другие месяцы", exact: true });
  const surface = page.locator("[data-popover-surface]").filter({ has: copyMonths });
  const anchor = (await decemberPlan.boundingBox())!;
  const position = () => surface.evaluate((el) => {
    const { top, bottom, height } = el.getBoundingClientRect();
    return { top, bottom, height };
  });
  await expect(surface).toHaveCSS("opacity", "1");
  const closed = await position();
  const opensUp = closed.bottom < anchor.y;
  const attachedEdge = opensUp ? "bottom" : "top";

  await copyMonths.click();
  const nextYear = page.getByRole("group", { name: "2027", exact: true });
  await expect(nextYear.getByRole("button")).toHaveCount(12);
  await expect.poll(async () => (await position()).height).toBeGreaterThan(closed.height + 40);
  await expect.poll(async () => Math.abs((await position())[attachedEdge] - closed[attachedEdge])).toBeLessThan(1);
  await copyMonths.click();
  await expect.poll(async () => Math.abs((await position()).height - closed.height)).toBeLessThan(1);
  await expect.poll(async () => Math.abs((await position())[attachedEdge] - closed[attachedEdge])).toBeLessThan(1);
  await copyMonths.click();
  await nextYear.getByRole("button", { name: "Февраль 2027", exact: true }).click();
  await nextYear.getByRole("button", { name: "Ноябрь 2027", exact: true }).click();
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();

  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await page.getByRole("dialog").getByRole("button", { name: "Отправить", exact: true }).click();
  await expect.poll(() => zen.pushes.length).toBe(1);
  expect(zen.pushes[0].budget).toHaveLength(2);
  expect(zen.pushes[0].budget).toEqual(expect.arrayContaining([
    expect.objectContaining({ tag: "tag-food", date: "2027-02-01", outcome: 12_345.67 }),
    expect.objectContaining({ tag: "tag-food", date: "2027-11-01", outcome: 12_345.67 }),
  ]));
});

test("годовой бюджет показывает план подстатей без факта при скрытых пустых строках (#168)", async ({ page, zen }) => {
  await page.setViewportSize({ width: 1494, height: 640 });
  const plans = { Дивиденды: 12000, Купоны: 3000, Погашение: 5000 };
  zen.patchFull = (diff) => {
    const [plan] = diff.budget ?? [];
    const salary = diff.tag!.find((t) => t.id === "tag-salary")!;
    const investment = { ...salary, id: "investment", title: "Инвестиции" };
    const income = diff.transaction.find((t) => t.tag?.[0] === salary.id && t.income > 0)!;
    return {
      ...diff,
      tag: [
        ...diff.tag!,
        investment,
        ...[...Object.keys(plans), "Прочее"].map((title) => ({
          ...salary, id: title, title, parent: investment.id,
        })),
      ],
      budget: Object.entries(plans).map(([tag, income]) => ({
        ...plan, date: "2026-12-01", tag, income, incomeLock: true, outcome: 0, outcomeLock: false,
      })),
      transaction: [
        { ...income, date: "2026-12-05", tag: ["Прочее"], income: 500, comment: "#Assets" },
        // Остаток меньше половины копейки проверяет оба режима показа пустых строк.
        { ...income, id: "tiny-income", date: "2026-12-06", income: 0.004 },
      ],
      reminder: [],
      reminderMarker: [],
    };
  };
  await connectZen(page, "/budgets");
  await page.getByRole("button", { name: "Год", exact: true }).click();
  const parent = page.getByRole("rowheader", { name: /Инвестиции/ });
  await parent.getByRole("button", { name: "Показать подкатегории" }).click();
  // За год и за каждый месяц идут тройки ячеек «План / Факт / Разница».
  const december = (name: string) =>
    page.getByRole("rowheader", { name }).locator("..").locator("td:nth-last-child(-n+3)");
  for (const [name, plan] of Object.entries(plans)) {
    await expect(december(name)).toHaveText([plan.toLocaleString("ru-RU"), "—", /.*/]);
  }
  await expect(december("Прочее")).toHaveText(["—", "500", /.*/]);
  await expect(december("Инвестиции")).toHaveText(["20 000", "500", /.*/]);
  await expect(december("Итого доходы")).toHaveText(["20 000", "500", /.*/]);
  const salary = page.getByRole("rowheader", { name: "Зарплата" });
  await expect(salary).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Без плана и факта за год · 1" })).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await december("Итого доходы").last().scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await page.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/budget-168.png" });
  }
  await page.getByRole("button", { name: "Настройки бюджета" }).click();
  const options = page.getByRole("group", { name: "Статьи без операций" });
  await options.getByRole("button", { name: "Показывать" }).click();
  await expect(salary).toBeVisible();
  await options.getByRole("button", { name: "Скрывать" }).click();
  await expect(salary).toHaveCount(0);
  await expect(december("Дивиденды").first()).toHaveText("12 000");
  await page.keyboard.press("Escape");

  // Отбор в форме скрывает подстатьи без факта только в файле.
  await page.getByRole("button", { name: "Скачать годовой отчёт" }).click();
  await page.getByRole("menuitem", { name: /Годовая форма PDF/ }).click();
  const pdf = page.locator(".print-year-form-root");
  await expect(pdf).toContainText("Дивиденды");
  const tags = page.getByRole("dialog").getByRole("button", { name: /^Теги/ });
  const assets = page.getByRole("checkbox", { name: "#Assets" });
  await tags.click();
  await assets.check();
  await page.keyboard.press("Escape");
  await expect(pdf).not.toContainText("Дивиденды");
  await expect(pdf).toContainText("Прочее");
  await expect(pdf).toContainText("500");
  await tags.click();
  await assets.uncheck();
  await page.keyboard.press("Escape");
  await expect(pdf).toContainText("Дивиденды");
  await page.keyboard.press("Escape");
  await expect(pdf).toHaveCount(0);
  await expect(december("Дивиденды").first()).toHaveText("12 000");
  await expect(december("Инвестиции")).toHaveText(["20 000", "500", /.*/]);
});

// Печатная копия удаляется сразу после скачивания. Сверяем её с оригиналом
// в момент раскладки и проверяем, что ни один лист не обрезан снизу.
function measurePdf(page: Page) {
  return page.evaluate(() => new Promise<{ lost: boolean; overflow: number; pages: number }>((resolve) => {
    const observer = new MutationObserver(() => {
      const root = document.querySelector(".print-export");
      if (!root?.querySelector(".print-sheet")) return;
      observer.disconnect();
      const selector = root.classList.contains("print-year-form-root") ? ".print-year-form-root" : ".print-dashboard-root";
      const original = document.querySelector(selector + ":not(.print-export)");
      const pages = [...root.querySelectorAll<HTMLElement>(".print-page")];
      resolve({
        lost: original?.textContent !== root.textContent,
        overflow: Math.max(...pages.map(el => el.scrollHeight - el.clientHeight)),
        pages: pages.length,
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }));
}

test("PDF сохраняет все разделы и объединяет короткие на одном листе", async ({ page, zen }) => {
  const sums = { "tag-salary": 150000, "tag-home": 35000, "tag-food": 25000,
    "tag-cafe": 8500, "tag-taxi": 4200, "tag-subs": 600 };
  zen.patchFull = (diff) => ({
    ...diff,
    tag: [...diff.tag!, { ...diff.tag![0], id: "tag-empty", title: "Образование" }],
    budget: Array.from({ length: 6 }, (_, i) => Object.entries(sums).map(([tag, n]) => ({
      ...diff.budget![0], date: "2026-" + String(i + 5).padStart(2, "0") + "-01", tag,
      income: tag === "tag-salary" ? n : 0, incomeLock: tag === "tag-salary",
      outcome: tag === "tag-salary" ? 0 : n, outcomeLock: tag !== "tag-salary",
    }))).flat(),
    transaction: [
      { ...diff.transaction.find(t => t.outcome > 0 && !t.income)!, id: "education",
        date: "2026-09-11", tag: ["tag-empty"], outcome: 7900, comment: "#Семья" },
      ...diff.transaction,
    ],
  });
  await connectZen(page, "/budgets");
  await page.getByRole("button", { name: "Дашборд", exact: true }).first().click();
  const menu = page.getByRole("button", { name: "Скачать годовой отчёт" });
  const dialog = page.getByRole("dialog");
  for (const kind of ["report", "year"]) {
    await menu.click();
    await page.getByRole("menuitem", { name: kind === "year" ? /Годовая форма PDF/ : /Годовой отчёт/ }).click();
    if (kind === "report") {
      await dialog.getByRole("radio", { name: /PDF/i }).click();
      await dialog.getByRole("button", { name: "Обе" }).click();
    } else if (process.env.E2E_SHOTS) {
      await dialog.screenshot({ path: process.env.E2E_SHOTS + "/budget-year-options.png", animations: "disabled" });
    }
    const layout = measurePdf(page);
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: kind === "year" ? "Скачать PDF" : "Скачать", exact: true }).click();
    const file = await download;
    if (process.env.E2E_SHOTS) await file.saveAs(process.env.E2E_SHOTS + "/" + kind + ".pdf");
    const pdf = await readFile(await file.path());
    const pages = (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;
    expect(await layout).toEqual({ lost: false, overflow: 0, pages });
    expect(pages).toBeGreaterThan(0);
    expect(pages).toBeLessThanOrEqual(kind === "report" ? 5 : 2);
    await expect(dialog).toBeHidden();
  }
});

test("годовая форма сохраняет последние строки больших разделов", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const tag = Array.from({ length: 76 }, (_, i) => ({
      ...diff.tag![0], id: "many-" + i, title: "Расходы по статье " + i, parent: null,
    }));
    const expense = diff.transaction.find(t => t.outcome > 0 && !t.income)!;
    return {
      ...diff, tag, budget: [], reminder: [], reminderMarker: [],
      transaction: tag.map(({ id }, i) => ({
        ...expense, id: "tx-" + id, tag: [id], date: "2026-10-10", outcome: 10000 + i,
      })),
    };
  };
  await connectZen(page, "/budgets");
  await page.getByRole("button", { name: "Год", exact: true }).click();
  await page.getByRole("button", { name: "Скачать годовой отчёт" }).click();
  await page.getByRole("menuitem", { name: /Годовая форма PDF/ }).click();
  await expect(page.locator(".print-year-table-plan tbody tr")).toHaveCount(76);
  const layout = measurePdf(page);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать PDF" }).click();
  const file = await download;
  if (process.env.E2E_SHOTS) await file.saveAs(process.env.E2E_SHOTS + "/large.pdf");
  expect(await layout).toMatchObject({ lost: false, overflow: 0 });
  expect((await layout).pages).toBeGreaterThan(2);
});
