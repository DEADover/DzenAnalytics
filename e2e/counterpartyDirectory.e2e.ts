import { REMINDERS } from "./fixtures/zenAccount";
import { showDirectoryView, viewButton } from "./directoryViews";
import { test, expect, connectZen, preparePage, setPushMode, readMeta, horizontalOverflow, type FakeZen } from "./harness";
import type { Locator, Page } from "@playwright/test";

const path = "/settings?tab=operations&dictionary=counterparties";
const search = (page: Page) => page.getByPlaceholder("Поиск по всем разделам…");
const dialog = (page: Page) => page.getByRole("dialog");
const bulk = (page: Page) => page.getByRole("region", { name: "Массовые действия" });
const select = (page: Page, title: string) => page.getByLabel("Выбрать " + title, { exact: true });
const dups = (page: Page) => page.getByRole("button", { name: /^Дубли/ });
const matchGroups = (page: Page) => page.locator("[data-match-group]");
const groupCheckbox = (group: Locator) => group.getByRole("checkbox", {name: "Выбрать всех контрагентов в группе"});
const checkedRows = (group: Locator) => group.getByRole("checkbox", {name: /^Объединить «/, checked: true});
const shots = process.env.E2E_SHOTS;
async function merges(page: Page) {
  return (await readMeta<{ merges: Record<string, string> }>(page, "counterpartyEdits"))?.merges ?? {};
}

function directory(zen: FakeZen, titles: string[], linkedCount = 5) {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {
      ...diff,
      merchant: titles.map((title, i) => ({ id: "m-" + i, title, user: sample.user, changed: sample.changed })),
      transaction: titles.slice(0, linkedCount).map((payee, i) => ({
        ...sample, id: "t-" + i, merchant: "m-" + i, payee, originalPayee: payee, comment: "Покупка " + i,
      })),
    };
  };
}
const shops = ["Пятёрочка", "PYATEROCHKA 123", "Пятерочка № 456", "Кофейня", "Кофейня"];
const numbered = (n: number) => Array.from({ length: n }, (_, i) => "Контрагент " + String(i).padStart(4, "0"));

test("общий текст выписки не связывает разные магазины, банки и людей", async ({ page, zen }) => {
  const titles = ["Т-Банк", "Тинькофф", "Авито", "Магнит", "Анна А.", "МИР ТК", "Иван К.", "MIR TK", "MIRTK"];
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    // У банка два разных пересечения с другими записями. Каждый текст
    // встречается ровно у двух контрагентов, как в прежнем правиле.
    const pairs = [[0, 1], [0, 2], [3, 4], [5, 6]];
    return {
      ...diff,
      merchant: titles.map((title, i) => ({ id: "m-" + i, title, user: sample.user, changed: sample.changed })),
      transaction: pairs.flatMap((pair, i) => pair.map(j => ({
        ...sample, id: `tx-${i}-${j}`, merchant: "m-" + j, payee: titles[j], originalPayee: "CARD SERVICE " + i,
      }))),
    };
  };
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  await page.getByRole("button", { name: /^Похожие/ }).click();
  const groups = matchGroups(page);
  await expect(groups).toHaveCount(2);
  const bank = groups.filter({ hasText: "Т-Банк" });
  const lab = groups.filter({ hasText: "МИР ТК" });
  await expect(bank).toContainText("Тинькофф");
  await expect(bank.getByRole("button", { name: /^Операции «/ })).toHaveCount(2);
  await expect(lab).toContainText("MIR TK");
  await expect(lab).toContainText("MIRTK");
  await expect(lab.getByRole("button", { name: /^Операции «/ })).toHaveCount(3);
  if (shots) await groups.first().locator("..").screenshot({path: shots + "/matched-names.png", animations: "disabled"});
});

test("в дублях видны все записи каждой группы, в том числе при поиске", async ({ page, zen }) => {
  const similar = ["ВкусВилл", "VKUSVILL", ...Array.from({ length: 8 }, (_, i) => "VKUSVILL " + (101 + i))];
  directory(zen, [...similar, ...Array(6).fill("Кофейня")]);
  await page.setViewportSize({ width: 1100, height: 900 });
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  await expect(page.getByText("Кофейня", { exact: true })).toHaveCount(6);
  await page.getByRole("button", { name: /^Похожие/ }).click();
  const group = matchGroups(page);
  for (const title of similar) await expect(group.getByText(title, { exact: true })).toBeVisible();
  await expect(group.getByText(/Ещё записей/)).toHaveCount(0);
  if (shots) await group.screenshot({path: shots + "/all-duplicates.png", animations: "disabled"});
  await search(page).fill("108");
  const counts = group.getByRole("button", { name: /^Операции «/ });
  await expect(counts).toHaveCount(similar.length);
  await expect(counts.first()).toHaveAccessibleName(/VKUSVILL 108/);
});

test("все записи группы можно выбрать и снять, основная запись сохраняется, счётчики склоняются", async ({ page, zen }) => {
  const counts = [1, 2, 5, 11, 14, 21, 22, 0];
  const labels = ["1 операция", "2 операции", "5 операций", "11 операций", "14 операций", "21 операция", "22 операции", "0 операций"];
  const titles = counts.map((_, i) => i ? "VKUSVILL " + (100 + i) : "ВкусВилл");
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {
      ...diff,
      merchant: titles.map((title, i) => ({ id: "m-" + i, title, user: sample.user, changed: sample.changed })),
      transaction: counts.flatMap((count, i) => Array.from({length: count}, (_, j) => ({
        ...sample, id: `tx-${i}-${j}`, merchant: "m-" + i, payee: titles[i],
      }))),
    };
  };
  await page.setViewportSize({width: 1080, height: 900});
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  const review = matchGroups(page);
  for (const [i, title] of titles.entries()) {
    await expect(page.getByRole("button", {name: `Операции «${title}»: ${labels[i]}`, exact: true})).toHaveText(labels[i]);
  }
  if (shots) await review.screenshot({path: shots + "/operation-counts.png", animations: "disabled"});
  const box = review;
  await expect(dialog(page)).toHaveCount(0);
  const all = groupCheckbox(box);
  const checked = checkedRows(box);
  const primary = box.getByLabel("Оставить «ВкусВилл»");
  await primary.check();
  if (shots) await box.screenshot({path: shots + "/choose-all.png", animations: "disabled"});
  await all.click();
  await expect(checked).toHaveCount(8);
  await expect(primary).toBeChecked();
  await expect(box.getByRole("button", { name: "Объединить", exact: true })).toBeEnabled();
  await expect(box).toContainText("76 операций");
  await expect(box.getByRole("button", { name: "Объединить", exact: true })).toHaveAttribute("title", /Операций к переносу: 75/);
  await all.uncheck();
  await expect(checked).toHaveCount(0);
  await expect(box.getByRole("radio", {checked: true})).toHaveCount(0);
  await expect(box.getByText("Объединить", {exact: true})).toBeDisabled();
  await box.getByLabel("Объединить «ВкусВилл»").check();
  await box.getByLabel("Объединить «VKUSVILL 106»").check();
  await expect(box.getByLabel("Оставить «VKUSVILL 106»")).toBeChecked();
  await box.getByLabel("Объединить «VKUSVILL 107»").check();
  await expect(box.getByLabel("Оставить «VKUSVILL 106»")).toBeChecked();
  await box.getByLabel("Объединить «VKUSVILL 106»").uncheck();
  await expect(primary).toBeChecked();
  await box.getByLabel("Объединить «ВкусВилл»").uncheck();
  await box.getByLabel("Объединить «VKUSVILL 107»").uncheck();
  await page.setViewportSize({width: 390, height: 720});
  await all.click();
  await expect(checked).toHaveCount(8);
  await expect(box.getByLabel("Оставить «VKUSVILL 106»")).toBeChecked();
  await box.getByLabel("Объединить «VKUSVILL 107»").uncheck();
  await expect(box.getByText("Выбрано: 7 из 8")).toBeVisible();
  await all.click();
  await expect(checked).toHaveCount(8);
  await all.uncheck();
  await expect(checked).toHaveCount(0);
  expect(await merges(page)).toEqual({});
  expect(zen.pushStarts).toBe(0);
});

test("похожие без автовыбора, ручной выбор основной записи и отправка только отмеченных", async ({ page, zen }) => {
  directory(zen, shops);
  await page.setViewportSize({ width: 1300, height: 850 });
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await showDirectoryView(page, "Дубли");
  await page.getByRole("button", { name: /^Похожие/ }).click();
  await expect(page.getByText("Совпадает основная часть названия")).toBeVisible();
  await expect(page.getByRole("button", {name: "Объединить все"})).toBeEnabled();
  const header = page.locator("[data-directory-summary]");
  await expect(header.getByRole("button", {pressed:true})).toHaveText(/^Похожие/);
  await expect(header).not.toContainText("На отмену");
  if (shots) await header.locator("..").screenshot({path: shots + "/suggestions.png", animations: "disabled"});
  const box = matchGroups(page);
  await expect(box.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await box.getByLabel("Объединить «Пятёрочка»").check();
  await expect(box.getByRole("button", { name: "Объединить" })).toBeDisabled();
  await box.getByLabel("Объединить «PYATEROCHKA 123»").check();
  await box.getByLabel("Оставить «PYATEROCHKA 123»").check();
  await expect(box).toContainText("2 операции");
  await expect(box.getByRole("button", { name: "Объединить", exact: true })).toHaveAttribute("title", /Операций к переносу: 1/);
  if (shots) await box.screenshot({path: shots + "/merge-choose.png", animations: "disabled"});
  await page.setViewportSize({ width: 390, height: 840 });
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  await box.getByRole("button", { name: "Объединить", exact: true }).click();
  await dialog(page).filter({hasText:"Проверка объединения"}).getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0, 0);
  await expect.poll(() => zen.pushes.flatMap(p => p.deletion ?? []).length, {timeout: 16000}).toBe(1);
  expect(zen.pushes.flatMap(p => p.deletion ?? [])).toMatchObject([{id: "m-0", object: "merchant"}]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id: "t-0", merchant: "m-1", payee: shops[0], comment: "Покупка 0"},
  ]);
});

test("проверка объединения разделяет итог и перенос, отмена не меняет справочник", async ({page, zen}) => {
  const titles = ["Яндекс Маркет", "Яндекс.Сплит"];
  directory(zen, titles);
  const base = zen.patchFull!;
  zen.patchFull = diff => {
    const data = base(diff);
    const [keep, source] = data.transaction;
    return {...data, transaction: [keep, source, {...source, id:"extra-1"}, {...source, id:"extra-2"}]};
  };
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await page.evaluate(async () => {
    type Display = { useDisplayStore: { getState(): { setUndoSeconds(seconds: number): Promise<void> } } };
    const store = (window as unknown as {__store: (name:string) => Promise<Display>}).__store;
    const {useDisplayStore} = await store("useDisplayStore");
    await useDisplayStore.getState().setUndoSeconds(0);
  });
  for (const title of titles) await select(page, title).check();
  await bulk(page).getByText("Объединить", {exact:true}).click();
  await expect(dialog(page).getByLabel("Оставить «Яндекс.Сплит»")).toBeChecked();
  await dialog(page).getByLabel("Оставить «Яндекс Маркет»").check();
  await dialog(page).getByText("Объединить (2)").click();
  const review = page.getByRole("dialog", {name:"Проверка объединения"});
  await expect(review.getByText(titles[0], {exact:true})).toBeVisible();
  await expect(review.getByText("4 операции")).toBeVisible();
  await expect(review.getByRole("row", {name:/Яндекс.Сплит/})).toContainText("3 операции");
  await expect(review).not.toContainText(/Быстрая отмена|На отмену|отправ|Дзен-мани/i);
  for (const width of [1280, 320]) {
    await page.setViewportSize({width, height: 720});
    const body = review.locator("#confirm-dialog-message");
    expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (shots) await review.screenshot({path: shots + "/merge-review-" + width + ".png", animations:"disabled"});
  }
  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
  expect(await merges(page)).toEqual({});
  expect(zen.pushStarts).toBe(0);
});

