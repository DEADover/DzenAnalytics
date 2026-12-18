import { pluralRu } from "./plural";

export const DEFAULT_UNDO_SECONDS = 5;
export const MAX_UNDO_SECONDS = 10;

export function isUndoSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_UNDO_SECONDS;
}

export function undoTimeLabel(seconds: number) {
  return seconds ? `${seconds} ${pluralRu(seconds, ["секунда", "секунды", "секунд"])}` : "Выключен";
}

export function undoNotice(seconds: number) {
  return seconds ? `На отмену — ${undoTimeLabel(seconds)}.` : "Быстрая отмена выключена.";
}
