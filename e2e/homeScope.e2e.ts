/** Настройки фильтров и выбора месяца на главной (#130, #147). */
import { test, expect, connectZen, choose } from "./harness";
import type { Locator, Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

const tile = (page: Page, name: string) => page.locator(`[data-tour="widget-${name}"]`);
const monthPicker = (page: Page) => page.getByRole("group", { name: "Выбор месяца на главной" });

async function toggleSettings(page: Page, ...names: Array<"Выбор месяца" | "Фильтры">) {
  await expect(tile(page, "month")).toBeVisible();
  await page.getByRole("button", { name: "Настроить главную" }).first().click();
  for (const name of names) await page.getByRole("switch", { name, exact: true }).click();
  await page.getByRole("button", { name: "Готово" }).click();
}

const toggleBoth = (page: Page) => toggleSettings(page, "Выбор месяца", "Фильтры");

test("по умолчанию главная прежняя: ни фильтров, ни листания месяца", async ({ page }) => {
  await connectZen(page, "/");
  await expect(tile(page, "month")).toBeVisible();
  await expect(monthPicker(page)).toHaveCount(0);
  await expect(page.getByPlaceholder(/Фильтр: получатель/)).toHaveCount(0);
  // Месяц из ссылки без настройки не действует.
  await page.goto("/?month=2026-08");
  await expect(tile(page, "month")).toContainText("Октябрь");
});

test("настройка включает фильтры и листание; столбец графика выбирает месяц", async ({ page }) => {
  await connectZen(page, "/");
  await toggleBoth(page);
  await expect(page.getByPlaceholder(/Фильтр: получатель/)).toBeVisible();
  await expect(tile(page, "month")).toContainText("Октябрь");
  await expect(tile(page, "month")).toContainText(/План\D*25\s000/);

  // Первый столбец доходов — самый старый месяц на графике.
  await tile(page, "cashflow").locator(".recharts-bar-rectangle").first().click();
  await expect(page).toHaveURL(/\/\?month=\d{4}-\d{2}$/);
  await expect(tile(page, "categories")).toContainText("Доходы по категориям");
  await expect(tile(page, "month")).toContainText("Месяц завершён");
  // Запланированные операции остаются про идущий месяц.
  await expect(tile(page, "upcoming")).toBeVisible();

  // Значок в дорожке периода возвращает к идущему месяцу.
  await page.getByRole("button", { name: /Вернуться к текущему месяцу/ }).first().click();
  await expect(page).toHaveURL(/\/$/);
  await expect(tile(page, "month")).toContainText("Октябрь");

  // Настройка пережила перезагрузку; месяц из ссылки открывается сразу.
  await page.goto("/?month=2026-09");
  await expect(tile(page, "month")).toContainText("Сентябрь");
  await page.getByRole("button", { name: "Следующий период" }).first().click();
  await expect(tile(page, "month")).toContainText("Октябрь");
  await expect(page.getByRole("button", { name: "Дальше операций нет" }).first()).toBeDisabled();
});

test("доходы по категориям показывают зарплату даже без расходов в этой категории", async ({ page }) => {
  await connectZen(page, "/");
  await toggleSettings(page, "Выбор месяца");
  const categories = tile(page, "categories");
  const rows = categories.locator("[data-categories-list] button");
  await choose(categories, "Что показывать", "Доходы");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Зарплата");
  await expect(rows.first()).toContainText(/150\s000/);

  await choose(categories, "Что показывать", "Расходы");
  await expect(rows.filter({ hasText: "Продукты" })).toBeVisible();
  await expect(rows.filter({ hasText: "Зарплата" })).toHaveCount(0);
});

test("можно листать месяцы без панели и без применения сохранённых фильтров (#147)", async ({ page }) => {
  await connectZen(page, "/");
  await setFilter(page, "accounts", ["acc-cash"]);
  await toggleSettings(page, "Выбор месяца");
  await expect(page.getByPlaceholder(/Фильтр: получатель/)).toHaveCount(0);
  await expect(tile(page, "accounts")).toContainText("Т-Банк");
  await monthPicker(page).getByRole("button", { name: "Предыдущий период" }).click();
  await expect(page).toHaveURL(/month=2026-09$/);
  await expect(tile(page, "month")).toContainText("Сентябрь");
  await page.reload();
  await expect(tile(page, "month")).toContainText("Сентябрь");
  await expect(page.getByPlaceholder(/Фильтр: получатель/)).toHaveCount(0);
});

test("фильтры работают без общего выбора месяца (#147)", async ({ page }) => {
  await connectZen(page, "/?month=2026-09");
  await toggleSettings(page, "Фильтры");
  await expect(page.getByPlaceholder(/Фильтр: получатель/)).toBeVisible();
  await expect(monthPicker(page)).toHaveCount(0);
  await setFilter(page, "accounts", ["acc-cash"]);
  await expect(tile(page, "month")).toContainText("Октябрь");
  await expect(tile(page, "month").getByText(/^План/).filter({ visible: true })).toHaveCount(0);
  await expect(tile(page, "accounts")).toContainText("Наличные");
  await expect(tile(page, "accounts")).not.toContainText("Т-Банк");
  await page.reload();
  await expect(page.getByPlaceholder(/Фильтр: получатель/)).toBeVisible();
  await expect(monthPicker(page)).toHaveCount(0);
});

test("старая настройка включает оба переключателя, затем они сохраняются отдельно (#147)", async ({ page }) => {
  await connectZen(page, "/");
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("dzenanalytics");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("meta", "readwrite");
      tx.objectStore("meta").put({ homeFilters: true }, "displaySettings");
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  }));
  await page.reload();
  await expect(monthPicker(page)).toBeVisible();
  await expect(page.getByPlaceholder(/Фильтр: получатель/)).toBeVisible();
  await toggleSettings(page, "Выбор месяца");
  await page.reload();
  await expect(page.getByPlaceholder(/Фильтр: получатель/)).toBeVisible();
  await expect(monthPicker(page)).toHaveCount(0);
});

