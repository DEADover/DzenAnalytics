import writeXlsxFile from "write-excel-file/node";
import { OPS_COLUMNS, SHEET_OPS } from "../src/lib/importTemplate";
import type { ZenTransaction } from "../src/lib/zenmoney";
import { fullDiff } from "./fixtures/zenAccount";
import { connectZen, expect, readMeta, setPushMode, test, type DiffBody } from "./harness";

test("CSV можно выбрать с клавиатуры, а сведения о загрузке доступны в локальных данных", async ({ page }) => {
  await page.goto("/settings?tab=source&source=csv");
  const choose = page.getByRole("button", { name: /Выберите CSV-файл/ });
  const input = page.getByRole("region", { name: "Источник CSV" }).locator('input[type="file"]');
  const initialBox = await choose.boundingBox();
  await input.setInputFiles({ name: "empty.csv", mimeType: "text/csv", buffer: Buffer.from("date;income") });
  await expect(page.locator("[data-toast]")).toContainText("В файле не нашлось ни одной операции");
  expect(await choose.boundingBox()).toEqual(initialBox);
  const picker = page.waitForEvent("filechooser");
  await choose.press("Enter");
  await (await picker).setFiles({
    name: "test.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([
      "date;income;incomeAccountName;incomeCurrencyShortTitle;outcome;outcomeAccountName;outcomeCurrencyShortTitle",
      "2026-10-10;100;Карта;RUB;0;Карта;RUB",
    ].join("\n")),
  });
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("[data-toast]")).toContainText("Загружено 1 операция");
  await page.goto("/settings?tab=source&source=csv");
  const files = page.getByRole("region", { name: "Файлы и хранение" });
  const local = files.getByText("Локальные данные", { exact: true });
  await expect(files.getByText("1 операция", { exact: true })).toBeVisible();
  const clear = files.getByRole("button", { name: "Очистить локальные данные" });
  await expect(clear).toBeHidden();
  await local.click();
  await expect(files.getByText("CSV-файл", { exact: true })).toBeVisible();
  await expect(clear).toBeVisible();
  await clear.click();
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect(local).toBeVisible();
});

test("импорт из Excel открывается в разделе файлов и выдаёт шаблон", async ({ page }) => {
  await connectZen(page, "/settings?tab=source");
  const files = page.getByRole("region", { name: "Файлы и хранение" });
  const download = files.getByRole("button", { name: "Скачать шаблон" });
  await expect(download).toBeHidden();
  const excel = files.locator("summary").filter({ hasText: "Импорт из Excel" });
  const accounts = page.locator("#accounts");
  await excel.press("Enter");
  await accounts.locator("summary").press("Space");
  await expect(accounts.getByRole("button", { name: "Добавить" })).toBeVisible();
  const titleBox = await excel.getByText("Импорт из Excel").boundingBox();
  const buttonBox = await download.boundingBox();
  expect(Math.abs(titleBox!.x - buttonBox!.x)).toBeLessThanOrEqual(1);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ fullPage: true, animations: "disabled", path: `${process.env.E2E_SHOTS}/files-accounts-expanded.png` });
  }
  await accounts.locator("summary").press("Space");
  const file = page.waitForEvent("download");
  await download.click();
  expect((await file).suggestedFilename()).toMatch(/\.xlsx$/i);
});

