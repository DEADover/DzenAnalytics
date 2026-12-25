/**
 * «Открыть демо-данные» без своего аккаунта: выдуманная семья в отдельном
 * аккаунте панели, «Дзен-мани» отвечает из браузера — в сеть не уходит ничего.
 */
import { test, expect, setPushMode } from "./harness";
import type { ZenTransaction } from "../src/lib/zenmoney";

test("демо-данные: открываются из пустой панели, работают без сети, выход стирает их", async ({ page, zen }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "С чего начнём?" })).toBeVisible();
  // Без данных настраивать главную нечего — кнопка погашена.
  const layoutBtn = page.getByRole("button", { name: "Настроить главную" }).first();
  await expect(layoutBtn).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("button", { name: "Открыть демо-данные" }).click();

  const banner = page.getByText("Это демо-данные выдуманной семьи.");
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "С чего начнём?" })).toHaveCount(0);
  await expect(layoutBtn).toHaveAttribute("aria-disabled", "false");

  // История доходит до «сегодня» (часы тестов — 15.10.2026), а не дальше.
  const range = await page.evaluate(async () => {
    type Store = { useDataStore: { getState: () => { transactions: { date: string; kind: string }[] } } };
    const { useDataStore } = await (window as unknown as { __store: (n: string) => Promise<Store> }).__store("useDataStore");
    const txs = useDataStore.getState().transactions;
    const dates = txs.map((t) => t.date).sort();
    return { first: dates[0], last: dates[dates.length - 1], count: dates.length, refunds: txs.filter((t) => t.kind === "refund").length };
  });
  // Возвраты панель распознала как возвраты, а не доходы.
  expect(range.refunds).toBeGreaterThan(20);
  expect(range.last.slice(0, 7)).toBe("2026-10");
  expect(range.last <= "2026-10-15").toBe(true);
  // Пять лет истории.
  expect(range.first.slice(0, 7)).toBe("2021-11");
  expect(range.count).toBeGreaterThan(5000);

  // Счета выдуманной семьи.
  await page.goto("/accounts");
  await expect(page.getByText("Т-Банк Black").first()).toBeVisible();

  // Цели, правила и удалённые дубли.
  await page.goto("/goals");
  await expect(page.getByText("Отпуск в Японии").first()).toBeVisible();
  await page.goto("/rules");
  await expect(page.getByText("Такси — в «Такси»").first()).toBeVisible();
  // Хэштеги — за всё время (за один месяц их немного: так и задумано).
  await page.goto("/tags");
  await page.getByRole("button", { name: "Всё", exact: true }).first().click();
  await expect(page.getByText("Собака").first()).toBeVisible();
  await expect(page.getByText("Лечение").first()).toBeVisible();
  await expect(page.getByText("Отпуск").first()).toBeVisible();
  await page.goto("/recurring");
  await expect(page.getByText("Кинопоиск").first()).toBeVisible();
  await page.goto("/trash");
  await expect(page.getByText("Дубль — списали дважды").first()).toBeVisible();

  // Сравнение: идущий октябрь против сентября.
  await page.goto("/compare");
  await expect(page.getByTestId("compare-track-summary")).toContainText("к тому же дню");

  // В настоящий Дзен-мани не ушло ни одного запроса.
  expect(zen.pulls).toBe(0);
  expect(zen.pushes).toHaveLength(0);

  // Выход — обратно в пустую панель, демо-база стёрта.
  await page.getByRole("button", { name: "Выйти из демо" }).click();
  await expect(page.getByRole("heading", { name: "С чего начнём?" })).toBeVisible({ timeout: 20_000 });
  await expect(banner).toHaveCount(0);
  const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect(dbs.filter((n) => n && n !== "dzenanalytics")).toEqual([]);
});

test("ссылка ?demo сразу открывает демо-данные и убирает метку из адреса", async ({ page, zen }) => {
  await page.goto("/?demo");
  await expect(page.getByText("Это демо-данные выдуманной семьи.")).toBeVisible({ timeout: 20_000 });
  await expect(page).not.toHaveURL(/demo/);
  expect(zen.pulls).toBe(0);
});

