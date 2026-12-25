import type { Locator, Page } from "@playwright/test";
import { test, expect, connectZen, horizontalOverflow, readMeta } from "./harness";
import { TODAY } from "./fixtures/zenAccount";

test.use({ reducedMotion: "reduce" });
const graph = (page: Page) => page.getByRole("region", { name: "График остатков по счетам" });
const side = (page: Page) => page.getByRole("radio", { name: "График справа" });
const below = (page: Page) => page.getByRole("radio", { name: "График снизу" });
const row = (page: Page, name: string) => page.locator("table.acc-table").getByRole("row")
  .filter({ has: page.getByText(name, { exact: true }) });
async function shot(page: Page, name: string) {
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(5, 5);
    await page.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/${name}.png` });
  }
}
async function checkSixAccounts(page: Page, list: Locator, chart: Locator, name: string) {
  await page.setViewportSize({ width: 1512, height: 750 });
  await page.locator(".accounts-panel").scrollIntoViewIfNeeded();
  await expect(chart).toBeInViewport({ ratio: 0.99 });
  await shot(page, name);
  expect(await list.evaluate(el => el.scrollTop)).toBe(0);
  await expect(list.locator("tbody tr").nth(5)).toBeInViewport({ ratio: 0.99 });
  await expect(list.locator("tbody tr").nth(6)).not.toBeInViewport({ ratio: 0.99 });
  expect(await horizontalOverflow(page)).toBe(0);
}
async function checkBalance(page: Page, chart: Locator, balance: RegExp) {
  const grid = chart.locator(".recharts-cartesian-grid");
  await grid.scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await grid.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.move(x + width - 1, y + height / 2);
  await expect(chart.locator(".recharts-tooltip-wrapper")).toContainText(balance);
  await page.mouse.move(5, 5);
}

test("график справа закреплён, настройка сохраняется, узкий экран возвращает нижний вид", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff, account: [...diff.account, ...Array.from({ length: 28 }, (_, i) => ({
      ...diff.account[0], id: "extra-" + i, title: "Счёт " + (i + 1), balance: 10000 - i * 100,
    }))],
  });
  await connectZen(page, "/accounts");
  const chart = graph(page);
  await expect(below(page)).toBeChecked();
  await expect(chart.getByText("Остатки по счетам", { exact: true })).toBeVisible();
  await expect(chart).not.toContainText("Каждый счёт своим слоем");
  if (process.env.E2E_SHOTS) {
    await chart.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/balances-below.png` });
  }
  await below(page).press("ArrowRight");
  await expect(side(page)).toBeChecked();
  await side(page).click();
  await expect.poll(async () => (await readMeta<{ chartOnRight: boolean }>(page, "accountsView"))?.chartOnRight).toBe(true);
  await page.reload();
  await expect(side(page)).toBeChecked();
  await expect(page.getByRole("button", { name: "К графику", exact: true })).toHaveCount(0);
  await expect(chart.locator(".recharts-cartesian-grid")).toBeVisible();
  await expect(chart).not.toContainText("Каждый счёт своим слоем");
  const table = page.locator("table.acc-table");
  expect((await chart.boundingBox())!.x).toBeGreaterThan((await table.boundingBox())!.width);
  await expect(chart).toBeInViewport({ ratio: 0.99 });
  await shot(page, "accounts-side");
  const list = page.getByRole("region", { name: "Список счетов", exact: true });
  const controls = page.getByRole("group", { name: "Управление списком счетов" });
  const header = table.locator("thead");
  const positions = async () => Promise.all([chart, controls, header].map(async (item) => (await item.boundingBox())!.y));
  const before = await positions();
  const target = row(page, "Счёт 15");
  await expect(target).not.toBeInViewport();
  await list.hover();
  await page.mouse.wheel(0, 400);
  const scrollTop = () => list.evaluate((item) => item.scrollTop);
  await expect.poll(scrollTop).toBeGreaterThan(0);
  expect(await positions()).toEqual(before);
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport({ ratio: 0.99 });
  const offset = await scrollTop();
  expect(await positions()).toEqual(before);
  await target.click();
  await expect(chart).toContainText("Остаток по счёту: Счёт 15");
  expect(await scrollTop()).toBe(offset);
  await shot(page, "accounts-side-sticky");
  await header.getByText("Остаток", { exact: true }).click();
  await expect.poll(scrollTop).toBe(0);
  await chart.getByRole("button", { name: "Все счета", exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 680 });
  await chart.scrollIntoViewIfNeeded();
  await expect(chart).toBeInViewport({ ratio: 0.99 });
  expect(await horizontalOverflow(page)).toBe(0);
  await shot(page, "accounts-side-short");
  await page.setViewportSize({ width: 1280, height: 640 });
  await chart.scrollIntoViewIfNeeded();
  await expect(chart).toBeInViewport({ ratio: 0.99 });
  await expect(chart.locator(".recharts-cartesian-grid")).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 820 });
  await expect(side(page)).toBeHidden();
  await expect(list).toHaveCount(0);
  await expect(row(page, "Т-Банк").getByRole("button", { name: "К графику" })).toBeVisible();
  expect((await chart.boundingBox())!.y).toBeGreaterThan((await table.boundingBox())!.y);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(side(page)).toBeChecked();
});

