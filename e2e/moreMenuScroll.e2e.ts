/**
 * Под открытой панелью «Ещё» страница не прокручивается: колесо над панелью
 * уводило фон, а сама панель оставалась висеть под шапкой.
 */
import { test, expect, connectZen } from "./harness";

test("смена раскладки закрывает прежнее меню и возвращает прокрутку", async ({ page }) => {
  const resize = (width: number) => page.setViewportSize({ width, height: 600 });
  const locked = () => page.evaluate(() =>
    [document.documentElement, document.body].some(el => getComputedStyle(el).overflowY === "hidden")
  );
  await resize(768);
  await connectZen(page, "/transactions");
  const mobile = page.locator('[data-tour="menu-button"]');
  const more = page.locator('[data-tour="more"]');
  await mobile.click();
  await expect.poll(locked).toBe(true);
  await resize(1024);
  await expect.poll(locked).toBe(false);
  await more.click();
  await expect.poll(locked).toBe(true);
  await resize(768);
  await expect.poll(locked).toBe(false);
  await expect(mobile).toHaveAttribute("aria-expanded", "false");
  await resize(1024);
  await expect(more).toHaveAttribute("aria-expanded", "false");
});

test("страница под панелью «Ещё» стоит на месте и не прыгает вбок", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/transactions");
  await expect(page.locator(".op-row").first()).toBeVisible();
  const scrollY = () => page.evaluate(() => window.scrollY);
  const mainLeft = () => page.evaluate(() => document.querySelector("main")!.getBoundingClientRect().left);
  const left = await mainLeft();

  await page.getByRole("button", { name: "Ещё" }).first().click();
  await expect(page.getByRole("button", { name: "Настроить основное меню" })).toBeVisible();
  // Фон не сдвинулся вбок из-за пропавшей полосы прокрутки.
  expect(await mainLeft()).toBe(left);
  await page.mouse.move(700, 300);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(200);
  expect(await scrollY()).toBe(0);

  // Закрыли — прокрутка вернулась.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Настроить основное меню" })).toHaveCount(0);
  await page.mouse.wheel(0, 600);
  await expect.poll(scrollY).toBeGreaterThan(0);
});
