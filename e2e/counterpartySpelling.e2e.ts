import { test, expect, connectZen, setPushMode } from "./harness";

test("смена регистра в карточке сохраняет ID и не создаёт лишних правок", async ({ page, zen }) => {
  const editedId = "software-edited";
  const merchantId = "merchant-software";
  const bankText = "ALLSOFT 123";
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((t) => t.date === "2026-10-12" && t.outcome > 0 && t.income === 0)!;
    const base = { ...sample, viewed: true, merchant: merchantId, payee: bankText, originalPayee: bankText };
    const sent = zen.pushes.flatMap((push) => push.transaction ?? []).findLast((t) => t.id === editedId);
    return {
      ...diff,
      merchant: [{ id: merchantId, title: "ALLSOFT", user: sample.user, changed: sample.changed },
        ...zen.pushes.flatMap(push => push.merchant ?? [])],
      transaction: [
        ...diff.transaction,
        sent ?? { ...base, id: editedId, comment: "Лицензия на год" },
        { ...base, id: "software-other", comment: "Обновление программы" },
      ],
    };
  };
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  const row = page.locator("div.grid", { hasText: "Лицензия на год" }).filter({
    has: page.getByRole("button", { name: "Изменить операцию", exact: true }),
  });
  const open = row.getByRole("button", { name: "Изменить операцию", exact: true });
  const dialog = page.getByRole("dialog");
  const payee = dialog.getByPlaceholder("Введите или выберите из списка");
  await open.click();
  await expect(payee).toHaveValue("ALLSOFT");
  await payee.fill("AllSoft");
  await expect(dialog.getByLabel("Есть в справочнике контрагентов")).toBeVisible();
  await dialog.getByText("Место платежа", { exact: true }).click();
  if (process.env.E2E_SHOTS) {
    await dialog.screenshot({path: process.env.E2E_SHOTS + "/allsoft-existing.png", animations: "disabled"});
  }
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row.getByText("ALLSOFT", { exact: true })).toBeVisible();
  await expect(page.locator('button[title="Нет изменений, ожидающих отправки"]')).toHaveText("0");
  expect(zen.pushStarts).toBe(0);
  await open.click();
  await expect(payee).toHaveValue("ALLSOFT");
  await expect(dialog.getByLabel("Текст из банковской выписки (не редактируется)")).toHaveValue(bankText);
});

test("поиск с начала слова группирует варианты и привязывает к самому частому ID", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find(t => t.payee === "Перекрёсток")!;
    return {
      ...diff,
      merchant: ["Яндекс.Маркет", "ЯНДЕКС-МАРКЕТ"].map((title, i) =>
        ({ title, id: "store" + i, user: sample.user, changed: sample.changed })),
      transaction: [
        { ...sample, id: "orphan", merchant: null, payee: "Яндекс Маркет", originalPayee: "Банк", comment: "Без связи" },
        ...Array.from({ length: 3 }, (_, i) =>
          ({ ...sample, id: "used" + i, merchant: i ? "store1" : "store0", comment: "Связано" })),
      ],
    };
  };
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  await page.locator("div.grid", { hasText: "Без связи" }).filter({
    has: page.getByRole("button", { name: "Изменить операцию", exact: true }),
  }).getByRole("button", { name: "Изменить операцию", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const payee = dialog.getByPlaceholder("Введите или выберите из списка");
  await expect(payee).toHaveValue("Яндекс Маркет");
  await payee.fill("мар");
  await expect(dialog.getByRole("option")).toHaveCount(1);
  await payee.fill("арке");
  await expect(dialog.getByRole("option")).toHaveCount(0);
  await payee.fill("Яндекс Маркет");
  await expect(dialog.getByRole("button", {name:"Привязать к контрагенту"})).toBeVisible();
  await dialog.getByRole("option", { name: "ЯНДЕКС-МАРКЕТ", exact: true }).click();
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await dialog.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([
    { id: "orphan", merchant: "store1", payee: "Яндекс Маркет", originalPayee: "Банк" },
  ]);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toEqual([]);
});

test("при объединении находит контрагента без операций по полному имени", async ({ page, zen }) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Перекрёсток")!;
    return {
      ...diff,
      merchant: [{ id: "market", title: "Яндекс.Маркет", user: sample.user, changed: sample.changed }],
      transaction: [sample, { ...sample, id: "second", payee: "Кафе" }],
    };
  };
  await connectZen(page, "/transactions");
  await setPushMode(page, "manual");
  const rows = page.locator(".op-row");
  for (const i of [0, 1]) await rows.nth(i).getByLabel("Выбрать операцию").click();
  await page.getByRole("button", { name: "Объединить", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder("Кому платили").fill("яндекс маркет");
  await expect(page.getByRole("option", { name: "Яндекс.Маркет" })).toBeVisible();
  await dialog.getByText("Объединить операции", { exact: true }).click();
  await dialog.getByRole("button", { name: "Объединить 2" }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator('button[title="Отправить изменения в Дзен-мани"]').click();
  await dialog.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).filter(t => !t.deleted))
    .toMatchObject([{ merchant: "market" }]);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toEqual([]);
});
