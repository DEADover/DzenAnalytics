/**
 * Archived category icons in the categories directory. The list used to look
 * them up by title in a map that skipped archived tags, so the dot was empty or
 * showed the icon of an active category with the same title.
 */
import type { Locator, Page } from "@playwright/test";
import { test, expect, connectZen, readMeta, setPushMode, type FakeZen } from "./harness";

const PATH = "/settings?tab=operations&dictionary=categories";

function addTags(zen: FakeZen) {
  zen.patchFull = (diff) => {
    const base = { ...diff.tag[0]!, parent: null, archive: false, icon: null, color: null };
    return {
      ...diff,
      tag: [
        ...diff.tag,
        { ...base, id: "books", title: "Books", icon: "2008_books", color: 0x2563eb },
        { ...base, id: "books-old", title: "Books", icon: "7503_flower", color: 0xef4444, archive: true },
        { ...base, id: "car", title: "Car", icon: "3002_cars" },
        { ...base, id: "travel", title: "Travel", icon: "5001_coat" },
        { ...base, id: "travel-car", title: "Car", parent: "travel", archive: true },
        { ...base, id: "post", title: "Post", icon: "1016_coffee_cup", archive: true },
      ],
    };
  };
}

/** Rows with this title and status. */
const rows = (page: Page, title: string, status: "Архив" | "Активная") =>
  page.getByRole("main").getByText(title, { exact: true }).locator("xpath=../..")
    .filter({ has: page.getByText(status, { exact: true }) });
const dot = (row: Locator) => row.locator("span[aria-hidden].rounded-full").first();

async function expectIcons(page: Page) {
  await expect(dot(rows(page, "Post", "Архив")).locator("svg.lucide-coffee")).toBeVisible();
  const active = dot(rows(page, "Books", "Активная"));
  const archived = dot(rows(page, "Books", "Архив"));
  await expect(active.locator("svg.lucide-book-open")).toBeVisible();
  await expect(active).toHaveCSS("background-color", "rgb(37, 99, 235)");
  await expect(archived.locator("svg.lucide-flower")).toBeVisible();
  await expect(archived).toHaveCSS("background-color", "rgb(239, 68, 68)");
  await expect(dot(rows(page, "Car", "Активная")).locator("svg.lucide-car")).toBeVisible();
  // Archived Travel / Car has no icon of its own, so its dot is empty.
  await expect(dot(rows(page, "Car", "Архив"))).toBeVisible();
  await expect(dot(rows(page, "Car", "Архив")).locator("svg")).toHaveCount(0);
}

test("архивная категория показывает свой значок после синхронизации, перезагрузки и отправки", async ({ page, zen }) => {
  addTags(zen);
  await connectZen(page, PATH);
  await setPushMode(page, "manual");
  await expectIcons(page);
  await page.reload();
  await expectIcons(page);

  // Editing the archived Books leaves the active Books alone.
  await rows(page, "Books", "Архив").getByRole("button", { name: "Изменить категорию" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Необязательная" }).click();
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  await expect(dialog).toHaveCount(0);
  await expectIcons(page);
  expect((await readMeta<Record<string, unknown>>(page, "categoryMeta"))?.Books).toMatchObject({ icon: "2008_books" });

  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await page.getByRole("dialog").getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.locator('button[title="Нет изменений, ожидающих отправки"]')).toHaveText("0");
  expect(zen.pushes[0].tag).toEqual([expect.objectContaining({ id: "books-old", icon: "7503_flower" })]);
  await expectIcons(page);
  await page.reload();
  await expectIcons(page);
});

test("справочник значков от прежней версии пересобирается при синхронизации без новых данных", async ({ page, zen }) => {
  addTags(zen);
  await connectZen(page, PATH);
  type Meta = Record<string, { archive?: boolean; icon: string | null }>;
  await page.evaluate(async () => {
    const store = (window as unknown as { __store: (name: string) => Promise<Record<string, unknown>> }).__store;
    const get = async <T,>(name: string) => ((await store(name))[name] as { getState: () => T }).getState();
    const cur = await get<{ meta: Meta; setAll: (m: Meta) => Promise<void> }>("useCategoryMetaStore");
    await cur.setAll(Object.fromEntries(Object.entries(cur.meta).filter(([, m]) => !m.archive)));
    await (await get<{ sync: () => Promise<unknown> }>("useZenmoneyStore")).sync();
  });
  const meta = await readMeta<Meta>(page, "categoryMeta");
  expect(meta?.Post).toMatchObject({ icon: "1016_coffee_cup", archive: true });
  expect(meta?.Books).toMatchObject({ icon: "2008_books" });
});
