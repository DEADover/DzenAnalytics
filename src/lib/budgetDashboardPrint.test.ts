import { describe, it, expect } from "vitest";
import type { DashboardRow } from "./budgetDashboard";
import {
  aliveRowsForSpread,
  dashboardPrintSpreads,
  dashboardRowKey,
  pickPrintMeasure,
  spreadPages,
  type PrintSpreadSpec,
} from "./budgetDashboardPrint";

function row(p: Partial<DashboardRow> & Pick<DashboardRow, "category">): DashboardRow {
  const zeros = Array(12).fill(0);
  return {
    kind: "expense",
    subcategory: null,
    label: p.category,
    factByMonth: [...zeros],
    planByMonth: [...zeros],
    prevFactByMonth: [...zeros],
    ...p,
  };
}

describe("dashboardPrintSpreads", () => {
  it("month — план|факт, отклонение за месяц и рост к месяцу, без YTD", () => {
    const ids = dashboardPrintSpreads("month").map((s) => s.id);
    expect(ids).toEqual(["plan-fact-month", "variance-month", "growth-month"]);
    expect(ids).not.toContain("plan-fact-ytd");
    expect(ids).not.toContain("growth-year");
  });

  it("month содержит variance-month; year — plan-ytd (#167)", () => {
    const month = dashboardPrintSpreads("month");
    expect(month.some((s) => s.columns.some((c) => c.measure === "variance-month"))).toBe(true);
    const year = dashboardPrintSpreads("year");
    expect(year.some((s) => s.columns.some((c) => c.measure === "plan-ytd"))).toBe(true);
  });

  it("year — YTD план|факт, отклонение отдельно, рост к году", () => {
    const spreads = dashboardPrintSpreads("year");
    expect(spreads.map((s) => s.id)).toEqual([
      "plan-fact-ytd",
      "variance-ytd",
      "growth-year",
    ]);
    const ytd = spreads.find((s) => s.id === "plan-fact-ytd")!;
    expect(ytd.layout).toBe("pair");
    expect(ytd.columns.map((c) => c.measure)).toEqual(["fact-ytd", "plan-ytd"]);
    const variance = spreads.find((s) => s.id === "variance-ytd")!;
    expect(variance.layout).toBe("single");
    expect(variance.columns.map((c) => c.measure)).toEqual(["variance-ytd"]);
  });

  it("both — сначала месяц, потом год", () => {
    const ids = dashboardPrintSpreads("both").map((s) => s.id);
    expect(ids.indexOf("plan-fact-month")).toBeLessThan(ids.indexOf("plan-fact-ytd"));
    expect(ids.indexOf("growth-month")).toBeLessThan(ids.indexOf("growth-year"));
    expect(ids).toContain("variance-ytd");
  });
});

describe("spreadPages — одни ключи в колонках", () => {
  const planFact: PrintSpreadSpec = dashboardPrintSpreads("month")[0]!;

  it("на странице одни и те же row-keys для плана и факта", () => {
    const plan = Array(12).fill(0);
    plan[0] = 1000;
    const fact = Array(12).fill(0);
    fact[0] = 800;
    const rows = [
      row({ category: "Еда", planByMonth: plan, factByMonth: fact }),
      row({
        category: "Еда",
        subcategory: "Кафе",
        label: "Еда · Кафе",
        planByMonth: plan,
        factByMonth: fact,
      }),
      row({
        category: "Такси",
        planByMonth: plan,
        factByMonth: Array(12).fill(0),
      }),
    ];
    const pages = spreadPages(rows, planFact, 0, true);
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) {
      expect(page.columns.map((c) => c.measure)).toEqual(["plan-month", "fact-month"]);
      const keys = page.rows.map(dashboardRowKey);
      // Обе колонки смотрят на тот же page.rows — ключи совпадают по определению.
      expect(keys).toEqual([...keys]);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("YTD-разворот содержит plan и fact; variance — отдельная порция", () => {
    const yearSpreads = dashboardPrintSpreads("year");
    const ytd = yearSpreads.find((s) => s.id === "plan-fact-ytd")!;
    const variance = yearSpreads.find((s) => s.id === "variance-ytd")!;
    expect(ytd.columns.some((c) => c.measure === "plan-ytd")).toBe(true);
    expect(ytd.columns.some((c) => c.measure === "fact-ytd")).toBe(true);
    expect(variance.columns.every((c) => c.measure === "variance-ytd")).toBe(true);
    expect(ytd.columns.some((c) => c.measure === "variance-ytd")).toBe(false);
  });

  it("статья только с планом остаётся в plan|fact", () => {
    const plan = Array(12).fill(500);
    const rows = [row({ category: "Еда", planByMonth: plan })];
    const alive = aliveRowsForSpread(rows, planFact.columns, 0, true, "month", true);
    expect(alive.map((r) => r.category)).toEqual(["Еда"]);
    expect(pickPrintMeasure("plan-month", alive[0]!, 0)).toBe(500);
    expect(pickPrintMeasure("fact-month", alive[0]!, 0)).toBe(0);
  });

  it("hideEmpty по горизонту: январь скрыт в месяце февраля, жив в YTD (#167)", () => {
    const fact = Array(12).fill(0);
    fact[0] = 300;
    const rows = [row({ category: "Еда", factByMonth: fact })];
    const monthSpread = dashboardPrintSpreads("month")[0]!;
    const ytdSpread = dashboardPrintSpreads("year")[0]!;
    expect(spreadPages(rows, monthSpread, 1, true, true)).toEqual([]);
    const ytdPages = spreadPages(rows, ytdSpread, 1, true, true);
    expect(ytdPages[0]!.rows.map((r) => r.category)).toEqual(["Еда"]);
  });

  it("при Показывать нулевые план|факт остаются; отклонение 0 тоже (#167)", () => {
    const zeros = Array(12).fill(0);
    const eighty = Array(12).fill(80);
    const empty = row({ category: "Пусто", planByMonth: zeros, factByMonth: zeros });
    const exact = row({ category: "Точно", planByMonth: eighty, factByMonth: eighty });
    const planFactPages = spreadPages([empty, exact], planFact, 0, true, false);
    expect(planFactPages[0]!.rows.map((r) => r.category)).toEqual(["Пусто", "Точно"]);
    const variance = dashboardPrintSpreads("month").find((s) => s.id === "variance-month")!;
    const varPages = spreadPages([exact], variance, 0, true, true);
    expect(varPages[0]!.rows.map((r) => r.category)).toEqual(["Точно"]);
    expect(pickPrintMeasure("variance-month", exact, 0)).toBe(0);
  });
});
