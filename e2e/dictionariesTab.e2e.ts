import { showDirectoryView } from "./directoryViews";
/**
 * «Справочники» в настройках открываются ровно: на большом справочнике
 * настройки категорий не перечитываются сотни раз (каждая точка категории
 * просила своё чтение — и список перерисовывался больше тысячи раз подряд),
 * а сам список вставляется, когда доиграло переключение вкладки.
 */
import type { Page } from "@playwright/test";
import { test, expect, connectZen, setPushMode } from "./harness";

async function sendDirectoryChanges(page: Page) {
  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await page.getByRole("dialog").getByRole("button", { name: "Отправить", exact: true }).click();
}

test("в справочнике виден статус каждой категории и подкатегории", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const tag = diff.tag[0]!;
    return {
      ...diff,
      tag: [
        ...diff.tag.map((t) => t.id === "tag-taxi" ? { ...t, archive: true } : t),
        { ...tag, id: "education", title: "Образование", parent: null, archive: true },
        { ...tag, id: "courses", title: "Курсы", parent: "education", archive: false },
      ],
    };
  };
  await connectZen(page, "/settings?tab=operations");
  const header = page.locator(".list-head").getByText("Статус", { exact: true });
  await expect(header).toBeVisible();
  const headerBox = (await header.boundingBox())!;
  for (const [title, status] of [
    ["Транспорт", "Активная"],
    ["Такси", "Архив"],
    ["Образование", "Архив"],
    ["Курсы", "Активная"],
  ]) {
    const row = page.getByText(title, { exact: true }).locator("xpath=../..");
    const badge = row.getByText(status, { exact: true });
    await expect(badge).toBeVisible();
    expect(await badge.evaluate((el) => el.classList.contains("rounded-full"))).toBe(true);
    expect(Math.abs((await badge.boundingBox())!.x - headerBox.x)).toBeLessThan(1);
  }
  await expect(page.locator("[data-no-category]").getByText(/^(Активная|Архив)$/)).toHaveCount(0);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/category-dictionary-status.png`, animations: "disabled" });
  }
});

test("архив и восстановление отправляются для категории и подкатегории", async ({ page, zen }) => {
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const response = respond(body, token);
    return body.tag?.length ? { ...response, serverTimestamp: body.serverTimestamp } : response;
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/settings?tab=operations");
  await setPushMode(page, "manual");
  const search = page.getByRole("textbox", { name: "Поиск категории…" });
  const help = search.locator("..").getByRole("button", { name: "Как это работает" });
  await search.fill("Транспорт");
  await expect(help).toBeVisible();
  const field = (await search.boundingBox())!;
  const hint = (await help.boundingBox())!;
  const clear = (await page.getByRole("button", { name: "Очистить поиск" }).boundingBox())!;
  expect(hint.x).toBeGreaterThanOrEqual(clear.x + clear.width);
  expect(hint.x + hint.width).toBeLessThan(field.x + field.width);
  await help.click();
  const panel = page.getByRole("dialog", { name: "Как это работает" });
  await expect(panel).toContainText("отправить в архив");
  await expect(panel).toContainText("не отправляется в Дзен-мани");
  if (process.env.E2E_SHOTS) {
    await panel.screenshot({path: process.env.E2E_SHOTS + "/category-help.png", animations: "disabled"});
  }
  await page.keyboard.press("Escape");

  const root = page.getByText("Транспорт", { exact: true }).locator("xpath=../..");
  const child = page.getByText("Такси", { exact: true }).locator("xpath=../..");
  const history = child.getByRole("button", { name: /^\d+$/ });
  const count = await history.innerText();
  const restoreRoot = root.getByRole("button", { name: "Восстановить категорию из архива" });
  const restoreChild = child.getByRole("button", { name: "Восстановить подкатегорию из архива" });
  const archiveRoot = root.getByRole("button", { name: "Архивировать категорию" });
  const emptyQueue = page.locator('button[title="Нет изменений, ожидающих отправки"]');

  await archiveRoot.click();
  await restoreRoot.click();
  await expect(emptyQueue).toHaveText("0");

  await archiveRoot.click();
  await expect(root.getByText("Архив", { exact: true })).toBeVisible();
  await expect(child.getByText("Активная", { exact: true })).toBeVisible();
  await child.getByRole("button", { name: "Архивировать подкатегорию" }).click();
  await expect(child.getByText("Архив", { exact: true })).toBeVisible();
  const review = page.locator('button[title^="Просмотреть изменения перед отправкой"]');
  await expect(review).toHaveText("2");
  await review.click();
  await expect(page.getByRole("dialog").getByText("Статус", { exact: true })).toHaveCount(2);
  await page.keyboard.press("Escape");

  await sendDirectoryChanges(page);
  await expect(emptyQueue).toHaveText("0");
  await expect(restoreRoot).toBeVisible();
  await expect(restoreChild).toBeVisible();
  expect(zen.pushes).toHaveLength(1);
  expect(zen.pushes[0].tag).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "tag-transport", archive: true, parent: null }),
    expect.objectContaining({ id: "tag-taxi", archive: true, parent: "tag-transport" }),
  ]));
  expect(zen.pushes[0].transaction ?? []).toEqual([]);
  expect(zen.pushes[0].deletion ?? []).toEqual([]);

  await page.reload();
  await expect(restoreRoot).toBeVisible();
  await expect(restoreChild).toBeVisible();
  await expect(history).toHaveText(count);
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(10, 10);
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/category-archive-actions.png`, animations: "disabled" });
  }

  await restoreRoot.click();
  await restoreChild.click();
  await sendDirectoryChanges(page);
  await expect(emptyQueue).toHaveText("0");
  await expect(root.getByText("Активная", { exact: true })).toBeVisible();
  await expect(child.getByText("Активная", { exact: true })).toBeVisible();
  expect(zen.pushes).toHaveLength(2);
  expect(zen.pushes[1].tag).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "tag-transport", archive: false }),
    expect.objectContaining({ id: "tag-taxi", archive: false }),
  ]));
  await page.reload();
  await expect(root.getByText("Активная", { exact: true })).toBeVisible();
  await expect(child.getByText("Активная", { exact: true })).toBeVisible();
  await expect(history).toHaveText(count);
});

