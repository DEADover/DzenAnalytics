import type { Page } from "@playwright/test";

export const viewButton = (page: Page) =>
  page.locator("[data-sticky-toolbar]").getByRole("button", {name: /^(Все контрагенты|Дубли|Без операций|Без привязки|Более года без операций|С одной операцией|Недавно добавленные|Ожидают отправки)/});

export async function showDirectoryView(page: Page, name: string) {
  await viewButton(page).click();
  await page.getByRole("menuitemradio", {name: new RegExp("^" + name + "(?:$|\\s*\\d)")}).click();
}
