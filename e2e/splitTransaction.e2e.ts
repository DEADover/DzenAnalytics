import { test, expect, connectZen, setPushMode } from "./harness";

for (const clear of [false, true]) {
  test(clear ? "разделение сохраняет правку из карточки и позволяет очистить комментарий" :
    "разделение переносит исходный комментарий только в первую часть", async ({ page, zen }) => {
    const original = "Яблоки, хлеб и стиральный порошок #дом";
    zen.patchFull = diff => ({
      ...diff,
      merchant: [{ id: "store", title: "Перекрёсток", user: diff.transaction[0].user, changed: 1 }],
      transaction: diff.transaction.map(t => t.payee === "Перекрёсток" ? { ...t, comment: original } : t),
    });
    await connectZen(page, "/transactions");
    await setPushMode(page, "manual");
    const row = page.locator(".op-row", { hasText: "Перекрёсток" }).first();
    const dialog = page.getByRole("dialog");
    await row.getByRole("button", { name: "Изменить операцию" }).click();
    const updated = "Овощи\nи фрукты";
    if (clear) await dialog.locator("textarea").fill(updated);
    await dialog.getByRole("button", { name: "Разделить операцию" }).click();
    const comments = dialog.getByPlaceholder("Комментарий к части — необязательно");
    await expect(comments.first()).toHaveValue(clear ? updated : original);
    await expect(comments.nth(1)).toHaveValue("");
    if (!clear && process.env.E2E_SHOTS) {
      await page.mouse.move(0, 0);
      await dialog.screenshot({path: process.env.E2E_SHOTS + "/split.png", animations: "disabled"});
    }
    if (clear) {
      await dialog.getByPlaceholder("Кому платили").fill("Книжный рынок");
      await comments.first().fill("");
      await comments.nth(1).fill("Порошок");
    }
    await dialog.getByText("Выберите категорию", {exact: true}).click();
    await page.getByRole("option", {name: "Дом", exact: true}).click();
    await dialog.getByLabel("Сумма части 2").fill("340");
    await dialog.getByLabel("Сумма части 2").blur();
    await dialog.getByRole("button", {name: /Разделить на 2/}).click();
    await expect(dialog).toHaveCount(0);
    await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
    await dialog.getByRole("button", {name: "Отправить", exact: true}).click();
    await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])
      .filter(t => !t.deleted).sort((a, b) => b.outcome - a.outcome)).toMatchObject([
      { outcome: 2000, comment: clear ? null : original },
      { outcome: 340, comment: clear ? "Порошок" : null },
    ]);
    const merchants = zen.pushes.flatMap(p => p.merchant ?? []);
    if (clear) expect(merchants).toMatchObject([{ title: "Книжный рынок" }]);
    else expect(merchants).toEqual([]);
    const ids = zen.pushes.flatMap(p => p.transaction ?? []).filter(t => !t.deleted).map(t => t.merchant);
    expect(ids).toEqual(clear ? [merchants[0].id, merchants[0].id] : [null, null]);
  });
}
