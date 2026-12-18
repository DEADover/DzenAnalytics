import type { Page } from "@playwright/test";
import { test, expect, connectZen, setPushMode, type FakeZen } from "./harness";
import { fullDiff } from "./fixtures/zenAccount";
import { showDirectoryView } from "./directoryViews";

const path = "/settings?tab=operations&dictionary=counterparties";
const drawer = (page: Page) => page.getByRole("complementary");
const dialog = (page: Page) => page.getByRole("dialog");
const count = (page: Page, title: string) => page.locator("[data-directory-rows] > div > div")
  .filter({ has: page.getByLabel("Выбрать " + title, {exact: true}) }).getByTitle("Показать операции контрагента", {exact: true});
const close = (page: Page) => drawer(page).getByRole("button", {name: "Закрыть (Esc)"}).click();

async function setup(page: Page, zen: FakeZen, secondOrphan = false, firstTitle = "Маяк") {
  zen.patchFull = diff => {
    const t = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,
      merchant: [firstTitle, "MAYAK", "Кафе у парка"].map((title, i) => ({
        title, id: "m" + i, user: t.user, changed: t.changed,
      })),
      transaction: ["Обед", "Кофе", "Книга", "Чай"].map((comment, i) => ({
        ...t, id: "tx" + i, merchant: ["m0", secondOrphan ? null : "m0", "m1", null][i],
        payee: secondOrphan && i === 1 ? "Кофейня" : "Банк " + i, comment,
        originalPayee: [" MAYAK 01 ", "MAYAK 02", "MAYAK 01", "MAYAK 01"][i],
        tag: [i === 1 ? "tag-home" : "tag-food"],
      })),
    };
  };
  await connectZen(page, path);
  await setPushMode(page, "manual");
}

async function change(page: Page, comment: string, value: string, known = false) {
  await drawer(page).locator("tbody tr").filter({hasText: comment})
    .getByRole("button", {name: "Изменить операцию", exact: true}).click();
  await dialog(page).getByPlaceholder("Введите или выберите из списка").fill(value);
  if (process.env.E2E_SHOTS && value === "Чайная у реки") {
    await dialog(page).getByText("Место платежа", {exact:true}).click();
    await dialog(page).screenshot({path: process.env.E2E_SHOTS + "/single.png", animations:"disabled"});
  }
  if (known) await expect(dialog(page).getByLabel("Есть в справочнике контрагентов")).toBeVisible();
  await dialog(page).getByRole("button", {name: "Сохранить", exact: true}).click();
  await expect(dialog(page)).toHaveCount(0);
}

test("правка в открытом списке пересчитывает обе записи и отменяется до отправки", async ({page, zen}) => {
  await setup(page, zen);
  await expect(count(page, "Маяк")).toHaveText("2");
  await count(page, "Маяк").click();
  await change(page, "Кофе", "Кафе у парка");
  await expect(drawer(page)).not.toContainText("Кофе", {timeout: 1500});
  await expect(drawer(page)).toContainText("Обед");
  await expect(count(page, "Маяк")).toHaveText("1");
  await expect(count(page, "Кафе у парка")).toHaveText("1");
  await page.getByRole("button", {name: "Отменить", exact: true}).click();
  await expect(drawer(page)).toContainText("Кофе");
  await expect(count(page, "Маяк")).toHaveText("2");
  await expect(count(page, "Кафе у парка")).toHaveCount(0);
  await change(page, "Кофе", "Кафе у парка");
  await close(page);
  await count(page, "Кафе у парка").click();
  await expect(drawer(page)).toContainText("Кофе");
  await expect(drawer(page)).not.toContainText("Обед");
  await close(page);
  await page.reload();
  await expect(count(page, "Кафе у парка")).toHaveText("1");
  expect(zen.pushStarts).toBe(0);
});

