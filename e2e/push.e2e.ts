/**
 * Отправка правок в Дзен-мани — что и когда уходит в облако.
 */
import type { Page } from "@playwright/test";
import { test, expect, connectZen, FAKE_TOKEN, setPushMode } from "./harness";

/** Поправить план «Продуктов» на октябрь в «Бюджет → Год» — как человек. */
async function editFoodPlan(page: Page, amount: string) {
  await page.goto("/budgets");
  await page.getByRole("button", { name: "Год", exact: true }).click();
  await page.getByRole("button", { name: /^Изменить план: Продукты · / }).first().click();
  await page.getByLabel(/^План на октябрь/).fill(amount);
  await page.getByRole("button", { name: /Сохранить/ }).click();
}

test.describe("правка одних только планов", () => {
  test("в «Вручную» видна в очереди и уходит по кнопке (#113)", async ({ page, zen }) => {
    zen.patchFull = (diff) => {
      const firstFoodExpense = diff.transaction.find(
        (t) => t.tag?.[0] === "tag-food" && t.date.startsWith("2026-10") && t.outcome > 0 && t.income === 0
      );
      return {
        ...diff,
        transaction: diff.transaction.map((t) =>
          t === firstFoodExpense ? { ...t, outcome: t.outcome + 0.6 } : t
        ),
      };
    };
    await connectZen(page);
    await setPushMode(page, "manual");
    await editFoodPlan(page, "31000,25");
    const plan = page.getByRole("button", { name: /^Изменить план: Продукты · / }).first();
    await expect(plan).toHaveText("31 000");
    const planCell = plan.locator("..");
    const factCell = planCell.locator("xpath=following-sibling::td[1]");
    const diffCell = planCell.locator("xpath=following-sibling::td[2]");
    const cellAmount = async (cell: typeof factCell) =>
      Number((await cell.innerText()).replace(/\s/g, "").replace(",", "."));
    await expect.poll(async () => cellAmount(diffCell)).toBe(31_000 - (await cellAmount(factCell)));
    await page.evaluate(async () => {
      type DisplayStore = { useDisplayStore: { getState: () => { setFractionDigits: (value: number) => Promise<void> } } };
      const store = (window as unknown as { __store: (name: string) => Promise<DisplayStore> }).__store;
      await (await store("useDisplayStore")).useDisplayStore.getState().setFractionDigits(2);
    });
    await expect(plan).toHaveText("31 000,25");
    await expect(factCell).toHaveText(/,60$/);
    await expect.poll(async () => cellAmount(diffCell)).toBeCloseTo(31_000.25 - (await cellAmount(factCell)), 2);
    await plan.click();
    await expect(page.getByLabel(/^План на октябрь/)).toHaveValue("31000,25");
    await page.keyboard.press("Escape");

    const review = page.locator('button[title^="Просмотреть изменения перед отправкой"]');
    await expect(review).toHaveText("1");
    await review.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Бюджет", { exact: true })).toBeVisible();
    await expect(dialog.getByText(/Расходы · Октябрь 2026 · План \u2060?31\s000,25/)).toBeVisible();
    await page.keyboard.press("Escape");

    await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
    await page.getByRole("dialog").getByRole("button", { name: "Отправить" }).click();

    await expect.poll(() => zen.pushes.length).toBe(1);
    expect(zen.pushes[0].budget).toEqual([
      expect.objectContaining({ tag: "tag-food", date: "2026-10-01", outcome: 31_000.25, outcomeLock: true }),
    ]);
    await expect(page.locator('button[title="Нет изменений, ожидающих отправки"]')).toHaveText("0");
  });

  test("в «При синхронизации» уходит со следующей синхронизацией", async ({ page, zen }) => {
    await connectZen(page);
    await setPushMode(page, "on-sync");
    await editFoodPlan(page, "27500");

    await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
    await expect.poll(() => zen.pushes.length).toBe(1);
    expect(zen.pushes[0].budget?.[0]).toMatchObject({ tag: "tag-food", outcome: 27_500 });
  });

  test("в «Выключено» не уходит никуда", async ({ page, zen }) => {
    await connectZen(page);
    await editFoodPlan(page, "40000");
    await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
    await expect.poll(() => zen.pulls).toBeGreaterThan(1);
    expect(zen.pushes).toHaveLength(0);
  });
});

