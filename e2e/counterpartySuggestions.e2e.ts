import { test, expect, connectZen, horizontalOverflow, setPushMode, type FakeZen } from "./harness";
import type { Page } from "@playwright/test";
import { showDirectoryView } from "./directoryViews";

const path = "/settings?tab=operations&dictionary=counterparties";
const list = (page: Page) => page.locator("[data-directory-rows] > div > div");
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS) await page.locator(".card-tray").filter({has:page.locator("[data-directory-rows]")})
    .screenshot({path: process.env.E2E_SHOTS + "/" + name + ".png", animations:"disabled"});
};
async function setup(page: Page, zen: FakeZen) {
  zen.patchFull = diff => {
    const t = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const titles = ["Пятёрочка","ВкусВилл","Ozon","Кафе у парка","Маяк","Книжная лавка"];
    const linked = [0,1,1,2,3,3,3,4,0,1,0,0].map((n,i) => ({
      ...t, id: "linked-" + i, merchant: "m" + n, payee: titles[n],
      tag: [["tag-food","tag-food","tag-home","tag-cafe","tag-transport"][n]],
      date: "2026-10-" + String(i+1).padStart(2,"0"),
    }));
    const free = ["PYATEROCHKA 1543","VKUSVILL 3879","YM*OZON","Булочная №2","Терминал 15","Терминал 15"];
    return {...diff,
      merchant: titles.map((title,i) => ({id:"m" + i, title, user:t.user, changed:t.changed})),
      transaction: [...linked, ...free.map((payee,i) => ({
        ...t, id:"free-" + i, payee, originalPayee:payee, merchant:null,
        comment: i >= 4 ? "Завтрак в Кафе у парка" : "",
      }))],
    };
  };
  await page.setViewportSize({width:1320, height:920});
  await connectZen(page,path);
  await setPushMode(page,"manual");
  await expect(list(page)).toHaveCount(6);
}

test("постоянные столбцы справочника, сортировка и действия строки", async ({page,zen}) => {
  await setup(page,zen);
  await expect(list(page).filter({hasText:"ВкусВилл"})).toContainText("Продукты");
  await page.setViewportSize({width:1512, height:920});
  const row = list(page).filter({hasText:"Маяк"});
  await expect(row.getByRole("button",{name:"Действия с «Маяк»"})).toBeHidden();
  const transfer = "Перенести операции на другого контрагента";
  const empty = list(page).filter({hasText:"Книжная лавка"});
  const emptyTransfer = empty.getByRole("button",{name:transfer});
  await expect(emptyTransfer).toBeVisible();
  await expect(emptyTransfer).toBeDisabled();
  await expect(emptyTransfer).toHaveAttribute("title","Нет операций для переноса");
  await expect(empty.getByRole("button",{name:"Переименовать контрагента"})).toBeEnabled();
  await expect(empty.getByRole("button",{name:"Удалить контрагента"})).toBeEnabled();
  await expect(row.getByRole("button",{name:transfer})).toBeEnabled();
  await expect(row.getByRole("button",{name:"Удалить контрагента"})).toBeEnabled();
  await shot(page,"cp-table-new");
  await row.getByRole("button",{name:transfer}).click();
  await expect(page.getByRole("dialog")).toContainText("Перенос операций");
  await page.keyboard.press("Escape");
  const sort = (name:string) => page.getByRole("button",{name,exact:true}).click();
  await sort("Последняя операция");
  await expect(list(page).first()).toContainText("Пятёрочка");
  await sort("Последняя операция");
  await expect(list(page).first()).toContainText("Ozon");
  await expect(list(page).last()).toContainText("Книжная лавка");
  await sort("Основная категория");
  await expect(list(page).first()).toContainText("Дом");
  await sort("Операций");
  await expect(list(page).first()).toContainText("Пятёрочка");
  await expect(page.getByRole("button",{name:"Настроить столбцы"})).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem("counterpartyColumns:default", JSON.stringify(["category","last","count"])));
  await page.reload();
  await expect(list(page)).toHaveCount(6);
  for (const name of ["Основная категория", "Последняя операция", "Операций"]) {
    await expect(page.getByRole("button",{name,exact:true})).toBeVisible();
  }
  await expect(list(page).filter({hasText:"ВкусВилл"})).toContainText("Продукты");
  await row.getByRole("button",{name:"Переименовать контрагента"}).click();
  await expect(page.getByRole("dialog").locator("input").first()).toHaveValue("Маяк");
  await page.keyboard.press("Escape");
  await page.setViewportSize({width:390,height:780});
  await expect(row.getByRole("button",{name:"Переименовать контрагента"})).toBeHidden();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  await sort("Действия с «Книжная лавка»");
  await expect(page.getByRole("menuitem",{name:"Удалить контрагента"})).toBeVisible();
  await expect(page.getByRole("menuitem",{name:transfer})).toHaveCount(0);
  await page.keyboard.press("Escape");
  await sort("Действия с «Маяк»");
  await expect(page.getByRole("menuitem",{name:transfer})).toBeEnabled();
  await page.getByRole("menuitem",{name:"Переименовать контрагента",exact:true}).click();
  await expect(page.getByRole("dialog").locator("input").first()).toHaveValue("Маяк");
  expect(zen.pushStarts).toBe(0);
});