test("разделение из карточки в боковой панели берёт текущий комментарий только для первой части", async ({page, zen}) => {
  await setup(page, zen);
  await count(page, "Маяк").click();
  await drawer(page).locator("tbody tr").filter({hasText: "Кофе"})
    .getByRole("button", {name: "Изменить операцию", exact: true}).click();
  await dialog(page).locator("textarea").fill("Кофе и десерт");
  await dialog(page).getByRole("button", {name: "Разделить операцию"}).click();
  await dialog(page).getByRole("button", {name: "Добавить часть"}).click();
  const comments = dialog(page).getByPlaceholder("Комментарий к части — необязательно");
  await expect(comments.first()).toHaveValue("Кофе и десерт");
  await expect(comments.nth(1)).toHaveValue("");
  await expect(comments.nth(2)).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toContainText("Кофе");
  await expect(drawer(page)).not.toContainText("Кофе и десерт");
  expect(zen.pushStarts).toBe(0);
});

test("массовая правка находит существующего контрагента независимо от регистра", async ({page, zen}) => {
  await setup(page, zen, false, "ALLSOFT");
  await count(page, "MAYAK").click();
  await drawer(page).getByLabel("Выбрать все операции").click();
  await page.getByRole("button", {name: "Изменить", exact: true}).click();
  const field = dialog(page).getByPlaceholder("Контрагент без изменений");
  await field.fill("ALLSOFT");
  await expect(dialog(page).getByLabel("Есть в справочнике контрагентов")).toBeVisible();
  await field.fill("AllSoft");
  await dialog(page).getByText("Контрагент", {exact: true}).click();
  await expect(dialog(page).getByLabel("Есть в справочнике контрагентов")).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await dialog(page).screenshot({path: process.env.E2E_SHOTS + "/bulk-case.png", animations: "disabled"});
  }
  await dialog(page).getByRole("button", {name: /^Применить к выбранным/}).click();
  await expect(drawer(page).getByText("Нет операций", {exact: true})).toBeVisible();
  await close(page);
  await expect(page.getByLabel("Выбрать ALLSOFT", {exact: true})).toBeVisible();
  await expect(count(page, "ALLSOFT")).toHaveText("3");
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(push => push.transaction ?? [])).toMatchObject([
    {id: "tx2", merchant: "m0", payee: "Банк 2", originalPayee: "MAYAK 01"},
  ]);
  expect(zen.pushes.flatMap(push => push.merchant ?? [])).toEqual([]);
  expect(zen.pushes.flatMap(push => push.deletion ?? [])).toEqual([]);
});

test("две правки до отправки используют одну новую запись для разных написаний", async ({page, zen}) => {
  await setup(page, zen, false, "Компания");
  await count(page, "MAYAK").click();
  await change(page, "Книга", "Allsoft");
  await close(page);
  await count(page, "Компания").click();
  await drawer(page).getByLabel("Выбрать все операции").click();
  await page.getByRole("button", {name: "Изменить", exact: true}).click();
  await dialog(page).getByPlaceholder("Контрагент без изменений").fill("AllSoft");
  await dialog(page).getByRole("button", {name: /^Применить к выбранным/}).click();
  await expect(drawer(page).getByText("Нет операций", {exact: true})).toBeVisible();
  await close(page);
  await expect(count(page, "Allsoft")).toHaveText("3");
  await send(page);
  await expect.poll(() => zen.pushes.length).toBe(2);
  const added = zen.pushes.flatMap(push => push.merchant ?? []);
  expect(added).toHaveLength(1);
  const names = new Map(added.map(m => [m.id, m.title]));
  expect(zen.pushes.flatMap(push => push.transaction ?? []).map(t =>
    [t.id, names.get(t.merchant!)]).sort()).toEqual([
    ["tx0", "Allsoft"], ["tx1", "Allsoft"], ["tx2", "Allsoft"],
  ]);
});

