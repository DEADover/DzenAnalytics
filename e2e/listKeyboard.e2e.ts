/**
 * Списки в окне операции листаются клавишами: ↑/↓ двигают подсветку, Enter
 * выбирает, у категории → открывает подкатегории, ← возвращает. Enter в
 * открытом списке выбирает пункт и не закрывает окно, Esc закрывает список, а
 * не окно.
 */
import { test, expect, connectZen, setPushMode } from "./harness";
import type { Locator, Page } from "@playwright/test";

/** Текст подсвеченного пункта — того, на который указывает `aria-activedescendant`. */
async function highlighted(page: Page, field: Locator): Promise<string> {
  const id = await field.getAttribute("aria-activedescendant");
  if (!id) return "";
  return (await page.locator(`[id="${id}"]`).innerText()).trim();
}

/** Жать ↓, пока подсветка не встанет на нужный пункт. */
async function arrowTo(page: Page, field: Locator, name: string): Promise<void> {
  for (let i = 0; i < 30; i++) {
    if ((await highlighted(page, field)) === name) return;
    await page.keyboard.press("ArrowDown");
  }
  throw new Error(`стрелками не дошли до «${name}», подсвечено «${await highlighted(page, field)}»`);
}

test("окно операции: счёт, категория с подкатегорией и место платежа выбираются клавишами", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  const card = page.getByRole("dialog").filter({ hasText: "Новая операция" });
  // Смена режима отправки перерисовывает шапку — меню «Добавить» может
  // пересобраться прямо под кликом, поэтому открываем его с повтором.
  await expect(async () => {
    await page.locator(`button[title="Добавить новую операцию"]`).first().click();
    await page.getByRole("menuitem", { name: "Расход" }).or(page.getByRole("button", { name: "Расход", exact: true })).first().click({ timeout: 2000 });
    await expect(card).toBeVisible({ timeout: 2000 });
  }).toPass();

  // Категория: ↓ на поле открывает список, фокус — в поиске.
  await card.getByRole("button", { name: "Выберите категорию" }).focus();
  await page.keyboard.press("ArrowDown");
  const catSearch = page.getByRole("combobox", { name: "Поиск категории" });
  await expect(catSearch).toBeFocused();
  await arrowTo(page, catSearch, "Транспорт");
  // Справа сразу подкатегории подсвеченной категории.
  await expect(page.getByRole("listbox", { name: "Подкатегории" }).getByRole("option", { name: "Такси" })).toBeVisible();
  // → — в подкатегории (первая — «Без подкатегории»), ← — назад, Enter — снова туда.
  await page.keyboard.press("ArrowRight");
  expect(await highlighted(page, catSearch)).toBe("Без подкатегории");
  await page.keyboard.press("ArrowLeft");
  expect(await highlighted(page, catSearch)).toBe("Транспорт");
  await page.keyboard.press("Enter");
  expect(await highlighted(page, catSearch)).toBe("Без подкатегории");
  await page.keyboard.press("ArrowDown");
  expect(await highlighted(page, catSearch)).toBe("Такси");
  await page.keyboard.press("Enter");
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Транспорт / Такси" })).toBeVisible();
  // Фокус вернулся на поле категории — с клавиатуры можно идти дальше.
  await expect(card.getByRole("button", { name: "Транспорт / Такси" })).toBeFocused();

  // Поиск категории: подсветка на первом найденном, Enter выбирает.
  await page.keyboard.press("Enter");
  await expect(catSearch).toBeFocused();
  await page.keyboard.type("Еда вне");
  expect(await highlighted(page, catSearch)).toBe("Еда вне дома");
  // Esc закрывает список, а не окно.
  await page.keyboard.press("Escape");
  await expect(catSearch).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Транспорт / Такси" })).toBeFocused();

  // Счёт: список открыт по фокусу, подсветка — на текущем счёте.
  const account = card.getByPlaceholder("Выберите счёт");
  const current = await account.inputValue();
  expect(current).toBe("Т-Банк");
  await account.focus();
  await expect(account).toHaveAttribute("aria-expanded", "true");
  expect(await highlighted(page, account)).toBe(current);
  // Счета по алфавиту, «Сбер» — прямо над «Т-Банком»; у края подсветка стоит.
  await page.keyboard.press("ArrowDown");
  expect(await highlighted(page, account)).toBe(current);
  await page.keyboard.press("ArrowUp");
  expect(await highlighted(page, account)).toBe("Сбер");
  await page.keyboard.press("Enter");
  await expect(card).toBeVisible();
  await expect(account).toHaveValue("Сбер");
  await expect(account).toHaveAttribute("aria-expanded", "false");
  // ↓ снова открывает закрытый список; Esc закрывает его, окно остаётся.
  await page.keyboard.press("ArrowDown");
  await expect(account).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(account).toHaveAttribute("aria-expanded", "false");
  await expect(card).toBeVisible();
  await expect(account).toHaveValue("Сбер");

  await card.getByLabel("Сумма", { exact: true }).first().fill("123");

  // Место платежа: набор — свободный ввод, без подсветки; ↓ встаёт на
  // первую подходящую подсказку, Enter её выбирает.
  const payee = card.getByPlaceholder("Введите или выберите из списка");
  await payee.focus();
  await page.keyboard.type("Пятёр");
  expect(await highlighted(page, payee)).toBe("");
  await page.keyboard.press("ArrowDown");
  expect(await highlighted(page, payee)).toBe("Пятёрочка");
  await page.keyboard.press("Enter");
  await expect(card).toBeVisible();
  await expect(payee).toHaveValue("Пятёрочка");

  await card.getByRole("button", { name: "Создать", exact: true }).click();
  await expect(card).toHaveCount(0);

  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await page.getByRole("dialog").getByRole("button", { name: "Отправить" }).click();
  await expect.poll(() => zen.pushes.length).toBe(2);
  const [directory, push] = zen.pushes;
  expect(directory.transaction ?? []).toHaveLength(0);
  const sent = (push.transaction ?? []) as unknown as {
    outcome: number;
    outcomeAccount: string;
    tag: string[] | null;
    merchant: string | null;
  }[];
  expect(sent).toEqual([
    expect.objectContaining({ outcome: 123, outcomeAccount: "acc-sber", tag: ["tag-taxi"] }),
  ]);
  // Операция ссылается на запись, подтверждённую первым запросом.
  const merchant = (directory.merchant ?? []).find((m) => m.id === sent[0].merchant);
  expect(merchant?.title).toBe("Пятёрочка");
});

