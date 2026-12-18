import { expect, it } from "vitest";
import { noticeError, operationError, operationStatus, savedOperationsText, sentNotice, sentOperationsText } from "./noticeText";

it.each([
  ["edit", 1, "изменена 1 операция"],
  ["delete", 2, "удалены 2 операции"],
  ["restore", 5, "восстановлено 5 операций"],
  ["create", 11, "создано 11 операций"],
  ["delete", 21, "удалена 21 операция"],
] as const)("итог отправки %s, операций %i", (action, count, text) => {
  expect(sentOperationsText(action, count)).toBe(`В Дзен-мани ${text}.`);
});

it.each([
  [1, "Операция изменена"],
  [2, "Изменены 2 операции"],
  [5, "Изменено 5 операций"],
  [11, "Изменено 11 операций"],
  [21, "Изменена 21 операция"],
  [104, "Изменены 104 операции"],
  [112, "Изменено 112 операций"],
] as const)("локальное сохранение, операций %i", (count, text) => {
  expect(savedOperationsText(count)).toBe(text);
});

it("оставляет понятную причину ошибки, скрывает технические подробности", () => {
  const fallback = "Не удалось прочитать файл.";
  const detail = "В файле нет операций.";
  expect(noticeError(new Error(detail), fallback)).toBe(detail);
  for (const error of [null, new Error("Invalid file"), new Error("Ошибка\nstack"), new Error(detail.repeat(20))]) {
    expect(noticeError(error, fallback)).toBe(fallback);
  }
  expect(noticeError(Object.assign(new Error(), { name: "QuotaExceededError" }), fallback)).toContain("Не очищайте");
});

it("показывает подтверждение Дзен-мани и сокращает длинный перечень без обрыва фразы", () => {
  expect(sentNotice("Создано: 1, Уже отправлены: 5")).toBe("Дзен-мани · Создано: 1 · Уже в облаке: 5");
  expect(sentNotice("Изменения отправлены в Дзен-мани")).toBe("Изменения отправлены в Дзен-мани");
  expect(sentNotice("Обновлено строк бюджета: 23, ".repeat(5))).toContain("журнале синхронизаций");
});

it("показывает режим отправки, не обещая, что правка уже в облаке", () => {
  expect(operationStatus("off", 5)).toBe("Только на этом устройстве");
  expect(operationStatus("manual", 5)).toBe("В очереди на отправку");
  expect(operationStatus("on-sync", 5)).toBe("Отправка при синхронизации");
  expect(operationStatus("auto", 5)).toBe("Автоотправка после отсчёта");
  expect(operationStatus("auto", 0)).not.toContain("отсчёта");
  expect(operationError(new Error("IDB: failed"), "Ошибка сохранения")).toBe("Ошибка сохранения");
});
