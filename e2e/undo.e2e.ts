/**
 * «Отменить» вместо «Вы уверены?»: удаление и правка выполняются сразу, а
 * плашка внизу даёт их отменить. Пока плашка висит, режим «Авто» ничего не
 * отправляет — отменённое не успевает уйти в облако.
 */
import type { Page } from "@playwright/test";
import { test, expect, connectZen, setPushMode } from "./harness";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

const toastEl = (page: Page) => page.locator("[data-toast]");

async function applyBulkComment(page: Page, mode: "Заменить" | "Дополнить", text: string) {
  const bar = page.getByRole("region", { name: "Массовые действия" });
  await bar.getByRole("button", { name: "Изменить", exact: true }).click();
  const modal = page.getByRole("dialog").filter({ hasText: "Массовое изменение" });
  await modal.getByText(mode, { exact: true }).click();
  await modal.locator("textarea").fill(text);
  await modal.getByRole("button", { name: /Применить к выбранным/ }).click();
  await page.mouse.move(10, 10);
  await expect(modal).toHaveCount(0);
}

test("массовая замена: отмена во время отсчёта возвращает все комментарии до автоотправки", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "auto");
  const rows = page.locator("main .op-row");
  const before = await Promise.all([0, 1, 2].map((i) => rows.nth(i).innerText()));
  for (const i of [0, 1, 2]) await rows.nth(i).getByLabel("Выбрать операцию").check();
  await applyBulkComment(page, "Заменить", "Общая правка");
  const toast = toastEl(page);
  await expect(toast).toContainText("Изменены 3 операции");
  await expect(toast).toContainText("Автоотправка после отсчёта");
  await expect(rows.filter({ hasText: "Общая правка" })).toHaveCount(3);
  const timer = toast.getByRole("timer");
  expect(await timer.getAttribute("data-countdown")).toBe("5");
  if (process.env.E2E_SHOTS) {
    await page.waitForTimeout(300);
    await page.screenshot({
      path: process.env.E2E_SHOTS + "/bulk-undo.png",
      clip: { x: 440, y: 780, width: 560, height: 120 },
    });
  }
  await expect(timer).toHaveAttribute("data-countdown", /[12]/);
  expect(zen.pushStarts).toBe(0);
  await toast.getByRole("button", { name: "Отменить" }).click();
  await expect(toast).toContainText("Изменения отменены");
  for (const [i, text] of before.entries()) await expect(rows.nth(i)).toHaveText(text, { useInnerText: true });
  await expect(page.getByTitle(/^Просмотреть изменения перед отправкой/)).toHaveCount(0);
  await page.waitForTimeout(2500);
  expect(zen.pushStarts).toBe(0);
});

test("массовое дополнение из поиска: ⌘Z сохраняет предыдущие неотправленные правки", async ({ page }) => {
  await connectZen(page, "/search");
  await setPushMode(page, "manual");
  await page.getByPlaceholder("Слова через пробел").fill("Пятёрочка");
  const boxes = page.getByLabel("Выбрать строку", { exact: true });
  await boxes.first().check();
  await applyBulkComment(page, "Заменить", "Локальный текст");
  const previous = page.getByRole("cell", { name: "Локальный текст", exact: true });
  await expect(previous).toBeVisible();
  for (const i of [0, 1]) await boxes.nth(i).check();
  await applyBulkComment(page, "Дополнить", "ещё");
  await expect(page.getByRole("cell", { name: "Локальный текст ещё" })).toBeVisible();
  const pending = page.getByTitle(/^Просмотреть изменения перед отправкой/);
  await expect(pending).toHaveText("2");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(toastEl(page)).toContainText("Изменения отменены");
  await expect(previous).toBeVisible();
  await expect(pending).toHaveText("1");
});

test("«Просмотрено» можно отменить для всех выбранных новых операций", async ({ page }) => {
  await connectZen(page, "/transactions");
  const boxes = page.getByRole("checkbox", { name: "Выбрать операцию" });
  for (const i of [0, 1, 2]) await boxes.nth(i).check();
  const seen = page.getByRole("button", { name: /Просмотрено/ });
  await seen.click();
  await expect(seen).toHaveCount(0);
  await expect(toastEl(page)).toContainText("Просмотрено: 2 операции");
  await toastEl(page).getByRole("button", { name: "Отменить" }).click();
  await expect(seen).toContainText("(2)");
});

