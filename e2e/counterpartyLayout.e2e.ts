import type { Locator, Page } from "@playwright/test";
import { test, expect, connectZen, horizontalOverflow, setPushMode, type FakeZen } from "./harness";
import { showDirectoryView, viewButton } from "./directoryViews";

const path = "/settings?tab=operations&dictionary=counterparties";
const rows = (page: Page) => page.locator("[data-directory-rows]");
const dialog = (page: Page) => page.getByRole("dialog");
const shot = async (target: Locator, name: string) => {
  if (process.env.E2E_SHOTS) {
    await target.screenshot({path: process.env.E2E_SHOTS + "/" + name + ".png", animations: "disabled"});
  }
};

async function setup(page: Page, zen: FakeZen) {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const titles = ["Кофейня", "Кофейня", "Маяк", "Книжная лавка", "Аптека", "Аптека"];
    return {...diff,
      merchant: titles.map((title, i) => ({id:"m" + i, title, user:sample.user, changed:sample.changed})),
      transaction: ["Чек", "Кафе", "Книга", "Терминал 51", "Терминал 72"].map((payee, i) => ({
        ...sample, id:"tx" + i, merchant:i < 3 ? "m" + i : null, payee, originalPayee:payee, comment:"",
      })),
    };
  };
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await expect(rows(page)).toHaveAttribute("data-directory-rows", "6");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

// Координаты в документе не зависят от прокрутки к кнопке на маленьком экране.
const rect = (item: Locator) => item.evaluate(el => {
  const { top, left, width, height } = el.getBoundingClientRect();
  return [top + window.scrollY, left, width, height].map(Math.round);
});

for (const width of [1512, 1024, 768, 390, 320]) {
  test("выбор, привязка и панель удаления не сдвигают список при ширине " + width, async ({page, zen}) => {
    await page.setViewportSize({width, height: 900});
    await setup(page, zen);
    const card = page.locator(".card-tray").filter({has:rows(page)});
    const tabs = page.getByRole("tablist", {name: "Разделы справочников"});
    expect(await tabs.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const before = await rect(card);
    const first = page.getByLabel("Выбрать Маяк", {exact:true});
    await first.check();
    expect(await rect(card)).toEqual(before);
    const bar = page.getByRole("region", {name: "Массовые действия"});
    const transfer = bar.getByRole("button", {name:"Перенести операции"});
    const position = await rect(transfer);
    await page.getByLabel("Выбрать Книжная лавка", {exact:true}).check();
    expect(await rect(transfer)).toEqual(position);
    const clear = bar.getByRole("button", {name:"Снять выделение"});
    await expect(clear).toHaveAttribute("title", "Снять выделение (Esc)");
    await expect(clear).toHaveText("");
    expect((await rect(clear)).slice(2)).toEqual([38,38]);
    expect(await bar.getByRole("button").evaluateAll(buttons =>
      new Set(buttons.map(b => Math.round(b.getBoundingClientRect().top))).size)).toBe(1);
    expect(await bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.E2E_SHOTS) {
      await page.mouse.move(0,0);
      await page.screenshot({path:process.env.E2E_SHOTS + "/selection-all-" + width + ".png",animations:"disabled"});
    }
    await clear.click();
    await expect(bar).toHaveCount(0);
    await first.check();
    await page.keyboard.press("Escape");
    await expect(first).not.toBeChecked();
    await expect(bar).toHaveCount(0);
    expect(await rect(card)).toEqual(before);

    await showDirectoryView(page, "Без операций");
    const unused = await rect(rows(page));
    const section = page.getByRole("region", {name:"Контрагенты без операций"});
    await expect(section.getByRole("columnheader")).toHaveText(["Контрагент", "Действия"]);
    await section.getByRole("checkbox", {name:"Выделить все доступные"}).check();
    await expect(bar).toContainText("Выбрано: 3");
    expect(await rect(rows(page))).toEqual(unused);
    await expect(bar.getByRole("button", {name:"Удалить", exact:true})).toBeEnabled();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    expect(await rect(rows(page))).toEqual(unused);

    await showDirectoryView(page, "Без привязки");
    const field = page.getByRole("button", {name:/^Контрагент для «Терминал 51»/});
    const bind = page.getByRole("region", {name:"Массовые действия"}).getByRole("button", {name:"Привязать",exact:true});
    await expect(bind).toHaveCount(0);
    const original = await rect(rows(page));

    await field.click();
    await page.getByRole("region", {name:"Выбор контрагента"}).getByText("Маяк").click();
    await expect(bind).toHaveCount(0);
    expect(await rect(rows(page))).toEqual(original);
    await page.getByLabel("Выбрать «Терминал 51»").check();
    await expect(bind).toHaveCount(0);
    await page.getByLabel("Выбрать «Терминал 72»").check();
    await expect(bind).toBeEnabled();
    expect(await rect(rows(page))).toEqual(original);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    if (width !== 1024) await shot(card, "assign-" + width);
    await bind.click();
    await dialog(page).getByRole("button", {name:"Из таблицы"}).click();
    await expect(dialog(page)).toContainText("Маяк");
    expect(await rect(rows(page))).toEqual(original);
    await dialog(page).getByRole("button", {name:"Отмена", exact:true}).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await rect(rows(page))).toEqual(original);
    expect(zen.pushStarts).toBe(0);
  });
}

