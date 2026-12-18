/**
 * Журнал синхронизаций: итог записи («Без изменений», «+N новых/изменённых»,
 * «Отправлено: N») — своим столбцом «Результат», а не хвостом к типу.
 */
import { test, expect, connectZen, setPushMode } from "./harness";

test("пустая отправка не попадает в журнал, а пропуски остаются видны", async ({ page }) => {
  await connectZen(page, "/settings?tab=source");
  await setPushMode(page, "manual");
  await page.evaluate(async () => {
    type Log = typeof import("../src/store/useSyncLogStore");
    const { __store } = window as unknown as { __store: (name: string) => Promise<Log> };
    const { append } = (await __store("useSyncLogStore")).useSyncLogStore.getState();
    // Журнал предыдущей версии до перезагрузки.
    const push = { kind: "push", title: "Отправка правок" } as const;
    await append({ ...push, status: "ok", summary: "Нет изменений для отправки" });
    await append({ ...push, status: "partial", summary: "Нет изменений для отправки. Пропущено: 1",
      details: { skipped: [{ id: "sample", reason: "Категория удалена" }] } });
  });
  await page.reload();
  const debug = page.getByRole("region", { name: "Отладка" });
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  await journal.click();
  const rows = debug.locator("tbody tr");
  await expect(rows.filter({ hasText: "Пропущено: 1" })).toHaveCount(1);
  await expect(rows).toHaveCount(2);
  const result = await page.evaluate(async () => {
    type Zen = { useZenmoneyStore: { getState(): { pushPendingEdits(): Promise<unknown> } } };
    const { __store } = window as unknown as { __store: (name: string) => Promise<Zen> };
    return (await __store("useZenmoneyStore")).useZenmoneyStore.getState().pushPendingEdits();
  });
  expect(result).toMatchObject({ pushed: 0, created: 0, skipped: [] });
  await expect(journal).toContainText("2 записи");
  await expect(rows.filter({ hasText: "Отправка правок" })).toHaveCount(1);
  await expect(rows.filter({ hasText: /синхронизация/i })).toHaveCount(1);
  if (process.env.E2E_SHOTS) {
    await debug.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/sync-log-filtered.png` });
  }
});

test("журнал раскрывается под своим заголовком на всю ширину", async ({ page }) => {
  await connectZen(page, "/settings?tab=source");
  const debug = page.getByRole("region", { name: "Отладка" });
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  await expect(journal.locator("xpath=following-sibling::*[1]")).toHaveClass("collapse-box");
  const toggle = () => journal.evaluate(async (button: HTMLButtonElement) => {
    const section = button.closest("section")!;
    const summary = section.querySelector(".data-section-summary")!;
    const diagnostics = section.querySelector("#sync-diagnostics")!;
    const body = button.nextElementSibling!;
    const read = () => {
      const top = section.getBoundingClientRect().top;
      return {
        height: body.getBoundingClientRect().height,
        summary: summary.getBoundingClientRect().height,
        diagnostics: diagnostics.getBoundingClientRect().top - top,
        gap: body.getBoundingClientRect().top - button.getBoundingClientRect().bottom,
      };
    };
    const frames = [read()];
    button.click();
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      frames.push(read());
    } while (performance.now() - start < 420);
    const before = frames[0].height;
    const after = frames.at(-1)!.height;
    const lo = Math.min(before, after);
    const hi = Math.max(before, after);
    return {
      before, after,
      intermediate: frames.some(({ height }) => height > lo && height < hi),
      stable: frames.every(({ summary, diagnostics, gap }) =>
        summary === frames[0].summary && diagnostics === frames[0].diagnostics && Math.abs(gap) <= 1
      ),
      sameWidth: Math.abs(body.getBoundingClientRect().width - section.clientWidth) <= 1,
    };
  });

  const opening = await toggle();
  expect(opening).toMatchObject({ before: 0, intermediate: true, stable: true, sameWidth: true });
  expect(opening.after).toBeGreaterThan(0);
  if (process.env.E2E_SHOTS) {
    await debug.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/sync-log-disclosure.png` });
  }
  expect(await toggle()).toEqual({ ...opening, before: opening.after, after: 0 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await toggle()).toEqual({ ...opening, intermediate: false });
});