test("«График справа» общий для Движения и Капитала, в Движении прокручивается только список", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const extra = Array.from({ length: 14 }, (_, i) => ({
      ...diff.account[0], id: "flow-" + i, title: "Счёт " + (i + 1), balance: 8000 - i * 100,
    }));
    return {
      ...diff, account: [...diff.account, ...extra],
      transaction: [...diff.transaction, ...extra.map((a) => ({
        ...diff.transaction[0], id: "tx-" + a.id, date: TODAY, income: a.balance, outcome: 0,
        incomeAccount: a.id, outcomeAccount: a.id, incomeInstrument: a.instrument, outcomeInstrument: a.instrument,
      }))],
    };
  };
  await connectZen(page, "/accounts");
  await side(page).click();
  const list = page.getByRole("region", { name: "Список счетов", exact: true });
  await checkSixAccounts(page, list, graph(page), "accounts-capital-macbook");
  await page.getByRole("tab", { name: "Движение" }).click();
  await expect(side(page)).toBeChecked();
  const movement = page.getByRole("region", { name: "График движения по счетам" });
  await checkSixAccounts(page, list, movement, "accounts-flow-macbook");
  await page.setViewportSize({ width: 1440, height: 900 });
  const toChart = row(page, "Т-Банк").getByRole("button", { name: "К графику" });
  await expect(toChart).toHaveCount(0);
  await expect(movement.locator(".recharts-cartesian-grid")).toBeVisible();
  await movement.scrollIntoViewIfNeeded();
  await expect(movement).toBeInViewport({ ratio: 0.99 });
  const box = (await list.boundingBox())!;
  expect((await movement.boundingBox())!.x).toBeGreaterThanOrEqual(box.x + box.width);
  await shot(page, "accounts-flow-side");
  const top = (await movement.boundingBox())!.y;
  await list.hover();
  await page.mouse.wheel(0, 360);
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect((await movement.boundingBox())!.y).toBe(top);
  await row(page, "Т-Банк").click();
  await expect(movement).toContainText("Изменение по счёту: Т-Банк");
  await shot(page, "accounts-flow-selected");
  await page.setViewportSize({ width: 1280, height: 680 });
  await movement.scrollIntoViewIfNeeded();
  await expect(movement).toBeInViewport({ ratio: 0.99 });
  expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  // На macOS полоса прокрутки накладывается на содержимое. Проверяем
  // также ширину, доступную, когда полоса занимает до 10px внутри списка.
  await list.evaluate((el) => {
    if (!(el instanceof HTMLElement)) throw new Error("Список счетов не найден");
    const gutter = el.offsetWidth - el.clientWidth;
    el.style.maxWidth = `${el.offsetWidth - Math.max(0, 10 - gutter)}px`;
  });
  expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  // Тип уже показан под названием счёта, его отдельная колонка скрыта.
  expect(await list.locator("thead button .truncate:visible").evaluateAll((labels) =>
    labels.filter((label) => label.scrollWidth > label.clientWidth).map((label) => label.textContent)
  )).toEqual([]);
  await shot(page, "accounts-flow-short");
  await list.evaluate((el) => el.style.removeProperty("max-width"));
  expect(await horizontalOverflow(page)).toBe(0);
  await page.setViewportSize({ width: 1280, height: 640 });
  await movement.scrollIntoViewIfNeeded();
  await expect(movement).toBeInViewport({ ratio: 0.99 });
  await page.setViewportSize({ width: 1024, height: 820 });
  await expect(side(page)).toBeHidden();
  await expect(toChart).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(side(page)).toBeChecked();
  await page.getByRole("button", { name: "Карточки", exact: true }).click();
  await expect(movement).toContainText("Изменение по счёту: Т-Банк");
  await shot(page, "accounts-flow-cards");
  await below(page).click();
  await expect(page.getByRole("button", { name: "К графику", exact: true }).first()).toBeVisible();
  await page.getByRole("tab", { name: "Капитал" }).click();
  await expect(side(page)).not.toBeChecked();
  await expect(graph(page)).toContainText("Остаток по счёту: Т-Банк");
  await page.getByRole("tab", { name: "Движение" }).click();
  await side(page).click();
  await expect.poll(async () => (await readMeta<{ chartOnRight: boolean }>(page, "accountsView"))?.chartOnRight).toBe(true);
  await page.reload();
  await expect(side(page)).toBeChecked();
  await expect(movement).toBeInViewport({ ratio: 0.99 });
});