test("отправка правок доступна рядом с загрузкой после подключения Дзен-мани", async ({ page, zen }) => {
  await page.setViewportSize({ width: 1512, height: 900 });
  const screenshotDir = process.env.E2E_SHOTS;
  await page.goto("/settings?tab=source&source=api");
  const source = page.getByRole("region", { name: "Источник данных", exact: true });
  const pushMode = source.getByRole("button", { name: "Отправка правок в Дзен-мани", exact: true });
  const send = source.getByRole("button", { name: "Отправить в облако", exact: true });
  const debug = page.getByRole("region", { name: "Отладка" });
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  const diagnostics = debug.locator("summary").filter({ hasText: "Диагностика синхронизации" });
  const csv = source.getByRole("tab", { name: /CSV/ });
  const api = source.getByRole("tab", { name: /^Дзен-мани/ });
  await expect(source.getByText(/Подключите аккаунт/)).toBeVisible();
  await expect(pushMode).toHaveCount(0);
  await expect(journal).toBeHidden();
  await expect(debug).toBeHidden();
  if (screenshotDir) await page.screenshot({ fullPage: true, animations: "disabled", path: `${screenshotDir}/source-disconnected.png` });

  await csv.click();
  await expect(source.getByText("Импорт из CSV", { exact: true })).toBeVisible();
  if (screenshotDir) await page.screenshot({ fullPage: true, animations: "disabled", path: `${screenshotDir}/source-csv.png` });
  await api.click();
  const tokenAccess = source.getByText("Войти по токену", { exact: true });
  if (await tokenAccess.isVisible()) await tokenAccess.click();
  await source.getByPlaceholder("Вставьте токен").fill(FAKE_TOKEN);
  await source.getByRole("button", { name: "Подключить", exact: true }).click();
  const sync = source.getByRole("button", { name: "Синхронизировать", exact: true });
  await expect(sync).toBeEnabled();
  await expect(pushMode).toHaveText("Выключена");
  await expect(send).toBeHidden();
  await expect(journal).toBeVisible();
  await expect(diagnostics).toBeVisible();
  await expect(source.getByRole("button", { name: "Копия облака перед отправкой" })).toBeHidden();
  const pulls = zen.pulls;
  await sync.click();
  await expect.poll(() => zen.pulls).toBeGreaterThan(pulls);
  await expect(sync).toBeEnabled();
  expect(zen.pushes).toHaveLength(0);
  await page.reload();
  await expect(pushMode).toHaveText("Выключена");
  const schedule = source.getByRole("switch", { name: "Частота синхронизации" });
  const interval = source.locator('[data-tour="autosync"]').getByRole("spinbutton");
  await expect(schedule).not.toBeChecked();
  await expect(interval).toBeHidden();
  if (screenshotDir) await page.screenshot({ fullPage: true, animations: "disabled", path: `${screenshotDir}/source-connected.png` });
  await schedule.click();
  await interval.fill("5");
  await pushMode.click();
  await page.getByRole("option", { name: "Авто", exact: true }).click();
  await expect(pushMode).toHaveText("Авто");
  await page.reload();
  await expect(schedule).toBeChecked();
  await expect(interval).toHaveValue("5");
  await expect(source.getByText("Интервал", { exact: true })).toHaveCount(0);
  await expect(source.getByRole("link", { name: "Облачные снимки" })).toHaveCount(0);
  await expect(pushMode).toHaveText("Авто");
  const frequency = source.locator('[data-tour="autosync"]');
  const snapshot = source.getByRole("button", { name: "Копия облака перед отправкой" });
  const position = await snapshot.boundingBox();
  await sync.click();
  const toast = page.locator("[data-toast]");
  await expect(toast).toContainText("Без изменений.");
  await expect(source.getByText("Без изменений.")).toHaveCount(0);
  expect(await snapshot.boundingBox()).toEqual(position);
  for (const label of ["Частота синхронизации", "Отправка правок в Дзен-мани", "Копия облака перед отправкой"]) {
    const rowLabel = source.getByText(label, { exact: true });
    await expect(rowLabel.locator('svg[aria-hidden="true"]')).toBeVisible();
    expect(await rowLabel.evaluate((el) => getComputedStyle(el).fontWeight)).toBe(
      await frequency.getByText("Частота синхронизации").evaluate((el) => getComputedStyle(el).fontWeight)
    );
  }
  if (screenshotDir) {
    await page.screenshot({ fullPage: true, animations: "disabled", path: `${screenshotDir}/source-scheduled.png` });
    await source.screenshot({ animations: "disabled", path: `${screenshotDir}/sync-settings.png` });
    await page.screenshot({ animations: "disabled", path: `${screenshotDir}/settings-notification.png` });
    const theme = page.locator("button[data-theme-mode]");
    await theme.click();
    await expect(theme).toHaveAttribute("data-theme-mode", "dark");
    await page.screenshot({ fullPage: true, animations: "disabled", path: `${screenshotDir}/source-dark.png` });
    await theme.click();
    await theme.click();
  }

  await pushMode.click();
  await page.getByRole("option", { name: "Вручную", exact: true }).click();
  await expect(pushMode).toHaveText("Вручную");
  await setEdit(page, "tx-0003", { comment: "Правка для проверки ручной отправки" });
  await expect(send).toBeEnabled();
  const queue = source.locator('[data-tour="push-mode"]').getByRole("button", { name: /посмотреть и откатить/i });
  await expect(queue).toBeVisible();
  if (screenshotDir) await page.screenshot({ fullPage: true, animations: "disabled", path: `${screenshotDir}/source-manual.png` });
  const syncMenu = source.getByRole("button", { name: "Другие действия синхронизации" });
  const fullSync = page.getByRole("menuitem", { name: "Полная синхронизация", exact: true });
  const token = source.getByLabel("Текущий токен Дзен-мани");
  await expect(token).toHaveAttribute("type", "password");
  expect((await token.boundingBox())!.width).toBeCloseTo(328, 0);
  await source.getByRole("button", { name: "Показать токен", exact: true }).click();
  await expect(token).toHaveAttribute("type", "text");
  await syncMenu.press("ArrowDown");
  await expect(fullSync).toBeFocused();
  const group = source.getByRole("group", { name: "Синхронизация с Дзен-мани" });
  const top = (await group.boundingBox())!;
  const lower = (await fullSync.boundingBox())!;
  expect(lower.x).toBeCloseTo(top.x, 0);
  expect(lower.y).toBeCloseTo(top.y + top.height, 0);
  expect(lower.width).toBeCloseTo(top.width, 0);
  expect(lower.height).toBeCloseTo(top.height, 0);
  await fullSync.press("Escape");
  await expect(syncMenu).toBeFocused();
  await syncMenu.click();
  if (screenshotDir) {
    const panel = source.getByRole("heading", { name: "Синхронизация", exact: true }).locator("../..");
    await panel.screenshot({ animations: "disabled", path: `${screenshotDir}/sync-actions-open.png` });
  }
  await fullSync.click();
  const confirmFull = page.getByRole("dialog");
  await expect(confirmFull.getByText("Полная синхронизация?")).toBeVisible();
  await confirmFull.getByRole("button", { name: "Отмена" }).click();
  await syncMenu.click();
  await fullSync.click();
  await confirmFull.getByRole("button", { name: "Синхронизировать всё" }).click();
  await expect(toast).toContainText("Полная синхронизация");
  await expect(journal).toBeVisible();
  await expect(diagnostics).toBeVisible();
  await expect(source.getByRole("button", { name: "Копия облака перед отправкой" })).toBeVisible();
  await csv.click();
  await expect(pushMode).toBeHidden();
  await expect(journal).toBeVisible();
  await expect(page.getByText("Настройки на всех устройствах", { exact: true })).toBeVisible();
  await api.click();
  await expect(token).toHaveAttribute("type", "password");
  await expect(pushMode).toHaveText("Вручную");
});

