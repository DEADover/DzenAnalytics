/**
 * «Cash-flow»: помесячная сводка — справа от графика, прогноз — только там,
 * где период доходит до конца истории, и на коротком периоде короче.
 */
import { test, expect, connectZen } from "./harness";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
});

const side = (page: Page) => page.locator("[data-cashflow-side]");
const forecastTab = (page: Page) => side(page).getByRole("radio", { name: "Прогноз" }).or(side(page).getByRole("button", { name: "Прогноз", exact: true })).first();
const drillSubtitle = (page: Page) =>
  page.evaluate(async () => {
    type S = { useDrillStore: { getState: () => { open: boolean; subtitle?: string; transactions: unknown[] } } };
    const s = (await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useDrillStore")).useDrillStore.getState();
    return s.open ? `${s.subtitle}:${s.transactions.length}` : "";
  });
const legendForecast = (page: Page) =>
  page.locator(".recharts-legend-wrapper").getByText("Прогноз", { exact: true });

test("сводка справа от графика, прогноз — по переключателю", async ({ page }) => {
  await connectZen(page, "/cashflow");
  const panel = side(page);
  await panel.scrollIntoViewIfNeeded();
  const chart = page.locator(".recharts-wrapper").first();
  const p = (await panel.boundingBox())!;
  const c = (await chart.boundingBox())!;
  // Рядом, а не под графиком, и не выше его.
  expect(p.x).toBeGreaterThan(c.x + c.width - 1);
  expect(p.y + p.height).toBeLessThanOrEqual(c.y + c.height + 80);
  // Отдельной таблицы во всю ширину больше нет.
  await expect(page.getByText("Помесячная сводка", { exact: true })).toHaveCount(0);

  await expect(panel.locator("tbody tr").first()).toBeVisible();
  await expect(panel.getByRole("cell", { name: "Сентябрь 26 г.", exact: true })).toBeVisible();
  const fitsPanel = () => panel.locator("[data-cashflow-scroll]").evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(await fitsPanel()).toBe(true);
  // Строка — операции месяца.
  await panel.locator("tbody tr").first().click();
  await expect.poll(() => drillSubtitle(page)).toMatch(/^Месяц:\d+/);
  await page.keyboard.press("Escape");
  await expect.poll(() => drillSubtitle(page)).toBe("");

  // Период «12 мес.» доходит до конца истории — прогноз есть: в легенде и в панели.
  await expect(legendForecast(page)).toBeVisible();
  await forecastTab(page).click();
  await expect(panel).toHaveAttribute("aria-label", "Прогноз по месяцам");
  await expect(panel.getByRole("cell", { name: "Декабрь 26 г.", exact: true })).toBeVisible();
  expect(await fitsPanel()).toBe(true);
  const rows = await panel.locator("tbody tr").count();
  expect(rows).toBeGreaterThan(0);
  expect(rows).toBeLessThanOrEqual(6);
  if (process.env.E2E_SHOTS) {
    const card = page.locator(".card-tray", { has: panel });
    await card.screenshot({ path: process.env.E2E_SHOTS + "/cashflow-forecast.png" });
    await panel.getByRole("radio", { name: "Сводка" }).or(panel.getByRole("button", { name: "Сводка", exact: true })).first().click();
    await card.screenshot({ path: process.env.E2E_SHOTS + "/cashflow-summary.png" });
  }
});

test("год до декабря — прогноз до конца года; прошлый квартал — без прогноза", async ({ page }) => {
  await connectZen(page, "/cashflow");
  await expect(legendForecast(page)).toBeVisible();
  // Год заканчивается в декабре, история — в октябре (часы тестов): прогноз
  // есть и дотягивается до конца года.
  await page.locator("button", { hasText: /^Год$/ }).first().click();
  await expect(legendForecast(page)).toBeVisible();
  await forecastTab(page).click();
  await expect(side(page).locator("tbody tr").last()).toContainText("Дек");

  // Прошлый квартал закончился до последнего месяца истории — прогноза нет.
  await page.locator("button", { hasText: /^Квартал$/ }).first().click();
  await page.getByRole("button", { name: "Предыдущий квартал" }).first().click();
  await expect(legendForecast(page)).toHaveCount(0);
  await expect(forecastTab(page)).toHaveCount(0);
  // И в подсказке последнего месяца — ни строки прогноза.
  const surface = page.locator(".recharts-wrapper > svg.recharts-surface").first();
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + box.width - 30, box.y + box.height / 2);
  const tip = page.locator(".recharts-tooltip-wrapper").first();
  await expect(tip).toContainText("Чистый поток");
  await expect(tip).not.toContainText("Прогноз");
  await expect(side(page).getByText("Помесячная сводка", { exact: true })).toBeVisible();
});