for (const fromDrawer of [false, true]) {
  test(`карточки листаются по времени операции ${fromDrawer ? "в Drawer" : "в ленте"}`, async ({ page, zen }) => {
    zen.patchFull = (diff) => {
      const sample = diff.transaction.find((t) => t.outcome > 0 && t.income === 0)!;
      const operation = (id: string, time: string, outcome: number, comment: string) => ({
        ...sample, id, date: time.slice(0, 10), created: Date.parse(time) / 1000, outcome, comment,
      });
      return {
        ...diff,
        transaction: [
          operation("op-coffee", "2026-10-12T08:30:00Z", 350, "Кофе с собой"),
          operation("op-groceries", "2026-10-12T15:15:00Z", 200, "Продукты на неделю"),
          operation("op-books", "2026-10-11T12:00:00Z", 900, "Книги для дома"),
        ],
      };
    };
    await connectZen(page, fromDrawer ? "/" : "/transactions");
    let rows = page.locator("main .op-row");
    if (fromDrawer) {
      await page.evaluate(async () => {
        type StoreModules = {
          useDataStore: { getState(): { transactions: unknown[] } };
          useDrillStore: { getState(): { show(title: string, transactions: unknown[]): void } };
        };
        const store = (window as unknown as { __store<K extends keyof StoreModules>(name: K): Promise<Pick<StoreModules, K>> }).__store;
        const { useDataStore } = await store("useDataStore");
        const { useDrillStore } = await store("useDrillStore");
        useDrillStore.getState().show("Все операции", useDataStore.getState().transactions);
      });
      rows = page.getByRole("complementary").locator("tbody tr");
    } else {
      await page.getByTitle("Сортировка: Дата ↓", { exact: true }).click();
      await page.getByRole("button", { name: "Сумма ↑", exact: true }).click();
    }
    const row = rows.filter({ hasText: "Кофе с собой" });
    await row.getByRole("button", { name: "Изменить операцию", exact: true }).click();
    const card = page.getByRole("dialog", { name: "Редактирование операции" });
    const comment = card.locator("textarea");
    await expect(comment).toHaveValue("Кофе с собой");
    await expect(card).toBeFocused();

    await page.keyboard.press("ArrowRight");
    await expect(comment).toHaveValue("Продукты на неделю");
    await expect(card).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(comment).toHaveValue("Продукты на неделю");
    if (!fromDrawer && process.env.E2E_SHOTS) {
      const description = "← к более старым операциям, → к более свежим";
      await card.getByTitle(description, { exact: true }).hover();
      const tooltip = page.getByRole("tooltip");
      await expect(tooltip).toHaveText(description);
      const box = (await card.boundingBox())!;
      const hint = (await tooltip.boundingBox())!;
      const left = Math.min(box.x, hint.x) - 12;
      const right = Math.max(box.x + box.width, hint.x + hint.width) + 12;
      await page.screenshot({
        path: `${process.env.E2E_SHOTS}/operation-arrows.png`,
        clip: { x: left, y: 0, width: right - left, height: box.y + box.height + 8 },
        animations: "disabled",
      });
    }
    await page.keyboard.press("ArrowLeft");
    await expect(comment).toHaveValue("Кофе с собой");
    await expect(card).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(comment).toHaveValue("Книги для дома");
    await expect(card).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(comment).toHaveValue("Книги для дома");

    await comment.focus();
    await comment.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
    await page.keyboard.press("ArrowRight");
    await expect(comment).toHaveValue("Книги для дома");
    expect(await comment.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(1);
  });
}
