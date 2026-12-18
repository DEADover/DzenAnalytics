import { pluralOps, pluralRu } from "./plural";
import { formatNum } from "./format";
import type { PushMode } from "../store/useZenmoneyStore";

/** До подтверждения отправки редактор знает только о локальной записи. */
export function savedOperationsText(n = 1): string {
  if (n === 1) return "Операция изменена";
  const verb = pluralRu(n, ["Изменена", "Изменены", "Изменено"]);
  return `${verb} ${formatNum(n)} ${pluralOps(n)}`;
}

export function operationStatus(mode: PushMode, undoSeconds: number): string {
  switch (mode) {
    case "off": return "Только на этом устройстве";
    case "manual": return "В очереди на отправку";
    case "on-sync": return "Отправка при синхронизации";
    case "auto": return undoSeconds ? "Автоотправка после отсчёта" : "Автоотправка включена";
  }
}

export function sentOperationsText(action: "edit" | "create" | "delete" | "restore", n: number): string {
  const verbs = {
    edit: ["изменена", "изменены", "изменено"],
    create: ["создана", "созданы", "создано"],
    delete: ["удалена", "удалены", "удалено"],
    restore: ["восстановлена", "восстановлены", "восстановлено"],
  } as const;
  return `В Дзен-мани ${pluralRu(n, verbs[action])} ${formatNum(n)} ${pluralOps(n)}.`;
}

export function operationError(error: unknown, fallback: string): string {
  return error instanceof Error && error.name === "QuotaExceededError"
    ? "Не хватает места. Освободите место на диске. Не очищайте данные сайта."
    : fallback;
}

/** Короткое пояснение проверки файла. Длинные ответы и технические ошибки не выводим. */
export function noticeError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message.trim() : "";
  return operationError(error, /^[А-ЯЁ]/.test(message) && message.length <= 135 && !/[\r\n]/.test(message) ? message : fallback);
}

/** Подробная разбивка по всем видам записей остаётся в журнале. */
export function sentNotice(summary: string): string {
  if (summary === "Изменения отправлены в Дзен-мани") return summary;
  if (summary.length > 95) return "Изменения отправлены в Дзен-мани. Подробности в журнале синхронизаций.";
  return "Дзен-мани · " + summary.replaceAll(", ", " · ").replace("Уже отправлены:", "Уже в облаке:");
}
