/**
 * «Вклады» на «Капитале» — сразу под списком счетов, а не в конце страницы
 * после графиков: это подробности по части тех же счетов.
 */
import { test, expect, connectZen } from "./harness";

test("блок «Вклады» — между списком счетов и графиком", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    account: [
      ...diff.account,
      {
        ...diff.account[0],
        id: "acc-deposit",
        title: "Вклад «Надёжный»",
        type: "deposit",
        balance: 300_000,
        startBalance: 300_000,
        startDate: "2026-09-01",
        percent: 16,
        capitalization: true,
        endDateOffset: 12,
        endDateOffsetInterval: "month",
        payoffStep: 1,
        payoffInterval: "month",
      },
    ],
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/accounts");
  const main = page.locator("main");
  const deposits = main.getByText("Вклады", { exact: true }).first();
  await expect(deposits).toBeVisible();
  const list = main.locator("table.acc-table");
  const chart = main.getByText("Остатки по счетам", { exact: true }).first();
  const y = async (l: typeof list) => (await l.boundingBox())!.y;
  expect(await y(deposits)).toBeGreaterThan(await y(list));
  expect(await y(deposits)).toBeLessThan(await y(chart));

  const depositsTable = page.getByRole("region", { name: "Таблица вкладов" });
  const toChart = depositsTable.getByRole("button", { name: "К графику", exact: true });
  if (process.env.E2E_SHOTS) {
    await toChart.hover();
    await expect(page.getByRole("tooltip").filter({ hasText: /^К графику$/ })).toBeVisible();
    await depositsTable.screenshot({ path: `${process.env.E2E_SHOTS}/account-chart-deposit.png`, animations: "disabled" });
  }
  await toChart.click();
  await expect(page.getByRole("region", { name: "График остатков по счетам" })
    .getByText("Остаток по счёту: Вклад «Надёжный»", { exact: true })).toBeInViewport();
});

test("«На конец срока» учитывает все проценты по вкладу (#150)", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const account = diff.account[0];
    return {
      ...diff,
      instrument: diff.instrument.map((i) => i.id === account.instrument
        ? { ...i, title: "Евро", shortTitle: "EUR", symbol: "€" }
        : i),
      account: [...diff.account, {
        ...account,
        id: "acc-deposit-at-end",
        title: "Вклад «В конце срока»",
        type: "deposit",
        balance: 6300,
        startBalance: 6300,
        startDate: "2026-04-23",
        percent: 2.5,
        capitalization: false,
        endDateOffset: 6,
        endDateOffsetInterval: "month",
        payoffStep: 0,
        payoffInterval: null,
      }, {
        ...account,
        id: "acc-deposit-monthly",
        title: "Вклад «Ежемесячный»",
        type: "deposit",
        balance: 8000,
        startBalance: 8000,
        startDate: "2026-07-01",
        percent: 6,
        capitalization: false,
        endDateOffset: 6,
        endDateOffsetInterval: "month",
        payoffStep: 1,
        payoffInterval: "month",
      }],
    };
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/accounts");
  await page.evaluate(async () => {
    type Display = { useDisplayStore: { getState(): { setFractionDigits(value: number): Promise<void> } } };
    type Data = { useDataStore: { getState(): { setBase(value: string): Promise<void> } } };
    const lookup = (window as unknown as { __store: <Store>(name: string) => Promise<Store> }).__store;
    await (await lookup<Data>("useDataStore")).useDataStore.getState().setBase("EUR");
    await (await lookup<Display>("useDisplayStore")).useDisplayStore.getState().setFractionDigits(2);
  });

  const table = page.getByRole("table", { name: "Вклады", exact: true });
  await expect(table.getByRole("columnheader")).toHaveText([
    "Вклад", "Ставка", "До закрытия", "Дата закрытия", "Сумма", "Уже начислено", "Ещё начислится", "На конец срока",
  ]);
  await expect(table.getByRole("columnheader").getByRole("button")).toHaveCount(8);
  const clipped = await table.locator("thead button > span.truncate").evaluateAll((labels) =>
    labels.filter((label) => label.scrollWidth > label.clientWidth + 1).map((label) => label.textContent)
  );
  expect(clipped).toEqual([]);
  const row = table.getByRole("row").filter({ hasText: "Вклад «В конце срока»" });
  const cells = row.getByRole("cell");
  await expect(cells.nth(2)).toHaveText("8 дней");
  await expect(cells.nth(3)).toHaveText("23.10.2026");
  const plain = (value: string) => value.replace(/[\u2060-\u2064]/g, "").replace(/\s+/g, " ");
  await expect.poll(async () => (await cells.allTextContents()).slice(5).map(plain))
    .toEqual(["0,00 €", "+78,75 €", "6 378,75 €"]);
  const monthly = table.getByRole("row").filter({ hasText: "Вклад «Ежемесячный»" });
  await expect(monthly.getByRole("cell").nth(3)).toHaveText("01.01.2027");
  await expect.poll(async () => (await monthly.getByRole("cell").allTextContents()).slice(5).map(plain))
    .toEqual(["≈ 120,00 €", "+120,00 €", "8 240,00 €"]);
  const total = table.locator("tfoot td");

  const dates = table.locator("tbody time");
  const dateHeader = table.getByRole("columnheader", { name: "Дата закрытия", exact: true });
  await expect(dates).toHaveText(["23.10.2026", "01.01.2027"]);
  await dateHeader.getByRole("button").click();
  await expect(dateHeader).toHaveAttribute("aria-sort", "descending");
  await expect(dates).toHaveText(["01.01.2027", "23.10.2026"]);
  await dateHeader.getByRole("button").click();
  await expect(dateHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(dates).toHaveText(["23.10.2026", "01.01.2027"]);
  const sumHeader = table.getByRole("columnheader", { name: "Сумма", exact: true });
  await sumHeader.getByRole("button").click();
  await expect(sumHeader).toHaveAttribute("aria-sort", "descending");
  await expect(dates).toHaveText(["01.01.2027", "23.10.2026"]);
  await expect.poll(async () => (await total.allTextContents()).slice(5).map(plain))
    .toEqual(["≈ 120,00 €", "+198,75 €", "14 618,75 €"]);

  if (process.env.E2E_SHOTS) {
    await dateHeader.getByRole("button").click();
    await dateHeader.getByRole("button").click();
    await page.locator(".card-tray").filter({ has: table }).screenshot({
      path: `${process.env.E2E_SHOTS}/deposits-sort-and-maturity.png`,
      animations: "disabled",
    });
  }
});
