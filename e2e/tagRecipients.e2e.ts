import { connectZen, expect, test } from "./harness";

test("получатели раскрываются в своей категории и открывают её операции", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((tx) => tx.outcome > 0 && tx.income === 0)!;
    const operation = (id: string, category: string, payee: string, outcome: number, comment: string, date = "2026-10-10") => ({
      ...sample, id, date, payee, outcome, income: 0, tag: [category, "tag-home"], comment,
    });
    return {
      ...diff,
      transaction: [
        ...diff.transaction,
        operation("tagged-taxi", "tag-taxi", "Такси Плюс", 570, "Поездка #отпуск"),
        operation("tagged-taxi-other", "tag-taxi", "Такси Минус", 283, "Другая поездка #отпуск"),
        operation("tagged-own", "tag-transport", "Такси Плюс", 10, "Без подкатегории #отпуск"),
        operation("tagged-food", "tag-food", "Такси Плюс", 100, "Другая категория #отпуск"),
        operation("tagged-payee-empty", "tag-food", "", 75, "Покупка без получателя #отпуск"),
        operation("untagged-taxi", "tag-taxi", "Такси Плюс", 999, "Поездка без тега"),
        operation("tagged-taxi-september", "tag-taxi", "Такси Плюс", 999, "Поездка в сентябре #отпуск", "2026-09-10"),
      ],
    };
  };
  await connectZen(page, "/tags");
  const table = page.getByRole("table");
  const row = (name: string) => table.getByRole("row").filter({ has: page.getByText(name, { exact: true }) });
  const expand = (name: string) => row(name).getByRole("button", { name: "Раскрыть", exact: true }).click();
  await expand("отпуск");
  await expand("Транспорт");
  await expand("Такси");
  const payee = table.getByRole("button", { name: "Такси Плюс", exact: true });
  await expect(payee.locator("xpath=ancestor::tr")).toContainText("570 ₽");
  await expect(row("Такси Минус")).toContainText("283 ₽");
  await payee.click();
  const drawer = page.getByRole("complementary");
  await expect(drawer.getByText("Поездка #отпуск", { exact: true })).toBeVisible();
  await expect(drawer.locator("tbody tr")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await expand("Без подкатегории");
  await expect(payee).toHaveCount(2);
  await expand("Продукты");
  await expect(row("Без получателя")).toContainText("75 ₽");

  await page.getByRole("button", { name: "Вторые категории", exact: true }).click();
  await expand("Дом");
  await expand("Транспорт");
  await expand("Такси");
  await expect(payee.locator("xpath=ancestor::tr")).toContainText(/1\s*569 ₽/);
});