test("похожие массово — поиск, исключение пары и перенос плана без операций", async ({page, zen}) => {
  directory(zen, ["Перекрёсток", "Перекрёстк", "Маяк", "Маяк № 123", ...shops.slice(0, 2)], 5);
  const original = zen.patchFull!;
  const plan = {...REMINDERS[0], id: "plan-shop", merchant: "m-5"};
  zen.patchFull = diff => ({...original(diff), reminder: [plan]});
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Дубли");
  const groups = matchGroups(page);
  await expect(groups).toHaveCount(3);
  await groups.filter({hasText: "Маяк"}).getByRole("button", {name: /^Не объединять/}).click();
  await expect(groups).toHaveCount(2);
  await search(page).fill("PYATEROCHKA");
  await page.getByRole("button", {name: "Объединить найденные"}).click();
  await expect(dialog(page).getByRole("table")).toHaveCount(1);
  await expect(dialog(page)).not.toContainText("Перекрёсток");
  await page.keyboard.press("Escape");
  await search(page).clear();
  await expect(groups).toHaveCount(2);
  if (shots) {
    await expect(page.locator("[data-toast]")).toHaveCount(0);
    await page.locator("[data-directory-summary]").locator("..").screenshot({path: shots + "/similar.png", animations:"disabled"});
  }
  await page.getByRole("button", {name: "Объединить все"}).click();
  const review = dialog(page);
  await expect(review).toContainText("2 группы");
  await expect(review.getByRole("table")).toHaveCount(2);
  await expect(review).not.toContainText("Маяк");
  await expect(review).toContainText("Перенесём 1 операцию");
  await expect(review.getByRole("table", {name: /Пятёрочка/})).toContainText("1 план");
  if (shots) await review.screenshot({path:shots + "/similar-review.png", animations:"disabled"});
  await review.getByRole("button", {name: "Объединить", exact:true}).click();
  await page.mouse.move(0,0);
  await expect.poll(() => merges(page), {timeout:12000}).toEqual({"m-1":"m-0","m-5":"m-4"});
  const respond = zen.respond.bind(zen);
  zen.respond = (body,token) => {
    const result = respond(body,token);
    if (body.forceFetch?.includes("reminder")) {
      result.reminder = [{...plan, merchant: zen.pushes.length ? "m-4" : "m-5"}];
    }
    return result;
  };
  await sendDirectoryChanges(page);
  expect(zen.pushes.flatMap(p => p.reminder ?? [])).toMatchObject([{id:plan.id,merchant:"m-4"}]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toContainEqual(expect.objectContaining({id:"t-1", merchant:"m-0"}));
});

test("похожие массово — учитываем галочки и ручной выбор после смены вкладки", async ({page, zen}) => {
  directory(zen, [...shops.slice(0, 3), "Перекрёсток", "Перекрёстк"]);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Дубли");
  const box = matchGroups(page).filter({hasText: shops[0]});
  await box.getByLabel("Объединить «Пятёрочка»").check();
  const selected = page.getByRole("button", {name:"Объединить выбранные"});
  await expect(selected).toBeDisabled();
  await box.getByLabel("Оставить «PYATEROCHKA 123»").check();
  await page.getByRole("button", {name:/^Исключения/}).click();
  await page.getByRole("button", {name:/^Похожие/}).click();
  await expect(box.getByLabel("Оставить «PYATEROCHKA 123»")).toBeChecked();
  await selected.click();
  const review = dialog(page);
  await expect(review.getByRole("table",{name:/PYATEROCHKA/})).toContainText("Пятёрочка");
  await expect(review).not.toContainText("456");
  await expect(review).not.toContainText("Перекрёсток");
  await review.getByRole("button",{name:"Отмена"}).click();
  expect(await merges(page)).toEqual({});
  await groupCheckbox(matchGroups(page).filter({hasText:"Перекрёсток"})).check();
  await selected.click();
  await expect(review).toContainText("2 группы");
  await review.getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0,0);
  await expect.poll(() => merges(page),{timeout:12000}).toEqual({"m-0":"m-1","m-4":"m-3"});
  expect(zen.pushStarts).toBe(0);
});

test("массовое объединение показывает отдельный итог для каждой группы", async ({page, zen}) => {
  directory(zen, ["Кофейня", "Кофейня", "Аптека", "Аптека", "Аптека"]);
  await connectZen(page, path);
  await setPushMode(page, "off");
  await showDirectoryView(page, "Дубли");
  await page.getByRole("button", {name: "Объединить все"}).click();
  const review = dialog(page);
  await expect(review).toContainText("2 группы");
  await expect(review).toContainText("Удалим 3 записи");
  await expect(review).toContainText("Перенесём 3 операции");
  await expect(review.getByRole("table")).toHaveCount(2);
  await expect(review.getByText("2 операции", {exact:true})).toBeVisible();
  await expect(review.getByText("3 операции", {exact:true})).toBeVisible();
  await expect(review).not.toContainText(/Быстрая отмена|На отмену|отправ|на этом устройстве/i);
  if (shots) await review.screenshot({path: shots + "/merge-bulk.png", animations:"disabled"});
  await review.getByRole("button", {name:"Отмена"}).click();
  expect(await merges(page)).toEqual({});
});

test("массовое объединение касается только одинаковых, каждую правку можно снять с очереди", async ({ page, zen }) => {
  directory(zen, shops);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Дубли");
  await page.getByRole("button", { name: "Объединить все" }).click();
  await expect(dialog(page)).toContainText("1 группа");
  await dialog(page).getByRole("button", { name: "Объединить", exact: true }).click();
  await page.mouse.move(0, 0);
  await expect.poll(() => merges(page), { timeout: 12000 }).toEqual({ "m-4": "m-3" });
  await expect(page.getByRole("button", { name: "Объединить все" })).toBeDisabled();
  await showDirectoryView(page, "Все контрагенты");
  await page.getByRole("button", { name: "Отменить объединение" }).click();
  await expect.poll(() => merges(page)).toEqual({});
  expect(zen.pushStarts).toBe(0);
});

test("выбор при разных запросах, объединение внутри списка и перенос к третьему за пределами первых 200", async ({ page, zen }) => {
  directory(zen, ["Ромашка", "Василёк", ...numbered(320), "Ягодка"]);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await search(page).fill("ромаш");
  await select(page, "Ромашка").check();
  await search(page).fill("василек");
  await select(page, "Василёк").check();
  await expect(bulk(page)).toContainText("вне поиска: 1");
  if (shots) await bulk(page).screenshot({path: shots + "/bulk.png", animations: "disabled"});
  await bulk(page).getByText("Объединить", { exact: true }).click();
  const box = dialog(page);
  await expect(box.getByRole("checkbox", {checked: true})).toHaveCount(2);
  await box.getByLabel("Оставить «Ромашка»").check();
  await box.getByText("Объединить (2)").click();
  await dialog(page).filter({hasText:"Проверка объединения"}).getByRole("button",{name:"Объединить",exact:true}).click();
  await page.getByRole("button", {name: "Отменить", exact: true}).click();
  await expect(page.getByText("Отменено", {exact: true})).toBeVisible();
  expect(await merges(page)).toEqual({});
  await bulk(page).getByRole("button", {name: "Перенести операции"}).click();
  const list = box.getByRole("region", { name: "Контрагенты для переноса" });
  const apply = box.getByText("Перенести и объединить");
  await expect(apply).toBeDisabled();
  await expect.poll(async () => {
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    return list.getByRole("button").count();
  }).toBe(323);
  await expect(list.getByRole("button", {name: /Василёк/})).toBeDisabled();
  await expect(list.getByRole("button", {name: /Ягодка/})).toContainText("0 операций");
  await list.getByRole("button", {name: /Ягодка/}).click();
  const input = box.getByPlaceholder("Поиск по всему справочнику…");
  await input.fill("не существует");
  await expect(box.getByText("Создать и перенести")).toBeEnabled();
  await expect(list.getByRole("button", {name: "Создать «не существует»"})).toHaveAttribute("aria-pressed","true");
  await input.fill("ягодка");
  await list.getByRole("button", {name: /Ягодка/}).click();
  await expect(box).toContainText("2 контрагента · 2 операции");
  if (shots) await box.screenshot({path: shots + "/transfer.png", animations: "disabled"});
  await apply.click();
  await dialog(page).filter({hasText:"Проверка объединения"}).getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0, 0);
  await expect.poll(() => merges(page), {timeout: 12000}).toEqual({"m-0": "m-322", "m-1": "m-322"});
  await expect(bulk(page)).toHaveCount(0);
  expect(zen.pushStarts).toBe(0);
});

test("2500 записей, стабильная высота и выбор при быстрой прокрутке в обе стороны", async ({ page, zen }) => {
  directory(zen, numbered(2500));
  await page.setViewportSize({width: 1512, height: 766});
  await connectZen(page, path);
  await setPushMode(page, "manual");
  const list = page.locator("[data-directory-rows]");
  await expect(list).toHaveAttribute("data-directory-rows", "2500");
  await select(page, "Контрагент 0000").check();
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  expect(height).toBeGreaterThan(100000);
  for (const index of [1500, 100, 2450, 2499, 1300, 0]) {
    const title = "Контрагент " + String(index).padStart(4, "0");
    await list.evaluate((el, i) => {
      const rect = el.getBoundingClientRect();
      scrollBy({top: rect.top + i * rect.height / 2500 - 300, behavior: "instant"});
    }, index);
    await expect(select(page, title)).toBeInViewport();
    expect(await list.getByRole("checkbox").count()).toBeLessThan(140);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(height);
    const y = (await select(page, title).boundingBox())!.y;
    expect(y).toBeGreaterThan(290);
    expect(y).toBeLessThan(index === 2499 ? 766 : 350);
    if (index === 1500) await select(page, title).check();
  }
  await expect(select(page, "Контрагент 0000")).toBeChecked();
  await expect(bulk(page)).toContainText("Выбрано: 2");
  await search(page).fill("1500");
  await expect(select(page, "Контрагент 1500")).toBeChecked();
  await expect(list).toHaveAttribute("data-directory-rows", "1");
});

test("поиск не скрывает дубли при создании, у черновика указана причина недоступности", async ({ page, zen }) => {
  directory(zen, ["Ромашка", "Василёк", "Ягодка"]);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await search(page).fill("васил");
  await page.getByRole("button", {name: "Добавить", exact: true}).click();
  const box = dialog(page);
  await box.getByLabel("Название").fill("ромашка");
  await expect(box.getByText("Создать")).toBeDisabled();
  await box.getByLabel("Название").fill("Доставка цветов");
  await box.getByText("Создать").click();
  await select(page, "Василёк").check();
  await bulk(page).getByRole("button", {name: "Перенести операции"}).click();
  const draft = box.getByRole("button", { name: /Доставка цветов/ });
  await expect(draft).toBeDisabled();
  await expect(draft).toContainText("Сначала отправьте в Дзен-мани");
  await expect(box.getByRole("button", {name: /Ромашка/})).toBeEnabled();
  await box.getByText("Отмена").click();
  await search(page).clear();
  await select(page, "Доставка цветов").check();
  await expect(bulk(page).getByRole("button", {name: "Перенести операции"})).toBeDisabled();
  await expect(bulk(page).getByText("Объединить")).toBeDisabled();
  await bulk(page).getByRole("button", {name:"Удалить", exact:true}).click();
  await expect(box.getByRole("button", {name: "Удалить", exact: true})).toBeDisabled();
  await box.getByLabel("Удалить без переноса операций").check();
  await expect(box).toContainText("Операции останутся без привязки");
  await expect(box).toContainText("Название получателя тоже может исчезнуть");
  await box.getByText("Отмена").click();
  expect(await merges(page)).toEqual({});
  expect(zen.pushStarts).toBe(0);
});

async function startPairMerge(page: Page, keep: string) {
  const group = matchGroups(page).filter({hasText:keep});
  await groupCheckbox(group).check();
  await group.getByLabel(`Оставить «${keep}»`,{exact:true}).check();
  await group.getByRole("button",{name:"Объединить", exact:true}).click();
  await dialog(page).getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0,0);
  await expect(page.locator("[data-toast]").getByRole("timer")).toBeVisible();
}

for (const conflict of [false,true]) {
  test(`дубли во время синхронизации — ${conflict ? "новая операция у источника, повтор без перезагрузки" : "посторонняя правка и два объединения подряд"}`, async ({page,zen}) => {
    directory(zen, ["Леонардо", "LEONARDO", "Маяк", "MAYAK", "Другое"]);
    await connectZen(page,path);
    await setPushMode(page,"manual");
    await showDirectoryView(page,"Дубли");
    await expect(matchGroups(page)).toHaveCount(2);
    await startPairMerge(page,"Леонардо");
    zen.cloudEdits.push({id:"tx-0003",patch:{merchant:conflict ? "m-1" : "m-4"}});
    const pulls = zen.pullStarts;
    await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
    await expect.poll(()=>zen.pullStarts).toBeGreaterThan(pulls);
    if (conflict) {
      const notice = page.locator("[data-toast]").filter({hasText:"Объединение отменено"});
      await expect(notice).toContainText("У «LEONARDO» изменился список операций",{timeout:12000});
      expect(await merges(page)).toEqual({});
      await expect(page.getByLabel("Операции «LEONARDO»: 2 операции")).toBeVisible();
      if (shots) await notice.screenshot({path:shots+"/merge-changed.png",animations:"disabled"});
      await startPairMerge(page,"Леонардо");
    }
    await expect.poll(()=>merges(page),{timeout:12000}).toEqual({"m-1":"m-0"});
    await startPairMerge(page,"Маяк");
    await expect.poll(()=>merges(page),{timeout:12000}).toEqual({"m-1":"m-0","m-3":"m-2"});
    expect(zen.pushStarts).toBe(0);
  });
}

