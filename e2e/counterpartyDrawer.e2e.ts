import type { Page } from "@playwright/test";
import { test, expect, connectZen, setPushMode, type FakeZen } from "./harness";
import { fullDiff } from "./fixtures/zenAccount";
import { showDirectoryView } from "./directoryViews";

const path = "/settings?tab=operations&dictionary=counterparties";
const drawer = (page: Page) => page.getByRole("complementary");
const dialog = (page: Page) => page.getByRole("dialog");
const linkButton = (page: Page) => dialog(page).getByRole("button", {name:"Привязать к контрагенту"});
const linkPanel = (page: Page) => page.getByRole("group", {name:"Привязка операции"});
const selectAllRelated = (page: Page) => linkPanel(page).getByRole("checkbox", {
  name: /^(Выбрать все операции|Снять выбор с остальных операций)$/,
});

async function checkLinkSpacing(page: Page) {
  const card = dialog(page);
  const above = (await card.getByLabel("Сумма",{exact:true}).boundingBox())!;
  const below = (await card.getByPlaceholder("Введите или выберите из списка").boundingBox())!;
  const pill = (await linkButton(page).locator("span").boundingBox())!;
  const top = pill.y - (above.y + above.height);
  const bottom = below.y - (pill.y + pill.height);
  expect(top).toBeGreaterThan(0);
  expect(top).toBeCloseTo(bottom, 1);
}

async function applyLink(page: Page) {
  await linkButton(page).click();
  await linkPanel(page).getByRole("button",{name:/^Привязать (эту|1) операцию$/}).click();
  await expect(linkPanel(page)).toBeHidden();
}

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
  if (known) {
    if (await linkButton(page).isVisible()) await expect(linkButton(page)).toHaveAttribute("title", /Есть в справочнике/);
    else await expect(dialog(page).getByLabel("Есть в справочнике контрагентов")).toBeVisible();
  }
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
    await page.locator(".card-tray").filter({has: page.getByPlaceholder("Поиск по всем разделам…")})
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
  await showDirectoryView(page, "Все контрагенты");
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
  await showDirectoryView(page, "Все контрагенты");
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
  await expect(dialog(page).getByRole("definition")).toHaveText(["Кофейня", "1 операция", "Кофейня", "Создадим"]);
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
  await expect(linkButton(page)).toBeVisible();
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
  await showDirectoryView(page, "Все контрагенты");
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
  await showDirectoryView(page, "Все контрагенты");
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
    await page.locator(".card-tray").filter({has: page.getByPlaceholder("Поиск по всем разделам…")})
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
  const payee = drawer(page).locator('[data-cell="payee"]').filter({hasText:"Кофейня"});
  await expect(payee).toBeVisible();
  await expect(payee.locator("svg")).toHaveCount(0);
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
    const button = linkButton(page);
    await expect(button).toHaveText("");
    await expect(dialog(page).getByText("Без привязки")).toHaveCount(0);
    await button.scrollIntoViewIfNeeded();
    const before = await field.boundingBox();
    await button.click();
    const help = linkPanel(page);
    await expect(help).toContainText("Кофейня");
    await expect(help).toContainText("Привязать");
    await expect(help).toContainText("Есть в справочнике");
    await expect(help.getByRole("button",{name:"Показать"})).toHaveCount(0);
    await expect(help.getByRole("checkbox")).toHaveCount(0);
    expect(await help.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await field.boundingBox()).toEqual(before);
    if (process.env.E2E_SHOTS) {
      await page.mouse.move(0, 0);
      const box = (await help.boundingBox())!;
      const input = (await bank.boundingBox())!;
      const clip = width === 1512 ? {
        x: input.x - input.width - 30, y: Math.min(input.y - 36, box.y - 24),
        width: input.width * 2 + 48, height: box.height + 130,
      } : undefined;
      await page.screenshot({clip, path: process.env.E2E_SHOTS + "/field-" + width + ".png", animations:"disabled"});
    }
    await page.keyboard.press("Escape");
    await expect(help).toBeHidden();
    await expect(field).toHaveValue("Кофейня");
    expect(zen.pushStarts).toBe(0);
  });
}

