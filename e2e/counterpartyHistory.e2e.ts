import { test, expect, connectZen, horizontalOverflow, setPushMode, readMeta, type FakeZen } from "./harness";
import type { Page } from "@playwright/test";
import { showDirectoryView, viewButton } from "./directoryViews";
import { REMINDERS } from "./fixtures/zenAccount";

const path = "/settings?tab=operations&dictionary=counterparties";
const list = (page:Page) => page.locator("[data-directory-rows] > div > div");
const dialog = (page:Page) => page.getByRole("dialog");
const group = (page:Page) => page.getByRole("region",{name:"Группы изменений"});
const check = (page:Page,title:string) => page.getByLabel("Выбрать " + title,{exact:true}).check();
const shot = async (page:Page,name:string,part = dialog(page)) => {
  if (process.env.E2E_SHOTS) await part.screenshot({path:process.env.E2E_SHOTS + "/" + name + ".png",animations:"disabled"});
};

async function setup(page:Page,zen:FakeZen, planned: string[] = []) {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const titles = ["ВкусВилл","VKUSVILL 3879","ВкусВилл 109","Аптека","Кофейня","Абонемент","Мастерская"];
    const pays = ["VKUSVILL MOSCOW","ВкусВилл №12","VKUSVILL CITY","VKUSVILL 3879","ВкусВилл 109","Фарма","Кофе","VKUSVILL 3879","Сервис 21"];
    return {...diff,merchant:titles.map((title,i) => ({id:"cp"+i,title,user:sample.user,changed:sample.changed})),
      reminder:[{...REMINDERS[0],merchant:"cp5"},...planned.map(merchant => ({...REMINDERS[0],id:"plan-"+merchant,merchant}))],
      transaction:pays.map((payee,i) => ({...sample,id:"tx"+i,payee,originalPayee:payee,comment:i===5?"Поездка в деревню":"",
        merchant:["cp0","cp0","cp0","cp1","cp2","cp3","cp4",null,null][i],
        date:i === 6 ? "2023-08-15" : "2026-09-0"+(i+1),outcome:100*(i+1)}))};
  };
  await page.setViewportSize({width:1320,height:940});
  await connectZen(page,path);
  await setPushMode(page,"manual");
  await expect(list(page)).toHaveCount(7);
  await page.evaluate(async () => {
    type Rules = { useCategoryRulesStore: {getState:() => {add:(r:unknown) => Promise<string>}}};
    const load = (window as unknown as {__store:(s:string) => Promise<Rules>}).__store;
    const {useCategoryRulesStore} = await load("useCategoryRulesStore");
    await useCategoryRulesStore.getState().add({enabled:false,field:"payee",op:"equals",value:"VKUSVILL 3879",caseInsensitive:true,category:"Продукты"});
  });
}

async function newName(page:Page) {
  await page.getByRole("button",{name:"Добавить",exact:true}).click();
  await dialog(page).getByLabel("Название").fill("Книжный клуб");
  await dialog(page).getByRole("button",{name:"Создать"}).click();
  await expect(dialog(page)).toHaveCount(0);
}

test("поиск Яндекса учитывает названия и выписку, раскладку и транслитерацию", async ({page,zen}) => {
  const titles = ["Авито","Пекарня","Яндекс","Яндекс 360","Самокаты — Яндекс Go","Yandex Market"];
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,
      merchant: titles.map((title,i) => ({id:"cp"+i,title,user:sample.user,changed:sample.changed})),
      transaction: titles.map((title,i) => ({...sample,id:"tx"+i,merchant:"cp"+i,
        payee:i===1?"Яндекс Еда":title,originalPayee:i===1?"Яндекс Еда":title,
        comment:i===0?"Доставка через Яндекс":""})),
    };
  };
  await connectZen(page,path);
  const search = page.getByPlaceholder("Поиск по всем разделам…");
  await expect(list(page)).toHaveCount(titles.length);
  for (const q of ["Яндекс"," YANDEX "]) {
    await search.fill(q);
    await expect(list(page)).toHaveCount(5);
    await expect(list(page).filter({hasText:"Пекарня"})).toContainText("В выписке · Яндекс Еда");
    for (const title of titles.slice(2)) await expect(list(page).getByTitle("Открыть карточку «"+title+"»")).toBeVisible();
    if (q === "Яндекс") await shot(page,"directory-yandex",page.locator(".card-tray").filter({has:search}));
  }
  await search.fill("zyltrc");
  await expect(list(page).getByText("Яндекс 360",{exact:true})).toBeVisible();
  await search.fill("нфтвуч");
  await expect(list(page).getByText("Yandex Market",{exact:true})).toBeVisible();
  await search.clear();
  await expect(list(page)).toHaveCount(titles.length);
});