test("удаление: без окна-вопроса, с плашкой; «Отменить» возвращает операцию", async ({ page }) => {
  await connectZen(page, "/transactions");
  const firstText = () => page.locator(".op-row").first().innerText();
  const before = await firstText();
  await page.locator(".op-row").first().getByRole("button", { name: "Удалить операцию" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(toastEl(page)).toContainText("Операция удалена");
  await expect.poll(firstText).not.toBe(before);
  if (process.env.E2E_SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: process.env.E2E_SHOTS + "/toast.png", clip: { x: 400, y: 760, width: 640, height: 140 } });
  }

  await toastEl(page).getByRole("button", { name: "Отменить" }).click();
  await expect(toastEl(page)).toContainText("Операция восстановлена");
  await expect.poll(firstText).toBe(before);
});

test("«Авто» ждёт плашку: отменённое удаление не уходит, неотменённое — уходит после неё", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "auto");
  const del = () => page.locator(".op-row").first().getByRole("button", { name: "Удалить операцию" }).click();
  const deletions = () => zen.pushes.reduce((n, p) => n + (p.deletion?.length ?? 0), 0);

  // Удалили и передумали: за всё время плашки и после — ни одной отправки.
  await del();
  await page.waitForTimeout(3000); // дольше обычной задержки «Авто» в 2 с
  expect(deletions()).toBe(0);
  await toastEl(page).getByRole("button", { name: "Отменить" }).click();
  await page.waitForTimeout(3000);
  expect(deletions()).toBe(0);

  // Удалили и не отменили — уходит, как только плашка ушла.
  await del();
  await page.waitForTimeout(3000);
  expect(deletions()).toBe(0);
  await expect.poll(deletions, { timeout: 10_000 }).toBe(1);
});

test("правка: ⌘Enter сохраняет, «Отменить» возвращает прежнее", async ({ page }) => {
  await connectZen(page, "/transactions");
  const row = page.locator(".op-row").first();
  await row.dblclick();
  const dialog = page.getByRole("dialog");
  const comment = dialog.locator("textarea").first();
  const before = await comment.inputValue();
  await comment.fill("Проверка отмены");
  await page.keyboard.press("ControlOrMeta+Enter");

  await expect(dialog).toHaveCount(0);
  await expect(toastEl(page)).toContainText("Операция изменена");
  expect(await toastEl(page).getByRole("timer").getAttribute("data-countdown")).toBe("5");
  await expect(row).toContainText("Проверка отмены");

  // ⌘Z вне полей — то же «Отменить».
  await page.keyboard.press("ControlOrMeta+z");
  await expect(toastEl(page)).toContainText("Изменение отменено");
  await expect(row).not.toContainText("Проверка отмены");
  if (before) await expect(row).toContainText(before.slice(0, 15));
});

test("«Без категории»: «К следующей» сохраняет и открывает следующую операцию", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const base = diff.transaction[0]!;
    const uncat = (id: string, date: string, comment: string) => ({
      ...base,
      id,
      date,
      outcomeAccount: "acc-tbank",
      incomeAccount: "acc-tbank",
      outcome: 500,
      income: 0,
      tag: null,
      payee: null,
      merchant: null,
      comment,
    });
    return {
      ...diff,
      transaction: [...diff.transaction, uncat("tx-u1", "2026-10-12", "Первая"), uncat("tx-u2", "2026-10-11", "Вторая")],
    };
  };
  await connectZen(page, "/uncategorized");
  await page.locator(".op-row", { hasText: "Первая" }).getByRole("button", { name: "Открыть операцию" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("textarea").first()).toHaveValue("Первая");

  await dialog.getByRole("button", { name: "Без категории" }).click();
  await page.keyboard.type("Продукты");
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "К следующей" }).click();

  // Окно на месте — уже со второй операцией; первая ушла из списка.
  await expect(dialog.locator("textarea").first()).toHaveValue("Вторая");
  await expect(toastEl(page)).toContainText("Операция изменена");
  await expect(page.locator(".op-row", { hasText: "Первая" })).toHaveCount(0);
});

type AnyStore = { getState: () => Record<string, (...a: unknown[]) => Promise<unknown>> & { loaded: boolean } };
type StoreWindow = { __store: (n: string) => Promise<Record<string, AnyStore>> };