test("прямая привязка из карточки к существующему контрагенту меняет только эту операцию", async ({page, zen}) => {
  await openSameName(page, zen);
  const card = dialog(page);
  const quick = linkButton(page);
  const field = card.getByPlaceholder("Введите или выберите из списка");
  await expect(quick).toBeVisible();
  await card.evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)));
  const before = await field.boundingBox();
  await applyLink(page);
  await checkLinkSpacing(page);
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(0,0);
    await card.screenshot({path:process.env.E2E_SHOTS+"/link-staged.png",animations:"disabled"});
  }
  await expect(quick).toHaveAttribute("title", /Есть в справочнике/);
  expect(await field.boundingBox()).toEqual(before);
  await quick.click();
  await linkPanel(page).getByRole("button",{name:"Вернуть исходного получателя"}).click();
  await expect(linkButton(page)).toBeVisible();
  await expect(field).toHaveValue("Кофейня");
  await applyLink(page);
  await card.getByRole("button",{name:"Отмена",exact:true}).click();
  await expect(drawer(page)).toContainText("Завтрак");
  await drawer(page).getByRole("button",{name:"Изменить операцию",exact:true}).click();
  await applyLink(page);
  expect(zen.pushStarts).toBe(0);
  await card.getByRole("button",{name:"Сохранить",exact:true}).click();
  await expect(drawer(page).getByText("Нет операций", {exact:true})).toBeVisible();
  await close(page);
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id:"coffee",merchant:"store",payee:"Кофейня",originalPayee:"Кофейня"},
  ]);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toEqual([]);
});

test("создание из карточки по имени получателя сохраняет выписку и оставляет вторую операцию без связи", async ({page, zen}) => {
  const title = "Аренда зала в студии «Маяк»";
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,merchant:[],transaction:["Первый платёж","Второй платёж"].map((comment,i) => ({
      ...sample, id:"rent"+i, merchant:null, payee:title, originalPayee:"RENT 42",comment,
    }))};
  };
  await connectZen(page,path);
  await setPushMode(page,"manual");
  await showDirectoryView(page,"Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  await drawer(page).locator("tbody tr").filter({hasText:"Первый платёж"})
    .getByRole("button",{name:"Изменить операцию",exact:true}).click();
  const card = dialog(page);
  const quick = linkButton(page);
  await quick.click();
  const help = linkPanel(page);
  await expect(selectAllRelated(page)).not.toBeChecked();
  await expect(help).toContainText("Создадим контрагента при сохранении");
  await expect(help).toContainText(title);
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(0,0);
    await help.evaluate(el => Promise.all(el.parentElement!.getAnimations().map(anim => anim.finished)));
    const box = (await help.boundingBox())!;
    const action = (await quick.boundingBox())!;
    const bank = (await card.getByLabel("Текст из банковской выписки (не редактируется)").boundingBox())!;
    const y = Math.min(box.y-20,action.y-16);
    const clip = {x:bank.x-bank.width-32, y, width:bank.width*2+52, height:Math.max(bank.y+bank.height,box.y+box.height)-y+22};
    await page.screenshot({clip, path:process.env.E2E_SHOTS+"/link-rent-help.png",animations:"disabled"});
  }
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(0,0);
    await card.screenshot({path:process.env.E2E_SHOTS+"/link-rent.png",animations:"disabled"});
  }
  await applyLink(page);
  await expect(quick).toHaveAttribute("title", /Создадим контрагента при сохранении/);
  await quick.click();
  await linkPanel(page).getByRole("button",{name:"Вернуть исходного получателя"}).click();
  await expect(quick).toBeVisible();
  await applyLink(page);
  await card.getByRole("button",{name:"Сохранить",exact:true}).click();
  await expect(drawer(page)).not.toContainText("Первый платёж");
  await expect(drawer(page)).toContainText("Второй платёж");
  await close(page);
  await expect(page.getByTitle("Показать операции этого получателя")).toHaveText("1");
  await send(page);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length).toBe(1);
  const added = zen.pushes.flatMap(p => p.merchant ?? []);
  expect(added).toMatchObject([{title}]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    {id:"rent0",merchant:added[0].id,payee:title,originalPayee:"RENT 42"},
  ]);
});