test("объединить все пропускает группы без операций, в окне нельзя оставить только пустые записи", async ({page, zen}) => {
  await setup(page, zen);
  for (const name of ["Маяк","Книжная лавка","Аптека"]) {
    await page.getByLabel("Выбрать " + name, {exact:true}).first().check();
  }
  await page.getByRole("region", {name:"Массовые действия"}).getByText("Объединить").click();
  await dialog(page).getByLabel("Объединить «Маяк»").uncheck();
  await expect(dialog(page).getByRole("button", {name:"Объединить (2)"})).toBeDisabled();
  await dialog(page).getByText("Отмена").click();
  await showDirectoryView(page, "Дубли");
  const all = page.getByRole("button", {name:"Объединить все"});
  await all.click();
  await expect(dialog(page)).toContainText("Кофейня");
  await expect(dialog(page)).not.toContainText("Аптека");
  await dialog(page).getByRole("button", {name:"Отмена",exact:true}).click();
  await page.getByPlaceholder("Поиск по всем разделам…").fill("Аптека");
  await expect(page.getByRole("button", {name:"Объединить найденные"})).toBeDisabled();
  expect(zen.pushStarts).toBe(0);
});

test("предупреждение о дубле и выбор цели переноса не двигают окно и его кнопки", async ({page,zen}) => {
  await setup(page,zen);
  await page.locator("[data-sticky-toolbar]").getByText("Добавить").click();
  const box = dialog(page);
  const create = box.getByRole("button", {name:"Создать", exact:true});
  await box.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).then(() => undefined));
  const initial = await rect(create);
  await box.getByLabel("Название").fill("Маяк");
  await expect(create).toBeDisabled();
  expect(await rect(create)).toEqual(initial);
  await box.getByText("Отмена").click();
  const row = rows(page).locator(":scope > div > div").filter({hasText:"Маяк"});
  await row.getByRole("button", {name:/Перенести операции/}).click();
  const cancel = box.getByText("Отмена");
  await box.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).then(() => undefined));
  const start = await rect(cancel);
  const query = box.getByPlaceholder("Поиск по всему справочнику…");
  await query.fill("Новое кафе");
  await expect(box.getByText("Создать и перенести")).toBeEnabled();
  expect(await rect(cancel)).toEqual(start);
  await query.fill("Книжная лавка");
  await box.getByRole("region").getByText("Книжная лавка").click();
  expect(await rect(cancel)).toEqual(start);
  await cancel.click();
  expect(zen.pushStarts).toBe(0);
});

test("после привязки и сохранения подсказки верх таблицы не сдвигается", async ({page,zen}) => {
  await setup(page,zen);
  await showDirectoryView(page, "Без привязки");
  const field = page.getByRole("button", {name:/^Контрагент для «Терминал 72»/});
  await field.click();
  await page.getByRole("region", {name:"Выбор контрагента"}).getByText("Маяк").click();
  const first = page.getByRole("button", {name:/^Контрагент для «Терминал 51»/});
  const before = await rect(first);
  await page.getByRole("button", {name:"Привязать «Терминал 72» к «Маяк»"}).click();
  await dialog(page).getByRole("button", {name:"Привязать 1 операцию"}).click();
  await page.mouse.move(0,0);
  const toast = page.locator("[data-toast]");
  await expect(toast.getByRole("button", {name:"Отменить", exact:true})).toBeVisible();
  expect(await rect(first)).toEqual(before);
  const save = toast.getByRole("button", {name:"Запомнить"});
  await expect(save).toBeVisible();
  await expect(rows(page)).toHaveAttribute("data-directory-rows", "1");
  expect(await rect(first)).toEqual(before);
  await shot(toast, "remember");
  await save.click();
  await expect(page.getByText("Сохранённые соответствия", {exact:true})).toBeVisible();
  expect(await rect(first)).toEqual(before);
  expect(zen.pushStarts).toBe(0);
});

