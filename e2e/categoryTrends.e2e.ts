/** «Категории по месяцам» в обычном режиме и с экспериментальной таблицей. */
import { test, expect, connectZen, horizontalOverflow } from "./harness";

test.use({ reducedMotion: "reduce" });

test("тренды категорий: выбор линий кнопками и смена вида операций", async ({ page }) => {
  await connectZen(page, "/trends");
  await expect(page.locator("[data-trend-table]")).toHaveCount(0);
  const legend = page.locator(".recharts-legend-item");
  await expect(legend).toHaveCount(5);
  await page.getByRole("button", { name: "Продукты", exact: true }).click();
  await expect(legend).toHaveText(["Продукты"]);
  await page.getByRole("button", { name: "Дом", exact: true }).click();
  await expect(legend).toHaveCount(2);
  await page.getByRole("button", { name: "Продукты", exact: true }).click();
  await expect(legend).toHaveText(["Дом"]);
  await page.getByRole("button", { name: "Доходы", exact: true }).click();
  await expect(legend).toHaveText(["Зарплата"]);
  await expect(page.getByText(/Авто: топ-5 категорий \(1\)/)).toBeVisible();
  if (process.env.E2E_SHOTS) {
    const card = page.locator(".card-tray").filter({ hasText: "Категории по месяцам" });
    await expect(card.locator(".recharts-line-curve")).toBeAttached();
    await card.screenshot({
      path: process.env.E2E_SHOTS + "/trends-income.png",
      animations: "disabled",
    });
  }
  await page.getByRole("button", { name: "Зарплата", exact: true }).click();
  await page.getByRole("button", { name: "Расходы", exact: true }).click();
  await expect(legend).toHaveText(["Дом"]);
  await page.getByRole("button", { name: "Транспорт", exact: true }).click();
  await expect(legend).toHaveCount(2);
  await page.getByRole("button", { name: "Детально", exact: true }).click();
  await expect(legend).toHaveText(["Дом"]);
  await expect(page.getByText("Выбрано: 1")).toBeVisible();
  await page.getByRole("button", { name: "Продукты", exact: true }).click();
  await page.getByRole("button", { name: "Крупно", exact: true }).click();
  await expect(legend).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Транспорт", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Доходы", exact: true }).click();
  await expect(page.getByText("Выбрано: 1")).toBeVisible();
  await expect(legend).toHaveText(["Зарплата"]);
});

test("тренды: выбор категории за пределами первых тридцати", async ({page, zen}) => {
  zen.patchFull = diff => {
    const home = diff.tag.find(t => t.id === "tag-home")!;
    const tx = diff.transaction.find(t => t.tag?.includes(home.id))!;
    const tags = Array.from({length: 31}, (_, i) => ({...home, id: `new-${i}`, title: `Статья ${i + 1}`}));
    return {
      ...diff,
      tag: [...diff.tag, ...tags],
      transaction: [...diff.transaction, ...tags.map(({id}, i) => ({
        ...tx, id: `tx-${id}`, date: "2026-10-10", tag: [id], outcome: 31 - i,
      }))],
    };
  };
  await connectZen(page, "/trends?categoryTrends=1");
  await expect(page.locator("[data-trend-table]")).toBeVisible();
  const last = page.getByRole("button", { name: "Статья 31", exact: true });
  const more = page.getByRole("button", {name: /Ещё категорий/});
  await expect(more).toBeVisible();
  await more.click();
  await last.click();
  await page.getByRole("button", { name: "Свернуть категории" }).click();
  await expect(last).toBeVisible();
  await page.getByRole("button", { name: "Отчётный месяц", exact: true }).first().click();
  await expect(page.locator("[data-trend-table]")).toHaveCount(0);
  await expect(page.locator(".recharts-legend-item")).toHaveText(["Статья 31"]);
  await expect(last).toHaveAttribute("aria-pressed", "true");
  if (process.env.E2E_SHOTS) {
    await page.locator(".card-tray").filter({has: last}).screenshot({
      path: process.env.E2E_SHOTS + "/trends-many.png",
    });
  }
});

