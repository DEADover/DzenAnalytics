import { test, expect, connectZen, setPushMode } from "./harness";

test("написание контрагента в одной операции переживает отправку и полную синхронизацию", async ({ page, zen }) => {
  const editedId = "coffee-edited";
  const merchantId = "merchant-coffee";
  const bankText = "TASTY COFFEE 123";
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((t) => t.date === "2026-10-12" && t.outcome > 0 && t.income === 0)!;
    const base = { ...sample, viewed: true, merchant: merchantId, payee: bankText, originalPayee: bankText };
    const sent = zen.pushes.flatMap((push) => push.transaction ?? []).findLast((t) => t.id === editedId);
    return {
      ...diff,
      merchant: [{ id: merchantId, title: "TASTY COFFEE", user: sample.user, changed: sample.changed }],
      transaction: [
        ...diff.transaction,
        sent ?? { ...base, id: editedId, comment: "Кофе навынос" },
        { ...base, id: "coffee-other", comment: "Кофе в зале" },
      ],
    };
  };
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  const row = page.locator("div.grid", { hasText: "Кофе навынос" }).filter({
    has: page.getByRole("button", { name: "Изменить операцию", exact: true }),
  });
  const open = row.getByRole("button", { name: "Изменить операцию", exact: true });
  const dialog = page.getByRole("dialog");
  const payee = dialog.getByPlaceholder("Введите или выберите из списка");
  await open.click();
  await expect(payee).toHaveValue("TASTY COFFEE");
  await payee.fill("Tasty Coffee");
  await expect(dialog.getByLabel("Сохранится свободным текстом")).toBeVisible();
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(row.getByText("Tasty Coffee", { exact: true })).toBeVisible();

  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await dialog.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect.poll(() => zen.pushes.length).toBe(1);
  expect(zen.pushes[0].transaction).toEqual([
    expect.objectContaining({ id: editedId, merchant: null, payee: "Tasty Coffee", originalPayee: bankText }),
  ]);
  expect(zen.pushes[0].merchant ?? []).toEqual([]);
  await expect(page.locator('button[title="Нет изменений, ожидающих отправки"]')).toHaveText("0");

  await connectZen(page, "/transactions");
  await expect(row.getByText("Tasty Coffee", { exact: true })).toBeVisible();
  await expect(page.locator("div.grid", { hasText: "Кофе в зале" })
    .getByText("TASTY COFFEE", { exact: true })).toBeVisible();
  await open.click();
  await expect(payee).toHaveValue("Tasty Coffee");
  if (process.env.E2E_SHOTS) {
    await dialog.screenshot({ path: `${process.env.E2E_SHOTS}/counterparty-spelling.png`, animations: "disabled" });
  }
});