test("дубли — автоотправка предыдущей пары не мешает объединить следующую", async ({page,zen}) => {
  directory(zen, ["Леонардо", "LEONARDO", "Маяк", "MAYAK"]);
  await connectZen(page,path);
  await setPushMode(page,"auto");
  await showDirectoryView(page,"Дубли");
  await expect(matchGroups(page)).toHaveCount(2);
  zen.pushDelayMs = 3500;
  await startPairMerge(page,"Леонардо");
  await expect.poll(()=>zen.pushStarts,{timeout:12000}).toBeGreaterThan(0);
  zen.pushDelayMs = 0;
  await startPairMerge(page,"Маяк");
  await expect.poll(()=>zen.pushes.flatMap(p=>p.deletion ?? []).map(d=>d.id).sort(),{timeout:18000})
    .toEqual(["m-1","m-3"]);
  expect(zen.pushes.flatMap(p=>p.transaction ?? []).map(t=>[t.id,t.merchant]).sort())
    .toEqual([["t-1","m-0"],["t-3","m-2"]]);
  await expect.poll(()=>merges(page)).toEqual({});
});

test("перенос не выполняется, если во время отсчёта поменялся режим отправки", async ({ page, zen }) => {
  directory(zen, ["Ягодка", "Фруктовый сад"]);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await select(page, "Ягодка").check();
  await bulk(page).getByRole("button", {name: "Перенести операции"}).click();
  await dialog(page).getByRole("button", {name: /Фруктовый сад/}).click();
  await dialog(page).getByText("Перенести и объединить").click();
  await dialog(page).filter({hasText:"Проверка объединения"}).getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0, 0);
  await expect(page.getByRole("button", {name: "Отменить", exact: true})).toBeVisible();
  await setPushMode(page, "auto");
  await expect(page.getByText(/Режим отправки изменился/)).toBeVisible();
  expect(await merges(page)).toEqual({});
  expect(zen.pushStarts).toBe(0);
});

test("Shift выделяет диапазон в текущем порядке, поиск ограничивает только выбор всех", async ({ page, zen }) => {
  directory(zen, numbered(25));
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await select(page, "Контрагент 0001").check();
  await select(page, "Контрагент 0004").click({modifiers: ["Shift"]});
  await expect(bulk(page)).toContainText("Выбрано: 4");
  await search(page).fill("001");
  await page.getByLabel("Выделить все", {exact: true}).check();
  await expect(bulk(page)).toContainText("Выбрано: 14");
  await page.getByLabel("Выделить все", {exact: true}).uncheck();
  await expect(bulk(page)).toContainText("Выбрано: 3");
  await bulk(page).getByRole("button", {name:"Снять выделение"}).click();
  await expect(bulk(page)).toHaveCount(0);
});

test("массовый перенос к другому контрагенту сохраняет данные операций и снимает отправленные правки", async ({ page, zen }) => {
  directory(zen, ["Магазин у дома", "Магазин в центре", "PYATEROCHKA", "Аптека"]);
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await search(page).fill("магазин");
  await page.getByLabel("Выделить все", {exact: true}).check();
  await bulk(page).getByRole("button", {name: "Перенести операции"}).click();
  const box = dialog(page);
  await box.getByPlaceholder("Поиск по всему справочнику…").fill("Пятёрочка");
  await box.getByRole("button", {name: /PYATEROCHKA/}).click();
  await box.getByText("Перенести и объединить").click();
  await dialog(page).filter({hasText:"Проверка объединения"}).getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0, 0);
  await expect.poll(() => zen.pushes.flatMap(p => p.deletion ?? []).length, {timeout: 16000}).toBe(2);
  expect(zen.pushes.flatMap(p => p.deletion ?? []).map(d => d.id).sort()).toEqual(["m-0", "m-1"]);
  const moved = zen.pushes.flatMap(p => p.transaction ?? []).sort((a, b) => a.id.localeCompare(b.id));
  expect(moved).toMatchObject([
    {id: "t-0", merchant: "m-2", payee: "Магазин у дома", comment: "Покупка 0"},
    {id: "t-1", merchant: "m-2", payee: "Магазин в центре", comment: "Покупка 1"},
  ]);
  await expect.poll(() => merges(page)).toEqual({});
  await search(page).clear();
  await expect(page.locator("[data-directory-rows]")).toHaveAttribute("data-directory-rows", "2");
  await expect(select(page, "Аптека")).toBeEnabled();
  await expect(select(page, "PYATEROCHKA")).toBeEnabled();
});

test("массовый перенос и объединение доступны, только если в выделении есть операции, в том числе вне поиска", async ({ page, zen }) => {
  directory(zen, [...shops, "YANDEX*101", "YANDEX*202"]);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  const transfer = bulk(page).getByRole("button", {name: "Перенести операции"});
  const merge = bulk(page).getByRole("button", {name: "Объединить", exact: true});
  await select(page, "YANDEX*101").check();
  await expect(transfer).toBeDisabled();
  await select(page, "YANDEX*202").check();
  await expect(transfer).toBeDisabled();
  await expect(transfer).toHaveAttribute("title", "Нет операций для переноса");
  await expect(merge).toBeDisabled();
  await expect(merge).toHaveAttribute("title", "У выбранных контрагентов нет операций");
  await expect(bulk(page).getByText("Удалить", {exact: true})).toBeEnabled();
  if (shots) await bulk(page).screenshot({path: shots + "/bulk-empty.png", animations: "disabled"});

  await select(page, "Пятёрочка").check();
  await expect(transfer).toBeEnabled();
  await expect(merge).toBeEnabled();
  await search(page).fill("YANDEX");
  await expect(bulk(page)).toContainText("вне поиска: 1");
  await expect(transfer).toBeEnabled();
  await expect(merge).toBeEnabled();
  await merge.click();
  await expect(dialog(page).getByLabel("Оставить «Пятёрочка»")).toBeChecked();
  await dialog(page).getByText("Отмена").click();
  await search(page).clear();
  await select(page, "Пятёрочка").uncheck();
  await expect(transfer).toBeDisabled();
  await expect(merge).toBeDisabled();
  expect(zen.pushStarts).toBe(0);
});

test("все контрагенты — пустые записи удаляются без окна, смешанный выбор предлагает перенос", async ({ page, zen }) => {
  directory(zen, [...shops, "YANDEX*101", "YANDEX*202"]);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  const row = page.locator("[data-directory-rows] > div > div").filter({has: select(page, "YANDEX*101")});
  const box = dialog(page);
  await row.getByRole("button", {name: "Удалить контрагента"}).click();
  const undo = page.getByRole("button", {name:"Отменить", exact:true});
  await expect(undo).toBeVisible();
  await expect(box).toHaveCount(0);
  if (shots) await page.screenshot({path: shots + "/all-delete-empty.png", animations:"disabled"});
  await undo.click();
  await expect(select(page, "YANDEX*101")).toBeEnabled();
  expect(await readMeta(page, "counterpartyEdits") ?? null).toBeNull();

  await select(page, "YANDEX*101").check();
  await select(page, "YANDEX*202").check();
  await select(page, "Пятёрочка").check();
  await bulk(page).getByRole("button", {name:"Удалить", exact:true}).click();
  await expect(box.getByRole("columnheader")).toHaveText(["Удалим из справочника", "Операций"]);
  await expect(box.getByRole("cell", {name: "0", exact: true})).toHaveCount(2);
  await expect(box.getByRole("cell", {name: "1", exact: true})).toHaveCount(1);
  await expect(box.getByLabel("Удалить без переноса операций")).toBeVisible();
  await expect(box.getByPlaceholder("Поиск по всему справочнику…")).toBeVisible();
  await expect(box.getByRole("button", {name: "Перенести и объединить"})).toBeDisabled();
  await page.setViewportSize({width:320,height:680});
  await expect(box.getByText("Перенести и объединить")).toBeInViewport({ratio:1});
  expect(await box.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (shots) await box.screenshot({path: shots + "/delete-mobile.png", animations:"disabled"});
  await box.getByText("Отмена").click();

  await select(page, "Пятёрочка").uncheck();
  await bulk(page).getByRole("button", {name:"Удалить", exact:true}).click();
  await expect(undo).toBeVisible();
  await expect(box).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect.poll(async () => (await readMeta<{deleted: string[]}>(page, "counterpartyEdits"))?.deleted?.sort(),
    {timeout: 12000}).toEqual(["m-5", "m-6"]);
  expect((await readMeta<{cleanup: Record<string,string>}>(page, "counterpartyEdits"))?.cleanup)
    .toEqual({"m-5":"YANDEX*101", "m-6":"YANDEX*202"});
  expect(await merges(page)).toEqual({});
  expect(zen.pushStarts).toBe(0);
});

test("переименование двойным щелчком и отмена удаления сохраняют остальные записи", async ({ page, zen }) => {
  directory(zen, ["Ромашка", "Василёк", "Ягодка"]);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  const rows = page.locator("[data-directory-rows]");
  await expect(rows.getByTitle(/Дважды щёлкните по строке/)).toHaveCount(0);
  const counter = rows.getByTitle("Показать операции контрагента", {exact: true}).first();
  await expect(counter).toHaveText("1");
  await expect(counter).not.toHaveClass(/text-accent/);
  if (shots) await rows.locator("..").screenshot({path: shots + "/cp-neutral-counts.png", animations: "disabled"});
  await page.getByText("Ромашка", {exact: true}).dblclick();
  await dialog(page).getByLabel("Название").fill("Лютик");
  await dialog(page).getByText("Сохранить").click();
  await select(page, "Лютик").check();
  await select(page, "Василёк").check();
  await bulk(page).getByRole("button", {name:"Удалить", exact:true}).click();
  await expect(dialog(page).getByRole("row", {name:/Лютик/})).toContainText("1");
  const choices = dialog(page).getByRole("region", {name:"Контрагенты для переноса"});
  await expect(choices.getByRole("button")).toHaveCount(1);
  await choices.getByRole("button", {name:/Ягодка/}).click();
  await expect(dialog(page).getByText("Перенести и объединить")).toBeEnabled();
  if (shots) await dialog(page).screenshot({path: shots + "/delete-transfer.png", animations:"disabled"});
  const withoutTransfer = dialog(page).getByLabel("Удалить без переноса операций");
  await withoutTransfer.check();
  await expect(dialog(page).getByPlaceholder("Поиск по всему справочнику…")).toHaveCount(0);
  await withoutTransfer.uncheck();
  await expect(dialog(page).getByText("Перенести и объединить")).toBeDisabled();
  await withoutTransfer.check();
  await expect(dialog(page).getByPlaceholder("Поиск по всему справочнику…")).toHaveCount(0);
  await expect(dialog(page)).toContainText("Операции останутся без привязки");
  await expect(dialog(page)).not.toContainText(/На отмену|быстрая отмена|таймер|отправ/i);
  if (shots) await dialog(page).screenshot({path: shots + "/delete-linked.png", animations:"disabled"});
  await dialog(page).getByRole("button", {name: "Удалить", exact: true}).click();
  await page.getByRole("button", {name: "Отменить", exact: true}).click();
  await expect(select(page, "Лютик")).toBeChecked();
  const pending = await readMeta(page, "counterpartyEdits");
  expect(pending).toMatchObject({renames: {"m-0": "Лютик"}, deleted: [], merges: {}});
  await expect(select(page, "Ягодка")).not.toBeChecked();
  expect(zen.pushStarts).toBe(0);
});

test("инициалы важнее выписки, повторные упоминания предлагают пару без автовыбора", async ({page, zen}) => {
  const titles = ["Марина Б.", "Марина Б", "Марина З.", "Марина М", "ИП Лесной", "Дом кофе", "Пекарня"];
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {
      ...diff,
      merchant: titles.map((title, i) => ({ id: "m-" + i, title, user: sample.user, changed: sample.changed })),
      transaction: [0, 0, 1, 2, 2, 3, 3, 4, 4, 4, 6, 6].map((j, i) => ({
        ...sample, id: "tx-" + i, merchant: "m-" + j, payee: titles[j],
        comment: j < 4 ? "Марина Б." : i === 7 ? "Завтрак — Дом кофе" : "Обед",
        originalPayee: j < 4 ? "Марина Б." : i === 8 || j === 6 ? "DOM KOFE 012" : "POS PAYMENT",
      })),
    };
  };
  await page.setViewportSize({width: 1080, height: 900});
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  const review = matchGroups(page);
  await expect(review).toHaveCount(2);
  const groups = review;
  const people = groups.filter({ hasText: "Совпадают имя и инициалы" });
  await expect(people.getByText("Марина Б.", {exact: true})).toBeVisible();
  await expect(people.getByText("Марина Б", {exact: true})).toBeVisible();
  await expect(people.getByRole("button", {name: /^Операции «/})).toHaveCount(2);
  const cafe = groups.filter({ hasText: "в комментариях и выписке" });
  await expect(cafe).toContainText("2 из 3");
  await expect(cafe.getByText("Дом кофе", {exact: true})).toBeVisible();
  await expect(cafe.getByText("ИП Лесной", {exact: true})).toBeVisible();
  await expect(cafe).not.toContainText("Завтрак");
  if (shots) await groups.first().locator("..").screenshot({path: shots + "/initials-and-comments.png", animations: "disabled"});
  for (const group of [people, cafe]) {
    await expect(group.getByRole("checkbox", {name: /^Объединить «/})).toHaveCount(2);
    await expect(group.getByRole("checkbox", {checked: true})).toHaveCount(0);
  }
  expect(zen.pushStarts).toBe(0);
});

