import { describe, it, expect } from "vitest";
import { categoryMetaOutdated, mapZenmoneyDiff } from "./zenmoneyMap";
import type { ZenTag, ZenDiffResponse } from "./zenmoney";

function tag(over: Partial<ZenTag> & { id: string; title: string }): ZenTag {
  return {
    user: 1,
    changed: 0,
    parent: null,
    archive: false,
    showIncome: false,
    showOutcome: true,
    budgetIncome: false,
    budgetOutcome: false,
    required: null,
    icon: null,
    picture: null,
    color: null,
    ...over,
  } as ZenTag;
}

/** Colour the mapper assigns to a category, given a raw `tag.color` int. */
function colorOf(color: number | null): string | null {
  const diff = { tag: [tag({ id: "t", title: "Кат", color })] } as ZenDiffResponse;
  return mapZenmoneyDiff(diff).categoryMeta["Кат"]?.color ?? null;
}

describe("mapZenmoneyDiff — category colour decode", () => {
  // Regression: Zenmoney stores most colours as plain RGB with a ZERO alpha
  // byte (small positive int). We must decode the low 24 bits and ignore alpha
  // (like Zerro) — an earlier `alpha === 0 → null` check silently dropped the
  // real colour of ~78% of categories for such users.
  it("decodes plain RGB colours stored with a zero alpha byte", () => {
    expect(colorOf(4499017)).toBe("rgb(68, 166, 73)"); // #44a649
    expect(colorOf(2668278)).toBe("rgb(40, 182, 246)"); // #28b6f6
    expect(colorOf(1533116)).toBe("rgb(23, 100, 188)"); // #1764bc
    expect(colorOf(16777215)).toBe("rgb(255, 255, 255)"); // white, alpha 0
  });

  it("still decodes ARGB colours with full alpha (0xFF)", () => {
    expect(colorOf(4294967295)).toBe("rgb(255, 255, 255)"); // 0xFFFFFFFF
    expect(colorOf(4279723196)).toBe("rgb(23, 100, 188)"); // 0xFF1764BC — same RGB as 1533116
  });

  it("treats only a missing colour as 'no colour'", () => {
    expect(colorOf(null)).toBeNull();
  });
});

describe("mapZenmoneyDiff — архивные категории", () => {
  const metaOf = (tags: ZenTag[]) => mapZenmoneyDiff({ tag: tags } as ZenDiffResponse).categoryMeta;

  it("архивная сохраняет значок и цвет, но без признаков показа и обязательности", () => {
    const meta = metaOf([tag({ id: "a", title: "Старое", archive: true, icon: "2008_books", color: 4499017, required: false })]);
    expect(meta["Старое"]).toEqual({ icon: "2008_books", color: "rgb(68, 166, 73)", picture: null, archive: true });
  });

  it("архивная тёзка не меняет запись активной, даже если идёт раньше", () => {
    const meta = metaOf([
      tag({ id: "a", title: "Books", archive: true, icon: "3002_cars", color: 4499017, showIncome: true }),
      tag({ id: "b", title: "Books", icon: "2008_books" }),
    ]);
    expect(meta["Books"]).toEqual({
      icon: "2008_books", color: null, picture: null, showIncome: false, showOutcome: true, required: null,
    });
  });

  it("подкатегория без значка получает свою пустую запись, а не значок тёзки", () => {
    const meta = metaOf([
      tag({ id: "car", title: "Car", icon: "3002_cars" }),
      tag({ id: "travel", title: "Travel" }),
      tag({ id: "tcar", title: "Car", parent: "travel", archive: true }),
    ]);
    expect(meta["Travel / Car"]?.icon).toBeNull();
    expect(meta["Car"]?.icon).toBe("3002_cars");
  });

  it("архивная «Перевод» не перекрашивает ярлык переводов", () => {
    const meta = metaOf([tag({ id: "a", title: "Перевод", archive: true, icon: "3002_cars", color: 4499017 })]);
    expect(meta["Перевод"]).toEqual({ color: "#64748B", icon: null, picture: null });
  });

  it("справочник без архивных считается устаревшим, пересобранный нет", () => {
    const tags = [
      tag({ id: "a", title: "Еда" }),
      tag({ id: "b", title: "Старое", archive: true }),
      tag({ id: "c", title: "Сирота", archive: true, parent: "нет-такого" }),
    ];
    const old = { Еда: { color: null, icon: null, picture: null } };
    expect(categoryMetaOutdated(old, tags)).toBe(true);
    expect(categoryMetaOutdated(metaOf(tags), tags)).toBe(false);
  });
});

