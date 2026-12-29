/**
 * Виджеты главной «Темп трат» и «Разобрать», и подсказка дня в «Календаре»
 * при выключенных «Всплывающих подсказках».
 */
import { test, expect, connectZen, choose, choiceButton } from "./harness";
import type { Locator, Page } from "@playwright/test";

type Store = { getState: () => Record<string, (...a: unknown[]) => Promise<void>> };
type Win = { __store: (n: string) => Promise<Record<string, Store>> };

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

const tile = (page: Page, name: string) => page.locator(`[data-tour="widget-${name}"]`);

/** В том числе после переноса подписи среднего на вторую строку. */
async function expectCenteredLegend(widget: Locator) {
  await expect.poll(() => widget.evaluate(el => {
    const grid = el.querySelector(".recharts-cartesian-grid")?.getBoundingClientRect();
    const legend = el.querySelector<HTMLElement>('[data-testid="pace-legend"]');
    if (!grid?.width || !legend?.children.length || legend.scrollWidth > legend.clientWidth + 1) return false;
    const rows = new Map<number, { left: number; right: number }>();
    for (const item of legend.children) {
      const {top, left, right} = item.getBoundingClientRect();
      const row = rows.get(top);
      if (row) row.right = right;
      else rows.set(top, {left, right});
    }
    return [...rows.values()].every(row =>
      Math.abs((row.left + row.right) / 2 - (grid.left + grid.right) / 2) <= 1
    );
  })).toBe(true);
}

/** Поставить снятый по умолчанию виджет на главную. */
async function place(page: Page, key: string, view?: string) {
  await page.evaluate(
    async ([k, v]) => {
      const w = window as unknown as Win;
      const { useDashboardLayoutStore } = await w.__store("useDashboardLayoutStore");
      await useDashboardLayoutStore.getState().setHidden(k, false);
      if (v) await useDashboardLayoutStore.getState().setView(k, v);
    },
    [key, view ?? ""] as const
  );
}

test("«Темп трат»: число, сравнение с прошлым месяцем и статьи", async ({ page }) => {
  await connectZen(page, "/");
  await place(page, "pace");
  const pace = tile(page, "pace");
  await expect(pace).toBeVisible();
  await expect(pace).toContainText("Потрачено к 15 октября");
  await expect(pace).toContainText("В сентябре к этому дню");
  await expect(pace.getByTestId("pace-total")).toContainText("₽");
  await expect(pace.locator(".recharts-line")).toHaveCount(2);
  const mini = pace.getByRole("application", { name: /Расходы по дням/ });
  await mini.focus();
  await expect(pace.getByRole("status")).toContainText("1 октября");
  await mini.press("ArrowRight");
  await expect(pace.getByRole("status")).toContainText("2 октября");
  await expect(page).toHaveURL(/\/$/);
  await mini.blur();

  // Статьи сходятся с числом в шапке: строки — это оно же, разложенное.
  const rows = pace.getByTestId("pace-categories");
  await expect(rows).toContainText("Дом");
  await expect(rows).toContainText("Продукты");

  // Клик по статье открывает её операции за месяц.
  await rows.getByRole("button", { name: /Дом/ }).click();
  await expect(page.locator("[data-exit-panel]")).toContainText("Дом · Октябрь");
  await page.keyboard.press("Escape");

  // «График»: три линии и легенда со средним.
  await place(page, "pace", "chart");
  await expect(pace.locator(".recharts-line")).toHaveCount(3);
  await expect(pace).toContainText("Среднее за 3 месяца");
  await expect(pace.getByTestId("pace-categories")).toHaveCount(0);
});

test("Подсказка мини-графика скрывается под шапкой и возвращается при прокрутке", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await connectZen(page, "/");
  await page.evaluate(async () => {
    const {useDashboardLayoutStore} = await (window as unknown as Win).__store("useDashboardLayoutStore");
    await useDashboardLayoutStore.getState().setHidden("pace", false, "month");
  });
  const pace = tile(page, "pace");
  const mini = pace.getByRole("application", { name: /Расходы по дням/ });
  await mini.evaluate(node => node.scrollIntoView({block: "center", behavior: "instant"}));
  await mini.focus();
  await mini.press("ArrowRight");
  const tip = pace.getByRole("status");
  await expect(tip).toContainText("2 октября");
  await expect(tip).toBeInViewport({ratio: 1});
  const scroll = await mini.evaluate(node => {
    const header = parseFloat(document.documentElement.style.getPropertyValue("--app-header-h")) || 0;
    const initial = window.scrollY;
    window.scrollBy({top: node.getBoundingClientRect().bottom - header + 2, behavior: "instant"});
    return { initial, header };
  });
  expect(await mini.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(scroll.header);
  await expect(tip).toBeHidden();
  await page.evaluate(y => window.scrollTo({top: y, behavior: "instant"}), scroll.initial);
  await expect(tip).toBeInViewport({ratio: 1});
  await mini.press("ArrowLeft");
  await expect(tip).toContainText("1 октября");
  await expect(page).toHaveURL(/\/$/);
});

test("«Разобрать»: счётчики и переход к самим операциям", async ({ page }) => {
  await connectZen(page, "/");
  await place(page, "triage");
  const triage = tile(page, "triage");
  await expect(triage).toBeVisible();

  // В поддельном аккаунте две непросмотренные операции.
  const unseen = triage.locator('[data-triage="unseen"]');
  await expect(unseen).toHaveAttribute("data-count", "2");
  // Без категории нет — строка на месте, с галочкой и без клика.
  const uncat = triage.locator('[data-triage="uncategorized"]');
  await expect(uncat).toHaveAttribute("data-count", "0");
  await expect(uncat.getByLabel("Ничего не осталось")).toBeVisible();
  await expect(triage.locator('[data-triage="unsent"]')).toHaveAttribute("data-count", "0");

  await unseen.click();
  const drawer = page.locator("[data-exit-panel]");
  await expect(drawer).toContainText("Новые операции");
  await expect(drawer).toContainText("Перекрёсток");
  await expect(drawer).toContainText("Кофейня у дома");
});

