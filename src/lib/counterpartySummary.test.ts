import { describe, expect, it } from "vitest";
import { directoryOrder, summarizeCounterparty } from "./counterpartySummary";
import { NO_CATEGORY } from "./zenmoneyMap";

describe("столбцы справочника", () => {
  const txs = new Map([
    ["a", {date: "2026-03-01", category: "Кафе"}],
    ["b", {date: "2026-04-01", category: "Такси"}],
    ["c", {date: "2026-02-01", category: "Кафе"}],
    ["d", {date: "2026-05-01", category: NO_CATEGORY}],
    ["e", {date: "2026-04-01", category: "Дом"}],
  ]);
  it("дата учитывает и операции без категории, категория выбирается по частоте", () => {
    expect(summarizeCounterparty(["d","a","b","c","deleted"], txs)).toEqual({category:"Кафе", last:"2026-05-01"});
    expect(summarizeCounterparty(["d"], txs)).toEqual({category:"", last:"2026-05-01"});
    expect(summarizeCounterparty([], txs)).toEqual({category:"", last:""});
  });
  it("при равенстве сортирует по дате, затем по алфавиту", () => {
    expect(summarizeCounterparty(["a","b"], txs).category).toBe("Такси");
    expect(summarizeCounterparty(["b","e"], txs).category).toBe("Дом");
  });
  it.each(["category","last"] as const)("пропуски в %s остаются в конце при обоих направлениях", key => {
    const rows = ["","a","b"].map(title => ({title, count: 1, ...summarizeCounterparty([title], txs)}));
    expect([...rows].sort(directoryOrder({key,dir:"asc"})).map(r => r.title)).toEqual(["a","b",""]);
    expect([...rows].sort(directoryOrder({key,dir:"desc"})).map(r => r.title)).toEqual(["b","a",""]);
  });
});