test("выбор в таблице и вкладах общий, исключения и сохранённый фильтр действуют на обе линии", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff, account: [...diff.account, {
      ...diff.account[0], id: "deposit-spring", title: "Весенний вклад", type: "deposit",
      balance: 300000, startBalance: 300000, startDate: "2026-09-01", percent: 16,
      capitalization: true, endDateOffset: 12, endDateOffsetInterval: "month", payoffStep: 1, payoffInterval: "month",
    }],
  });
  await connectZen(page, "/accounts");
  await side(page).click();
  const chart = graph(page);
  await page.getByRole("button", { name: "Всё", exact: true }).click();
  await chart.getByRole("button", { name: "Накопления", exact: true }).click();
  await row(page, "Т-Банк").click();
  const deposit = page.getByRole("table", { name: "Вклады" }).getByText("Весенний вклад");
  await deposit.click({ modifiers: ["ControlOrMeta"] });
  await expect(row(page, "Весенний вклад")).toHaveAttribute("aria-selected", "true");
  await expect(chart).toHaveAccessibleDescription(/Выбрано счетов: 2/);
  await expect(chart).toContainText(/Итого.*384\s250/);
  const table = page.getByRole("region", { name: "Таблица вкладов" });
  const list = page.getByRole("region", { name: "Список счетов", exact: true });
  const panel = page.locator(".accounts-panel");
  const card = page.locator(".card-tray").filter({ has: table });
  await expect(table).toHaveCount(1);
  await expect(list.getByRole("table", { name: "Вклады" })).toHaveCount(0);
  await expect(table.getByRole("columnheader").getByRole("button")).toHaveCount(8);
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 1340 });
    await page.evaluate(() => window.scrollTo(0, 0));
    // После resize высота панели обновляется в следующем кадре. Обе
    // границы измеряем одновременно, чтобы не смешать две раскладки.
    const layout = await panel.or(card).evaluateAll(([panel, card]) => {
      const top = panel.getBoundingClientRect();
      const bottom = card.getBoundingClientRect();
      return { gap: bottom.top - top.bottom, x: bottom.x - top.x, width: bottom.width - top.width };
    });
    expect(layout.gap).toBeGreaterThan(0);
    expect(layout.x).toBeCloseTo(0, 0);
    expect(layout.width).toBeCloseTo(0, 0);
    for (const area of [list, table]) {
      expect(await area.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  }
  await expect(card).toBeInViewport({ ratio: 0.99 });
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(5, 5);
    await page.screenshot({ fullPage: true, animations: "disabled", path: process.env.E2E_SHOTS + "/accounts-deposit.png" });
    await card.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/deposits.png" });
  }
  const rate = table.getByRole("columnheader", { name: "Ставка", exact: true });
  await rate.getByRole("button").click();
  await expect(rate).toHaveAttribute("aria-sort", "descending");
  await rate.getByRole("button").click();
  await expect(rate).toHaveAttribute("aria-sort", "ascending");
  await checkBalance(page, chart, /384\s250/);
  await chart.getByRole("button", { name: "Совокупно", exact: true }).click();
  await checkBalance(page, chart, /384\s250/);
  await page.evaluate(() => window.scrollTo(0, 0));
  await row(page, "Весенний вклад").scrollIntoViewIfNeeded();
  await shot(page, "accounts-side-picked");
  await row(page, "Весенний вклад").click({ modifiers: ["ControlOrMeta"] });
  await expect(chart).toContainText("Остаток по счёту: Т-Банк");
  await expect(deposit.locator("xpath=ancestor::tr")).toHaveAttribute("aria-selected", "false");
  await row(page, "Сбер").click({ modifiers: ["ControlOrMeta"] });
  await row(page, "Сбер").getByRole("button", { name: "Исключить счёт из аналитики" }).click();
  await expect(chart).toHaveAccessibleDescription(/На графике: 1/);
  await checkBalance(page, chart, /84\s250/);
  await chart.getByRole("button", { name: "Все счета", exact: true }).click();
  await checkBalance(page, chart, /250\s000/);
  await table.getByRole("button", { name: "К графику" }).click();
  await expect(chart).toBeFocused();
  await expect(chart).toContainText("Остаток по счёту: Весенний вклад");
  await page.getByRole("tab", { name: "Движение", exact: true }).click();
  await expect(table).toHaveCount(0);
  await page.getByRole("tab", { name: "Капитал", exact: true }).click();
  await expect(table).toHaveCount(1);
  await below(page).click();
  await expect(panel).toHaveCount(0);
  const position = async (item: Locator) => (await item.boundingBox())!.y;
  expect(await position(card)).toBeGreaterThan(await position(page.locator("table.acc-table")));
  expect(await position(card)).toBeLessThan(await position(chart));
});

