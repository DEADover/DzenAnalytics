import { showDirectoryView } from "./directoryViews";
import { test, expect, connectZen, setPushMode } from "./harness";
import type { Page } from "@playwright/test";

const path = "/settings?tab=operations&dictionary=counterparties";
const all = (page: Page) => page.getByRole("button", { name: /^Использовать имена получателей/ });
const dialog = (page: Page) => page.getByRole("dialog");
const approve = (page: Page) => dialog(page).getByRole("button", { name: /^(Привязать |Создать и привязать)/ });

async function pending(page: Page) {
  return page.evaluate(async () => {
    type Store = { getState: () => { created: unknown[]; edits: Record<string, unknown> } };
    const load = (window as unknown as { __store: (n: string) => Promise<Record<string, Store>> }).__store;
    const { useCounterpartyEditsStore } = await load("useCounterpartyEditsStore");
    const { useEditsStore } = await load("useEditsStore");
    return [useCounterpartyEditsStore.getState().created.length, Object.keys(useEditsStore.getState().edits).length];
  });
}

for (const hideActions of [false, true]) {
  test("одинаковые варианты привязки не дублируются " + (hideActions ? "без столбца действий" : "при массовом выборе"), async ({ page, zen }) => {
    const names = hideActions ? ["Кофейня"] : ["Кофейня", "Книжная лавка"];
    zen.patchFull = diff => {
      const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
      return {
        ...diff,
        merchant: names.map((title, i) => ({ id: "m" + i, title, user: sample.user, changed: sample.changed })),
        transaction: names.map((payee, i) => ({ ...sample, id: "t" + i, payee, originalPayee: payee, merchant: null })),
      };
    };
    if (hideActions) {
      await connectZen(page, "/settings?tab=interface");
      const setting = page.getByRole("switch", { name: "Скрыть столбец действий" });
      await setting.click();
      await expect(setting).toBeChecked();
      await page.goto(path);
    } else {
      await connectZen(page, path);
    }
    await showDirectoryView(page, "Без привязки");
    await page.getByLabel("Выделить все", { exact: true }).check();
    const panel = page.getByRole("region", { name: "Массовые действия" });
    await expect(panel).toBeVisible();
    await expect(all(page)).toHaveCount(0);
    await panel.getByRole("button", { name: /^Привязать к существующим/ }).click();
    for (const name of names) await expect(dialog(page)).toContainText(name);
    await dialog(page).getByRole("button", { name: "Отмена" }).click();
    expect(await pending(page)).toEqual([0, 0]);
  });
}

test("привязка всех: предупреждение и отмена до записи даже в режиме Авто", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {
      ...diff,
      merchant: [{ id: "shop", title: "Пятёрочка", user: sample.user, changed: sample.changed }],
      transaction: Array.from({ length: 2000 }, (_, i) => ({
        ...sample, id: "adopt-" + i, payee: i < 10 ? "Пятёрочка" : "Магазин " + (i % 100),
      })),
    };
  };
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await showDirectoryView(page, "Без привязки");
  await page.getByLabel("Выделить все", { exact: true }).check();
  await all(page).click();
  await expect(dialog(page)).toContainText("Новых контрагентов: 100");
  await expect(dialog(page)).toContainText("Уже есть в справочнике: 1.");
  await expect(dialog(page)).toContainText("автоматически отправим изменения в Дзен-мани");
  await expect(dialog(page)).toContainText("«Пятёрочка» · есть в справочнике");
  await expect(dialog(page)).toContainText("«Магазин 10» · создадим");
  await expect(approve(page)).toHaveText(/Привязать 2\s000 операций/);
  if (process.env.E2E_SHOTS) {
    await dialog(page).screenshot({ path: process.env.E2E_SHOTS + "/adopt.png", animations: "disabled" });
  }
  await dialog(page).getByRole("button", { name: "Отмена" }).click();
  expect(await pending(page)).toEqual([0, 0]);
  await all(page).click();
  await approve(page).click();
  const undo = page.getByRole("button", { name: "Отменить", exact: true });
  await undo.hover();
  await page.waitForTimeout(2500);
  expect(await pending(page)).toEqual([0, 0]);
  await undo.click();
  await expect(page.getByText("Отменено", { exact: true })).toBeVisible();
  await page.waitForTimeout(2200);
  expect(await pending(page)).toEqual([0, 0]);
  expect(zen.pushStarts).toBe(0);
});