test("до подтверждения видно имя нового контрагента из выписки и можно выбрать существующего", async ({page,zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,
      merchant: [{id:"m1", title:"Маяк", user:sample.user, changed:sample.changed}],
      transaction: ["RC-Today", "Sela"].map((payee,i) => ({
        ...sample, id:"free-" + i, payee, originalPayee:payee, merchant:null, comment:"",
      })),
    };
  };
  await connectZen(page,path);
  await showDirectoryView(page,"Без привязки");
  const row = list(page).filter({hasText:"RC-Today"});
  const field = row.getByRole("button",{name:/Контрагент для/});
  await expect(field).toContainText("RC-Today");
  await expect(field).toContainText("Создадим по имени получателя");
  const create = row.getByRole("button",{name:/Создать контрагента «RC-Today»/});
  await expect(create).toHaveText("Создать");
  await shot(page,"statement-preview");
  await create.click();
  const confirm = page.getByRole("dialog");
  await expect(confirm.getByRole("definition")).toHaveText(["RC-Today", "1 операция", "RC-Today", "Создадим"]);
  await confirm.getByRole("button",{name:"Отмена"}).click();
  await field.click();
  await page.getByRole("region",{name:"Выбор контрагента"}).getByText("Маяк").click();
  await expect(field).toContainText("Маяк");
  await expect(create).toHaveCount(0);
  await expect(row.getByRole("button",{name:"Привязать «RC-Today» к «Маяк»"})).toHaveText("Привязать");
  await field.click();
  await page.getByText("Снять выбор",{exact:true}).click();
  await expect(create).toBeEnabled();
  expect(zen.pushStarts).toBe(0);
});

test("совпадения в справочнике не предлагают создать дубль даже после снятия выбора", async ({page,zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,
      merchant: ["Маяк","Кафе","Кафе"].map((title,i) => ({id:"m" + i, title, user:sample.user, changed:sample.changed})),
      transaction: ["МАЯК","Кафе"].map((payee,i) => ({
        ...sample, id:"free-" + i, payee, originalPayee:payee, merchant:null, comment:"",
      })),
    };
  };
  await connectZen(page,path);
  await showDirectoryView(page,"Без привязки");
  await page.getByRole("button",{name:"Контрагент для «МАЯК» — Маяк"}).click();
  await page.getByText("Снять выбор",{exact:true}).click();
  await expect(list(page).filter({hasText:"МАЯК"})).toContainText("Есть в справочнике");
  await expect(list(page).filter({hasText:"Кафе"})).toContainText("Несколько совпадений");
  await expect(list(page).filter({hasText:"Кафе"}).getByRole("button",{name:/В справочнике несколько совпадений/})).toBeDisabled();
  await expect(list(page).getByText("Создать",{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"Привязать «МАЯК» к «Маяк»"}).click();
  await expect(page.getByRole("dialog").getByRole("definition")).toHaveText(["МАЯК", "1 операция", "Маяк", "Есть в справочнике"]);
  expect(zen.pushStarts).toBe(0);
});

