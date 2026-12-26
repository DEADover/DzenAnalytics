import { describe, it, expect } from "vitest";
import { SYNCED_FIELDS } from "./cloudSettingsFields";
import { SYNCED_COLLECTIONS } from "./cloudSettingsCollections";
import { COLLECTION_TYPES } from "../lib/cloudSettings";
import { parseDupExclusions } from "./useDuplicateExclusionsStore";

/**
 * Реестры переносимых настроек: имена — это ключи в облаке, и совпасть они не
 * должны ни при какой правке. Два поля с одним ключом молча затирали бы друг
 * друга на другом устройстве, а список с чужим типом не нашёл бы там своих
 * записей.
 */
describe("реестр переносимых настроек", () => {
  it("личное помечено, «Это я» не переносится (#116)", () => {
    const personal = SYNCED_FIELDS.filter((f) => f.personal).map((f) => f.key).sort();
    expect(personal).toEqual(["includeOffBalance", "members.hideForeignPrivate"]);
    expect(SYNCED_FIELDS.map((f) => f.key)).not.toContain("members.owner");
  });

  it("ключи полей уникальны", () => {
    const keys = SYNCED_FIELDS.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("типы списков уникальны и объявлены в формате облака", () => {
    const types = SYNCED_COLLECTIONS.map((c) => c.type);
    expect(new Set(types).size).toBe(types.length);
    for (const type of types) expect(COLLECTION_TYPES).toContain(type);
  });

  it("переносятся списки, которых нет в Дзен-мани", () => {
    expect(SYNCED_COLLECTIONS.map((c) => c.type).sort()).toEqual([
      "goals",
      "notes",
      "rules",
      "slices",
      "views",
    ]);
  });

  it("настройки бюджета переносятся все до одной", () => {
    const budget = SYNCED_FIELDS.map((f) => f.key).filter((k) => k.startsWith("budget."));
    expect(budget.sort()).toEqual([
      "budget.accounts",
      "budget.allCategories",
      "budget.categoryTags",
      "budget.defaultView",
      "budget.forecastBasis",
      "budget.forecastMonths",
      "budget.hashtags",
      "budget.hideEmptyRows",
      "budget.includeOffBalance",
      "budget.perimeterTransfers",
      "budget.rowOrder",
      "budget.smearPlan",
      "budget.yearTotalPinned",
      "budget.yearTotalPlace",
    ]);
  });

  it("сценарий «Что-если» переносится, а счета капитала у него общие с FIRE", () => {
    const keys = SYNCED_FIELDS.map((f) => f.key);
    expect(keys).toContain("whatIf");
    expect(keys).toContain("fire.excluded");
  });

  it("переносятся оформление лент, «Не дубликаты» и вид «Счетов»", () => {
    const keys = SYNCED_FIELDS.map((f) => f.key);
    for (const k of [
      "display.commentWrap",
      "display.columnResize",
      "display.feedHeadSticky",
      "display.homeFilters",
      "display.homePeriodPicker",
      "display.feedPlanned",
      "display.contentWidth",
      "display.newYearDecor",
      "duplicates.exclusions",
      "accounts.view",
    ]) {
      expect(keys).toContain(k);
    }
  });

  it("исключения дубликатов с другого устройства: только записи нужной формы", () => {
    const good = {
      signature: "expense|Магнит|100|RUB",
      payee: "Магнит",
      amount: 100,
      currency: "RUB",
      kind: "expense",
      createdAt: "2026-09-30T00:00:00.000Z",
    };
    expect(
      parseDupExclusions({
        [good.signature]: good,
        "чужой ключ": { ...good },
        broken: { signature: "broken" },
      })
    ).toEqual({ [good.signature]: good });
    expect(parseDupExclusions(null)).toBeNull();
    expect(parseDupExclusions([good])).toBeNull();
  });
});