test("выбранные получатели: после отсчёта привязаны только их операции", async ({ page, zen }) => {
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await showDirectoryView(page, "Без привязки");
  await page.getByLabel("Выбрать «Ресторан»", { exact: true }).click();
  await page.getByRole("button", { name: /^Создать контрагента «Ресторан»/ }).click();
  await expect(approve(page)).toHaveText("Создать и привязать");
  await expect(dialog(page)).toContainText("Добавим в справочник контрагента «Ресторан» и привяжем к нему 1 операцию.");
  await expect(dialog(page)).toContainText("Таймер отмены — 5 секунд");
  if (process.env.E2E_SHOTS) {
    await dialog(page).screenshot({ path: process.env.E2E_SHOTS + "/binding-default.png", animations: "disabled" });
  }
  await approve(page).click();
  await page.mouse.move(0, 0);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length, {timeout: 15000}).toBe(1);
  const merchants = zen.pushes.flatMap(p => p.merchant ?? []);
  expect(merchants.map(m => m.title)).toEqual(["Ресторан"]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])[0].merchant).toBe(merchants[0].id);
});

for (const seconds of [0, 1, 3, 10]) {
  test(`привязка из строки учитывает настройку таймера после перезагрузки, секунд — ${seconds}`, async ({ page, zen }) => {
    await connectZen(page, "/settings?tab=interface");
    const slider = page.getByRole("slider", { name: "Таймер отмены" });
    await expect(slider).toHaveValue("5");
    await slider.press(seconds === 10 ? "End" : "Home");
    if (seconds !== 10) for (let i = 0; i < seconds; i++) await slider.press("ArrowRight");
    await expect(slider).toHaveValue(String(seconds));
    await setPushMode(page, seconds === 0 ? "auto" : seconds === 3 ? "off" : seconds === 1 ? "on-sync" : "manual");
    await page.goto(path);
    await showDirectoryView(page, "Без привязки");
    await page.getByRole("button", { name: "Создать контрагента «Ресторан» и привязать к нему операции" }).click();
    const modal = dialog(page);
    await expect(modal).toContainText("«Ресторан»");
    const timer = seconds === 0 ? "Таймер отмены выключен" :
      `Таймер отмены — ${seconds} ${seconds === 1 ? "секунда" : seconds === 3 ? "секунды" : "секунд"}`;
    await expect(modal).toContainText(timer);
    if (seconds === 0) {
      await expect(modal).toContainText("сразу после подтверждения");
      await expect(modal).not.toContainText(/отсчёт|секунд/);
    }
    if (seconds === 1) await expect(modal).toContainText("при следующей синхронизации");
    if (seconds === 3) await expect(modal).toContainText("только на этом устройстве");
    if (seconds === 10) await expect(modal).toContainText("в очереди");
    if (process.env.E2E_SHOTS) {
      await modal.screenshot({path: process.env.E2E_SHOTS + "/binding-" + seconds + ".png", animations: "disabled"});
    }
    await approve(page).click();
    await page.mouse.move(0, 0);
    const toast = page.locator("[data-toast]");
    if (seconds === 0) {
      await expect(toast).toContainText("Привязана 1 операция", {timeout: 3000});
      await expect(toast.getByRole("timer")).toHaveCount(0);
      await expect(toast.getByRole("button", { name: "Отменить" })).toHaveCount(0);
      await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length).toBe(1);
      return;
    }
    await expect(toast.getByRole("timer")).toHaveAttribute("data-countdown", String(seconds));
    if (seconds === 1) {
      await expect(toast).toContainText("Привязана 1 операция", {timeout: 4000});
      expect(await pending(page)).toEqual([1, 1]);
    } else {
      await toast.getByRole("button", { name: "Отменить" }).click();
      await expect(toast).toContainText("Отменено");
      expect(await pending(page)).toEqual([0, 0]);
    }
    expect(zen.pushStarts).toBe(0);
  });
}