test("массовая правка из дублей сразу меняет список, пустые записи защищены до отправки", async ({page, zen}) => {
  await setup(page, zen);
  await showDirectoryView(page, "Дубли");
  await page.getByRole("button", {name: "Операции «Маяк»: 2 операции"}).click();
  await drawer(page).getByLabel("Выбрать все операции").click();
  await page.getByRole("button", {name: "Изменить", exact: true}).click();
  await dialog(page).getByPlaceholder("Контрагент без изменений").fill("MAYAK");
  await dialog(page).getByRole("button", {name: /^Применить к выбранным/}).click();
  await expect(drawer(page).getByText("Нет операций", {exact: true})).toBeVisible();
  await close(page);
  await expect(page.getByRole("button", {name: "Операции «Маяк»: 0 операций"})).toBeDisabled();
  await expect(page.getByRole("button", {name: "Операции «MAYAK»: 3 операции"})).toBeEnabled();
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(0, 0);
    await page.locator(".card-tray").filter({has: page.getByPlaceholder("Поиск контрагента…")})
      .screenshot({path: process.env.E2E_SHOTS + "/cp-drawer-counts.png", animations: "disabled"});
  }
  await showDirectoryView(page, "Без операций");
  await expect(page.getByLabel("Выбрать Маяк", {exact: true})).toBeDisabled();
  await expect(page.getByText("Ожидает отправки правок")).toBeVisible();
  expect(zen.pushStarts).toBe(0);
});

test("новое имя в карточке создаёт контрагента вместо свободного текста и сохраняет выписку", async ({page, zen}) => {
  await setup(page, zen);
  await showDirectoryView(page, "Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  await change(page, "Чай", "Кафе у парка");
  await expect(drawer(page).getByText("Нет операций", {exact: true})).toBeVisible();
  await close(page);
  await expect(page.getByText("Нет получателей без привязки.")).toBeVisible();
  await showDirectoryView(page, "Все записи");
  await count(page, "Кафе у парка").click();
  await change(page, "Чай", "Чайная у реки");
  await expect(count(page, "Чайная у реки")).toHaveText("1");
  await page.getByRole("button", {name: "Отменить", exact: true}).click();
  await expect(count(page, "Чайная у реки")).toHaveCount(0);
  await expect(drawer(page)).toContainText("Чай");
  await change(page, "Чай", "Чайная у реки");
  await close(page);
  await showDirectoryView(page, "Без привязки");
  await expect(page.getByText("Нет получателей без привязки.")).toBeVisible();
  await send(page);
  await expect.poll(() => zen.pushes.length).toBe(2);
  const added = zen.pushes[0].merchant!;
  expect(added).toMatchObject([{title:"Чайная у реки"}]);
  expect(zen.pushes[1].transaction).toMatchObject([
    {id:"tx3", merchant:added[0].id, payee:"Банк 3", originalPayee:"MAYAK 01"},
  ]);
});

test("после отправки нет двойного учёта, а бывший контрагент доступен для очистки", async ({page, zen}) => {
  await setup(page, zen);
  await count(page, "MAYAK").click();
  await change(page, "Книга", "Маяк");
  await close(page);
  await expect(count(page, "Маяк")).toHaveText("3");
  await showDirectoryView(page, "Без операций");
  const old = page.getByLabel("Выбрать MAYAK", {exact: true});
  await expect(old).toBeDisabled();
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length).toBe(1);
  await expect(old).toBeEnabled();
  await showDirectoryView(page, "Все записи");
  await expect(count(page, "Маяк")).toHaveText("3");
  await count(page, "Маяк").click();
  await expect(drawer(page).getByRole("button", {name: "Изменить операцию"})).toHaveCount(3);
  await expect(drawer(page)).toContainText("Книга");
});

async function send(page: Page) {
  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await dialog(page).getByRole("button", {name: "Отправить", exact: true}).click();
}

test("после ухода выделенной строки из получателей следующий выбор относится только к видимым строкам", async ({page, zen}) => {
  await setup(page, zen, true);
  await showDirectoryView(page, "Без привязки");
  await page.getByLabel("Выбрать «Банк 3»").check();
  await page.locator("[data-directory-rows] > div > div").filter({hasText: "Банк 3"})
    .getByTitle("Показать операции этого получателя").click();
  await change(page, "Чай", "Маяк");
  await close(page);
  await expect(page.getByLabel("Выделить все", {exact: true})).toHaveCount(0);
  await expect(page.getByRole("region", {name: "Массовые действия"})).toHaveCount(0);
  await page.getByRole("button", {name: /^Создать контрагента «Кофейня»/}).click();
  await expect(dialog(page)).toContainText("«Кофейня» и привяжем к нему 1 операцию.");
  await expect(dialog(page)).not.toContainText("Банк 3");
  expect(zen.pushStarts).toBe(0);
});

