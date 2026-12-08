import { describe, it, expect, vi } from "vitest";
import {
  whatSignature,
  periodSignature,
  matchesView,
  hasWhatFilters,
  useSavedViewsStore,
  type SavedView,
} from "./useSavedViewsStore";
import { useFiltersStore, type DatePreset } from "./useFiltersStore";
import { snapshotFilters } from "./filterSnapshot";

vi.mock("../lib/db", () => ({ saveJSON: vi.fn().mockResolvedValue(undefined) }));

const view = (v: Partial<SavedView>): SavedView => ({
  id: "v1",
  name: "F",
  preset: "month",
  from: null,
  to: null,
  monthYM: "2026-07",
  accounts: [],
  categories: [],
  currencies: [],
  search: "",
  excludeTransfers: false,
  includePeriod: false,
  createdAt: "",
  ...v,
});

const live = (v: Partial<ReturnType<typeof baseLive>> = {}) => ({ ...baseLive(), ...v });
function baseLive() {
  return {
    accounts: [] as string[],
    categories: [] as string[],
    currencies: [] as string[],
    search: "",
    excludeTransfers: false,
    preset: "month" as DatePreset,
    from: null as string | null,
    to: null as string | null,
    monthYM: "2026-07" as string | null,
  };
}

describe("whatSignature", () => {
  it("is order-independent for the multi-selects and trims search", () => {
    expect(whatSignature({ accounts: ["b", "a"], categories: [], currencies: [], search: " x ", excludeTransfers: false }))
      .toBe(whatSignature({ accounts: ["a", "b"], categories: [], currencies: [], search: "x", excludeTransfers: false }));
  });
  it("differs when a dimension differs", () => {
    expect(whatSignature({ accounts: ["a"], categories: [], currencies: [], search: "", excludeTransfers: false }))
      .not.toBe(whatSignature({ accounts: ["a"], categories: [], currencies: [], search: "", excludeTransfers: true }));
  });
});

describe("hasWhatFilters", () => {
  it("false for the empty default, true once any dimension is set", () => {
    expect(hasWhatFilters(baseLive())).toBe(false);
    expect(hasWhatFilters({ ...baseLive(), accounts: ["a"] })).toBe(true);
    expect(hasWhatFilters({ ...baseLive(), search: "hi" })).toBe(true);
    expect(hasWhatFilters({ ...baseLive(), excludeTransfers: true })).toBe(true);
  });
});

describe("matchesView — period-less filter", () => {
  const v = view({ includePeriod: false, accounts: ["Ozon"] });
  it("matches regardless of the current period (month change ≠ dirty)", () => {
    expect(matchesView(v, live({ accounts: ["Ozon"], monthYM: "2026-07" }))).toBe(true);
    expect(matchesView(v, live({ accounts: ["Ozon"], monthYM: "2020-01" }))).toBe(true);
    expect(matchesView(v, live({ accounts: ["Ozon"], preset: "all", monthYM: null }))).toBe(true);
  });
  it("does NOT match when a «what» dimension differs", () => {
    expect(matchesView(v, live({ accounts: ["Tinkoff"] }))).toBe(false);
  });
});

describe("matchesView — period-bearing filter", () => {
  const v = view({ includePeriod: true, accounts: ["Ozon"], preset: "month", monthYM: "2026-07" });
  it("matches only when the period also matches", () => {
    expect(matchesView(v, live({ accounts: ["Ozon"], monthYM: "2026-07" }))).toBe(true);
    expect(matchesView(v, live({ accounts: ["Ozon"], monthYM: "2026-06" }))).toBe(false);
  });
});

describe("periodSignature", () => {
  it("accepts an optional monthYM (undefined == null == empty)", () => {
    expect(periodSignature({ preset: "all", from: null, to: null })).toBe(
      periodSignature({ preset: "all", from: null, to: null, monthYM: null })
    );
  });
});