test("таблица трендов: сравнение сумм меньше рубля при включённых копейках", async ({page, zen}) => {
  zen.patchFull = diff => ({
    ...diff,
    transaction: diff.transaction.filter(t => t.tag?.includes("tag-home")).map(t => ({
      ...t, outcome: t.date.startsWith("2026-09") ? 0.50 : 0.25,
    })),
  });
  await connectZen(page, "/trends?categoryTrends=1");
  await page.getByRole("button", {name: "Быстрые настройки"}).click();
  await page.getByRole("switch", {name: /Дробная часть сумм/}).click();
  await page.keyboard.press("Escape");
  const table = page.locator("[data-trend-table]");
  const change = table.getByRole("cell").last();
  await expect(change).toContainText("0,25 ₽");
  await expect(change).toContainText("(100%)");
  await expect(table.getByTitle("Больше", {exact: true})).toHaveCount(2);
  if (process.env.E2E_SHOTS) await table.screenshot({path: process.env.E2E_SHOTS + "/trends-cents.png"});
});

test("таблица трендов: неполные месяцы и выбор категорий вне таблицы", async ({page, zen}) => {
  zen.patchFull = diff => ({
    ...diff,
    transaction: diff.transaction.filter(t => !t.tag?.includes("tag-home") || t.date.startsWith("2026-10")),
  });
  await connectZen(page, "/trends?categoryTrends=1");
  const table = page.locator("[data-trend-table]");
  await expect(table).toBeVisible();
  await expect(table).not.toContainText("Дом");
  await page.getByRole("button", { name: "Дом", exact: true }).click();
  const legend = page.locator(".recharts-legend-item");
  await expect(legend).toHaveText(["Дом"]);
  await table.getByRole("row").filter({hasText: "Подписки"}).getByRole("checkbox").check();
  await expect(legend).toHaveCount(2);
  if (process.env.E2E_SHOTS) {
    await page.locator(".card-tray").filter({has: table}).screenshot({
      path: process.env.E2E_SHOTS + "/trends-selection.png",
    });
  }
  await page.getByRole("button", { name: "Отчётный месяц", exact: true }).first().click();
  await expect(table).toHaveCount(0);
  await expect(legend).toHaveText(["Дом"]);
  await page.getByRole("button", { name: "Продукты", exact: true }).click();
  await expect(legend).toHaveCount(2);
  await page.evaluate(async () => {
    type Filters = { useFiltersStore: { getState(): { setRange(from: string, to: string): void } } };
    const { __store } = window as unknown as { __store(name: string): Promise<Filters> };
    (await __store("useFiltersStore")).useFiltersStore.getState().setRange("2026-05-15", "2026-09-10");
  });
  await expect(table).toContainText("По полным месяцам: Июнь 2026 — Август 2026");
  await expect(table.getByRole("row").filter({hasText: "Подписки"}).getByRole("checkbox")).toBeChecked();
  await expect(legend).toHaveCount(2);
  await expect(legend.filter({hasText: "Продукты"})).toHaveCount(1);
  await expect(legend.filter({hasText: "Подписки"})).toHaveCount(1);
});

test("названия категорий не подменяют месяцы графика, подсказка сохраняет копейки", async ({page, zen}) => {
  zen.patchFull = diff => ({
    ...diff,
    tag: diff.tag.map(tag => tag.id === "tag-home" ? {...tag, title: "label"} : tag),
    transaction: diff.transaction.map(tx => tx.tag?.includes("tag-home")
      ? {...tx, outcome: tx.date.startsWith("2026-07") ? 0.25 : 123.45} : tx),
  });
  await connectZen(page, "/trends");
  await page.getByRole("button", {name: "label", exact: true}).click();
  await page.locator(".recharts-line-dot").nth(2).hover();
  await expect(page.locator(".recharts-tooltip-wrapper").first()).toContainText("label");
  await page.getByRole("button", {name: "Быстрые настройки"}).click();
  await page.getByRole("switch", {name: /Дробная часть сумм/}).click();
  await page.keyboard.press("Escape");
  const card = page.locator(".card-tray").filter({hasText: "Категории по месяцам"});
  await expect(card.getByText("Май 26 г.", {exact: true})).toBeVisible();
  const dots = card.locator(".recharts-line-dot");
  await expect(dots).toHaveCount(6);
  await dots.nth(1).hover();
  const tooltip = card.locator(".recharts-tooltip-wrapper");
  await expect(tooltip).toContainText("123,45 ₽");
  await dots.nth(2).hover();
  await expect(tooltip).toContainText("0,25 ₽");
  await page.getByRole("button", {name: "Продукты", exact: true}).click();
  await expect(dots).toHaveCount(12);
  // Вторая категория не должна попасть в список операций выбранной точки.
  const june = (await dots.nth(1).boundingBox())!;
  await page.mouse.move(june.x + june.width / 2, june.y + june.height / 2);
  await expect(tooltip).toContainText("Июнь 26 г.");
  await page.mouse.click(june.x + june.width / 2, june.y + june.height / 2);
  await expect(page.getByTitle("label · Июнь 2026", {exact: true})).toBeVisible();
  const drawer = page.locator("aside[data-exit-panel]");
  await expect(drawer).not.toContainText("Продукты");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  // Между линиями открывается весь месяц по обеим категориям.
  const plot = card.getByRole("application");
  await plot.scrollIntoViewIfNeeded();
  const box = (await plot.boundingBox())!;
  const july = (await dots.nth(2).boundingBox())!;
  const middle = box.y + box.height / 2;
  await page.mouse.move(july.x + july.width / 2, middle);
  await expect(tooltip).toContainText("Июль 26 г.");
  await page.mouse.click(july.x + july.width / 2, middle);
  await expect(drawer.getByTitle("Июль 2026", {exact: true})).toBeVisible();
  await expect(drawer).toContainText("Продукты");
});