test("импорт 6002 операций отправляется порциями и возобновляется после сбоя", async ({ page, zen }) => {
  test.setTimeout(75_000);
  const count = 6002;
  const header = OPS_COLUMNS.map((value) => ({ value, type: String }));
  const rows = Array.from({ length: count }, (_, index) => {
    const amount = index === 54 ? 0 : index === count - 1 ? 100_000 : 100_000 + index;
    return ["10.10.2026", "", "Расход", "Продукты", "Т-Банк", "", amount, "", "", `Импорт ${index + 1}`]
      .map((value) => ({ value, type: typeof value === "number" ? Number : String }));
  });
  const workbook = await writeXlsxFile([{ sheet: SHEET_OPS, data: [header, ...rows] }] as never).toBuffer();
  await connectZen(page, "/settings?tab=source");
  await setPushMode(page, "manual");
  const files = page.getByRole("region", { name: "Файлы и хранение" });
  await files.locator("summary").filter({ hasText: "Импорт из Excel" }).click();
  await files.locator('input[accept=".xlsx"]').setInputFiles({
    name: "Операции.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(workbook),
  });

  const dialog = page.getByRole("dialog", { name: "Проверка файла" });
  const tableRows = dialog.locator("tbody tr");
  const bulk = dialog.getByRole("checkbox", { name: "Отметить все строки списка" });
  await expect(dialog.getByText(/Готово: 6\s000 · С ошибками: 1 · Похоже на дубликаты: 1/)).toBeVisible();
  await expect(tableRows).toHaveCount(50);
  await expect(dialog.getByText("Страница 1 из 121")).toBeVisible();
  await expect(dialog.getByText(/Отмечено: 6\s000/)).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await dialog.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/import-excel-preview.png` });
  }

  await bulk.check();
  await bulk.uncheck();
  await expect(dialog.getByText("Отмечено: 0", { exact: true })).toBeVisible();
  await bulk.check();
  await expect(dialog.getByText(/Отмечено: 6\s001/)).toBeVisible();
  const firstPageHeight = (await dialog.boundingBox())!.height;
  await dialog.getByRole("button", { name: "Последняя страница" }).click();
  await expect(tableRows).toHaveCount(2);
  await expect(dialog.getByText("Страница 121 из 121")).toBeVisible();
  expect((await dialog.boundingBox())!.height).toBe(firstPageHeight);
  const lastRow = dialog.getByRole("checkbox", { name: "Строка 6003", exact: true }).locator("xpath=ancestor::tr");
  await expect(lastRow).toContainText("Похожая операция уже есть");
  await lastRow.getByText("Продукты", { exact: true }).click();
  await dialog.getByRole("textbox", { name: "Сумма", exact: true }).fill("200000");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(lastRow).toContainText("Готово к созданию");
  await expect(dialog.getByText("Страница 121 из 121")).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await dialog.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/import-excel-last-page.png` });
  }

  await dialog.getByRole("button", { name: "Ошибки (1)", exact: true }).click();
  await expect(tableRows).toHaveCount(1);
  await tableRows.first().getByText("Продукты", { exact: true }).click();
  await dialog.getByRole("textbox", { name: "Сумма", exact: true }).fill("200001");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog.getByText(/Готово: 6\s002 · С ошибками: 0 · Похоже на дубликаты: 0/)).toBeVisible();
  await dialog.getByRole("button", { name: /Создать 6\s002 операции/ }).click();
  await expect.poll(async () => (await readMeta<{ draftIds: string[] }[]>(page, "importBatches"))?.[0]?.draftIds.length).toBe(count);
  await expect(dialog).toBeHidden();

  type StoredBatch = { draftIds: string[]; pushedAt?: string };
  const [batch] = (await readMeta<StoredBatch[]>(page, "importBatches"))!;
  const endpoint = "https://api.zenmoney.ru/v8/diff/";
  const attempts: { ids: string[]; bytes: number }[] = [];
  let simulateFailure = true;
  await page.route(endpoint, async (route) => {
    const request = route.request();
    const body = request.postDataJSON() as DiffBody | null;
    if (!body?.transaction?.length) return route.fallback();
    attempts.push({
      ids: body.transaction.map((tx) => tx.id),
      bytes: request.postDataBuffer()!.byteLength,
    });
    if (simulateFailure && zen.pushes.length === 2) {
      return route.fulfill({ status: 500, json: { error: { message: "Server inner error" } } });
    }
    return route.fallback();
  });
  const send = async () => {
    await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
    await page.getByRole("dialog").getByRole("button", { name: "Отправить", exact: true }).click();
  };
  await send();
  const failure = page.locator("[data-toast]").filter({ hasText: "Операций отправлено до сбоя: 200." });
  await expect(failure).toBeVisible({ timeout: 20_000 });
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/import-excel-push-interrupted.png` });
  }
  const checkpoint = zen.pushes.flatMap((push) => (push.transaction ?? []).map((tx) => tx.id));
  expect(checkpoint).toHaveLength(200);
  expect(attempts.slice(2)).toHaveLength(3);
  expect(attempts.slice(2).map((attempt) => attempt.ids)).toEqual(Array(3).fill(attempts[2].ids));
  const accepted = new Set(checkpoint);
  const remaining = batch.draftIds.filter((id) => !accepted.has(id));
  const readPendingIds = async () =>
    Object.keys((await readMeta<Record<string, unknown>>(page, "pendingTransactions")) ?? {}).sort();
  expect(await readPendingIds()).toEqual([...remaining].sort());

  simulateFailure = false;
  await page.reload();
  await expect(page.locator('button[title^="Просмотреть изменения перед отправкой"]')).toHaveText(/5\s802/);
  await send();
  // После повтора сервер последовательно принимает ещё 59 порций.
  await expect.poll(() => zen.pushes.length, { timeout: 30_000 }).toBe(61);
  await expect(page.locator('button[title="Нет изменений, ожидающих отправки"]')).toHaveText("0");
  const retriedIds = zen.pushes.slice(2).flatMap((push) => (push.transaction ?? []).map((tx) => tx.id));
  expect(retriedIds.sort()).toEqual([...remaining].sort());
  expect(zen.pushes).toHaveLength(61);
  for (const { ids, bytes } of attempts) {
    expect(ids.length).toBeLessThanOrEqual(100);
    expect(bytes).toBeLessThanOrEqual(250_000);
  }
  await expect(page.locator("[data-toast]")).toContainText(/создано 5\s802/);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/import-excel-push-finished.png` });
  }
  expect(await readPendingIds()).toEqual([]);
  await expect.poll(async () => (await readMeta<StoredBatch[]>(page, "importBatches"))?.[0]?.pushedAt).toBeTruthy();
  const cache = await readMeta<{ transactions: { id: string }[] }>(page, "zenmoneyCache");
  const cachedIds = new Set(cache?.transactions.map((tx) => tx.id));
  expect(batch.draftIds.filter((id) => !cachedIds.has(id))).toEqual([]);
});

