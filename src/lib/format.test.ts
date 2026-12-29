import { describe, it, expect } from "vitest";
import {
  amountInBase,
  stripAmountMarks,
  axisFractionDigits,
  niceStep,
  currencySymbol,
  displayPayee,
  formatDate,
  formatMoney,
  formatFixed,
  formatNum,
  formatPct,
  payeeSearchText,
  secondaryPayee,
  truncateWords,
} from "./format";

it("не показывает минус у округлённого нуля", () => {
  expect(stripAmountMarks(formatMoney(-0.25, "RUB", { decimals: 0 }))).toBe("0 ₽");
  expect(stripAmountMarks(formatMoney(-0.25, "RUB", { decimals: 2 }))).toBe("−0,25 ₽");
  expect(stripAmountMarks(formatMoney(0.25, "RUB", { signed: true, decimals: 0 }))).toBe("0 ₽");
  expect(stripAmountMarks(formatMoney(0.50, "RUB", { signed: true, decimals: 0 }))).toBe("+1 ₽");
  expect(stripAmountMarks(formatMoney(-0.50, "RUB", { decimals: 0 }))).toBe("−1 ₽");
});

describe("formatDate", () => {
  it("сохраняет календарный день и формат года в табличных датах", () => {
    expect(formatDate("2027-01-01", "full")).toBe("01.01.2027");
    expect(formatDate("2027-01-01", "short")).toBe("01.01.27");
  });

  it("показывает дату отметки времени по местному часовому поясу", () => {
    const instant = "2027-01-01T00:00:00Z";
    expect(formatDate(instant, "full")).toBe(new Date(instant).toLocaleDateString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }));
  });
});

describe("payeeSearchText", () => {
  it("includes both the dictionary name and the raw bank text when they differ", () => {
    expect(payeeSearchText({ brand: "STOLICHKI", payee: "APTEKA 4423 MSK" })).toBe(
      "STOLICHKI APTEKA 4423 MSK"
    );
  });

  it("does not duplicate the name when both sides are the same", () => {
    expect(payeeSearchText({ brand: "Ozon", payee: "Ozon" })).toBe("Ozon");
  });

  it("treats a case-only difference as the same name", () => {
    expect(payeeSearchText({ brand: "TASTY COFFEE", payee: "Tasty Coffee" })).toBe(
      "TASTY COFFEE"
    );
  });

  it("falls back to the raw text with no counterparty attached (CSV mode)", () => {
    expect(payeeSearchText({ brand: null, payee: "СБП перевод" })).toBe("СБП перевод");
    expect(payeeSearchText({ payee: "СБП перевод" })).toBe("СБП перевод");
  });

  it("falls back to the counterparty when the bank line is empty", () => {
    expect(payeeSearchText({ brand: "Ozon", payee: "" })).toBe("Ozon");
  });

  it("is empty when there is nothing to search", () => {
    expect(payeeSearchText({ brand: null, payee: "" })).toBe("");
  });

  it("covers whatever the row displays — so a search for it always hits", () => {
    const rows = [
      { brand: "STOLICHKI", payee: "APTEKA 4423 MSK" },
      { brand: null, payee: "СБП перевод" },
      { brand: "Ozon", payee: "" },
    ];
    for (const t of rows) {
      expect(payeeSearchText(t)).toContain(displayPayee(t));
    }
  });

  it("also covers the secondary line shown under the name", () => {
    const t = { brand: "STOLICHKI", payee: "APTEKA 4423 MSK" };
    expect(payeeSearchText(t)).toContain(secondaryPayee(t)!);
  });
});

describe("secondaryPayee — вторая строка только когда она что-то добавляет", () => {
  const tx = (payee: string, brand: string | null) =>
    ({ payee, brand }) as Parameters<typeof secondaryPayee>[0];

  it("прячет написание, отличающееся только регистром", () => {
    expect(secondaryPayee(tx("Aliexpress", "AliExpress"))).toBeNull();
  });

  it("прячет отличие в пробелах", () => {
    expect(secondaryPayee(tx("Пятёрочка  ", "Пятёрочка"))).toBeNull();
  });

  it("показывает по-настоящему другой текст от банка", () => {
    expect(secondaryPayee(tx("Сергей Г.", "AliExpress"))).toBe("Сергей Г.");
  });

  it("без контрагента второй строки нет вовсе", () => {
    expect(secondaryPayee(tx("SPAR 317", null))).toBeNull();
  });
});