describe("mapZenmoneyDiff — вторые категории (#69)", () => {
  const tags = [
    tag({ id: "food", title: "Еда" }),
    tag({ id: "trip", title: "Путешествия" }),
    tag({ id: "italy", title: "Италия", parent: "trip" }),
    tag({ id: "vac", title: "Отпуск" }),
  ];
  const run = (tagIds: string[] | null, created: unknown = 0) => {
    const diff = {
      instrument: [{ id: 2, shortTitle: "RUB", rate: 1 }],
      user: [{ id: 1, currency: 2 }],
      account: [{ id: "a", title: "Карта", instrument: 2, type: "ccard", archive: false, inBalance: true }],
      tag: tags,
      transaction: [
        {
          id: "tx", date: "2026-09-01", created, deleted: false,
          outcome: 500, outcomeAccount: "a", outcomeInstrument: 2,
          income: 0, incomeAccount: "a", incomeInstrument: 2,
          tag: tagIds, payee: "", comment: "", merchant: null,
        },
      ],
    } as unknown as ZenDiffResponse;
    return mapZenmoneyDiff(diff).transactions[0];
  };

  it.each([1e15, "0", true, null, "invalid", {}])("повреждённое время %j не мешает загрузить операцию", created => {
    expect(run(["food"], created).createdAt).toBe("2026-09-01T00:00:00Z");
  });

  it("основная — первая, остальные попадают во вторые полными названиями", () => {
    const t = run(["food", "vac", "italy"]);
    expect(t.categoryFull).toBe("Еда");
    expect(t.extraCategories).toEqual(["Отпуск", "Путешествия / Италия"]);
  });

  it("у операции с одной категорией вторых нет вовсе", () => {
    expect(run(["food"]).extraCategories).toBeUndefined();
  });

  it("повтор основной и неизвестный тег отбрасываются", () => {
    expect(run(["food", "food", "ghost", "vac"]).extraCategories).toEqual(["Отпуск"]);
  });
});

describe("mapZenmoneyDiff — что считается долгом (как в Дзен-мани)", () => {
  const run = (toType: string, payee = "") => {
    const diff = {
      instrument: [{ id: 2, shortTitle: "RUB", rate: 1 }],
      user: [{ id: 1, currency: 2 }],
      account: [
        { id: "a", title: "Карта", instrument: 2, type: "ccard", archive: false, inBalance: true },
        { id: "b", title: "Второй", instrument: 2, type: toType, archive: false, inBalance: true },
      ],
      tag: [],
      transaction: [
        {
          id: "tx", date: "2026-09-01", created: 0, deleted: false,
          outcome: 500, outcomeAccount: "a", outcomeInstrument: 2,
          income: 500, incomeAccount: "b", incomeInstrument: 2,
          tag: null, payee, comment: "", merchant: null,
        },
      ],
    } as unknown as ZenDiffResponse;
    return mapZenmoneyDiff(diff).transactions[0];
  };

  it("операция со счётом «Долги» — «Долг»", () => {
    expect(run("debt", "Иван").categoryFull).toBe("Долг");
  });

  it("платёж по кредиту — «Перевод», а не долг", () => {
    expect(run("loan").categoryFull).toBe("Перевод");
  });

  it("перевод на вклад — тоже «Перевод»", () => {
    expect(run("deposit").categoryFull).toBe("Перевод");
  });
});

describe("mapZenmoneyDiff — возврат дохода", () => {
  const run = (showIncome: boolean, showOutcome: boolean) => {
    const diff = {
      instrument: [{ id: 2, shortTitle: "RUB", rate: 1 }],
      user: [{ id: 1, currency: 2 }],
      account: [{ id: "a", title: "Карта", instrument: 2, type: "ccard", archive: false, inBalance: true }],
      tag: [tag({ id: "nina", title: "Нина", showIncome, showOutcome })],
      transaction: [
        {
          id: "tx", date: "2026-10-01", created: 0, deleted: false,
          outcome: 2150, outcomeAccount: "a", outcomeInstrument: 2,
          income: 0, incomeAccount: "a", incomeInstrument: 2,
          tag: ["nina"], payee: "", comment: "", merchant: null,
        },
      ],
    } as unknown as ZenDiffResponse;
    return mapZenmoneyDiff(diff).transactions[0];
  };

  it("трата в категории «только доход» — тратой, но с пометкой возврата дохода", () => {
    const t = run(true, false);
    expect(t.kind).toBe("expense");
    expect(t.incomeRefund).toBe(true);
  });

  it("в обычной или двойной категории пометки нет", () => {
    expect(run(false, true).incomeRefund).toBeUndefined();
    expect(run(true, true).incomeRefund).toBeUndefined();
  });
});