test("Shift следует порядку строк, карточки и таблица используют один выбор", async ({ page }) => {
  await connectZen(page, "/accounts");
  await side(page).click();
  const rows = page.locator("table.acc-table tbody tr[aria-selected]");
  await rows.first().click();
  await rows.nth(2).click({ modifiers: ["Shift"] });
  await expect(graph(page)).toHaveAccessibleDescription(/Выбрано счетов: 3/);
  // На macOS физический Ctrl+клик вызывает системное меню. Проверяем
  // отдельно событие Ctrl для других платформ, а ниже — родной модификатор.
  await rows.nth(1).dispatchEvent("click", { ctrlKey: true });
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "false");
  await rows.nth(1).dispatchEvent("click", { ctrlKey: true });
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Карточки", exact: true }).click();
  await page.getByRole("button", { name: /^Наличные/ }).first().click({ modifiers: ["ControlOrMeta"] });
  await expect(graph(page)).toHaveAccessibleDescription(/Выбрано счетов: 4/);
  await shot(page, "accounts-side-cards");
  await below(page).click();
  await expect(graph(page)).toHaveAccessibleDescription(/Выбрано счетов: 4/);
  await expect(page.getByRole("button", { name: "К графику", exact: true }).first()).toBeVisible();
});

test("сводка счетов сохраняет высоту и размер сумм при переключении между Капиталом и Движением", async ({ page, zen }) => {
  zen.patchFull = diff => ({
    ...diff,
    account: diff.account.map(a => a.id === "acc-tbank" ? {...a, balance: 3_084_250.75} : a),
    transaction: diff.transaction.map(t => t.comment === "Зарплата" && t.date.startsWith("2026-10")
      ? {...t, income: 3_150_000.75} : t),
  });
  await connectZen(page, "/accounts");
  const summary = page.locator(".accounts-summary");
  const active = summary.locator(".tray:visible");
  const amounts = active.locator(".stat-num");
  async function checkSummary(width: number, name: string, count: number) {
    await expect(amounts).toHaveCount(count);
    await expect(active.locator(".label + div svg")).toHaveCount(count);
    expect(await amounts.evaluateAll(items => items.every(el => {
      const amount = el.getBoundingClientRect();
      const label = el.parentElement!.querySelector(".label")!.getBoundingClientRect();
      return amount.top >= label.bottom && Math.abs(amount.left - label.left) < 1;
    }))).toBe(true);
    if (process.env.E2E_SHOTS) {
      await page.mouse.move(5, 5);
      await summary.screenshot({path: process.env.E2E_SHOTS + "/summary-" + name + "-" + width + ".png", animations:"disabled"});
    }
    expect.soft(await active.locator(".label, .stat-num").evaluateAll(items =>
      items.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent)
    ), name + " " + width).toEqual([]);
  }
  for (const [width, height, right] of [[320, 680, false], [390, 844, false], [768, 900, false], [1024, 800, false],
    [1440, 900, false], [1512, 750, true], [1994, 1050, true], [1280, 800, true]] as const) {
    await page.setViewportSize({ width, height });
    if (right) await side(page).click();
    await page.getByRole("tab", { name: "Капитал" }).click();
    await expect(active).toContainText("Совокупный баланс");
    const capital = await active.boundingBox();
    await checkSummary(width, "capital", 2);
    const fontSize = await amounts.first().evaluate(el => getComputedStyle(el).fontSize);
    await expect(amounts.last()).toHaveCSS("font-size", fontSize);
    if (width === 1512) {
      await shot(page, "summary-capital");
      await amounts.first().hover();
      await expect(page.getByRole("tooltip")).toHaveText("На конец выбранного периода");
      await amounts.last().hover();
      await expect(page.getByRole("tooltip")).toHaveText("В выбранном периоде");
    }
    await page.getByRole("tab", { name: "Движение" }).click();
    await expect(active).toContainText("Доходы");
    const flow = await active.boundingBox();
    expect(flow!.height).toBe(capital!.height);
    expect(flow!.y).toBe(capital!.y);
    await checkSummary(width, "flow", 4);
    for (const amount of await amounts.all()) await expect(amount).toHaveCSS("font-size", fontSize);
    if (width === 1512) {
      await shot(page, "summary-flow");
      for (const [index, text] of ["Без переводов между счетами", "Без переводов между счетами",
        "Доходы минус расходы", "Для сравнения — без фильтра"].entries()) {
        await amounts.nth(index).hover();
        await expect(page.getByRole("tooltip")).toHaveText(text);
      }
    }
  }
});

