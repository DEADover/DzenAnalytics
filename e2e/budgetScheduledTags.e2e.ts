import type { Page } from "@playwright/test";
import { test, expect, connectZen } from "./harness";

test.beforeEach(async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const tx = diff.transaction.find((t) => t.tag?.[0] === "tag-food" && t.outcome > 0)!;
    const marker = { ...diff.reminderMarker![0], tag: ["tag-food"] };
    return {
      ...diff,
      budget: [],
      transaction: [
        { ...tx, id: "food1", date: "2026-10-05", outcome: 217, comment: "#Поездка" },
        { ...tx, id: "food2", date: "2026-10-06", outcome: 383, comment: "#Дом" },
      ],
      reminderMarker: [
        { ...marker, id: "p1", date: "2026-10-25", outcome: 200, comment: "#Поездка",
          payee: "Завтрак в пути", tag: ["tag-food", "tag-cafe"] },
        { ...marker, id: "p2", date: "2026-10-26", outcome: 490, comment: "", payee: "Доставка" },
      ],
    };
  };
  await connectZen(page, "/budgets");
});

async function selectTag(page: Page, name: string) {
  const button = page.getByRole("button", { name: "Настройки бюджета" });
  await button.click();
  const settings = page.locator("[data-popover-surface]").filter({ hasText: "Настройки бюджета" });
  if (process.env.E2E_SHOTS && name === "#Поездка") {
    await settings.getByRole("button", { name: "Теги — подробнее" }).click();
    const help = page.getByRole("dialog", { name: "Теги — подробнее" });
    await help.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/tags-help.png" });
    await page.keyboard.press("Escape");
    await expect(help).toBeHidden();
  }
  await settings.getByRole("button", { name: /^Теги:/ }).click();
  const box = page.getByRole("checkbox", { name, exact: true });
  await box.click();
  await expect(box).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
}

test("назначенные операции отбираются по тегу в сводке, графике и детализации статьи", async ({ page }) => {
  await page.getByRole("button", { name: "Месяц", exact: true }).first().click();
  const overview = page.getByTestId("month-plan-summary");
  await expect(overview).toContainText("690");
  await selectTag(page, "#Поездка");
  await expect(overview).toContainText("200");
  const main = page.locator("main");
  await expect(main).toContainText("217");
  await main.getByRole("button", { name: "Продукты", exact: true }).click();
  const summary = page.locator("[data-budget-cell-summary]");
  await expect(summary).toBeVisible();
  await expect(summary).not.toContainText("690");
  const planned = summary.locator("[data-budget-cell-planned]");
  await expect(planned).toHaveCount(1);
  await expect(planned).toContainText("Завтрак в пути");
  await expect(planned).toContainText("200");
  if (process.env.E2E_SHOTS) {
    await summary.screenshot({ animations: "disabled", path: process.env.E2E_SHOTS + "/scheduled.png" });
  }
});

test("годовая форма PDF отбирает план и факт по собственным тегам независимо от бюджета", async ({ page }) => {
  await page.getByRole("button", { name: "Год", exact: true }).first().click();
  await selectTag(page, "#Дом");
  await page.getByRole("button", { name: "Скачать годовой отчёт" }).click();
  await page.getByRole("menuitem", { name: /Годовая форма PDF/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Теги/ }).click();
  const totals = page.locator(".print-year-form-root .print-year-totals").first();
  await expect(totals).toContainText("383");
  await page.getByRole("checkbox", { name: "#Дом" }).uncheck();
  await expect(totals).toContainText("690");
  await page.getByRole("checkbox", { name: "#Поездка" }).check();
  await expect(totals).toContainText("217");
  await expect(totals).toContainText("200");
  await expect(totals).not.toContainText("690");
  await expect(page.getByRole("button", { name: "Настройки бюджета" })).toHaveAttribute("aria-description", /#Дом/);
});

test("можно выбрать вторую категорию, которая есть только у назначения", async ({ page }) => {
  await page.goto("/settings?tab=processing#operation-tags");
  await page.locator("#operation-tags").getByRole("button", { name: "Вторые категории" }).click();
  await page.goto("/budgets");
  await page.getByRole("button", { name: "Месяц", exact: true }).first().click();
  await selectTag(page, "Еда вне дома");
  await expect(page.getByTestId("month-plan-summary")).toContainText("200");
  const main = page.locator("main");
  await expect(main.getByRole("button", { name: "Продукты", exact: true })).toBeVisible();
  await expect(main).not.toContainText("217");
  await page.getByRole("button", { name: "Год", exact: true }).first().click();
  await expect(main).toContainText("200");
  await expect(main).not.toContainText("690");
});