describe("применение сохранённого фильтра воспроизводит период целиком", () => {
  const f = () => useFiltersStore.getState();

  const applyPeriod = useSavedViewsStore.getState().apply;

  const liveState = () => ({
    ...snapshotFilters(f()),
    preset: f().preset,
    from: f().from,
    to: f().to,
    monthYM: f().monthYM,
    windowShift: f().windowShift,
  });

  it("пресетный фильтр поверх произвольного диапазона не оставляет старых дат", () => {
    // Прошлый фильтр оставил диапазон; поля дат в панели показывают from/to
    // всегда, независимо от пресета, поэтому хвост был виден пользователю.
    f().setRange("2025-03-01", "2025-03-31");
    const ytd = view({ id: "v-ytd", preset: "ytd", from: null, to: null, monthYM: null, includePeriod: true });
    applyPeriod(ytd);
    expect(f().preset).toBe("ytd");
    expect(f().from).toBeNull();
    expect(f().to).toBeNull();
  });

  it("применённый фильтр не считается изменённым сразу после применения", () => {
    f().setRange("2025-03-01", "2025-03-31");
    const ytd = view({ id: "v-ytd", preset: "ytd", from: null, to: null, monthYM: null, includePeriod: true });
    applyPeriod(ytd);
    expect(matchesView(ytd, liveState())).toBe(true);
  });

  it("фильтр без периода не трогает период, а следующий за ним — проставляет свой", () => {
    // Ровно порядок из отчёта: период → фильтр без периода → фильтр с периодом.
    f().setMonth("2025-11");
    const noPeriod = view({ id: "v-nop", preset: "all", monthYM: null, includePeriod: false });
    applyPeriod(noPeriod);
    expect(f().preset).toBe("month");
    expect(f().monthYM).toBe("2025-11");

    const ytd = view({ id: "v-ytd", preset: "ytd", from: null, to: null, monthYM: null, includePeriod: true });
    applyPeriod(ytd);
    expect(f().preset).toBe("ytd");
    expect(f().monthYM).toBeNull();
    expect(matchesView(ytd, liveState())).toBe(true);
  });

  it("переключение пресета руками сбрасывает произвольный диапазон", () => {
    f().setRange("2025-03-01", "2025-03-31");
    f().setPreset("30d");
    expect(f().from).toBeNull();
    expect(f().to).toBeNull();
  });

  it("восстанавливает все условия и сдвиг окна из JSON", () => {
    useFiltersStore.setState({
      users: new Set(["2", "1"]), types: new Set(["expense"]),
      minAmount: 100, maxAmount: 500, onlyUncategorized: true, hideZero: true,
      onlyWithComment: false, onlyWithoutComment: true, onlyNew: true,
    });
    const snapshot = snapshotFilters(f());
    const saved = JSON.parse(JSON.stringify(view({ ...snapshot, includePeriod: true, preset: "30d", windowShift: -2 })));
    f().reset();
    applyPeriod(saved);
    expect(snapshotFilters(f())).toEqual(snapshot);
    expect(f().windowShift).toBe(-2);
    expect(matchesView(saved, liveState())).toBe(true);
    expect(matchesView(saved, { ...liveState(), windowShift: -1 })).toBe(false);
    expect(matchesView(saved, { ...liveState(), onlyNew: false })).toBe(false);
  });

  it("старый фильтр и пункт «Без фильтрации» очищают отсутствующие отборы", () => {
    const apply = useSavedViewsStore.getState().apply;
    f().setRange("2026-09-01", "2026-09-30");
    useFiltersStore.setState({ users: new Set(["1"]), onlyNew: true, minAmount: 50 });
    f().setTagFilter(new Set(["Отпуск"]), "categories");
    apply(view({ accounts: ["Карта"] }));
    expect(f()).toMatchObject({
      users: new Set(), tags: new Set(), tagFilterMode: null,
      onlyNew: false, minAmount: null, preset: "custom",
    });
    f().setHideZero(true);
    apply(null);
    expect(hasWhatFilters(snapshotFilters(f()))).toBe(false);
    expect(f().from).toBe("2026-09-01");
    expect(useSavedViewsStore.getState().activeId).toBeNull();
  });

  it("восстанавливает теги с исходным способом отбора и учитывает его в изменениях", () => {
    f().setTagFilter(new Set(["Ремонт", "Отпуск"]), "categories");
    const saved = JSON.parse(JSON.stringify(view(snapshotFilters(f()))));
    f().setTagFilter(new Set(["отпуск"]), "hashtags");
    useSavedViewsStore.getState().apply(saved);
    expect(f().tags).toEqual(new Set(["Отпуск", "Ремонт"]));
    expect(f().tagFilterMode).toBe("categories");
    expect(matchesView(saved, liveState())).toBe(true);
    f().setTagFilter(f().tags, "hashtags");
    expect(matchesView(saved, liveState())).toBe(false);
    useSavedViewsStore.getState().resetAll();
    expect(f()).toMatchObject({ tags: new Set(), tagFilterMode: null });
  });
});