test("тренды категорий: автоматическая пятёрка доходов по сумме поступлений", async ({ page, zen }) => {
  zen.patchFull = diff => {
    const income = diff.transaction.find(tx => tx.tag?.includes("tag-salary"))!;
    const salary = diff.tag.find(tag => tag.id === "tag-salary")!;
    const tags = Array.from({ length: 5 }, (_, i) => ({ ...salary, id: `extra-${i}`, title: `Доход ${i}` }));
    return {
      ...diff,
      tag: [...diff.tag, ...tags],
      transaction: [...diff.transaction, ...tags.map(({ id }, i) => ({
        ...income, id: `tx-${id}`, tag: [id], income: (i + 1) * 1000,
      }))],
    };
  };
  await connectZen(page, "/trends");
  await page.getByRole("button", { name: "Доходы", exact: true }).click();
  await expect(page.getByRole("button", { name: "Доход 0", exact: true })).toBeVisible();
  const legend = page.locator(".recharts-legend-item");
  await expect(legend).toHaveCount(5);
  await expect(legend.filter({ hasText: "Доход 0" })).toHaveCount(0);
  await expect(legend.filter({ hasText: "Доход 4" })).toHaveCount(1);
});

test("тренды категорий: группы, изменение и выбор линий на графике", async ({ page, zen }) => {
  // По одной операции в месяц. С мая по сентябрь подписки растут, аренда снижается.
  zen.patchFull = diff => ({
    ...diff,
    transaction: diff.transaction.map(tx => {
      const month = Number(tx.date.slice(5, 7));
      if (tx.tag?.includes("tag-subs")) return { ...tx, outcome: 100 * (month - 4) };
      if (tx.tag?.includes("tag-home")) return { ...tx, outcome: 1000 * (10 - month) };
      return tx;
    }),
  });
  await connectZen(page, "/trends?categoryTrends=1");
  const block = page.locator("[data-trend-table]");
  await expect(block).toBeVisible();
  // Идущий октябрь в тренды не входит: полные месяцы — май … сентябрь.
  await expect(block).toContainText("По полным месяцам: Май 2026 — Сентябрь 2026");
  await expect(block).toContainText("Общий расход:");

  const rows = block.locator("tbody tr");
  await expect(rows).toHaveCount(5);
  const row = (name: string) => rows.filter({ has: page.getByRole("cell", { name, exact: true }) });
  const subs = row("Подписки");
  await expect(subs).toContainText("Растёт");
  const change = subs.getByRole("cell").last();
  await expect(change).toContainText("400 ₽");
  await expect(change).toContainText("(400%)");
  await expect(row("Дом")).toContainText("Снижается");
  await expect(row("Продукты")).toContainText("Плавает");
  // Шапка: месяцы периода вместо «Было / Стало».
  await expect(block.locator("thead")).toContainText("Май 26 г.");
  await expect(block.locator("thead")).toContainText("Сент. 26 г.");

  // Отметка строки включает на графике именно эту категорию.
  await subs.getByRole("checkbox").check();
  await expect(page.getByText("Выбрано: 1")).toBeVisible();
  await expect(page.locator(".recharts-legend-item")).toHaveText(["Подписки"]);
  await page.getByText("Выбрано: 1").locator("xpath=..").getByRole("button", { name: "Сбросить" }).click();
  await expect(page.getByText(/Авто: топ-5/)).toBeVisible();
  await expect(page.locator(".recharts-legend-item")).toHaveCount(5);
  await expect(subs.getByRole("checkbox")).not.toBeChecked();

  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  if (process.env.E2E_SHOTS) await block.screenshot({ path: process.env.E2E_SHOTS + "/trends.png" });
});