describe("secondaryPayee — источник второй строки", () => {
  const tx = {
    payee: "Aliexpress",
    brand: "AliExpress",
    payeeRaw: "Сергей Г.",
  } as Parameters<typeof secondaryPayee>[0];

  it("по умолчанию берёт свободный текст получателя", () => {
    expect(secondaryPayee(tx)).toBeNull(); // совпадает с контрагентом
    expect(secondaryPayee({ ...tx, payee: "SPAR 317", brand: "SPAR" })).toBe("SPAR 317");
  });

  it("в режиме выписки берёт текст банка", () => {
    expect(secondaryPayee(tx, "statement")).toBe("Сергей Г.");
  });

  it("в режиме выписки молчит, когда банк написал то же самое", () => {
    expect(
      secondaryPayee({ payee: "x", brand: "SPAR", payeeRaw: "spar" }, "statement")
    ).toBeNull();
  });

  it("без выписки в режиме выписки второй строки нет", () => {
    expect(
      secondaryPayee({ payee: "Aliexpress", brand: "AliExpress", payeeRaw: null }, "statement")
    ).toBeNull();
  });
});

describe("currencySymbol — подписи без суммы (#57)", () => {
  it("знает ходовые валюты", () => {
    expect(currencySymbol("RUB")).toBe("₽");
    expect(currencySymbol("USD")).toBe("$");
    expect(currencySymbol("EUR")).toBe("€");
  });

  it("для незнакомой валюты показывает её код, а не рубль", () => {
    expect(currencySymbol("XYZ")).toBe("XYZ");
  });
});

describe("formatNum — округление по модулю", () => {
  it("убирает отрицательный ноль и сохраняет метки скрытия суммы на оси", () => {
    expect(formatNum(-0.00125, { fractionDigits: 2 })).toBe("0");
    expect(formatNum(-0.005, { fractionDigits: 2 })).toBe("-0,01");
    const tick = formatNum(-0.01, { compact: true });
    expect(tick).toBe(formatNum(0.01, { compact: true }));
    expect(tick).not.toBe("0");
    expect(stripAmountMarks(tick)).toBe("0");
    expect(formatNum(0, { compact: true })).toBe("0");
  });

  it("копейки отбрасываются одинаково у плюса и у минуса", () => {
    // Сравнение самого значения давало «20 010» и «−20 010,09» в одной колонке.
    expect(formatNum(20010.09).replace(/\u00A0/g, " ")).toBe("20 010");
    expect(formatNum(-20010.09).replace(/\u00A0/g, " ")).toBe("-20 010");
  });

  it("мелкие суммы копейки сохраняют — тоже с обеих сторон нуля", () => {
    expect(formatNum(12.34)).toBe("12,34");
    expect(formatNum(-12.34)).toBe("-12,34");
  });

  it("граница ровно в тысяче", () => {
    expect(formatNum(999.99)).toBe("999,99");
    expect(formatNum(-999.99)).toBe("-999,99");
    expect(formatNum(1000.5).replace(/\u00A0/g, " ")).toBe("1 001");
    expect(formatNum(-1000.5).replace(/\u00A0/g, " ")).toBe("-1 001");
  });
});

describe("formatPct", () => {
  it("доля точно на границе округления не теряет половину процента", () => {
    expect(formatPct(29 / 200, 0)).toBe("15%");
    expect(formatPct(-29 / 200, 0)).toBe("−15%");
    expect(formatPct(0.14499, 0)).toBe("14%");
  });


  it("дробная часть отделяется запятой, как и все числа в интерфейсе", () => {
    // `toFixed` ставил точку, и рядом с «18 000 ₽» появлялось «18.0%».
    expect(formatPct(0.18)).toBe("18,0%");
    expect(formatPct(-0.055)).toBe("−5,5%");
  });

  it("округление до нуля не оставляет минус перед нулём", () => {
    // «−0,0%» читается как ошибка, а не как «почти не изменилось».
    expect(formatPct(-0.0004)).toBe("0,0%");
  });

  it("разрядность задаётся вызывающим", () => {
    expect(formatPct(0.18, 0)).toBe("18%");
    expect(formatPct(0.1836, 2)).toBe("18,36%");
  });

  it("не-число даёт прочерк, а не «NaN%»", () => {
    expect(formatPct(Number.NaN)).toBe("—");
    expect(formatPct(Infinity)).toBe("—");
  });
});

describe("axisFractionDigits", () => {
  it("ось от нуля обходится одним знаком", () => {
    // «0 · 950 тыс. · 1,9 млн · 2,9 млн · 3,8 млн» — деления и так различимы.
    expect(axisFractionDigits(0, 3_800_000)).toBe(1);
  });

  it("узкий размах требует больше знаков, иначе все деления «3,8 млн»", () => {
    // Ровно тот случай, ради которого функция и появилась: баланс 3,79–3,82 млн
    // за месяц. С одним знаком вся ось читается как одно и то же число.
    expect(axisFractionDigits(3_790_000, 3_820_000)).toBeGreaterThanOrEqual(3);
  });

  it("знаков не больше четырёх — дальше подпись не прочитать", () => {
    expect(axisFractionDigits(3_800_000, 3_800_001)).toBe(4);
  });

  it("плоская линия не роняет расчёт", () => {
    expect(axisFractionDigits(1000, 1000)).toBe(1);
    expect(axisFractionDigits(0, 0)).toBe(1);
  });

  it("тысячи считаются от своей единицы, а не от миллионов", () => {
    expect(axisFractionDigits(0, 8000)).toBe(1);
    expect(axisFractionDigits(7900, 8000)).toBeGreaterThanOrEqual(2);
  });
});

