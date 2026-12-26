import type { Page } from "@playwright/test";
import { test, expect, connectZen, setPushMode, FAKE_TOKEN, readMeta } from "./harness";

const winter = new Date("2026-12-26T12:00:00+03:00");
const settings = "/settings?tab=interface";

test("колпак загружается без запроса картинки, снег и иней остаются на самой шапке", async ({ page }) => {
  await page.clock.setFixedTime(winter);
  await page.addInitScript(() => localStorage.setItem("dzen.theme", "dark"));
  await page.route("**/*new-year-*.svg*", route =>
    route.request().resourceType() === "image"
      ? route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
      : route.fallback()
  );
  await connectZen(page, settings);
  const bar = page.locator(".app-header");
  await expect(bar.locator(".new-year-snow")).toBeVisible();
  await expect(bar.locator(".new-year-snow")).toHaveAttribute("aria-hidden", "true");
  const hat = await bar.locator(".header-logo:visible").evaluate(async el => {
    const img = new Image();
    img.src = getComputedStyle(el, "::after").backgroundImage.slice(5, -2);
    await img.decode();
    return img.naturalWidth;
  });
  expect(hat).toBeGreaterThan(0);
  // Снежная кромка внизу, во всю ширину шапки. На дорожках кнопок нет украшений.
  const decor = await bar.evaluate(el => {
    const rim = getComputedStyle(el, "::before");
    const frost = getComputedStyle(el, "::after");
    return {
      width: parseFloat(rim.width),
      barWidth: el.clientWidth,
      bottom: rim.bottom,
      frost: frost.maskImage,
      tracksClear: [...el.querySelectorAll(".seg-track")].every(track =>
        ["::before", "::after"].every(pseudo => getComputedStyle(track, pseudo).content === "none")
      ),
    };
  });
  expect(decor.width).toBeCloseTo(decor.barWidth, 0);
  expect(decor.bottom).toBe("0px");
  expect(decor.frost).not.toBe("none");
  expect(decor.tracksClear).toBe(true);
  for (const media of [{ forcedColors: "active" }, { forcedColors: "none", media: "print" }] as const) {
    await page.emulateMedia(media);
    await expect(bar.locator(".new-year-snow")).toBeHidden();
    expect(await bar.evaluate(el => [
      getComputedStyle(el, "::before").display,
      getComputedStyle(el, "::after").display,
      getComputedStyle(el.querySelector(".header-logo")!, "::after").display,
    ])).toEqual(["none", "none", "none"]);
  }
});

test("при мелком шрифте колпак целиком остаётся в шапке", async ({ page }) => {
  await page.clock.setFixedTime(winter);
  await connectZen(page, "/");
  const bar = page.locator(".app-header.new-year");
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const size of [10, 12, 14]) {
      await page.evaluate(px => { document.documentElement.style.fontSize = px + "px"; }, size);
      const top = await bar.locator(".header-logo:visible").evaluate(el =>
        el.getBoundingClientRect().top + parseFloat(getComputedStyle(el, "::after").top)
      );
      expect(top, `${width}px, шрифт ${size}px`).toBeGreaterThanOrEqual(0);
    }
  }
});

async function connectWithPendingEdit(page: Page, path = "/") {
  await page.clock.setFixedTime(winter);
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await page.evaluate(async () => {
    type Store = { useEditsStore: { getState(): { setEdit(id: string, patch: { comment: string }): Promise<void> } } };
    const load = (window as unknown as { __store(name: string): Promise<Store> }).__store;
    await (await load("useEditsStore")).useEditsStore.getState().setEdit("t0", { comment: "Зима" });
    await document.fonts.ready;
  });
  await expect(page.getByTitle(/^Просмотреть изменения перед отправкой/)).toHaveText("1");
}

async function enableFiltersButton(page: Page) {
  await page.evaluate(async () => {
    type Display = typeof import("../src/store/useDisplayStore");
    const load = (window as unknown as { __store(name: string): Promise<Display> }).__store;
    await (await load("useDisplayStore")).useDisplayStore.getState().setFiltersMode("button");
  });
  await expect(page.locator('[data-tour="filters-toggle"]')).toBeVisible();
}