test("подсказки, замена вручную и создание недостающего контрагента в одной отправке", async ({page,zen}) => {
  await setup(page,zen);
  await showDirectoryView(page,"Без привязки");
  await expect(list(page)).toHaveCount(5);
  await expect(list(page).filter({hasText:"Терминал 15"})).toContainText("Повторяется в комментариях");
  await expect(list(page).filter({hasText:"Булочная"})).toContainText("Создадим по имени получателя");
  await shot(page,"cp-payees");
  const search = page.getByPlaceholder("Поиск по всем разделам…");
  await search.fill("Завтрак");
  await expect(list(page)).toHaveCount(0);
  await search.fill("Терминал");
  await expect(list(page)).toHaveCount(1);
  await expect(list(page)).toContainText("Терминал 15");
  await search.clear();
  const edit = page.getByRole("button",{name:"Контрагент для «YM*OZON» — Ozon"});
  await edit.click();
  await page.getByPlaceholder("Поиск по справочнику…").fill("mayak");
  await page.getByRole("region",{name:"Выбор контрагента"}).getByText("Маяк").click();
  await expect(list(page).filter({hasText:"YM*OZON"})).toContainText("Ваш выбор");
  for (const title of ["Булочная №2","YM*OZON","VKUSVILL 3879"]) {
    await page.getByLabel("Выбрать «" + title + "»",{exact:true}).click();
    if (title === "Булочная №2") await expect(page.getByRole("region",{name:"Массовые действия"})).toHaveCount(0);
  }
  await page.getByRole("region",{name:"Массовые действия"}).getByRole("button",{name:"Привязать",exact:true}).click();
  const confirm = page.getByRole("dialog");
  await expect(confirm.getByRole("button",{name:"К одному"})).toHaveAttribute("aria-pressed","true");
  await expect(confirm.getByRole("group",{name:"Способ привязки"}).getByRole("button")).toHaveText(["К одному", "Из таблицы"]);
  await confirm.getByRole("button",{name:"Из таблицы"}).click();
  await expect(confirm.getByRole("button",{name:"Привязать 3 операции"})).toBeEnabled();
  await expect(confirm.getByRole("row").filter({hasText:"YM*OZON"})).toContainText("Маяк");
  await expect(confirm.getByRole("row").filter({hasText:"Булочная №2"})).toContainText("Создадим");
  await expect(confirm.getByRole("row").filter({hasText:"VKUSVILL 3879"})).toContainText("ВкусВилл");
  if (process.env.E2E_SHOTS) await confirm.screenshot({path: process.env.E2E_SHOTS + "/bulk-existing.png", animations:"disabled"});
  await confirm.getByRole("button",{name:"Привязать 3 операции"}).click();
  await page.mouse.move(0,0);
  await expect(list(page)).toHaveCount(2,{timeout:10000});
  expect(zen.pushStarts).toBe(0);
  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await confirm.getByRole("button",{name:"Отправить",exact:true}).click();
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toHaveLength(3);
  const created = zen.pushes.flatMap(p => p.merchant ?? []);
  expect(created.map(m => m.title)).toEqual(["Булочная №2"]);
  expect(zen.pushes.flatMap(p => p.transaction ?? []).sort((a,b) => a.id.localeCompare(b.id))).toMatchObject([
    {id:"free-1",merchant:"m1",payee:"VKUSVILL 3879"},
    {id:"free-2",merchant:"m4",payee:"YM*OZON"},
    {id:"free-3",merchant:created[0].id,payee:"Булочная №2"},
  ]);
});