test("шеврон сворачивает сводку плавно — график во всю ширину, выбор запоминается", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await connectZen(page, "/cashflow");
  const chart = page.locator(".recharts-wrapper").first();
  const toggle = page.locator("[data-cashflow-toggle]");
  await side(page).scrollIntoViewIfNeeded();
  const narrow = (await chart.boundingBox())!.width;
  // Шеврон — маленький, на разделительной линии между графиком и сводкой.
  const t = (await toggle.boundingBox())!;
  const p = (await page.locator("#cashflow-side-body").boundingBox())!;
  expect(t.width).toBeLessThanOrEqual(24);
  expect(Math.abs(t.x + t.width / 2 - p.x)).toBeLessThan(2);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  // Плавно: сводка уезжает вправо переходом, а не скачком; ширина у неё при
  // этом прежняя — ничего не перестраивается. Что переход был, спрашиваем у
  // самого браузера (`transitionend` со временем хода), а не ловим
  // промежуточные положения по таймеру: на загруженной машине страница на время
  // перерисовки графика замирает дольше, чем длится переход, и все замеры
  // приходились уже на конечное положение.
  const [before, end, ran] = await page.evaluate(async () => {
    const sec = document.getElementById("cashflow-side")!;
    const x0 = sec.getBoundingClientRect().left;
    const moved = new Promise<number>((resolve) => {
      sec.addEventListener("transitionend", (e) => {
        if (e.target === sec && (e.propertyName === "transform" || e.propertyName === "translate"))
          resolve(e.elapsedTime);
      });
      setTimeout(() => resolve(0), 5000);
    });
    (document.querySelector("[data-cashflow-toggle]") as HTMLElement).click();
    const elapsed = await moved;
    return [x0, sec.getBoundingClientRect().left, elapsed] as const;
  });
  expect(end).toBeGreaterThan(before + 300);
  expect(ran).toBeGreaterThan(0.1);
  await expect.poll(async () => (await chart.boundingBox())!.width).toBeGreaterThan(narrow + 300);
  await expect(side(page)).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  if (process.env.E2E_SHOTS)
    await page.locator(".card-tray", { has: toggle }).screenshot({ path: process.env.E2E_SHOTS + "/cashflow-collapsed.png" });

  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(side(page)).toHaveCount(0);

  await toggle.click();
  await expect(side(page)).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});

test("столбцы сводки одной ширины — с прокруткой и без", async ({ page }) => {
  await connectZen(page, "/cashflow");
  const scroll = side(page).locator("[data-cashflow-scroll]");
  await scroll.scrollIntoViewIfNeeded();
  const widths = () =>
    scroll.locator("thead th").evaluateAll((ths) => ths.map((th) => Math.round(th.getBoundingClientRect().width)));
  const hasScroll = () => scroll.evaluate((el) => el.scrollHeight > el.clientHeight);
  expect(await hasScroll()).toBe(false);
  const without = await widths();
  // Низкая панель — строки не помещаются, появляется прокрутка.
  await scroll.evaluate((el) => {
    el.style.flex = "none";
    el.style.height = "120px";
  });
  expect(await hasScroll()).toBe(true);
  expect(await widths()).toEqual(without);
  // Браузер тестов полосы прокрутки не рисует, поэтому ширины выше совпали бы
  // и так. Главное — место под полосу зарезервировано всегда, и у системы с
  // видимой полосой столбцы не сужаются, когда она появляется.
  expect(await scroll.evaluate((el) => getComputedStyle(el).scrollbarGutter)).toBe("stable");
});

test("в карточках сверху — знак валюты, а не код: «₽ / мес», без «RUB»", async ({ page }) => {
  await connectZen(page, "/cashflow");
  const income = page.getByText(/\/ мес$/).first();
  await expect(income).toBeVisible();
  // Вокруг суммы formatMoney ставит невидимые метки — сверяем без них.
  expect((await income.innerText()).replace(/[\u2060-\u2064]/g, "")).toMatch(/\d ₽ \/ мес$/);
  await expect(page.locator("main")).not.toContainText("RUB");
});

test("текущий квартал по дням — на графике прогноза нет, в панели — до конца квартала", async ({ page }) => {
  await connectZen(page, "/cashflow");
  await expect(legendForecast(page)).toBeVisible();
  // Часы тестов — 15 октября: квартал октябрь–декабрь рисуется по дням.
  await page.locator("button", { hasText: /^Квартал$/ }).first().click();
  await expect(legendForecast(page)).toHaveCount(0);
  await forecastTab(page).click();
  await expect(side(page)).toHaveAttribute("aria-label", "Прогноз по месяцам");
  const months = await side(page).locator("tbody tr").allInnerTexts();
  expect(months.map((m) => m.slice(0, 3))).toEqual(["Ноя", "Дек"]);
});

test("месяц (график по дням) — без прогноза, в панели только сводка", async ({ page }) => {
  await connectZen(page, "/cashflow");
  await expect(legendForecast(page)).toBeVisible();
  await page.getByRole("button", { name: "Отчётный месяц", exact: true }).first().click();
  await expect(legendForecast(page)).toHaveCount(0);
  await expect(forecastTab(page)).toHaveCount(0);
  await expect(side(page).getByText("Помесячная сводка", { exact: true })).toBeVisible();
});

for (const width of [1000, 768]) {
  test(`узкий экран ${width}px — сводка под графиком, без прокрутки вбок`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await connectZen(page, "/cashflow");
    const panel = side(page);
    await panel.scrollIntoViewIfNeeded();
    const c = (await page.locator(".recharts-wrapper").first().boundingBox())!;
    const p = (await panel.boundingBox())!;
    expect(p.y).toBeGreaterThanOrEqual(c.y + c.height - 1);
    expect(p.width).toBeGreaterThan(width * 0.6);
    // Шеврон сворачивания — только на широком экране, где сводка сбоку.
    await expect(page.locator("[data-cashflow-toggle]")).toBeHidden();
    await expect(panel.locator("tbody tr").first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