test("«Календарь»: сумма дня показывается и при выключенных подсказках", async ({ page }) => {
  await connectZen(page, "/calendar");
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const { useDisplayStore } = await w.__store("useDisplayStore");
    await useDisplayStore.getState().setHints(false);
  });
  // 10 октября — аренда 35 000 ₽.
  const october = page.locator('[data-calendar-month="9"]');
  await october.getByRole("button", { name: "10", exact: true }).hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toContainText(/Расходы:.*35/);
  await expect(tip).toContainText(/операци/);
});

test("«Бюджет месяца»: статьи с планом и операции статьи", async ({ page }) => {
  await connectZen(page, "/");
  await place(page, "budget");
  const budget = tile(page, "budget");
  await expect(budget).toBeVisible();
  // В поддельном аккаунте план один: «Продукты», 25 000 ₽ на октябрь.
  const row = budget.locator('[data-budget-row="Продукты|"]');
  await expect(row).toContainText(/из\s*.?25\s000/);
  await expect(row).toContainText("Осталось");
  // Самая потраченная статья — первой.
  await expect(budget.locator("[data-budget-row]").first()).toContainText("Перерасход");
  await expect(budget).toContainText("План превышен у");
  await row.click();
  await expect(page.locator("[data-exit-panel]")).toContainText("Продукты · Октябрь");
});

test("«Бюджет месяца»: категория с подкатегориями — вся ветка, суммы в строке над списком (#140, #141)", async ({ page, zen }) => {
  // «Транспорт» под замком на 6 000 ₽, внутри — «Такси» на 2 000 ₽. Все траты
  // идут в «Такси», у самого «Транспорта» своих операций нет: раньше его
  // строка показывала ноль трат при полном плане.
  zen.patchFull = (diff) => ({
    ...diff,
    budget: [
      ...(diff.budget ?? []),
      { ...diff.budget![0], tag: "tag-transport", outcome: 6_000, outcomeLock: true },
      { ...diff.budget![0], tag: "tag-taxi", outcome: 2_000, outcomeLock: false },
    ],
  });
  await connectZen(page, "/");
  await place(page, "budget");
  const budget = tile(page, "budget");
  const group = budget.locator('[data-budget-row="Транспорт|"]');
  const taxi = budget.locator('[data-budget-row="Транспорт|Такси"]');
  await expect(group).toBeVisible();
  await expect(taxi).toBeVisible();

  const money = (s: string) => Number(s.replace(/[^\d]/g, ""));
  // Подпись «потрачено из плана» — последняя строка карточки статьи.
  const spent = async (row: typeof group) =>
    money(((await row.locator("div.tabular-nums").last().textContent()) ?? "").split("из")[0]);
  // Ветка целиком: траты «Такси» входят в «Транспорт», план — сумма под замком.
  const taxiSpent = await spent(taxi);
  expect(taxiSpent).toBeGreaterThan(0);
  expect(await spent(group)).toBe(taxiSpent);
  await expect(group).toContainText(/из\s*.?6\s000/);
  // Подкатегория стоит сразу под своей категорией.
  const keys = await budget.locator("[data-budget-row]").evaluateAll((els) =>
    els.map((e) => e.getAttribute("data-budget-row"))
  );
  expect(keys.indexOf("Транспорт|Такси")).toBe(keys.indexOf("Транспорт|") + 1);

  // #140: на сколько превышены планы и сколько ещё в них осталось.
  const summary = budget.getByTestId("budget-summary");
  await expect(summary).toContainText(/План превышен у \d+ из \d+ стат\S+ на .+₽/);
  await expect(summary).toContainText(/Ещё .+₽.? в планах/);

  // Клик по категории — операции всей ветки, с подкатегорией.
  await group.click();
  const panel = page.locator("[data-exit-panel]");
  await expect(panel).toContainText("Транспорт · Октябрь");
  await expect(panel).toContainText("Яндекс Go");
});

