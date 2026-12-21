import { expect, it } from "vitest";
import { directorySearch } from "./counterpartyDetails";

const cafe = {title:"Кофейня", txIds:["a","b","absent"]};
const twin = {title:"Кофейня", txIds:["c"]};
const market = {title:"Маркет", txIds:[]};
const transactions = new Map([
  ["a", {payee:"Утро", payeeRaw:"COFFEE 123"}],
  ["b", {payee:"Утро", payeeRaw:"COFFEE 124"}],
  ["c", {payee:"День", payeeRaw:null}],
]);
const find = (q: string) => directorySearch(q, [cafe,twin,market], transactions)!;

it("находит все варианты имени, не смешивая операции одноимённых контрагентов", () => {
  expect(find("кофе").hits.size).toBe(2);
  expect(find("утро").hits.get(cafe)).toEqual({label:"Получатель",text:"Утро"});
  expect(find("утро").matches(twin)).toBe(false);
  expect(find("день").matches(twin)).toBe(true);
  expect(find(" coffee ").hits.size).toBe(1);
  expect(find("124").hits.get(cafe)).toEqual({label:"В выписке",text:"COFFEE 124"});
  expect(find("125").hits.size).toBe(0);
  expect(find("market").matches(market)).toBe(true);
  expect(find("vfhrtn").matches(market)).toBe(true);
  expect(find("   ")).toBeNull();
});

it("показывает буквальное совпадение в выписке даже при совпадении названия по транслитерации", () => {
  const row = {title:"Яндекс Go",txIds:["x"]};
  const txs = new Map([["x",{payee:"Яндекс",payeeRaw:"YANDEX GO"}]]);
  expect(directorySearch("Yandex",[row],txs)?.hits.get(row)).toEqual({label:"В выписке",text:"YANDEX GO"});
  expect(directorySearch("Яндекс",[row],txs)?.hits.get(row)).toBeNull();
});