test("правило: удаляется без вопроса, «Отменить» возвращает его на прежнее место", async ({ page }) => {
  await connectZen(page, "/rules");
  const rule = (title: string, value: string) => ({
    enabled: true,
    title,
    join: "and",
    conditions: [{ field: "comment", op: "contains", value, caseInsensitive: true }],
    actions: [{ kind: "prependComment", value: "[магазин]" }],
  });
  await page.evaluate(async (list) => {
    const { useCategoryRulesStore } = await (window as unknown as StoreWindow).__store("useCategoryRulesStore");
    if (!useCategoryRulesStore.getState().loaded) await useCategoryRulesStore.getState().hydrate();
    await useCategoryRulesStore.getState().addMany(list);
  }, [rule("Первое", "первое"), rule("Второе", "второе"), rule("Третье", "третье")]);

  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(3);
  await rows.nth(1).getByRole("button", { name: "Удалить правило" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  await expect(toastEl(page)).toContainText("Правило удалено");

  await toastEl(page).getByRole("button", { name: "Отменить" }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText("Второе");
});

test("цель: удаляется без вопроса, «Отменить» возвращает", async ({ page }) => {
  await connectZen(page, "/goals");
  await page.evaluate(async () => {
    const { useGoalsStore } = await (window as unknown as StoreWindow).__store("useGoalsStore");
    if (!useGoalsStore.getState().loaded) await useGoalsStore.getState().hydrate();
    await useGoalsStore.getState().add({ name: "Отпуск", target: 100_000, current: 0, deadline: null });
  });
  await expect(page.getByText("Отпуск").first()).toBeVisible();
  await page.getByRole("button", { name: "Удалить цель" }).first().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(toastEl(page)).toContainText("Цель «Отпуск» удалена");
  await expect(page.getByText("Отпуск")).toHaveCount(1); // только в плашке
  await toastEl(page).getByRole("button", { name: "Отменить" }).click();
  await expect(page.locator("main").getByText("Отпуск").first()).toBeVisible();
});

test("«Откатить все»: без вопроса, «Восстановить» возвращает все неотправленные изменения", async ({ page }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  // Две правки: удаление и смена комментария.
  await page.locator(".op-row").first().getByRole("button", { name: "Удалить операцию" }).click();
  await page.locator(".op-row").first().dblclick();
  await page.getByRole("dialog").locator("textarea").first().fill("Откат и возврат");
  await page.keyboard.press("ControlOrMeta+Enter");

  // Счётчик в шапке: с правками — «Просмотреть…», без них — «Нет изменений…».
  const review = page.locator(
    'button[title^="Просмотреть изменения перед отправкой"], button[title="Нет изменений, ожидающих отправки"]'
  );
  await expect(review).toHaveText("2");
  await review.click();
  await page.getByRole("dialog").getByRole("button", { name: "Откатить все" }).click();
  await expect(toastEl(page)).toContainText("Отменены 2 изменения");
  await expect(review).toHaveText("0");

  await toastEl(page).getByRole("button", { name: "Восстановить" }).click();
  await expect(toastEl(page)).toContainText("Правки восстановлены");
  await expect(review).toHaveText("2");
});

test("неподвижный курсор над новой плашкой не задерживает автоотправку", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "auto");
  const remove = page.locator(".op-row").first().getByRole("button", { name: "Удалить операцию" });
  await page.mouse.move(720, 860);
  await remove.press("Enter");
  const toast = toastEl(page);
  await expect(toast).toContainText("Операция удалена");
  await expect(toast.locator("[data-countdown]")).toBeVisible();
  await expect.poll(() => toast.evaluate(el => el.matches(":hover"))).toBe(true);
  expect(zen.pushes).toHaveLength(0);
  await expect(toast).toHaveCount(0, { timeout: 9000 });
  await expect.poll(() => zen.pushes.length).toBe(1);
});

test("плашка: по центру снизу, над панелью выделения; отсчёт идёт и стоит на наведении", async ({ page }) => {
  await connectZen(page, "/transactions");
  // Выделили строку — внизу панель выделения; удалили другую — плашка над ней.
  await page.locator(".op-row").nth(1).click();
  const bar = page.getByRole("region", { name: "Массовые действия" });
  await expect(bar).toBeVisible();
  await page.locator(".op-row").nth(2).getByRole("button", { name: "Удалить операцию" }).click();

  const t = toastEl(page);
  await expect(t).toBeVisible();
  await page.waitForTimeout(400); // появление доиграло
  const box = (await t.boundingBox())!;
  const barBox = (await bar.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - 720)).toBeLessThan(2);
  expect(box.y + box.height).toBeLessThanOrEqual(barBox.y);
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: process.env.E2E_SHOTS + "/toast-over-bar.png", clip: { x: 360, y: 680, width: 720, height: 220 } });

  const secs = () => t.locator("[data-countdown]").getAttribute("data-countdown").then(Number);
  expect(await secs()).toBe(5);
  await expect.poll(secs, { timeout: 3000 }).toBeLessThanOrEqual(4);
  // Мышь на плашке — отсчёт стоит.
  await t.hover();
  const held = await secs();
  await page.waitForTimeout(1500);
  expect(await secs()).toBe(held);
  await page.mouse.move(10, 10);
  await expect(t).toHaveCount(0, { timeout: 8000 });
});

