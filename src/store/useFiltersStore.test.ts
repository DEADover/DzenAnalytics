import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { applyFilters, presetToRange, useFiltersStore, FILTER_NONE } from "./useFiltersStore";
import { MEMBER_SHARED } from "../lib/zenUsers";
import { currentPeriod, periodRange } from "../lib/period";
import { NO_CATEGORY } from "../lib/zenmoneyMap";
import { useDisplayStore } from "./useDisplayStore";
import { emptyFilterValues, restoreFilters, snapshotFilters } from "./filterSnapshot";
import { tx } from "../test/fixtures";

// applyFilters wants a full FiltersState (with action methods). We only
// exercise the data fields, so start from the real store (gives us valid
// no-op methods) and override every data field to a clean default, then
// apply the per-test overrides on top.
type FiltersState = Parameters<typeof applyFilters>[1];
function filt(p: Partial<FiltersState> = {}): FiltersState {
  return {
    ...useFiltersStore.getState(),
    ...emptyFilterValues(),
    preset: "all",
    from: null,
    to: null,
    monthYM: null,
    ...p,
  };
}

const ids = (txs: { id: string }[]) => txs.map((t) => t.id).sort();

describe("applyFilters — теги операций (#157)", () => {
  const txs = [
    tx({ id: "hash", comment: "Обед #Отпуск", currency: "RUB" }),
    tx({ id: "second", categoryFull: "Еда", extraCategories: ["Отпуск", "Ремонт"] }),
    tx({ id: "first", categoryFull: "Отпуск" }),
    tx({ id: "other-hash", comment: "#ремонт", currency: "USD", account: "Валютный счёт" }),
    tx({ id: "untagged" }),
  ];

  it("достаточно одного хэштега, остальные фильтры продолжают действовать", () => {
    const picked = filt({ tags: new Set(["Отпуск", "ремонт"]), tagFilterMode: "hashtags" });
    expect(ids(applyFilters(txs, picked))).toEqual(["hash", "other-hash"]);
    expect(ids(applyFilters(txs, { ...picked, currencies: new Set(["RUB"]) }))).toEqual(["hash"]);
    expect(ids(applyFilters(txs, { ...picked, accounts: new Set(["Валютный счёт"]) }))).toEqual(["other-hash"]);
    expect(applyFilters(txs, filt())).toEqual(txs);
  });

  it("в режиме категорий ищет в дополнительных категориях, включая третью", () => {
    for (const tag of ["Отпуск", "Ремонт"]) {
      expect(ids(applyFilters(txs, filt({
        tags: new Set([tag]),
        tagFilterMode: "categories",
      })))).toEqual(["second"]);
    }
  });
});

describe("applyFilters — категории с # в фильтре тегов", () => {
  const txs = [
    tx({ id: "ticket", category: "Транспорт", extraCategories: ["#Поездка / #Билеты"] }),
    tx({ id: "hotel", category: "#Поездка", subcategory: "#Отели", categoryFull: "#Поездка / #Отели" }),
    tx({ id: "food", extraCategories: ["Еда / #Вернуть"] }),
    tx({ id: "plain" }),
    tx({ id: "home", category: "Дом" }),
  ];

  it("в тегах находит полные пути как основных, так и дополнительных категорий", () => {
    const tags = new Set(["#Поездка / #Отели", "#Поездка / #Билеты"]);
    const picked = filt({ separateHashCategories: true, tagFilterMode: "categories", includePrimaryHashCategories: true, tags });
    expect(ids(applyFilters(txs, picked))).toEqual(["hotel", "ticket"]);
    expect(ids(applyFilters(txs, { ...picked, tags: new Set(["#Поездка / #Отели"]) }))).toEqual(["hotel"]);
    expect(ids(applyFilters(txs, { ...picked, categories: new Set(["Транспорт"]) }))).toEqual(["ticket"]);
    const restored = restoreFilters(JSON.parse(JSON.stringify(snapshotFilters(picked))))!;
    expect(ids(applyFilters(txs, filt({ ...restored, separateHashCategories: false })))).toEqual(["hotel", "ticket"]);
  });

  it("убранные из выбора категории не считаются снятыми галочками", () => {
    const categories = new Set(["Транспорт", "Еда"]);
    const picked = filt({ separateHashCategories: true, categories, categoryFilterScope: "withoutHashCategories" });
    expect(ids(applyFilters(txs, picked))).toEqual(["food", "hotel", "plain", "ticket"]);
    const restored = restoreFilters(JSON.parse(JSON.stringify(snapshotFilters(picked))))!;
    expect(ids(applyFilters(txs, filt(restored)))).toEqual(["food", "hotel", "plain", "ticket"]);
  });

  it("сохраняет прежний отбор, если в категориях уже выбраны теги с #", () => {
    const picked = filt({ categories: new Set(["#Поездка / #Отели", "#Поездка / #Билеты"]) });
    expect(ids(applyFilters(txs, picked))).toEqual(["hotel", "ticket"]);
    expect(applyFilters(txs, { ...picked, separateHashCategories: true })).toEqual(applyFilters(txs, picked));
  });

  it("старый смешанный набор категорий продолжает исключать снятые категории", () => {
    const picked = filt({ categories: new Set(["Транспорт", "Еда", "Дом", "#Поездка / #Отели"]) });
    expect(ids(applyFilters(txs, picked))).toEqual(["home", "hotel", "plain"]);
    expect(applyFilters(txs, { ...picked, separateHashCategories: true })).toEqual(applyFilters(txs, picked));
  });

  it("в старом снимке сохраняет исключение тега с #, отсутствующего в выбранных категориях", () => {
    const ordinary = txs.filter((t) => t.id !== "hotel" && t.id !== "food");
    const persisted = restoreFilters({ categories: ["Транспорт", "Еда", "Дом"] })!;
    const picked = filt({ ...persisted, separateHashCategories: true });
    expect(ids(applyFilters(ordinary, picked))).toEqual(["home", "plain"]);
    expect(ids(applyFilters(ordinary, { ...picked, separateHashCategories: false }))).toEqual(["home", "plain"]);
  });

  it("сохраняет прежние результаты при одновременном отборе по категориям и тегам", () => {
    const keys = new Set(["#Поездка / #Отели", "#Поездка / #Билеты"]);
    const picked = filt({ categories: keys, tags: keys, tagFilterMode: "categories" });
    expect(ids(applyFilters(txs, picked))).toEqual(["ticket"]);
    expect(applyFilters(txs, { ...picked, separateHashCategories: true })).toEqual(applyFilters(txs, picked));
  });
});

