import { describe, expect, it } from "vitest";
import { applyCounterpartyExclusions, findCounterpartyMatches, parseCounterpartyPairs, pendingNames, suggestPayees, transferMatcher } from "./counterpartyMatches";

it("повторный выбор нового контрагента сохраняет написание первого названия", () => {
  const names = pendingNames([
    {title:"Маяк", id:"existing"}, {title:"Кафе", ambiguous:true}, {title:" "},
    {title:"Ёж и кот"}, {title:" ЕЖ  И КОТ "},
  ]);
  expect([...names]).toEqual([["еж и кот", "Ёж и кот"]]);
});

function rows(...titles: string[]) {
  return titles.map((title, i) => ({ id: String(i), title, count: i + 1, txIds: [] as string[] }));
}

describe("предложения по объединению контрагентов", () => {
  it("отделяет одинаковые от похожих и предлагает оставить самую частую запись", () => {
    const data = rows("Мой  магазин", " МОЙ магазин ", "ООО Мой магазин", "  ", "");
    const {exact, similar} = findCounterpartyMatches(data);
    expect(exact.map(g => g.rows)).toEqual([[data[1], data[0]]]);
    expect(similar.map(g => g.rows)).toEqual([[data[2], data[1], data[0]]]);
    expect(exact[0].total).toBe(3);
    expect(similar[0].total).toBe(6);
    expect(findCounterpartyMatches([...data].reverse())).toEqual({exact, similar});
  });

  it.each([
    ["Пятёрочка", "PYATEROCHKA 123 MOSCOW RUS"],
    ["Яндекс Такси", "YANDEX*TAXI"],
    ["Пятёрочка", "Пятерочка №456"],
    ["Ozon.ru", "ОЗОН"],
    ["ВкусВилл", "ООО «Вкус-Вилл»"],
    ["Перекрёсток", "Перекрёстк"],
    ["Кофемания", "Кофемнаия"],
    ["WILDBERRIES", "Wildberrles"],
  ])("узнаёт варианты %s и %s только как подсказку", (a, b) => {
    const result = findCounterpartyMatches(rows(a, b));
    expect(result.exact).toHaveLength(0);
    expect(result.similar).toHaveLength(1);
  });

  it("отсеивает общие названия, короткие слова, разные услуги и цифры", () => {
    const result = findCounterpartyMatches(rows("Яндекс Еда", "Яндекс Такси", "Кафе 1", "Кафе 2",
      "Магазин 123", "Магазин 124", "ИП А", "ИП Б", "ООО", "123", "124", "АЗС", "Азс 123", "5 Озёр", "7 Озёр"));
    expect(result).toEqual({exact: [], similar: []});
  });

  it("не объединяет по цепочке опечаток", () => {
    const data = rows("abcdefzz", "abcdefgz", "abcdefgh");
    expect(findCounterpartyMatches(data).similar.map(g => g.rows)).toEqual([[data[2], data[1]]]);
  });

  it("сопоставляет полные названия банка отдельно от магазинов и сервисов", () => {
    const data = rows("Т-Банк", "Тинькофф", "Авито", "Tinkoff Bank", "Тинькофф Страхование", "Т-Банк Бизнес");
    const {exact, similar} = findCounterpartyMatches(data);
    expect(exact).toEqual([]);
    expect(similar.map(g => g.rows)).toEqual([[data[3], data[1], data[0]]]);
    expect(similar[0].reason).toMatch(/банка/);
  });

  it("сохраняет транслитерацию магазина и не смешивает людей с разными инициалами", () => {
    const data = rows("МИР ТК", "MIR TK", "MIRTK", "Алексей К.", "Алексей В.", "Алексей К.", "Магнит", "Анна А.");
    const {exact, similar} = findCounterpartyMatches(data);
    expect(exact.map(g => g.rows)).toEqual([[data[5], data[3]]]);
    expect(similar.map(g => g.rows)).toEqual([[data[2], data[1], data[0]]]);
  });
});

it("поиск цели учитывает раскладку, транслитерацию и сохраняет номер магазина", () => {
  expect(transferMatcher("Пятёрочка")("PYATEROCHKA 42")).toBe(true);
  expect(transferMatcher("pyaterochka 123")("Пятерочка № 123")).toBe(true);
  expect(transferMatcher("pyaterochka 123")("Пятерочка № 124")).toBe(false);
  expect(transferMatcher("ghbdtn")("Привет")).toBe(true);
});