describe("niceStep — деления оси, которые мы считаем сами", () => {
  it("шаг круглый: 1, 2 или 5 на своём порядке", () => {
    expect(niceStep(900_000)).toBe(1_000_000);
    expect(niceStep(1_100_000)).toBe(2_000_000);
    expect(niceStep(3_000_000)).toBe(5_000_000);
    expect(niceStep(120)).toBe(200);
    expect(niceStep(1)).toBe(1);
  });

  it("на пустых и бессмысленных значениях не ломается", () => {
    expect(niceStep(0)).toBe(1);
    expect(niceStep(-5)).toBe(1);
    expect(niceStep(Number.NaN)).toBe(1);
  });

  it("сетка накрывает пик и не оставляет лишнего деления", () => {
    // Ровно то, ради чего шаг и считается: верх оси — ближайшее деление НАД
    // пиком, а не «ещё одно сверху для красоты».
    const peak = 3_626_504;
    const step = niceStep(peak / 4);
    const top = Math.ceil(peak / step) * step;
    expect(step).toBe(1_000_000);
    expect(top).toBe(4_000_000);
    expect(top - step).toBeLessThan(peak);
  });
});

describe("truncateWords", () => {
  it("короткий текст не трогает", () => {
    expect(truncateWords("Билеты Пхукет", 64)).toBe("Билеты Пхукет");
  });

  it("режет по слову и ставит многоточие", () => {
    const long =
      "Телевизор HiSense 65U8NQ плюс тестирование на битые пиксели и доставка до квартиры";
    const out = truncateWords(long, 40);
    expect(out.length).toBeLessThanOrEqual(41);
    expect(out.endsWith("…")).toBe(true);
    // Слово посередине не разорвано.
    expect(long.startsWith(out.slice(0, -1))).toBe(true);
    expect(out.slice(0, -1).endsWith(" ")).toBe(false);
  });

  it("одно длинное слово режет как есть — иначе остался бы огрызок", () => {
    const out = truncateWords("A" + "б".repeat(80), 20);
    expect(out).toHaveLength(21);
    expect(out.endsWith("…")).toBe(true);
  });

  it("схлопывает переводы строк и пробелы", () => {
    expect(truncateWords("  два\n\nслова  ", 64)).toBe("два слова");
  });

  it("пустое и отсутствующее — пустая строка", () => {
    expect(truncateWords("", 10)).toBe("");
    expect(truncateWords(null, 10)).toBe("");
    expect(truncateWords(undefined, 10)).toBe("");
  });
});

describe("formatFixed", () => {
  it("ставит русскую запятую и держит число знаков", () => {
    expect(formatFixed(2.5)).toBe("2,5");
    expect(formatFixed(2)).toBe("2,0");
    expect(formatFixed(1.234, 2)).toBe("1,23");
  });

  it("группирует тысячи, как остальные числа", () => {
    expect(formatFixed(12345.6).replace(/\s/g, " ")).toBe("12 345,6");
  });
});

describe("amountInBase — сумма в базовой валюте под суммой операции", () => {
  const op = {
    kind: "expense" as const,
    amount: 100,
    amountBase: 9_240,
    currency: "USD",
    incomeAmount: 0,
    incomeCurrency: "USD",
  };
  const text = (v: string | null) => (v === null ? v : stripAmountMarks(v).replace(/\s/g, " "));

  it("показывает базовую у операции в другой валюте", () => {
    expect(text(amountInBase(op, "RUB"))).toBe("9 240 ₽");
  });

  it("у операции в базовой валюте подписи нет", () => {
    expect(amountInBase({ ...op, currency: "RUB" }, "RUB")).toBeNull();
  });

  it("нет курса — пересчёт дал ту же цифру, подписи нет", () => {
    expect(amountInBase({ ...op, amountBase: 100 }, "RUB")).toBeNull();
  });

  it("у перевода, где базовая уже показана как полученная, не повторяем", () => {
    expect(
      amountInBase({ ...op, kind: "transfer", incomeAmount: 9_000, incomeCurrency: "RUB" }, "RUB")
    ).toBeNull();
  });

  it("перевод между двумя чужими валютами — подпись есть", () => {
    expect(
      text(amountInBase({ ...op, kind: "transfer", incomeAmount: 90, incomeCurrency: "EUR" }, "RUB"))
    ).toBe("9 240 ₽");
  });

  it("минус не теряет смысл: сумма без знака, знак стоит у основной", () => {
    expect(text(amountInBase({ ...op, amount: -100, amountBase: -9_240 }, "RUB"))).toBe("9 240 ₽");
  });
});
