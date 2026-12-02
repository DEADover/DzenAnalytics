import { connectZen, expect, test } from "./harness";

test("облако тегов повторяет сортировку таблицы", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((tx) => tx.outcome > 0 && tx.income === 0)!;
    const operation = (name: string, outcome: number) => ({
      ...sample,
      id: `cloud-${name}-${outcome}`,
      date: "2026-10-10",
      outcome,
      income: 0,
      tag: ["tag-food"],
      comment: `#${name}`,
    });
    return {
      ...diff,
      transaction: [
        ...diff.transaction,
        operation("альфа", 70),
        operation("альфа", 30),
        operation("бета", 150),
        operation("зета", 60),
      ],
    };
  };
  await connectZen(page, "/tags");

  const cloud = page.locator(".card-tray").filter({
    has: page.getByText("Облако тегов", { exact: true }),
  });
  const table = page.getByRole("table");
  const status = cloud.getByRole("status");
  const expectOrder = async (names: string[]) => {
    await expect(table.locator("tbody tr > td:first-child")).toHaveText(names);
    await expect(cloud.getByRole("button")).toHaveText(names.map((name) => `#${name}`));
  };
  const sortBy = (name: string) => table.getByRole("button", { name, exact: true }).click();

  await expect(cloud).toContainText(/3 тега в 4 операциях · Общая сумма по тегам.*310 ₽/);
  await expect(status).toContainText("Сортировка: По доле от расходов (↓)");
  await expectOrder(["бета", "альфа", "зета"]);

  await sortBy("Тег");
  await expect(status).toContainText("Сортировка: По имени тега (↑)");
  await expectOrder(["альфа", "бета", "зета"]);

  await sortBy("Тег");
  await expect(status).toContainText("Сортировка: По имени тега (↓)");
  await expectOrder(["зета", "бета", "альфа"]);

  await sortBy("Расход");
  await sortBy("Расход");
  await expect(status).toContainText("Сортировка: По расходу (↑)");
  await expectOrder(["зета", "альфа", "бета"]);
});