test("карточка, все фильтры, поиск по названию и выписке без комментариев",async ({page,zen}) => {
  await setup(page,zen,["cp1"]);
  const search = page.getByPlaceholder("Поиск по всем разделам…");
  await search.fill("деревню");
  await expect(list(page)).toHaveCount(0);
  for (const q of ["VKUSVILL CITY","Фарма"]) {
    await search.fill(q);
    await expect(list(page)).toHaveCount(1);
    await expect(list(page)).toContainText("В выписке · " + q);
  }
  await search.fill("kofeynya");
  await expect(list(page)).toHaveCount(1);
  await expect(list(page)).toContainText("Кофейня");
  await search.clear();
  await list(page).getByText("ВкусВилл",{exact:true}).click();
  await expect(dialog(page)).toContainText("VKUSVILL MOSCOW");
  await expect(dialog(page)).toContainText("600");
  await shot(page,"dir-card");
  await dialog(page).getByText("VKUSVILL 3879",{exact:true}).click();
  await expect(dialog(page)).toContainText("Связан с планом");
  await expect(dialog(page)).toContainText("Выключено");
  await page.setViewportSize({width:390,height:780});
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  await dialog(page).getByRole("button",{name:"Показать операции"}).click();
  await expect(page.getByRole("complementary")).toContainText("VKUSVILL 3879");
  await page.getByRole("complementary").getByRole("button",{name:"Закрыть (Esc)"}).click();
  await page.setViewportSize({width:1320,height:940});
  await newName(page);
  await viewButton(page).click();
  await shot(page,"dir-filter",page.getByRole("menu",{name:"Что показать в справочнике"}));
  await page.keyboard.press("Escape");
  for (const [view,n,first] of [
    ["С одной операцией",4,"Кофейня"],["Более года без операций",1,"Кофейня"],
    ["Недавно добавленные",1,"Книжный клуб"],["Ожидают отправки",1,"Книжный клуб"],
    ["Без операций",3,"Мастерская"],
  ] as const) {
    await showDirectoryView(page,view);
    await expect(list(page)).toHaveCount(n);
    await expect(list(page).filter({hasText:first})).toHaveCount(1);
  }
  expect(zen.pushStarts).toBe(0);
});

test("плашка выделения во всех списках контрагентов закрывается крестиком и по Esc", async ({page,zen}) => {
  await setup(page,zen);
  await newName(page);
  const bar = page.getByRole("region", {name:"Массовые действия"});
  const clear = bar.getByRole("button", {name:"Снять выделение"});
  for (const [view,title] of [
    ["Все контрагенты","Кофейня"], ["С одной операцией","Кофейня"],
    ["Более года без операций","Кофейня"], ["Недавно добавленные","Книжный клуб"],
    ["Ожидают отправки","Книжный клуб"], ["Без операций","Мастерская"],
  ]) {
    if (view !== "Все контрагенты") await showDirectoryView(page,view);
    await check(page,title);
    await expect(bar).toContainText("Выбрано: 1");
    await expect(clear).toHaveAttribute("title","Снять выделение (Esc)");
    await expect(clear).toHaveText("");
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    await check(page,title);
    await clear.click();
    await expect(page.getByLabel("Выбрать " + title, {exact:true})).not.toBeChecked();
  }
  expect(zen.pushStarts).toBe(0);
});

for (const view of ["Недавно добавленные", "Ожидают отправки"]) {
  test(view + " — удаление пустых контрагентов без окна", async ({page,zen}) => {
    await setup(page,zen);
    await newName(page);
    const pending = view === "Ожидают отправки";
    if (pending) {
      await list(page).filter({hasText:"Мастерская"}).getByRole("button", {name:"Переименовать контрагента"}).click();
      await dialog(page).getByLabel("Название").fill("Мастерская часов");
      await dialog(page).getByText("Сохранить", {exact:true}).click();
      await expect(dialog(page)).toHaveCount(0);
    }
    await showDirectoryView(page,view);
    if (pending) {
      await check(page,"Мастерская часов");
      await check(page,"Книжный клуб");
      await page.getByRole("region", {name:"Массовые действия"}).getByRole("button", {name:"Удалить"}).click();
    } else {
      await list(page).filter({hasText:"Книжный клуб"}).getByRole("button", {name:"Удалить контрагента"}).click();
    }
    await page.mouse.move(0,0);
    const undo = page.getByRole("button", {name:"Отменить", exact:true});
    await expect(undo).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    if (process.env.E2E_SHOTS) {
      const file = pending ? "pending-delete-empty" : "recent-delete-empty";
      await page.screenshot({path:process.env.E2E_SHOTS + "/" + file + ".png", animations:"disabled"});
    }
    if (pending) {
      await expect(list(page).filter({hasText:"Книжный клуб"})).toHaveCount(0, {timeout:11000});
      expect(await readMeta(page,"counterpartyEdits")).toMatchObject({created:[],deleted:["cp6"],renames:{}});
    } else {
      await undo.click();
      await expect(page.getByLabel("Выбрать Книжный клуб", {exact:true})).toBeEnabled();
    }
    expect(zen.pushStarts).toBe(0);
  });
}