test("фильтр счетов пересчитывает статьи, итоги и остатки; план не показывается", async ({ page }) => {
  await connectZen(page, "/");
  await toggleBoth(page);
  const rows = tile(page, "categories").locator("[data-categories-list] button");
  await expect.poll(() => rows.count()).toBeGreaterThan(1);
  await expect(tile(page, "accounts")).toContainText("Т-Банк");
  // Где стоят кнопки «Итогов месяца» до фильтра — после него они не должны съехать.
  const cta = tile(page, "month").getByRole("link", { name: "Лента операций" });
  const before = await cta.boundingBox();

  await page.evaluate(async () => {
    type S = { getState: () => { setSet: (kind: string, values: Set<string>) => void } };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
    const { useFiltersStore } = await store("useFiltersStore");
    useFiltersStore.getState().setSet("accounts", new Set(["acc-cash"]));
  });

  // С наличных в этом месяце одна трата.
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Еда вне дома");
  // План считается по всем счетам — под фильтром его рядом с фактом нет.
  await expect(tile(page, "month").getByText(/^План/).first()).toBeHidden();
  // Строка плана скрыта, но место держит: блок не прыгает от смены фильтра.
  const after = await cta.boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(1);
  // Остатки — только по отмеченному счёту.
  await expect(tile(page, "accounts")).toContainText("Наличные");
  await expect(tile(page, "accounts")).not.toContainText("Т-Банк");
});

test("выключенная настройка возвращает главную к идущему месяцу и всем счетам", async ({ page }) => {
  await connectZen(page, "/");
  await toggleBoth(page);
  await page.goto("/?month=2026-09");
  await expect(tile(page, "month")).toContainText("Сентябрь");
  await toggleBoth(page);
  await expect(tile(page, "month")).toContainText("Октябрь");
  await expect(page.getByPlaceholder(/Фильтр: получатель/)).toHaveCount(0);
});

/** Поставить общий фильтр так же, как это делает панель фильтров. */
async function setFilter(page: Page, kind: string, values: string[]) {
  await page.evaluate(
    async ([k, v]) => {
      type S = { getState: () => { setSet: (kind: string, values: Set<string>) => void } };
      const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
      const { useFiltersStore } = await store("useFiltersStore");
      useFiltersStore.getState().setSet(k as string, new Set(v as string[]));
    },
    [kind, values] as const
  );
}

