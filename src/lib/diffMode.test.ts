import { describe, it, expect } from "vitest";
import { deviation, deviationSortValue, diffSortValue, isDiffMode, nextDiffMode } from "./diffMode";

describe("режим столбца разницы", () => {
  it("перебирается по кругу: деньги → проценты → оба → деньги", () => {
    expect(nextDiffMode("money")).toBe("pct");
    expect(nextDiffMode("pct")).toBe("both");
    expect(nextDiffMode("both")).toBe("money");
  });

  it("из хранилища принимается только известный режим", () => {
    expect(isDiffMode("both")).toBe(true);
    expect(isDiffMode("percent")).toBe(false);
    expect(isDiffMode(true)).toBe(false);
  });

  it("сортировка: в процентах — по доле, иначе по деньгам", () => {
    expect(diffSortValue(150, 100, "pct")).toBeCloseTo(0.5);
    expect(diffSortValue(150, 100, "money")).toBe(50);
    expect(diffSortValue(150, 100, "both")).toBe(50);
    // База около нуля: процента нет — строка уходит вниз, а не в «∞».
    expect(diffSortValue(150, 0, "pct")).toBeUndefined();
    expect(diffSortValue(0.5, 0.25, "pct")).toBeUndefined();
    expect(diffSortValue(150, -200, "pct")).toBeCloseTo(1.75);
    expect(diffSortValue(150, undefined, "money")).toBeUndefined();
  });

  it("в трендах прочерк равен нулю, а смена знака не имеет процента", () => {
    expect(deviationSortValue(1.4, 0.9, "money", 0)).toBe(0.5);
    expect(deviationSortValue(0.9, 1.4, "money", 0)).toBe(-0.5);
    expect(deviationSortValue(1.49, 1, "pct", 0)).toBe(0);
    expect(deviationSortValue(0.20, -0.10, "pct", 0)).toBe(0);
    expect(deviationSortValue(0, 0, "pct", 2)).toBe(0);
    expect(deviationSortValue(0.5, 0.25, "pct", 2)).toBe(1);
    expect(deviationSortValue(0.5, -0.25, "pct", 2)).toBeUndefined();
    expect(deviationSortValue(0.5, -0.25, "both", 2)).toBe(0.75);
    expect(deviationSortValue(-0.5, -0.25, "pct", 2)).toBe(-1);
  });
});

describe("разница с месячным средним", () => {
  it.each([
    [100, 100.005, 2, -0.005, false],
    [100.01, 100.005, 2, 0.005, false],
    [-100, -100.005, 2, 0.005, false],
    [1.4, 0.9, 0, 0.5, false],
    [1.4, 0.905, 0, 0.495, true],
  ] as const)("факт %s, среднее %s, точность %s", (now, avg, digits, diff, same) => {
    expect(deviation(now, avg, digits, 2)).toMatchObject({ diff, same });
  });

  it("доля считается до округления денежной суммы", () => {
    expect(deviation(0.01, 0.015, 2, 2).share).toBe(-1 / 3);
    expect(deviation(10, 30.01 / 3, 2, 3).same).toBe(true);
  });

  it.each([
    [10.35, 10, 1, 0.035],
    [114.57, 114, 2, 0.005],
    [0.39, 0.4, 2, -0.025],
    [1770.99, 6214 / 3, 3, -0.145],
    [-1770.99, -6214 / 3, 3, 0.145],
  ])("доля на границе округления, факт %s, среднее %s", (now, avg, months, expected) => {
    expect(deviation(now, avg, 2, months).share).toBe(expected);
    if (months === 1) expect(deviationSortValue(now, avg, "pct", 2)).toBe(expected);
  });
});
