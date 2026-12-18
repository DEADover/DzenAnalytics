import writeXlsxFile from "write-excel-file/node";
import { OPS_COLUMNS, SHEET_OPS } from "../src/lib/importTemplate";
import type { Page } from "@playwright/test";
import { test, expect, connectZen, setPushMode, readMeta } from "./harness";
import { fullDiff } from "./fixtures/zenAccount";
import type { ZenTransaction } from "../src/lib/zenmoney";

const sample = fullDiff(0);
const expense = sample.transaction.find((t) => t.tag?.[0] === "tag-food")!;
const bad = { ...expense, id: "bad", outcomeAccount: "debt", incomeAccount: "debt" };
const good = { ...expense, id: "good" };
const debt = { ...expense, id: "loaned", incomeAccount: "debt", income: expense.outcome, tag: null, payee: "Иван" };

test.beforeEach(async ({ page, zen }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  zen.patchFull = (diff) => ({
    ...diff,
    transaction: [...diff.transaction, debt],
    account: [{ ...diff.account[0], id: "debt", type: "debt", title: "Долги", balance: 0 }, ...diff.account],
  });
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
});

// Имитируем сохранённые в предыдущей версии данные, минуя новую проверку формы.
async function seed(page: Page, drafts: ZenTransaction[], editId?: string) {
  await page.evaluate(async ({ drafts, editId, debtId }) => {
    const store = (window as unknown as { __store: (name: string) => Promise<Record<string, unknown>> }).__store;
    async function state<T>(name: string): Promise<T> {
      return ((await store(name))[name] as { getState: () => T }).getState();
    }
    await (await state<{ addMany: (rows: ZenTransaction[]) => Promise<void> }>("useDraftsStore")).addMany(drafts);
    if (editId) {
      const edits = await state<{ setEdit: (id: string, patch: Record<string, string>) => Promise<void> }>("useEditsStore");
      await edits.setEdit(editId, {
        account: "Долги", accountId: "debt", accountKey: "Долги",
        ...(editId === debtId ? { outcomeAccount: "Долги", outcomeAccountId: "debt", outcomeAccountKey: "Долги" } : {}),
      });
    }
    await (await state<{ refresh: () => Promise<void> }>("useDataStore")).refresh();
  }, { drafts, editId, debtId: debt.id });
}

async function send(page: Page) {
  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await page.getByRole("dialog").getByRole("button", { name: "Отправить", exact: true }).click();
}

test("старый расход на долговом счёте не мешает остальным, исправляется по уведомлению и уходит один раз", async ({ page, zen }) => {
  await seed(page, [bad, good]);
  await page.reload();
  const review = page.locator('button[title^="Просмотреть изменения перед отправкой"]');
  await expect(review).toHaveText("2");
  await send(page);
  await expect(review).toHaveText("1");
  const toast = page.locator("[data-toast]");
  await expect(toast).toContainText("Замените долговой счёт");
  expect(zen.pushes.flatMap((p) => p.transaction?.map((t) => t.id))).toEqual(["good"]);
  expect(Object.keys((await readMeta(page, "pendingTransactions")) ?? {})).toEqual(["bad"]);
  if (process.env.E2E_SHOTS) await toast.screenshot({ path: process.env.E2E_SHOTS + "/debt-notice.png" });
  await toast.getByRole("button", { name: "Исправить" }).click();
  const editor = page.getByRole("dialog").filter({ has: page.getByPlaceholder("Выберите счёт") });
  const account = editor.getByPlaceholder("Выберите счёт");
  await expect(account).toHaveValue("Долги");
  await editor.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(editor).toContainText("Вместо долгового счёта");
  await account.focus();
  await expect(page.getByRole("option", { name: "Долги", exact: true })).toHaveCount(0);
  await page.getByRole("option", { name: "Наличные", exact: true }).first().click();
  await editor.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Исправить счёт" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await send(page);
  await expect(page.locator('button[title="Нет изменений, ожидающих отправки"]')).toHaveText("0");
  const sent = zen.pushes.flatMap((p) => p.transaction ?? []);
  expect(sent.map((t) => t.id)).toEqual(["good", "bad"]);
  expect(sent[1]).toMatchObject({
    outcomeAccount: "acc-cash", incomeAccount: "acc-cash", outcome: bad.outcome, tag: bad.tag,
  });
});

