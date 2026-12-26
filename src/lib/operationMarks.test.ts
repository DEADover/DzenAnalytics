import { describe, expect, it } from "vitest";
import type { Transaction } from "../types";
import { operationMarkClass, operationTime } from "./operationMarks";

const tx = (over: Partial<Transaction> = {}) =>
  ({ id: "t1", date: "2026-11-17", createdAt: "2026-11-17T08:51:00Z", ...over }) as Transaction;

describe("operationMarkClass — полоска новых и неотправленных", () => {
  it("при точке строка ничем не помечена", () => {
    expect(operationMarkClass("dot", tx({ unseen: true }), true)).toBeUndefined();
  });
  it("неотправленная важнее новой", () => {
    expect(operationMarkClass("strip", tx({ unseen: true }), true)).toBe("row-mark-draft");
    expect(operationMarkClass("strip", tx({ unseen: true }), false)).toBe("row-mark-new");
  });
  it("подсветка — та же полоска плюс заливка строки", () => {
    expect(operationMarkClass("fill", tx({ unseen: true }), false)).toBe("row-mark-new row-mark-fill");
    expect(operationMarkClass("fill", tx(), true)).toBe("row-mark-draft row-mark-fill");
    expect(operationMarkClass("fill", tx(), false)).toBeUndefined();
  });
  it("просмотренная без полоски", () => {
    expect(operationMarkClass("strip", tx(), false)).toBeUndefined();
  });
});

describe("operationTime — время операции", () => {
  it("по местным часам, 24-часовым видом", () => {
    const iso = new Date(2026, 10, 17, 21, 5).toISOString();
    expect(operationTime(tx({ createdAt: iso }))).toBe("21:05");
  });
  it("полночь по Гринвичу в день операции — времени нет", () => {
    expect(operationTime(tx({ createdAt: "2026-11-17T00:00:00Z" }))).toBe("");
    expect(operationTime(tx({ createdAt: "" }))).toBe("");
  });
});

describe("достоверное время для ленты и трендов", () => {
  it.each(["2026-11-17 ", "0", "  ", "2026-11-17T24:00:00Z", "2026-02-30 15:10:00"])(
    "не подставляет час для %j", createdAt => expect(operationTime(tx({ createdAt }))).toBe("")
  );

  it("сохраняет время из выписки и реальную полночь из Дзен-мани", () => {
    expect(operationTime(tx({ createdAt: " 2026-11-17 18:17:40 " }))).toBe("18:17");
    const midnight = "2026-11-17T00:00:00.000Z";
    const local = new Date(midnight).toLocaleTimeString("ru-RU", {hour: "2-digit", minute: "2-digit"});
    expect(operationTime(tx({ createdAt: midnight }))).toBe(local);
  });
});
