import { describe, expect, it } from "vitest";
import { roundMoney, sumMoney } from "./money";

describe("roundMoney", () => {
  it("округляет пересчитанную валюту до копейки", () => {
    expect(roundMoney(606.4932 * 82.2281)).toBe(49870.78);
  });
  it("половину копейки — от нуля, в обе стороны", () => {
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(-1.005)).toBe(-1.01);
    expect(roundMoney(0.05 * 80.3)).toBe(4.02);
    expect(roundMoney(-4.015)).toBe(-4.02);
    expect(roundMoney(4.014999)).toBe(4.01);
  });
  it("целые и нечисла не трогает", () => {
    expect(roundMoney(100)).toBe(100);
    expect(Number.isNaN(roundMoney(NaN))).toBe(true);
  });
  it("при умножении на курс допускает двоичную погрешность только у границы округления", () => {
    expect(roundMoney(0.1 * 1.15)).toBe(0.12);
    expect(roundMoney(0.05 * 82.1)).toBe(4.11);
    expect(roundMoney(-0.05 * 82.1)).toBe(-4.11);
    expect(roundMoney(4.10499999)).toBe(4.10);
    expect(roundMoney(1e12 + 0.004)).toBe(1e12);
  });
  it("при полном возврате не оставляет отрицательный ноль", () => {
    expect(roundMoney(0.30 - 0.10 - 0.20)).toBe(0);
  });
});

describe("sumMoney", () => {
  it("убирает двоичный хвост суммы", () => {
    expect(sumMoney([0.1, 0.2])).toBe(0.3);
  });
  it("сумма округлённых строк совпадает с итогом", () => {
    const rows = [606.4932 * 82.2281, 5.08, 2127.77, 136650.7].map(roundMoney);
    expect(sumMoney(rows)).toBe(188654.33);
  });
});