describe("имена и инициалы", () => {
  it("предлагает пару с точкой и без неё, сохраняя различия между инициалами", () => {
    const data = rows("Татьяна Б.", "Татьяна Б", "Татьяна З.", "Татьяна Т", "Татьяна М.", "Татьяна П.", "Татьяна", "Татяна Б.");
    const { exact, similar } = findCounterpartyMatches(data);
    expect(exact).toHaveLength(0);
    expect(similar.map(g => g.rows)).toEqual([[data[1], data[0]]]);
    expect(similar[0].reason).toMatch(/имя и инициалы/);
  });

  it("соблюдает все инициалы, пробелы, регистр и составные имена", () => {
    const data = rows("Анна-Мария П.С.", "анна-мария  п с", "Анна-Мария П. В.", "Анна-Мария П", "Анна-Мария П.");
    const { similar } = findCounterpartyMatches(data);
    expect(similar.map(g => g.rows)).toEqual([[data[4], data[3]], [data[1], data[0]]]);
  });

  it("точные дубли остаются отдельной группой, точка не даёт права на массовое объединение", () => {
    const data = rows("Иван В", "иван  в", "Иван В.", "Иван З.");
    const result = findCounterpartyMatches(data);
    expect(result.exact.map(g => g.rows)).toEqual([[data[1], data[0]]]);
    expect(result.similar.map(g => g.rows)).toEqual([[data[2], data[1], data[0]]]);
  });
});

describe("подсказки по операциям", () => {
  function suggest(notes: string[], statements: string[] = [], titles = ["ИП Лесной", "Дом кофе", "Фиалка"]) {
    const data = rows(...titles);
    data[0].txIds = notes.map((_, i) => "tx-" + i);
    data[0].count = notes.length;
    const txs = new Map(notes.map((comment, i) => [data[0].txIds[i], {comment, payeeRaw: statements[i]}]));
    return findCounterpartyMatches(data, txs);
  }

  it("распознаёт название внутри комментариев без раскрытия их текста", () => {
    const { similar, exact } = suggest(["Завтрак в «Дом кофе»", "Дом кофе — обед", "Обед"]);
    expect(exact).toEqual([]);
    expect(similar.map(g => g.rows.map(r => r.title))).toEqual([["Дом кофе", "ИП Лесной"]]);
    expect(similar[0].reason).toContain("2 из 3");
    expect(similar[0].reason).not.toContain("Завтрак");
  });

  it("учитывает выписку в дополнение к комментарию из другой операции", () => {
    const { similar } = suggest(["Дом кофе", ""], ["", "DOM KOFE 123"]);
    expect(similar).toHaveLength(1);
    expect(similar[0].reason).toContain("выписке");
  });

  it("одного упоминания, повтора в одной операции или только выписки недостаточно", () => {
    expect(suggest(["Дом кофе Дом кофе"], ["Дом кофе"]).similar).toEqual([]);
    expect(suggest(["", ""], ["Дом кофе", "Дом кофе"]).similar).toEqual([]);
    expect(suggest(["Дом кофе", "Дом кофе", "", "", ""]).similar).toEqual([]);
    expect(suggest(["Дом кофейни", "Дом кофейни"]).similar).toEqual([]);
  });

  it("исключает неоднозначные упоминания и общие слова", () => {
    expect(suggest(["Дом кофе и Фиалка", "Дом кофе и Фиалка"]).similar).toEqual([]);
    expect(suggest(["Дом кофе", "Дом кофе", "Фиалка", "Фиалка"]).similar).toEqual([]);
    expect(suggest(["Магазин", "Магазин"], [], ["Покупки у дома", "Магазин"]).similar).toEqual([]);
  });

  it("текст операций не связывает людей с разными инициалами или человека с магазином", () => {
    expect(suggest(["Анна Д.", "Анна Д."], ["Анна Д.", "Анна Д."], ["Анна А.", "Анна Д."]).similar).toEqual([]);
    expect(suggest(["Магнит", "Магнит"], [], ["Анна А.", "Магнит"]).similar).toEqual([]);
    expect(suggest(["Анна А.", "Анна А."], [], ["Магнит", "Анна А."]).similar).toEqual([]);
  });
});