for (const width of [1440, 540, 320]) {
  test("выбор отдельных операций из списка до привязки, ширина " + width, async ({page,zen}) => {
    await page.setViewportSize({width,height:900});
    const payee = "Книжный магазин «Буква»";
    zen.patchFull = diff => {
      const t = diff.transaction.find(t => t.payee === "Пятёрочка")!;
      const entries = ["Заказ учебников","Доставка заказа","Набор открыток","Ежедневник","Уже привязана"];
      if (width === 320) entries[2] += " с авторскими иллюстрациями";
      return {...diff,merchant:[{id:"books",title:"Книжный",user:t.user,changed:t.changed}],
        transaction:entries.map((comment,i) => ({
          ...t,id:"books"+i,merchant:i === 4 ? "books" : null,payee,comment,
          date:["2026-05-02","2026-04-04","2026-04-17","2026-03-19","2026-04-24"][i],
          outcome:[1800,2300,1450,3200,2900][i],originalPayee:"BOOKS",
        }))};
    };
    await connectZen(page,path);
    await setPushMode(page,"manual");
    await showDirectoryView(page,"Без привязки");
    await page.getByTitle("Показать операции этого получателя").click();
    await drawer(page).getByRole("button",{name:"Изменить операцию",exact:true}).first().click();
    await expect(dialog(page).locator("textarea").first()).toHaveValue("Заказ учебников");
    await linkButton(page).click();
    const panel = linkPanel(page);
    const option = selectAllRelated(page);
    await expect(option).not.toBeChecked();
    await expect(panel.getByRole("listitem")).toHaveCount(0);
    const show = panel.getByRole("button",{name:"Показать"});
    await show.click();
    const items = panel.getByRole("listitem");
    await expect(items).toHaveCount(4);
    const current = items.first();
    const fixed = current.getByRole("checkbox");
    await expect(current).toContainText("Текущая");
    await expect(current).toContainText("Заказ учебников");
    await expect(fixed).toBeChecked();
    await expect(fixed).toBeDisabled();
    // Обычный click в Playwright ждёт, пока связанный с подписью флажок разблокируется.
    await current.getByText("Заказ учебников").click({force:true});
    await expect(fixed).toBeChecked();
    await expect(panel).toContainText("Выбрано 1 из 4");
    await expect(items.nth(1)).toContainText("Набор открыток");
    await expect(items.nth(1)).toContainText("17.04.2026");
    await expect(items.nth(1)).toContainText("Т-Банк");
    await expect(items.nth(1)).toContainText("Продукты");
    await expect(items.nth(1).locator("[data-amount-main]")).toContainText(/1.450/);
    await expect(items.last()).toContainText("Ежедневник");
    await expect(panel).not.toContainText("Уже привязана");
    await expect(option).not.toBeChecked();
    await expect(panel.getByRole("button",{name:/^Привязать (эту|1) операцию$/})).toBeVisible();
    await option.check();
    await expect(panel.getByRole("button",{name:"Привязать 4 операции"})).toBeInViewport();
    await expect(items.getByRole("checkbox",{checked:true})).toHaveCount(4);
    await expect(panel).toContainText("Выбрано 4 из 4");
    await items.nth(2).getByText("Доставка заказа").click();
    await expect(option).toBeChecked({indeterminate:true});
    await expect(panel).toContainText("Выбрано 3 из 4");
    await expect(panel.getByRole("button",{name:"Привязать 3 операции"})).toBeVisible();
    await current.scrollIntoViewIfNeeded();
    await page.mouse.move(0,0);
    await panel.evaluate(el => Promise.all(el.parentElement!.getAnimations({subtree:true}).map(a => a.finished)));
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    for (const item of await items.all()) {
      const check = (await item.getByRole("checkbox").boundingBox())!;
      const amount = (await item.locator("[data-amount-main]").boundingBox())!;
      expect(Math.abs((check.y + check.height / 2) - (amount.y + amount.height / 2))).toBeLessThanOrEqual(1);
    }
    if (process.env.E2E_SHOTS) {
      const box = (await panel.locator("..").boundingBox())!;
      const clip = width > 400 ? {x:box.x-12,y:box.y-12,width:box.width+24,height:box.height+24} : undefined;
      await page.screenshot({clip,path:process.env.E2E_SHOTS+"/link-preview-"+width+".png",animations:"disabled"});
    }
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await linkButton(page).click();
    await expect(option).not.toBeChecked();
    await expect(show).toHaveAttribute("aria-expanded","false");
    const field = dialog(page).getByPlaceholder("Введите или выберите из списка");
    const before = await field.boundingBox();
    await show.click();
    await items.nth(1).getByRole("checkbox").check();
    await items.last().getByRole("checkbox").check();
    await panel.getByRole("button",{name:"Скрыть"}).click();
    await panel.getByRole("button",{name:"Привязать 3 операции"}).click();
    await expect(panel).toBeHidden();
    const indicator = linkButton(page);
    await expect(indicator).toHaveText("3 операции");
    await expect(dialog(page).getByText("Новый контрагент",{exact:true})).toHaveCount(0);
    expect(await field.boundingBox()).toEqual(before);
    const box = (await indicator.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(before!.x + before!.width + 1);
    await checkLinkSpacing(page);
    if (process.env.E2E_SHOTS) {
      await page.mouse.move(0,0);
      const card = (await dialog(page).boundingBox())!;
      const clip = {x:card.x, y:box.y-70, width:card.width, height:width < 540 ? 260 : 190};
      await page.screenshot({clip,path:process.env.E2E_SHOTS+"/link-selected-"+width+".png",animations:"disabled"});
    }
    await indicator.click();
    await show.click();
    await expect(fixed).toBeDisabled();
    await expect(items.nth(1).getByRole("checkbox")).toBeChecked();
    await expect(items.nth(2).getByRole("checkbox")).not.toBeChecked();
    await expect(items.last().getByRole("checkbox")).toBeChecked();
    await option.click();
    await expect(option).toBeChecked();
    await option.uncheck();
    await expect(items.getByRole("checkbox",{checked:true})).toHaveCount(1);
    await expect(fixed).toBeChecked();
    await expect(panel).toContainText("Выбрано 1 из 4");
    await expect(panel.getByRole("button",{name:"Привязать 1 операцию"})).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(indicator).toHaveText("3 операции");
    expect(zen.pushStarts).toBe(0);
    if (width === 1440) {
      await dialog(page).getByRole("button",{name:"Сохранить",exact:true}).click();
      await expect(drawer(page)).toContainText("Доставка заказа");
      await expect(drawer(page)).not.toContainText("Ежедневник");
      await close(page);
      await send(page);
      await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).map(t => t.id).sort())
        .toEqual(["books0","books2","books3"]);
      const added = zen.pushes.flatMap(p => p.merchant ?? []);
      expect(added).toMatchObject([{title:payee}]);
      expect(zen.pushes.flatMap(p => p.transaction ?? []).every(t => t.merchant === added[0].id)).toBe(true);
    }
  });
}