test("в дублях по умолчанию остаётся запись с 11 операциями, даже если первой выбрали запись с одной", async ({page, zen}) => {
  directory(zen, ["НетМонет", "NETMONET"]);
  const original = zen.patchFull!;
  zen.patchFull = diff => {
    const data = original(diff);
    const [main, other] = data.transaction;
    return {...data, transaction: [other, ...Array.from({length: 11}, (_, i) => ({...main, id: "tx-" + i}))]};
  };
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  const group = matchGroups(page);
  const keepMain = group.getByLabel("Оставить «НетМонет»");
  const keepOther = group.getByLabel("Оставить «NETMONET»");
  const main = group.getByLabel("Объединить «НетМонет»");
  await group.getByLabel("Объединить «NETMONET»").check();
  await expect(keepOther).toBeChecked();
  await main.check();
  await expect(keepMain).toBeChecked();
  const merge = group.getByRole("button", {name: "Объединить", exact: true});
  await expect(merge).toHaveAttribute("title", /Операций к переносу: 1\./);
  if (shots) await group.screenshot({path: shots + "/keep-most-operations.png", animations: "disabled"});
  await keepOther.check();
  await main.uncheck();
  await main.check();
  await expect(keepOther).toBeChecked();
  await expect(merge).toHaveAttribute("title", /Операций к переносу: 11\./);
  await groupCheckbox(group).uncheck();
  await groupCheckbox(group).check();
  await expect(keepMain).toBeChecked();
  expect(zen.pushStarts).toBe(0);
});

test("при выборе пустого дубля первым по умолчанию остаётся контрагент с операциями", async ({page, zen}) => {
  const active = "ВкусВилл";
  const empty = "VKUSVILL 101";
  directory(zen, [active, empty], 1);
  const original = zen.patchFull!;
  zen.patchFull = diff => {
    const data = original(diff);
    return {...data, transaction: Array.from({length: 76}, (_, i) => ({...data.transaction[0], id: "tx-" + i}))};
  };
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  await search(page).fill("101");
  const group = matchGroups(page);
  const keepActive = group.getByLabel(`Оставить «${active}»`);
  const keepEmpty = group.getByLabel(`Оставить «${empty}»`);
  await group.getByLabel(`Объединить «${empty}»`).check();
  await group.getByLabel(`Объединить «${active}»`).check();
  await expect(keepActive).toBeChecked();
  const merge = group.getByRole("button", {name: "Объединить", exact: true});
  await expect(merge).toHaveAttribute("title", /Операций к переносу: 0\./);
  if (shots) await group.screenshot({path: shots + "/keep-with-operations.png", animations: "disabled"});
  await merge.click();
  const review = page.getByRole("dialog", {name: "Проверка объединения"});
  await expect(review.getByText("76 операций", {exact:true})).toBeVisible();
  await expect(review.getByRole("table", {name: /ВкусВилл/}).getByRole("row", {name:/VKUSVILL 101/})).toContainText("0 операций");
  await review.getByRole("button", {name:"Отмена"}).click();
  await keepEmpty.check();
  await expect(merge).toHaveAttribute("title", /Операций к переносу: 76\./);
  await groupCheckbox(group).uncheck();
  await group.getByLabel(`Объединить «${empty}»`).check();
  await groupCheckbox(group).check();
  await expect(keepActive).toBeChecked();
});

test("в дублях перенос и объединение зависят от операций только отмеченных записей", async ({page, zen}) => {
  directory(zen, ["ВкусВилл", "VKUSVILL 101", "VKUSVILL 102", "Кафе", "Кафе"], 1);
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  const group = matchGroups(page);
  const merge = group.getByRole("button", {name: /^Объединить/});
  const transfer = group.getByRole("button", {name: "Перенести операции"});
  await groupCheckbox(group).check();
  await expect(merge).toBeDisabled();
  await expect(transfer).toBeDisabled();
  await page.getByRole("button", {name: /^Похожие/}).click();
  await group.getByLabel("Объединить «VKUSVILL 101»").check();
  await expect(transfer).toBeDisabled();
  await group.getByLabel("Объединить «VKUSVILL 102»").check();
  await expect(merge).toBeDisabled();
  await expect(transfer).toBeDisabled();
  await expect(group.getByRole("button", {name: /^Не объединять/})).toBeEnabled();
  if (shots) await group.screenshot({path: shots + "/duplicates-empty.png", animations: "disabled"});
  await group.getByLabel("Оставить «ВкусВилл»").check();
  await expect(merge).toBeEnabled();
  await expect(transfer).toBeEnabled();
  await group.getByLabel("Объединить «ВкусВилл»").uncheck();
  await expect(merge).toBeDisabled();
  await expect(transfer).toBeDisabled();
});

test("длинный список дублей сохраняет позицию и выделение при объединении и автоотправке", async ({page, zen}) => {
  const titles = numbered(44).flatMap(name => [name, name]);
  directory(zen, titles, titles.length);
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await showDirectoryView(page, "Дубли");
  const groups = matchGroups(page);
  await groups.nth(19).scrollIntoViewIfNeeded();
  await groups.nth(39).scrollIntoViewIfNeeded();
  await expect(groups).toHaveCount(44);
  const previous = groups.filter({hasText: "Контрагент 0041"});
  const target = groups.filter({hasText: "Контрагент 0042"});
  await page.evaluate(() => window.scrollTo({top: document.body.scrollHeight, behavior: "instant"}));
  await groupCheckbox(previous).check();
  await groupCheckbox(target).check();
  // В конце страницы при удалении группы верхние строки сдвигаются на её высоту.
  // Группа под удалённой остаётся на месте и после отправки.
  const next = groups.filter({hasText: "Контрагент 0043"});
  const nextTop = () => next.evaluate(el => el.getBoundingClientRect().top);
  const before = await nextTop();
  await target.getByRole("button", {name: "Объединить", exact: true}).click();
  await dialog(page).getByRole("button", {name: "Объединить", exact: true}).click();
  await page.mouse.move(0, 0);
  await expect(target).toHaveCount(0, {timeout: 12000});
  await expect(checkedRows(previous)).toHaveCount(2);
  expect(Math.abs(await nextTop() - before)).toBeLessThanOrEqual(1);
  await expect.poll(() => zen.pushes.flatMap(p => p.deletion ?? []), {timeout: 16000}).toHaveLength(1);
  await expect.poll(() => merges(page)).toEqual({});
  await expect(groups).toHaveCount(43);
  await expect(checkedRows(previous)).toHaveCount(2);
  await expect(previous).toBeInViewport();
  expect(Math.abs(await nextTop() - before)).toBeLessThanOrEqual(1);
  await search(page).fill("0043");
  await expect(groups).toHaveCount(1);
  await search(page).clear();
  await expect(groups).toHaveCount(20);
});

test("кнопки и сброс выбора в дублях действуют только внутри своей группы", async ({page, zen}) => {
  directory(zen, ["Булочная", "Булочная", "Кафе", "Кафе"]);
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  const groups = matchGroups(page);
  await expect(groups).toHaveCount(2);
  const first = groups.first();
  const second = groups.last();
  const all = groupCheckbox(first);
  await expect(first.getByText("Контрагент", {exact: true})).toBeVisible();
  await expect(first.getByRole("button", {name: "Снять выделение"})).toHaveCount(0);
  await expect(all).not.toBeChecked();
  await first.getByRole("checkbox", {name: /^Объединить «/}).first().check();
  await expect(all).toHaveJSProperty("indeterminate", true);
  await groupCheckbox(second).check();
  await expect(bulk(page)).toHaveCount(0);
  await expect(first.getByRole("button", {name: "Объединить", exact: true})).toBeDisabled();
  await expect(first.getByRole("button", {name: "Перенести операции"})).toBeEnabled();
  await expect(second.getByRole("button", {name: "Объединить", exact: true})).toBeEnabled();
  await all.click();
  await expect(all).toBeChecked();
  await expect(checkedRows(first)).toHaveCount(2);
  await all.uncheck();
  await expect(checkedRows(first)).toHaveCount(0);
  await expect(first.getByRole("radio", {checked: true})).toHaveCount(0);
  await expect(checkedRows(second)).toHaveCount(2);
  await groupCheckbox(first).check();
  await groupCheckbox(second).press("Escape");
  await expect(groupCheckbox(second)).not.toBeChecked();
  await expect(checkedRows(second)).toHaveCount(0);
  await expect(checkedRows(first)).toHaveCount(2);
  expect(zen.pushStarts).toBe(0);
});

test("группа и кнопки объединения остаются на месте при выборе и снятии выделения", async ({page, zen}) => {
  directory(zen, ["Самокат", "SAMOKAT"]);
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  const box = matchGroups(page);
  const apply = box.getByRole("button", {name: /^Объединить/});
  const all = groupCheckbox(box);
  const cancel = box.getByRole("button", {name: /^Не объединять/});
  await expect(all).toBeVisible();
  for (const width of [1440, 1024, 768, 640, 390, 320]) {
    await page.setViewportSize({width, height: 800});
    await expect(box).toContainText("0 операций");
    await box.evaluate(el => Promise.all(el.getAnimations({subtree: true}).map(a => a.finished)));
    await box.scrollIntoViewIfNeeded();
    const transfer = box.getByRole("button", {name: "Перенести операции"});
    const geometry = () => Promise.all([box, apply, transfer, cancel, all].map(el => el.boundingBox()));
    const before = await geometry();
    if (shots && width === 1440) await box.screenshot({path: shots + "/merge-empty.png", animations: "disabled"});
    await all.click();
    await expect(box).toContainText("2 операции");
    expect(await geometry()).toEqual(before);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    expect(before.slice(1, 4).map(rect => rect!.height)).toEqual([38, 38, 38]);
    if (shots) await box.screenshot({path: shots + "/merge-picked-" + width + ".png", animations: "disabled"});
    await all.uncheck();
    expect(await geometry()).toEqual(before);
  }
  expect(zen.pushStarts).toBe(0);
});

function withUnused(zen: FakeZen) {
  zen.patchFull = diff => {
    const {user, changed} = diff.transaction[0];
    const titles = ["Книжная лавка", "Кафе у парка", "Рынок", "Старая пекарня", "Велосервис", "Абонемент"];
    return {
      ...diff,
      merchant: titles.map((title, i) => ({ id: "m-" + i, title, user, changed })),
      transaction: diff.transaction.map((t, i) => ({...t, merchant: i === 0 ? "m-4" : null})),
      reminder: [{id: "plan", user, changed, startDate: "2026-01-01", interval: "month", step: 1, merchant: "m-5"}],
    };
  };
}
const cleanup = (page: Page) => page.getByRole("region", {name: "Контрагенты без операций"});
const removal = (page: Page) => page.getByRole("region", {name: "Подтверждение удаления"});
const removePicked = (page: Page) => bulk(page).getByRole("button", {name: "Удалить", exact: true});
test("план контрагента без открытых дат — смена контрагента только в правиле", async ({page, zen}) => {
  withUnused(zen);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Без операций");
  const open = cleanup(page).getByRole("button", {name: /Открыть план контрагента «Абонемент»/});
  await open.click();
  await expect(dialog(page).getByLabel("Контрагент")).toHaveValue("Абонемент");
  await dialog(page).getByTitle("Очистить").click();
  await expect(dialog(page).getByLabel("Контрагент")).toHaveValue("");
  await dialog(page).getByText("Отмена").click();
  await open.click();
  await expect(dialog(page).getByLabel("Контрагент")).toHaveValue("Абонемент");
  if (shots) await dialog(page).screenshot({path: shots + "/cp-rule.png", animations: "disabled"});
  await dialog(page).getByLabel("Контрагент").fill("Вело");
  await page.getByText("Велосервис", {exact:true}).click();
  await dialog(page).getByLabel("Комментарий").fill("Оплата раз в месяц");
  await dialog(page).getByText("Сохранить").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(select(page, "Абонемент")).toBeDisabled();
  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await dialog(page).getByRole("button", {name:"Отправить"}).click();
  await expect.poll(() => zen.pushes.length).toBe(1);
  expect(zen.pushes[0].reminder).toMatchObject([{id:"plan", merchant:"m-4", payee:"Велосервис", comment:"Оплата раз в месяц"}]);
  expect(zen.pushes[0].reminderMarker ?? []).toEqual([]);
  expect(zen.pushes[0].transaction ?? []).toEqual([]);
  await expect(select(page, "Абонемент")).toBeEnabled();
});

