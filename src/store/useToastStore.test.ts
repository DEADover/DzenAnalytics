import { afterEach, expect, it, vi } from "vitest";
import * as db from "../lib/db";
import { pushHoldLeft, releasePush } from "../lib/pushHold";
import { undoTimeLabel } from "../lib/undoTimer";
import { useDisplayStore } from "./useDisplayStore";
import { toast, useToastStore, waitForUndoWindow } from "./useToastStore";

const current = () => useToastStore.getState().toast;
afterEach(() => {
  vi.restoreAllMocks();
  releasePush();
  useToastStore.setState(useToastStore.getInitialState());
  useDisplayStore.setState(useDisplayStore.getInitialState());
});

it.each([undefined, null, -1, 11, 1.5, "0", NaN])("при неверном значении %s даёт 5 секунд", async value => {
  vi.spyOn(db,"loadJSON").mockResolvedValue({undoSeconds:value});
  await useDisplayStore.getState().hydrate();
  toast("Изменено", {undo: vi.fn()});
  expect(current()?.duration).toBe(5000);
});

it.each([1, 2, 5, 10])("фиксирует %i секунд при показе и удерживает отправку до закрытия", async seconds => {
  vi.spyOn(db,"updateJSON").mockResolvedValue(undefined);
  await useDisplayStore.getState().setUndoSeconds(seconds);
  const result = waitForUndoWindow("Перенос");
  expect(current()?.duration).toBe(seconds * 1000);
  expect(pushHoldLeft()).toBeGreaterThan(0);
  useDisplayStore.setState({undoSeconds:0});
  expect(current()?.duration).toBe(seconds * 1000);
  useToastStore.getState().dismiss();
  expect(await result).toBe(true);
  expect(pushHoldLeft()).toBe(0);
});

it("при нуле не задерживает запись и оставляет обычное уведомление без отмены", async () => {
  vi.spyOn(db,"loadJSON").mockResolvedValue({undoSeconds:0});
  await useDisplayStore.getState().hydrate();
  expect(await waitForUndoWindow("Перенос")).toBe(true);
  expect(current()).toBeNull();
  const undo = vi.fn();
  toast("Операции изменены", {undo});
  expect(current()?.undo).toBeUndefined();
  expect(current()?.duration).toBeGreaterThan(0);
  expect(pushHoldLeft()).toBe(0);
  await useToastStore.getState().runUndo();
  expect(undo).not.toHaveBeenCalled();
});

it("отмена не даёт выполнить отложенную запись, время остальных уведомлений не меняется", async () => {
  useDisplayStore.setState({undoSeconds:10});
  const pending = waitForUndoWindow("Привязка");
  await useToastStore.getState().runUndo();
  expect(await pending).toBe(false);
  expect(pushHoldLeft()).toBe(0);
  toast("Готово", {duration:1234});
  expect(current()?.duration).toBe(1234);
  expect([0,1,3,10].map(undoTimeLabel)).toEqual(["Выключен","1 секунда","3 секунды","10 секунд"]);
});

it("ошибка в очереди не теряется за сообщением об успехе", () => {
  toast("Удалено", { undo: vi.fn() });
  const first = current()!;
  toast("Не удалось сохранить", { tone: "err" });
  toast("Данные обновлены", { tone: "ok" });
  expect(current()).toBe(first);
  useToastStore.getState().dismiss(first.id);
  expect(current()?.text).toBe("Не удалось сохранить");
  useToastStore.getState().dismiss(first.id);
  expect(current()?.tone).toBe("err");
});

it("при сбое отмены показывает ошибку вместо подтверждения и отпускает отправку", async () => {
  toast("Удалено", { undo: async () => { throw new Error("storage"); } });
  await useToastStore.getState().runUndo();
  expect(current()?.text).toContain("Не удалось отменить");
  expect(current()?.tone).toBe("err");
  expect(pushHoldLeft()).toBe(0);
});

it("завершение отмены не снимает защиту и кнопку у следующей правки", async () => {
  let finish!: () => void;
  const undo = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  toast("Первая", { undo });
  const pending = useToastStore.getState().runUndo();
  await useToastStore.getState().runUndo();
  const second = vi.fn();
  toast("Вторая", { undo: second });
  finish();
  await pending;
  expect(undo).toHaveBeenCalledOnce();
  expect(current()?.text).toBe("Вторая");
  expect(pushHoldLeft()).toBeGreaterThan(0);
  await useToastStore.getState().runUndo();
  expect(second).toHaveBeenCalledOnce();
  expect(pushHoldLeft()).toBe(0);
});

it("отправка ждёт и при наведении дольше минуты", () => {
  const start = Date.now();
  toast("Сохранено", { undo: vi.fn() });
  vi.spyOn(Date, "now").mockReturnValue(start + 65_000);
  expect(pushHoldLeft()).toBeGreaterThan(0);
  useToastStore.getState().dismiss();
  expect(pushHoldLeft()).toBe(0);
});

it("срок показа зависит от типа уведомления и длины пояснения", () => {
  toast("Готово");
  expect(current()?.duration).toBe(2500);
  toast("Этих контрагентов больше не предложим объединить. Снять отметку можно в «Исключениях».");
  expect(current()?.duration).toBe(5000);
  toast("Сохранено", { tone: "ok" });
  expect(current()?.duration).toBe(5000);
  toast("Ошибка", { tone: "err" });
  expect(current()?.duration).toBe(8000);
});

it("после отмены правок сообщает об их восстановлении, в том числе по сочетанию клавиш", async () => {
  const restore = vi.fn();
  toast("Отменены 2 изменения", {undo:restore, restoreMessage:"Правки восстановлены"});
  await useToastStore.getState().runUndo();
  expect(restore).toHaveBeenCalledOnce();
  expect(current()?.text).toBe("Правки восстановлены");
});

it("сбой восстановления не маскируется сообщением об отмене", async () => {
  toast("Импорт отменён", {undo: async () => { throw new Error("quota"); }, restoreMessage:"Импорт восстановлен"});
  await useToastStore.getState().runUndo();
  expect(current()?.text).toContain("Не удалось восстановить");
  expect(current()?.tone).toBe("err");
});