test("при изменении высоты окна фильтр счетов сохраняет обе строки", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 767 });
  await connectZen(page, "/accounts");
  await side(page).click();
  const panel = page.locator('[data-tour="filters"]');
  for (const tab of ["Капитал", "Движение"]) {
    await page.getByRole("tab", { name: tab }).click();
    await expect(panel.getByText("Дополнительно", { exact: true })).toBeVisible();
    await expect(panel.getByPlaceholder(/Фильтр: получатель/)).toBeVisible();
    await shot(page, tab);
    for (const width of [1280, 1512]) {
      await page.setViewportSize({ width, height: 900 });
      const height = (await panel.boundingBox())!.height;
      for (const h of [640, 800, 801, 767]) {
        await page.setViewportSize({ width, height: h });
        expect((await panel.boundingBox())!.height).toBe(height);
      }
    }
  }
});

async function setTableFontLevel(page: Page, level: number) {
  await page.evaluate(async n => {
    type Store = { getState: () => { setTableFontLevel: (level: number) => Promise<void> } };
    const w = window as unknown as { __store: (name: string) => Promise<Record<string, Store>> };
    const { useDisplayStore } = await w.__store("useDisplayStore");
    await useDisplayStore.getState().setTableFontLevel(n);
  }, level);
}

test("при ширине 1512 переключение копеек сохраняет размер итогов и границу графика", async ({page, zen}) => {
  zen.patchFull = diff => ({
    ...diff,
    transaction: diff.transaction.map(t => t.comment === "Зарплата" && t.date.startsWith("2026-10")
      ? {...t, income: 342_245.35} : t),
  });
  await page.setViewportSize({width:1512, height:900});
  await connectZen(page, "/accounts");
  await side(page).click();
  await page.getByRole("tab", {name: "Движение"}).click();
  const amounts = page.locator(".accounts-summary .tray:visible .stat-num");
  for (const decimals of [false, true, false]) {
    if (decimals || (await amounts.first().textContent())?.includes(",")) {
      await page.getByRole("button", {name:"Быстрые настройки"}).click();
      await page.getByRole("switch", {name:/Дробная часть сумм/}).click();
      await page.keyboard.press("Escape");
    }
    await expect(amounts.first()).toContainText(decimals ? /342\s245,35 ₽/ : /342\s245 ₽/);
    for (const el of await amounts.all()) await expect(el).toHaveCSS("font-size", "24px");
    const right = await amounts.nth(2).locator("..").boundingBox();
    const chart = await page.locator(".accounts-side-chart").boundingBox();
    expect(right!.x).toBe(chart!.x);
    if (decimals) await shot(page, "amounts-1512");
  }
});