for (const single of [true, false]) {
  test("план контрагента — " + (single ? "сразу открыть единственную дату" : "выбрать нужную дату по связи со справочником"), async ({page, zen}) => {
    zen.patchFull = diff => {
      const {user, changed} = diff.transaction[0];
      return {
        ...diff,
        merchant: [{id:"club", title:"Бассейн", user, changed}, {id:"double", title:"ДРУГОЙ КЛУБ", user, changed},
          {id:"other", title:"Другой клуб", user, changed}],
        transaction: diff.transaction.map(t => ({...t, merchant:null})),
        reminder: diff.reminder!.map(r => r.id === "rem-gym" ? {...r, merchant:"club"} : r),
        reminderMarker: diff.reminderMarker!.map(m => {
          if (m.id === "mk-2026-10") return {...m, merchant:"club", state:"processed" as const};
          if (m.id === "mk-2026-11") return {...m, merchant:"club", payee:null};
          if (!single && m.id === "mk-2026-12") return {...m, merchant:null, payee:null};
          return {...m, merchant:"other", payee:"Бассейн"};
        }),
      };
    };
    await connectZen(page, path);
    await setPushMode(page, "manual");
    await page.getByRole("button", {name:"Открыть план контрагента «Бассейн»"}).click();
    await expect(dialog(page).getByText(single ? "Изменить запланированную операцию" : "Планы контрагента")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await showDirectoryView(page, "Без операций");
    await expect(select(page, "Бассейн")).toBeDisabled();
    const planButton = cleanup(page).getByRole("button", {name:/Открыть план контрагента «Бассейн»/});
    const nameBox = (await cleanup(page).getByTitle("Бассейн", {exact:true}).boundingBox())!;
    const planBox = (await planButton.boundingBox())!;
    const gap = planBox.x - nameBox.x - nameBox.width;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(12);
    expect(Math.abs(planBox.y - nameBox.y)).toBeLessThan(5);
    if (shots && single) await cleanup(page).screenshot({path: shots + "/cp-plan-next-to-name.png", animations:"disabled"});
    await planButton.click();
    if (!single) {
      await expect(dialog(page).getByRole("button", {name:/Абонемент/})).toHaveCount(2);
      if (shots) await dialog(page).screenshot({path: shots + "/cp-plan-dates.png", animations:"disabled"});
      await dialog(page).getByRole("button", {name:/12 ноя/}).click();
    }
    await expect(dialog(page).getByText("Изменить запланированную операцию")).toBeVisible();
    await expect(dialog(page).getByPlaceholder("Кому платите")).toHaveValue("Бассейн");
    if (shots && single) await dialog(page).screenshot({path: shots + "/cp-linked-plan.png", animations:"disabled"});
    if (single) {
      await dialog(page).getByRole("button", {name:"Вся цепочка", exact:true}).click();
      await dialog(page).getByPlaceholder("Кому платите").fill("Другой");
      await page.getByRole("option", {name:"Другой клуб", exact:true}).click();
      await dialog(page).getByText("Сохранить для цепочки").click();
      await expect(dialog(page)).toHaveCount(0);
      expect(await readMeta(page,"planActions")).toEqual({
        "mk-2026-11": expect.objectContaining({scope:"chain", patch:{merchant:"other",payee:"Другой клуб"}}),
      });
      return;
    }
    await page.setViewportSize({width:390, height:800});
    expect(await horizontalOverflow(page)).toBe(0);
    await dialog(page).getByPlaceholder("Необязательно").fill("Бассейн по пятницам");
    await dialog(page).getByRole("button", {name:"Сохранить", exact:true}).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await readMeta(page,"planActions")).toEqual({
      "mk-2026-11": expect.objectContaining({scope:"date", patch:{comment:"Бассейн по пятницам"}}),
    });
  });
}

test("без операций — корзина удаляет только свою строку и сохраняет остальное выделение", async ({page, zen}) => {
  withUnused(zen);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Без операций");
  const list = cleanup(page);
  await expect(list.getByRole("button", {name:"Удалить «Абонемент»"})).toBeDisabled();
  const trash = list.getByRole("button", {name:"Удалить «Рынок»"});
  await expect(bulk(page)).toHaveCount(0);
  await select(page, "Кафе у парка").check();
  await select(page, "Книжная лавка").check();
  await expect(bulk(page)).toContainText("Выбрано: 2");
  await page.mouse.move(0, 0);
  if (shots) await page.screenshot({path: shots + "/unused-selection.png", animations:"disabled"});
  await trash.click();
  await expect(removal(page)).toHaveCount(0);
  await expect(dialog(page)).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect.poll(async () => (await readMeta<{cleanup: Record<string,string>}>(page, "counterpartyEdits"))?.cleanup,
    {timeout: 11000}).toEqual({"m-2": "Рынок"});
  await expect(bulk(page)).toContainText("Выбрано: 2");
  await expect(select(page, "Кафе у парка")).toBeChecked();
  await expect(select(page, "Книжная лавка")).toBeChecked();
  await bulk(page).getByRole("button", {name:"Снять выделение"}).click();
  await expect(bulk(page)).toHaveCount(0);
  expect(zen.pushStarts).toBe(0);
});