for (const remaining of [0, 1]) {
  test(`после потери ответа уже принятая порция отображается отдельно, в очереди ещё ${remaining}`, async ({ page, zen }) => {
    const sample = fullDiff(0).transaction[0];
    const drafts: ZenTransaction[] = Array.from({ length: 100 + remaining }, (_, i) => ({
      ...sample, id: crypto.randomUUID(), comment: `Проверка отправки ${i + 1}`,
    }));
    await connectZen(page, "/settings?tab=source");
    await setPushMode(page, "manual");
    await page.evaluate(async (txs) => {
      type Stores = { useDraftsStore: { getState: () => { addMany: (rows: ZenTransaction[]) => Promise<void> } } };
      const { useDraftsStore } = await (window as unknown as { __store: (name: string) => Promise<Stores> })
        .__store("useDraftsStore");
      await useDraftsStore.getState().addMany(txs);
    }, drafts);

    let lostReply: ZenTransaction[] | undefined;
    let retrying = false;
    let networkFailures = 0;
    await page.route("https://api.zenmoney.ru/v8/diff/", async (route) => {
      const body = route.request().postDataJSON() as DiffBody | null;
      if (!body) return route.fallback();
      if (body.transaction?.length && !retrying) {
        // Первая порция дошла, но приложение не получило её ответ.
        // Два автоповтора тоже заканчиваются сетевой ошибкой.
        lostReply ??= zen.respond(body).transaction;
        networkFailures++;
        return route.abort("connectionreset");
      }
      if (retrying && lostReply && !body.transaction?.length && body.serverTimestamp > 0) {
        const diff = zen.respond(body);
        const transaction = lostReply;
        lostReply = undefined;
        return route.fulfill({ json: { ...diff, transaction } });
      }
      return route.fallback();
    });

    const send = async () => {
      await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
      await page.getByRole("dialog").getByRole("button", { name: "Отправить", exact: true }).click();
    };
    await send();
    await expect(page.locator("[data-toast]")).toContainText(
      "Браузер не получил ответ Дзен-мани. Проверьте интернет. Перед повторной отправкой выполните полную синхронизацию и проверьте очередь правок.",
      { timeout: 20_000 },
    );
    expect(networkFailures).toBe(3);
    expect(zen.pushes).toHaveLength(1);
    expect(lostReply).toHaveLength(100);

    retrying = true;
    await send();
    const notice = page.locator("[data-toast]").filter({ hasText: "Уже отправлены: 100" });
    await expect(notice).toBeVisible();
    await expect(notice).not.toContainText(/пропущено/i);
    if (remaining) await expect(notice).toContainText("создано 1");
    if (process.env.E2E_SHOTS) {
      const variant = remaining ? "with-new" : "only";
      await notice.screenshot({
        path: `${process.env.E2E_SHOTS}/push-already-sent-notice-${variant}.png`, animations: "disabled",
      });
    }

    await expect(page.locator('button[title="Нет изменений, ожидающих отправки"]')).toHaveText("0");
    expect(zen.pushes.slice(1).flatMap((push) => push.transaction?.map((tx) => tx.id) ?? []))
      .toEqual(drafts.slice(100).map((tx) => tx.id));
    const shownIds = await page.evaluate(async () => {
      type Stores = { useDataStore: { getState: () => { transactionsRaw: { id: string }[] } } };
      const { useDataStore } = await (window as unknown as { __store: (name: string) => Promise<Stores> })
        .__store("useDataStore");
      return useDataStore.getState().transactionsRaw.map((tx) => tx.id);
    });
    const ids = new Set(drafts.map((tx) => tx.id));
    expect(shownIds.filter((id) => ids.has(id)).sort()).toEqual([...ids].sort());

    const debug = page.getByRole("region", { name: "Отладка" });
    await debug.getByRole("button", { name: /^Журнал синхронизаций/ }).scrollIntoViewIfNeeded();
    await debug.getByRole("button", { name: /^Журнал синхронизаций/ }).click();
    const result = debug.getByRole("row").filter({ hasText: "Уже отправлены: 100" });
    await expect(result).toHaveCount(1);
    await expect(result).toContainText("Успешно");
    await expect(result.getByRole("cell").nth(3)).toHaveText(String(remaining));
    await expect(result).not.toContainText(/пропущено/i);
    if (process.env.E2E_SHOTS && remaining) {
      await debug.screenshot({
        path: `${process.env.E2E_SHOTS}/push-already-sent-journal.png`, animations: "disabled",
      });
    }
  });
}
