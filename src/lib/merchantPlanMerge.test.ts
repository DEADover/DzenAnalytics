import { expect, test } from "vitest";
import { MARKERS, REMINDERS } from "../../e2e/fixtures/zenAccount";
import { deferredPlanIds, countPlans, movePlans, pendingPlanSources, planRefs, planVerifier } from "./merchantPlanMerge";

const cache = {
  reminders: [{ ...REMINDERS[1], merchant: "a" }],
  reminderMarkers: [
    { ...MARKERS[0], merchant: "a" },
    { ...MARKERS[1], merchant: "other" },
    { ...MARKERS[2], merchant: "a", state: "processed" as const },
  ],
};
const refs = planRefs(cache, new Set(["a"]));

test.each(["fact", "link"] as const)("отложенный черновик %s удерживает свою серию и её удаления", kind => {
  const [first, second] = cache.reminderMarkers;
  const actions = [
    {kind, markerId: first.id, date: first.date, title: "Факт", txId: "draft"},
    {kind, markerId: "other", date: first.date, title: "Другой", txId: "ready"},
  ];
  const held = deferredPlanIds(cache, actions, new Set(["new"]), {
    draft: {merchant: "new"}, ready: {merchant: "old"},
  });
  expect(held.has(first.reminder)).toBe(true);
  expect(held.has(first.id)).toBe(true);
  expect(held.has(second.id)).toBe(true);
  expect(held.has("other")).toBe(false);
});

test("серия и её открытая дата считаются один раз, исключение и история сохраняются", () => {
  expect(countPlans(refs)).toBe(1);
  expect(refs.a.dates).toEqual([[MARKERS[0].id, MARKERS[0].reminder]]);
  const moved = movePlans(cache, new Map([["a", "b"]]), new Map([["b", "Цель"]]), 123);
  const fields = {merchant: "b", payee: "Цель", changed: 123};
  expect(moved.reminders).toEqual([{...cache.reminders[0], ...fields}]);
  expect(moved.markers).toEqual([{...cache.reminderMarkers[0], ...fields}, {...cache.reminderMarkers[1], changed: 123}]);
  expect(pendingPlanSources(cache, {}, [MARKERS[1].id], refs).has("a")).toBe(true);
});

test("при частичной отправке разрешён повтор, удаление требует подтверждения каждой даты", () => {
  const reminders = [{...cache.reminders[0], merchant: "b"}];
  const check = planVerifier({...cache, reminders});
  expect(check(refs.a, "b", "a")).toBe(true);
  expect(check(refs.a, "b")).toBe(false);
  expect(planVerifier({reminders, reminderMarkers: []})(refs.a, "b", "a")).toBe(false);
  const verify = (merchant: string) => planVerifier({
    reminders, reminderMarkers: [{...MARKERS[0], merchant}, cache.reminderMarkers[1]],
  });
  expect(verify("other")(refs.a, "b", "a")).toBe(false);
  expect(verify("b")(refs.a, "b")).toBe(true);
});

test("перед удалением проверяем также дату со своим контрагентом", () => {
  const moved = movePlans(cache, new Map([["a", "b"]]), new Map([["b", "Цель"]]), 123);
  const verify = (markers: typeof moved.markers) =>
    planVerifier({reminders: moved.reminders, reminderMarkers: markers})(refs.a, "b");
  expect(verify(moved.markers)).toBe(true);
  expect(verify(moved.markers.slice(0, 1))).toBe(false);
  expect(verify(moved.markers.map(m => ({...m, merchant: "b"})))).toBe(false);
});

test("дата без привязки остаётся в серии, отдельно переносимая дата не дублируется", () => {
  const data = {...cache, reminderMarkers: [...cache.reminderMarkers,
    {...MARKERS[2], id: "free", merchant: null, outcome: 27}, {...MARKERS[3], merchant: "other2"}]};
  const targets = new Map([["a","b"],["other","c"]]);
  const moved = movePlans(data, targets, new Map([["b","Б"],["c","В"]]), 123);
  expect(moved.markers.map(m => m.merchant)).toEqual(["b","c",null]);
  expect(moved.markers[2].outcome).toBe(27);
  const approved = planRefs(data, new Set(targets.keys()));
  const check = planVerifier({ reminders: moved.reminders, reminderMarkers: moved.markers }, targets);
  expect(check(approved.a, "b")).toBe(true);
  expect(check(approved.other, "c")).toBe(true);
});

test("ожидают все даты плана с отложенным контрагентом, остальные планы готовы", () => {
  const [first, second] = cache.reminderMarkers;
  const actions = [
    {kind: "edit", scope: "date", markerId: first.id, date: first.date, title: "Тест", patch: {merchant: "new"}},
    {kind: "edit", scope: "rule", markerId: "other", date: first.date, title: "Другой", patch: {merchant: "ok"}},
  ] as const;
  const held = deferredPlanIds(cache, [...actions], new Set(["new"]));
  expect(held.has(first.reminder)).toBe(true);
  expect(held.has(first.id)).toBe(true);
  expect(held.has(second.id)).toBe(true);
  expect(held.has("other")).toBe(false);
  expect(deferredPlanIds(cache, [...actions], new Set()).size).toBe(0);
});
