import { connectZen, expect, test } from "./harness";

test("общий фильтр подставляет выбранного контрагента по Tab и сохраняет условия (#151)", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((t) => t.date === "2026-10-14" && t.payee === "Перекрёсток")!;
    const merchant = { id: "counterparty", user: sample.user, changed: sample.changed, title: 'ООО "Ромашка"' };
    return {
      ...diff,
      merchant: [
        merchant,
        { ...merchant, id: "unused", title: "Ромашка Маркет" },
      ],
      transaction: [
        ...diff.transaction,
        { ...sample, id: "directory-receiver", merchant: merchant.id, comment: "Покупка из справочника #отпуск" },
        { ...sample, id: "bank-receiver", merchant: null, payee: "Ромашка из выписки", comment: "Покупка из выписки" },
      ],
    };
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await connectZen(page, "/transactions");
  const field = page.getByRole("combobox", { name: "Фильтр: получатель, комментарий" });
  const list = page.getByRole("listbox", { name: "Контрагенты" });
  const options = list.getByRole("option");

  await field.fill("ром");
  await expect(options).toHaveText(["Ромашка Маркет", 'ООО "Ромашка"']);
  await field.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await field.press("Tab");
  await expect(field).toHaveValue(String.raw`"ООО \"Ромашка\""`);
  await expect(field).toBeFocused();
  await expect(list).toHaveCount(0);
  const rows = page.locator(".op-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Покупка из справочника");
  await field.press("Tab");
  await expect(field).not.toBeFocused();

  await field.fill("комм:отпуск hjv");
  await expect(options).toHaveCount(2);
  await list.getByRole("option", { name: 'ООО "Ромашка"', exact: true }).click();
  await expect(field).toHaveValue(String.raw`комм:отпуск "ООО \"Ромашка\""`);
  await expect(rows).toHaveCount(1);

  await field.fill("комм:ром");
  await expect(list).toHaveCount(0);
  await field.fill("ром");
  await expect(list).toBeVisible();
  await field.press("Escape");
  await expect(field).toHaveValue("ром");
  await expect(list).toHaveCount(0);

  await field.fill("#отп");
  await expect(page.getByRole("listbox", { name: "Хэштеги" }).getByRole("option")).toHaveText("отпуск");
  await field.press("Tab");
  await expect(field).toHaveValue("#отпуск ");
});