test("итоги с миллионами и копейками целиком видны при ограниченной ширине", async ({page, zen}) => {
  zen.patchFull = diff => ({
    ...diff,
    transaction: diff.transaction.map(t => t.comment === "Зарплата" && t.date.startsWith("2026-10")
      ? {...t, income: 3_150_000.75} : t),
  });
  await page.setViewportSize({width: 1280, height: 900});
  await connectZen(page, "/accounts");
  await side(page).click();
  await setTableFontLevel(page, 5);
  const summary = page.locator(".accounts-summary");
  for (const [width, contentWidth, digits] of [[1280,0,2],[1920,1280,0],[1920,1280,2],[1920,0,2]] as const) {
    await page.setViewportSize({width, height: 900});
    await page.evaluate(async ([max, decimals]) => {
      type Store = typeof import("../src/store/useDisplayStore");
      const w = window as unknown as {__store: (name: string) => Promise<Store>};
      const s = (await w.__store("useDisplayStore")).useDisplayStore.getState();
      await s.setContentWidth(max);
      await s.setFractionDigits(decimals);
    }, [contentWidth, digits] as const);
    await page.getByRole("tab", {name: "Движение"}).click();
    const amounts = summary.locator(".tray:visible .stat-num");
    await expect(amounts.last()).toContainText(digits ? /463,75/ : /464/);
    await expect.poll(() => amounts.evaluateAll(els => els.filter(el =>
      el.scrollWidth > el.clientWidth + 1).map(el => el.textContent))).toEqual([]);
    const size = await amounts.last().evaluate(el => getComputedStyle(el).fontSize);
    if (width === 1920 && !contentWidth) expect(size).toBe("28px");
    const height = (await summary.boundingBox())!.height;
    if (digits && process.env.E2E_SHOTS) {
      await shot(page, "amounts-" + width + "-" + contentWidth);
    }
    await page.getByRole("tab", {name:"Капитал"}).click();
    await expect(amounts.first()).toHaveCSS("font-size", size);
    expect((await summary.boundingBox())!.height).toBe(height);
  }
});

test("разделитель итогов совпадает с границей списка и графика", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 900 });
  await connectZen(page, "/accounts");
  await side(page).click();
  const summary = page.locator(".accounts-summary .tray:visible");
  const chart = page.locator(".accounts-side-chart");
  await expect(chart).toBeVisible();
  for (const tab of ["Капитал", "Движение"]) {
    await page.getByRole("tab", { name: tab }).click();
    for (const level of [3, 1, 2, 4, 5]) {
      await setTableFontLevel(page, level);
      for (const width of [1512, 1280, 1366, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const label = [tab, level, width].join(" ");
        const data = await summary.or(chart).evaluateAll(([row, graph]) => {
          const cells = row.querySelectorAll(".grid > div");
          const right = cells[cells.length / 2];
          return {
            offset: right.getBoundingClientRect().left - graph.getBoundingClientRect().left,
            clipped: [...row.querySelectorAll(".label, .stat-num")].filter(el =>
              el.scrollWidth > el.clientWidth + 1).map(el => el.textContent),
          };
        });
        expect.soft(Math.abs(data.offset), label).toBeLessThan(0.5);
        expect.soft(data.clipped, label).toEqual([]);
        if (level === 3 && width === 1512 || level === 5 && width === 1280) {
          await shot(page, "aligned-" + tab + "-" + width);
        }
      }
    }
  }
});

test("на широком экране график занимает половину панели в обоих режимах (#173)", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await connectZen(page, "/accounts");
  await side(page).click();
  const panel = page.locator(".accounts-panel");
  for (const name of ["Капитал", "Движение"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    const box = (await panel.boundingBox())!;
    const chart = (await panel.locator(".accounts-side-chart").boundingBox())!;
    expect(Math.abs(chart.x - box.x - box.width / 2)).toBeLessThan(1);
    if (name === "Капитал") await shot(page, "accounts-center");
  }
});