describe("квартал в фильтре периода (#109)", () => {
  it("presetToRange даёт календарный квартал якорного месяца", () => {
    expect(presetToRange("quarter", "2026-09-26", "2026-08")).toEqual({
      from: "2026-07-01",
      to: "2026-09-30",
    });
  });

  it("стрелки листают по кварталу и остаются в квартале", () => {
    useFiltersStore.getState().setQuarter("2026-08");
    useFiltersStore.getState().stepPeriod(1, "2026-09");
    const s = useFiltersStore.getState();
    expect(s.preset).toBe("quarter");
    expect(presetToRange(s.preset, "", s.monthYM)).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    useFiltersStore.getState().stepPeriod(-2, "2026-09");
    const b = useFiltersStore.getState();
    expect(presetToRange(b.preset, "", b.monthYM)).toEqual({ from: "2026-04-01", to: "2026-06-30" });
  });
});

describe("стрелки после своего отрезка", () => {
  it("листают от месяца начала отрезка, а не от последней операции", () => {
    useFiltersStore.getState().setRange("2026-08-02", "2026-08-31");
    useFiltersStore.getState().stepPeriod(1, "2026-05");
    const s = useFiltersStore.getState();
    // Вид месяца — тот, что выбран у кнопки (по умолчанию отчётный).
    expect(s.preset).toBe(useDisplayStore.getState().monthKind === "month" ? "month" : "period");
    expect(s.monthYM).toBe("2026-09");
  });
});

describe("applyFilters — вторые категории", () => {
  // «Отпуск» стоит только второй категорией — так его используют как тег.
  const txs = [
    tx({ id: "edaOtpusk", category: "Еда", categoryFull: "Еда", extraCategories: ["Отпуск"] }),
    tx({ id: "eda", category: "Еда", categoryFull: "Еда" }),
    tx({ id: "taxi", category: "Транспорт", categoryFull: "Транспорт" }),
    tx({ id: "home", category: "Дом", categoryFull: "Дом" }),
  ];

  it("сняли галочку со второй категории — операции с ней уходят", () => {
    // Всё, кроме «Отпуска». Раньше операция проходила по основной «Еде», и
    // цифры не менялись.
    const out = applyFilters(txs, filt({ categories: new Set(["Еда", "Транспорт", "Дом"]) }));
    expect(ids(out)).toEqual(["eda", "home", "taxi"]);
  });

  it("оставили только вторую категорию — операции с ней находятся", () => {
    const out = applyFilters(txs, filt({ categories: new Set(["Отпуск"]) }));
    expect(ids(out)).toEqual(["edaOtpusk"]);
  });

  it("оставили только основную — находится и операция, где «Отпуск» вторым", () => {
    const out = applyFilters(txs, filt({ categories: new Set(["Еда"]) }));
    expect(ids(out)).toEqual(["eda", "edaOtpusk"]);
  });

  it("сняли основную — уходит и операция со второй категорией", () => {
    const out = applyFilters(txs, filt({ categories: new Set(["Отпуск", "Транспорт", "Дом"]) }));
    expect(ids(out)).toEqual(["home", "taxi"]);
  });
});

describe("applyFilters — category leaf matching (issue #9)", () => {
  const txs = [
    tx({ id: "kafe", category: "Еда", subcategory: "Кафе", categoryFull: "Еда / Кафе" }),
    tx({ id: "prod", category: "Еда", subcategory: "Продукты", categoryFull: "Еда / Продукты" }),
    tx({ id: "bareEda", category: "Еда", subcategory: null, categoryFull: "Еда" }),
    tx({ id: "taxi", category: "Транспорт", subcategory: null, categoryFull: "Транспорт" }),
  ];

  it("a sub leaf matches only that sub-category (parent's bare is NOT pulled in)", () => {
    const out = applyFilters(txs, filt({ categories: new Set(["Еда / Кафе"]) }));
    expect(ids(out)).toEqual(["kafe"]);
  });

  it("the bare-category leaf matches ONLY no-sub transactions, not the subs", () => {
    // Category and sub-category are distinct in Zenmoney — «Еда» ≠ «Еда / Кафе».
    const out = applyFilters(txs, filt({ categories: new Set(["Еда"]) }));
    expect(ids(out)).toEqual(["bareEda"]);
  });

  it("selecting all of a parent's leaves keeps the whole category", () => {
    const out = applyFilters(
      txs,
      filt({ categories: new Set(["Еда", "Еда / Кафе", "Еда / Продукты"]) })
    );
    expect(ids(out)).toEqual(["bareEda", "kafe", "prod"]);
  });

  it("FILTER_NONE excludes everything; empty set keeps everything", () => {
    expect(applyFilters(txs, filt({ categories: new Set([FILTER_NONE]) }))).toHaveLength(0);
    expect(applyFilters(txs, filt({ categories: new Set() }))).toHaveLength(4);
  });
});