async function cancelGroup(page:Page) {
  const buttons = group(page).getByRole("button",{name:"Отменить группу"});
  await expect(buttons.first()).toBeVisible();
  const before = await buttons.count();
  await buttons.first().click();
  await dialog(page).getByRole("button",{name:"Отменить группу"}).click();
  await expect(buttons).toHaveCount(before - 1);
}

test("проверка удаления показывает выбранные записи, правило без сообщений об отправке", async ({page,zen}) => {
  await setup(page,zen);
  await check(page,"VKUSVILL 3879");
  await check(page,"ВкусВилл 109");
  await page.getByRole("region",{name:"Массовые действия"}).getByText("Удалить").click();
  const box = dialog(page);
  await box.getByLabel("Удалить без переноса операций").check();
  await box.getByRole("button",{name:"Удалить",exact:true}).click();
  const preview = page.getByRole("dialog",{name:"Проверка перед удалением"});
  await expect(preview.getByRole("table").getByRole("row")).toHaveCount(3);
  await expect(preview).toContainText("Связанных правил: 1");
  await expect(preview).not.toContainText(/На отмену|быстрая отмена|таймер|отправ|в очереди/i);
  await expect(preview.getByRole("button",{name:"Удалить",exact:true})).toBeEnabled();
  await shot(page,"delete-planned",preview);
  await preview.getByRole("button",{name:"Отмена"}).click();
  await expect(box.getByLabel("Удалить без переноса операций")).toBeChecked();
  await box.getByRole("button",{name:"Отмена"}).click();
  expect((await readMeta<{deleted:string[]}>(page, "counterpartyEdits"))?.deleted ?? []).toEqual([]);
  expect(zen.pushStarts).toBe(0);
});

test("предпросмотр с правилом, запоминание, откат группы после перезагрузки сохраняет другие правки",async ({page,zen}) => {
  await setup(page,zen);
  await newName(page);
  await check(page,"VKUSVILL 3879");
  await check(page,"ВкусВилл 109");
  await page.getByRole("region",{name:"Массовые действия"}).getByText("Перенести операции").click();
  await dialog(page).getByRole("region").getByText("ВкусВилл",{exact:true}).click();
  await dialog(page).getByText("Перенести и объединить").click();
  const preview = dialog(page).filter({hasText:"Проверка объединения"});
  await expect(preview).toContainText("Связанных правил: 1");
  await expect(preview.getByText("ВкусВилл", {exact:true})).toBeVisible();
  await expect(preview.getByRole("row", {name:/VKUSVILL 3879/})).toContainText("1 операция");
  await shot(page,"dir-preview",preview);
  await preview.getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0,0);
  await page.getByRole("button",{name:"Запомнить",exact:true}).click({timeout:12000});
  await expect(page.getByText(/^Соответствия сохранены только в этом профиле/)).toBeVisible();
  await page.reload();
  await showDirectoryView(page,"Без привязки");
  await expect(list(page).filter({hasText:"VKUSVILL 3879"})).toContainText("Сохранённое соответствие");
  await showDirectoryView(page,"Ожидают отправки");
  await expect(group(page).getByRole("button", {name:"Отменить создание"})).toBeVisible();
  await shot(page,"dir-pending",group(page));
  await cancelGroup(page);
  const queue = await readMeta<{merges:Record<string,string>;created:{title:string}[]}>(page,"counterpartyEdits");
  expect(queue?.merges).toEqual({});
  expect(queue?.created.map(r => r.title)).toEqual(["Книжный клуб"]);
  await group(page).getByRole("button", {name:"Отменить создание"}).click();
  await dialog(page).getByRole("button", {name:"Отменить создание"}).click();
  await expect(group(page)).toHaveCount(0);
  await expect(page.getByText("Нет изменений для отправки.",{exact:true})).toBeVisible();
  await showDirectoryView(page,"Без привязки");
  await expect(page.getByText("Сохранённое соответствие")).toHaveCount(0);
  expect(zen.pushStarts).toBe(0);
});