test("статус категории остаётся в очереди, если Дзен-мани его не подтвердил", async ({ page, zen }) => {
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const response = respond(body, token);
    if (zen.pushes.length === 1 && body.tag?.length) return { ...response, tag: [] };
    return response;
  };
  await connectZen(page, "/settings?tab=operations");
  await setPushMode(page, "manual");
  const row = page.getByText("Такси", { exact: true }).locator("xpath=../..");
  await row.getByRole("button", { name: "Архивировать подкатегорию" }).click();
  await sendDirectoryChanges(page);
  await expect.poll(() => zen.pushes.length).toBe(1);
  const push = page.locator('button[title="Отправить изменения в Дзен-мани"]');
  await expect(push).toBeEnabled();
  await expect(page.locator('button[title^="Просмотреть изменения перед отправкой"]')).toHaveText("1");
  await sendDirectoryChanges(page);
  await expect(page.locator('button[title="Нет изменений, ожидающих отправки"]')).toHaveText("0");
  expect(zen.pushes[1].tag).toEqual([expect.objectContaining({ id: "tag-taxi", archive: true })]);
});

test("тип и архив меняются в карточке категории только при сохранении", async ({ page, zen }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/settings?tab=operations");
  await setPushMode(page, "manual");
  const row = page.getByRole("main").getByText("Транспорт", { exact: true }).locator("xpath=../..");
  const edit = row.getByRole("button", { name: "Изменить категорию" });
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  const archive = dialog.getByRole("button", { name: "В архив" });
  const restore = dialog.getByRole("button", { name: "Восстановить" });
  const save = dialog.getByRole("button", { name: "Сохранить" });
  const type = dialog.getByRole("group", { name: "Тип", exact: true });
  const obligation = dialog.getByRole("group", { name: "Обязательность", exact: true });
  const expense = type.getByRole("button", { name: "Расходная" });
  const income = type.getByRole("button", { name: "Доходная" });
  const emptyQueue = page.locator('button[title="Нет изменений, ожидающих отправки"]');

  await edit.click();
  await expect(status).toHaveText("Активная");
  await expect(expense).toHaveAttribute("aria-pressed", "true");
  await expect(income).toHaveAttribute("aria-pressed", "false");
  const typeSize = await type.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]);
  const obligationSize = await obligation.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]);
  expect(typeSize).toEqual(obligationSize);
  if (process.env.E2E_SHOTS) {
    await dialog.screenshot({ path: `${process.env.E2E_SHOTS}/category-editor-active.png`, animations: "disabled" });
  }
  await expense.click();
  await expect(save).toBeDisabled();
  await expense.click();
  await income.click();
  await expect(expense).toHaveAttribute("aria-pressed", "true");
  await expect(income).toHaveAttribute("aria-pressed", "true");
  await archive.click();
  await expect(status).toHaveText("Архив");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row.getByText("Активная", { exact: true })).toBeVisible();
  await expect(emptyQueue).toHaveText("0");

  await edit.click();
  await expect(income).toHaveAttribute("aria-pressed", "false");
  await income.click();
  await archive.click();
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(row.getByText("Архив", { exact: true })).toBeVisible();
  await sendDirectoryChanges(page);
  await expect(emptyQueue).toHaveText("0");
  expect(zen.pushes[0].tag).toEqual([
    expect.objectContaining({ id: "tag-transport", archive: true, showIncome: true, showOutcome: true }),
  ]);
  expect(zen.pushes[0].transaction ?? []).toEqual([]);

  await page.reload();
  await edit.click();
  await expect(status).toHaveText("Архив");
  await expect(restore).toBeVisible();
  await expect(expense).toHaveAttribute("aria-pressed", "true");
  await expect(income).toHaveAttribute("aria-pressed", "true");
  if (process.env.E2E_SHOTS) {
    await dialog.screenshot({ path: `${process.env.E2E_SHOTS}/category-editor-archived.png`, animations: "disabled" });
  }
  await restore.click();
  await save.click();
  await sendDirectoryChanges(page);
  await expect(emptyQueue).toHaveText("0");
  expect(zen.pushes[1].tag).toEqual([
    expect.objectContaining({ id: "tag-transport", archive: false, showIncome: true, showOutcome: true }),
  ]);
});

