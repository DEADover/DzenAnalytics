import type { Page } from "@playwright/test";
import { test, expect, connectZen, setPushMode, readMeta, type FakeZen } from "./harness";
import { fullDiff, TODAY } from "./fixtures/zenAccount";
import { showDirectoryView, viewButton } from "./directoryViews";

const path = "/settings?tab=operations&dictionary=counterparties";
const source = "/settings?tab=source&source=api";
const settings = (page: Page) => page.getByRole("button", { name: "Автопривязка", exact: true });
async function open(page: Page) {
  if (!(await viewButton(page).innerText()).includes("Без привязки")) await showDirectoryView(page, "Без привязки");
  await settings(page).click();
}
const sample = fullDiff(1).transaction.find(t => t.payee === "Пятёрочка")!;
const tx = { ...sample, payee: "Кофе", originalPayee: "CAFE 01", viewed: false };
const toggle = (page: Page) => page.getByRole("switch", { name: "Автопривязка контрагентов" });
const history = (page: Page) => page.getByRole("button", { name: "Проверить историю" });
const edits = async (page: Page) => (await readMeta(page, "transactionEdits")) ?? {};

function setup(zen: FakeZen) {
  zen.patchFull = diff => ({
    ...diff,
    merchant: ["Кофе", "Кафе", "Кафе"].map((title, i) => ({ id: "m" + i, title, user: tx.user, changed: tx.changed })),
    transaction: [tx, { ...tx, id: "second" }, { ...tx, id: "ambiguous", payee: "Кафе" },
      { ...tx, id: "case", payee: "КОФЕ" }, { ...tx, id: "linked", merchant: "m2" }],
  });
}

function incoming(zen: FakeZen, id: string, payee = "Кофе") {
  zen.cloudEdits.push({ id: tx.id, patch: { id, payee, originalPayee: tx.originalPayee, viewed: false } });
}

async function sync(page: Page, force = false) {
  await page.evaluate(async full => {
    type Store = { useZenmoneyStore: { getState(): { sync(options: { force: boolean }): Promise<unknown> } } };
    const load = (window as unknown as { __store: (name: string) => Promise<Store> }).__store;
    const { useZenmoneyStore } = await load("useZenmoneyStore");
    await useZenmoneyStore.getState().sync({ force: full });
  }, force);
}

test("автопривязка выключена по умолчанию, сохраняет выбор и касается только новых операций", async ({ page, zen }) => {
  setup(zen);
  await connectZen(page, path);
  await open(page);
  await setPushMode(page, "off");
  await expect(toggle(page)).not.toBeChecked();
  incoming(zen, "disabled");
  await sync(page);
  expect(await edits(page)).toEqual({});
  await toggle(page).click();
  await expect(toggle(page)).toBeChecked();
  await page.reload();
  await open(page);
  await expect(toggle(page)).toBeChecked();
  await sync(page, true);
  expect(await edits(page)).toEqual({});
  incoming(zen, tx.id);
  incoming(zen, "new");
  incoming(zen, "caps", "КОФЕ");
  incoming(zen, "duplicate", "Кафе");
  await sync(page);
  expect(await edits(page)).toEqual({ new: { brand: "Кофе" } });
  await toggle(page).click();
  await expect(toggle(page)).not.toBeChecked();
  incoming(zen, "later");
  await sync(page);
  expect(await edits(page)).toEqual({ new: { brand: "Кофе" } });
  expect(zen.pushes).toHaveLength(0);
});

