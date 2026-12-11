/**
 * Действие бюджета — одна кнопка-значок рядом с настройками: в «Месяце» —
 * «Заполнить план», в «Годе» и на «Дашборде» — меню выгрузки (годовой отчёт
 * или годовая форма PDF). Место постоянное: при переключении видов ничего в
 * шапке не сдвигается.
 */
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

test("годовая форма PDF: явный тег операции режет сумму (#164)", async ({ page, zen }) => {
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
  await expect(tags).toHaveAccessibleName(/Теги:.*1/);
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

test("крестик в вопросе про тег отменяет выгрузку Excel и PDF", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((tx) => tx.outcome > 0 && tx.income === 0)!;
    return {
      ...diff,
      transaction: [
        ...diff.transaction,
        {
          ...sample,
          id: "export-tag-cancel",
          date: "2026-10-05",
          outcome: 150,
          income: 0,
          comment: "Тест #Assets",
        },
      ],
    };
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/budgets");
  await page.getByRole("button", { name: "Год", exact: true }).first().click();
  const headerTags = page.getByRole("button", { name: /^Теги/ }).first();
  await headerTags.click();
  await page.getByRole("checkbox", { name: "#Assets" }).check();
  await page.keyboard.press("Escape");

  const openExport = async () => {
    await page.getByRole("button", { name: "Скачать годовой отчёт" }).click();
    await page.getByRole("menuitem", { name: /Годовой отчёт/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    return dialog;
  };

  for (const format of ["Excel", "PDF"] as const) {
    const dialog = await openExport();
    if (format === "PDF") {
      await dialog.getByRole("radio", { name: /PDF/i }).click();
    }
    await dialog.getByRole("button", { name: "Скачать" }).click();
    const ask = page.getByRole("dialog", { name: "Учесть отбор по тегу?" });
    await expect(ask).toBeVisible();
    const downloadPromise = page.waitForEvent("download", { timeout: 1500 }).then(
      () => "downloaded",
      () => "none"
    );
    await ask.getByRole("button", { name: "Закрыть" }).click();
    expect(await downloadPromise).toBe("none");
    await expect(ask).toBeHidden();
    // Окно выгрузки остаётся — можно выбрать снова; закрываем его.
    await page.keyboard.press("Escape");
  }
});

test("в шапке бюджета есть отбор по тегу на всех видах (#163)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/budgets");
  for (const view of ["Дашборд", "Месяц", "Год"]) {
    await page.getByRole("button", { name: view, exact: true }).first().click();
    await expect(page.getByRole("button", { name: /Теги/ }).first()).toBeVisible();
  }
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
  const emptyRows = page.getByRole("button", { name: /Без операций за год/, expanded: false });
  await emptyRows.click();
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