describe("applyFilters — вторые категории (#69)", () => {
  const txs = [
    tx({ id: "dinner", category: "Еда", subcategory: null, categoryFull: "Еда", extraCategories: ["Отпуск"] }),
    tx({ id: "hotel", category: "Жильё", subcategory: null, categoryFull: "Жильё", extraCategories: ["Путешествия / Италия"] }),
    tx({ id: "lunch", category: "Еда", subcategory: null, categoryFull: "Еда" }),
  ];

  it("операция находится фильтром по второй категории", () => {
    // Пункт 1 задачи: «Отпуск» стоит всегда вторым, и отобрать по нему было нечем.
    const out = applyFilters(txs, filt({ categories: new Set(["Отпуск"]) }));
    expect(ids(out)).toEqual(["dinner"]);
  });

  it("по основной — как раньше, вторые не мешают", () => {
    const out = applyFilters(txs, filt({ categories: new Set(["Еда"]) }));
    expect(ids(out)).toEqual(["dinner", "lunch"]);
  });

  it("вторая подкатегория строго по полному названию — родителя не тянет", () => {
    expect(ids(applyFilters(txs, filt({ categories: new Set(["Путешествия"]) })))).toEqual([]);
    expect(
      ids(applyFilters(txs, filt({ categories: new Set(["Путешествия / Италия"]) })))
    ).toEqual(["hotel"]);
  });

  it("поиск находит по второй категории", () => {
    // Пункт 2 задачи: строка поиска в категории не смотрела.
    expect(ids(applyFilters(txs, filt({ search: "отпуск" })))).toEqual(["dinner"]);
  });
});

describe("applyFilters — date window", () => {
  it("preset 'all' keeps every transaction regardless of date", () => {
    const txs = [
      tx({ id: "a", date: "2020-01-01" }),
      tx({ id: "b", date: "2026-06-15" }),
    ];
    expect(applyFilters(txs, filt({ preset: "all" }))).toHaveLength(2);
  });

  it("preset 'custom' filters to [from, to] inclusive on both ends", () => {
    const txs = [
      tx({ id: "before", date: "2026-02-28" }),
      tx({ id: "from-edge", date: "2026-03-01" }),
      tx({ id: "mid", date: "2026-03-15" }),
      tx({ id: "to-edge", date: "2026-03-31" }),
      tx({ id: "after", date: "2026-04-01" }),
    ];
    const out = applyFilters(
      txs,
      filt({ preset: "custom", from: "2026-03-01", to: "2026-03-31" })
    );
    expect(ids(out)).toEqual(["from-edge", "mid", "to-edge"]);
  });

  it("preset 'custom' with only `from` is an open-ended lower bound", () => {
    const txs = [
      tx({ id: "old", date: "2026-02-01" }),
      tx({ id: "new", date: "2026-05-01" }),
    ];
    const out = applyFilters(txs, filt({ preset: "custom", from: "2026-03-01", to: null }));
    expect(ids(out)).toEqual(["new"]);
  });

  it("preset 'month' (startDay=1) keeps only that calendar month", () => {
    const txs = [
      tx({ id: "feb", date: "2026-02-20" }),
      tx({ id: "mar1", date: "2026-03-01" }),
      tx({ id: "mar31", date: "2026-03-31" }),
      tx({ id: "apr", date: "2026-04-02" }),
    ];
    const out = applyFilters(txs, filt({ preset: "month", monthYM: "2026-03" }), 1);
    expect(ids(out)).toEqual(["mar1", "mar31"]);
  });

  it("preset 'period' respects a custom reporting startDay (e.g. 11)", () => {
    // period 2026-03 with startDay 11 spans 2026-03-11 → 2026-04-10
    const txs = [
      tx({ id: "early-mar", date: "2026-03-05" }), // before the 11th → prev period
      tx({ id: "mid-mar", date: "2026-03-15" }), // in
      tx({ id: "early-apr", date: "2026-04-05" }), // in (≤ 10 Apr)
      tx({ id: "mid-apr", date: "2026-04-15" }), // next period
    ];
    const out = applyFilters(txs, filt({ preset: "period", monthYM: "2026-03" }), 11);
    expect(ids(out)).toEqual(["early-apr", "mid-mar"]);
  });

  // «Месяц» — календарный, чей бы ни был отчётный день: отчётный отрезок живёт
  // под своим пресетом «Период».
  it("preset 'month' остаётся календарным при любом startDay", () => {
    const txs = [
      tx({ id: "early-mar", date: "2026-03-05" }),
      tx({ id: "mid-mar", date: "2026-03-15" }),
      tx({ id: "early-apr", date: "2026-04-05" }),
    ];
    const out = applyFilters(txs, filt({ preset: "month", monthYM: "2026-03" }), 11);
    expect(ids(out)).toEqual(["early-mar", "mid-mar"]);
  });

  it("relative presets anchor to the latest transaction date, not wall-clock", () => {
    // maxDate = 2026-06-15 → a 30-day window ends there. Use wide margins
    // so the assertion is robust to the runner's timezone.
    const txs = [
      tx({ id: "latest", date: "2026-06-15" }), // defines maxDate, in window
      tx({ id: "inside", date: "2026-06-10" }), // ~5 days back, inside 30d
      tx({ id: "outside", date: "2026-03-01" }), // months back, outside 30d
    ];
    const out = applyFilters(txs, filt({ preset: "30d" }));
    expect(ids(out)).toEqual(["inside", "latest"]);
  });

  it("returns nothing for an empty transaction list", () => {
    expect(applyFilters([], filt({ preset: "all" }))).toEqual([]);
  });
});

