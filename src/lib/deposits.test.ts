import { describe, it, expect } from "vitest";
import { depositTotals, projectDeposit, type DepositTerms } from "./deposits";

const terms = (over: Partial<DepositTerms> = {}): DepositTerms => ({
  percent: 12,
  startDate: "2026-01-01",
  endDateOffset: 1,
  endDateOffsetInterval: "year",
  payoffStep: 1,
  payoffInterval: "month",
  capitalization: false,
  ...over,
});

describe("projectDeposit", () => {
  it("простой процент за год — ровно ставка", () => {
    // Миллион под 12 % на год без капитализации: 120 000 за срок.
    const p = projectDeposit(1_000_000, terms(), "2026-01-01")!;
    // Год от 1 января — это 1 января следующего.
    expect(p.endDate).toBe("2027-01-01");
    expect(p.interestTotal).toBeCloseTo(120_000, 0);
    expect(p.compounded).toBe(false);
  });

  it("капитализация даёт больше простого процента", () => {
    const simple = projectDeposit(1_000_000, terms(), "2026-01-01")!;
    const compound = projectDeposit(
      1_000_000,
      terms({ capitalization: true }),
      "2026-01-01"
    )!;
    expect(compound.compounded).toBe(true);
    // Ежемесячная капитализация под 12 % даёт около 12,68 % годовых.
    expect(compound.interestTotal).toBeGreaterThan(simple.interestTotal);
    expect(compound.interestTotal).toBeCloseTo(126_825, -2);
  });

  it("без периодичности капитализация не применяется", () => {
    // Сложный процент не от чего считать: неизвестно, как часто начисляют.
    const p = projectDeposit(
      1_000_000,
      terms({ capitalization: true, payoffStep: null, payoffInterval: null }),
      "2026-01-01"
    )!;
    expect(p.compounded).toBe(false);
    expect(p.interestTotal).toBeCloseTo(120_000, 0);
  });

  it("«ещё набежит» считается от остатка срока, а не от всего", () => {
    // Полгода позади: впереди примерно половина процентов.
    const p = projectDeposit(1_000_000, terms(), "2026-07-01", 1_000_000)!;
    expect(p.interestLeft).toBeGreaterThan(55_000);
    expect(p.interestLeft).toBeLessThan(65_000);
    expect(p.atMaturity).toBeCloseTo(1_120_000, 6);
  });

  it("с капитализацией уже начисленные проценты входят в текущий остаток", () => {
    const principal = 8000;
    const balance = principal * 1.005 ** 3;
    const deposit = terms({ percent: 6, endDateOffset: 6, endDateOffsetInterval: "month", capitalization: true });
    const p = projectDeposit(balance, deposit, "2026-04-15", principal)!;
    expect(p.interestAccrued).toBeCloseTo(balance - principal, 2);
    expect(p.atMaturity).toBeCloseTo(principal * 1.005 ** 6, 2);
  });

  it("при квартальной капитализации последний неполный период приносит простой процент", () => {
    const deposit = terms({
      endDateOffset: 7,
      endDateOffsetInterval: "month",
      payoffStep: 3,
      capitalization: true,
    });
    const p = projectDeposit(10_300, deposit, "2026-04-15", 10_000)!;
    expect(p.interestAccrued).toBeCloseTo(300, 2);
    expect(p.interestLeft).toBeCloseTo(415.09, 2);
    expect(p.atMaturity).toBeCloseTo(10_715.09, 2);
  });

  it("делит проценты по датам выплат, сохраняя день открытия после короткого месяца", () => {
    const deposit = terms({ startDate: "2026-01-31", endDateOffset: 3, endDateOffsetInterval: "month" });
    const before = projectDeposit(10_000, deposit, "2026-02-27", 10_000)!;
    expect(before.interestAccrued).toBe(0);
    expect(before.interestLeft).toBeCloseTo(300, 2);

    const first = projectDeposit(10_000, deposit, "2026-02-28", 10_000)!;
    expect(first.endDate).toBe("2026-04-30");
    expect(first.interestAccrued).toBeCloseTo(100, 2);
    expect(first.interestLeft).toBeCloseTo(200, 2);

    const next = projectDeposit(10_000, deposit, "2026-03-30", 10_000)!;
    expect(next.interestAccrued).toBeCloseTo(100, 2);
    const unknown = projectDeposit(10_000, deposit, "2026-03-31")!;
    expect(unknown.interestAccrued).toBeNull();
    expect(unknown.atMaturity).toBeNull();
  });

  it.each([
    { payoffStep: 0, payoffInterval: null },
    { payoffStep: 6, payoffInterval: "month" as const },
  ])("при разовой выплате в конце срока ожидаются проценты за весь срок (#150, %j)", (payoff) => {
    const deposit = terms({
      ...payoff,
      percent: 2.5,
      startDate: "2026-04-23",
      endDateOffset: 6,
      endDateOffsetInterval: "month",
      capitalization: true,
    });
    const p = projectDeposit(6300, deposit, "2026-10-15", 6300)!;
    expect(p.daysLeft).toBe(8);
    expect(p.compounded).toBe(false);
    expect(p.interestAccrued).toBe(0);
    expect(p.interestLeft).toBeCloseTo(78.75, 2);
    expect(p.atMaturity).toBeCloseTo(6378.75, 2);

    const closed = projectDeposit(6378.75, deposit, "2026-10-24", 6300)!;
    expect(closed.interestAccrued).toBeCloseTo(78.75, 2);
    expect(closed.interestLeft).toBe(0);
    expect(closed.atMaturity).toBe(6378.75);
  });

  it("срок вышел — не набежит ничего", () => {
    const p = projectDeposit(1_000_000, terms(), "2027-06-01", 1_000_000)!;
    expect(p.daysLeft).toBe(0);
    expect(p.interestLeft).toBe(0);
    expect(p.atMaturity).toBe(1_120_000);
  });

  it("без ставки, срока или даты открытия — молчим, а не показываем ноль", () => {
    // Ноль означал бы «вклад ничего не принесёт», а мы просто не знаем.
    expect(projectDeposit(1_000_000, terms({ percent: null }), "2026-01-01")).toBeNull();
    expect(projectDeposit(1_000_000, terms({ startDate: null }), "2026-01-01")).toBeNull();
    expect(projectDeposit(1_000_000, terms({ endDateOffset: null }), "2026-01-01")).toBeNull();
    expect(projectDeposit(0, terms(), "2026-01-01")).toBeNull();
  });

  it("срок в месяцах считается так же, как в годах", () => {
    const year = projectDeposit(500_000, terms(), "2026-01-01")!;
    const months = projectDeposit(
      500_000,
      terms({ endDateOffset: 12, endDateOffsetInterval: "month" }),
      "2026-01-01"
    )!;
    expect(Math.abs(months.daysTotal - year.daysTotal)).toBeLessThanOrEqual(1);
  });
});

describe("depositTotals", () => {
  const row = (balance: number, percent: number) => ({
    account: null,
    balance,
    projection: projectDeposit(balance, terms({ percent }), "2026-01-01")!,
  });

  it("средняя ставка взвешена остатком, а не арифметическая", () => {
    // Миллион под 20 % и тысяча под 5 %: средняя почти 20 %, а не 12,5 %.
    const t = depositTotals([row(1_000_000, 20), row(1_000, 5)]);
    expect(t.avgPercent).toBeGreaterThan(19.9);
    expect(t.balance).toBe(1_001_000);
  });

  it("итог на конец срока — остаток плюс то, что ещё набежит", () => {
    const rows = [row(1_000_000, 12), row(500_000, 10)];
    const t = depositTotals(rows);
    expect(t.atMaturity).toBeCloseTo(t.balance + t.interestLeft, 6);
    expect(t.interestLeft).toBeCloseTo(120_000 + 50_000, 2);
  });

  it("пустой список не делит на ноль", () => {
    const t = depositTotals([]);
    expect(t.avgPercent).toBe(0);
    expect(t.atMaturity).toBe(0);
  });
});