test("при синхронизации пропускает и правку, и черновик, после перезагрузки обе строки отмечены", async ({ page, zen }) => {
  await setPushMode(page, "on-sync");
  await seed(page, [bad, good], sample.transaction.find((t) => t.tag?.[0] === "tag-home")!.id);
  await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
  const toast = page.locator("[data-toast]");
  await toast.getByRole("button", { name: "К очереди" }).click();
  const fix = page.getByRole("button", { name: "Исправить счёт" });
  await expect(fix).toHaveCount(2);
  await page.reload();
  await page.locator('button[title^="Просмотреть изменения перед отправкой"]').click();
  await expect(fix).toHaveCount(2);
  if (process.env.E2E_SHOTS) await page.getByRole("dialog").screenshot({ path: process.env.E2E_SHOTS + "/debt-queue.png" });
  await page.getByRole("dialog").getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await setPushMode(page, "manual");
  await send(page);
  await expect(toast).toContainText("В очереди 2 операции");
  expect(zen.pushes).toHaveLength(1);
  expect(zen.pushes[0].transaction?.map((t) => t.id)).toEqual(["good"]);
});

test("«Отправить доступные» учитывает в подтверждении только готовые операции", async ({ page, zen }) => {
  await seed(page, [bad, good]);
  await page.locator('button[title^="Просмотреть изменения перед отправкой"]').click();
  await page.getByRole("button", { name: "Отправить доступные" }).click();
  await expect(page.getByText("Отправить 1 изменение в Дзен-мани?")).toBeVisible();
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.locator("[data-toast]")).toContainText("Замените долговой счёт");
  expect(zen.pushes.flatMap((p) => p.transaction?.map((t) => t.id))).toEqual(["good"]);
  await expect(page.getByRole("button", { name: "Отправить доступные" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Исправить счёт" })).toHaveCount(1);
});

test("автоотправка пропускает старый черновик и отправляет 101 операцию двумя порциями", async ({ page, zen }) => {
  const valid = Array.from({ length: 101 }, (_, i) => ({ ...good, id: "valid-" + i }));
  await setPushMode(page, "auto");
  await seed(page, [...valid.slice(0, 100), bad, valid[100]]);
  await expect(page.locator("[data-toast]")).toContainText("Замените долговой счёт", { timeout: 20_000 });
  expect(zen.pushes.map((p) => p.transaction?.length)).toEqual([100, 1]);
  const ids = zen.pushes.flatMap((p) => p.transaction?.map((t) => t.id) ?? []);
  expect(ids.sort()).toEqual(valid.map((t) => t.id).sort());
  expect(Object.keys((await readMeta(page, "pendingTransactions")) ?? {})).toEqual(["bad"]);
});

test("Excel разрешает долг с контрагентом, расход предлагает исправить до импорта", async ({ page }) => {
  const rows = [
    OPS_COLUMNS,
    ["10.10.2026", "", "Расход", "Продукты", "Долги", "", 123, "", "Магазин", ""],
    ["10.10.2026", "", "Перевод", "", "Т-Банк", "Долги", 500, "", "Иван", ""],
  ].map((row) => row.map((value) => ({ value, type: typeof value === "number" ? Number : String })));
  const workbook = await writeXlsxFile([{ sheet: SHEET_OPS, data: rows }] as never).toBuffer();
  await page.goto("/settings?tab=source");
  const files = page.getByRole("region", { name: "Файлы и хранение" });
  await files.locator("summary").filter({ hasText: "Импорт из Excel" }).click();
  await files.locator('input[accept=".xlsx"]').setInputFiles({
    name: "Операции.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(workbook),
  });
  const dialog = page.getByRole("dialog", { name: "Проверка файла" });
  await expect(dialog.getByText(/Готово: 1 · С ошибками: 1/)).toBeVisible();
  if (process.env.E2E_SHOTS) await dialog.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/debt-excel.png" });
  await dialog.getByText(/Вместо долгового счёта/).click();
  await dialog.getByPlaceholder("Выберите счёт").focus();
  await expect(page.getByRole("option", { name: "Долги", exact: true })).toHaveCount(0);
  await page.getByRole("option", { name: "Т-Банк", exact: true }).click();
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog.getByText(/Готово: 2 · С ошибками: 0/)).toBeVisible();
});

test("исправление старой правки по счёту долга сохраняет направление и контрагента", async ({ page, zen }) => {
  await seed(page, [], debt.id);
  await send(page);
  await page.locator("[data-toast]").getByRole("button", { name: "Исправить" }).click();
  expect(zen.pushes).toHaveLength(0);
  const editor = page.getByRole("dialog").filter({ has: page.getByPlaceholder("Реальный счёт") });
  await expect(editor.getByText("С какого счёта")).toBeVisible();
  await editor.getByPlaceholder("Реальный счёт").focus();
  await expect(page.getByRole("option", { name: "Долги", exact: true })).toHaveCount(0);
  await page.getByRole("option", { name: "Сбер", exact: true }).first().click();
  await editor.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.keyboard.press("Escape");
  await send(page);
  await expect.poll(() => zen.pushes.length).toBe(1);
  expect(zen.pushes[0].transaction).toMatchObject([
    { id: debt.id, incomeAccount: "debt", outcomeAccount: "acc-sber", payee: "Иван" },
  ]);
});

test("Авто: отказ сервера не блокирует соседей, после перезагрузки исправление уходит один раз", async ({ page, zen }) => {
  const attempts: string[][] = [];
  await page.route("https://api.zenmoney.ru/v8/diff/", (route) => {
    const rows = route.request().postDataJSON()?.transaction as ZenTransaction[] | undefined;
    if (!rows?.length) return route.fallback();
    attempts.push(rows.map((tx) => tx.id));
    if (!rows.some((tx) => tx.comment === "некорректно")) return route.fallback();
    return route.fulfill({
      status: 400, headers: { "Access-Control-Allow-Origin": "*" },
      json: { error: { message: "Invalid object Transaction suspect." } },
    });
  });
  await setPushMode(page, "auto");
  await seed(page, [good, { ...good, id: "suspect", comment: "некорректно" }, { ...good, id: "next" }]);
  const notice = page.locator("[data-toast]");
  await expect(notice).toContainText("Отправлено: 2", { timeout: 20_000 });
  await expect(notice.getByRole("button", { name: "Исправить" })).toBeVisible();
  expect(attempts).toEqual([["good", "suspect", "next"], ["good", "next"]]);
  if (process.env.E2E_SHOTS) await notice.screenshot({ path: process.env.E2E_SHOTS + "/server-skip.png" });
  await page.reload();
  const review = page.getByTitle(/^Просмотреть изменения перед отправкой/);
  await expect(review).toHaveText("1");
  await seed(page, [{ ...good, id: "later" }]);
  await expect.poll(() => zen.pushes.length, { timeout: 15_000 }).toBe(2);
  expect(attempts.at(-1)).toEqual(["later"]);
  await expect(review).toHaveText("1");
  await review.click();
  const fix = page.getByRole("button", { name: "Исправить операцию" });
  await expect(fix).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("Invalid object Transaction suspect.");
  if (process.env.E2E_SHOTS) await page.getByRole("dialog").screenshot({ path: process.env.E2E_SHOTS + "/server-queue.png" });
  await fix.click();
  const editor = page.getByRole("dialog").filter({ has: page.getByPlaceholder("Выберите счёт") });
  await expect(editor.locator("textarea").first()).toHaveValue("некорректно");
  await editor.locator("textarea").first().fill("исправлено");
  await editor.getByPlaceholder("Введите или выберите из списка").fill("Кофейня у причала");
  await editor.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(fix).toHaveCount(0);
  // Исправленный черновик с новым получателем отправляется после создания контрагента.
  await expect.poll(() => zen.pushes.length, { timeout: 20_000 }).toBe(4);
  expect(zen.pushes[2].merchant).toMatchObject([{title: "Кофейня у причала"}]);
  expect(zen.pushes[3].transaction?.[0].merchant).toBe(zen.pushes[2].merchant?.[0].id);
  expect(zen.pushes.flatMap((p) => p.transaction ?? []).map(t => t.id)).toEqual(["good", "next", "later", "suspect"]);
  expect(zen.pushes[3].transaction?.[0].comment).toBe("исправлено");
  await expect(review).toHaveCount(0);
});

test("отказ без ID изолирует две операции, остальные отправляет", async ({ page, zen }) => {
  await page.route("https://api.zenmoney.ru/v8/diff/", (route) => {
    const rows = route.request().postDataJSON()?.transaction as ZenTransaction[] | undefined;
    if (!rows?.some((tx) => tx.id.startsWith("wrong"))) return route.fallback();
    return route.fulfill({
      status: 422, headers: { "Access-Control-Allow-Origin": "*" },
      json: { error: { message: "Invalid transaction" } },
    });
  });
  await seed(page, ["wrong1", "valid1", "valid2", "wrong2"].map((id) => ({ ...good, id })));
  await send(page);
  await page.locator("[data-toast]").getByRole("button", { name: "К очереди" }).click();
  await expect(page.getByRole("button", { name: "Исправить операцию" })).toHaveCount(2);
  expect(zen.pushes.flatMap((p) => p.transaction?.map((t) => t.id))).toEqual(["valid1", "valid2"]);
});

test("из журнала можно открыть отклонённую правку существующей операции", async ({ page, zen }) => {
  await page.route("https://api.zenmoney.ru/v8/diff/", (route) => {
    const rows = route.request().postDataJSON()?.transaction as ZenTransaction[] | undefined;
    if (!rows?.some((tx) => tx.id === expense.id)) return route.fallback();
    return route.fulfill({
      status: 400, headers: { "Access-Control-Allow-Origin": "*" },
      json: { error: { message: "Invalid object Transaction " + expense.id + "." } },
    });
  });
  await seed(page, [good]);
  await page.evaluate(async (id) => {
    type Store = { useEditsStore: { getState: () => { setEdit: (id: string, patch: {comment: string}) => Promise<void> } } };
    const load = (window as unknown as { __store: (name: string) => Promise<Store> }).__store;
    await (await load("useEditsStore")).useEditsStore.getState().setEdit(id, { comment: "Проверка правки" });
  }, expense.id);
  await send(page);
  const toast = page.locator("[data-toast]");
  await expect(toast).toContainText("Дзен-мани не подтвердил операцию");
  await expect(toast).not.toContainText(expense.id);
  expect(zen.pushes.flatMap((p) => p.transaction?.map((t) => t.id))).toEqual(["good"]);
  await page.goto("/settings?tab=source&source=api");
  const debug = page.getByRole("region", { name: "Отладка" });
  await debug.locator("summary").filter({ hasText: "Диагностика синхронизации" }).click();
  await expect(debug.getByRole("button", { name: "Проверить операции" })).toBeVisible();
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  if (await journal.getAttribute("aria-expanded") === "false") await journal.click();
  await debug.getByRole("row").filter({ hasText: "Отправка правок" }).first().click();
  await debug.locator("summary").filter({ hasText: "Пропущенные правки" }).click();
  const fix = debug.getByRole("button", { name: "Исправить операцию" });
  await expect(fix).toBeVisible();
  if (process.env.E2E_SHOTS) await debug.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/server-log.png" });
  await fix.click();
  await expect(page.getByRole("dialog").locator("textarea").first()).toHaveValue("Проверка правки");
});
