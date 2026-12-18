/**
 * Перевод → расход в карточке операции: категория «Перевод» не переезжает в
 * расход, нужные поля подсвечены, а место платежа доезжает до Дзен-мани.
 */
import { test, expect, connectZen, setPushMode } from "./harness";

test("перевод стал расходом: поля подсвечены, категория обязательна, место платежа уходит в Дзен-мани", async ({ page, zen }) => {
  await connectZen(page, "/transactions");
  await setPushMode(page, "auto");
  await page.locator(".op-row, [data-cell]").filter({ hasText: "В накопления" }).first().dblclick();
  const card = page.getByRole("dialog").filter({ hasText: "Редактирование операции" });
  await card.getByText("Расход", { exact: true }).click();

  // Категория пуста, а не «Перевод»; оба поля подсвечены.
  await expect(card.getByRole("button", { name: "Выберите категорию" })).toBeVisible();
  await expect(card.getByText("Нужно выбрать", { exact: true })).toBeVisible();
  await expect(card.getByText("Можно указать", { exact: true })).toBeVisible();

  // Без категории не сохраняется.
  await card.getByRole("button", { name: "Сохранить" }).click();
  await expect(card.getByText("Выберите категорию: у перевода её не было")).toBeVisible();

  await card.getByRole("button", { name: "Выберите категорию" }).click();
  await page.locator("button").filter({ hasText: /^Продукты$/ }).last().click();
  await expect(card.getByText("Нужно выбрать", { exact: true })).toHaveCount(0);
  const payee = card.getByPlaceholder("Введите или выберите из списка");
  await payee.fill("Ларёк у дома");
  await page.keyboard.press("Enter");
  await expect(card.getByText("Можно указать", { exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: "Сохранить" }).click();
  await expect(card).toHaveCount(0);

  const sent = () => zen.pushes.flatMap(p => p.transaction ?? []).find(t => t.comment === "В накопления");
  await expect.poll(sent, { timeout: 10_000 }).toBeDefined();
  const created = zen.pushes.flatMap(p => p.merchant ?? []);
  expect(created).toMatchObject([{ title: "Ларёк у дома", id: expect.any(String) }]);
  expect(sent()).toMatchObject({ payee: null, merchant: created[0].id, tag: ["tag-food"] });
});