test("пустая точка не перекрывает месяц с полным возвратом", async ({ page, zen }) => {
  zen.patchFull = diff => {
    const home = diff.transaction.find(t => t.tag?.includes("tag-home") && t.date.startsWith("2026-07"))!;
    return {
      ...diff,
      transaction: [
        ...diff.transaction.filter(t => !t.tag?.includes("tag-food") || !t.date.startsWith("2026-07")),
        { ...home, id: "home-refund", income: home.outcome, outcome: 0 },
      ],
    };
  };
  await connectZen(page, "/trends");
  for (const name of ["Дом", "Продукты"]) await page.getByRole("button", { name, exact: true }).click();
  const card = page.locator(".card-tray").filter({ hasText: "Категории по месяцам" });
  const point = card.locator(".recharts-line-dot").nth(2);
  await point.scrollIntoViewIfNeeded();
  const box = (await point.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  const tip = card.locator(".recharts-tooltip-wrapper");
  await expect(tip).toContainText("Дом");
  await expect(tip).toContainText("0 ₽");
  await expect(tip).not.toContainText("Продукты");
  await page.mouse.click(x, y);
  await expect(page.getByTitle("Дом · Июль 2026", {exact: true})).toBeVisible();
});

test("мелкие расходы в радаре и графиках по дням и часам", async ({ page, zen }) => {
  zen.patchFull = diff => ({
    ...diff,
    transaction: [{ ...diff.transaction.find(t => t.tag?.includes("tag-home"))!, date: "2026-10-12", outcome: 0.25 }],
  });
  await connectZen(page, "/trends");
  await page.getByRole("button", {name: "Быстрые настройки"}).click();
  await page.getByRole("switch", {name: /Дробная часть сумм/}).click();
  await page.keyboard.press("Escape");
  const radar = page.locator(".card-tray").filter({ hasText: "Радар" });
  const plot = radar.locator(".recharts-surface").first();
  await plot.scrollIntoViewIfNeeded();
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.3);
  await expect(radar.locator(".recharts-tooltip-wrapper")).toContainText("0,25 ₽");
  if (process.env.E2E_SHOTS) await radar.screenshot({path: process.env.E2E_SHOTS + "/trends-radar.png"});
  for (const hasText of ["По дням недели", "По часам суток"]) {
    const card = page.locator(".card-tray").filter({ hasText });
    await card.locator(".recharts-bar-rectangle path").first().hover();
    await expect(card.locator(".recharts-tooltip-wrapper")).toContainText("0,25 ₽");
  }
});

test("процентная сортировка учитывает прочерк и смену знака при возврате", async ({page, zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.tag?.includes("tag-home"))!;
    const pair = (tag: string, from: number, to: number) => [from, to].map((value, i) => ({
      ...sample, id: tag + i, tag: [tag], date: i ? "2026-09-10" : "2026-05-10",
      outcome: Math.max(value, 0), income: Math.max(-value, 0),
    }));
    return { ...diff, transaction: [
      ...pair("tag-home", 1, 1.49), ...pair("tag-food", 10, 14), ...pair("tag-subs", -0.25, 0.50),
      ...pair("tag-cafe", -0.10, 0.20), ...pair("tag-taxi", 10, 8),
      { ...sample, id: "october", date: "2026-10-10" },
    ] };
  };
  await connectZen(page, "/trends?categoryTrends=1");
  const table = page.locator("[data-trend-table]");
  const mode = table.getByRole("button", {name: /^Разница /});
  await mode.click();
  await mode.click();
  await table.getByText("Изменение", {exact: true}).click();
  const rows = table.locator("tbody tr");
  await expect(rows.first()).toContainText("Продукты");
  await expect(rows.nth(1)).toContainText("Дом");
  await expect(rows.nth(2)).toContainText("Еда вне дома");
  await expect(rows.nth(2).getByRole("cell").last()).toHaveText("—");
  await expect(rows.nth(3)).toContainText("20%");
  await page.getByRole("button", { name: "Быстрые настройки" }).click();
  await page.getByRole("switch", { name: /Дробная часть сумм/ }).click();
  await page.keyboard.press("Escape");
  await expect(rows.first()).toContainText("49%");
  await expect(rows.nth(1)).toContainText("40%");
  await expect(rows.nth(2)).toContainText("20%");
  await expect(rows.nth(3)).toContainText("0,75 ₽");
  await expect(rows.last()).toContainText("0,30 ₽");
  if (process.env.E2E_SHOTS) await table.screenshot({path: process.env.E2E_SHOTS + "/trends-sort.png"});
});