test("таблица рядом с графиком помещается при крупном шрифте (#173)", async ({ page }) => {
  await connectZen(page, "/accounts");
  await side(page).click();
  await setTableFontLevel(page, 5);
  const list = page.getByRole("region", { name: "Список счетов", exact: true });
  for (const name of ["Капитал", "Движение"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    for (const width of [1280, 1440, 1512]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(list.locator("thead")).toBeVisible();
      expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(await horizontalOverflow(page)).toBe(0);
    }
  }
});

test("«Операции» со значком сортировки помещается при любом размере текста", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await connectZen(page, "/accounts");
  await side(page).click();
  await page.getByRole("tab", { name: "Движение", exact: true }).click();
  const list = page.getByRole("region", { name: "Список счетов", exact: true });
  const head = list.locator('th[data-col="count"]');
  const label = head.locator("button .truncate");
  await expect(label).toHaveText("Операции");
  for (const level of [1, 2, 3, 4, 5]) {
    await setTableFontLevel(page, level);
    if (level === 1 && process.env.E2E_SHOTS) {
      await list.locator("thead").screenshot({ path: process.env.E2E_SHOTS + "/operations.png" });
    }
    expect(await label.evaluate(el => el.scrollWidth - el.clientWidth), "уровень " + level).toBe(0);
    expect(await list.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (level === 1) {
      await head.getByRole("button").click();
      await expect(head).toHaveAttribute("aria-sort", /^(ascending|descending)$/);
      expect(await label.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    }
  }
});

test("триллионные итоги с копейками не обрезаются в узких колонках", async ({page, zen}) => {
  zen.patchFull = diff => ({...diff,
    transaction: diff.transaction.map(t => t.comment === "Зарплата" && t.date.startsWith("2026-10")
      ? {...t, income:3_150_000_000_000.75} : t),
  });
  await page.setViewportSize({width:1280, height:900});
  await connectZen(page,"/accounts");
  await side(page).click();
  await setTableFontLevel(page,5);
  await page.evaluate(async () => {
    type Store = typeof import("../src/store/useDisplayStore");
    const w = window as unknown as {__store: (name:string) => Promise<Store>};
    await (await w.__store("useDisplayStore")).useDisplayStore.getState().setFractionDigits(2);
  });
  await page.getByRole("tab",{name:"Движение"}).click();
  const summary = page.locator(".accounts-summary .tray:visible");
  for (const width of [1280,1920,1280]) {
    await page.setViewportSize({width,height:900});
    await expect(summary.locator(".stat-num").last()).toContainText(",75 ₽");
    await expect.poll(() => summary.locator(".stat-num, .label").evaluateAll(els =>
      els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent))).toEqual([]);
    const divider = await summary.locator(".grid > div").nth(2).boundingBox();
    expect(divider!.x).toBe((await page.locator(".accounts-side-chart").boundingBox())!.x);
    const cells = page.locator(".acc-table tbody .table-td.tabular-nums");
    await expect(cells.filter({hasText: "3 150 000 000 000,75 ₽"})).toHaveCount(1);
    expect(await cells.evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(el => el.textContent))).toEqual([]);
    await shot(page, "trillions-" + width);
  }
});

test("сводка движения с копейками без боковой панели на телефоне", async ({page, zen}) => {
  zen.patchFull = diff => ({...diff,
    transaction: diff.transaction.map(t => t.comment === "Зарплата" && t.date.startsWith("2026-10")
      ? {...t, income:3_150_000_000_000.75} : t),
  });
  await connectZen(page,"/accounts");
  await setTableFontLevel(page,5);
  await page.evaluate(async () => {
    type Store = typeof import("../src/store/useDisplayStore");
    const w = window as unknown as {__store: (name:string) => Promise<Store>};
    await (await w.__store("useDisplayStore")).useDisplayStore.getState().setFractionDigits(2);
  });
  await page.getByRole("tab",{name:"Движение"}).click();
  const summary = page.locator(".accounts-summary .tray:visible");
  for (const width of [320,375,390,428,600,768,1024,1100,1280,1512]) {
    await page.setViewportSize({width,height:900});
    await expect(summary.locator(".stat-num").last()).toContainText(",75 ₽");
    await expect.poll(() => summary.locator(".stat-num, .label").evaluateAll(els =>
      els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent))).toEqual([]);
    const total = page.getByText("Общее изменение:", {exact:true}).locator("..");
    expect(await total.evaluate(el => el.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(1);
    if (width === 320 || width === 390 || width === 1024) await shot(page, "mobile-" + width);
  }
});