test("без операций — все нулевые строки, защита планов, выбор по поиску и отмена до автоотправки", async ({page, zen}) => {
  withUnused(zen);
  await page.setViewportSize({width: 1280, height: 900});
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await search(page).fill("Велосервис");
  await showDirectoryView(page, "Без операций");
  const list = cleanup(page);
  await expect(dialog(page)).toHaveCount(0);
  await expect(search(page)).toHaveValue("Велосервис");
  await expect(viewButton(page)).toHaveText(/Без операций\s*0/);
  await search(page).clear();
  await expect(list.getByRole("checkbox", { name: /^Выбрать / })).toHaveCount(5);
  await expect(list).not.toContainText("Велосервис");
  await expect(select(page, "Абонемент")).toBeDisabled();
  await expect(list.getByText("Связан с планом", {exact:true})).toHaveCount(1);
  await expect(list.locator("[data-directory-summary]")).toHaveText("5 контрагентов");
  if (shots) await list.screenshot({path: shots + "/cp-plan.png", animations: "disabled"});
  await expect(bulk(page)).toHaveCount(0);
  if (shots) await page.screenshot({path: shots + "/cleanup-full.png", animations: "disabled"});
  await list.getByRole("checkbox", {name:"Выделить все доступные"}).check();
  await expect(select(page, "Абонемент")).not.toBeChecked();
  await select(page, "Рынок").uncheck();
  await expect(bulk(page)).toContainText("Выбрано: 3");
  if (shots) await list.screenshot({path: shots + "/cleanup.png", animations: "disabled"});
  await removePicked(page).click();
  await expect(removal(page)).toHaveCount(0);
  await expect(bulk(page)).toHaveCount(0);
  await expect(page.getByText(/После отсчёта удалим 3 контрагентов/)).toBeVisible();
  if (shots) await page.screenshot({path: shots + "/unused-undo.png", animations:"disabled"});
  await page.getByRole("button", {name: "Отменить", exact: true}).click();
  await expect(select(page, "Рынок")).toBeEnabled();
  expect(await readMeta(page, "counterpartyEdits") ?? null).toBeNull();
  await search(page).fill("Книж");
  await expect(bulk(page)).toHaveCount(0);
  await list.getByRole("checkbox", {name:"Выделить все доступные"}).check();
  await expect(bulk(page)).toContainText("Выбрано: 1");
  await removePicked(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(removal(page)).toHaveCount(0);
  await page.getByRole("button", {name: "Отменить", exact: true}).click();
  await expect(select(page, "Книжная лавка")).toBeEnabled();
  await expect(viewButton(page)).toContainText("1");
  await search(page).clear();
  await expect(viewButton(page)).toContainText("5");
  expect(zen.pushStarts).toBe(0);
});

test("все контрагенты — проверка плана и новой связи перед удалением пустой записи", async ({page, zen}) => {
  withUnused(zen);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  const trash = (name: string) => page.locator("[data-directory-rows] > div > div")
    .filter({has: select(page, name)}).getByRole("button", {name: "Удалить контрагента"});
  await expect(trash("Абонемент")).toBeDisabled();
  await expect(dialog(page)).toHaveCount(0);

  await page.getByRole("button", {name: "Добавить", exact:true}).click();
  await dialog(page).getByLabel("Название").fill("Книжный клуб");
  await dialog(page).getByText("Создать", {exact:true}).click();
  await expect(dialog(page)).toHaveCount(0);
  await select(page, "Книжный клуб").check();
  await select(page, "Кафе у парка").check();
  await removePicked(page).click();
  await page.mouse.move(0, 0);
  await expect(dialog(page)).toHaveCount(0);
  await expect(select(page, "Книжный клуб")).toHaveCount(0, {timeout: 11000});
  expect(await readMeta(page, "counterpartyEdits")).toMatchObject({
    deleted: ["m-1"], cleanup: {"m-1": "Кафе у парка"}, created: [],
  });
  zen.cloudEdits.push({id: "tx-0003", patch: {merchant: "m-1"}});
  await sendDirectoryChanges(page);
  expect(zen.pushes.flatMap(p => p.deletion ?? [])).toEqual([]);
  await expect(select(page, "Кафе у парка")).toBeEnabled();
});

test("очистка перепроверяет операции перед отправкой и сохраняет контрагента с новой привязкой", async ({page, zen}) => {
  withUnused(zen);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Без операций");
  await cleanup(page).getByRole("checkbox", {name:"Выделить все доступные"}).check();
  await select(page, "Рынок").uncheck();
  await removePicked(page).click();
  await page.mouse.move(0, 0);
  const pending = () => readMeta<{deleted: string[]; cleanup: Record<string, string>}>(page, "counterpartyEdits");
  await expect.poll(async () => (await pending())?.deleted.length, {timeout: 11000}).toBe(3);
  expect(zen.pushStarts).toBe(0);
  zen.cloudEdits.push({id: "tx-0003", patch: {merchant: "m-1"}});
  await sendDirectoryChanges(page);
  const deleted = zen.pushes.flatMap(p => p.deletion ?? []);
  expect(deleted.map(d => d.id).sort()).toEqual(["m-0", "m-3"]);
  expect(deleted.every(d => d.object === "merchant")).toBe(true);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
  expect(await pending()).toMatchObject({deleted: [], cleanup: {}});
  await expect(viewButton(page)).toContainText("2");
  await expect(select(page, "Рынок")).toBeEnabled();
  await expect(select(page, "Кафе у парка")).toHaveCount(0);
  await showDirectoryView(page, "Все контрагенты");
  await expect(select(page, "Кафе у парка")).toBeEnabled();
});

async function sendDirectoryChanges(page: Page) {
  await page.evaluate(async () => {
    type S = { useZenmoneyStore: { getState: () => { pushPendingEdits: () => Promise<unknown> } } };
    const { useZenmoneyStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useZenmoneyStore");
    await useZenmoneyStore.getState().pushPendingEdits();
  });
}

test("при недоступной сверке очистка остаётся в очереди и не отправляет удаление", async ({page, zen}) => {
  withUnused(zen);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Без операций");
  await select(page, "Рынок").check();
  await removePicked(page).click();
  await page.mouse.move(0, 0);
  const pending = () => readMeta<{cleanup: Record<string,string>}>(page, "counterpartyEdits");
  await expect.poll(async () => (await pending())?.cleanup, {timeout: 11000}).toEqual({"m-2": "Рынок"});
  let refused = 0;
  await page.route("https://api.zenmoney.ru/v8/diff/", route => {
    const req = route.request();
    if (req.method() !== "POST" || req.postDataJSON().deletion?.length || !req.postDataJSON().serverTimestamp) {
      return route.fallback();
    }
    refused++;
    return route.fulfill({status: 400, headers: {"access-control-allow-origin": "*"}, json: {error: {message: "Ошибка сверки"}}});
  });
  await sendDirectoryChanges(page);
  expect(refused).toBeGreaterThan(0);
  expect(zen.pushStarts).toBe(0);
  expect((await pending())?.cleanup).toEqual({"m-2": "Рынок"});
  await page.getByRole("button", {name: "Отменить удаление"}).click();
  await expect(select(page, "Рынок")).toBeEnabled();
});

async function openExclusions(page: Page, pairs: string[][]) {
  await connectZen(page, path);
  await page.evaluate(data => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("dzenanalytics");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction("meta", "readwrite");
      tx.objectStore("meta").put(data, "counterpartyExclusions");
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), pairs);
  await page.reload();
  await showDirectoryView(page, "Дубли");
  await page.getByRole("button", {name: /^Исключения/}).click();
}

test("исключения — выбор пар, Shift, сброс и массовое снятие сохраняют остальные связи", async ({page, zen}) => {
  directory(zen, ["Маяк", "Маяк Кафе", "Лес", "Лесная аптека", "Маяк Маркет"]);
  await openExclusions(page, [["m-0", "m-1"], ["m-2", "m-3"], ["m-0", "m-4"]]);
  const all = page.getByRole("checkbox", {name: "Выбрать все пары"});
  const boxes = matchGroups(page).getByRole("checkbox");
  const bar = bulk(page);
  await boxes.first().check();
  await expect(all).toHaveJSProperty("indeterminate", true);
  await boxes.last().click({modifiers: ["Shift"]});
  await expect(all).toBeChecked();
  await expect(bar).toContainText("3 пары");
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await all.check();
  await bar.getByRole("button", {name: "Снять выделение"}).click();
  await expect(all).not.toBeChecked();
  await boxes.first().check();
  await boxes.nth(1).check();
  await expect(bar).toContainText("2 пары");
  for (const width of [1040, 320]) {
    await page.setViewportSize({width, height: 860});
    await expect(bar).toBeInViewport();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    await page.evaluate(() => window.scrollTo({top: document.body.scrollHeight, behavior: "instant"}));
    const last = await matchGroups(page).last().boundingBox();
    expect(last!.y + last!.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
    if (shots) {
      await page.mouse.move(0, 0);
      await page.screenshot({path: shots + "/pairs-selected-" + width + ".png", animations: "disabled"});
    }
  }
  await bar.getByRole("button", {name: "Снять отметку"}).click();
  await expect(bar).toHaveCount(0);
  await expect(matchGroups(page)).toHaveCount(1);
  expect(await readMeta(page, "counterpartyExclusions")).toEqual([["m-0", "m-4"]]);
  await page.reload();
  await showDirectoryView(page, "Дубли");
  await page.getByRole("button", {name: /^Исключения/}).click();
  await expect(matchGroups(page)).toContainText("Маяк Маркет");
  expect(zen.pushStarts).toBe(0);
});

test("исключения — выбрать все найденные пары за пределами первой страницы", async ({page, zen}) => {
  const names = numbered(25);
  directory(zen, ["Кофейня", "Аптека", ...names], 27);
  await openExclusions(page, [["m-0", "m-1"], ...names.map((_, i) => ["m-0", "m-" + (i + 2)])]);
  const all = page.getByRole("checkbox", {name: "Выбрать все пары"});
  await all.check();
  await expect(bulk(page)).toContainText("26 пар");
  await search(page).fill("Контрагент");
  await expect(bulk(page)).toContainText("25 пар");
  await all.uncheck();
  await expect(bulk(page)).toHaveCount(0);
  await all.check();
  await expect(bulk(page)).toContainText("25 пар");
  await bulk(page).getByRole("button", {name: "Снять отметку"}).click();
  await expect(matchGroups(page)).toHaveCount(0);
  await search(page).clear();
  await expect(matchGroups(page)).toHaveCount(1);
  expect(await readMeta(page, "counterpartyExclusions")).toEqual([["m-0", "m-1"]]);
  expect(zen.pushStarts).toBe(0);
});

test("исключения разделены по парам, значок возвращает только одну пару", async ({page, zen}) => {
  directory(zen, ["Булочная", "Булочная", "Кафе", "Кафе", "Аптека", "Аптека"], 6);
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  for (const name of ["Булочная", "Кафе", "Аптека"]) {
    const group = matchGroups(page).filter({hasText: name});
    await group.getByRole("button", {name: /^Не объединять/}).click();
    await expect(group).toHaveCount(0);
  }
  await page.reload();
  await showDirectoryView(page, "Дубли");
  const groups = matchGroups(page);
  await expect(groups).toHaveCount(3);
  const cafe = groups.filter({hasText: "Кафе"});
  const restore = cafe.getByRole("button", {name: "Снять отметку", exact: true});
  await expect(restore).toHaveText("");
  await expect(restore).toHaveAttribute("title", /вернуть пару/);
  for (const width of [1040, 320]) {
    await page.setViewportSize({width, height: 900});
    const [pair, icon, top, next] = await Promise.all([
      cafe.boundingBox(), restore.boundingBox(), groups.first().boundingBox(), groups.nth(1).boundingBox(),
    ]);
    expect(icon!.width).toBeLessThanOrEqual(32);
    expect(Math.abs(icon!.y + icon!.height / 2 - pair!.y - pair!.height / 2)).toBeLessThan(1);
    expect(next!.y).toBeGreaterThan(top!.y + top!.height);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    if (shots) await cafe.locator("..").screenshot({path: shots + "/pairs-" + width + ".png", animations: "disabled"});
  }
  await cafe.getByRole("checkbox").check();
  await groups.first().getByRole("checkbox").check();
  await expect(bulk(page)).toContainText("2 пары");
  await restore.click();
  await expect(cafe).toHaveCount(0);
  await expect(bulk(page)).toContainText("1 пара");
  await expect(groups).toHaveCount(2);
  await page.getByRole("button", {name: /^Одинаковые/}).click();
  await expect(bulk(page)).toHaveCount(0);
  await page.getByRole("button", {name: /^Исключения/}).click();
  await expect(groups.getByRole("checkbox", {checked: true})).toHaveCount(0);
  expect(zen.pushStarts).toBe(0);
});

test("разные контрагенты остаются в исключениях после перезагрузки, отметку можно снять", async ({ page, zen }) => {
  directory(zen, ["Марина Б.", "Марина Б"]);
  await page.setViewportSize({ width: 1040, height: 800 });
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await showDirectoryView(page, "Дубли");
  const mark = page.getByRole("button", { name: /^Не объединять —/ });
  if (shots) await mark.locator("../..").screenshot({ path: shots + "/cp-different.png", animations: "disabled" });
  await mark.click();
  await expect(dups(page)).toHaveText(/Дубли\s*0/);
  await expect(mark).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Исключения/ })).toHaveText(/1$/);
  expect(await readMeta(page, "counterpartyExclusions")).toEqual([["m-0", "m-1"]]);
  await page.reload();
  await showDirectoryView(page, "Дубли");
  const restore = page.getByRole("button", { name: "Снять отметку", exact: true });
  await expect(restore).toBeVisible();
  const tabs = page.getByRole("group", {name:"Совпадения контрагентов"});
  await expect(tabs.getByRole("button",{pressed:true})).toHaveText(/^Исключения/);
  for (const width of [320, 1040]) {
    await page.setViewportSize({width,height:800});
    await expect(restore).toBeInViewport();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    if (shots) await page.locator(".card-tray").filter({has:restore})
      .screenshot({path:shots+"/cp-excluded-"+width+".png",animations:"disabled"});
  }
  await search(page).fill("Петров");
  await expect(restore).toHaveCount(0);
  await search(page).clear();
  await restore.click();
  await expect(dups(page)).toHaveText(/Дубли\s*1/);
  await page.getByRole("button", { name: /^Похожие/ }).click();
  await expect(mark).toBeVisible();
  expect(await readMeta(page, "counterpartyExclusions")).toEqual([]);
  expect(await merges(page)).toEqual({});
  expect(zen.pushStarts).toBe(0);
});

test("исключение одной пары в большой группе не скрывает остальные совпадения", async ({ page, zen }) => {
  directory(zen, shops.slice(0, 3));
  await page.setViewportSize({ width: 1040, height: 800 });
  await connectZen(page, path);
  await showDirectoryView(page, "Дубли");
  const mark = page.getByRole("button", { name: /^Не объединять —/ });
  await mark.click();
  const box = dialog(page);
  const submit = box.getByRole("button", { name: "Не предлагать объединение" });
  await box.getByLabel(shops[1]).check();
  await expect(submit).toBeDisabled();
  await box.getByText("Отмена").click();
  await expect(mark).toHaveCount(1);
  await mark.click();
  await box.getByLabel(shops[1]).check();
  await box.getByLabel(shops[0]).check();
  await expect(box.getByLabel(shops[2])).toBeDisabled();
  if (shots) await box.screenshot({path: shots + "/cp-pair.png", animations: "disabled"});
  await page.setViewportSize({ width: 390, height: 840 });
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  await submit.click();
  await expect(mark).toHaveCount(2);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  const groups = matchGroups(page);
  await expect(groups.filter({ hasText: shops[0] })).not.toContainText(shops[1]);
  await expect(groups.filter({ hasText: shops[2] })).toHaveCount(2);
  await expect(groups.getByText(/Есть общие записи/)).toHaveCount(2);
  await expect(page.getByRole("button", {name:"Объединить все"})).toBeDisabled();
  await search(page).fill("123");
  await expect(groups).toHaveCount(1);
  await expect(page.getByRole("button", {name:"Объединить найденные"})).toBeDisabled();
  await search(page).clear();
  await page.getByRole("button", {name: /^Исключения/}).click();
  await page.getByRole("button", { name: "Снять отметку" }).click();
  await page.getByRole("button", {name: /^Похожие/}).click();
  await expect(mark).toHaveCount(1);
  await expect(groups.getByRole("button", {name: /^Операции «/})).toHaveCount(3);
  expect(zen.pushStarts).toBe(0);
});

test("одинаковые записи с исключением не попадают в массовое объединение", async ({page, zen}) => {
  directory(zen, ["Кофейня", "Кофейня", "Кофейня", "Аптека", "Аптека"]);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Дубли");
  const mark = page.getByRole("button", { name: /^Не объединять —/ });
  await matchGroups(page).filter({hasText: "Кофейня"}).getByRole("button", {name: /^Не объединять —/}).click();
  const choices = dialog(page).getByRole("checkbox");
  await choices.nth(1).check();
  await choices.nth(2).check();
  await dialog(page).getByText("Не предлагать объединение").click();
  await expect(mark).toHaveCount(1);
  await page.getByRole("button", {name: "Объединить все"}).click();
  await expect(dialog(page)).toContainText("1 группа");
  await dialog(page).getByRole("button", {name: "Объединить", exact: true}).click();
  await page.mouse.move(0, 0);
  await expect.poll(() => merges(page), { timeout: 12000 }).toEqual({ "m-4": "m-3" });
  await page.getByRole("button", {name: /^Похожие/}).click();
  await expect(mark).toHaveCount(2);
  expect(zen.pushStarts).toBe(0);
});

test("исключение из соседней вкладки останавливает уже подтверждённое массовое объединение", async ({page, zen}) => {
  directory(zen, ["Маяк", "Маяк", "Маяк"]);
  await connectZen(page, path);
  await setPushMode(page, "auto");
  const other = await page.context().newPage();
  await preparePage(other);
  await other.goto(path);
  await showDirectoryView(other, "Дубли");
  await other.getByRole("button", {name: /^Не объединять/}).click();
  const choices = dialog(other).getByRole("checkbox");
  await choices.nth(1).check();
  await choices.nth(2).check();
  await showDirectoryView(page, "Дубли");
  await page.getByRole("button", {name: "Объединить все"}).click();
  await dialog(page).getByRole("button", {name: "Объединить", exact: true}).click();
  await page.mouse.move(0, 0);
  await dialog(other).getByText("Не предлагать объединение").click();
  await expect(page.getByRole("button", {name: /^Исключения/})).toHaveText(/1$/);
  await expect(page.locator("[data-toast]")).toHaveText("Эти контрагенты отмечены как разные. Проверьте «Исключения».", {timeout: 12000});
  expect(await merges(page)).toEqual({});
  expect(zen.pushStarts).toBe(0);
});