test("без подключения крупные кнопки не перекрывают логотип", async ({ page }) => {
  await page.clock.setFixedTime(winter);
  await page.goto("/transactions");
  const bar = page.locator(".app-header.new-year");
  await expect(bar).toBeVisible();
  await enableFiltersButton(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
  for (const width of [320, 361, 375, 768]) {
    await page.setViewportSize({ width, height: 700 });
    const logo = (await bar.locator(".header-logo:visible").boundingBox())!;
    const controls = (await bar.locator('.seg-track:has([data-tour="filters-toggle"])').boundingBox())!;
    expect(logo.x + logo.width, `ширина ${width}px`).toBeLessThanOrEqual(controls.x);
  }
});

async function setupNarrowHeader(page: Page) {
  await page.setViewportSize({ width: 320, height: 700 });
  await connectWithPendingEdit(page, "/transactions");
  await enableFiltersButton(page);
  await expect(page.locator('[data-tour="filters-toggle"]')).toBeEnabled();
}

test("на ширине 320 пикселей меню доступно с фильтрами и очередью отправки", async ({ page }) => {
  await setupNarrowHeader(page);
  const bar = page.locator(".app-header");
  const menu = bar.getByRole("button", { name: "Меню", exact: true });
  const checkMenu = async () => {
    expect(await bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(menu).toBeInViewport({ ratio: 1 });
    await menu.click();
    await page.getByRole("button", { name: "Закрыть меню" }).click();
  };
  await expect(bar.locator(".new-year-snow")).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await bar.screenshot({ path: process.env.E2E_SHOTS + "/winter-narrow.png", animations: "disabled" });
    await page.screenshot({ path: process.env.E2E_SHOTS + "/winter-narrow-page.png", animations: "disabled" });
  }
  await checkMenu();
  await page.clock.setFixedTime(new Date("2027-01-15T12:00:00+03:00"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(bar.locator(".new-year-snow")).toHaveCount(0);
  await checkMenu();
  await page.evaluate(() => { document.documentElement.style.fontSize = "30px"; });
  const track = bar.locator('[data-tour="sync"] .seg-track');
  await expect(track.locator(":scope > div:visible")).toHaveCount(0);
  await checkMenu();
});

test("при переносе кнопок статус помещается между меню и фильтрами, а после 401 доступна навигация", async ({ page, zen }) => {
  await setupNarrowHeader(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(async () => {
    const profiles = await import(/* @vite-ignore */ "/src/lib/profiles.ts" as string);
    profiles.addProfile("Работа");
    const { useSlicesStore } = await import(/* @vite-ignore */ "/src/store/useSlicesStore.ts" as string);
    await useSlicesStore.getState().add("Длинное название второго разреза");
    // Удерживаем очередь так же, как при синхронизации в другой вкладке.
    await new Promise<void>(ready => {
      void navigator.locks.request("dzenanalytics-zen:default", () => {
        ready();
        return new Promise<void>(done => window.addEventListener("unlock", () => done(), { once: true }));
      });
    });
  });
  const bar = page.locator(".app-header");
  const menu = bar.getByRole("button", { name: "Меню", exact: true });
  await expect(bar.locator('[data-tour="account-switcher"]')).toBeVisible();
  await expect(bar.locator('[aria-label^="Разрез данных"]')).toBeVisible();
  zen.rejected.add(FAKE_TOKEN);
  try {
    await bar.getByTitle(/^Синхронизация с Дзен-мани \(только изменения\)/).click();
    const status = bar.getByRole("status").filter({ hasText: "Ожидает синхронизации" });
    await expect(status).toBeVisible();
    const toggle = bar.locator('[data-tour="filters-toggle"]');
    await toggle.click();
    const additional = page.getByTitle("Дополнительные фильтры");
    await expect(additional).toBeVisible();
    const box = (await menu.boundingBox())!;
    const notice = (await status.boundingBox())!;
    expect(notice.y).toBeGreaterThanOrEqual(box.y + box.height);
    expect(notice.y + notice.height).toBeLessThanOrEqual((await additional.boundingBox())!.y);
    await toggle.click();
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event("unlock")));
  }
  // После 401 добавляется кнопка входа. Даже при крупном шрифте она и меню доступны.
  await page.evaluate(() => { document.documentElement.style.fontSize = "20px"; });
  await expect(bar.getByTitle(/^Дзен-мани вернул HTTP 401/)).toBeInViewport({ ratio: 1 });
  await expect(menu).toBeInViewport({ ratio: 1 });
  expect(await bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await menu.click();
  await page.getByRole("button", { name: "Закрыть меню" }).click();
  await page.setViewportSize({ width: 1024, height: 800 });
  const nav = bar.locator('[data-tour="nav"]');
  await expect(nav.getByRole("link", { name: "Главная", exact: true })).toBeInViewport();
  await nav.locator('[data-tour="more"]').click();
  await expect(page.locator('[data-tour="more-edit"]')).toBeVisible();
});

test("снежинки не просвечивают под кнопками при неотправленных изменениях", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await connectWithPendingEdit(page);
  const panel = page.locator('[data-tour="sync"] .seg-track').first();
  await expect(panel).toHaveClass(/sync-pending/);
  await expect(panel.locator("[aria-busy]")).toHaveAttribute("aria-busy", "false");
  const box = (await panel.boundingBox())!;
  // Сравниваем только внутреннюю область, без скруглённых углов и тени.
  const clip = { x: box.x + 10, y: box.y + 6, width: box.width - 20, height: box.height - 12 };
  const frame = async (ms: number) => {
    const layers = await page.locator(".new-year-snow").evaluate((el, time) => {
      const animations = el.getAnimations({ subtree: true });
      for (const layer of animations) {
        layer.pause();
        layer.currentTime = time;
      }
      return animations.length;
    }, ms);
    expect(layers).toBe(2);
    // На снимке оставляем фон панели в её фактическом размере. Цвет и
    // сглаживание значков могут меняться независимо от снега.
    return page.screenshot({ clip, style: '[data-tour="sync"] .seg-track > * { visibility: hidden !important }' });
  };
  const first = await frame(0);
  expect((await frame(2300)).equals(first)).toBe(true);
});

test("выключатель сохраняется, меню не сдвигается, уменьшение движения останавливает снег", async ({ page }) => {
  await page.clock.setFixedTime(winter);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await connectZen(page, settings);
  const toggle = page.getByRole("switch", { name: "Новогоднее оформление" });
  const header = page.getByRole("banner");
  const snow = header.locator(".new-year-snow");
  await expect(toggle).toBeChecked();
  await expect(snow).toBeVisible();
  expect(await snow.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  const layout = () => header.evaluate(h =>
    [h, ...h.querySelectorAll("a, button")].filter(el => el.getClientRects().length)
      .map(el => el.getBoundingClientRect().toJSON())
  );
  const before = await layout();
  if (process.env.E2E_SHOTS) {
    await page.locator("#new-year").screenshot({ path: process.env.E2E_SHOTS + "/winter-toggle.png" });
  }
  await toggle.click();
  await expect(snow).toHaveCount(0);
  await expect(header.locator(".new-year")).toHaveCount(0);
  expect(await header.locator(".header-logo:visible").evaluate(el => getComputedStyle(el, "::after").content)).toBe("none");
  expect(await layout()).toEqual(before);
  const savedDecor = () => readMeta<{ newYearDecor?: boolean }>(page, "displaySettings").then(s => s?.newYearDecor);
  await expect.poll(savedDecor).toBe(false);
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(snow).toHaveCount(0);
  await toggle.click();
  await expect(snow).toBeVisible();
  await expect.poll(savedDecor).toBe(true);
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(snow).toBeVisible();
});

test("снег движется за кнопками на телефоне и компьютере, в обеих темах", async ({ page }) => {
  await page.clock.setFixedTime(winter);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("dzen.theme", "light"));
  await connectZen(page, "/");
  const header = page.getByRole("banner");
  const snow = header.locator(".new-year-snow");
  await expect(snow).toBeVisible();
  await expect(snow).toHaveCSS("pointer-events", "none");
  await expect(snow).toHaveCSS("z-index", "-1");
  const positions = () => snow.evaluate(el => ["::before", "::after"].map(pseudo =>
    new DOMMatrix(getComputedStyle(el, pseudo).transform).m42
  ));
  const checkMotion = async () => {
    const start = await positions();
    await expect.poll(async () => (await positions()).every((y, i) => y !== start[i])).toBe(true);
  };
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 1024, 1280, 768, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const home = header.getByRole("link", { name: "На главную" });
    await expect(home).toBeVisible();
    expect(await home.evaluate(el => getComputedStyle(el, "::after").backgroundImage)).not.toBe("none");
    await expect(snow).toBeVisible();
    if (width === 1440 || width === 320) await checkMotion();
    expect(await header.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.E2E_SHOTS) {
      await header.screenshot({ path: process.env.E2E_SHOTS + "/winter-" + width + ".png", animations: "disabled" });
      if (width === 1440) await page.screenshot({ path: process.env.E2E_SHOTS + "/winter-page.png", animations: "disabled" });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator("button[data-theme-mode]").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await checkMotion();
  await page.mouse.move(10, 300);
  if (process.env.E2E_SHOTS) {
    await page.waitForFunction(() => !document.documentElement.dataset.vt);
    await header.screenshot({ path: process.env.E2E_SHOTS + "/winter-dark.png", animations: "disabled" });
  }
});

test("оформление включается в полночь и исчезает после праздников при возврате на вкладку", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-14T23:58:00+03:00") });
  await connectZen(page, settings);
  const snow = page.locator(".new-year-snow");
  await expect(page.getByRole("switch", { name: "Новогоднее оформление" })).toBeChecked();
  await page.clock.pauseAt(new Date("2026-12-14T23:59:59+03:00"));
  await expect(snow).toHaveCount(0);
  await page.clock.fastForward(1000);
  await expect(snow).toBeVisible();
  await page.clock.setSystemTime(new Date("2027-01-15T00:00:00+03:00"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(snow).toHaveCount(0);
});

test("перевод часов через границу сезона учитывается даже без смены вкладки", async ({ page }) => {
  await page.clock.install({ time: new Date("2027-01-14T22:00:00+03:00") });
  await connectZen(page, "/");
  const snow = page.locator(".new-year-snow");
  await expect(snow).toBeVisible();
  await page.clock.setSystemTime(new Date("2027-01-15T01:00:00+03:00"));
  await page.clock.fastForward(60_000);
  await expect(snow).toHaveCount(0);
  await page.clock.setSystemTime(new Date("2027-01-14T22:00:00+03:00"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(snow).toBeVisible();
});
