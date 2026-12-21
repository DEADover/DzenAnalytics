import { expect, test } from "vitest";
import { MARKERS, REMINDERS } from "../../e2e/fixtures/zenAccount";
import { countPlans, movePlans, pendingPlanSources, planRefs, planVerifier } from "./merchantPlanMerge";

const cache = {
  reminders: [{ ...REMINDERS[1], merchant: "a" }],
  reminderMarkers: [
    { ...MARKERS[0], merchant: "a" },
    { ...MARKERS[1], merchant: "other" },
    { ...MARKERS[2], merchant: "a", state: "processed" as const },
  ],
};
const refs = planRefs(cache, new Set(["a"]));

test("серия и её открытая дата считаются один раз, исключение и история сохраняются", () => {
  expect(countPlans(refs)).toBe(1);
  expect(refs.a.dates).toEqual([[MARKERS[0].id, MARKERS[0].reminder]]);
  const moved = movePlans(cache, new Map([["a", "b"]]), new Map([["b", "Цель"]]), 123);
  const fields = {merchant: "b", payee: "Цель", changed: 123};
  expect(moved.reminders).toEqual([{...cache.reminders[0], ...fields}]);
  expect(moved.markers).toEqual([{...cache.reminderMarkers[0], ...fields}]);
  expect(pendingPlanSources(cache, {}, [MARKERS[1].id], refs).has("a")).toBe(true);
});

test("при частичной отправке разрешён повтор, удаление требует подтверждения каждой даты", () => {
  const reminders = [{...cache.reminders[0], merchant: "b"}];
  const check = planVerifier({...cache, reminders});
  expect(check(refs.a, "b", "a")).toBe(true);
  expect(check(refs.a, "b")).toBe(false);
  expect(planVerifier({reminders, reminderMarkers: []})(refs.a, "b", "a")).toBe(false);
  const verify = (merchant: string) => planVerifier({
    reminders, reminderMarkers: [{...MARKERS[0], merchant}],
  });
  expect(verify("other")(refs.a, "b", "a")).toBe(false);
  expect(verify("b")(refs.a, "b")).toBe(true);
});