async function addDraft(page: Page) {
  const tx = fullDiff(100).transaction.find(t => t.payee === "Пятёрочка")!;
  await page.evaluate(async draft => {
    type Stores = {
      useDraftsStore: {getState: () => {add: (tx: typeof draft) => Promise<void>}};
      useDataStore: {getState: () => {refresh: () => Promise<void>}};
    };
    const load = (window as unknown as {__store: (n: string) => Promise<Stores>}).__store;
    await (await load("useDraftsStore")).useDraftsStore.getState().add(draft);
    await (await load("useDataStore")).useDataStore.getState().refresh();
  }, {...tx, id: "local", merchant: null, payee: "Банк 3", comment: "Новый чек"});
}

test("правка комментария в черновике не создаёт контрагента из получателя", async ({page, zen}) => {
  await setup(page, zen);
  await addDraft(page);
  await showDirectoryView(page, "Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  await drawer(page).locator("tbody tr").filter({hasText: "Новый чек"})
    .getByRole("button", {name: "Изменить операцию", exact: true}).click();
  await expect(dialog(page).getByText("Без привязки", {exact: true})).toBeVisible();
  await dialog(page).locator("textarea").first().fill("Другой чек");
  await dialog(page).getByRole("button", {name: "Сохранить", exact: true}).click();
  await expect(drawer(page)).toContainText("Другой чек");
  await close(page);
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id: "local", merchant: null, payee: "Банк 3", comment: "Другой чек"},
  ]);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toEqual([]);
});

test("отмена одиночной правки черновика возвращает получателя и убирает нового контрагента", async ({page, zen}) => {
  await setup(page, zen);
  await addDraft(page);
  await showDirectoryView(page, "Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  await change(page, "Новый чек", "Чайная у моря");
  await expect(drawer(page)).not.toContainText("Новый чек");
  await page.getByRole("button", {name: "Отменить", exact: true}).click();
  await expect(drawer(page)).toContainText("Новый чек");
  await close(page);
  await showDirectoryView(page, "Все записи");
  await expect(page.getByLabel("Выбрать Чайная у моря")).toHaveCount(0);
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id: "local", merchant: null, payee: "Банк 3"},
  ]);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toEqual([]);
});

test("правка черновика из списка выбирает переименованного контрагента без дубля", async ({page, zen}) => {
  await setup(page, zen);
  await addDraft(page);
  await page.getByText("Кафе у парка", {exact: true}).dblclick();
  await dialog(page).getByLabel("Название").fill("Кафе у озера");
  await dialog(page).getByText("Сохранить").click();
  await showDirectoryView(page, "Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  await change(page, "Новый чек", "Кафе у озера", true);
  await expect(drawer(page)).not.toContainText("Новый чек");
  await expect(drawer(page)).toContainText("Чай");
  await close(page);
  await showDirectoryView(page, "Все записи");
  await expect(count(page, "Кафе у озера")).toHaveText("1");
  await count(page, "Кафе у озера").click();
  await expect(drawer(page).locator("tbody")).toContainText("Кафе у озера");
  await close(page);
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id: "local", merchant: "m2", comment: "Новый чек"},
  ]);
  expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.id)).toEqual(["m2"]);
});

test("привязка общей строки выписки обновляет черновик и обычную операцию в одной отправке", async ({page, zen}) => {
  await setup(page, zen);
  await addDraft(page);
  await showDirectoryView(page, "Без привязки");
  await expect(page.getByTitle("Показать операции этого получателя")).toHaveText("2");
  await page.getByRole("button", {name: /^Создать контрагента «Банк 3»/}).click();
  await dialog(page).getByRole("button", {name: "Создать и привязать"}).click();
  await page.mouse.move(0, 0);
  await expect(page.getByText("Нет получателей без привязки.")).toBeVisible();
  await page.reload();
  await expect(count(page, "Банк 3")).toHaveText("2");
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length).toBe(2);
  const created = zen.pushes.flatMap(p => p.merchant ?? []);
  expect(created).toHaveLength(1);
  expect(zen.pushes.flatMap(p => p.transaction ?? []).sort((a,b) => a.id.localeCompare(b.id))).toMatchObject([
    {id: "local", merchant: created[0].id, comment: "Новый чек", payee: "Банк 3"},
    {id: "tx3", merchant: created[0].id, comment: "Чай", payee: "Банк 3"},
  ]);
  await expect(count(page, "Банк 3")).toHaveText("2");
});