test("длинный список до привязки догружается при прокрутке и сохраняет все операции в выборе", async ({page,zen}) => {
  await page.setViewportSize({width:390,height:740});
  await page.emulateMedia({reducedMotion:"reduce"});
  zen.patchFull = diff => {
    const t = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,merchant:[],transaction:Array.from({length:42},(_,i) => ({
      ...t,id:"many"+i,merchant:null,payee:"Пекарня",comment:"Чек "+i,
    }))};
  };
  await connectZen(page,path);
  await setPushMode(page,"manual");
  await showDirectoryView(page,"Без привязки");
  await page.getByTitle("Показать операции этого получателя").click();
  await drawer(page).getByRole("button",{name:"Изменить операцию",exact:true}).first().click();
  await linkButton(page).click();
  const panel = linkPanel(page);
  await panel.getByRole("button",{name:"Показать"}).click();
  const list = panel.getByRole("region",{name:"Операции для привязки"});
  await expect(list.getByRole("listitem")).toHaveCount(31);
  await list.focus();
  await page.keyboard.press("End");
  await expect(list.getByRole("listitem")).toHaveCount(42);
  const selectAll = selectAllRelated(page);
  await list.getByRole("checkbox").last().check();
  await expect(selectAll).toBeChecked({indeterminate:true});
  await expect(panel.getByRole("button",{name:"Привязать 2 операции"})).toBeVisible();
  await selectAll.click();
  await expect(list.getByRole("checkbox",{checked:true})).toHaveCount(42);
  await panel.getByRole("button",{name:"Привязать 42 операции"}).click();
  await expect(linkButton(page)).toHaveText("42 операции");
  await dialog(page).getByRole("button",{name:"Отмена",exact:true}).click();
  await expect(page.getByTitle("Показать операции этого получателя")).toHaveText("42");
  expect(zen.pushStarts).toBe(0);
});