/** Поставить на главную виджеты, которые стандартно сняты. */
async function showWidgets(page: Page, keys: string[]) {
  await page.evaluate(async (list) => {
    type S = { getState: () => { setHidden: (key: string, hidden: boolean) => Promise<void> } };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
    const { useDashboardLayoutStore } = await store("useDashboardLayoutStore");
    for (const key of list) await useDashboardLayoutStore.getState().setHidden(key, false);
  }, keys);
}

/** Крупное число виджета — первое, что в нём набрано моноширинным. */
const bigNumber = (page: Page, name: string) =>
  tile(page, name).locator(".font-mono").first().innerText();

const cents = (text: string) =>
  Math.round(Number(text.replace(/[^\d,−-]/g, "").replace("−", "-").replace(",", ".")) * 100);

test("«Капитал»: кредиты, долги и минус на счёте видны отдельными строками (#152)", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const bank = diff.account.find((a) => a.id === "acc-tbank")!;
    const debtAccount = "acc-debt";
    const debt = {
      ...diff.transaction[0],
      date: "2026-10-10",
      viewed: true,
      tag: null,
      comment: null,
      income: 25000.23,
      outcome: 25000.23,
      incomeInstrument: bank.instrument,
      outcomeInstrument: bank.instrument,
    };
    return {
      ...diff,
      transaction: [
        ...diff.transaction,
        { ...debt, id: "debt-lent", incomeAccount: debtAccount, outcomeAccount: bank.id, payee: "Иван" },
        { ...debt, id: "debt-borrowed", incomeAccount: bank.id, outcomeAccount: debtAccount, payee: "Мария" },
      ],
      account: [
        { ...bank, balance: 100000.31 },
        { ...bank, id: "acc-minus", title: "Обычная карта с минусом", balance: -365.22 },
        { ...bank, id: "acc-save", title: "Резерв", type: "checking", savings: true, balance: 50000.05, archive: true },
        { ...bank, id: "acc-loan", title: "Кредит", type: "loan", balance: -8000.01 },
        { ...bank, id: "acc-credit-card", title: "Кредитная карта", creditLimit: 10000, balance: -4200.03 },
        { ...bank, id: debtAccount, title: "Долги", type: "debt", balance: 0 },
        { ...bank, id: "acc-payable", title: "Долги мои", type: "debt", balance: -600.13 },
        { ...bank, id: "acc-off-balance", title: "Вне баланса", balance: 4321, inBalance: false },
      ],
    };
  };
  await connectZen(page, "/");
  await showWidgets(page, ["capital"]);
  await toggleSettings(page, "Фильтры");
  await page.evaluate(async () => {
    const store = (window as unknown as {
      __store: (name: string) => Promise<typeof import("../src/store/useDisplayStore")>;
    }).__store;
    const { useDisplayStore } = await store("useDisplayStore");
    await useDisplayStore.getState().setFractionDigits(2);
  });

  const widget = tile(page, "capital");
  const breakdown = widget.locator("dl").filter({ has: page.getByText("На счетах", { exact: true }) });
  const expectParts = async (labels: string[], amounts: number[]) => {
    await expect(breakdown.locator("dt")).toHaveText(labels);
    const values = (await breakdown.locator("dd").allTextContents()).map(cents);
    expect(values).toEqual(amounts);
    expect(cents(await bigNumber(page, "capital"))).toBe(values.reduce((sum, amount) => sum + amount, 0));
  };

  await expectParts(
    ["На счетах", "Накопления", "Мне должны", "Я должен", "Кредиты и кредитки", "Отрицательные остатки"],
    [10000031, 5000005, 2500023, -2560036, -1220004, -36522],
  );
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => breakdown.evaluate((list) => {
      const card = list.closest(".tray-core")!.getBoundingClientRect();
      const content = list.getBoundingClientRect();
      return content.bottom <= card.bottom - 12 && content.right <= card.right - 12;
    })).toBe(true);
  }
  if (process.env.E2E_SHOTS) {
    await widget.screenshot({ path: `${process.env.E2E_SHOTS}/capital-breakdown.png`, animations: "disabled" });
  }
  await setFilter(page, "accounts", ["acc-tbank", "Долги мои"]);
  await expectParts(["На счетах", "Я должен"], [10000031, -60013]);
});

