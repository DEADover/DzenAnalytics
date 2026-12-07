/**
 * «Cash-flow» → вид «Зеркало»: доходы слоями вверх, расходы слоями вниз.
 */
import { test, expect, connectZen, horizontalOverflow } from "./harness";

test("«Зеркало»: цвета категорий и подкатегорий, подсказка и операции месяца", async ({ page, zen }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const colors: Record<string, number> = {
    "tag-salary": 0x7c3aed,
    "tag-food": 0x16a34a,
    "tag-home": 0x2563eb,
    "tag-cafe": 0xe11d48,
    "tag-transport": 0x0891b2,
    "tag-taxi": 0xf59e0b,
    "tag-subs": 0xc026d3,
  };
  zen.patchFull = (diff) => {
    const direct = diff.transaction.find((tx) => tx.tag?.includes("tag-taxi"));
    const salary = diff.tag.find((tag) => tag.id === "tag-salary")!;
    const bonus = diff.transaction.find((tx) => tx.tag?.includes(salary.id) && tx.date.startsWith("2026-07"))!;
    return {
      ...diff,
      tag: [
        ...diff.tag.map((tag) => ({ ...tag, color: colors[tag.id] ?? tag.color })),
        { ...salary, id: "tag-mirror-bonus", title: "Премии", parent: salary.id, color: 0x0d9488 },
      ],
      transaction: [
        ...diff.transaction.map((tx) => {
          if (tx === direct) return { ...tx, tag: ["tag-transport"], outcome: 9_000 };
          if (tx.tag?.includes("tag-taxi")) {
            const factor = tx.date.startsWith("2026-08") ? 36 : 18;
            return { ...tx, outcome: tx.outcome * factor };
          }
          return tx;
        }),
        { ...bonus, id: "tx-mirror-bonus", tag: ["tag-mirror-bonus"], income: 65_000 },
      ],
    };
  };
  await connectZen(page, "/cashflow");
  const card = page.locator(".card-tray", { has: page.getByRole("radio", { name: "Зеркало" }).or(page.getByRole("button", { name: "Зеркало", exact: true })) }).first();
  await card.getByRole("radio", { name: "Зеркало" }).or(card.getByRole("button", { name: "Зеркало", exact: true })).first().click();
  await expect(card.getByText("Доходы и расходы по категориям", { exact: true })).toBeVisible();
  await expect(card.getByText("Зарплата", { exact: true })).toBeVisible();
  await expect(card.getByText("Зарплата / Премии", { exact: true })).toBeVisible();
  const areas = card.locator(".recharts-area");
  await expect.poll(() => areas.count()).toBeGreaterThan(2);
  await expect(card.getByText("Транспорт / Такси", { exact: true })).toBeVisible();
  const fills = () => areas.locator(".recharts-area-area").evaluateAll((paths) => paths.map((path) => getComputedStyle(path).fill));
  expect(await fills()).toEqual(expect.arrayContaining(["rgb(124, 58, 237)", "rgb(13, 148, 136)", "rgb(8, 145, 178)", "rgb(245, 158, 11)"]));
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(0, 0);
    await card.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/cashflow-mirror-categories.png` });
  }

  // Доходы целиком над осью, расходы — под ней: ни один слой не пересекает ноль.
  const crossing = await card.locator("svg.recharts-surface").first().evaluate((svg) => {
    const zero = svg.querySelector(".recharts-reference-line line") as SVGLineElement | null;
    if (!zero) return -1;
    const y0 = zero.getBoundingClientRect().top;
    const areasEls = [...svg.querySelectorAll(".recharts-area")];
    return areasEls.filter((a) => {
      const r = (a.querySelector("path") as SVGPathElement).getBoundingClientRect();
      return r.height > 2 && r.top < y0 - 2 && r.bottom > y0 + 2;
    }).length;
  });
  expect(crossing).toBe(0);

  // Подсказка месяца и операции по нажатию.
  const surface = card.locator("svg.recharts-surface").first();
  await surface.scrollIntoViewIfNeeded();
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(card.locator(".recharts-tooltip-wrapper").getByText("Итог месяца", { exact: true })).toBeVisible();
  await expect(card.locator(".recharts-tooltip-wrapper").getByText("Транспорт / Такси", { exact: true })).toBeVisible();
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
  const drill = () =>
    page.evaluate(async () => {
      type S = { useDrillStore: { getState: () => { open: boolean; subtitle?: string; transactions: unknown[] } } };
      const s = (await (window as unknown as { __store: (n: string) => Promise<S> }).__store("useDrillStore")).useDrillStore.getState();
      return { open: s.open, subtitle: s.subtitle, n: s.transactions.length };
    });
  await expect.poll(async () => (await drill()).open).toBe(true);
  const d = await drill();
  expect(d.subtitle).toBe("Месяц");
  expect(d.n).toBeGreaterThan(0);
  expect(await horizontalOverflow(page)).toBe(0);
});

test("«Зеркало»: итог месяца, ось по данным, подсветка слоя, неполный месяц", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await connectZen(page, "/cashflow");
  const btn = page.getByRole("radio", { name: "Зеркало" }).or(page.getByRole("button", { name: "Зеркало", exact: true })).first();
  await btn.click();
  const card = page.locator(".card-tray", { has: page.getByText("Доходы и расходы по категориям", { exact: true }) });
  const surface = card.locator("svg.recharts-surface").first();
  await surface.scrollIntoViewIfNeeded();

  // Линия итога поверх слоёв.
  await expect(card.locator(".recharts-line")).toHaveCount(1);
  await expect(card.getByText(/доходы минус расходы/)).toBeVisible();

  // Ось по данным: доходов в тестовом аккаунте больше — низ оси короче верха.
  // Подписи оси Y — суммы («50 тыс.», «0»), в отличие от месяцев оси X.
  const ticks = (await surface.locator(".recharts-cartesian-axis-tick-label").allTextContents()).filter((t) =>
    /^(0|[\d,\s]+(тыс|млн)\.?)$/.test(t.replace(/[\u2060\u2063]/g, "").trim())
  );
  expect(ticks.length).toBeGreaterThan(2);
  expect(ticks[0]).not.toBe(ticks[ticks.length - 1]);

  // Наведение на категорию в легенде гасит остальные слои.
  const areas = surface.locator(".recharts-area-area");
  const opac = () => areas.evaluateAll((els) => els.map((e) => Number(e.getAttribute("fill-opacity"))));
  const before = await opac();
  await card.locator("[data-mirror-legend]").first().hover();
  const after = await opac();
  expect(after.filter((o, i) => o < before[i]).length).toBe(before.length - 1);

  // Последний месяц (октябрь) в периоде не целиком — пометка в подсказке.
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + box.width - 14, box.y + box.height * 0.45);
  await expect(page.getByText(/^Неполный месяц: по 15 октября/)).toBeVisible();
});