for (const draft of [true,false]) {
  test("общая привязка из карточки сохраняет только привязку у второй операции и поддерживает отмену, черновик " + draft, async ({page,zen}) => {
    await setup(page,zen);
    await addDraft(page);
    await showDirectoryView(page,"Без привязки");
    await page.getByTitle("Показать операции этого получателя").click();
    const card = dialog(page);
    const bind = async () => {
      await drawer(page).locator("tbody tr").filter({hasText:draft ? "Новый чек" : "Чай"})
        .getByRole("button",{name:"Изменить операцию",exact:true}).click();
      if (draft) {
        await card.getByPlaceholder("Введите или выберите из списка").fill("Кафе у парка");
        await card.getByRole("option", {name:"Кафе у парка",exact:true}).click();
      }
      await card.locator("textarea").first().fill("Только здесь");
      await linkButton(page).click();
      const panel = linkPanel(page);
      await expect(panel).toContainText("Банк 3");
      const option = selectAllRelated(page);
      await expect(option).not.toBeChecked();
      await panel.getByRole("button",{name:"Показать"}).click();
      const list = panel.getByRole("region", {name:"Операции для привязки"});
      await expect(list.getByRole("listitem")).toHaveCount(2);
      await expect(list.getByRole("listitem").first()).toContainText("Только здесь");
      await expect(list.getByRole("checkbox").first()).toBeDisabled();
      await expect(panel).toContainText("Выбрано 1 из 2");
      await expect(list).toContainText(draft ? "Чай" : "Новый чек");
      await expect(option).not.toBeChecked();
      await option.check();
      await panel.getByRole("button",{name:"Скрыть"}).click();
      await expect(option).toBeChecked();
      await panel.getByRole("button",{name:"Привязать 2 операции",exact:true}).click();
      await expect(linkButton(page)).toHaveText("2 операции");
      await card.getByRole("button",{name:"Сохранить",exact:true}).click();
      await expect(drawer(page).getByText("Нет операций", {exact:true})).toBeVisible();
    };
    await bind();
    await page.getByRole("button",{name:"Отменить",exact:true}).click();
    await expect(drawer(page)).toContainText("Чай");
    await expect(drawer(page)).toContainText("Новый чек");
    await bind();
    await close(page);
    await send(page);
    await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length).toBe(2);
    const merchants = zen.pushes.flatMap(p => p.merchant ?? []);
    expect(merchants).toHaveLength(draft ? 0 : 1);
    const merchant = draft ? "m2" : merchants[0].id;
    expect(zen.pushes.flatMap(p => p.transaction ?? []).sort((a,b) => a.id.localeCompare(b.id))).toMatchObject([
      {id:"local",merchant,payee:"Банк 3",comment:draft ? "Только здесь" : "Новый чек"},
      {id:"tx3",merchant,payee:"Банк 3",comment:draft ? "Чай" : "Только здесь"},
    ]);
  });
}

test("явный выбор контрагента с тем же названием связывает операцию без создания дубля", async ({page, zen}) => {
  await openSameName(page, zen);
  await expect(linkButton(page)).toBeVisible();
  await dialog(page).getByPlaceholder("Введите или выберите из списка").click();
  await dialog(page).getByRole("option", {name: "Кофейня", exact: true}).click();
  await expect(linkButton(page)).toHaveAttribute("title", /Есть в справочнике/);
  await dialog(page).getByRole("button", {name: "Сохранить", exact: true}).click();
  await expect(drawer(page).getByText("Нет операций", {exact: true})).toBeVisible();
  await close(page);
  await showDirectoryView(page, "Все контрагенты");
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
  const input = page.getByPlaceholder("Поиск по всем разделам…");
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
  await showDirectoryView(page, "Все контрагенты");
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