for (const inBalance of [true, false]) {
  test(`брокерский счёт ${inBalance ? "в балансе" : "вне баланса"}: Капитал совпадает с Совокупным балансом (#153)`, async ({ page, zen }) => {
    zen.patchFull = (diff) => {
      const bank = diff.account.find((a) => a.id === "acc-tbank")!;
      return {
        ...diff,
        account: [
          { ...bank, balance: 200000.25 },
          { ...bank, id: "acc-reserve", title: "Резерв", type: "checking", balance: 50000.75, savings: true },
          { ...bank, id: "acc-broker", title: "Брокерский счёт", type: "checking", balance: 120000.50, inBalance },
        ],
        transaction: diff.transaction.filter((t) => t.incomeAccount === bank.id && t.outcomeAccount === bank.id),
      };
    };
    await connectZen(page, "/");
    await showWidgets(page, ["capital"]);
    await page.evaluate(async () => {
      const store = (window as unknown as {
        __store: (name: string) => Promise<typeof import("../src/store/useDisplayStore")>;
      }).__store;
      const { useDisplayStore } = await store("useDisplayStore");
      await useDisplayStore.getState().setFractionDigits(2);
    });

    const widget = tile(page, "capital");
    const settings = page.getByRole("button", { name: "Быстрые настройки", exact: true });
    const offBalanceSwitch = page.getByRole("switch", { name: /^Счета вне баланса/ });
    const setOffBalance = async (include: boolean) => {
      await settings.click();
      await expect(offBalanceSwitch).toBeVisible();
      if (await offBalanceSwitch.getAttribute("aria-checked") !== String(include)) {
        await offBalanceSwitch.click();
      }
      await expect(offBalanceSwitch).toHaveAttribute("aria-checked", String(include));
      await page.keyboard.press("Escape");
      await expect(offBalanceSwitch).toBeHidden();
    };

    for (const include of [true, false]) {
      const brokerIncluded = inBalance || include;
      const expected = brokerIncluded ? 37000150 : 25000100;
      const shot = include ? "included" : "excluded";
      await setOffBalance(include);
      await expect(widget).toContainText(include ? "Все счета, включая внебалансовые" : "Только счета в балансе");
      await expect.poll(async () => cents(await bigNumber(page, "capital"))).toBe(expected);
      const onAccounts = widget.locator("dl").filter({ has: page.getByText("На счетах", { exact: true }) });
      await expect(onAccounts).toBeVisible();
      expect(cents(await onAccounts.locator("dd").first().innerText())).toBe(brokerIncluded ? 32000075 : 20000025);
      if (!inBalance && process.env.E2E_SHOTS) {
        await widget.screenshot({ path: `${process.env.E2E_SHOTS}/capital-broker-${shot}.png`, animations: "disabled" });
      }

      await page.goto("/accounts");
      await page.getByRole("group", { name: "Период", exact: true })
        .getByRole("button", { name: "Всё", exact: true }).click();
      const kpi = page.locator("div.min-w-0", { has: page.locator(".label", { hasText: /^Совокупный баланс$/ }) })
        .first();
      await expect.poll(async () => cents(await kpi.locator(".stat-num").innerText())).toBe(expected);
      const brokerRow = page.getByRole("row").filter({ hasText: "Брокерский счёт" });
      await expect(brokerRow).toContainText("Банковский счёт");
      if (!inBalance && process.env.E2E_SHOTS) {
        await kpi.screenshot({ path: `${process.env.E2E_SHOTS}/combined-balance-broker-${shot}.png`, animations: "disabled" });
      }
      await page.goto("/");
    }

    await toggleSettings(page, "Фильтры");
    const accounts = page.getByRole("button", { name: /^Счета:/ });
    const broker = page.getByRole("checkbox", { name: "Брокерский счёт", exact: true });
    if (!inBalance) {
      await expect(accounts).toHaveText("Счета: В балансе (2)");
      await accounts.click();
      await expect(broker).not.toBeChecked();
      await page.getByRole("checkbox", { name: "Резерв", exact: true }).uncheck();
      await page.getByRole("checkbox", { name: "Т-Банк", exact: true }).uncheck();
    } else {
      await accounts.click();
      await page.getByRole("button", { name: "Снять все", exact: true }).click();
    }
    await broker.check();
    await page.keyboard.press("Escape");
    await expect(page.getByText("Под фильтры не попала ни одна операция")).toBeVisible();
    await expect(widget).toContainText("Счета по фильтру");
    await expect.poll(async () => cents(await bigNumber(page, "capital"))).toBe(12000050);
    if (!inBalance && process.env.E2E_SHOTS) {
      await widget.screenshot({ path: `${process.env.E2E_SHOTS}/capital-broker-selected.png`, animations: "disabled" });
    }
  });
}