test("выбор списка с клавиатуры, возврат к справочнику и узкий экран", async ({ page, zen }) => {
  directory(zen, ["Аптека", "Кафе у парка", "Маяк", "MAYAK", "Продукты", "Книжная лавка", "Пекарня", "Велосервис"]);
  await page.setViewportSize({width: 1080, height: 900});
  await connectZen(page, path);
  await expect(page.getByRole("button", {name: /^Дубли/})).toHaveCount(0);
  await viewButton(page).press("ArrowDown");
  const menu = page.getByRole("menu", { name: "Что показать в справочнике" });
  await expect(menu.getByRole("menuitemradio", {checked: true})).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(viewButton(page)).toBeFocused();
  await viewButton(page).click();
  if (shots) await page.locator(".card-tray").filter({has: search(page)}).screenshot({path: shots + "/cp-menu.png", animations: "disabled"});
  await expect(menu.getByRole("menuitemradio", {checked: true})).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitemradio",{name:/История изменений/})).toHaveCount(0);
  await expect(menu.getByRole("menuitemradio",{name:/Без операций/})).toHaveCount(1);
  await expect(menu.getByRole("menuitemradio",{name:/Без привязки/})).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(viewButton(page)).toContainText("Без операций");
  await expect(viewButton(page)).toBeFocused();
  await select(page, "Пекарня").check();
  await showDirectoryView(page, "Все контрагенты");
  await expect(select(page, "Пекарня")).not.toBeChecked();
  await page.setViewportSize({width: 390, height: 844});
  for (const view of ["Дубли", "Без привязки", "Без операций", "Все контрагенты"]) {
    await showDirectoryView(page, view);
    await expect(viewButton(page)).toContainText(view);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    if (view === "Без операций") {
      if (shots) await page.screenshot({path: shots + "/cp-mobile.png", animations: "disabled"});
      await cleanup(page).getByRole("checkbox", {name:"Выделить все доступные"}).check();
      await expect(removePicked(page)).toBeEnabled();
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
      await page.keyboard.press("Escape");
      await expect(bulk(page)).toHaveCount(0);
    }
  }
});

test("длинный список без операций — удаление по поиску без скрытых строк и пустой результат", async ({page, zen}) => {
  directory(zen, numbered(1500));
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await showDirectoryView(page, "Без операций");
  await expect(cleanup(page)).toContainText("1 495 контрагентов");
  await cleanup(page).getByRole("checkbox", {name:"Выделить все доступные"}).check();
  await expect(bulk(page)).toContainText("Выбрано: 1 495");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(select(page, "Контрагент 1499")).toBeChecked();
  await search(page).fill("1499");
  await expect(bulk(page)).toHaveCount(0);
  await select(page, "Контрагент 1499").check();
  await removePicked(page).click();
  await page.mouse.move(0, 0);
  await expect.poll(() => zen.pushes.flatMap(p => p.deletion ?? []).map(d => d.id), {timeout: 16000}).toEqual(["m-1499"]);
  await expect(page.getByText("Записей в этом разделе по запросу «1499» нет")).toBeVisible();
  await search(page).clear();
  await expect(viewButton(page)).toHaveText(/Без операций\s*1\s494/);
});

test("нет пустых контрагентов, затем появляется защищённый черновик", async ({page, zen}) => {
  directory(zen, ["Кинотеатр", "Библиотека"]);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Без операций");
  await expect(page.getByText("У всех контрагентов есть операции.")).toBeVisible();
  await page.getByRole("button", {name: "Добавить", exact: true}).click();
  await dialog(page).getByLabel("Название").fill("Книжный клуб");
  await dialog(page).getByText("Создать").click();
  await expect(select(page, "Книжный клуб")).toBeDisabled();
  await expect(cleanup(page)).toContainText("Новая запись");
  await expect(bulk(page)).toHaveCount(0);
  await expect(viewButton(page)).toContainText("1");
  expect(zen.pushStarts).toBe(0);
});

test("фильтр давности с трёхзначным счётчиком помещается в одну строку", async ({page,zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const merchant = numbered(1360).map((title,i) => ({id:"cp"+i,title,user:sample.user,changed:sample.changed}));
    return {...diff,merchant,transaction:merchant.slice(0,1344).map((m,i) => ({
      ...sample,id:"tx"+i,merchant:m.id,payee:m.title,date:i < 903 ? "2023-02-01" : "2026-10-01",
    }))};
  };
  await page.setViewportSize({width:1512,height:766});
  await connectZen(page,path);
  const menu = page.getByRole("menu",{name:"Что показать в справочнике"});
  const label = menu.getByText("Более года без операций", {exact:true});
  for (const width of [1512,390,320]) {
    await page.setViewportSize({width,height:766});
    await viewButton(page).click();
    await expect(menu.getByRole("menuitemradio",{name:/Более года без операций\s*903/})).toBeVisible();
    await expect.poll(() => label.evaluate(el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1)).toBe(true);
    expect(await menu.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (shots) await menu.locator("..").screenshot({path:shots+"/dir-menu-"+width+".png",animations:"disabled"});
    await label.click();
    await expect(viewButton(page)).toContainText("903");
    await expect(menu).toBeHidden();
  }
});

test("у контрагента без операций видны и план, и переименование, даже на узком экране", async ({page,zen}) => {
  withUnused(zen);
  await connectZen(page,path);
  await setPushMode(page,"manual");
  const entry = page.locator("[data-directory-rows] > div > div").filter({has:select(page,"Абонемент")});
  await entry.getByRole("button",{name:"Переименовать контрагента"}).click();
  await dialog(page).getByLabel("Название").fill("Абонемент в бассейн");
  await dialog(page).getByRole("button",{name:"Сохранить"}).click();
  await showDirectoryView(page,"Без операций");
  await search(page).fill("бассейн");
  await page.setViewportSize({width:390,height:844});
  const list = cleanup(page);
  await expect(list.getByText("Связан с планом",{exact:true})).toBeVisible();
  const status = list.getByText("Переименование",{exact:true});
  await expect(status).toBeVisible();
  expect(await status.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const title = list.getByText("Абонемент в бассейн", {exact:true});
  expect(await title.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(select(page,"Абонемент в бассейн")).toBeDisabled();
  await expect(list.getByRole("checkbox",{name:"Выделить все доступные"})).toBeDisabled();
  await expect(bulk(page)).toHaveCount(0);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  if (shots) await list.screenshot({path:shots+"/cp-planned-mobile.png",animations:"disabled"});
  await page.setViewportSize({width:320,height:844});
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  if (shots) await list.screenshot({path:shots+"/cp-planned-320.png",animations:"disabled"});
  expect(await status.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(zen.pushStarts).toBe(0);
});

for (const width of [1512, 320]) {
  test("подсказка справочника объясняет действия в выбранном списке, ширина " + width, async ({ page, zen }) => {
    directory(zen, shops);
    await page.setViewportSize({ width, height: 900 });
    await connectZen(page, path);
    for (const [view, text, file] of [
      ["Дубли", "При объединении остальные отмеченные записи будут удалены", "duplicates"],
      ["Без привязки", "В каждой строке собраны операции одного получателя.", "orphans"],
      ["Без операций", "Связан с планом", "unused"],
      ["С одной операцией", "ровно одна операция", "once"],
      ["Более года без операций", "больше года назад", "stale"],
      ["Недавно добавленные", "30 дней", "recent"],
      ["Ожидают отправки", "Отменить группу", "pending"],
      ["Все контрагенты", "сколько операций к нему привязано", "all"],
    ]) {
      await showDirectoryView(page, view);
      const name = file === "orphans" ? "Как работает привязка контрагентов" : "Как это работает";
      const panel = page.getByRole("dialog", { name });
      await page.locator("[data-directory-summary]").getByRole("button", { name }).click();
      await expect(panel).toBeVisible();
      await expect(panel).toContainText(text);
      await expect(panel.locator("p")).toHaveCount(2);
      if (file === "duplicates") await expect(panel).toContainText("Объединить выбранные");
      await expect(panel.getByRole("link",{name:"Подробнее в справке «Справочник контрагентов»"}))
        .toHaveAttribute("href","/help?p=concept-counterparty-links");
      await expect(panel).not.toContainText(/Место платежа|payee|merchant|brand|API/i);
      await panel.evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)));
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
      const before = await panel.boundingBox();
      await panel.hover();
      await page.mouse.wheel(0, 400);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await panel.boundingBox()).toEqual(before);
      if (shots) await panel.screenshot({path: shots + "/cp-help-" + file + "-" + width + ".png", animations: "disabled"});
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
    }
    expect(zen.pushStarts).toBe(0);
  });
}

async function openDuplicateTransfer(page: Page, zen: FakeZen, mode: "manual" | "auto") {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const titles = ["Цветочная лавка", "TSVETOCHNAYA LAVKA", "Букеты", "Другое"];
    return {
      ...diff,
      merchant: titles.map((title, i) => ({ id: "m-" + i, title, user: sample.user, changed: sample.changed })),
      transaction: [13,12,1,1].flatMap((count,i) => Array.from({length:count}, (_,j) => ({
        ...sample, id: "t-" + i + "-" + j, merchant: "m-" + i, payee: titles[i], comment: "Покупка " + j,
      }))),
    };
  };
  await page.setViewportSize({width: 1330, height: 900});
  await connectZen(page,path);
  await setPushMode(page,mode);
  await showDirectoryView(page,"Дубли");
  await search(page).fill("Цветочная");
  const group = matchGroups(page);
  const transfer = group.getByRole("button",{name:"Перенести операции"});
  await expect(transfer).toBeDisabled();
  await groupCheckbox(group).check();
  await expect(group.getByRole("radio", {checked:true})).toHaveCount(1);
  await expect(group).toContainText("25 операций");
  if (shots && mode === "auto") await group.screenshot({path: shots + "/transfer-duplicates.png", animations:"disabled"});
  await transfer.click();
  const box = dialog(page);
  await expect(box).toContainText("2 контрагента · 25 операций");
  await expect(box.getByRole("button",{name:/Цветочная лавка/})).toBeDisabled();
  return box;
}

test("перенос из дублей к существующему контрагенту вне поиска включает обе отмеченные записи",async ({page,zen}) => {
  const box = await openDuplicateTransfer(page,zen,"manual");
  await page.setViewportSize({width:390,height:840});
  const input = box.getByPlaceholder("Поиск по всему справочнику…");
  await input.fill("  БУКЕТЫ ");
  await expect(box.getByRole("button",{name:/Создать/})).toHaveCount(0);
  await box.getByRole("button",{name:/Букеты/}).click();
  await expect(box.getByRole("button",{name:/Букеты/})).toHaveAttribute("aria-pressed","true");
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  if (shots) await box.screenshot({path: shots + "/transfer-existing.png", animations:"disabled"});
  await box.getByText("Перенести и объединить").click();
  const review = dialog(page).filter({hasText:"Проверка объединения"});
  await expect(review.getByText("Останется")).toBeVisible();
  await expect(review.getByText("Букеты", {exact:true})).toBeVisible();
  await expect(review.getByText("26 операций", {exact:true})).toBeVisible();
  await expect(review).toContainText("Перенесём 25 операций");
  await review.getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0,0);
  await expect.poll(() => merges(page),{timeout:12000}).toEqual({"m-0":"m-2","m-1":"m-2"});
  expect(zen.pushStarts).toBe(0);
});

test("перенос из дублей к новому контрагенту — отмена и повторная отправка всех 25 операций",async ({page,zen}) => {
  const box = await openDuplicateTransfer(page,zen,"auto");
  const submit = async () => {
    const input = box.getByPlaceholder("Поиск по всему справочнику…");
    await input.fill("   ");
    await expect(box.getByText("Перенести и объединить")).toBeDisabled();
    await input.fill("Сад цветов");
    const create = box.getByText("Создать и перенести");
    await expect(create).toBeEnabled();
    if (shots) await box.screenshot({path: shots + "/transfer-new.png", animations:"disabled"});
    await create.click();
    const review = dialog(page).filter({hasText:"Проверка объединения"});
    await expect(review.getByText("Создадим")).toBeVisible();
    await expect(review.getByText("Сад цветов")).toBeVisible();
    await expect(review.getByText("25 операций", {exact:true})).toBeVisible();
    await expect(review).toContainText("Удалим 2 записи");
    await expect(review).toContainText("Перенесём 25 операций");
    await expect(review.getByRole("row", {name:/Цветочная лавка/})).toContainText("13 операций");
    await expect(review.getByRole("row", {name:/TSVETOCHNAYA/})).toContainText("12 операций");
    if (shots) await review.screenshot({path: shots + "/merge-new.png", animations:"disabled"});
    await review.getByRole("button",{name:"Объединить",exact:true}).click();
    await page.mouse.move(0,0);
  };
  await submit();
  await page.getByRole("button",{name:"Отменить",exact:true}).click();
  expect(await merges(page)).toEqual({});
  expect((await readMeta<{created: unknown[]}>(page,"counterpartyEdits"))?.created ?? []).toEqual([]);
  expect(zen.pushStarts).toBe(0);
  await matchGroups(page).getByRole("button", {name: "Перенести операции"}).click();
  await submit();
  await expect.poll(()=>zen.pushes.flatMap(p=>p.deletion ?? []).length,{timeout:16000}).toBe(2);
  const added = zen.pushes.flatMap(p=>p.merchant ?? []);
  expect(added).toMatchObject([{title:"Сад цветов"}]);
  expect(zen.pushes[0].merchant).toHaveLength(1);
  expect(zen.pushes[0].transaction ?? []).toHaveLength(0);
  const moved = zen.pushes.flatMap(p=>p.transaction ?? []);
  expect(moved).toHaveLength(25);
  for (const tx of moved) {
    expect(tx.merchant).toBe(added[0].id);
    expect(tx.id).toMatch(/^t-[01]-/);
    expect(tx.payee).toBe(tx.id.startsWith("t-0") ? "Цветочная лавка" : "TSVETOCHNAYA LAVKA");
  }
  expect(zen.pushes.flatMap(p=>p.deletion ?? []).map(d=>d.id).sort()).toEqual(["m-0","m-1"]);
  await expect.poll(()=>merges(page)).toEqual({});
});