for (const width of [1440, 1280]) {
  test(`поле режима отправки показывает выбранный режим целиком (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await connectZen(page, "/settings?tab=source&source=api");
    const mode = page.getByRole("button", { name: "Отправка правок в Дзен-мани", exact: true });
    await mode.click();
    await page.getByRole("option", { name: "При синхронизации", exact: true }).click();
    const value = mode.getByText("При синхронизации", { exact: true });
    await expect(value).toBeVisible();
    expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

/** Записать правку операции так, как это делает окно правки. */
async function setEdit(page: Page, id: string, patch: Record<string, unknown>) {
  await page.evaluate(
    async ([txId, p]) => {
      type S = {
        useEditsStore: { getState: () => { setEdit: (id: string, p: unknown) => Promise<void> } };
        useDataStore: { getState: () => { refresh: () => Promise<void> } };
      };
      const store = (window as unknown as { __store: (n: string) => Promise<S> }).__store;
      const { useEditsStore } = await store("useEditsStore");
      const { useDataStore } = await store("useDataStore");
      await useEditsStore.getState().setEdit(txId as string, p);
      await useDataStore.getState().refresh();
    },
    [id, patch] as const
  );
}

async function pendingEdits(page: Page): Promise<Record<string, Record<string, unknown>>> {
  return page.evaluate(async () => {
    type S = { useEditsStore: { getState: () => { edits: Record<string, Record<string, unknown>> } } };
    const { useEditsStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useEditsStore");
    return useEditsStore.getState().edits;
  });
}

test("«Авто»: правка, сделанная пока шла отправка, не теряется и уходит следом", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "auto");
  zen.pushDelayMs = 1500;

  await setEdit(page, "tx-0003", { comment: "первая" });
  // Запрос ушёл и ждёт ответа — самое время поправить ту же операцию ещё раз.
  await expect.poll(() => zen.pushStarts, { timeout: 10_000 }).toBe(1);
  await setEdit(page, "tx-0003", { comment: "вторая" });

  // Первая отправка завершилась: в облаке «первая», а «вторая» всё ещё в очереди.
  await expect.poll(() => zen.pushes.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  expect(zen.pushes[0].transaction?.find((t) => t.id === "tx-0003")?.comment).toBe("первая");

  // И уходит сама, второй отправкой.
  await expect.poll(() => zen.pushes.length, { timeout: 15_000 }).toBe(2);
  expect(zen.pushes[1].transaction?.find((t) => t.id === "tx-0003")?.comment).toBe("вторая");
  await expect.poll(async () => Object.keys(await pendingEdits(page)).length).toBe(0);
  // В ленте — то, что человек ввёл последним, а не откат к «первой».
  const shown = () =>
    page.evaluate(async () => {
      type S = { useDataStore: { getState: () => { transactions: { id: string; comment?: string | null }[] } } };
      const { useDataStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useDataStore");
      return useDataStore.getState().transactions.find((t) => t.id === "tx-0003")?.comment;
    });
  await expect.poll(shown).toBe("вторая");
});

test("отправка, запущенная во время синхронизации, ждёт её конца — правка не пропадает с экрана", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  const pullsBefore = zen.pullStarts;
  zen.pullDelays = [2000];

  // Синхронизация ушла и ждёт ответа облака…
  await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
  await expect.poll(() => zen.pullStarts).toBe(pullsBefore + 1);
  // …а человек тем временем правит операцию и отправляет.
  await setEdit(page, "tx-0003", { comment: "во время синхронизации" });
  await page.evaluate(async () => {
    type S = { useZenmoneyStore: { getState: () => { pushPendingEdits: () => Promise<unknown> } } };
    const { useZenmoneyStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useZenmoneyStore");
    void useZenmoneyStore.getState().pushPendingEdits().catch(() => {});
  });

  await expect.poll(() => zen.pushes.length, { timeout: 15_000 }).toBe(1);
  expect(zen.pushes[0].transaction?.find((t) => t.id === "tx-0003")?.comment).toBe("во время синхронизации");
  await expect.poll(async () => Object.keys(await pendingEdits(page)).length).toBe(0);
  // Синхронизация не затёрла кэш отправки: в ленте то, что ввёл человек.
  const shown = () =>
    page.evaluate(async () => {
      type S = { useDataStore: { getState: () => { transactions: { id: string; comment?: string | null }[] } } };
      const { useDataStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useDataStore");
      return useDataStore.getState().transactions.find((t) => t.id === "tx-0003")?.comment;
    });
  await expect.poll(shown).toBe("во время синхронизации");
  await page.waitForTimeout(2500);
  expect(await shown()).toBe("во время синхронизации");
});

test("правка категории, совпавшая с облаком, и правка исчезнувшей операции не висят в очереди", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  await page.evaluate(async () => {
    type S = {
      useTagEditsStore: { getState: () => { patch: (id: string, p: unknown) => Promise<void> } };
      useEditsStore: { getState: () => { setEdit: (id: string, p: unknown) => Promise<void> } };
    };
    const store = (window as unknown as { __store: (n: string) => Promise<S> }).__store;
    // Название то же, что в облаке: отправлять нечего.
    await (await store("useTagEditsStore")).useTagEditsStore.getState().patch("tag-food", { title: "Продукты" });
    // Операции с таким id в Дзен-мани нет.
    await (await store("useEditsStore")).useEditsStore.getState().setEdit("no-such-operation", { comment: "x" });
  });
  const pending = () =>
    page.evaluate(async () => {
      type S = {
        useTagEditsStore: { getState: () => { edits: Record<string, unknown> } };
        useEditsStore: { getState: () => { edits: Record<string, unknown> } };
        useZenmoneyStore: { getState: () => { pushPendingEdits: () => Promise<unknown> } };
      };
      const store = (window as unknown as { __store: (n: string) => Promise<S> }).__store;
      const tags = (await store("useTagEditsStore")).useTagEditsStore.getState().edits;
      const edits = (await store("useEditsStore")).useEditsStore.getState().edits;
      return Object.keys(tags).length + Object.keys(edits).length;
    });
  expect(await pending()).toBe(2);
  await page.evaluate(async () => {
    type S = { useZenmoneyStore: { getState: () => { pushPendingEdits: () => Promise<unknown> } } };
    const { useZenmoneyStore } = await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useZenmoneyStore");
    await useZenmoneyStore.getState().pushPendingEdits();
  });
  // В облако ничего не ушло, а очередь пуста.
  expect(zen.pushes).toHaveLength(0);
  expect(await pending()).toBe(0);
});