test("контрагент переименован до отправки — новое имя сохраняет ссылку и строку выписки", async ({page, zen}) => {
  await setup(page, zen);
  await page.getByText("Кафе у парка", {exact: true}).dblclick();
  await dialog(page).getByLabel("Название").fill("Кафе у озера");
  await dialog(page).getByText("Сохранить").click();
  await count(page, "Маяк").click();
  await change(page, "Кофе", "Кафе у озера", true);
  await close(page);
  await expect(count(page, "Кафе у озера")).toHaveText("1", {timeout: 2000});
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id: "tx1", merchant: "m2", payee: "Банк 1"},
  ]);
  await expect(count(page, "Кафе у озера")).toHaveText("1");
});

test("повторная смена контрагента и отмена возвращают предыдущую локальную привязку", async ({page, zen}) => {
  await setup(page, zen);
  await count(page, "Маяк").click();
  await change(page, "Кофе", "Кафе у парка");
  await close(page);
  await count(page, "Кафе у парка").click();
  await change(page, "Кофе", "MAYAK");
  await expect(count(page, "MAYAK")).toHaveText("2");
  await page.getByRole("button", {name: "Отменить", exact: true}).last().click();
  await expect(drawer(page)).toContainText("Кофе");
  await expect(count(page, "Маяк")).toHaveText("1");
  await expect(count(page, "MAYAK")).toHaveText("1");
  await expect(count(page, "Кафе у парка")).toHaveText("1");
  await close(page);
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id: "tx1", merchant: "m2", payee: "Банк 1"},
  ]);
});

test("после перехода к похожим операциям пересчёт справочника не подменяет список", async ({page, zen}) => {
  await setup(page, zen);
  await count(page, "MAYAK").click();
  await drawer(page).getByRole("button", {name: /^По категории/}).click();
  await change(page, "Книга", "Маяк");
  await expect(count(page, "Маяк")).toHaveText("3");
  await expect(drawer(page)).toContainText("Похожие операции");
  await expect(drawer(page)).toContainText("Обед");
  await expect(drawer(page)).toContainText("Книга");
  expect(zen.pushStarts).toBe(0);
});

test("объединение и его отмена пересчитывают открываемый список с учётом ручного переноса", async ({page, zen}) => {
  await setup(page, zen);
  await count(page, "Маяк").click();
  await change(page, "Кофе", "Кафе у парка");
  await close(page);
  await page.getByLabel("Выбрать Маяк", {exact: true}).check();
  await page.getByLabel("Выбрать MAYAK", {exact: true}).check();
  await page.getByRole("region", {name: "Массовые действия"}).getByText("Объединить").click();
  await dialog(page).getByLabel("Оставить «MAYAK»").check();
  await dialog(page).getByText("Объединить (2)").click();
  await dialog(page).filter({hasText:"Проверка объединения"}).getByRole("button",{name:"Объединить",exact:true}).click();
  await page.mouse.move(0, 0);
  await expect(count(page, "MAYAK")).toHaveText("2");
  await expect(count(page, "Маяк")).toHaveCount(0);
  if (process.env.E2E_SHOTS) {
    await page.locator(".card-tray").filter({has: page.getByPlaceholder("Поиск контрагента…")})
      .screenshot({path: process.env.E2E_SHOTS + "/cp-merge-counts.png", animations: "disabled"});
  }
  await count(page, "MAYAK").click();
  await expect(drawer(page)).toContainText("Обед");
  await expect(drawer(page)).toContainText("Книга");
  await expect(drawer(page)).not.toContainText("Кофе");
  await close(page);
  await page.getByRole("button", {name: "Отменить объединение"}).click();
  await expect(count(page, "Маяк")).toHaveText("1");
  await expect(count(page, "MAYAK")).toHaveText("1");
  await expect(count(page, "Кафе у парка")).toHaveText("1");
  expect(zen.pushStarts).toBe(0);
});