test("фильтр статей меняет график и итоги, но не капитал и не свободные деньги", async ({ page }) => {
  await connectZen(page, "/");
  // Часть виджетов стандартно снята — ставим, чтобы сверить их с фильтром.
  await showWidgets(page, ["freeMoney", "capital"]);
  await toggleBoth(page);
  await expect(tile(page, "freeMoney")).toBeVisible();
  const before = {
    month: await bigNumber(page, "month"),
    accounts: await bigNumber(page, "accounts"),
    capital: await bigNumber(page, "capital"),
    free: await tile(page, "freeMoney").innerText(),
    planned: await tile(page, "upcoming").innerText(),
  };

  // Только «Дом»: сальдо месяца другое, а деньги на счетах те же.
  await setFilter(page, "categories", ["Дом"]);
  await expect.poll(() => bigNumber(page, "month")).not.toBe(before.month);
  const rows = tile(page, "categories").locator("[data-categories-list] button");
  await expect(rows).toHaveCount(1);
  expect(await bigNumber(page, "accounts")).toBe(before.accounts);
  expect(await bigNumber(page, "capital")).toBe(before.capital);

  // Фильтр счетов меняет и капитал, и остатки — но не «Свободные деньги» и не
  // «Запланированные операции»: они про идущий месяц и весь бюджет.
  await setFilter(page, "categories", []);
  await setFilter(page, "accounts", ["acc-cash"]);
  await expect.poll(() => bigNumber(page, "accounts")).not.toBe(before.accounts);
  await expect.poll(() => bigNumber(page, "capital")).not.toBe(before.capital);
  expect(await tile(page, "freeMoney").innerText()).toBe(before.free);
  expect(await tile(page, "upcoming").innerText()).toBe(before.planned);
});

test("даты выделения на графике капитала рисуются над кривой и точками", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const bank = diff.account.find((a) => a.id === "acc-tbank")!;
    const sample = diff.transaction[0];
    const balances: [string, number][] = [
      ["2026-01-10", 2_680_000], ["2026-02-13", 2_750_000], ["2026-03-04", 2_640_000],
      ["2026-03-24", 2_810_000], ["2026-04-16", 3_840_000], ["2026-05-09", 3_680_000],
      ["2026-06-05", 3_850_000], ["2026-06-28", 3_740_000], ["2026-07-26", 3_940_000],
      ["2026-08-03", 3_885_000], ["2026-08-22", 3_965_000], ["2026-09-02", 3_935_000],
      ["2026-09-10", 4_000_000], ["2026-09-19", 3_915_000], ["2026-10-03", 3_995_000],
      ["2026-10-12", 3_965_000],
    ];
    const startBalance = 2_500_000;
    return {
      ...diff,
      account: [{ ...bank, startDate: "2026-01-01", startBalance, balance: balances.at(-1)![1] }],
      reminder: [],
      reminderMarker: [],
      transaction: balances.map(([date, balance], i) => {
        const change = balance - (balances[i - 1]?.[1] ?? startBalance);
        return {
          ...sample, id: "capital-point-" + i, date,
          incomeAccount: bank.id, outcomeAccount: bank.id,
          income: Math.max(0, change), outcome: Math.max(0, -change),
          tag: null, payee: null, comment: null,
        };
      }),
    };
  };
  await connectZen(page, "/");
  await showWidgets(page, ["capital"]);

  const verifyDateLayer = async (card: Locator, screenshot: string) => {
    const chart = card.locator(".recharts-wrapper");
    const grid = chart.locator(".recharts-cartesian-grid");
    await grid.scrollIntoViewIfNeeded();
    const plot = (await grid.boundingBox())!;
    const y = plot.y + plot.height / 2;
    const dates = chart.locator("text").filter({ hasText: /^\d{2}\.\d{2}\.\d{4}$/ });
    await page.mouse.move(plot.x + plot.width * 0.21, y);
    await expect(chart.locator(".recharts-active-dot").first()).toBeVisible();
    await page.mouse.down();
    await page.mouse.move(plot.x + plot.width * 0.88, y, { steps: 12 });
    await expect(dates).toHaveCount(2);
    await page.mouse.up();
    await page.mouse.move(0, 0);

    await expect(card.getByRole("button", { name: "Снять выделение" })).toBeVisible();
    await expect(chart.locator(".recharts-reference-dot")).toHaveCount(2);
    // В SVG позднее дерево рисуется поверх раннего. Оба заполненных фона
    // должны оказаться после кривых и кругов в порядке отрисовки.
    await expect.poll(() => dates.evaluateAll((labels) => {
      const svg = labels[0].closest("svg")!;
      const strokes = [...svg.querySelectorAll(".recharts-line-curve, .recharts-area-curve, .recharts-reference-dot")];
      return strokes.length > 0 && labels.every((label) =>
        !!label.parentElement?.querySelector("rect") &&
        strokes.every((stroke) => Boolean(stroke.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING))
      );
    })).toBe(true);

    if (process.env.E2E_SHOTS) {
      await chart.screenshot({ path: `${process.env.E2E_SHOTS}/${screenshot}.png`, animations: "disabled" });
    }
    await page.keyboard.press("Escape");
    await expect(dates).toHaveCount(0);
  };

  await verifyDateLayer(tile(page, "capital"), "capital-range-dates");
  await page.goto("/accounts");
  await page.getByRole("group", { name: "Период", exact: true })
    .getByRole("button", { name: "Всё", exact: true }).click();
  const chartType = page.getByRole("group", { name: "Вид графика" });
  const accountCard = page.locator(".card-tray").filter({ has: chartType });
  await chartType.getByRole("button", { name: "Совокупно" }).click();
  await verifyDateLayer(accountCard, "accounts-range-dates");
  await chartType.getByRole("button", { name: "По счетам" }).click();
  await verifyDateLayer(accountCard, "accounts-stacked-range-dates");
});