test("удалил → отменил → операцию удалили в Дзен-мани: копия не появляется", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  await page.locator(".op-row").first().getByRole("button", { name: "Удалить операцию" }).click();
  await expect(toastEl(page)).toContainText("Операция удалена");
  await expect(toastEl(page)).toContainText("В очереди на отправку");
  // Какую именно операцию спрятали — по списку удалённых.
  const id = await page.evaluate(async () => {
    type S = { useDeletedStore: { getState: () => { deletedIds: string[] } } };
    const { useDeletedStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useDeletedStore");
    return useDeletedStore.getState().deletedIds[0];
  });
  expect(id).toBeTruthy();
  await toastEl(page).getByRole("button", { name: "Отменить" }).click();
  await expect(toastEl(page)).toContainText("Операция восстановлена");

  // Снимок «на случай возврата» отмена забирает с собой.
  const snapshots = () =>
    page.evaluate(async () => {
      type S = { useDeletedPayloadsStore: { getState: () => { payloads: Record<string, unknown> } } };
      const { useDeletedPayloadsStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useDeletedPayloadsStore");
      return Object.keys(useDeletedPayloadsStore.getState().payloads);
    });
  await expect.poll(snapshots).toEqual([]);

  // Операцию удаляют в самом Дзен-мани; мы синхронизируемся и что-то отправляем.
  zen.cloudDeletes = [id];
  await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
  await expect(toastEl(page)).toContainText("В Дзен-мани удалена 1 операция.");
  await page.evaluate(async () => {
    type S = {
      useEditsStore: { getState: () => { setEdit: (id: string, p: unknown) => Promise<void> } };
      useZenmoneyStore: { getState: () => { pushPendingEdits: () => Promise<unknown> } };
    };
    const store = (window as unknown as { __store: (n: string) => Promise<S> }).__store;
    const { useEditsStore } = await store("useEditsStore");
    const { useZenmoneyStore } = await store("useZenmoneyStore");
    await useEditsStore.getState().setEdit("tx-0003", { comment: "что-то отправить" });
    await useZenmoneyStore.getState().pushPendingEdits();
  });
  await expect.poll(() => zen.pushes.length).toBe(1);
  // В запросе — только наша правка: удалённая в облаке операция не воскресла.
  expect(zen.pushes[0].transaction?.map((t) => t.id)).toEqual(["tx-0003"]);
});

test("«При синхронизации» тоже ждёт плашку: отменённое удаление не уходит", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "on-sync");
  const deletions = () => zen.pushes.reduce((n, p) => n + (p.deletion?.length ?? 0), 0);
  const sync = page.locator('button[title^="Синхронизация с Дзен-мани"]');

  await page.locator(".op-row").first().getByRole("button", { name: "Удалить операцию" }).click();
  await expect(toastEl(page)).toContainText("Операция удалена");
  await expect(toastEl(page)).toContainText("Отправка при синхронизации");
  const pulls = zen.pulls;
  await sync.click();
  await expect.poll(() => zen.pulls).toBeGreaterThan(pulls);
  await page.waitForTimeout(1500);
  expect(deletions()).toBe(0);
  // Передумали — удаление в облако так и не попало.
  await toastEl(page).getByRole("button", { name: "Отменить" }).first().click();
  await page.waitForTimeout(2500);
  expect(deletions()).toBe(0);
});

test("ошибка массового удаления сохраняет выбор и позволяет повторить действие", async ({ page }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  const rows = page.locator("main .op-row");
  for (const i of [0, 1]) await rows.nth(i).getByLabel("Выбрать операцию").check();
  await page.evaluate(async () => {
    type Actions = { deleteTransactionMany: (ids: string[]) => Promise<void> };
    type Data = { useDataStore: { getState(): Actions; setState(patch: Actions): void } };
    const { useDataStore } = await (window as unknown as { __store: (name: string) => Promise<Data> }).__store("useDataStore");
    const original = useDataStore.getState().deleteTransactionMany;
    useDataStore.setState({ deleteTransactionMany: async () => {
      useDataStore.setState({ deleteTransactionMany: original });
      throw new Error("test storage error");
    } });
  });
  const remove = page.getByRole("region", { name: "Массовые действия" }).getByRole("button", { name: "Удалить" });
  await remove.click();
  await expect(toastEl(page)).toHaveText("Не удалось завершить удаление. Проверьте список операций.");
  await expect(toastEl(page).getByRole("button", { name: "Отменить" })).toHaveCount(0);
  for (const i of [0, 1]) await expect(rows.nth(i).getByLabel("Выбрать операцию")).toBeChecked();
  await remove.click();
  await expect(toastEl(page)).toContainText("Удалены 2 операции");
  await expect(toastEl(page)).toContainText("В очереди на отправку");
  await toastEl(page).getByRole("button", { name: "Отменить" }).click();
  await expect(toastEl(page)).toContainText("Восстановлены 2 операции");
});
