import { expect, it } from "vitest";
import { payeeDirectory, payeeKey, payeeMatches } from "./payeeDirectory";

it("ищет с начала любого слова, сохраняет подчёркивания, ё и раскладку", () => {
  expect(payeeMatches("ООО «Яндекс.Маркет»", "мар")).toBe(true);
  expect(payeeMatches("ООО «Яндекс.Маркет»", "яндекс - мар")).toBe(true);
  expect(payeeMatches("Яндекс.Маркет", "арке")).toBe(false);
  expect(payeeMatches("Яндекс", "zylt")).toBe(false);
  expect(payeeKey("Пятёрочка")).not.toBe(payeeKey("Пятерочка"));
  expect(payeeKey("SUNNY_BAKERY_")).not.toBe(payeeKey("Sunny Bakery"));
  expect(payeeKey("Марина Б.")).toBe(payeeKey(" Марина  б "));
  expect(payeeKey("A&B * Cafe")).toBe("a b cafe");
  expect(payeeKey("!!!")).not.toBe(payeeKey("..."));
});

it("при равной частоте учитывает длину и ID, исключает удалённые и объединённые записи", () => {
  const merchants = ["Тест.", "Тест", "Тест", "Банк", "Старый", "Бюро"].map((title, i) =>
    ({ id: String(i), title, user: 1, changed: 1 }));
  const index = payeeDirectory({ merchants: merchants.reverse() }, {
    created: [{ id: "new", title: "ТЕСТ" }], renames: { "4": "Новый" },
    deleted: ["3"], merges: { "5": "1" },
  });
  expect([...index.values()]).toEqual([{ id: "4", title: "Новый" }, { id: "1", title: "Тест" }]);
});