test("перенос из дублей к новому контрагенту отменяется одной группой после перезагрузки",async ({page,zen}) => {
  const box = await openDuplicateTransfer(page,zen,"manual");
  const input = box.getByPlaceholder("Поиск по всему справочнику…");
  await input.fill(" Сад цветов ");
  await input.press("Enter");
  const review = dialog(page).filter({hasText:"Проверка объединения"});
  await expect(review.getByText("Создадим")).toBeVisible();
  await expect(review.getByText("Сад цветов")).toBeVisible();
  await review.getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0,0);
  await expect.poll(async () => Object.keys(await merges(page)).length,{timeout:12000}).toBe(2);
  await page.reload();
  await showDirectoryView(page,"Ожидают отправки");
  await page.getByRole("region",{name:"Группы изменений"}).getByText("Отменить группу").click();
  await dialog(page).getByRole("button",{name:"Отменить группу"}).click();
  await expect.poll(() => readMeta(page,"counterpartyEdits")).toMatchObject({created:[], merges:{}});
  await showDirectoryView(page,"Дубли");
  await expect(matchGroups(page)).toContainText("Цветочная лавка");
  expect(zen.pushStarts).toBe(0);
});

test("Sunny Bakery — регистр исходного названия не мешает создать нового контрагента и перенести 6 операций", async ({page,zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const titles = ["SUNNY_BAKERY_", "SUNNY BAKERY", "Sunny Bakery North"];
    return {...diff,
      merchant: titles.map((title,i) => ({id:"m-" + i, title, user:sample.user, changed:sample.changed})),
      transaction: [5,1,1].flatMap((count,i) => Array.from({length:count}, (_,j) => ({
        ...sample, id: "bakery-" + i + "-" + j, merchant: "m-" + i, payee: titles[i],
      }))),
    };
  };
  await connectZen(page,path);
  await setPushMode(page,"auto");
  await showDirectoryView(page,"Дубли");
  const group = matchGroups(page).filter({hasText:"SUNNY_BAKERY_"});
  for (const title of ["SUNNY_BAKERY_", "SUNNY BAKERY"]) {
    await group.getByLabel(`Объединить «${title}»`, {exact:true}).check();
  }
  await group.getByRole("button",{name:"Перенести операции"}).click();
  const box = dialog(page);
  const input = box.getByPlaceholder("Поиск по всему справочнику…");
  await input.fill(" Sunny Bakery ");
  const create = box.getByRole("button",{name:"Создать «Sunny Bakery»",exact:true});
  await expect(create).toHaveAttribute("aria-pressed","true",{timeout:2000});
  await expect(box.getByRole("button",{name:"Создать и перенести"})).toBeEnabled();
  if (shots) await box.screenshot({path:shots + "/transfer-bakery.png",animations:"disabled"});
  const other = box.getByRole("button",{name:/Sunny Bakery North/});
  await other.click();
  await expect(create).toHaveAttribute("aria-pressed","false");
  await expect(box.getByText("Перенести и объединить")).toBeEnabled();
  await create.click();
  await box.getByRole("button",{name:"Создать и перенести"}).click();
  const review = dialog(page).filter({hasText:"Проверка объединения"});
  await expect(review.getByText("Создадим")).toBeVisible();
  await expect(review.getByText("Sunny Bakery", {exact:true})).toBeVisible();
  await expect(review.getByText("6 операций", {exact:true})).toBeVisible();
  await review.getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0,0);
  await expect.poll(()=>zen.pushes.flatMap(p=>p.deletion ?? []).length,{timeout:16000}).toBe(2);
  const added = zen.pushes.flatMap(p=>p.merchant ?? []);
  expect(added).toMatchObject([{title:"Sunny Bakery"}]);
  expect(zen.pushes[0].merchant).toHaveLength(1);
  const moved = zen.pushes.flatMap(p=>p.transaction ?? []);
  expect(moved).toHaveLength(6);
  expect(moved.every(t => t.merchant === added[0].id && /^bakery-[01]-/.test(t.id))).toBe(true);
  expect(zen.pushes.flatMap(p=>p.deletion ?? []).map(d=>d.id).sort()).toEqual(["m-0","m-1"]);
  await expect.poll(()=>merges(page)).toEqual({});
});

test("Sunny Bakery — одноимённая запись вне выделения защищена от создания дубля", async ({page,zen}) => {
  directory(zen, ["SUNNY_BAKERY_", "SUNNY BAKERY", "Sunny Bakery"]);
  await connectZen(page,path);
  await select(page,"SUNNY_BAKERY_").check();
  await select(page,"SUNNY BAKERY").check();
  await bulk(page).getByRole("button", {name: "Перенести операции"}).click();
  const box = dialog(page);
  await box.getByPlaceholder("Поиск по всему справочнику…").fill("sunny bakery");
  await expect(box.getByRole("button",{name:/Создать/})).toHaveCount(0);
  await expect(box.getByText("Перенести и объединить")).toBeDisabled();
  await box.getByRole("button",{name:/Sunny Bakery/}).click();
  await expect(box.getByText("Перенести и объединить")).toBeEnabled();
  await box.getByText("Отмена").click();
  expect(zen.pushStarts).toBe(0);
});

test("создание из поиска при частичном совпадении требует выбора и подтверждения", async ({page,zen}) => {
  const box = await openDuplicateTransfer(page,zen,"manual");
  const input = box.getByPlaceholder("Поиск по всему справочнику…");
  await input.fill("Цветочная лавка");
  await expect(box.getByRole("button",{name:/Создать/})).toHaveCount(0);
  await expect(box).toContainText("Так уже называется одна из исходных записей");
  await input.fill("ЦВЕТОЧНАЯ ЛАВКА");
  await expect(box.getByRole("button",{name:"Создать и перенести"})).toBeEnabled();
  await input.fill("БУКЕТЫ");
  await expect(box.getByRole("button",{name:/Создать/})).toHaveCount(0);
  await input.fill("Буке");
  await input.press("Enter");
  await expect(box.getByText("Перенести и объединить")).toBeDisabled();
  await box.getByRole("button",{name:"Создать «Буке»"}).click();
  await expect(box.getByText("Создать и перенести")).toBeEnabled();
  await box.getByRole("button",{name:/Букеты/}).click();
  await expect(box.getByText("Перенести и объединить")).toBeEnabled();
  await input.fill("Новая лавка");
  await input.press("Enter");
  const review = dialog(page).filter({hasText:"Проверка объединения"});
  await review.getByRole("button",{name:"Отмена"}).click();
  await expect(input).toHaveValue("Новая лавка");
  expect(await merges(page)).toEqual({});
  expect((await readMeta<{created: unknown[]}>(page,"counterpartyEdits"))?.created ?? []).toEqual([]);
  expect(zen.pushStarts).toBe(0);
});

for (const both of [false, true]) {
  test("защита планов в дублях — " + (both ? "две связи" : "оставляем запись с операциями"), async ({page, zen}) => {
    directory(zen, ["Кофейня", "КОФЕЙНЯ"], 1);
    const original = zen.patchFull!;
    zen.patchFull = diff => ({...original(diff), reminder: (both ? [0,1] : [1]).map(i => ({
      ...REMINDERS[0], id: "plan-" + i, merchant: "m-" + i,
    }))});
    await connectZen(page, path);
    await setPushMode(page, "manual");
    await select(page, "Кофейня").check();
    await select(page, "КОФЕЙНЯ").check();
    await expect(bulk(page).getByRole("button",{name:"Удалить"})).toBeDisabled();
    await expect(bulk(page).getByRole("button",{name:/Перенести/})).toBeEnabled();
    await expect(bulk(page).getByRole("button",{name:"Объединить"})).toBeEnabled();
    await page.keyboard.press("Escape");
    await showDirectoryView(page, "Дубли");
    const group = matchGroups(page);
    await groupCheckbox(group).check();
    await expect(group.getByText("Связан с планом")).toHaveCount(both ? 2 : 1);
    await expect(group.getByRole("button",{name:/Перенести/})).toBeEnabled();
    await expect(group.getByRole("button",{name:"Объединить",exact:true})).toBeEnabled();
    const all = page.getByRole("button",{name:"Объединить все"});
    await expect(all).toBeEnabled();
    await expect(group.getByLabel("Оставить «Кофейня»",{exact:true})).toBeChecked();
    await expect(group.getByLabel("Оставить «КОФЕЙНЯ»",{exact:true})).toBeEnabled();
    if (!both) {
      await group.getByText("Связан с планом").click();
      await expect(dialog(page).getByLabel("Контрагент")).toHaveValue("КОФЕЙНЯ");
      await expect(dialog(page)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      await expect(checkedRows(group)).toHaveCount(2);
    }
    await all.click();
    await expect(dialog(page).getByText("1 план",{exact:true})).toHaveCount(2);
    if (shots && both) await dialog(page).screenshot({path:shots+"/merge-plans.png",animations:"disabled"});
    await dialog(page).getByRole("button",{name:"Объединить",exact:true}).click();
    await expect.poll(() => merges(page),{timeout:12000}).toEqual({"m-1":"m-0"});
    await page.reload();
    await expect(select(page,"Кофейня")).toBeVisible();
    const respond = zen.respond.bind(zen);
    zen.respond = (body,token) => {
      const result = respond(body,token);
      if (body.forceFetch?.includes("reminder")) {
        result.reminder = (both ? [0,1] : [1]).map(i => ({...REMINDERS[0],id:"plan-"+i,
          merchant: i && !zen.pushes.length ? "m-1" : "m-0"}));
      }
      return result;
    };
    await sendDirectoryChanges(page);
    expect(zen.pushes.flatMap(p => p.reminder ?? [])).toMatchObject([{id:"plan-1",merchant:"m-0"}]);
    expect(zen.pushes.at(-1)?.deletion).toMatchObject([{object:"merchant",id:"m-1"}]);
  });
}

test("планы с другого устройства блокируют удаление и перенос из очереди", async ({page,zen}) => {
  directory(zen, ["Кофейня", "Кафе", "Пекарня", "Булочная"]);
  await connectZen(page,path);
  await setPushMode(page,"manual");
  await page.evaluate(async () => {
    type S = {useCounterpartyEditsStore:{getState:() => {applyChanges:(changes:unknown) => Promise<void>}}};
    const {useCounterpartyEditsStore} = await (window as unknown as {__store:(s:string) => Promise<S>}).__store("useCounterpartyEditsStore");
    await useCounterpartyEditsStore.getState().applyChanges({
      pairs:[{id:"m-0",survivorId:"m-1"}], removeIds:["m-2","m-3"],
    });
  });
  for (const merchant of ["m-0","m-2"]) zen.cloudReminders.push({...REMINDERS[0],id:"plan-"+merchant,merchant});
  await sendDirectoryChanges(page);
  expect(zen.pushes.flatMap(p => p.deletion ?? []).map(d => d.id)).toEqual(["m-3"]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
  expect(await merges(page)).toEqual({"m-0":"m-1"});
});

test("план открывается поверх карточки и объединения без потери выбора", async ({page,zen}) => {
  directory(zen, ["Маяк","Кафе"], 1);
  const original = zen.patchFull!;
  zen.patchFull = diff => ({...original(diff), reminder:[{...REMINDERS[0], id:"plan-cafe", merchant:"m-1"}]});
  await connectZen(page,path);
  await page.getByTitle("Открыть карточку «Кафе»").click();
  async function checkPlan() {
    await dialog(page).getByText("Связан с планом").click();
    await expect(dialog(page).getByLabel("Контрагент",{exact:true})).toHaveValue("Кафе");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(1);
  }
  await checkPlan();
  await expect(dialog(page)).toContainText("Кафе");
  await page.keyboard.press("Escape");
  await select(page,"Маяк").check();
  await select(page,"Кафе").check();
  await bulk(page).getByRole("button",{name:"Объединить"}).click();
  await dialog(page).getByLabel("Оставить «Кафе»").check();
  await checkPlan();
  await expect(dialog(page).getByLabel("Оставить «Кафе»")).toBeChecked();
  await expect(checkedRows(dialog(page))).toHaveCount(2);
  expect(zen.pushStarts).toBe(0);
});