test("«Крупные траты месяца»: самые большие расходы и переход к операции", async ({ page }) => {
  await connectZen(page, "/");
  await place(page, "bigExpenses");
  const big = tile(page, "bigExpenses");
  await expect(big).toBeVisible();
  const rows = big.locator("[data-big-expense]");
  await expect(rows).toHaveCount(5);
  // Самая большая трата октября в поддельном аккаунте — аренда.
  await expect(rows.first()).toContainText("Управляющая компания");
  await expect(rows.first()).toContainText(/35\s000/);
  await expect(rows.first().locator("[data-big-expense-comment]")).toHaveText("Аренда");
  await expect(big.getByTestId("big-expenses-summary")).toContainText(/5 из \d+ операц\S+ — \d+\s?% расходов/);
  await rows.first().click();
  const panel = page.locator("[data-exit-panel]");
  await expect(panel).toContainText("Управляющая компания · 10 октября");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // Ссылка в шапке ведёт в «Топ», сразу на вид «Операции».
  await big.getByRole("link", { name: /Топ/ }).click();
  await expect(page).toHaveURL(/\/top\?view=transactions/);
  await expect(page.getByRole("button", { name: "Операции", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("«Подушка безопасности»: месяцы, цель и те же числа, что в «Здоровье»", async ({ page }) => {
  await connectZen(page, "/");
  await place(page, "cushion");
  const cushion = tile(page, "cushion");
  await expect(cushion).toBeVisible();
  await expect(cushion.getByTestId("cushion-months")).toContainText(/месяц/);
  const goal = choiceButton(cushion, "Цель по подушке");
  await expect(goal).toHaveAccessibleName("Цель по подушке: 6 мес");
  await expect(cushion).toContainText("Накопления");
  await expect(cushion.getByTestId("cushion-chart").locator(".recharts-area-area")).toHaveCount(1);

  // Цель общая с «Здоровьем» и переживает перезагрузку.
  await choose(cushion, "Цель по подушке", "12 мес");
  await expect(goal).toHaveAccessibleName("Цель по подушке: 12 мес");
  await expect.poll(() =>
    page.evaluate(async () => {
      const w = window as unknown as { __store: (n: string) => Promise<Record<string, { getState: () => { cushionTarget: number } }>> };
      const { useBenchmarksStore } = await w.__store("useBenchmarksStore");
      return useBenchmarksStore.getState().cushionTarget;
    })
  ).toBe(12);
  await page.reload();
  await place(page, "cushion");
  await expect(choiceButton(tile(page, "cushion"), "Цель по подушке")).toHaveAccessibleName(
    "Цель по подушке: 12 мес"
  );
  await page.goto("/health");
  await expect(
    page.locator("[data-cushion-goal]").getByRole("button", { name: "12 мес" })
  ).toHaveAttribute("aria-pressed", "true");
});

test("«Цели»: пустое состояние и цель с прогрессом", async ({ page }) => {
  await connectZen(page, "/");
  await place(page, "goals");
  const goals = tile(page, "goals");
  await expect(goals).toContainText("Целей пока нет");
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const { useGoalsStore } = await w.__store("useGoalsStore");
    await useGoalsStore.getState().add({
      name: "Отпуск",
      target: 200_000,
      current: 50_000,
      deadline: null,
      monthlyContribution: 30_000,
    });
  });
  const row = goals.locator('[data-goal="Отпуск"]');
  await expect(row).toContainText("25%");
  // Под целью — прогноз, срок и взнос в месяц.
  await expect(row.locator("[data-goal-stats]")).toContainText("Прогноз");
  await expect(row.locator("[data-goal-stats]")).toContainText("Без срока");
  await expect(row.locator("[data-goal-stats]")).toContainText(/Отчисления\s*.?30\s000/);
  // Свод над списком: накоплено и сколько осталось.
  await expect(goals).toContainText("Накоплено");
  await expect(goals).toContainText(/Осталось\s*.?150\s000/);
  await expect(goals).toContainText("Достигнуто 0 из 1");
  await row.click();
  await expect(page).toHaveURL(/\/goals$/);
});

test("«Категория под наблюдением»: заводится из списка, статья выбирается в виджете", async ({ page }) => {
  await connectZen(page, "/");
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const { useDashboardLayoutStore } = await w.__store("useDashboardLayoutStore");
    const s = useDashboardLayoutStore.getState() as unknown as {
      add: (kind: string) => Promise<void>;
    };
    await s.add("watch");
    await s.add("watch");
  });
  const first = page.locator('[data-widget-key="watch"]');
  const second = page.locator('[data-widget-key="watch-2"]');
  await expect(first).toContainText("За какой категорией следить");
  await expect(second).toBeVisible();

  await first.getByTestId("watch-picker").getByText("Выберите категорию").click();
  await page.getByRole("option", { name: "Дом", exact: true }).click();
  await expect(first.getByTestId("watch-total")).toContainText(/35\s000/);
  await expect(first).toContainText("Потрачено к 15 октября");
  await expect(first).toContainText("Обычно к этому дню");
  await expect(first.getByTestId("watch-bars").getByRole("button")).toHaveCount(6);
  // Второй виджет своей статьи пока не знает.
  await expect(second).toContainText("За какой категорией следить");

  // Выбор пережил перезагрузку.
  await page.reload();
  await expect(first.getByTestId("watch-total")).toContainText(/35\s000/);

  // Столбик открывает операции статьи за свой месяц.
  await first.getByTestId("watch-bars").getByRole("button").first().click();
  await expect(page.locator("[data-exit-panel]")).toContainText("Дом · Май");
});

test("«Цели»: видны ровно две цели, третья — только после прокрутки", async ({ page }) => {
  await connectZen(page, "/");
  await place(page, "goals");
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const { useGoalsStore } = await w.__store("useGoalsStore");
    for (const [name, current] of [["Первая", 90_000], ["Вторая", 50_000], ["Третья", 10_000]] as const) {
      await useGoalsStore.getState().add({
        name,
        target: 100_000,
        current,
        deadline: null,
        monthlyContribution: 5_000,
      });
    }
  });
  const goals = tile(page, "goals");
  const list = goals.locator("[data-goal-list]");
  await expect(list.locator("[data-goal]")).toHaveCount(3);

  /** Где карточка относительно окна списка: целиком внутри, целиком снаружи или обрезана. */
  const where = (name: string) =>
    list.evaluate((el, n) => {
      const box = el.getBoundingClientRect();
      const card = el.querySelector(`[data-goal="${n}"]`)!.getBoundingClientRect();
      if (card.top >= box.top - 1 && card.bottom <= box.bottom + 1) return "inside";
      if (card.top >= box.bottom - 1 || card.bottom <= box.top + 1) return "outside";
      return "cut";
    }, name);

  expect(await where("Первая")).toBe("inside");
  expect(await where("Вторая")).toBe("inside");
  expect(await where("Третья")).toBe("outside");

  // Прокрутка открывает третью целиком и останавливается на границе карточки.
  await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect.poll(() => where("Третья")).toBe("inside");
  expect(await where("Первая")).toBe("outside");
});

/** Завести виджет вида, которого на главной может быть несколько. */
async function add(page: Page, kind: string) {
  await page.evaluate(async (k) => {
    const w = window as unknown as Win;
    const { useDashboardLayoutStore } = await w.__store("useDashboardLayoutStore");
    await (useDashboardLayoutStore.getState() as unknown as { add: (kind: string) => Promise<void> }).add(k);
  }, kind);
}