describe("разные контрагенты", () => {
  it("исключает пару по идентификаторам независимо от названия, порядка и источника подсказки", () => {
    const pairs = parseCounterpartyPairs([["1", "0"], ["0", "1"], ["2", "2"], 3, null, ["3"], ["", "2"]]);
    expect(pairs).toEqual([["0", "1"]]);
    for (const data of [rows("Алина К.", "Алина К"), rows("Кофейня", "Кофейня"), rows("ИП Лесной", "Дом кофе")]) {
      data[0].txIds = ["x", "y"];
      const evidence = new Map(["x", "y"].map(id => [id, {comment: "Обед в Дом кофе"}]));
      const found = findCounterpartyMatches([...data].reverse(), evidence);
      expect(found.exact.length + found.similar.length).toBe(1);
      const result = applyCounterpartyExclusions(found, data, pairs);
      expect(result.exact).toEqual([]);
      expect(result.similar).toEqual([]);
      expect(result.excluded.map(g => g.rows)).toEqual([data]);
      expect(applyCounterpartyExclusions(found, data, [])).toEqual({...found, excluded: []});
    }
  });

  it("не скрывает одноимённые записи с другими идентификаторами и не показывает удалённые", () => {
    const data = rows("Маяк", "Маяк", "Маяк").slice(1);
    const found = findCounterpartyMatches(data);
    expect(applyCounterpartyExclusions(found, data, [["0", "1"]])).toEqual({...found, excluded: []});
  });

  it("исключение в одинаковых и похожих сразу не даёт повторных групп", () => {
    const data = rows("Самокат", "Самокат", "SAMOKAT");
    const result = applyCounterpartyExclusions(findCounterpartyMatches(data), data, [["0", "1"]]);
    expect(result.exact).toHaveLength(0);
    expect(result.similar.map(g => g.rows)).toEqual([[data[2], data[1]], [data[2], data[0]]]);
  });

  it("не дублирует оставшуюся одинаковую пару во вкладке похожих", () => {
    const data = rows("Маяк", "Маяк", "MAYAK");
    const result = applyCounterpartyExclusions(findCounterpartyMatches(data), data, [["0", "2"], ["1", "2"]]);
    expect(result.exact).toHaveLength(1);
    expect(result.similar).toHaveLength(0);
  });

  it("сохраняет все разрешённые пары для всех 1024 вариантов исключений в группе из пяти", () => {
    const data = rows("Маяк", "Маяк", "Маяк", "Маяк", "Маяк");
    const found = findCounterpartyMatches(data);
    const pairs = data.flatMap((a, i) => data.slice(i + 1).map(b => [a.id, b.id] as [string, string]));
    for (let mask = 1; mask < 1 << pairs.length; mask++) {
      const blocked = pairs.filter((_, i) => mask & (1 << i));
      const result = applyCounterpartyExclusions(found, data, blocked);
      expect(result.exact).toHaveLength(0);
      const shown = pairs.filter(([a, b]) => result.similar.some(g =>
        g.rows.some(r => r.id === a) && g.rows.some(r => r.id === b)));
      expect(shown).toEqual(pairs.filter(p => !blocked.includes(p)));
    }
  });
});

describe("надёжность подсказок", () => {
  it("категория уточняет оценку, но сама по себе не связывает контрагентов", () => {
    const data = rows("Кофемания", "Кофемнаия", "Булочная");
    expect(findCounterpartyMatches(data).similar[0].confidence).toBe("low");
    const {similar} = findCounterpartyMatches(data.map(r => ({...r, category: "Кафе"})));
    expect(similar).toHaveLength(1);
    expect(similar[0]).toMatchObject({confidence: "medium", support: "Общая категория «Кафе»"});
    expect(similar[0].rows).toHaveLength(2);
    const different = rows("Маяк","MAYAK").map(r => ({...r, category: r.id}));
    expect(findCounterpartyMatches(different).similar[0].confidence).toBe("medium");
  });
  const payees = (...titles: string[]) => titles.map(title => ({title, txIds:["a","b","c"]}));
  const evidence = (comment: string, payeeRaw = "") => ({comment, payeeRaw});
  it("различает инициалы, учитывает префикс оплаты и номер магазина", () => {
    const matches = suggestPayees(rows("Татьяна Б.", "Ozon", "Пятёрочка"),
      payees("Татьяна Б","Татьяна М.","YM*OZON","PYATEROCHKA 1543","пятёрочка"),new Map());
    expect([...matches.values()].map(v => v.id)).toEqual(["0","1","2","2"]);
    expect(matches.get("пятёрочка")?.reason).toBe("Совпадает название");
  });
  it("не выбирает между тёзками или похожими названиями", () => {
    expect(suggestPayees(rows("Маяк","МАЯК","Ozon","Озон"),payees("Маяк","YM*OZON"),new Map()).size).toBe(0);
  });
  it("подсказка по комментариям требует повторения и не перевешивает конфликт с названием", () => {
    const txs = new Map([["a",evidence("Заказ в Озон")], ["b",evidence("Озон, книги")]]);
    const data = rows("Озон","Маяк");
    const test = () => suggestPayees(data,payees("Покупка","Маяк","Иван Б."),txs);
    expect([...test().values()]).toEqual([{id:"0",title:"Озон",reason:"Повторяется в комментариях"}]);
    txs.delete("b");
    expect(test().get("Покупка")).toBeUndefined();
  });
  it("сверяет историю по разным операциям и исключает общих получателей", () => {
    const data = rows("Озон","Маяк");
    const statement = "Сервис платежей";
    const txs = new Map(["1","2","3"].map(id => [id, {...evidence("",statement), payee:statement}]));
    const test = () => suggestPayees(data,payees(statement),txs).get(statement);
    data[0].txIds.push("1");
    expect(test()).toBeUndefined();
    data[0].txIds.push("2");
    expect(test()?.id).toBe("0");
    data[1].txIds.push("3");
    expect(test()).toBeUndefined();
  });
});
