/**
 * Аккаунты: окно «Фото аккаунта» — загрузка, выбор кадра, удаление; круглый
 * аватар в шапке и в её списке.
 */
import type { Page } from "@playwright/test";
import { test, expect, connectZen } from "./harness";

/** Фото 600×300: левая половина красная, правая синяя — по кадру видно, что выбрали. */
async function dropTwoColorPhoto(page: Page) {
  await page.getByRole("dialog").locator('input[type="file"]').evaluate(async (input: HTMLInputElement) => {
    const c = document.createElement("canvas");
    c.width = 600;
    c.height = 300;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 300, 300);
    ctx.fillStyle = "#0000ff";
    ctx.fillRect(300, 0, 300, 300);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "two.png", { type: "image/png" }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** Цвет сохранённого аватара: «red», «blue» или «mixed» (кадр по центру). */
async function avatarColor(page: Page, src: string) {
  return page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = c.height = 16;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0, 16, 16);
    const d = ctx.getImageData(0, 0, 16, 16).data;
    let r = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; b += d[i + 2]; }
    return r > b * 2 ? "red" : b > r * 2 ? "blue" : "mixed";
  }, src);
}

test("фото аккаунта: загрузить, выбрать кадр, удалить — и аватар в шапке", async ({ page }) => {
  await connectZen(page, "/settings");
  await page.evaluate(async () => {
    const m = await import(/* @vite-ignore */ "/src/lib/profiles.ts" as string);
    m.addProfile("Работа");
  });
  const switcher = page.locator('button[aria-label^="Аккаунт:"]');
  await expect(switcher.locator("img")).toHaveCount(0);

  const accounts = page.locator("#accounts");
  await expect(accounts).toHaveJSProperty("open", false);
  await switcher.click();
  await page.getByRole("link", { name: "Управлять аккаунтами" }).click();
  await expect(accounts).toHaveJSProperty("open", true);
  if (process.env.E2E_SHOTS) {
    await page.getByRole("region", { name: "Аккаунты и устройства" }).screenshot({ path: `${process.env.E2E_SHOTS}/account-settings-open.png` });
  }
  await page.getByRole("button", { name: /^Поставить фото «Основной»/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Фото аккаунта")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Удалить фото" })).toHaveCount(0);

  await dropTwoColorPhoto(page);
  const frame = dialog.getByRole("img", { name: /^Кадр/ });
  await expect(frame).toBeVisible();
  // По умолчанию кадр по центру; утаскиваем фото влево до упора — в круге правая, синяя половина.
  const box = (await frame.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x - 400, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  await expect(dialog).toHaveCount(0);

  const img = switcher.locator("img");
  await expect(img).toHaveCount(1);
  const src = (await img.getAttribute("src"))!;
  expect(src).toMatch(/^data:image\/(webp|jpeg);base64,/);
  expect(src.length).toBeLessThan(40_000);
  expect(await avatarColor(page, src)).toBe("blue");

  // В списке шапки — фото у «Основного», буквы у «Работы».
  await switcher.click();
  const menu = page.locator("div.fixed", { hasText: "Аккаунт" }).filter({ hasText: "Работа" });
  await expect(menu.getByRole("button", { name: /Основной/ }).locator("img")).toHaveCount(1);
  await expect(menu.getByRole("button", { name: /Работа/ }).locator("img")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Удалить фото — из того же окна.
  await page.getByRole("button", { name: /^Сменить фото «Основной»/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Удалить фото" }).click();
  await expect(switcher.locator("img")).toHaveCount(0);
});

test.describe("телефон", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  test("окно фото целиком в экране, кадр двигается пальцем", async ({ page }) => {
    await connectZen(page, "/settings");
    await page.locator("#accounts > summary").tap();
    await page.getByRole("button", { name: /^Поставить фото «Основной»/ }).tap();
    await dropTwoColorPhoto(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Сохранить" })).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);
    await expect(dialog.getByRole("img", { name: /^Кадр/ })).toBeInViewport({ ratio: 1 });
  });
});

test("обучение проходит вкладку «Данные» и раскрывает нужные настройки", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    user: [
      { ...diff.user[0], login: "alex@example.test" },
      { ...diff.user[0], id: 1002, login: "olga@example.test", parent: diff.user[0].id },
    ],
  });
  await connectZen(page, "/help");
  await page.getByRole("button", { name: "Обучение" }).click();
  await page.getByRole("dialog").filter({ hasText: "Центр обучения" })
    .getByRole("button", { name: /Подключение и синхронизация/ }).click();
  const tour = page.getByRole("dialog", { name: /Обучение: Подключение и синхронизация/ });
  await expect(tour.getByRole("heading", { name: "Источник данных" })).toBeVisible();
  const shots = process.env.E2E_SHOTS;
  for (const [heading, target] of [
    ["Синхронизация вручную", "sync-actions"],
    ["Частота синхронизации", "autosync"],
    ["Отправка правок в Дзен-мани", "push-mode"],
    ["Резервные копии", "backups"],
  ]) {
    await tour.getByRole("button", { name: "Далее" }).click();
    await expect(tour.getByRole("heading", { name: heading })).toBeVisible();
    await expect(page.locator(`[data-tour="${target}"]`)).toBeInViewport();
  }
  const backups = page.locator("#backups");
  await expect(backups).toHaveJSProperty("open", true);
  await expect(backups.getByRole("button", { name: "Создать копию" })).toBeVisible();
  const accounts = page.locator("#accounts");
  const cloud = page.locator('[data-tour="cloud"]');
  await expect(accounts).toHaveJSProperty("open", false);
  await page.keyboard.press("ArrowRight");
  await expect(tour.getByRole("heading", { name: "Аккаунты" })).toBeVisible();
  await expect(backups).toHaveJSProperty("open", false);
  await expect(accounts).toHaveJSProperty("open", true);
  await page.keyboard.press("ArrowRight");
  await expect(accounts).toHaveJSProperty("open", false);
  await expect(tour.getByRole("heading", { name: "Настройки на всех устройствах" })).toBeVisible();
  await expect(cloud).toHaveJSProperty("open", true);
  await expect(cloud.getByRole("switch")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(tour.getByRole("heading", { name: "Отладка" })).toBeVisible();
  await expect(cloud).toHaveJSProperty("open", false);
  await expect(page.getByRole("region", { name: "Отладка" })).toBeInViewport();
  if (shots) await page.screenshot({ path: `${shots}/data-tour-debug.png`, animations: "disabled" });
  await tour.getByRole("button", { name: "Далее" }).click();
  await tour.getByRole("button", { name: "Готово" }).click();
  await expect(tour).toHaveCount(0);

  const files = page.getByRole("region", { name: "Файлы и хранение" });
  const accountGroup = page.getByRole("region", { name: "Аккаунты и устройства" });
  await expect(accountGroup.getByText("Совместный доступ", { exact: true })).toBeVisible();
  for (const section of [files, accountGroup]) {
    const summary = (await section.locator(".data-section-summary").boundingBox())!;
    const rows = (await section.locator(".data-settings-rows").boundingBox())!;
    expect(summary.y).toBe(rows.y);
    expect(summary.height).toBe(rows.height);
  }
  await expect(files.getByText("Копий пока нет", { exact: true })).toBeVisible();
  const summary = files.locator(".data-section-summary");
  const height = (await summary.boundingBox())!.height;
  await page.locator("#backups summary").click();
  expect((await summary.boundingBox())!.height).toBe(height);
  const download = page.waitForEvent("download");
  await backups.getByRole("button", { name: "Создать копию" }).click();
  await download;
  await expect(files.getByText(/^Последняя копия · /)).toBeVisible();
  await page.locator("#backups summary").click();
  if (shots) {
    const closeToast = page.locator("[data-toast]").filter({ hasText: "Копия данных создана" })
      .getByRole("button", { name: "Закрыть" });
    if (await closeToast.isVisible()) await closeToast.click();
    await page.mouse.move(0, 0);
    await files.locator("..").screenshot({ path: `${shots}/data-section-summaries.png`, animations: "disabled" });
    await page.goto("/help?p=page-import");
    const help = page.getByRole("heading", { name: "Настройки", exact: true }).locator("xpath=ancestor::article");
    await expect(help.getByText(/Слева видно, сколько/)).toBeVisible();
    await help.screenshot({ path: `${shots}/help-data-settings.png`, animations: "disabled" });
  }
});

test("на общем аккаунте просьба отметить себя видна до раскрытия настроек", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    user: [
      { ...diff.user[0], login: "alex@example.test" },
      { ...diff.user[0], id: 1002, login: "olga@example.test", parent: diff.user[0].id },
    ],
  });
  await connectZen(page, "/settings");
  const settings = page.getByRole("region", { name: "Аккаунты и устройства" });
  const accountSummary = settings.locator(".data-section-summary");
  await expect(accountSummary).toContainText("Семейный доступ · 2 участника");
  await expect(accountSummary).toContainText("Настройки на всех устройствах · Выключено");
  const cards = settings.locator(".data-settings-rows > details");
  const summary = settings.locator("summary").filter({ hasText: "Совместный доступ" });
  await expect(summary).toContainText("Отметьте себя");
  const rowSeparators = () => cards.evaluateAll((items) => {
    const boxes = items.map((item) => item.getBoundingClientRect());
    return items.slice(1).map((item, index) => ({
      gap: boxes[index + 1].top - boxes[index].bottom,
      hasLine: getComputedStyle(item.querySelector("summary")!, "::before").height === "1px",
    }));
  });
  const collapsed = [{ gap: 8, hasLine: true }, { gap: 8, hasLine: true }];
  const expanded = [{ gap: 8, hasLine: false }, { gap: 8, hasLine: false }];
  expect(await rowSeparators()).toEqual(collapsed);
  const me = settings.getByRole("radio", { name: "Это я — olga@example.test" });
  await expect(me).toBeHidden();
  await summary.click();
  expect(await rowSeparators()).toEqual(expanded);
  await me.click();
  await expect(me).toBeChecked();
  await expect(summary).toContainText("2 участника");
  await expect(summary).not.toContainText("Отметьте себя");
  for (const [login, alias] of [["alex@example.test", "Основной"], ["olga@example.test", "Дополнительный"]]) {
    const field = settings.getByPlaceholder(login);
    const radio = settings.getByRole("radio", { name: `Это я — ${login}` });
    const fieldBox = (await field.boundingBox())!;
    const radioBox = (await radio.boundingBox())!;
    expect(Math.abs(radioBox.y + radioBox.height / 2 - fieldBox.y - fieldBox.height / 2)).toBeLessThan(1);

    await field.fill(alias);
    await field.press("Tab");
    const caption = settings.getByText(login, { exact: true });
    await expect(caption).toBeVisible();
    const renamedBox = (await settings.getByRole("radio", { name: `Это я — ${alias}` }).boundingBox())!;
    const renamedFieldBox = (await field.boundingBox())!;
    expect(Math.abs(renamedBox.y + renamedBox.height / 2 - renamedFieldBox.y - renamedFieldBox.height / 2)).toBeLessThan(1);
    expect((await caption.boundingBox())!.x).toBe(fieldBox.x);
  }
  await expect(accountSummary.getByText(/^Вы ·/)).toHaveCount(0);
  for (const id of ["#accounts", '[data-tour="cloud"]']) {
    await settings.locator(`${id} > summary`).click();
  }
  await expect(settings.locator(".data-settings-rows > details[open]")).toHaveCount(3);
  expect(await rowSeparators()).toEqual(expanded);
  await settings.getByRole("switch", { name: "Переносить настройки через Дзен-мани" }).click();
  await expect(accountSummary).toContainText("Настройки на всех устройствах · Включено");
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(0, 0);
    await settings.screenshot({ path: `${process.env.E2E_SHOTS}/shared-account-settings.png` });
    await summary.locator("..").screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/shared-access.png` });
  }
  for (const cardSummary of await settings.locator(".data-settings-rows > details > summary").all()) {
    await cardSummary.click();
  }
  await expect(settings.locator(".data-settings-rows > details[open]")).toHaveCount(0);
  expect(await rowSeparators()).toEqual(collapsed);
  if (process.env.E2E_SHOTS) {
    await page.locator("button[data-theme-mode]").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.mouse.move(0, 0);
    await settings.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/account-statuses.png` });
  }
});