test("Темп по дням у одной из двух категорий, подсказка и возврат к столбикам", async ({ page }) => {
  await connectZen(page, "/");
  await add(page, "watch");
  await add(page, "watch");
  await page.evaluate(async () => {
    const { useDashboardLayoutStore } = await (window as unknown as Win).__store("useDashboardLayoutStore");
    await useDashboardLayoutStore.getState().setCategory("watch", "Продукты");
    await useDashboardLayoutStore.getState().setCategory("watch-2", "Зарплата", "", true);
  });
  const food = page.locator('[data-widget-key="watch"]');
  const salary = page.locator('[data-widget-key="watch-2"]');
  await expect(food.getByTestId("watch-bars")).toBeVisible();
  const total = await food.getByTestId("watch-total").innerText();
  await page.getByRole("button", { name: "Настроить главную" }).first().click();
  await food.getByRole("button", { name: "Вид 2: Темп по дням" }).click();
  await expect(salary.getByRole("button", { name: "Вид 1: По месяцам" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Готово" }).click();
  await page.reload();
  const daily = food.getByTestId("watch-daily");
  await expect(daily.locator(".recharts-line")).toHaveCount(3);
  await expect(daily.getByTestId("watch-total")).toHaveText(total);
  await expect(daily).toContainText("Среднее за 3 месяца");
  await expect(salary.getByTestId("watch-bars")).toBeVisible();
  const grid = daily.locator(".recharts-cartesian-grid");
  await grid.scrollIntoViewIfNeeded();
  const rect = await grid.boundingBox();
  await page.mouse.move(rect!.x + rect!.width * 0.4, rect!.y + rect!.height / 2);
  await expect(daily.locator(".recharts-tooltip-wrapper")).toContainText("Отклонение");
  await daily.getByTestId("watch-total").click();
  await expect(page.locator("[data-exit-panel]")).toContainText("Продукты · Октябрь");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Настроить главную" }).first().click();
  await food.getByRole("button", { name: "Вид 1: По месяцам" }).click();
  await salary.getByRole("button", { name: "Вид 2: Темп по дням" }).click();
  await page.getByRole("button", { name: "Готово" }).click();
  await expect(food.getByTestId("watch-bars")).toBeVisible();
  await expect(salary.getByTestId("watch-daily")).toHaveAttribute("data-kind", "income");
  await expect(salary.getByTestId("watch-total")).toContainText(/150\s000/);
});

test("Столбики возвратов начинаются у нуля и идут вниз пропорционально сумме", async ({page, zen}) => {
  zen.patchFull = diff => ({...diff, transaction: diff.transaction.map(t => {
    if (t.tag?.[0] !== "tag-home") return t;
    const month = Number(t.date.slice(5, 7));
    return month >= 9 ? {...t, income: (month - 8) * 100, outcome: 0} : {...t, outcome: 300};
  })});
  await connectZen(page);
  await page.evaluate(async () => {
    const {useDashboardLayoutStore} = await (window as unknown as Win).__store("useDashboardLayoutStore");
    const s = useDashboardLayoutStore.getState();
    await s.add("watch", "month");
    await s.setCategory("watch", "Дом");
  });
  const widget = tile(page, "watch");
  const bars = widget.locator('[data-watch-bar="expense"]');
  await expect(bars).toHaveCount(6);
  await expect(widget.getByTestId("watch-total")).toContainText("−200");
  const [aug, sep, oct] = await bars.evaluateAll(nodes => nodes.slice(-3).map(n => n.getBoundingClientRect()));
  expect(Math.abs(aug.bottom - sep.top)).toBeLessThan(1);
  expect(Math.abs(sep.top - oct.top)).toBeLessThan(1);
  expect(sep.height).toBeGreaterThan(10);
  expect(Math.abs(oct.height - 2 * sep.height)).toBeLessThan(1);
  if (process.env.E2E_SHOTS) {
    await widget.screenshot({path: process.env.E2E_SHOTS + "/watch-refunds.png", animations: "disabled"});
  }
});

test("Темп категории и тега помещается на узком экране и в трёх колонках", async ({ page, zen }) => {
  zen.patchFull = diff => ({
    ...diff,
    transaction: diff.transaction.map(t => {
      const month = Number(t.date.slice(5, 7));
      const day = Number(t.date.slice(8));
      if (t.tag?.[0] === "tag-food") {
        return { ...t, outcome: t.outcome * (month === 9 ? 1.4 : month === 10 ? 1.2 : 0.9) };
      }
      if (t.tag?.[0] === "tag-cafe") {
        return { ...t, income: 1000 * (1 + (month * day) % 7), outcome: 0, tag: ["tag-salary"], comment: "#проект" };
      }
      return t.tag?.[0] === "tag-taxi" ? { ...t, comment: "#проект" } : t;
    }),
  });
  await connectZen(page);
  await page.evaluate(async () => {
    const { useDashboardLayoutStore } = await (window as unknown as Win).__store("useDashboardLayoutStore");
    const s = useDashboardLayoutStore.getState();
    await s.add("watch", "month");
    await s.add("watchTag", "month");
    await s.setCategory("watch", "Продукты");
    await s.setTag("watchTag", "проект", "hashtags", true);
    await s.setView("watch", "pace");
    await s.setView("watchTag", "pace");
  });
  const food = tile(page, "watch");
  const tag = tile(page, "watchTag");
  await expect(tag.getByRole("button", { name: "Доходы" })).toHaveAttribute("aria-pressed", "true");
  await expect(food.locator(".recharts-line-curve").last()).toHaveAttribute("stroke", /--c-expense/);
  await expect(tag.locator(".recharts-line-curve").last()).toHaveAttribute("stroke", /--c-income/);
  await page.evaluate(async () => { await document.fonts.ready; });
  for (const width of [1512, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const widget of [food, tag]) {
      const daily = widget.getByTestId("watch-daily");
      await expect.poll(() => daily.evaluate(el => {
        const svg = el.querySelector(".recharts-surface");
        const labels = el.querySelectorAll(".recharts-yAxis-tick-labels text");
        if (!svg || labels.length < 2) return false;
        const axis = svg.getBoundingClientRect();
        // У кнопки суммы есть внешний отступ для подсветки. Проверяем края
        // самой плитки и отдельно границы SVG, который обрезает подписи.
        const tile = el.closest<HTMLElement>("[data-widget-key]")!;
        return Math.abs(axis.width - el.clientWidth) <= 1 &&
          tile.scrollWidth <= tile.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 &&
          [...labels].every(label => label.getBoundingClientRect().left >= axis.left);
      })).toBe(true);
      await expectCenteredLegend(widget);
    }
    if (process.env.E2E_SHOTS && width === 1512) {
      const a = (await food.boundingBox())!;
      const b = (await tag.boundingBox())!;
      await page.screenshot({
        path: process.env.E2E_SHOTS + "/watch-pace.png", animations: "disabled",
        clip: { x: a.x, y: a.y, width: b.x + b.width - a.x, height: a.height },
      });
    }
    if (width === 390) {
      const grid = food.locator(".recharts-cartesian-grid");
      await grid.scrollIntoViewIfNeeded();
      const box = (await grid.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
      const tip = food.locator(".recharts-tooltip-wrapper");
      await expect(tip).toContainText("Отклонение");
      await expect(tip).toBeInViewport({ ratio: 1 });
      if (process.env.E2E_SHOTS) {
        await food.screenshot({path: process.env.E2E_SHOTS + "/watch-mobile.png", animations: "disabled"});
      }
    }
  }
});

test("«Категория под наблюдением»: доходная категория и категория целиком", async ({ page }) => {
  await connectZen(page, "/");
  await add(page, "watch");
  await add(page, "watch");
  const income = page.locator('[data-widget-key="watch"]');
  const group = page.locator('[data-widget-key="watch-2"]');

  // Доходная: переключатель над полем меняет список категорий.
  await income.getByTestId("watch-picker").getByRole("button", { name: "Доходы" }).click();
  await income.getByTestId("watch-picker").getByText("Выберите категорию").click();
  await page.getByRole("option", { name: "Зарплата", exact: true }).click();
  await expect(income.getByTestId("watch-widget")).toHaveAttribute("data-watch-kind", "income");
  await expect(income).toContainText("Получено к 15 октября");
  await expect(income.getByTestId("watch-total")).toContainText(/150\s000/);
  await income.getByTestId("watch-total").click();
  await expect(page.locator("[data-exit-panel]")).toContainText("Доходы по категории");
  await page.keyboard.press("Escape");

  // Категория с подкатегорией — целиком: пункт называется «Вся категория», и
  // в число входят траты подкатегории «Такси».
  await group.getByTestId("watch-picker").getByText("Выберите категорию").click();
  await page.getByRole("option", { name: "Транспорт", exact: true }).click();
  await page.getByRole("option", { name: "Вся категория", exact: true }).click();
  await expect(group).toContainText("Транспорт");
  await expect(group.getByTestId("watch-total")).toContainText(/455/);

  // Кнопка в шапке ведёт в «Категории» той же стороной, что считает виджет.
  await expect(income.getByRole("link", { name: "Категории" })).toHaveAttribute("href", "/categories?kind=income");
  await expect(group.getByRole("link", { name: "Категории" })).toHaveAttribute("href", "/categories?kind=expense");

  // Выбор пережил перезагрузку — вместе с тем, что категория доходная.
  await page.reload();
  await expect(income.getByTestId("watch-widget")).toHaveAttribute("data-watch-kind", "income");
  await expect(group.getByTestId("watch-total")).toContainText(/455/);
});

test("«Тег под наблюдением»: расходы и доходы одного тега", async ({ page }) => {
  await connectZen(page, "/");
  // Один хэштег на расходе и на доходе октября.
  await page.evaluate(async () => {
    type Tx = { id: string; date: string; kind: string };
    const w = window as unknown as {
      __store: (n: string) => Promise<Record<string, { getState: () => Record<string, unknown> }>>;
    };
    const { useDataStore } = await w.__store("useDataStore");
    const data = useDataStore.getState() as { transactions: Tx[]; refresh: () => Promise<void> };
    const rent = data.transactions.find((t) => t.date === "2026-10-10" && t.kind === "expense")!;
    const salary = data.transactions.find((t) => t.date === "2026-10-05" && t.kind === "income")!;
    const { useEditsStore } = await w.__store("useEditsStore");
    const edits = useEditsStore.getState() as {
      setEdit: (id: string, patch: { comment: string }) => Promise<void>;
    };
    await edits.setEdit(rent.id, { comment: "Аренда #квартира" });
    await edits.setEdit(salary.id, { comment: "Зарплата #квартира" });
    await data.refresh();
  });
  await add(page, "watchTag");
  const widget = page.locator('[data-widget-key="watchTag"]');
  await expect(widget).toContainText("Тег под наблюдением");

  await widget.getByTestId("tag-picker").getByRole("combobox").click();
  await page.getByRole("option", { name: /квартира/ }).click();

  const body = widget.getByTestId("tag-watch-widget");
  await expect(body.locator('[data-watch-head="expense"]')).toContainText(/35\s000/);
  await expect(body.locator('[data-watch-head="income"]')).toContainText(/150\s000/);
  await expect(widget).toContainText("квартира");

  // Кнопка в шапке ведёт в «Теги» — на этот тег и в его режиме.
  await expect(widget.getByRole("link", { name: "Теги" })).toHaveAttribute(
    "href",
    `/tags?mode=hashtags&tag=${encodeURIComponent("квартира")}`
  );

  // Клик по стороне открывает её операции за месяц.
  await body.locator('[data-watch-head="income"]').click();
  const drawer = page.locator("[data-exit-panel]");
  await expect(drawer).toContainText("#квартира · Октябрь");
  await expect(drawer).toContainText("Доходы по тегу");
  await page.keyboard.press("Escape");

  await page.reload();
  await expect(widget.getByTestId("tag-watch-widget").locator('[data-watch-head="expense"]')).toContainText(/35\s000/);

  await page.getByRole("button", { name: "Настроить главную" }).first().click();
  await widget.getByRole("button", { name: "Вид 2: Темп по дням" }).click();
  await page.getByRole("button", { name: "Готово" }).click();
  const daily = widget.getByTestId("watch-daily");
  await expect(daily.getByTestId("watch-total")).toContainText(/35\s000/);
  await daily.getByRole("button", { name: "Доходы" }).click();
  await expect(daily.getByTestId("watch-total")).toContainText(/150\s000/);
  // Подтверждение текущего тега не сбрасывает выбранную сторону на расходы.
  await widget.getByRole("button", { name: "Сменить тег" }).click();
  await widget.getByTestId("tag-picker").getByRole("combobox").click();
  await page.getByRole("option", { name: /квартира/ }).click();
  await expect(daily.getByRole("button", { name: "Доходы" })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(daily.getByRole("button", { name: "Доходы" })).toHaveAttribute("aria-pressed", "true");
  await expect(daily.locator(".recharts-line")).toHaveCount(3);
  await daily.getByTestId("watch-total").click();
  await expect(drawer).toContainText("Доходы по тегу");
  await page.keyboard.press("Escape");

  // Переход: раздел на этом теге, его строка раскрыта разбивкой по категориям.
  await widget.getByRole("link", { name: "Теги" }).click();
  await expect(page).toHaveURL(/\/tags\?mode=hashtags&tag=/);
  const row = page.locator("tr.tag-focus");
  await expect(row).toContainText("квартира");
  await expect(row).toBeInViewport();
  await expect(page.locator("table").filter({ has: row }).locator("tbody tr").nth(1)).toContainText("Дом");
});

test("«Теги»: ссылка со второй категорией переключает режим раздела", async ({ page }) => {
  await connectZen(page, "/tags?mode=categories&tag=" + encodeURIComponent("Отпуск"));
  // Режим раздела подстроился под ссылку — и запомнился, как выбранный руками.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const w = window as unknown as {
          __store: (n: string) => Promise<Record<string, { getState: () => { mode: string } }>>;
        };
        const { useTagModeStore } = await w.__store("useTagModeStore");
        return useTagModeStore.getState().mode;
      })
    )
    .toBe("categories");
});

test("«Активность»: подсказка дня с суммой — и при выключенных подсказках", async ({ page }) => {
  await connectZen(page, "/");
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const { useDisplayStore } = await w.__store("useDisplayStore");
    await useDisplayStore.getState().setHints(false);
  });
  // 10 октября — аренда 35 000 ₽.
  const day = tile(page, "activity").locator('[data-activity-day="2026-10-10"]');
  await day.scrollIntoViewIfNeeded();
  await day.hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toContainText(/Расходы:.*35/);
  await expect(tip).toContainText(/операци/);
});