test("история независимо от переключателя — просмотр, отмена и подтверждение только точных совпадений", async ({ page, zen }) => {
  setup(zen);
  await connectZen(page, path);
  await open(page);
  await setPushMode(page, "manual");
  const dialog = page.getByRole("dialog");
  await expect(history(page)).toBeEnabled();
  if (process.env.E2E_SHOTS) {
    await page.getByRole("group", { name: "Привязка контрагентов" }).screenshot({
      animations: "disabled", path: process.env.E2E_SHOTS + "/auto-match.png",
    });
  }
  await history(page).click();
  await expect(dialog).toContainText("Привязать 2 операции из истории?");
  await expect(dialog).toContainText("Кофе");
  await expect(dialog).toContainText("до ручной отправки");
  if (process.env.E2E_SHOTS) await dialog.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/auto-history.png" });
  await dialog.getByRole("button", { name: "Отмена" }).click();
  expect(await edits(page)).toEqual({});
  await open(page);
  await history(page).click();
  await dialog.getByRole("button", { name: "Привязать 2 операции" }).click();
  await expect.poll(() => edits(page)).toEqual({ [tx.id]: { brand: "Кофе" }, second: { brand: "Кофе" } });
  await open(page);
  await expect(toggle(page)).not.toBeChecked();
  await history(page).click();
  await expect(page.locator("[data-toast]")).toContainText("В истории нет");
  expect(zen.pushes).toHaveLength(0);
  await page.goto(source);
  await expect(page.getByRole("button", { name: "Автопривязка", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Отправить в облако", exact: true }).click();
  await dialog.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect.poll(() => zen.pushes.length).toBe(1);
  expect(zen.pushes[0].transaction).toHaveLength(2);
  expect(zen.pushes[0].merchant ?? []).toHaveLength(0);
  for (const row of zen.pushes[0].transaction!) {
    expect(row).toMatchObject({ merchant: "m0", payee: "Кофе", viewed: false, originalPayee: "CAFE 01" });
  }
});

test("устаревшее подтверждение не затрагивает операции, добавленные во время просмотра", async ({ page, zen }) => {
  setup(zen);
  await connectZen(page, path);
  await open(page);
  await history(page).click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Привязать 2 операции" });
  await expect(confirm).toBeVisible();
  incoming(zen, "third");
  await sync(page);
  await confirm.click();
  await expect(page.locator("[data-toast]")).toContainText("Проверьте историю ещё раз");
  expect(await edits(page)).toEqual({});
});

test("первичная загрузка с включённой настройкой оставляет историю без правок", async ({ page, zen }) => {
  setup(zen);
  await connectZen(page, path);
  await open(page);
  await toggle(page).click();
  await expect(toggle(page)).toBeChecked();
  await page.goto(source);
  await page.getByText("Локальные данные", { exact: true }).click();
  await page.getByRole("button", { name: "Очистить локальные данные" }).click();
  const reload = page.waitForEvent("load");
  await page.getByRole("dialog").getByRole("button", { name: "Очистить", exact: true }).click();
  await reload;
  const syncButton = page.getByRole("region", {name: "Источник данных", exact: true})
    .getByRole("button", {name: "Синхронизировать", exact: true});
  await syncButton.click();
  await expect(page.getByText("Локальные данные", {exact: true})).toBeVisible();
  await page.goto(path);
  await open(page);
  await expect(toggle(page)).toBeChecked();
  expect(await edits(page)).toEqual({});
  incoming(zen, "fresh");
  await sync(page);
  expect(await edits(page)).toEqual({ fresh: { brand: "Кофе" } });
});

test("повторная синхронизация не возвращает снятую вручную привязку", async ({ page, zen }) => {
  setup(zen);
  await connectZen(page, path);
  await open(page);
  await setPushMode(page, "on-sync");
  await toggle(page).click();
  await expect(toggle(page)).toBeChecked();
  incoming(zen, "fresh");
  await sync(page);
  await expect.poll(() => zen.pushes.length).toBe(1);
  await expect.poll(() => edits(page)).toEqual({});
  incoming(zen, "fresh");
  await sync(page);
  expect(await edits(page)).toEqual({});
  expect(zen.pushes).toHaveLength(1);
  await history(page).click();
  await expect(page.getByRole("dialog")).toContainText("Привязать 3 операции из истории?");
});

for (const mode of ["auto", "on-sync"] as const) {
  test("новая привязка уходит один раз в режиме " + mode, async ({ page, zen }) => {
    setup(zen);
    await connectZen(page, path);
    await open(page);
    await setPushMode(page, mode);
    await toggle(page).click();
    await expect(toggle(page)).toBeChecked();
    incoming(zen, "new");
    await sync(page);
    await expect.poll(() => zen.pushes.length).toBe(1);
    expect(zen.pushes[0].transaction).toMatchObject([{ id: "new", merchant: "m0", viewed: false }]);
    await expect.poll(() => edits(page)).toEqual({});
    await sync(page);
    expect(zen.pushes).toHaveLength(1);
  });
}

test("столбец «Контрагент» показывает имя получателя или название из справочника", async ({ page, zen }) => {
  const purchase = { ...tx, date: TODAY, outcome: 250, viewed: true };
  zen.patchFull = diff => ({
    ...diff,
    merchant: [{ id: "m-42", title: "Кофейня", user: tx.user, changed: tx.changed }],
    transaction: [
      { ...purchase, merchant: null, payee: "Кофейня", comment: "Завтрак" },
      { ...purchase, id: "linked", merchant: "m-42", payee: "Другое имя", comment: "Кофе с собой" },
      { ...purchase, id: "empty", merchant: null, payee: null },
      { ...purchase, id: "transfer", income: 250, incomeAccount: "acc-save", merchant: null, payee: null, tag: null },
    ],
  });
  await connectZen(page, "/transactions");
  const cells = page.locator('[data-cell="payee"]');
  await expect(cells.filter({hasText: "Кофейня"})).toHaveCount(2);
  await expect(cells.filter({hasText: "—"})).toHaveCount(1);
  const breakfast = page.locator(".op-row").filter({hasText:"Завтрак"}).locator('[data-cell="payee"]');
  const takeaway = page.locator(".op-row").filter({hasText:"Кофе с собой"}).locator('[data-cell="payee"]');
  await expect(cells).toHaveCount(4);
  await expect(breakfast).toContainText("Кофейня");
  await expect(takeaway).toContainText("Кофейня");
  await expect(page.locator('[data-col="payee"] [title*="привязк"]')).toHaveCount(0);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({width, height: 1000});
    await expect(cells.filter({hasText: "Кофейня"})).toHaveCount(2);
    await expect(cells.locator("svg")).toHaveCount(0);
    expect(await cells.evaluateAll(items => items.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    if (process.env.E2E_SHOTS) {
      await page.locator('[data-tour="feed"]').screenshot({
        path: process.env.E2E_SHOTS + "/counterparty-text-" + width + ".png", animations: "disabled",
      });
    }
  }
  // При совпадающих именах состояние привязки видно в карточке операции.
  await page.setViewportSize({width: 1280, height: 900});
  await setPushMode(page, "manual");
  await breakfast.dblclick();
  const editor = page.getByRole("dialog");
  await expect(editor.getByRole("button",{name:"Привязать к контрагенту"})).toBeVisible();
  await editor.getByPlaceholder("Введите или выберите из списка").click();
  await editor.getByRole("option", {name: "Кофейня", exact: true}).click();
  await editor.getByRole("button", {name: "Сохранить", exact: true}).click();
  await expect(cells.filter({hasText: "Кофейня"})).toHaveCount(2);
  await expect.poll(() => edits(page)).toMatchObject({[tx.id]: {brand:"Кофейня"}});
  await expect(cells.locator("svg")).toHaveCount(0);
  await page.getByRole("button", {name: "Отменить", exact: true}).click();
  await expect.poll(() => edits(page)).toEqual({});
  expect(zen.pushStarts).toBe(0);
});

test("из подсказки справочника открывается схема привязки с переходом обратно", async ({ page, zen }) => {
  setup(zen);
  await connectZen(page, path);
  const name = "Как это работает";
  await page.locator("[data-directory-summary]").getByRole("button", { name }).click();
  await page.getByRole("dialog", { name }).getByRole("link", { name: "Подробнее в справке «Справочник контрагентов»" }).click();
  const article = page.locator("#help-concept-counterparty-links");
  await expect(article.getByRole("heading", { name: "Справочник контрагентов" })).toBeVisible();
  const diagram = article.getByRole("figure");
  const unlinked = diagram.getByRole("img", { name: /До привязки/ });
  const linked = diagram.getByRole("img", { name: /После привязки/ });
  for (const state of [unlinked, linked]) {
    await expect(state.locator("text")).toContainText(["originalPayee", "payee", "merchant", "CAFE 01", "Кофейня",
      "DzenAnalytics", "brand", "Столбец «Контрагент»", "Кофейня"]);
  }
  await expect(unlinked.locator("text")).toContainText(["пусто", "0 операций", "пусто", "из payee"]);
  await expect(linked.locator("text")).toContainText(["m-42", "1 операция", "brand", "Кофейня", "из brand"]);
  const topics = article.locator("summary");
  await expect(topics).toHaveCount(7);
  const searchHelp = topics.filter({hasText:"Поиск по всем разделам"}).locator("..");
  await expect(searchHelp).toContainText("Показать получателей");
  await expect(searchHelp).toContainText("Запрос сохранится");
  const bulkHelp = topics.filter({hasText:"Несколько получателей"}).locator("..");
  await expect(bulkHelp.locator("li strong")).toHaveText(["«К одному»", "«Из таблицы»"]);
  await expect(bulkHelp).toContainText("Снять выбор");
  await expect(bulkHelp).toContainText("Вне поиска");
  if (process.env.E2E_SHOTS) {
    await page.setViewportSize({ width: 1280, height: 1640 });
    await article.screenshot({path: process.env.E2E_SHOTS + "/counterparty-directory.png", animations: "disabled"});
    await searchHelp.locator("summary").click();
    await searchHelp.screenshot({path: process.env.E2E_SHOTS + "/search-help.png", animations:"disabled"});
    await searchHelp.locator("summary").click();
  }
  for (const summary of await topics.all()) {
    await summary.click();
    await expect(summary.locator("..")).toHaveJSProperty("open", true);
    await summary.click();
  }
  await article.getByText("Поля API Дзен-мани и внутреннее поле DzenAnalytics", {exact: true}).click();
  const table = article.getByRole("table");
  const api = table.getByRole("rowgroup").filter({ hasText: "Поля операции в API Дзен-мани" });
  const internal = table.getByRole("rowgroup").filter({ hasText: "Внутреннее поле DzenAnalytics" });
  await expect(api.locator("code")).toHaveText(["originalPayee", "payee", "merchant"]);
  await expect(internal.locator("code")).toHaveText(["brand"]);
  await expect(article.getByText("Merchant.title", { exact: true })).toBeVisible();
  await page.getByPlaceholder("Поиск по справке…").fill("originalPayee merchant brand");
  await expect(page.getByRole("button", { name: "Справочник контрагентов", exact: true })).toBeVisible();
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 2100 });
    expect(await table.evaluate(el => el.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(1);
    expect(await article.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const [before, after] = await diagram.getByRole("img").evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect()));
    expect(before.width).toBeGreaterThan(240);
    if (width < 400) expect(after.top).toBeGreaterThan(before.bottom);
    else expect(after.left).toBeGreaterThan(before.right);
    if (process.env.E2E_SHOTS) {
      await page.mouse.move(0, 0);
      await page.evaluate(() => window.scrollTo({top: 0, behavior: "instant"}));
      await article.locator("section").screenshot({path: process.env.E2E_SHOTS + "/counterparty-guide-" + width + ".png", animations: "disabled"});
    }
  }
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const diagramColor = () => diagram.evaluate(el => getComputedStyle(el).backgroundColor);
  const light = await diagramColor();
  const theme = page.locator("button[data-theme-mode]");
  await theme.click();
  await expect(theme).toHaveAttribute("data-theme-mode", "dark");
  await expect.poll(diagramColor).not.toBe(light);
  await article.getByText("Дубли и перенос операций", { exact: true }).click();
  await expect(article.getByText(/с наибольшим числом операций среди отмеченных/)).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(0, 0);
    await diagram.evaluate(el => el.scrollIntoView({block: "center", behavior: "instant"}));
    await diagram.screenshot({path: process.env.E2E_SHOTS + "/counterparty-dark.png", animations: "disabled"});
  }
  await article.getByRole("link", { name: "Настройки → Справочники → Контрагенты" }).click();
  await expect(viewButton(page)).toContainText("Все контрагенты");
  expect(zen.pushStarts).toBe(0);
});

test("автопривязка доступна только в разделе без привязки, даже если список пуст", async ({page, zen}) => {
  zen.patchFull = diff => ({ ...diff, transaction: [{ ...tx, merchant: "coffee" }],
    merchant: [{ id: "coffee", title: tx.payee, user: tx.user, changed: tx.changed }] });
  await connectZen(page, path);
  await expect(viewButton(page)).toBeVisible();
  await expect(settings(page)).toHaveCount(0);
  await showDirectoryView(page, "Без привязки");
  await expect(page.getByText("Нет получателей без привязки.")).toBeVisible();
  await open(page);
  await expect(toggle(page)).not.toBeChecked();
  await page.keyboard.press("Escape");
  await showDirectoryView(page, "Дубли");
  await expect(settings(page)).toHaveCount(0);
});

for (const width of [1512, 390, 320]) {
  test("один получатель — одно действие, меню автопривязки не сдвигает строки, ширина " + width, async ({ page, zen }) => {
    await page.setViewportSize({ width, height: 800 });
    zen.patchFull = diff => ({ ...diff, transaction: [{ ...tx, payee: "Кофейня" }],
      merchant: [{ id: "coffee", title: "Кофейня", user: tx.user, changed: tx.changed }] });
    await connectZen(page, path);
    await showDirectoryView(page, "Без привязки");
    const filter = viewButton(page).getByText("Без привязки", { exact: true });
    await expect(filter).toBeVisible();
    expect(await filter.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const table = page.locator("[data-directory-rows]");
    const card = page.locator(".card-tray").filter({ has: table });
    const link = table.getByRole("button", { name: /^Привязать «Кофейня»/ });
    await expect(link).toBeVisible();
    await expect(card.getByRole("checkbox")).toHaveCount(0);
    await expect(card.getByRole("button", { name: /^Привязать/ })).toHaveCount(1);
    await expect(card.getByRole("button", { name: /имена получателей/ })).toHaveCount(0);
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const position = () => table.evaluate(el => {
      const {top, left, width, height} = el.getBoundingClientRect();
      return [top + window.scrollY, left, width, height].map(Math.round);
    });
    const before = await position();
    if (process.env.E2E_SHOTS) {
      await card.screenshot({path: process.env.E2E_SHOTS + "/single-" + width + ".png", animations: "disabled"});
    }
    await expect(page.locator("[data-sticky-toolbar]").getByRole("button", {name: "Автопривязка"})).toHaveCount(0);
    await expect(page.locator("[data-sticky-toolbar]").getByRole("button", {name: /Как работает|Как это работает/})).toHaveCount(0);
    const name = "Как работает привязка контрагентов";
    const help = card.getByRole("button", {name});
    const button = (await settings(page).boundingBox())!;
    const icon = (await help.boundingBox())!;
    expect(Math.abs(button.y + button.height / 2 - icon.y - icon.height / 2)).toBeLessThan(1);
    expect(icon.x - button.x - button.width).toBeGreaterThanOrEqual(0);
    expect(icon.x - button.x - button.width).toBeLessThan(12);
    await help.click();
    const panel = page.getByRole("dialog", {name});
    await expect(panel).toContainText("В каждой строке собраны операции одного получателя.");
    await expect(panel).toContainText("«Контрагент»");
    await expect(panel).toContainText("«Привязать» или «Создать»");
    await expect(panel).not.toContainText(/Место платежа|payee|merchant|brand|API/i);
    await expect(panel.getByRole("link",{name:/Подробнее в справке/})).toHaveAttribute("href","/help?p=concept-counterparty-links");
    expect(await position()).toEqual(before);
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.E2E_SHOTS) {
      await page.mouse.move(0, 0);
      await panel.screenshot({path: process.env.E2E_SHOTS + "/help-" + width + ".png", animations: "disabled"});
    }
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    expect(await position()).toEqual(before);
    if (width === 1512) {
      await settings(page).hover();
      const tip = page.getByRole("tooltip").filter({hasText: "merchant"});
      await expect(tip).toBeVisible();
      await expect(tip).toContainText("payee");
      await expect(tip).toContainText("originalPayee");
      expect(await position()).toEqual(before);
      if (process.env.E2E_SHOTS) {
        await tip.screenshot({path: process.env.E2E_SHOTS + "/link-tip.png", animations: "disabled"});
      }
      await page.mouse.move(0, 0);
      await expect(tip).toBeHidden();
    }
    await open(page);
    await expect(toggle(page)).toBeVisible();
    await expect(history(page)).toBeVisible();
    await toggle(page).click();
    await expect(toggle(page)).toBeChecked();
    expect(await position()).toEqual(before);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    if (process.env.E2E_SHOTS) {
      await page.mouse.move(0,0);
      await page.screenshot({path: process.env.E2E_SHOTS + "/menu-" + width + ".png", animations: "disabled"});
    }
    await page.keyboard.press("Escape");
    await expect(toggle(page)).toBeHidden();
    expect(await position()).toEqual(before);
    await link.click();
    await expect(page.getByRole("dialog").getByRole("button", {name:"Привязать 1 операцию"})).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Отмена" }).click();
    expect(await edits(page)).toEqual({});
    expect(zen.pushStarts).toBe(0);
  });
}

for (const [width, height] of [[1280, 800], [320, 400]]) {
  test("подсказка «Без привязки» остаётся на месте при прокрутке, ширина " + width, async ({page, zen}) => {
    await page.setViewportSize({width, height});
    zen.patchFull = diff => ({...diff,
      transaction: Array.from({length: 60}, (_,i) => ({...tx, id:"row-"+i, merchant:null, payee:"Магазин "+i})),
    });
    await connectZen(page,path);
    await showDirectoryView(page,"Без привязки");
    const name = "Как работает привязка контрагентов";
    const trigger = page.getByRole("button",{name});
    const panel = page.getByRole("dialog",{name});
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await trigger.evaluate(el => el.scrollIntoView({block:"center", behavior:"instant"}));
    await trigger.click();
    await expect(panel).toBeVisible();
    await panel.evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)));
    const bounds = await panel.boundingBox();
    const anchor = await trigger.boundingBox();
    const scrollY = await page.evaluate(() => window.scrollY);
    const guide = panel.getByRole("link",{name:/Подробнее в справке/});
    // На телефоне панель занимает всю доступную ширину с полями по 8 px.
    const left = Math.max(8, anchor!.x + anchor!.width - bounds!.width);
    expect(Math.abs(bounds!.x - left)).toBeLessThan(1);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width - 8);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height);
    const overflow = await panel.evaluate(el => el.scrollHeight - el.clientHeight);
    if (width === 320) expect(overflow).toBeGreaterThan(0);
    else expect(overflow).toBe(0);
    await panel.hover();
    await page.mouse.wheel(0,600);
    await expect.poll(() => panel.evaluate(el => el.scrollTop)).toBe(overflow);
    await page.mouse.wheel(0,600);
    await page.mouse.move(10,10);
    await page.mouse.wheel(0,400);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(guide).toBeInViewport();
    expect(await panel.boundingBox()).toEqual(bounds);
    expect(await trigger.boundingBox()).toEqual(anchor);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
    if (width === 1280) {
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      await page.mouse.wheel(0,400);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrollY);
    } else {
      await guide.click();
      await expect(page.locator("#help-concept-counterparty-links").getByRole("heading", {name:"Справочник контрагентов"})).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.style.overflow)).not.toBe("hidden");
    }
    expect(zen.pushStarts).toBe(0);
  });
}
