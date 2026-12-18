import type { Page } from "@playwright/test";
import { test, expect, connectZen, setPushMode, readMeta, type FakeZen } from "./harness";
import { fullDiff } from "./fixtures/zenAccount";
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
    for (const field of ["payee", "originalPayee", "merchant", "Проверить историю"]) {
      await expect(panel).toContainText(field);
    }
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
    await expect(page.getByRole("dialog")).toContainText("Привяжем 1 операцию к контрагенту");
    await page.getByRole("dialog").getByRole("button", { name: "Отмена" }).click();
    expect(await edits(page)).toEqual({});
    expect(zen.pushStarts).toBe(0);
  });
}