for (const amount of [285_000, -285_000, 1_234_567.89]) {
  test("подписи оси Y целиком внутри виджета «Темп трат» при сумме " + amount, async ({ page, zen }) => {
    zen.patchFull = diff => ({
      ...diff,
      transaction: diff.transaction.map(t => t.payee === "Управляющая компания"
        ? { ...t, date: amount > 1e6 ? t.date.slice(0, 8) + "01" : t.date,
            income: Math.max(-amount, 0), outcome: Math.max(amount, 0) } : t),
    });
    await connectZen(page);
    await place(page, "pace", "chart");
    const pace = tile(page, "pace");
    await pace.scrollIntoViewIfNeeded();
    const labels = pace.locator(".recharts-yAxis-tick-labels text");
    const expected = amount < 0 ? /-200\sтыс/ : amount > 1e6 ? /1,\d+\sмлн/ : /200\sтыс/;
    await expect(labels.filter({ hasText: expected }).first()).toBeVisible();
    await page.evaluate(async () => { await document.fonts.ready; });
    for (const width of [1512, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => labels.evaluateAll(items => {
        const svg = items[0]?.closest("svg");
        if (!svg || items.length < 2) return 0;
        const bounds = svg.getBoundingClientRect();
        const block = svg.closest('[data-testid="pace-block"]')!.getBoundingClientRect();
        if (Math.abs(bounds.width - block.width) > 1) return 0;
        return Math.min(...items.map(el => el.getBoundingClientRect().left - bounds.left));
      })).toBeGreaterThanOrEqual(2);
      await expectCenteredLegend(pace);
      if (width === 1512 && process.env.E2E_SHOTS) {
        await pace.screenshot({path: process.env.E2E_SHOTS + "/pace-" + amount + ".png", animations: "disabled"});
      }
    }
  });
}

