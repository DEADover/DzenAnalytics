import { describe, expect, it } from "vitest";
import { isNewYearSeason } from "./useNewYearDecor";

describe("Новогоднее оформление по местному времени", () => {
  it.each([
    [2026, 12, 14, 23, false],
    [2026, 12, 15, 0, true],
    [2026, 12, 31, 23, true],
    [2027, 1, 1, 0, true],
    [2027, 1, 14, 23, true],
    [2027, 1, 15, 0, false],
    [2027, 7, 1, 0, false],
    [2027, 12, 15, 0, true],
  ] as const)("%i-%i-%i %i ч", (year, month, day, hour, active) => {
    expect(isNewYearSeason(new Date(year, month - 1, day, hour))).toBe(active);
  });
});
