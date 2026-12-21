import type { Page } from "@playwright/test";
import { test, expect, connectZen, horizontalOverflow, setPushMode, type FakeZen } from "./harness";
import { showDirectoryView, viewButton } from "./directoryViews";

const path = "/settings?tab=operations&dictionary=counterparties";
const results = (page: Page) => page.locator("[data-directory-rows] > div > div");
const search = (page: Page) => page.getByPlaceholder("Поиск по всем разделам…");

async function setup(page: Page, zen: FakeZen) {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const titles = ["Магнит", "МАГНИТ", "Магнит Аптека", "Магнит Косметик", "Булочная", "Яндекс Go", "Кафе"];
    const merchant = titles.map((title,i) => ({id:"m"+i,title,user:sample.user,changed:sample.changed}));
    const linked = [82,11,6,1,0,37,2].flatMap((n,i) => Array.from({length:n}, (_,j) => ({
      ...sample, id:"l"+i+"-"+j, merchant:"m"+i, payee:i===6?"Зерно":titles[i],
      originalPayee:i===5?"YANDEX GO":i===6?"TERMINAL 44":i===1?"PAY 501":titles[i], comment:"",
    })));
    const unlinked = ["Маяк 01","Маяк 02","Маяк 01","Магнит 0142","МАГНИТ 537","Такси"].map((payee,i) => ({
      ...sample, id:"u"+i, merchant:null, payee, originalPayee:i===0?"BANK 345":payee, comment:"",
    }));
    return {...diff,merchant,transaction:[...linked,...unlinked]};
  };
  await connectZen(page,path);
  await setPushMode(page,"manual");
  await expect(results(page)).toHaveCount(7);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function shot(page: Page, label: string) {
  expect(await horizontalOverflow(page),label).toBeLessThanOrEqual(1);
  if (!process.env.E2E_SHOTS) return;
  await page.mouse.move(0,0);
  const target = page.locator(".card-tray").filter({has:search(page)});
  const base = process.env.E2E_SHOTS + "/" + label + "-" + page.viewportSize()!.width;
  await target.screenshot({path:base+".png",animations:"disabled"});
  if (label === "matches") await page.screenshot({path:base+"-screen.png",animations:"disabled"});
}

for (const width of [1440,768,390,320]) {
  test("сквозной поиск, счётчики и переходы при ширине " + width, async ({page,zen}) => {
    await page.setViewportSize({width,height:900});
    await setup(page,zen);
    const input = search(page);
    const summary = page.locator("[data-directory-summary]");
    await input.fill("Магнит");
    await expect(results(page)).toHaveCount(4);
    await expect(results(page).locator("mark")).toHaveCount(4);
    await expect(summary).toContainText("4 контрагента · 100 операций");
    await expect(viewButton(page)).toHaveText(/Все контрагенты\s*4/);
    await expect(summary.getByRole("button",{name:/Без привязки.*2 получателя/})).toBeVisible();
    await shot(page,"matches");
    await viewButton(page).click();
    await expect(page.getByRole("menuitemradio",{name:/С одной операцией.*1/})).toBeVisible();
    await expect(page.getByRole("menuitemradio",{name:/Без операций.*0/})).toBeVisible();
    await expect(page.getByRole("menuitemradio",{name:/Дубли.*1 группа/})).toBeVisible();
    await page.keyboard.press("Escape");
    await summary.getByRole("button",{name:/^Дубли/}).click();
    await expect(input).toHaveValue("Магнит");
    await expect(page.locator("[data-match-group]")).toHaveCount(1);
    await shot(page,"groups");
    await input.fill("PAY 501");
    await expect(page.locator("[data-match-group]")).toContainText("В выписке · PAY 501");
    await expect(page.getByRole("checkbox",{name:/^Объединить «/})).toHaveCount(2);
    await showDirectoryView(page,"Все контрагенты");
    await expect(input).toHaveValue("PAY 501");
    await expect(results(page)).toHaveCount(1);
    await input.fill("YANDEX");
    await expect(results(page)).toContainText("В выписке · YANDEX GO");
    await shot(page,"statement");
    await input.fill("Зерно");
    await expect(results(page)).toContainText("Получатель · Зерно");
    await input.fill("Маяк");
    await expect(page.getByText("Без привязки · 2 получателя · 3 операции")).toBeVisible();
    await shot(page,"empty");
    await page.getByRole("button",{name:"Показать получателей"}).click();
    await expect(input).toHaveValue("Маяк");
    await expect(results(page)).toHaveCount(2);
    await expect(page.getByRole("checkbox",{checked:true})).toHaveCount(0);
    await shot(page,"recipients");
    await input.fill("BANK 345");
    await expect(results(page)).toHaveCount(1);
    await expect(results(page)).toContainText("В выписке · BANK 345");
    await expect(summary).toContainText("1 получатель · 2 операции");
    await shot(page,"bank");
    await input.fill("Нет совпадений ".repeat(8));
    await page.getByRole("button",{name:"Сбросить поиск"}).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await expect(results(page)).toHaveCount(5);
    expect(zen.pushStarts).toBe(0);
  });
}

test("поиск сохраняет выбор получателей, верхний флажок меняет только видимых", async ({page,zen}) => {
  await setup(page,zen);
  await search(page).fill("Маяк");
  await page.getByRole("button",{name:"Показать получателей"}).click();
  const all = page.getByRole("checkbox",{name:"Выделить все",exact:true});
  await all.check();
  await search(page).fill("Маяк 02");
  await expect(all).toBeChecked();
  const bulk = page.getByRole("region",{name:"Массовые действия"});
  await expect(bulk).toContainText("3 операции");
  await all.uncheck();
  await expect(bulk).toContainText("2 операции");
  await expect(all).not.toBeChecked();
  await all.check();
  await bulk.getByRole("button",{name:"Вне поиска · 1"}).click();
  await expect(results(page)).toHaveCount(2);
  await page.getByRole("button",{name:"Вернуться к выдаче"}).click();
  await expect(results(page)).toHaveCount(1);
  await bulk.getByRole("button",{name:"Привязать"}).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("2 получателя · 3 операции");
  await expect(dialog).toContainText("Маяк 01");
  await expect(dialog).toContainText("Маяк 02");
  await expect(dialog).not.toContainText("Такси");
  await page.keyboard.press("Escape");
  await bulk.getByRole("button",{name:"Вне поиска · 1"}).click();
  const first = page.getByRole("checkbox",{name:"Выбрать «Маяк 01»"});
  await first.click();
  await expect(first).toHaveCount(0);
  await page.getByRole("checkbox",{name:"Выбрать «Маяк 02»"}).click();
  await expect(bulk).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Вернуться к выдаче"})).toHaveCount(0);
  await page.getByRole("checkbox",{name:"Выбрать «Маяк 02»"}).check();
  await expect(page.getByRole("button",{name:"Вернуться к выдаче"})).toHaveCount(0);
  await showDirectoryView(page,"Все контрагенты");
  await expect(search(page)).toHaveValue("Маяк 02");
  await page.getByRole("button",{name:"Показать получателя"}).click();
  await expect(page.getByRole("checkbox",{checked:true})).toHaveCount(0);
  expect(zen.pushStarts).toBe(0);
});