for (const amount of [0, 1e12]) {
  test("деления оси Y различимы при разбросе в доли копейки около " + amount, async ({page, zen}) => {
    zen.patchFull = diff => ({
      ...diff,
      transaction: diff.transaction.filter(t => t.comment === "Зарплата" ||
        (t.payee === "Управляющая компания" && (amount > 0 || t.date.startsWith("2026-08"))))
        .map(t => t.payee === "Управляющая компания"
          ? {...t, date: t.date.slice(0, 8) + "01", outcome: amount + (t.date.startsWith("2026-08") ? 0.01 : 0)}
          : t),
    });
    await connectZen(page);
    await place(page, "pace", "chart");
    const pace = tile(page, "pace");
    await pace.scrollIntoViewIfNeeded();
    const labels = pace.locator(".recharts-yAxis-tick-labels text");
    for (const width of [1512, 320]) {
      await page.setViewportSize({width, height: 900});
      await expect(labels.nth(1)).toBeVisible();
      await expect.poll(() => pace.getByTestId("pace-total").evaluate(el =>
        el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      const visible = (await labels.allTextContents()).map(s => s.replace(/[\u2060\u2063]/g, ""));
      expect(new Set(visible).size).toBe(visible.length);
      if (!amount) expect(visible).toEqual(["0", "0,01"]);
      if (process.env.E2E_SHOTS) await pace.screenshot({
        path: process.env.E2E_SHOTS + "/scale-" + amount + "-" + width + ".png", animations: "disabled",
      });
    }
    await place(page, "pace", "categories");
    await expect(pace.locator(".recharts-line-curve")).toHaveCount(2);
    await expect(labels).toHaveCount(0);
  });
}

test("шкала темпа трат при крупных тратах первого числа (#171)", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    transaction: diff.transaction.map((t) => t.payee === "Управляющая компания"
      ? { ...t, date: t.date.slice(0, 8) + "01", outcome: 900_000 } : t),
  });
  await connectZen(page);
  await place(page, "pace", "chart");
  const pace = tile(page, "pace");
  await expect(pace.locator(".recharts-line-curve")).toHaveCount(3);
  const height = (await pace.locator(".recharts-cartesian-grid").boundingBox())!.height;
  const lines = await pace.locator(".recharts-line-curve").evaluateAll((lines) =>
    lines.map((line) => line.getBoundingClientRect().height));
  expect(Math.max(...lines)).toBeGreaterThan(height * 0.6);
  if (process.env.E2E_SHOTS) await pace.screenshot({ path: process.env.E2E_SHOTS + "/pace.png" });
});

