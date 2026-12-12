import { test, expect, connectZen, setPushMode } from "./harness";
import { fullDiff } from "./fixtures/zenAccount";

test.beforeEach(async ({ page, zen }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  zen.patchFull = (diff) => ({
    ...diff,
    tag: [
      ...diff.tag,
      { ...diff.tag[0], id: "tax", title: " Госуслуги\u00a0", parent: null },
      { ...diff.tag[0], id: "other-tax", title: "НДФЛ", parent: "tag-home" },
      { ...diff.tag[0], id: "tax-child", title: "НДФЛ ", parent: "tax" },
    ],
  });
  await connectZen(page, "/transactions");
  await setPushMode(page, "auto");
});

test("Авто: старая правка с неизвестной категорией не мешает остальным и исправляется из очереди", async ({ page, zen }) => {
  const [first, second] = fullDiff(0).transaction.filter((tx) => tx.tag?.[0] === "tag-food");
  await page.evaluate(async ([id, other]) => {
    type Patch = { category: string; subcategory: string; amount?: number };
    type Stores = {
      useEditsStore: { getState(): { setEditEach(patches: Record<string, Patch>): Promise<void> } };
      useDataStore: { getState(): { refresh(): Promise<void> } };
    };
    const load = (window as unknown as { __store: (name: string) => Promise<Stores> }).__store;
    const { useEditsStore } = await load("useEditsStore");
    await useEditsStore.getState().setEditEach({
      [id]: { category: "Госуслуги", subcategory: "Старый сбор", amount: 9 },
      [other]: { category: "Госуслуги", subcategory: "НДФЛ" },
    });
    const { useDataStore } = await load("useDataStore");
    await useDataStore.getState().refresh();
  }, [first.id, second.id]);
  const sent = () => zen.pushes.flatMap((p) => p.transaction ?? []);
  await expect.poll(sent, { timeout: 20_000 }).toHaveLength(1);
  expect(sent()[0]).toMatchObject({ id: second.id, tag: ["tax-child"] });
  const review = page.getByTitle(/^Просмотреть изменения перед отправкой/);
  await expect(review).toHaveText("1");
  await review.click();
  const queue = page.getByRole("dialog").filter({ hasText: "не найдена в локальном справочнике" });
  await expect(queue).toContainText("Госуслуги / Старый сбор");
  await expect(queue).not.toContainText(/удалили|убрали в архив/);
  if (process.env.E2E_SHOTS) {
    await queue.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/category-queue.png" });
  }
  await queue.getByRole("button", { name: "Исправить операцию" }).click();
  const form = page.getByRole("dialog").filter({ has: page.getByPlaceholder("Выберите счёт") });
  await form.getByRole("button", { name: /Старый сбор/ }).click();
  await page.getByRole("option", { name: "Госуслуги", exact: true }).click();
  await page.getByRole("option", { name: "НДФЛ", exact: true }).click();
  await form.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect.poll(sent, { timeout: 20_000 }).toHaveLength(2);
  expect(sent()[1]).toMatchObject({ id: first.id, tag: ["tax-child"], outcome: 9 });
  await expect(review).toHaveCount(0);
});

for (const create of [true, false]) {
  test(`Авто: ${create ? "создание расхода" : "смена типа и суммы"} с подкатегорией из справочника`, async ({ page, zen }) => {
    if (create) {
      await page.getByTitle("Добавить новую операцию", { exact: true }).first().click();
      await page.getByRole("menuitem", { name: "Расход" })
        .or(page.getByRole("button", { name: "Расход", exact: true })).first().click();
    } else {
      await page.locator(".op-row").filter({ hasText: "В накопления" }).first().dblclick();
    }
    const form = page.getByRole("dialog").filter({ has: page.getByPlaceholder("Выберите счёт") });
    if (create) {
      await form.getByPlaceholder("Выберите счёт").fill("Наличные");
      await form.getByRole("option", { name: "Наличные", exact: true }).click();
    } else {
      await page.getByRole("dialog").getByText("Расход", { exact: true }).click();
    }
    await form.getByLabel("Сумма", { exact: true }).first().fill("9");
    await form.getByRole("button", { name: "Выберите категорию" }).click();
    await page.getByRole("option", { name: "Госуслуги", exact: true }).click();
    await page.getByRole("option", { name: "НДФЛ", exact: true }).click();
    await form.getByRole("button", { name: create ? "Создать" : "Сохранить", exact: true }).click();
    await expect(form).toHaveCount(0);
    const sent = () => zen.pushes.flatMap((p) => p.transaction ?? []);
    await expect.poll(sent, { timeout: 20_000 }).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ tag: ["tax-child"], outcome: 9, income: 0 });
    await expect(page.getByTitle(/^Просмотреть изменения перед отправкой/)).toHaveCount(0);
  });
}