test("при смене режима отправки во время отсчёта привязка отменяется", async ({page, zen}) => {
  await setup(page, zen);
  await showDirectoryView(page, "Без привязки");
  await page.getByRole("button", {name: /^Создать контрагента «Банк 3»/}).click();
  await dialog(page).getByRole("button", {name: "Создать и привязать"}).click();
  await page.mouse.move(0, 0);
  await setPushMode(page, "auto");
  await expect(page.locator("[data-toast]")).toHaveText("Привязка отменена из-за смены режима отправки. Проверьте режим в настройках и повторите привязку.");
  await expect(page.getByTitle("Показать операции этого получателя")).toHaveText("1");
  expect(zen.pushStarts).toBe(0);
});

async function openSameName(page: Page, zen: FakeZen) {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff, merchant: [{id: "store", title: "Кофейня", user: sample.user, changed: sample.changed}],
      transaction: [{...sample, id: "coffee", merchant: null, payee: "Кофейня", originalPayee: "Кофейня", comment: "Завтрак"}]};
  };
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await showDirectoryView(page, "Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  await drawer(page).getByRole("button", {name: "Изменить операцию", exact: true}).click();
}

for (const width of [1512, 390, 320]) {
  test("подсказка объясняет заполненное поле без связи и не меняет операцию, ширина " + width, async ({page, zen}) => {
    await page.setViewportSize({width, height: 860});
    await openSameName(page, zen);
    const field = dialog(page).getByPlaceholder("Введите или выберите из списка");
    const bank = dialog(page).getByLabel("Текст из банковской выписки (не редактируется)");
    await expect(field).toHaveValue("Кофейня");
    await expect(bank).toHaveValue("Кофейня");
    const name = "Почему поле заполнено, а привязки нет?";
    const button = dialog(page).getByRole("button", { name });
    await button.scrollIntoViewIfNeeded();
    const before = await field.boundingBox();
    await button.click();
    const help = page.getByRole("dialog", {name});
    await expect(help).toContainText("«Кофейня»");
    await expect(help).toContainText("Выберите контрагента из списка");
    expect(await field.boundingBox()).toEqual(before);
    if (process.env.E2E_SHOTS) {
      await page.mouse.move(0, 0);
      const box = (await help.boundingBox())!;
      const input = (await bank.boundingBox())!;
      const clip = width === 1512 ? {
        x: box.x - 12, y: box.y - 12,
        width: input.x + input.width - box.x + 24, height: input.y + input.height - box.y + 24,
      } : undefined;
      await page.screenshot({clip, path: process.env.E2E_SHOTS + "/field-" + width + ".png", animations:"disabled"});
    }
    await page.keyboard.press("Escape");
    await expect(help).toBeHidden();
    await expect(field).toHaveValue("Кофейня");
    expect(zen.pushStarts).toBe(0);
  });
}

test("явный выбор контрагента с тем же названием связывает операцию без создания дубля", async ({page, zen}) => {
  await openSameName(page, zen);
  await expect(dialog(page).getByText("Без привязки", { exact: true })).toBeVisible();
  await dialog(page).getByPlaceholder("Введите или выберите из списка").click();
  await dialog(page).getByRole("option", {name: "Кофейня", exact: true}).click();
  await expect(dialog(page).getByLabel("Есть в справочнике контрагентов")).toBeVisible();
  await dialog(page).getByRole("button", {name: "Сохранить", exact: true}).click();
  await expect(drawer(page).getByText("Нет операций", {exact: true})).toBeVisible();
  await close(page);
  await showDirectoryView(page, "Все записи");
  await expect(count(page, "Кофейня")).toHaveText("1");
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id: "coffee", merchant: "store", payee: "Кофейня", comment: "Завтрак"},
  ]);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toEqual([]);
});

test("правка только комментария не привязывает совпавшее название из выписки", async ({page, zen}) => {
  await openSameName(page, zen);
  await expect(dialog(page).getByPlaceholder("Введите или выберите из списка")).toHaveValue("Кофейня");
  await dialog(page).locator("textarea").fill("Второй завтрак");
  await dialog(page).getByRole("button", {name: "Сохранить", exact: true}).click();
  await expect(drawer(page)).toContainText("Второй завтрак");
  await close(page);
  await expect(page.getByTitle("Показать операции этого получателя")).toHaveText("1");
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id: "coffee", merchant: null, payee: "Кофейня", comment: "Второй завтрак"},
  ]);
});