test("«Со статьями» на телефоне длинная сумма не заходит на мини-график", async ({page, zen}) => {
  zen.patchFull = diff => ({...diff,
    transaction: diff.transaction.filter(t => t.comment === "Зарплата" || t.payee === "Управляющая компания")
      .map(t => t.payee === "Управляющая компания"
        ? {...t, date:t.date.slice(0,8)+"01",income:1_000_000_000_000.01,outcome:0} : t),
  });
  await page.setViewportSize({width:320,height:900});
  await connectZen(page);
  await page.evaluate(async () => {
    const {useDisplayStore} = await (window as unknown as Win).__store("useDisplayStore");
    await useDisplayStore.getState().setFractionDigits(2);
  });
  await place(page, "pace", "categories");
  const pace = tile(page, "pace");
  await pace.scrollIntoViewIfNeeded();
  const total = pace.getByTestId("pace-total");
  await expect(total).toContainText(",01 ₽");
  for (const width of [320,390,1512,320]) {
    await page.setViewportSize({width,height:900});
    await expect.poll(() => total.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(pace.locator(".recharts-line-curve")).toHaveCount(2);
    const chart = (await pace.locator(".recharts-surface").boundingBox())!;
    const amount = (await total.boundingBox())!;
    expect(chart.x >= amount.x + amount.width - 1 || chart.y >= amount.y + amount.height - 1).toBe(true);
    const rows = pace.getByTestId("pace-categories");
    await expect(rows).toContainText("Остальное");
    expect(await rows.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await pace.evaluate(el => el.scrollIntoView({block: "center", behavior: "instant"}));
    const mini = pace.getByRole("application", { name: /Расходы по дням/ });
    await mini.focus();
    await mini.press("ArrowRight");
    const tip = pace.getByRole("status");
    await expect(tip).toContainText(",01 ₽");
    await expect(tip).toBeInViewport({ ratio: 1 });
    await expect.poll(() => tip.evaluate(node => {
      const box = node.getBoundingClientRect();
      const tile = node.closest("[data-widget-key]")!.getBoundingClientRect();
      return box.left >= tile.left && box.right <= tile.right && node.scrollWidth <= node.clientWidth + 1;
    })).toBe(true);
    if (process.env.E2E_SHOTS && width === 390) {
      await pace.screenshot({path: process.env.E2E_SHOTS + "/pace-long-tip.png", animations: "disabled"});
    }
    await mini.blur();
    if (process.env.E2E_SHOTS) {
      await pace.evaluate(el => el.scrollIntoView({block:"center", behavior:"instant"}));
      await pace.screenshot({path:process.env.E2E_SHOTS + "/pace-long-" + width + ".png", animations:"disabled"});
    }
  }
});

test("Дневной график тега с длинным именем и копейками", async ({ page, zen }) => {
  const name = "длинноеназваниерабочегопроекта";
  zen.patchFull = diff => ({ ...diff, transaction: diff.transaction.map(t => ({
    ...t, comment: "#" + name, income: t.tag?.[0] === "tag-salary"
      ? (t.date.startsWith("2026-10") ? 12345678.91 : 3456789.46) : t.income,
  })) });
  await connectZen(page);
  await page.evaluate(async (tag) => {
    const {useDisplayStore} = await (window as unknown as Win).__store("useDisplayStore");
    await useDisplayStore.getState().setFractionDigits(2);
    const {useDashboardLayoutStore} = await (window as unknown as Win).__store("useDashboardLayoutStore");
    const s = useDashboardLayoutStore.getState();
    await s.add("watchTag", "month");
    await s.setTag("watchTag", tag, "hashtags", true);
    await s.setView("watchTag", "pace");
  },name);
  const el = tile(page, "watchTag");
  await expect(el.getByTestId("watch-total")).toContainText(",91");
  await page.evaluate(async () => { await document.fonts.ready; });
  const daily = el.getByTestId("watch-daily");
  const chart = daily.getByRole("application", { name: /Доходы по дням/ });
  await expect(chart).toBeVisible();
  for (const width of [1024, 320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.mouse.move(1, 1);
    await el.scrollIntoViewIfNeeded();
    await expect.poll(() => daily.evaluate(body => {
      const tile = body.closest<HTMLElement>("[data-widget-key]")!;
      const svg = body.querySelector(".recharts-surface")!;
      const title = tile.querySelector("h3")!.getBoundingClientRect();
      const edit = tile.querySelector('[aria-label="Сменить тег"]')!.getBoundingClientRect();
      return Math.abs(svg.getBoundingClientRect().width - body.clientWidth) <= 1 &&
        tile.scrollWidth <= tile.clientWidth + 1 && body.scrollHeight <= body.clientHeight + 1 &&
        title.right < edit.left;
    })).toBe(true);
    const plot = (await el.locator(".recharts-cartesian-grid").boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.4, plot.y + plot.height / 2);
    const tip = daily.getByRole("status");
    await expect(tip).toContainText(/12\s345\s678,91/);
    await expect(tip).toBeInViewport({ ratio: 1 });
    await expect.poll(() => tip.evaluate(node => {
      const r = node.getBoundingClientRect();
      const card = node.closest("[data-widget-key]")!.getBoundingClientRect();
      return node.scrollWidth <= node.clientWidth + 1 && r.left >= card.left && r.right <= card.right;
    })).toBe(true);
    if (width === 320) {
      const bounds = (await tip.boundingBox())!;
      expect(bounds.y + bounds.height).toBeLessThan(plot.y);
    }
    if (process.env.E2E_SHOTS && width === 320) {
      await el.screenshot({path: process.env.E2E_SHOTS + "/watch-narrow-tip.png", animations: "disabled"});
    }
    if (width === 320) {
      // График у верхнего края. Для подсказки место осталось только под ним.
      await page.evaluate(y => window.scrollBy({top: y - 110, behavior: "instant"}), plot.y);
      const moved = (await el.locator(".recharts-cartesian-grid").boundingBox())!;
      await page.mouse.move(moved.x + moved.width * 0.4, moved.y + moved.height / 2);
      await expect(tip).toBeInViewport({ratio: 1});
      await expect.poll(async () => (await tip.boundingBox())?.y ?? 0).toBeGreaterThan(moved.y + moved.height);
      // У клавиатурного фокуса нет mouseleave. При прокрутке за график
      // его подсказка не должна висеть над следующей карточкой.
      await page.mouse.move(1, 1);
      await chart.focus();
      await chart.press("ArrowRight");
      await expect(tip).toBeVisible();
      await page.evaluate(() => window.scrollBy({top: 950, behavior: "instant"}));
      await expect(chart).not.toBeInViewport();
      await expect(tip).toBeHidden();
      await page.evaluate(() => window.scrollTo({top: 0, behavior: "instant"}));
      await expect(tip).toBeInViewport({ratio: 1});
      await chart.blur();
    }
  }
});

test("Разница в копейках и доступный с клавиатуры график категории", async ({page, zen}) => {
  zen.patchFull = diff => ({ ...diff, transaction: diff.transaction.map(t =>
    t.tag?.[0] === "tag-home" ? { ...t, outcome: t.date.startsWith("2026-10") ? 10.2 : 10 } : t) });
  await connectZen(page);
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const {useDisplayStore} = await w.__store("useDisplayStore");
    await useDisplayStore.getState().setFractionDigits(2);
    const {useDashboardLayoutStore} = await w.__store("useDashboardLayoutStore");
    const s = useDashboardLayoutStore.getState();
    await s.add("watch", "month");
    await s.setCategory("watch", "Дом");
    await s.setView("watch", "pace");
  });
  const daily = tile(page, "watch").getByTestId("watch-daily");
  await expect(daily.locator("[data-watch-head]")).toContainText(/0,20\s₽/);
  const chart = daily.getByRole("application", { name: /Дом.*Расходы по дням/ });
  await chart.focus();
  const tip = daily.getByRole("status");
  await expect(tip).toContainText("1 октября");
  await chart.press("ArrowRight");
  await expect(tip).toContainText("2 октября");
  await chart.press("ArrowLeft");
  await expect(tip).toContainText("1 октября");
  await expect(page).toHaveURL(/\/$/);
});

test("Завершённый короткий месяц сравнивается по тому же числу дней", async ({ page, zen }) => {
  zen.patchFull = diff => ({ ...diff, transaction: diff.transaction.map(t =>
    t.tag?.[0] === "tag-home" && t.date.startsWith("2026-08")
      ? { ...t, date: "2026-08-31" } : t) });
  await connectZen(page);
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const {useDisplayStore} = await w.__store("useDisplayStore");
    await useDisplayStore.getState().setHomePeriodPicker(true);
    const {useDashboardLayoutStore} = await w.__store("useDashboardLayoutStore");
    const s = useDashboardLayoutStore.getState();
    await s.add("watch", "month");
    await s.setCategory("watch", "Дом");
    await s.setView("watch", "pace");
  });
  await page.goto("/?month=2026-09");
  const daily = tile(page, "watch").getByTestId("watch-daily");
  await expect(daily).toContainText("Потрачено за сентябрь");
  // В августе расход был только 31-го. В июне и июле — 35 000 до 30-го.
  await expect(daily).toContainText(/Обычно за 30 дней —\D+23\s333/);
});