describe("applyFilters — dimension filters", () => {
  const txs = [
    tx({ id: "eda-karta", category: "Еда", account: "Карта", currency: "RUB" }),
    tx({ id: "eda-cash", category: "Еда", account: "Наличные", currency: "RUB" }),
    tx({ id: "transport-karta", category: "Транспорт", account: "Карта", currency: "USD" }),
  ];

  it("filters by category set", () => {
    const out = applyFilters(txs, filt({ categories: new Set(["Еда"]) }));
    expect(ids(out)).toEqual(["eda-cash", "eda-karta"]);
  });

  it("filters by account set", () => {
    const out = applyFilters(txs, filt({ accounts: new Set(["Карта"]) }));
    expect(ids(out)).toEqual(["eda-karta", "transport-karta"]);
  });

  it("filters by currency set", () => {
    const out = applyFilters(txs, filt({ currencies: new Set(["USD"]) }));
    expect(ids(out)).toEqual(["transport-karta"]);
  });

  it("an empty set means 'no filter on that dimension'", () => {
    expect(applyFilters(txs, filt({ categories: new Set() }))).toHaveLength(3);
  });

  it("combines dimensions with AND (category ∩ account)", () => {
    const out = applyFilters(
      txs,
      filt({ categories: new Set(["Еда"]), accounts: new Set(["Карта"]) })
    );
    expect(ids(out)).toEqual(["eda-karta"]);
  });

  it("a set with no matches yields an empty result", () => {
    expect(applyFilters(txs, filt({ accounts: new Set(["Депозит"]) }))).toEqual([]);
  });

  it("the FILTER_NONE sentinel means 'none included' → empty result", () => {
    expect(applyFilters(txs, filt({ accounts: new Set([FILTER_NONE]) }))).toEqual([]);
    expect(applyFilters(txs, filt({ categories: new Set([FILTER_NONE]) }))).toEqual([]);
  });

  it("empty set (all) and FILTER_NONE (none) are opposite extremes", () => {
    expect(applyFilters(txs, filt({ accounts: new Set() }))).toHaveLength(3);
    expect(applyFilters(txs, filt({ accounts: new Set([FILTER_NONE]) }))).toHaveLength(0);
  });
});

describe("applyFilters — search", () => {
  const txs = [
    tx({ id: "payee", payee: "Пятёрочка", comment: "", categoryFull: "Еда" }),
    tx({ id: "comment", payee: "X", comment: "обед с Катей", categoryFull: "Еда" }),
    tx({ id: "cat", payee: "Y", comment: "", categoryFull: "Транспорт / Такси" }),
  ];

  it("matches against payee, comment and categoryFull", () => {
    expect(ids(applyFilters(txs, filt({ search: "пятёрочка" })))).toEqual(["payee"]);
    expect(ids(applyFilters(txs, filt({ search: "катей" })))).toEqual(["comment"]);
    expect(ids(applyFilters(txs, filt({ search: "такси" })))).toEqual(["cat"]);
  });

  it("is case-insensitive and trims surrounding whitespace", () => {
    expect(ids(applyFilters(txs, filt({ search: "  ПЯТЁРОЧКА  " })))).toEqual(["payee"]);
  });

  it("an all-whitespace query is treated as no search", () => {
    expect(applyFilters(txs, filt({ search: "   " }))).toHaveLength(3);
  });
});

describe("applyFilters — excludeTransfers", () => {
  const txs = [
    tx({ id: "spend", kind: "expense" }),
    tx({ id: "move", kind: "transfer" }),
  ];

  it("drops transfer rows when excludeTransfers is true", () => {
    expect(ids(applyFilters(txs, filt({ excludeTransfers: true })))).toEqual(["spend"]);
  });

  it("keeps transfer rows when excludeTransfers is false", () => {
    expect(applyFilters(txs, filt({ excludeTransfers: false }))).toHaveLength(2);
  });
});