test("очистка свободного получателя убирает строку, отмена возвращает её без привязки", async ({page, zen}) => {
  await setup(page, zen);
  await showDirectoryView(page, "Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  await change(page, "Чай", "");
  await expect(drawer(page).getByText("Нет операций", {exact: true})).toBeVisible();
  await page.getByRole("button", {name: "Отменить", exact: true}).click();
  await expect(drawer(page)).toContainText("Чай");
  await close(page);
  await expect(page.getByTitle("Показать операции этого получателя")).toHaveText("1");
  expect(zen.pushStarts).toBe(0);
});

test("на 1500 контрагентах и 12000 операциях правка сохраняет поиск и сразу меняет состав", async ({page, zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const merchant = Array.from({length: 1500}, (_, i) => ({
      title: "Магазин " + i, id: "m" + i, user: sample.user, changed: sample.changed,
    }));
    return {...diff, merchant, transaction: Array.from({length: 12000}, (_, i) => ({
      ...sample, id: "tx" + i, merchant: merchant[i % merchant.length].id,
      payee: "Выписка " + i, comment: "Покупка №" + i + ".",
    }))};
  };
  await connectZen(page, path);
  await setPushMode(page, "manual");
  const input = page.getByPlaceholder("Поиск контрагента…");
  await input.fill("Магазин 149");
  await expect(count(page, "Магазин 1499")).toHaveText("8");
  await count(page, "Магазин 1499").click();
  const search = drawer(page).getByPlaceholder(/^Поиск по получателю/);
  await search.fill("Покупка №1499.");
  await change(page, "Покупка №1499.", "Магазин 1498");
  await expect(count(page, "Магазин 1499")).toHaveText("7", {timeout: 2000});
  await expect(count(page, "Магазин 1498")).toHaveText("9");
  await expect(search).toHaveValue("Покупка №1499.");
  await expect(drawer(page)).not.toContainText("Покупка №1499.");
  await close(page);
  await expect(input).toHaveValue("Магазин 149");
  await count(page, "Магазин 1498").click();
  await expect(drawer(page)).toContainText("Покупка №1499.");
  expect(zen.pushStarts).toBe(0);
});

test("счётчики карточки открывают только свои операции и сохраняют отбор после правки и отмены", async ({page, zen}) => {
  await page.setViewportSize({width:1512,height:900});
  await setup(page, zen);
  const card = page.getByRole("dialog", {name:"Карточка контрагента"});
  const open = async (title = "Маяк") => {
    await page.getByTitle("Открыть карточку «" + title + "»", {exact:true}).click();
    await expect(card).toBeVisible();
  };
  const drill = async (name:string, expected:string[]) => {
    await card.getByRole("button", {name, exact:true}).click();
    await expect(card).toHaveCount(0);
    const rows = drawer(page).locator("tbody tr").filter({hasText:/Обед|Кофе|Книга|Чай/});
    await expect(rows).toHaveCount(expected.length);
    for (const comment of expected) await expect(rows.filter({hasText:comment})).toHaveCount(1);
  };
  await open();
  if (process.env.E2E_SHOTS) await card.screenshot({path:process.env.E2E_SHOTS+"/cp-card-links.png",animations:"disabled"});
  await drill("2 операции · Контрагент «Маяк»", ["Обед","Кофе"]);
  await close(page);
  await open();
  await drill("1 операция · Категория «Дом»", ["Кофе"]);
  await close(page);
  await open();
  await drill("1 операция · Название в выписке «MAYAK 01»", ["Обед"]);
  await change(page, "Обед", "Кафе у парка");
  await expect(drawer(page).getByText("Нет операций", {exact:true})).toBeVisible();
  await page.getByRole("button", {name:"Отменить", exact:true}).click();
  await expect(drawer(page)).toContainText("Обед");
  await expect(drawer(page)).not.toContainText("Кофе");
  await close(page);
  await open();
  await drill("1 операция · Контрагент «MAYAK»", ["Книга"]);
  await close(page);
  await open("Кафе у парка");
  await expect(card.getByText("0 операций", {exact:true})).toBeVisible();
  await expect(card.getByRole("button",{name:/^0 операций/})).toHaveCount(0);
  await expect(card.getByRole("button",{name:"Показать операции"})).toBeDisabled();
  expect(zen.pushStarts).toBe(0);
});


test("массовая правка из Drawer создаёт одного контрагента для черновика и обычной операции", async ({page, zen}) => {
  await setup(page, zen);
  await addDraft(page);
  await showDirectoryView(page, "Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  async function assign() {
    await drawer(page).getByLabel("Выбрать все операции").click();
    await page.getByRole("button", {name: "Изменить", exact: true}).click();
    const field = dialog(page).getByPlaceholder("Контрагент без изменений");
    await field.fill("Чайная у реки");
    await dialog(page).getByText("Контрагент", {exact:true}).click();
    await expect(dialog(page).getByText("Новый контрагент", {exact:true})).toBeVisible();
    if (process.env.E2E_SHOTS) {
      await dialog(page).screenshot({path: process.env.E2E_SHOTS + "/bulk.png", animations:"disabled"});
    }
    await dialog(page).getByRole("button", {name: /^Применить к выбранным/}).click();
    await expect(drawer(page).getByText("Нет операций", {exact:true})).toBeVisible();
  }
  await assign();
  await page.getByRole("button", {name:"Отменить", exact:true}).click();
  await expect(drawer(page)).toContainText("Чай");
  await expect(drawer(page)).toContainText("Новый чек");
  await close(page);
  await showDirectoryView(page, "Все записи");
  await expect(page.getByLabel("Выбрать Чайная у реки")).toHaveCount(0);
  await showDirectoryView(page, "Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  await assign();
  await close(page);
  await page.reload();
  await expect(count(page, "Чайная у реки")).toHaveText("2");
  await send(page);
  await expect.poll(() => zen.pushes.length).toBe(2);
  const added = zen.pushes[0].merchant!;
  expect(added).toMatchObject([{title:"Чайная у реки"}]);
  expect(zen.pushes[1].transaction?.map(t => [t.id,t.merchant,t.payee]).sort()).toEqual([
    ["local",added[0].id,"Банк 3"], ["tx3",added[0].id,"Банк 3"],
  ]);
});

for (const affected of [false, true]) {
  test(affected ? "во время привязки изменили выбранную операцию — причина отмены видна" :
    "обновление другой операции при синхронизации не отменяет привязку", async ({page, zen}) => {
    await setup(page, zen);
    await showDirectoryView(page, "Без привязки");
    await page.getByRole("button", {name: /^Создать контрагента «Банк 3»/}).click();
    await dialog(page).getByRole("button", {name: "Создать и привязать"}).click();
    const notice = page.locator("[data-toast]");
    await expect(notice).toContainText("После отсчёта");
    await notice.hover();
    const base = fullDiff(Math.floor(Date.now() / 1000));
    const row = zen.patchFull!(base).transaction[affected ? 3 : 0];
    zen.cloudEdits.push({ id: base.transaction[0].id, patch: {...row, comment:"С другого устройства"} });
    const pulls = zen.pullStarts;
    await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
    await expect.poll(() => zen.pullStarts).toBeGreaterThan(pulls);
    await expect(notice).toContainText(affected ? "Привязка отменена" : "Привязана 1 операция", {timeout: 12000});
    await expect(page.getByTitle("Показать операции этого получателя")).toHaveCount(affected ? 1 : 0);
    if (affected) {
      await expect(notice).toContainText("Операции изменились. Проверьте выбор и повторите привязку.");
      if (process.env.E2E_SHOTS) {
        await notice.screenshot({path:process.env.E2E_SHOTS + "/binding.png", animations:"disabled"});
      }
      await page.getByRole("button", {name: /^Создать контрагента «Банк 3»/}).click();
      await dialog(page).getByRole("button", {name: "Создать и привязать"}).click();
      await expect(notice).toContainText("Привязана 1 операция", {timeout: 12000});
      await expect(page.getByTitle("Показать операции этого получателя")).toHaveCount(0);
    }
    expect(zen.pushStarts).toBe(0);
  });
}