for (const { prev, now, digits, change, delta } of [
  { prev: [0.01, 0.02], now: 0.01, digits: 2, change: /▼\D*0,01.*33%/, delta: /Отклонение\D*−0,01/ },
  { prev: [100, 100.01], now: 100, digits: 2, change: /▼\D*0,01/, delta: /Отклонение\D*−0,01/ },
  { prev: [200, 200], now: 229, digits: 2, change: /▲\D*29,00.*15%/, delta: /Отклонение\D*\+29,00/ },
  { prev: [10, 10], now: 10.35, digits: 2, change: /▲\D*0,35.*\(4%\)/, delta: /Отклонение\D*\+0,35/ },
  { prev: [114, 114], now: 114.57, digits: 2, change: /▲\D*0,57.*\(1%\)/, delta: /Отклонение\D*\+0,57/ },
  { prev: [0.9, 0.9], now: 1.4, digits: 0, change: /▲\D*1\s₽/, delta: /Отклонение\D*\+1\s₽/ },
]) {
  test(`Отклонение от среднего в шапке и подсказке при сумме ${now} ₽`, async ({ page, zen }) => {
    zen.patchFull = diff => ({
      ...diff,
      // Июль открывает историю, полные август и сентябрь дают среднее.
      transaction: diff.transaction.filter(t => t.date >= "2026-07-01").map(t =>
        t.tag?.[0] === "tag-home"
          ? { ...t, outcome: prev[Number(t.date.slice(5, 7)) - 8] ?? now } : t),
    });
    await connectZen(page);
    await page.evaluate(async (d) => {
      const w = window as unknown as Win;
      const {useDisplayStore} = await w.__store("useDisplayStore");
      await useDisplayStore.getState().setFractionDigits(d);
      const {useDashboardLayoutStore} = await w.__store("useDashboardLayoutStore");
      const s = useDashboardLayoutStore.getState();
      await s.add("watch", "month");
      await s.setCategory("watch", "Дом");
      await s.setView("watch", "pace");
    }, digits);
    const daily = tile(page, "watch").getByTestId("watch-daily");
    await expect(daily).toContainText("Среднее за 2 месяца");
    await expect(daily.locator("[data-watch-head]")).toContainText(change);
    const grid = daily.locator(".recharts-cartesian-grid");
    await grid.scrollIntoViewIfNeeded();
    const r = (await grid.boundingBox())!;
    await page.mouse.move(r.x + r.width * 0.4, r.y + r.height / 2);
    await expect(daily.getByRole("status")).toContainText(delta);
    if (now === 229 && process.env.E2E_SHOTS) {
      await tile(page, "watch").screenshot({path: process.env.E2E_SHOTS + "/watch-percent.png", animations: "disabled"});
    }
    if (now === 10.35 && process.env.E2E_SHOTS) {
      await page.mouse.move(1, 1);
      await expect(daily.getByRole("status")).toBeHidden();
      await tile(page, "watch").screenshot({path: process.env.E2E_SHOTS + "/watch-rounded-rate.png", animations: "disabled"});
    }
  });
}