test("полный возврат копеек не создаёт пик по часам", async ({page, zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.tag?.includes("tag-home"))!;
    return { ...diff, transaction: [0.1, 0.2, -0.3].map((amount, i) => ({
      ...sample, id: "cents-" + i, income: Math.max(-amount, 0), outcome: Math.max(amount, 0),
    })) };
  };
  await connectZen(page, "/trends");
  const hours = page.locator(".card-tray").filter({hasText: "По часам суток"});
  await expect(hours).toBeVisible();
  await expect(hours).not.toContainText("Пик");
});

test("возврат в другом часу остаётся виден на графике", async ({page, zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.tag?.includes("tag-home"))!;
    return { ...diff, transaction: [
      { ...sample, outcome: 0.25 },
      { ...sample, id: "refund-later", created: sample.created + 3600, income: 0.25, outcome: 0 },
    ] };
  };
  await connectZen(page, "/trends");
  const hours = page.locator(".card-tray").filter({hasText: "По часам суток"});
  const bars = hours.locator(".recharts-bar-rectangle path");
  await expect(bars).toHaveCount(2);
  for (const bar of await bars.all()) {
    expect(await bar.evaluate(el => Number(getComputedStyle(el).fillOpacity))).toBeGreaterThan(0);
  }
  const heat = page.locator(".card-tray").filter({hasText: "Когда вы тратите"});
  const refund = heat.locator('[title*="14:00 —"]');
  await expect(refund).toHaveCount(1);
  expect(await refund.getAttribute("title")).not.toContain("−0 ₽");
  await page.getByRole("button", {name: "Быстрые настройки"}).click();
  await page.getByRole("switch", {name: /Дробная часть сумм/}).click();
  await page.keyboard.press("Escape");
  await expect(refund).toHaveAttribute("title", /−0,25 ₽/);
  await expect(heat.getByText("Возвраты больше трат")).toBeVisible();
  const empty = heat.locator('[title$="15:00"]').first();
  const background = (el: Element) => getComputedStyle(el).backgroundColor;
  expect(await refund.evaluate(background)).not.toEqual(await empty.evaluate(background));
  if (process.env.E2E_SHOTS) await heat.screenshot({path: process.env.E2E_SHOTS + "/trends-heat.png"});
  if (process.env.E2E_SHOTS) await hours.screenshot({path: process.env.E2E_SHOTS + "/trends-refund.png"});
  await page.setViewportSize({width: 390, height: 844});
  await expect(heat.getByText("Возвраты больше трат")).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
});

test.describe("тренды к западу от UTC", () => {
  test.use({timezoneId: "America/New_York"});
  test("расход понедельника остаётся в понедельнике и открывается по клику", async ({page, zen}) => {
    zen.patchFull = diff => ({
      ...diff, transaction: [{ ...diff.transaction.find(t => t.tag?.includes("tag-home"))!, date: "2026-10-12", created: Date.parse("2026-10-13T10:00:00Z") / 1000, outcome: 0.25 }],
    });
    await connectZen(page, "/trends");
    const days = page.locator(".card-tray").filter({hasText: "По дням недели"});
    const bar = days.locator(".recharts-bar-rectangle path").first();
    await bar.hover();
    await expect(days.locator(".recharts-tooltip-wrapper")).toContainText("Понедельник");
    await bar.click();
    await expect(page.getByTitle("Все по понедельникам", {exact: true})).toBeVisible();
    const drawer = page.locator("aside[data-exit-panel]");
    await expect(drawer).toContainText("Управляющая компания");
    await expect(drawer).toContainText("12.10.2026");
    await page.keyboard.press("Escape");
    // У операции дата понедельника, но запись создана в другой день в 10:00 UTC.
    await expect(page.locator('[title^="Пн 06:00 —"]')).toHaveCount(1);
  });
});