test("ручная привязка, сохранение выбора, отмена группы до отправки",async ({page,zen}) => {
  await setup(page,zen);
  await showDirectoryView(page,"Без привязки");
  await page.getByRole("button",{name:"Контрагент для «Сервис 21» — Сервис 21"}).click();
  await page.getByRole("region",{name:"Выбор контрагента"}).getByText("Кофейня").click();
  await page.getByRole("button",{name:"Привязать «Сервис 21» к «Кофейня»"}).click();
  await dialog(page).getByRole("button",{name:"Привязать 1 операцию"}).click();
  await page.mouse.move(0,0);
  await page.getByRole("button",{name:"Запомнить",exact:true}).click({timeout:12000});
  const saved = page.getByText("Сохранённые соответствия", {exact:true});
  await saved.click();
  await expect(page.getByText("Сервис 21 → Кофейня")).toBeVisible();
  await shot(page, "dir-saved", page.locator("details").filter({has:saved}));
  await page.getByRole("button",{name:"Забыть Сервис 21"}).click();
  await expect(saved).toHaveCount(0);
  await showDirectoryView(page,"Ожидают отправки");
  const search = page.getByPlaceholder("Поиск по всем разделам…");
  await search.fill("Сервис 21");
  await expect(group(page)).toHaveCount(0);
  await search.fill("Кофейня");
  await expect(group(page)).toBeVisible();
  await search.clear();
  await cancelGroup(page);
  expect(await readMeta(page,"transactionEdits")).toEqual({});
  await showDirectoryView(page,"Без привязки");
  await expect(list(page)).toHaveCount(2);
  expect(zen.pushStarts).toBe(0);
});

for (const shared of [false, true]) {
  test("массовая привязка отменяется целиком до отправки — " + (shared ? "один новый контрагент" : "из таблицы"), async ({page,zen}) => {
    await setup(page,zen);
    await showDirectoryView(page,"Без привязки");
    await page.getByLabel("Выделить все", {exact:true}).check();
    await page.getByRole("region",{name:"Массовые действия"}).getByRole("button",{name:"Привязать",exact:true}).click();
    if (shared) {
      await dialog(page).getByRole("button",{name:"К одному"}).click();
      await dialog(page).getByRole("combobox").fill("Продуктовый магазин");
      await dialog(page).getByRole("button",{name:"Создать и привязать"}).click();
    } else {
      await dialog(page).getByRole("button",{name:"Из таблицы"}).click();
      await expect(dialog(page).getByText("Создадим", {exact:true})).toHaveCount(1);
      await expect(dialog(page).getByText("Есть в справочнике", {exact:true})).toHaveCount(1);
      await expect(dialog(page)).not.toContainText(/Новых контрагентов:|Уже есть в справочнике:/);
      await shot(page, "payee-table");
      await dialog(page).getByRole("button",{name:"Привязать 2 операции"}).click();
    }
    await page.mouse.move(0,0);
    await expect(page.getByText("Нет получателей без привязки.")).toBeVisible({timeout:12000});
    await showDirectoryView(page,"Ожидают отправки");
    await cancelGroup(page);
    expect(await readMeta(page,"transactionEdits")).toEqual({});
    expect(await readMeta(page,"counterpartyEdits")).toMatchObject({created:[]});
    await showDirectoryView(page,"Без привязки");
    await expect(list(page)).toHaveCount(2);
    expect(zen.pushStarts).toBe(0);
  });
}

test("после подтверждённой отправки справочник не предлагает отменить привязку", async ({page,zen}) => {
  await setup(page,zen);
  await setPushMode(page,"auto");
  await showDirectoryView(page,"Без привязки");
  await page.getByRole("button",{name:"Привязать «VKUSVILL 3879» к «VKUSVILL 3879»"}).click();
  await dialog(page).getByRole("button",{name:"Привязать 1 операцию"}).click();
  await page.mouse.move(0,0);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length,{timeout:16000}).toBe(1);
  await showDirectoryView(page,"Ожидают отправки");
  await expect(page.getByText("Нет изменений для отправки.",{exact:true})).toBeVisible();
  await expect(group(page).getByRole("button",{name:"Отменить группу"})).toHaveCount(0);
});