test("клик в карточке за пределами выбора значка закрывает только список", async ({ page }) => {
  await connectZen(page, "/settings?tab=operations");
  const row = page.getByText("Транспорт", { exact: true }).locator("xpath=../..");
  await row.getByRole("button", { name: "Изменить категорию" }).click();
  const dialog = page.getByRole("dialog");
  const trigger = dialog.getByRole("button", { name: "Выбрать значок" });
  const search = dialog.getByRole("textbox", { name: "Поиск значка…" });
  const name = dialog.getByRole("textbox", { name: "Название", exact: true });

  await trigger.click();
  await expect(search).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await dialog.screenshot({ path: `${process.env.E2E_SHOTS}/category-icon-picker-open.png`, animations: "disabled" });
  }
  await search.click();
  const car = dialog.getByRole("button", { name: "Автомобиль", exact: true });
  await search.fill("автом");
  await expect(car).toHaveAttribute("title", "Автомобиль");
  await search.fill("car");
  await expect(car).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  await name.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(search).toHaveCount(0);
  await expect(name).toBeFocused();
  if (process.env.E2E_SHOTS) {
    await dialog.screenshot({ path: `${process.env.E2E_SHOTS}/category-icon-picker-dismissed.png`, animations: "disabled" });
  }

  await trigger.click();
  await dialog.getByText("Значок", { exact: true }).click();
  await expect(search).toHaveCount(0);
  await expect(dialog).toBeVisible();

  await trigger.click();
  await car.click();
  await expect(dialog.getByRole("button", { name: "Автомобиль", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(search).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test("«Справочники»: настройки категорий обновляются один раз, список появляется", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const t0 = diff.tag[0]!;
    const tags = [] as typeof diff.tag;
    for (let i = 0; i < 60; i++) {
      tags.push({ ...t0, id: `big-${i}`, title: `Категория ${i}`, parent: null });
      for (let j = 0; j < 5; j++) tags.push({ ...t0, id: `big-${i}-${j}`, title: `Под ${i}.${j}`, parent: `big-${i}` });
    }
    return { ...diff, tag: [...diff.tag, ...tags] };
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/settings");
  // Как после перезагрузки: настройки категорий ещё не прочитаны.
  await page.evaluate(async () => {
    type S = { useCategoryMetaStore: { setState: (x: unknown) => void; subscribe: (f: () => void) => () => void } };
    const { useCategoryMetaStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useCategoryMetaStore");
    useCategoryMetaStore.setState({ loaded: false });
    (window as unknown as { __metaChanges: number }).__metaChanges = 0;
    useCategoryMetaStore.subscribe(() => (window as unknown as { __metaChanges: number }).__metaChanges++);
  });
  await page.getByRole("tab", { name: "Справочники" }).click();
  await expect(page.getByText("Категория 59").first()).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { __metaChanges: number }).__metaChanges)).toBeLessThanOrEqual(1);
});

test("«Справочники»: строка поиска и шапка колонок не уезжают при прокрутке", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const t0 = diff.tag[0]!;
    const tags = Array.from({ length: 120 }, (_, i) => ({ ...t0, id: `long-${i}`, title: `Категория ${i}`, parent: null }));
    const merchants = Array.from({ length: 300 }, (_, i) => ({ id: `m-${i}`, user: diff.user[0]!.id, title: `Магазин ${i}`, changed: 0 }));
    return { ...diff, tag: [...diff.tag, ...tags], merchant: [...(diff.merchant ?? []), ...merchants] as typeof diff.merchant };
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/settings?tab=operations");

  for (const sub of ["Категории", "Контрагенты"]) {
    await page.getByRole("tab", { name: new RegExp(`^${sub}`) }).click();
    const bar = page.locator("[data-sticky-toolbar]");
    await expect(bar).toBeVisible();
    await page.waitForTimeout(400);
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(400);
    const headerH = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--app-header-h")) || 0);
    const barBox = (await bar.boundingBox())!;
    // Прилипла под шапкой сервиса и видна, поиск в ней — тоже.
    expect(Math.abs(barBox.y - headerH)).toBeLessThan(2);
    await expect(bar.getByRole("searchbox").or(bar.locator("input")).first()).toBeInViewport();
    // Шапка колонок — сразу под строкой поиска.
    const head = page.locator(".list-head").first();
    const headBox = (await head.boundingBox())!;
    expect(Math.abs(headBox.y - (barBox.y + barBox.height))).toBeLessThan(2);
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/sticky-${sub}.png`, clip: { x: 0, y: 0, width: 1440, height: 320 } });
    await page.mouse.wheel(0, -6000);
    await page.waitForTimeout(300);
  }
});

test("из аналитики в справочник контрагентов, подсказка и последний дубль", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const { user, changed } = diff.transaction[0];
    return {
      ...diff,
      transaction: diff.transaction.map((tx, i) => i === 0 ? {...tx, merchant: "merchant-0"} : tx),
      merchant: ["Кофейня", "Кофейня", "Пекарня"].map((title, i) => ({
        id: `merchant-${i}`, title, user, changed,
      })),
    };
  };
  await connectZen(page, "/counterparties");
  await setPushMode(page, "manual");
  const link = page.getByRole("link", { name: "Справочник", exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveText("");
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const icon = (await link.boundingBox())!;
    expect(width - icon.x - icon.width).toBeLessThan(40);
  }
  await link.click();
  const search = page.getByPlaceholder("Поиск по всем разделам…");
  await search.fill("Кофе");
  const help = page.locator("[data-directory-summary]").getByRole("button", { name: "Как это работает" });
  await help.click();
  const panel = page.getByRole("dialog", { name: "Как это работает" });
  await expect(panel).toContainText("сколько операций к нему привязано");
  await expect(panel).toContainText("Без привязки");
  await expect(panel.getByRole("link",{name:/Подробнее в справке/})).toHaveAttribute("href","/help?p=concept-counterparty-links");
  if (process.env.E2E_SHOTS) {
    await panel.screenshot({path: process.env.E2E_SHOTS + "/cp-help.png", animations: "disabled"});
  }
  await page.keyboard.press("Escape");
  await search.clear();
  const duplicates = page.getByRole("button", { name: /^Дубли/ });
  await showDirectoryView(page, "Дубли");
  const merge = page.getByRole("button", { name: "Объединить все" });
  await expect(merge).toBeEnabled();
  await merge.click();
  await page.getByRole("dialog").getByRole("button", { name: "Объединить", exact: true }).click();
  await page.mouse.move(0, 0);
  await expect(duplicates).toContainText("0");
  await expect(merge).toBeDisabled();
  await showDirectoryView(page, "Все контрагенты");
  await expect(merge).toHaveCount(0);
  await expect(page.getByText("Пекарня", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(link).toBeVisible();
});

test("иконка в категориях открывает справочник категорий", async ({ page }) => {
  await connectZen(page, "/settings?tab=operations&dictionary=counterparties");
  await expect(page.getByPlaceholder("Поиск по всем разделам…")).toBeVisible();
  await page.goto("/categories");
  const link = page.getByTitle("Справочник категорий", { exact: true });
  await expect(link).toBeVisible();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const icon = (await link.boundingBox())!;
    expect(width - icon.x - icon.width).toBeLessThan(40);
  }
  await link.click();
  await expect(page.getByPlaceholder("Поиск категории…")).toBeVisible();
});