test("изменение ровно на полрубля не исчезает при округлении", async ({page, zen}) => {
  zen.patchFull = diff => ({
    ...diff,
    transaction: diff.transaction.filter(t => t.tag?.includes("tag-home")).map(t => ({
      ...t, outcome: t.date.startsWith("2026-09") ? 1.40 : 0.90,
    })),
  });
  await connectZen(page, "/trends?categoryTrends=1");
  const table = page.locator("[data-trend-table]");
  await expect(table.getByTitle("Больше", {exact: true})).toHaveCount(2);
  await expect(table.getByRole("cell").last()).toContainText("56%");
});

test("операция без времени остаётся в итогах дня и не создаёт пик", async ({page, zen}) => {
  zen.patchFull = diff => ({
    ...diff, transaction: [{ ...diff.transaction.find(t => t.tag?.includes("tag-home"))!, created: 0, outcome: 123 }],
  });
  await connectZen(page, "/trends");
  const hours = page.locator(".card-tray").filter({hasText: "По часам суток"});
  await expect(hours).toBeVisible();
  await expect(hours).not.toContainText("Пик");
  await expect(page.getByText("Почасовые графики не учитывают операции без времени (1).")).toBeVisible();
  const days = page.locator(".card-tray").filter({hasText: "По дням недели"});
  await days.locator(".recharts-bar-rectangle path").first().hover();
  await expect(days.locator(".recharts-tooltip-wrapper")).toContainText("123 ₽");
});

test("мелкий возврат в выходные не даёт отрицательный ноль в соотношении", async ({page, zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.tag?.includes("tag-home"))!;
    return { ...diff, transaction: [
      { ...sample, date: "2026-10-12", outcome: 500 },
      { ...sample, id: "return", date: "2026-10-11", income: 0.25, outcome: 0 },
    ] };
  };
  await connectZen(page, "/trends");
  const ratio = page.getByText("Соотношение", {exact: true});
  await expect(ratio).toBeVisible();
  await expect(page.getByText("0×", {exact: true})).toBeVisible();
  if (process.env.E2E_SHOTS) await ratio.locator("xpath=ancestor::div[contains(@class,'tray')][1]").screenshot({
    path: process.env.E2E_SHOTS + "/trend-ratio.png",
  });
});

test("невозможная дата не попадает в месяцы, таблицу и разбивку по дням", async ({page, zen}) => {
  zen.patchFull = diff => {
    const home = diff.transaction.find(t => t.tag?.includes("tag-home"))!;
    return { ...diff, transaction: [
      ...diff.transaction.filter(t => !t.tag?.includes("tag-home")),
      { ...home, date: "2026-09-31", outcome: 100 },
    ] };
  };
  await connectZen(page, "/trends?categoryTrends=1");
  const table = page.locator("[data-trend-table]");
  await expect(table).toBeVisible();
  await expect(table).not.toContainText("Дом");
  await expect(page.getByRole("button", {name: "Дом", exact: true})).toHaveCount(0);
  const notice = page.getByText("В тренды не включены операции с некорректной датой (1).");
  await expect(notice).toBeVisible();
  if (process.env.E2E_SHOTS) await notice.screenshot({path: process.env.E2E_SHOTS + "/trends-date.png"});
});

test("период трендов отсчитывается от последней корректной даты", async ({page, zen}) => {
  zen.patchFull = diff => ({
    ...diff, transaction: [
      ...diff.transaction,
      { ...diff.transaction[0], id: "invalid-month", date: "2026-13-01" },
    ],
  });
  await connectZen(page, "/trends");
  const filters = page.locator('[data-tour="filters"]');
  await expect(filters).toContainText(/15(?:\.10\.26| окт\.? 2026)/);
  await expect(page.getByText("В тренды не включены операции с некорректной датой (1).")).toBeVisible();
});
