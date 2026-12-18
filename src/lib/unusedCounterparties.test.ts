import { expect, it } from "vitest";
import { fullDiff, MARKERS, REMINDERS } from "../../e2e/fixtures/zenAccount";
import { applyDiff } from "./zenmoneyCache";
import { unusedCounterparties } from "./unusedCounterparties";

it("очистка учитывает историю, черновики, планы и неподтверждённые правки", () => {
  const diff = fullDiff(100);
  const tx = diff.transaction[0];
  const merchant = Array.from({length: 11}, (_, i) => ({
    id: String(i), title: "Имя " + i, user: tx.user, changed: 100,
  }));
  const cache = applyDiff(null, {
    ...diff, merchant,
    transaction: [{...tx, merchant: "0", date: "2010-01-01"}],
    reminder: [{...REMINDERS[0], merchant: "1"}],
    reminderMarker: [{...MARKERS[0], merchant: "2", state: "planned"}],
  });
  const free = unusedCounterparties(cache,
    {a: {brand: "Имя 3"}, b: {payee: " Имя 4 "}},
    {draft: {...tx, merchant: "5"}},
    {
      edit: {kind: "edit", scope: "date", patch: {merchant: "6"}, markerId: "edit", date: tx.date, title: ""},
      new: {kind: "create", reminder: {...REMINDERS[0], merchant: "7"}, markers: [{...MARKERS[0], merchant: "8"}],
        markerId: "new", date: tx.date, title: ""},
    }, [{...tx, merchant: "9"}]);
  expect([...free]).toEqual([["10", "Имя 10"]]);
});