test("демо: выдача и возврат долга в валюте выбранного счёта", async ({ page, zen }) => {
  await page.goto("/?demo");
  await expect(page.getByText("Это демо-данные выдуманной семьи.")).toBeVisible({ timeout: 20_000 });
  await page.goto("/transactions");
  await setPushMode(page, "manual");
  const balances = () => page.evaluate(async () => {
    type Cache = typeof import("../src/lib/zenmoneyCache");
    const w = window as unknown as { __store: (name: string) => Promise<Cache> };
    const { loadZenCache } = await w.__store("../lib/zenmoneyCache");
    const cache = (await loadZenCache())!;
    return Object.fromEntries(cache.accounts.map(a => [a.id, a.balance]));
  });
  const before = await balances();
  const editor = page.getByRole("dialog").filter({ hasText: "Новая операция" });
  for (const [title, accountId, currency] of [
    ["Наличные", "a-cash", "RUB"],
    ["Валютный счёт", "a-usd", "USD"],
  ] as const) {
    for (const incoming of [true, false]) {
      await page.locator('button[title="Добавить новую операцию"]').first().click();
      await page.getByRole("menuitem", { name: "Долг" }).or(page.getByRole("button", { name: "Долг", exact: true })).first().click();
      await editor.getByRole("button", { name: incoming ? "Мне дали / вернули" : "Я дал / вернул" }).click();
      await editor.getByPlaceholder("Реальный счёт").fill(title);
      await page.getByRole("option", { name: title, exact: true }).first().click();
      await expect(editor.getByRole("button", { name: "Валюта" })).toContainText(currency);
      const amount = incoming ? 125.25 : 250;
      await editor.getByLabel("Сумма", { exact: true }).first().fill(String(amount));
      const payee = "Демо " + currency;
      await editor.getByPlaceholder("Введите или выберите из списка").fill(payee);
      await editor.getByLabel("Сумма", { exact: true }).first().focus();
      if (process.env.E2E_SHOTS && currency === "USD" && incoming) {
        await editor.screenshot({ path: process.env.E2E_SHOTS + "/debt-form.png", animations: "disabled" });
      }
      await editor.getByRole("button", { name: "Создать", exact: true }).click();
      await expect(editor).toHaveCount(0);
      const drafts = await page.evaluate(async () => {
        type S = { getState: () => { drafts: Record<string, ZenTransaction> } };
        const w = window as unknown as { __store: (name: string) => Promise<Record<string, S>> };
        return (await w.__store("useDraftsStore")).useDraftsStore.getState().drafts;
      });
      const draft = Object.values(drafts ?? {}).find(t => t.payee === payee &&
        (incoming ? t.incomeAccount : t.outcomeAccount) === accountId);
      expect(draft).toMatchObject({ income: amount, outcome: amount, tag: null });
      expect(draft!.incomeInstrument).toBe(draft!.outcomeInstrument);
      expect(incoming ? draft!.outcomeAccount : draft!.incomeAccount).toBe("a-debt-" + currency.toLowerCase());
    }
  }
  await page.reload();
  await expect(page.locator(".op-row").filter({ hasText: "Демо RUB" })).toHaveCount(2);
  await expect(page.locator(".op-row").filter({ hasText: "Демо USD" })).toHaveCount(2);
  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await page.getByRole("dialog").getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.locator('button[title="Нет изменений, ожидающих отправки"]')).toHaveText("0");
  await page.reload();
  const debts = page.locator(".op-row").filter({ hasText: /Демо (USD|RUB)/ });
  await expect(debts).toHaveCount(4);
  await expect(debts.filter({ hasText: "Долг" })).toHaveCount(4);
  expect(await balances()).toEqual({
    ...before,
    "a-cash": before["a-cash"] - 124.75,
    "a-usd": before["a-usd"] - 124.75,
    "a-debt-rub": 124.75,
    "a-debt-usd": 124.75,
  });
  if (process.env.E2E_SHOTS) {
    await debts.first().screenshot({ path: process.env.E2E_SHOTS + "/debt-row.png" });
  }
  expect(zen.pulls).toBe(0);
  expect(zen.pushes).toHaveLength(0);
});

test("уже открытое демо получает счета долгов без сброса истории", async ({ page, zen }) => {
  await page.goto("/?demo");
  const banner = page.getByText("Это демо-данные выдуманной семьи.");
  await expect(banner).toBeVisible({ timeout: 20_000 });
  const count = await page.evaluate(async () => {
    type Cache = typeof import("../src/lib/zenmoneyCache");
    const w = window as unknown as { __store: (name: string) => Promise<Cache> };
    const { loadZenCache, saveZenCache } = await w.__store("../lib/zenmoneyCache");
    const cache = (await loadZenCache())!;
    cache.accounts = cache.accounts.filter(a => a.type !== "debt");
    cache.transactions[0].comment = "Правка до обновления";
    await saveZenCache(cache);
    return cache.transactions.length;
  });
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await expect(banner).toBeVisible();
    const saved = await page.evaluate(async () => {
      type Cache = typeof import("../src/lib/zenmoneyCache");
      const w = window as unknown as { __store: (name: string) => Promise<Cache> };
      const { loadZenCache } = await w.__store("../lib/zenmoneyCache");
      const cache = (await loadZenCache())!;
      return {
        count: cache.transactions.length,
        comment: cache.transactions[0].comment,
        debts: cache.accounts.filter(a => a.type === "debt").map(a => a.instrument).sort(),
      };
    });
    expect(saved).toEqual({ count, comment: "Правка до обновления", debts: [1, 2] });
  }
  expect(zen.pulls).toBe(0);
  expect(zen.pushes).toHaveLength(0);
});