test("виджеты месяца следуют выбранному месяцу; статья открывает его операции", async ({ page }) => {
  await connectZen(page, "/");
  await showWidgets(page, ["donutExpense", "donutIncome", "capital", "monthOverMonth", "activity"]);
  await toggleBoth(page);
  const october = {
    month: await bigNumber(page, "month"),
    mom: await tile(page, "monthOverMonth").innerText(),
    donut: await tile(page, "donutExpense").innerText(),
    activity: await tile(page, "activity").innerText(),
    capital: await bigNumber(page, "capital"),
    accounts: await bigNumber(page, "accounts"),
  };

  await page.goto("/?month=2026-08");
  await expect(tile(page, "month")).toContainText("Август");
  expect(await bigNumber(page, "month")).not.toBe(october.month);
  expect(await tile(page, "monthOverMonth").innerText()).not.toBe(october.mom);
  expect(await tile(page, "donutExpense").innerText()).not.toBe(october.donut);
  expect(await tile(page, "activity").innerText()).not.toBe(october.activity);
  await expect(tile(page, "activity")).toContainText("авг");
  await expect(tile(page, "donutIncome")).toContainText("150");
  // Капитал и остатки к месяцу не привязаны.
  expect(await bigNumber(page, "capital")).toBe(october.capital);
  expect(await bigNumber(page, "accounts")).toBe(october.accounts);

  // Сравнение прошедшего месяца: с предыдущим или с идущим.
  await expect(tile(page, "monthOverMonth")).toContainText("В июле");
  await choose(tile(page, "monthOverMonth"), "С каким месяцем сравнивать", "С текущим");
  await expect(tile(page, "monthOverMonth")).toContainText(/В октябре за те же 15 дней/);
  await expect(tile(page, "monthOverMonth")).toContainText("Сейчас");

  // Клик по статье — её операции именно за выбранный месяц.
  await tile(page, "categories").locator("[data-categories-list] button", { hasText: /^Дом/ }).click();
  const drawer = page.getByRole("complementary").filter({ hasText: "Дом · Август 2026" });
  await expect(drawer).toContainText("Расходы по статье");
  await expect(drawer).toContainText(/Операций\s*1/);
  await expect(drawer).toContainText(/35\s000/);
});