test("кнопка сохранения соответствия не перекрывает массовые действия и не сдвигает очередь", async ({page,zen}) => {
  await setup(page,zen);
  await page.goto("/settings?tab=interface");
  await page.getByRole("slider", {name:"Таймер отмены"}).press("Home");
  await page.goto(path);
  await showDirectoryView(page, "Без привязки");
  await page.getByRole("button", {name:/^Контрагент для «Терминал 51»/}).click();
  await page.getByRole("region", {name:"Выбор контрагента"}).getByText("Маяк").click();
  await page.getByRole("button", {name:"Привязать «Терминал 51» к «Маяк»"}).click();
  await dialog(page).getByRole("button", {name:"Привязать 1 операцию"}).click();
  const toast = page.locator("[data-toast]");
  await expect(toast.getByRole("button", {name:"Запомнить"})).toBeVisible();
  await showDirectoryView(page, "Ожидают отправки");
  await page.getByLabel("Выбрать Маяк", {exact:true}).check();
  const bar = page.getByRole("region", {name:"Массовые действия"});
  await expect(bar).toBeVisible();
  const notice = await toast.boundingBox();
  expect(notice!.y + notice!.height).toBeLessThan((await bar.boundingBox())!.y);
  const pending = page.getByRole("region", {name:"Группы изменений"});
  const before = await rect(rows(page));
  await pending.getByText("Запомнить").click();
  await expect(pending.getByText("Сохранено")).toBeDisabled();
  expect(await rect(rows(page))).toEqual(before);
  expect(zen.pushStarts).toBe(0);
});

for (const width of [1512, 768, 390, 320]) {
  test("единая шапка всех разделов справочника при ширине " + width, async ({page, zen}) => {
    await page.setViewportSize({width, height: 900});
    await setup(page, zen);
    const toolbar = page.locator("[data-sticky-toolbar]");
    const summary = page.locator("[data-directory-summary]");
    const card = page.locator(".card-tray").filter({has:summary});
    const layout = () => Promise.all([
      rect(toolbar.locator("input")), rect(viewButton(page)), rect(toolbar.getByText("Добавить")),
      rect(summary), rect(summary.getByRole("button",{name:/^Как/})),
    ]);
    const initial = await layout();
    const first = (await rect(rows(page)))[0];
    await viewButton(page).click();
    const menu = page.getByRole("menu",{name:"Что показать в справочнике"});
    await expect(menu.getByRole("group",{name:"Справочник"}).getByRole("menuitemradio")).toHaveCount(6);
    const checks = menu.getByRole("group",{name:"Проверка данных"});
    await expect(checks.getByRole("menuitemradio",{name:/Без привязки.*2 получателя/})).toBeVisible();
    await expect(checks.getByRole("menuitemradio",{name:/Дубли.*2 группы/})).toBeVisible();
    await shot(menu.locator(".."), "views-menu-" + width);
    await page.keyboard.press("Escape");
    for (const [view, name] of [
      ["Без привязки","orphans"],["Дубли","duplicates"],["Без операций","unused"],
      ["С одной операцией","once"],["Более года без операций","stale"],
      ["Недавно добавленные","recent"],["Ожидают отправки","pending"],["Все контрагенты","all"],
    ]) {
      await showDirectoryView(page,view);
      await expect(viewButton(page)).toContainText(view);
      expect(await layout(), view).toEqual(initial);
      if (await rows(page).count()) expect((await rect(rows(page)))[0], view).toBe(first);
      expect(await horizontalOverflow(page), view).toBeLessThanOrEqual(1);
      await page.mouse.move(0,0);
      if (width === 1512 || width === 320) await shot(card, "views-"+name+"-"+width);
      if (width === 1512 && name === "duplicates" && process.env.E2E_SHOTS) {
        await page.screenshot({path:process.env.E2E_SHOTS+"/duplicates-screen.png",animations:"disabled"});
      }
      if (width === 1512 && name === "all" && process.env.E2E_SHOTS) {
        await page.screenshot({path:process.env.E2E_SHOTS+"/views-screen.png",animations:"disabled"});
      }
    }
    await toolbar.locator("input").fill("Маяк");
    await expect(summary).toContainText("1 контрагент · 1 операция");
    expect(zen.pushStarts).toBe(0);
  });
}