describe("presetToRange", () => {
  it("'all' and 'custom' impose no range", () => {
    expect(presetToRange("all", "2026-06-15")).toEqual({ from: null, to: null });
    expect(presetToRange("custom", "2026-06-15")).toEqual({ from: null, to: null });
  });

  it("'period' delegates to periodRange for the given monthYM + startDay", () => {
    expect(presetToRange("period", null, "2026-03", 11)).toEqual(
      periodRange("2026-03", 11)
    );
  });

  it("'month' — календарный месяц, startDay его не сдвигает", () => {
    expect(presetToRange("month", null, "2026-03", 11)).toEqual({
      from: "2026-03-01",
      to: "2026-03-31",
    });
  });

  it("'month' without a monthYM imposes no range", () => {
    expect(presetToRange("month", "2026-06-15", null)).toEqual({ from: null, to: null });
  });

  it("relative presets end at the anchor date and start earlier", () => {
    const r = presetToRange("12m", "2026-06-15");
    expect(r.to).toBe("2026-06-15");
    expect(r.from).not.toBeNull();
    expect(r.from! < r.to!).toBe(true);
    expect(r.from!.startsWith("2025-06")).toBe(true);
  });

  /** Дней в отрезке, включая оба края. */
  const span = (r: { from: string | null; to: string | null }) =>
    Math.round((Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / 86_400_000) + 1;

  it("окна — ровно 30/90/180/365 дней, включая последний день", () => {
    expect(span(presetToRange("30d", "2026-03-31"))).toBe(30);
    expect(span(presetToRange("3m", "2026-03-31"))).toBe(90);
    expect(span(presetToRange("6m", "2026-03-31"))).toBe(180);
    expect(span(presetToRange("12m", "2026-03-31"))).toBe(365);
    expect(presetToRange("30d", "2026-03-31")).toEqual({ from: "2026-03-02", to: "2026-03-31" });
  });

  it("в феврале и в марте окно одной длины", () => {
    expect(span(presetToRange("30d", "2026-02-28"))).toBe(span(presetToRange("30d", "2026-03-31")));
  });

  it("сдвиг окна — на его длину, без нахлёста и без дыр", () => {
    const now = presetToRange("3m", "2026-10-25");
    const prev = presetToRange("3m", "2026-10-25", null, 1, -1);
    expect(span(prev)).toBe(90);
    const dayAfterPrev = new Date(`${prev.to}T00:00:00Z`);
    dayAfterPrev.setUTCDate(dayAfterPrev.getUTCDate() + 1);
    expect(dayAfterPrev.toISOString().slice(0, 10)).toBe(now.from);
  });
});

describe("стрелки при скользящем окне", () => {
  beforeEach(() => useFiltersStore.getState().reset());

  it("окно остаётся выбранным и листается окнами; вперёд — не дальше последних дней", () => {
    const st = useFiltersStore.getState();
    st.setPreset("3m");
    st.stepPeriod(-1, "2026-10");
    expect(useFiltersStore.getState().preset).toBe("3m");
    expect(useFiltersStore.getState().windowShift).toBe(-1);
    st.stepPeriod(1, "2026-10");
    st.stepPeriod(1, "2026-10");
    expect(useFiltersStore.getState().windowShift).toBe(0);
  });

  it("другой выбор периода сдвиг обнуляет", () => {
    const st = useFiltersStore.getState();
    st.setPreset("30d");
    st.stepPeriod(-1, "2026-10");
    st.setPreset("6m");
    expect(useFiltersStore.getState().windowShift).toBe(0);
  });
});

describe("useFiltersStore reducers", () => {
  beforeEach(() => useFiltersStore.getState().reset());

  it("setRange switches the preset to 'custom'", () => {
    useFiltersStore.getState().setRange("2026-01-01", "2026-02-01");
    const s = useFiltersStore.getState();
    expect(s.preset).toBe("custom");
    expect(s.from).toBe("2026-01-01");
    expect(s.to).toBe("2026-02-01");
  });

  it("setMonth switches to the 'month' preset with that monthYM", () => {
    useFiltersStore.getState().setMonth("2026-04");
    expect(useFiltersStore.getState().preset).toBe("month");
    expect(useFiltersStore.getState().monthYM).toBe("2026-04");
  });

  it("toggleSet adds then removes a value", () => {
    useFiltersStore.getState().toggleSet("categories", "Еда");
    expect(useFiltersStore.getState().categories.has("Еда")).toBe(true);
    useFiltersStore.getState().toggleSet("categories", "Еда");
    expect(useFiltersStore.getState().categories.has("Еда")).toBe(false);
  });

  it("фиксирует список категорий при выборе и сбрасывает его вместе с галочками", () => {
    const previous = useFiltersStore.getState();
    const categories = new Set(["Еда"]);
    try {
      useFiltersStore.setState({ separateHashCategories: false });
      previous.setSet("categories", categories);
      useFiltersStore.setState({ separateHashCategories: true });
      expect(snapshotFilters(useFiltersStore.getState()).categoryFilterScope).toBe("all");
      previous.setSet("categories", categories);
      expect(snapshotFilters(useFiltersStore.getState()).categoryFilterScope).toBe("withoutHashCategories");
      previous.resetSet("categories");
      expect(useFiltersStore.getState()).toMatchObject({ categories: new Set(), categoryFilterScope: "all" });
    } finally {
      useFiltersStore.setState(previous);
    }
  });

  it("resetSet clears a whole dimension", () => {
    useFiltersStore.getState().toggleSet("accounts", "Карта");
    useFiltersStore.getState().toggleSet("accounts", "Наличные");
    useFiltersStore.getState().resetSet("accounts");
    expect(useFiltersStore.getState().accounts.size).toBe(0);
  });

  it("reset restores the default 'period' preset and clears filters", () => {
    const s = useFiltersStore.getState();
    s.setRange("2026-01-01", "2026-02-01");
    s.toggleSet("categories", "Еда");
    s.setSearch("foo");
    s.reset();
    const after = useFiltersStore.getState();
    expect(after.preset).toBe("period");
    expect(after.categories.size).toBe(0);
    expect(after.search).toBe("");
  });
});

describe("applyFilters — «Дополнительно»", () => {
  const txs = [
    tx({ id: "a", amountBase: 100, kind: "expense", category: "Еда", comment: "" }),
    tx({ id: "b", amountBase: 1000, kind: "expense", category: "Еда", comment: "чек" }),
    tx({ id: "c", amountBase: 5000, kind: "income", category: "Зарплата" }),
    tx({ id: "d", amountBase: 0, kind: "transfer", category: NO_CATEGORY }),
  ];

  it("amount range filters by |amountBase|", () => {
    expect(ids(applyFilters(txs, filt({ minAmount: 1000 })))).toEqual(["b", "c"]);
    expect(ids(applyFilters(txs, filt({ maxAmount: 1000 })))).toEqual(["a", "b", "d"]);
    expect(ids(applyFilters(txs, filt({ minAmount: 1000, maxAmount: 1000 })))).toEqual(["b"]);
  });

  it("type filter keeps only the chosen kinds (refund buckets as expense)", () => {
    expect(ids(applyFilters(txs, filt({ types: new Set(["income"]) })))).toEqual(["c"]);
    expect(ids(applyFilters(txs, filt({ types: new Set(["expense", "transfer"]) })))).toEqual(["a", "b", "d"]);
    const withRefund = [...txs, tx({ id: "r", kind: "refund", amountBase: 50 })];
    expect(ids(applyFilters(withRefund, filt({ types: new Set(["expense"]) })))).toEqual(["a", "b", "r"]);
  });

  describe("«Возвраты» — отдельный тип", () => {
    // Возврат было нечем отобрать: «Расходы» отдавали его вперемешку с
    // тратами, «Доходы» не отдавали вовсе.
    const withRefund = [...txs, tx({ id: "r", kind: "refund", amountBase: 50 })];

    it("показывает возвраты и только их", () => {
      expect(ids(applyFilters(withRefund, filt({ types: new Set(["refund"]) })))).toEqual(["r"]);
    });

    it("не подмешивается к доходам", () => {
      // Возврат — приход денег, но не доход: выбрав «Доходы», его быть не должно.
      expect(ids(applyFilters(withRefund, filt({ types: new Set(["income"]) })))).toEqual(["c"]);
      expect(ids(applyFilters(withRefund, filt({ types: new Set(["income", "refund"]) })))).toEqual(["c", "r"]);
    });

    it("вместе с «Расходами» ничего не добавляет — одна кнопка уже другой", () => {
      const both = ids(applyFilters(withRefund, filt({ types: new Set(["expense", "refund"]) })));
      const onlyExpense = ids(applyFilters(withRefund, filt({ types: new Set(["expense"]) })));
      expect(both).toEqual(onlyExpense);
      expect(both).toEqual(["a", "b", "r"]);
    });

    it("«Переводы» возвратов не приносят", () => {
      expect(ids(applyFilters(withRefund, filt({ types: new Set(["transfer"]) })))).toEqual(["d"]);
    });
  });

  it("onlyUncategorized keeps «Без категории» / empty only", () => {
    expect(ids(applyFilters(txs, filt({ onlyUncategorized: true })))).toEqual(["d"]);
  });

  it("hideZero drops zero-amount ops", () => {
    expect(ids(applyFilters(txs, filt({ hideZero: true })))).toEqual(["a", "b", "c"]);
  });

  it("onlyWithComment keeps commented ops only", () => {
    expect(ids(applyFilters(txs, filt({ onlyWithComment: true })))).toEqual(["b"]);
  });

  it("onlyWithoutComment keeps ops without a comment", () => {
    // Пустой комментарий и его отсутствие — одно и то же: «без комментария».
    expect(ids(applyFilters(txs, filt({ onlyWithoutComment: true })))).toEqual(["a", "c", "d"]);
  });

  it("«с комментарием» и «без» выключают друг друга", () => {
    const st = useFiltersStore.getState();
    st.setOnlyWithComment(true);
    st.setOnlyWithoutComment(true);
    expect(useFiltersStore.getState()).toMatchObject({ onlyWithComment: false, onlyWithoutComment: true });
    st.setOnlyWithComment(true);
    expect(useFiltersStore.getState()).toMatchObject({ onlyWithComment: true, onlyWithoutComment: false });
    st.setOnlyWithComment(false);
  });
});

describe("applyFilters — переводы в фильтре по счёту (issue #41)", () => {
  const txs = [
    // Transfer Карта → Копилка: `account` holds only the SOURCE leg.
    tx({ id: "move", kind: "transfer", account: "Карта", outcomeAccount: "Карта", incomeAccount: "Копилка" }),
    tx({ id: "spend", kind: "expense", account: "Карта", outcomeAccount: "Карта", incomeAccount: "Карта" }),
    tx({ id: "other", kind: "expense", account: "Наличные", outcomeAccount: "Наличные", incomeAccount: "Наличные" }),
  ];

  it("показывает перевод при выборе счёта-ИСТОЧНИКА", () => {
    expect(ids(applyFilters(txs, filt({ accounts: new Set(["Карта"]) })))).toEqual(["move", "spend"]);
  });

  it("показывает перевод и при выборе счёта-ПОЛУЧАТЕЛЯ", () => {
    expect(ids(applyFilters(txs, filt({ accounts: new Set(["Копилка"]) })))).toEqual(["move"]);
  });

  it("не притягивает чужие одноногие операции", () => {
    expect(ids(applyFilters(txs, filt({ accounts: new Set(["Наличные"]) })))).toEqual(["other"]);
  });
});

describe("applyFilters — поиск по контрагенту (brand + payee)", () => {
  // The dictionary name and the bank's raw line routinely differ: «STOLICHKI»
  // vs «Аптека Столички». The Операции table shows the FORMER, so a search for
  // it must find the row — before the fix only `payee` was searched and most of
  // a counterparty's operations were unreachable.
  const txs = [
    tx({ id: "brandOnly", payee: "APTEKA 4423 MOSCOW", brand: "STOLICHKI" }),
    tx({ id: "payeeOnly", payee: "STOLICHKI", brand: null }),
    tx({ id: "both", payee: "STOLICHKI", brand: "STOLICHKI" }),
    tx({ id: "other", payee: "Пятёрочка", brand: "Пятёрочка" }),
  ];

  it("finds a row by the counterparty shown in the column, not just the bank text", () => {
    expect(ids(applyFilters(txs, filt({ search: "STOLICHKI" })))).toEqual([
      "both",
      "brandOnly",
      "payeeOnly",
    ]);
  });

  it("still finds a row by its raw bank text", () => {
    expect(ids(applyFilters(txs, filt({ search: "APTEKA 4423" })))).toEqual(["brandOnly"]);
  });

  it("does not widen the match to unrelated counterparties", () => {
    expect(ids(applyFilters(txs, filt({ search: "Пятёрочка" })))).toEqual(["other"]);
  });
});

describe("пресет «Год»", () => {
  // Кнопки фильтра говорят о календаре: «Год» — это год, «Месяц» — месяц. Свой
  // отсчёт от зарплаты живёт под кнопкой «Период» (решение 18.09.2026).
  it("год — календарный, первый день отчётного месяца его не сдвигает", () => {
    expect(presetToRange("year", null, "2025-06", 11)).toEqual({
      from: "2025-01-01",
      to: "2025-12-31",
    });
  });

  it("при обычном отчётном периоде это календарный год", () => {
    expect(presetToRange("year", null, "2025-06", 1)).toEqual({
      from: "2025-01-01",
      to: "2025-12-31",
    });
  });

  it("месяц якоря на отрезок не влияет — важен только год", () => {
    const a = presetToRange("year", null, "2025-01", 1);
    const b = presetToRange("year", null, "2025-12", 1);
    expect(a).toEqual(b);
  });

  it("«Год» и «12 мес» — разные вещи", () => {
    // «12 мес» отсчитывается от последней операции, а не от границ года.
    const year = presetToRange("year", "2026-08-07", "2026-08", 1);
    const rolling = presetToRange("12m", "2026-08-07", "2026-08", 1);
    expect(year).not.toEqual(rolling);
    expect(year.from).toBe("2026-01-01");
    // 365 дней включая последний: с 08.08.2025 по 07.08.2026.
    expect(rolling.from).toBe("2025-08-08");
  });

  it("без якоря отрезка нет — а не «весь период»", () => {
    expect(presetToRange("year", "2026-08-07", null, 1)).toEqual({
      from: null,
      to: null,
    });
  });
});

describe("stepPeriod", () => {
  it("в режиме года шагает на год, сохраняя месяц якоря", () => {
    const s = useFiltersStore.getState();
    s.setYear(2025);
    useFiltersStore.getState().stepPeriod(-1, "2026-08");
    expect(useFiltersStore.getState().preset).toBe("year");
    expect(useFiltersStore.getState().monthYM?.slice(0, 4)).toBe("2024");
  });

  it("в режиме месяца шагает на месяц", () => {
    useFiltersStore.getState().setMonth("2026-03");
    useFiltersStore.getState().stepPeriod(1, "2026-08");
    expect(useFiltersStore.getState().preset).toBe("month");
    expect(useFiltersStore.getState().monthYM).toBe("2026-04");
  });

  it("переключение «Месяц ↔ Год» оставляет там же, где был", () => {
    useFiltersStore.getState().setMonth("2024-07");
    useFiltersStore.getState().setPreset("year");
    // Год берётся из якоря — 2024, а не текущий.
    expect(
      presetToRange("year", null, useFiltersStore.getState().monthYM, 1).from
    ).toBe("2024-01-01");
    useFiltersStore.getState().setYear(2022);
    // Месяц якоря сохранён: вернувшись в «Месяц», попадаешь в июль.
    expect(useFiltersStore.getState().monthYM).toBe("2022-07");
  });
});


describe("applyFilters — фильтр по участникам общего аккаунта (#92)", () => {
  // Привязка идёт по `role` СЧЁТА: в Дзен-мани у операции нет поля «кто
  // завёл» — `user` там у всех записей одинаков. `member: null` — общий счёт.
  const txs = [
    tx({ id: "мой1", member: 1 }),
    tx({ id: "мой2", member: 1 }),
    tx({ id: "жена", member: 5 }),
    tx({ id: "общий", member: null }),
    tx({ id: "изCSV" }),
  ];

  it("пусто — показываем всё, как у остальных множественных фильтров", () => {
    expect(ids(applyFilters(txs, filt()))).toEqual([
      "жена",
      "изCSV",
      "мой1",
      "мой2",
      "общий",
    ]);
  });

  it("выбран участник — только его личные счета", () => {
    expect(ids(applyFilters(txs, filt({ users: new Set(["1"]) })))).toEqual([
      "мой1",
      "мой2",
    ]);
  });

  it("общие счета — отдельный пункт, а не довесок к каждому", () => {
    // Иначе сравнить двоих было бы нельзя: общий котёл попадал бы в оба.
    expect(ids(applyFilters(txs, filt({ users: new Set([MEMBER_SHARED]) })))).toEqual([
      "изCSV",
      "общий",
    ]);
  });

  it("участник вместе с общими", () => {
    expect(
      ids(applyFilters(txs, filt({ users: new Set(["5", MEMBER_SHARED]) })))
    ).toEqual(["жена", "изCSV", "общий"]);
  });

  it("операции из CSV попадают в «Общие» — других сведений о них нет", () => {
    expect(ids(applyFilters(txs, filt({ users: new Set(["1"]) })))).not.toContain("изCSV");
  });

  it("«снять все» не показывает ничего", () => {
    expect(applyFilters(txs, filt({ users: new Set([FILTER_NONE]) }))).toEqual([]);
  });
});

describe("applyFilters — опорная дата скользящего периода", () => {
  // Удалённые операции старше живых: «30 дней» на их странице должны значить
  // те же тридцать дней, что и в ленте, а не месяц до последней удалённой.
  const deleted = [
    tx({ id: "свежая", date: "2026-09-10" }),
    tx({ id: "июльская", date: "2026-07-20" }),
  ];

  it("по умолчанию отсчёт — от последней операции в наборе", () => {
    expect(ids(applyFilters(deleted, filt({ preset: "30d" })))).toEqual(["свежая"]);
  });

  it("maxDate переносит отсчёт на последнюю дату всех операций", () => {
    expect(
      ids(applyFilters(deleted, filt({ preset: "30d" }), 1, { maxDate: "2026-08-15" }))
    ).toEqual(["июльская"]);
  });
});

describe("текущий месяц идёт за первым днём отчётного месяца", () => {
  beforeEach(() => {
    // Вид месяца — общая настройка, и «текущий период» считается по нему:
    // соседний тест мог оставить календарный.
    useDisplayStore.setState({ monthKind: "period" });
    vi.useFakeTimers();
    // 17 сентября: при начале месяца с 20-го идёт ещё августовский период.
    vi.setSystemTime(new Date(2026, 8, 17, 12));
  });
  afterEach(() => vi.useRealTimers());

  it("день из Дзен-мани пришёл после запуска — нетронутый «Сентябрь» становится «Августом»", () => {
    useFiltersStore.getState().resetToCurrentPeriod(1);
    expect(useFiltersStore.getState().monthYM).toBe("2026-09");
    useFiltersStore.getState().followStartDay(1, 20);
    expect(useFiltersStore.getState()).toMatchObject({ preset: "period", monthYM: "2026-08" });
    // Отрезок — тот, в котором лежит сегодняшний день.
    expect(periodRange("2026-08", 20)).toEqual({ from: "2026-08-20", to: "2026-09-19" });
    expect(currentPeriod(20)).toBe("2026-08");
  });

  it("и обратно: свой день 20, в Дзен-мани — 1-е", () => {
    useFiltersStore.getState().resetToCurrentPeriod(20);
    useFiltersStore.getState().followStartDay(20, 1);
    expect(useFiltersStore.getState().monthYM).toBe("2026-09");
  });

  it("пролистанный вручную месяц и другие периоды не трогаются", () => {
    useFiltersStore.getState().setMonth("2026-05");
    useFiltersStore.getState().followStartDay(1, 20);
    expect(useFiltersStore.getState().monthYM).toBe("2026-05");

    useFiltersStore.getState().resetToCurrentPeriod(1);
    useFiltersStore.getState().setPreset("12m");
    useFiltersStore.getState().followStartDay(1, 20);
    expect(useFiltersStore.getState()).toMatchObject({ preset: "12m", monthYM: "2026-09" });
  });
});

describe("вид месяца переживает перезагрузку", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 17, 12));
  });
  afterEach(() => {
    vi.useRealTimers();
    useDisplayStore.setState({ monthKind: "period" });
  });

  it("выбран календарный — при запуске встаёт календарный месяц, а не отчётный", () => {
    useDisplayStore.setState({ monthKind: "month" });
    useFiltersStore.getState().resetToCurrentPeriod(20);
    expect(useFiltersStore.getState()).toMatchObject({ preset: "month", monthYM: "2026-09" });
  });

  it("выбран отчётный — встаёт отчётный период по своему первому дню", () => {
    useDisplayStore.setState({ monthKind: "period" });
    useFiltersStore.getState().resetToCurrentPeriod(20);
    expect(useFiltersStore.getState()).toMatchObject({ preset: "period", monthYM: "2026-08" });
  });

  it("выбор месяца запоминается в настройках", () => {
    useFiltersStore.getState().setMonth("2026-05");
    expect(useDisplayStore.getState().monthKind).toBe("month");
    useFiltersStore.getState().setPeriodMonth("2026-05");
    expect(useDisplayStore.getState().monthKind).toBe("period");
  });
});