test("выбор контрагента работает в соседней строке, пока первая привязка ждёт синхронизации", async ({page,zen}) => {
  await setup(page,zen);
  await showDirectoryView(page,"Без привязки");
  await page.getByRole("button",{name:"Привязать «PYATEROCHKA 1543» к «Пятёрочка»"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Привязать 1 операцию"}).click();
  const timer = page.locator("[data-toast]").getByRole("timer");
  await expect(timer).toBeVisible();
  const pulls = zen.pullStarts;
  zen.pullDelays.push(10000);
  await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
  await expect.poll(() => zen.pullStarts).toBeGreaterThan(pulls);
  await expect(timer).toHaveCount(0);
  const picker = page.getByRole("button",{name:"Контрагент для «Булочная №2» — Булочная №2"});
  await expect(picker).toBeEnabled({timeout: 1000});
  await expect(page.getByRole("button",{name:"Отменить привязку"})).toBeVisible();
  await picker.click();
  const menu = page.getByRole("region",{name:"Выбор контрагента"});
  if (process.env.E2E_SHOTS) {
    await expect(menu).toBeVisible();
    await page.screenshot({path: process.env.E2E_SHOTS + "/picker-wait.png", animations:"disabled"});
  }
  await menu.getByRole("button",{name:/Книжная лавка/}).click();
  const chosen = page.getByRole("button",{name:"Контрагент для «Булочная №2» — Книжная лавка"});
  await expect(chosen).toBeVisible();
  await page.getByLabel("Выбрать «Булочная №2»", {exact:true}).check();
  await expect(list(page)).toHaveCount(4);
  await expect(chosen).toBeEnabled();
  await expect(page.getByLabel("Выбрать «Булочная №2»", {exact:true})).toBeChecked();
  await chosen.click();
  await expect(menu).toBeVisible();
  expect(zen.pushStarts).toBe(0);
});

test("прерванная привязка не применяется после синхронизации и не мешает следующей", async ({page,zen}) => {
  await setup(page,zen);
  await showDirectoryView(page,"Без привязки");
  await page.getByRole("button",{name:"Привязать «PYATEROCHKA 1543» к «Пятёрочка»"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Привязать 1 операцию"}).click();
  zen.pullDelays.push(8000);
  await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
  await page.getByRole("button",{name:"Отменить привязку"}).click();
  await expect(page.getByRole("button",{name:/Контрагент для «PYATEROCHKA 1543»/})).toBeEnabled();
  await page.getByRole("button",{name:"Привязать «YM*OZON» к «Ozon»"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Привязать 1 операцию"}).click();
  await page.mouse.move(0,0);
  await expect(list(page)).toHaveCount(4);
  await expect(list(page).filter({hasText:"PYATEROCHKA 1543"})).toHaveCount(1);
  await expect(list(page).filter({hasText:"YM*OZON"})).toHaveCount(0);
  expect(zen.pushStarts).toBe(0);
});

test("открытый выбор следует за строкой, если привязка выше завершилась", async ({page,zen}) => {
  await setup(page,zen);
  await showDirectoryView(page,"Без привязки");
  await page.getByRole("button",{name:"Привязать «Терминал 15» к «Кафе у парка»"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Привязать 2 операции"}).click();
  const picker = page.getByRole("button",{name:"Контрагент для «Булочная №2» — Булочная №2"});
  await picker.click();
  const input = page.getByPlaceholder("Поиск по справочнику…");
  await input.fill("Маяк");
  await expect(list(page)).toHaveCount(4);
  await expect(input).toHaveValue("Маяк");
  await expect.poll(async () => {
    const a = (await picker.boundingBox())!;
    const b = (await page.locator("[data-popover-surface]").filter({has:input}).boundingBox())!;
    return b.y - a.y - a.height;
  }).toBeCloseTo(4, 0);
  await page.getByRole("region",{name:"Выбор контрагента"}).getByRole("button",{name:/Маяк/}).click();
  await expect(page.getByRole("button",{name:"Контрагент для «Булочная №2» — Маяк"})).toBeVisible();
});

test("на узком экране можно отклонить подсказку и отменить одиночную привязку", async ({page,zen}) => {
  await setup(page,zen);
  await page.setViewportSize({width:390,height:780});
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  await showDirectoryView(page,"Без привязки");
  await expect(list(page)).toHaveCount(5);
  await shot(page,"cp-payees-mobile");
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.getByRole("button",{name:"Контрагент для «YM*OZON» — Ozon"}).click();
  await page.getByText("Снять выбор",{exact:true}).click();
  await expect(page.getByRole("button",{name:"Контрагент для «YM*OZON» — YM*OZON"})).toBeVisible();
  await expect(list(page).filter({hasText:"YM*OZON"}).getByText("Создадим с этим именем",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Привязать «PYATEROCHKA 1543» к «Пятёрочка»"}).click();
  await expect(page.getByRole("dialog").getByRole("definition")).toHaveText(["PYATEROCHKA 1543", "1 операция", "Пятёрочка", "Есть в справочнике"]);
  if (process.env.E2E_SHOTS) {
    await page.getByRole("dialog").screenshot({path: process.env.E2E_SHOTS + "/binding-mobile.png", animations:"disabled"});
  }
  await page.getByRole("dialog").getByRole("button",{name:"Привязать 1 операцию"}).click();
  await page.getByRole("button",{name:"Отменить",exact:true}).click();
  await expect(page.getByText("Отменено",{exact:true})).toBeVisible();
  await expect(list(page)).toHaveCount(5);
  expect(zen.pushStarts).toBe(0);
});

test("большой список привязок виден до конца, отмена не меняет ни одной операции", async ({page,zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const merchant = Array.from({length: 1000}, (_,i) => ({
      id: "store-" + i, title: "Точка " + String(i).padStart(4,"0"), user:sample.user, changed:sample.changed,
    }));
    return {...diff,merchant, transaction:merchant.map(m => ({...sample,id:"tx-" + m.id, merchant:null,payee:m.title}))};
  };
  await page.setViewportSize({width:1280,height:650});
  await connectZen(page,path);
  await setPushMode(page,"auto");
  await showDirectoryView(page,"Без привязки");
  await page.getByLabel("Выделить все", {exact:true}).check();
  await page.getByRole("region",{name:"Массовые действия"}).getByRole("button",{name:"Привязать",exact:true}).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button",{name:"Из таблицы"}).click();
  await expect(dialog.getByRole("row").filter({hasText:"Точка 0999"}).getByRole("cell").nth(2)).toContainText("Есть в справочнике");
  const message = dialog.getByRole("region",{name:"Изменения"});
  expect(await message.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await message.evaluate(el => {el.scrollTop = el.scrollHeight;});
  await expect(dialog.getByRole("button",{name:/Привязать 1\s000 операций/})).toBeInViewport({ratio:1});
  await dialog.getByRole("button",{name:"Отмена"}).click();
  await expect(page.locator("[data-directory-rows]")).toHaveAttribute("data-directory-rows","1000");
  expect(zen.pushStarts).toBe(0);
});

test("список контрагентов привязан к полю и помещается на экране", async ({page, zen}) => {
  await setup(page,zen);
  await showDirectoryView(page,"Без привязки");
  const picker = page.getByRole("button", {name:/Контрагент для/});
  const menu = page.locator("[data-popover-surface]").filter({has:page.getByRole("region",{name:"Выбор контрагента"})});
  for (const [width, height] of [[1512, 800], [1120, 620], [390, 740]]) {
    await page.setViewportSize({width,height});
    const trigger = width === 1120 ? picker.last() : picker.first();
    await trigger.click();
    await expect(menu.getByPlaceholder("Поиск по справочнику…")).toBeFocused();
    await expect(menu.getByText("Указать другое название")).toHaveCount(0);
    await menu.evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)));
    const a = (await trigger.boundingBox())!;
    const b = (await menu.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(7);
    expect(b.x + b.width).toBeLessThanOrEqual(width - 7);
    expect(b.y).toBeGreaterThanOrEqual(7);
    expect(b.y + b.height).toBeLessThanOrEqual(height - 7);
    if (width === 1512) {
      expect(b.x).toBeCloseTo(a.x, 0);
      expect(b.width).toBeCloseTo(a.width, 0);
      expect(b.y).toBeCloseTo(a.y + a.height + 4, 0);
    }
    if (width === 1120) expect(b.y + b.height).toBeCloseTo(a.y - 4, 0);
    if (process.env.E2E_SHOTS) {
      const left = Math.max(0, Math.floor(b.x - 20));
      const top = Math.max(0, Math.floor(Math.min(a.y, b.y) - 25));
      await page.screenshot({path:process.env.E2E_SHOTS + "/picker-" + width + ".png", animations:"disabled",
        clip:{x:left,y:top,width:Math.min(width-left, b.width+40),height: Math.min(height-top,a.height+b.height+50)}});
    }
    await page.getByPlaceholder("Поиск по справочнику…").fill("нет такого контрагента");
    await expect(menu.getByRole("button",{name:"Создать «нет такого контрагента»"})).toBeInViewport({ratio:1});
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
});

test("создание из поиска в строке не дублирует запись и требует подтверждения", async ({page,zen}) => {
  await setup(page,zen);
  await showDirectoryView(page,"Без привязки");
  const row = list(page).filter({hasText:"Булочная №2"});
  const field = row.getByRole("button",{name:/Контрагент для/});
  await field.click();
  const search = page.getByPlaceholder("Поиск по справочнику…");
  const menu = page.locator("[data-popover-surface]").filter({has:search});
  const create = menu.getByRole("button",{name:/^Создать «/});
  for (const q of ["  ", "ПЯТЕРОЧКА", "  Кафе  у парка  "]) {
    await search.fill(q);
    await expect(create).toHaveCount(0);
  }
  await search.fill(" Яндекс Плюс ");
  await expect(create).toHaveText("Создать «Яндекс Плюс»");
  if (process.env.E2E_SHOTS) await menu.screenshot({path:process.env.E2E_SHOTS+"/search-create.png",animations:"disabled"});
  await create.click();
  await expect(field).toContainText("Яндекс Плюс");
  await expect(field).toContainText("Создадим");
  await row.getByRole("button",{name:/Создать контрагента «Яндекс Плюс»/}).click();
  const box = page.getByRole("dialog");
  await expect(box.getByRole("definition")).toHaveText(["Булочная №2", "1 операция", "Яндекс Плюс", "Создадим"]);
  await box.getByRole("button",{name:"Отмена"}).click();
  for (const name of ["Булочная №2","YM*OZON"]) await page.getByLabel("Выбрать «"+name+"»",{exact:true}).check();
  await page.getByRole("region",{name:"Массовые действия"}).getByRole("button",{name:"Привязать",exact:true}).click();
  await box.getByRole("button",{name:"Из таблицы"}).click();
  const previewField = box.getByRole("button",{name:"Контрагент для «Булочная №2»"});
  await expect(previewField).toContainText("Яндекс Плюс");
  await expect(previewField).toContainText("Создадим");
  await box.getByRole("button",{name:"Отмена"}).click();
  await expect(box).toHaveCount(0);
  await page.keyboard.press("Escape");
  await field.click();
  await page.getByText("Снять выбор",{exact:true}).click();
  await expect(row.getByRole("button",{name:/Создать контрагента «Булочная №2»/})).toBeVisible();
  expect(zen.pushStarts).toBe(0);
});

test("замена и создание прямо в предпросмотре, отмена и повторная привязка без дублей", async ({page,zen}) => {
  await setup(page,zen);
  await setPushMode(page,"auto");
  await showDirectoryView(page,"Без привязки");
  const titles = ["YM*OZON","VKUSVILL 3879","Булочная №2"];
  for (const name of titles) await page.getByLabel("Выбрать «"+name+"»",{exact:true}).check();
  const box = page.getByRole("dialog");
  const table = box.getByRole("button",{name:"Из таблицы"});
  const field = (i:number) => box.getByRole("button",{name:"Контрагент для «"+titles[i]+"»"});
  const search = page.getByPlaceholder("Поиск по справочнику…");
  const menu = page.locator("[data-popover-surface]").filter({has:search});
  const open = async () => {
    await page.getByRole("region",{name:"Массовые действия"}).getByRole("button",{name:"Привязать",exact:true}).click();
    await table.click();
  };
  const pickShop = async () => {
    await field(0).click();
    await search.fill("mayak");
    await menu.getByText("Маяк",{exact:true}).click();
    await expect(field(0)).toContainText("Маяк");
  };
  await open();
  await pickShop();
  await field(0).click();
  await menu.getByRole("button",{name:"Вернуть как в таблице"}).click();
  await expect(field(0)).toContainText("Ozon");
  await pickShop();
  await field(1).click();
  await search.fill("Яндекс Плюс");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(field(1)).toContainText("ВкусВилл");
  await box.getByRole("button",{name:"Отмена"}).click();
  await expect(list(page).filter({hasText:"YM*OZON"})).toContainText("Ozon");
  await open();
  await expect(field(0)).toContainText("Ozon");
  await pickShop();
  await field(1).click();
  await search.fill("Яндекс Плюс");
  await menu.getByRole("button",{name:"Создать «Яндекс Плюс»"}).click();
  await expect(field(1)).toContainText("Создадим");
  await field(2).click();
  await search.fill("  ЯНДЕКС  ПЛЮС ");
  await expect(menu.getByRole("button",{name:"Выбрать «Яндекс Плюс»"})).toBeVisible();
  await search.press("Enter");
  await box.getByRole("button",{name:"К одному"}).click();
  await table.click();
  await expect(field(0)).toContainText("Маяк");
  await expect(field(1)).toContainText("Яндекс Плюс");
  await expect(field(2)).toContainText("Яндекс Плюс");
  if (process.env.E2E_SHOTS) await box.screenshot({path:process.env.E2E_SHOTS+"/table-edit.png",animations:"disabled"});
  expect(zen.pushStarts).toBe(0);
  await box.getByRole("button",{name:"Привязать 3 операции"}).click();
  await page.mouse.move(0,0);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length, {timeout:15000}).toBe(3);
  const added = zen.pushes.flatMap(p => p.merchant ?? []);
  expect(added.map(m => m.title)).toEqual(["Яндекс Плюс"]);
  expect(zen.pushes.flatMap(p => p.transaction ?? []).sort((a,b) => a.id.localeCompare(b.id))).toMatchObject([
    {id:"free-1",merchant:added[0].id}, {id:"free-2",merchant:"m4"}, {id:"free-3",merchant:added[0].id},
  ]);
});