test("журнал: тип и результат — разными столбцами, в одну строку", async ({ page }) => {
  await connectZen(page, "/settings");
  const debug = page.getByRole("region", { name: "Отладка" });
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  await expect(journal).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ width: 1280, height: 900 });
  await journal.press("Space");
  await expect(journal).toHaveAttribute("aria-expanded", "true");
  const table = page.locator("table", { has: page.getByRole("columnheader", { name: /Результат/ }) });
  await expect(table).toBeVisible();
  const row = table.locator("tbody tr").first();
  const cells = row.locator("td");
  await expect(cells.nth(0)).toHaveText(/синхронизация/i);
  await expect(cells.nth(1)).not.toHaveText(/синхронизация/i);
  const clear = debug.getByRole("button", { name: "Очистить", exact: true });
  const debugBox = (await debug.boundingBox())!;
  const clearBox = (await clear.boundingBox())!;
  expect(clearBox.x + clearBox.width).toBeLessThanOrEqual(debugBox.x + debugBox.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await page.setViewportSize({ width: 1440, height: 900 });
  const lastColumn = (await table.getByRole("columnheader", { name: "Статус" }).boundingBox())!;
  const bounds = (await debug.boundingBox())!;
  expect(lastColumn.x + lastColumn.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
  // Ни одна ячейка строки не переносится на вторую строку.
  const heights = await cells.evaluateAll((tds) => tds.map((td) => Math.round(td.getBoundingClientRect().height)));
  expect(new Set(heights).size).toBe(1);
  await page.reload();
  await expect(journal).toHaveAttribute("aria-expanded", "true");
  await expect(table).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ fullPage: true, animations: "disabled", path: `${process.env.E2E_SHOTS}/sync-log.png` });
  }
});

test("история синхронизаций доступна в разделе отладки после отключения", async ({ page }) => {
  await connectZen(page, "/settings?tab=source&source=api");
  const source = page.getByRole("region", { name: "Источник данных", exact: true });
  const debug = page.getByRole("region", { name: "Отладка" });
  const disconnect = source.getByRole("button", { name: "Отключить", exact: true });
  await disconnect.click();
  await page.getByRole("dialog").getByRole("button", { name: "Отключить", exact: true }).click();
  await expect(source.getByText(/Подключите аккаунт/)).toBeVisible();

  await page.reload();
  await expect(debug).toBeVisible();
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  await expect(debug.getByText("Диагностика синхронизации")).toHaveCount(0);
  await expect(disconnect).toBeHidden();
  await journal.click();
  const table = debug.getByRole("table");
  await expect(table.getByRole("columnheader", { name: /Результат/ })).toBeVisible();
  await expect(table.locator("tbody tr").first().locator("td").first()).toHaveText(/синхронизация/i);
});

test("страницы журнала доступны после раскрытия и сохраняются при сворачивании", async ({ page }) => {
  await connectZen(page, "/settings?tab=source");
  await page.evaluate(async () => {
    type Log = typeof import("../src/store/useSyncLogStore");
    const { __store } = window as unknown as { __store: (name: string) => Promise<Log> };
    const { append } = (await __store("useSyncLogStore")).useSyncLogStore.getState();
    for (let i = 1; i <= 20; i++) {
      await append({ kind: "push", status: "ok", title: "Отправка правок", summary: `Создано: ${i}` });
    }
  });
  const debug = page.getByRole("region", { name: "Отладка" });
  const journal = debug.getByRole("button", { name: /^Журнал синхронизаций/ });
  const next = debug.getByRole("button", { name: "Следующая" });
  const prev = debug.getByRole("button", { name: "Предыдущая" });
  const rows = debug.getByRole("table").locator("tbody tr");
  await expect(next).toHaveCount(0);
  await journal.click();
  await expect(prev).toBeDisabled();
  await expect(rows.first()).toContainText("Создано: 20");
  await next.click();
  await expect(rows.first()).toContainText("Создано: 10");
  await journal.click();
  await expect(next).toHaveCount(0);
  await journal.click();
  await expect(debug.getByText("Страница 2 из 3")).toBeVisible();
  await next.press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(next).toBeDisabled();
  await prev.click();
  await expect(debug.getByText("Страница 2 из 3")).toBeVisible();
  await debug.getByRole("button", { name: "Записей на странице" }).click();
  await debug.getByRole("option", { name: "20", exact: true }).click();
  await expect(debug.getByText("Страница 1 из 2")).toBeVisible();
  await expect(rows).toHaveCount(20);
});
