import { showDirectoryView, viewButton } from "./directoryViews";
import { test, expect, connectZen, setPushMode } from "./harness";
import { NOW } from "./fixtures/zenAccount";
import type { Page } from "@playwright/test";

const path = "/settings?tab=operations&dictionary=counterparties";
const bind = (page: Page) => page.getByRole("region", { name: "Массовые действия" }).getByRole("button", { name: "Привязать", exact: true });
const dialog = (page: Page) => page.getByRole("dialog");
const approve = (page: Page) => dialog(page).getByRole("button", { name: /^(Привязать |Создать и привязать)/ });

async function pending(page: Page) {
  return page.evaluate(async () => {
    type Store = { getState: () => { created: unknown[]; edits: Record<string, unknown> } };
    const load = (window as unknown as { __store: (n: string) => Promise<Record<string, Store>> }).__store;
    const { useCounterpartyEditsStore } = await load("useCounterpartyEditsStore");
    const { useEditsStore } = await load("useEditsStore");
    return [useCounterpartyEditsStore.getState().created.length, Object.keys(useEditsStore.getState().edits).length];
  });
}

for (const hideActions of [false, true]) {
  test("одинаковые варианты привязки не дублируются " + (hideActions ? "без столбца действий" : "при массовом выборе"), async ({ page, zen }) => {
    const names = hideActions ? ["Кофейня"] : ["Кофейня", "Книжная лавка"];
    zen.patchFull = diff => {
      const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
      return {
        ...diff,
        merchant: names.map((title, i) => ({ id: "m" + i, title, user: sample.user, changed: sample.changed })),
        transaction: names.map((payee, i) => ({ ...sample, id: "t" + i, payee, originalPayee: payee, merchant: null })),
      };
    };
    if (hideActions) {
      await connectZen(page, "/settings?tab=interface");
      const setting = page.getByRole("switch", { name: "Скрыть столбец действий" });
      await setting.click();
      await expect(setting).toBeChecked();
      await page.goto(path);
    } else {
      await connectZen(page, path);
    }
    await showDirectoryView(page, "Без привязки");
    await page.getByLabel("Выделить все", { exact: true }).check();
    const panel = page.getByRole("region", { name: "Массовые действия" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("button")).toHaveCount(2);
    await bind(page).click();
    await expect(dialog(page).getByRole("button", {name:"По именам"})).toHaveCount(0);
    await expect(dialog(page).getByRole("button", {name:"К одному"})).toHaveAttribute("aria-pressed","true");
    await dialog(page).getByRole("button", {name:"Из таблицы"}).click();
    for (const name of names) await expect(dialog(page)).toContainText(name);
    await dialog(page).getByRole("button", { name: "Отмена" }).click();
    expect(await pending(page)).toEqual([0, 0]);
  });
}

test("привязка всех: компактный предпросмотр и отмена до записи даже в режиме Авто", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {
      ...diff,
      merchant: [{ id: "shop", title: "Пятёрочка", user: sample.user, changed: sample.changed }],
      transaction: Array.from({ length: 2000 }, (_, i) => ({
        ...sample, id: "adopt-" + i, payee: i < 10 ? "Пятёрочка" : "Магазин " + (i % 100),
      })),
    };
  };
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await showDirectoryView(page, "Без привязки");
  await page.getByLabel("Выделить все", { exact: true }).check();
  await bind(page).click();
  await dialog(page).getByRole("button", {name:"Из таблицы"}).click();
  await expect(dialog(page)).not.toContainText(/Новых контрагентов:|Уже есть в справочнике:/);
  await expect(dialog(page)).not.toContainText(/таймер|отсчёт|отправ|Дзен-мани/i);
  await expect(dialog(page).getByRole("row").filter({hasText:"Пятёрочка"})).toContainText("Есть в справочнике");
  await expect(dialog(page).getByRole("row").filter({hasText:"Магазин 10"})).toContainText("Создадим");
  await expect(approve(page)).toHaveText(/Привязать 2\s000 операций/);
  if (process.env.E2E_SHOTS) {
    await dialog(page).screenshot({ path: process.env.E2E_SHOTS + "/adopt.png", animations: "disabled" });
  }
  await dialog(page).getByRole("button", { name: "Отмена" }).click();
  expect(await pending(page)).toEqual([0, 0]);
  await bind(page).click();
  await dialog(page).getByRole("button", {name:"Из таблицы"}).click();
  await approve(page).click();
  const undo = page.getByRole("button", { name: "Отменить", exact: true });
  await undo.hover();
  await page.waitForTimeout(2500);
  expect(await pending(page)).toEqual([0, 0]);
  await undo.click();
  await expect(page.getByText("Отменено", { exact: true })).toBeVisible();
  await page.waitForTimeout(2200);
  expect(await pending(page)).toEqual([0, 0]);
  expect(zen.pushStarts).toBe(0);
});

test("привязка из строки показывает получателя, контрагента и число операций без предупреждений", async ({page, zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,
      merchant: [{id:"shop", title:"Магнит", user:sample.user, changed:sample.changed}],
      transaction: Array.from({length:20}, (_,i) => ({
        ...sample, id:"free-"+i, payee:"MAGNIT", originalPayee:"MAGNIT", merchant:null,
      })),
    };
  };
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await showDirectoryView(page, "Без привязки");
  await page.getByRole("button", {name:"Привязать «MAGNIT» к «Магнит»"}).click();
  const modal = dialog(page);
  await expect(modal.getByRole("definition")).toHaveText(["MAGNIT", "20 операций", "Магнит", "Есть в справочнике"]);
  await expect(modal).not.toContainText(/таймер|отсчёт|отправ|Дзен-мани/i);
  await expect(approve(page)).toHaveText("Привязать 20 операций");
  for (const width of [1280, 320]) {
    await page.setViewportSize({width, height:640});
    await expect(approve(page)).toBeInViewport({ratio:1});
    const cancel = modal.getByRole("button", {name:"Отмена"});
    await expect.poll(async () => (await cancel.boundingBox())?.y === (await approve(page).boundingBox())?.y).toBe(true);
    if (process.env.E2E_SHOTS) await modal.screenshot({path:process.env.E2E_SHOTS + "/binding-review-" + width + ".png", animations:"disabled"});
  }
  await modal.getByRole("button", {name:"Отмена"}).click();
  await expect(modal).toHaveCount(0);
  expect(await pending(page)).toEqual([0, 0]);
  expect(zen.pushStarts).toBe(0);
});

test("выбранные получатели: после отсчёта привязаны только их операции", async ({ page, zen }) => {
  await connectZen(page, path);
  await setPushMode(page, "auto");
  await showDirectoryView(page, "Без привязки");
  await page.getByLabel("Выбрать «Ресторан»", { exact: true }).click();
  await page.getByRole("button", { name: /^Создать контрагента «Ресторан»/ }).click();
  await expect(approve(page)).toHaveText("Создать и привязать");
  await expect(dialog(page).getByRole("definition")).toHaveText(["Ресторан", "1 операция", "Ресторан", "Создадим"]);
  await expect(dialog(page)).not.toContainText(/таймер|отсчёт|отправ|Дзен-мани/i);
  if (process.env.E2E_SHOTS) {
    await dialog(page).screenshot({ path: process.env.E2E_SHOTS + "/binding-default.png", animations: "disabled" });
  }
  await approve(page).click();
  await page.mouse.move(0, 0);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length, {timeout: 15000}).toBe(1);
  const merchants = zen.pushes.flatMap(p => p.merchant ?? []);
  expect(merchants.map(m => m.title)).toEqual(["Ресторан"]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])[0].merchant).toBe(merchants[0].id);
});

for (const seconds of [0, 1, 3, 10]) {
  test(`привязка из строки учитывает настройку таймера после перезагрузки, секунд — ${seconds}`, async ({ page, zen }) => {
    await connectZen(page, "/settings?tab=interface");
    const slider = page.getByRole("slider", { name: "Таймер отмены" });
    await expect(slider).toHaveValue("5");
    await slider.press(seconds === 10 ? "End" : "Home");
    if (seconds !== 10) for (let i = 0; i < seconds; i++) await slider.press("ArrowRight");
    await expect(slider).toHaveValue(String(seconds));
    await setPushMode(page, seconds === 0 ? "auto" : seconds === 3 ? "off" : seconds === 1 ? "on-sync" : "manual");
    await page.goto(path);
    await showDirectoryView(page, "Без привязки");
    await page.getByRole("button", { name: "Создать контрагента «Ресторан» и привязать к нему операции" }).click();
    const modal = dialog(page);
    await expect(modal.getByRole("definition")).toHaveText(["Ресторан", "1 операция", "Ресторан", "Создадим"]);
    await expect(modal).not.toContainText(/таймер|отсчёт|отправ|синхронизац|на этом устройстве|в очереди/i);
    if (process.env.E2E_SHOTS) {
      await modal.screenshot({path: process.env.E2E_SHOTS + "/binding-" + seconds + ".png", animations: "disabled"});
    }
    await approve(page).click();
    await page.mouse.move(0, 0);
    const toast = page.locator("[data-toast]");
    if (seconds === 0) {
      await expect(toast).toContainText("Привязана 1 операция", {timeout: 3000});
      await expect(toast.getByRole("timer")).toHaveCount(0);
      await expect(toast.getByRole("button", { name: "Отменить" })).toHaveCount(0);
      await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length).toBe(1);
      return;
    }
    await expect(toast.getByRole("timer")).toHaveAttribute("data-countdown", String(seconds));
    if (seconds === 1) {
      await expect(toast).toContainText("Привязана 1 операция", {timeout: 4000});
      expect(await pending(page)).toEqual([1, 1]);
    } else {
      await toast.getByRole("button", { name: "Отменить" }).click();
      await expect(toast).toContainText("Отменено");
      expect(await pending(page)).toEqual([0, 0]);
    }
    expect(zen.pushStarts).toBe(0);
  });
}

for (const create of [false, true]) {
  test("общий контрагент для разных получателей — " + (create ? "создать один раз" : "выбрать из справочника"), async ({ page, zen }) => {
    zen.patchFull = diff => {
      const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
      return {
        ...diff,
        merchant: ["Маяк", "Кафе", "Кафе", "Пекарня"].map((title, i) => ({ id: "m" + i, title, user: sample.user, changed: sample.changed })),
        transaction: ["Пекарня", "Булочная", "Пекарня", "Пекарня №2", "Аптека"].map((payee, i) =>
          ({ ...sample, id: "t" + i, payee, originalPayee: payee, merchant: null })),
      };
    };
    await connectZen(page, path);
    await setPushMode(page, "auto");
    await showDirectoryView(page, "Без привязки");
    for (const name of ["Пекарня", "Булочная", "Пекарня №2"]) {
      await page.getByLabel("Выбрать «" + name + "»", { exact: true }).check();
    }
    const panel = page.getByRole("region", { name: "Массовые действия" });
    const one = dialog(page).getByRole("button", { name: "К одному" });
    const field = dialog(page).getByRole("combobox", { name: "Общий контрагент" });
    if (!create) await page.setViewportSize({width:390,height:740});
    const suffix = create ? "" : "-mobile";
    await expect(panel).toContainText("4 операции");
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.E2E_SHOTS) await panel.screenshot({path: process.env.E2E_SHOTS + "/payees" + suffix + ".png", animations:"disabled"});
    await bind(page).click();
    await expect(one).toHaveAttribute("aria-pressed", "true");
    await expect(approve(page)).toBeDisabled();
    const results = dialog(page).locator("tbody td:nth-child(3)");
    await expect(results).toHaveText(["—", "—", "—"]);
    // Подсказки фильтруются сразу, промежуточный текст не попадает в строки.
    await page.clock.install({ time: NOW });
    await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
    await field.fill("мая");
    await expect(page.getByRole("option", {name:"Маяк"})).toBeAttached();
    await expect(results).toHaveText(["—", "—", "—"]);
    await expect(approve(page)).toBeDisabled();
    await page.clock.fastForward(299);
    await expect(approve(page)).toBeDisabled();
    await page.clock.fastForward(1);
    await expect(results).toHaveText(Array(3).fill(/мая.*Создадим/));
    await expect(approve(page)).toBeEnabled();
    // Выбор из подсказок сразу отменяет отложенный ввод.
    await field.fill("ма");
    await page.getByRole("option", {name:"Маяк"}).click();
    await expect(results).toHaveText(Array(3).fill(/Маяк.*Есть в справочнике/));
    await expect(approve(page)).toBeEnabled();
    // Пока виден прежний контрагент, подтвердить замену нельзя.
    await field.fill("Пекарня");
    await field.press("Escape");
    await page.clock.fastForward(200);
    await expect(results).toHaveText(Array(3).fill(/Маяк.*Есть в справочнике/));
    await expect(approve(page)).toBeDisabled();
    if (create) {
      // Обычный locator.click() дождался бы доступности кнопки.
      const box = (await approve(page).boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(dialog(page)).toBeVisible();
    } else {
      await field.press("Tab");
    }
    await expect(results).toHaveText(Array(3).fill(/Пекарня.*Есть в справочнике/));
    await expect(approve(page)).toBeEnabled();
    await field.fill("Ещё одно имя");
    await dialog(page).getByTitle("Очистить", {exact:true}).click();
    await page.clock.fastForward(300);
    await expect(results).toHaveText(["—", "—", "—"]);
    await expect(approve(page)).toBeDisabled();
    await field.fill("Кафе");
    await page.clock.resume();
    await expect(approve(page)).toBeDisabled();
    await expect(results).toHaveText(["—", "—", "—"]);
    await field.fill("Новое имя");
    await field.press("Tab");
    await dialog(page).getByRole("button", {name:"Отмена"}).click();
    expect(await pending(page)).toEqual([0, 0]);
    await bind(page).click();
    await expect(one).toHaveAttribute("aria-pressed", "true");
    await expect(dialog(page).getByRole("row")).toHaveCount(4);
    await expect(dialog(page)).not.toContainText("Аптека");
    if (create) {
      await field.fill("  Хлебный дом  ");
      await field.press("Tab");
      await expect(approve(page)).toHaveText("Создать и привязать");
    } else {
      await field.fill("мая");
      await page.getByRole("option", {name:"Маяк"}).click();
      await expect(approve(page)).toHaveText("Привязать 4 операции");
    }
    await expect(results).toHaveText(Array(3).fill(create ? /Хлебный дом.*Создадим/ : /Маяк.*Есть в справочнике/));
    await expect(approve(page)).toBeInViewport({ratio:1});
    if (process.env.E2E_SHOTS) await dialog(page).screenshot({path: process.env.E2E_SHOTS + "/payees-dialog" + suffix + ".png",animations:"disabled"});
    await approve(page).click();
    await page.mouse.move(0, 0);
    await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length, {timeout: 15000}).toBe(4);
    const merchants = zen.pushes.flatMap(p => p.merchant ?? []);
    expect(merchants.map(m => m.title)).toEqual(create ? ["Хлебный дом"] : []);
    const sent = zen.pushes.flatMap(p => p.transaction ?? []);
    expect(sent.map(t => t.id).sort()).toEqual(["t0", "t1", "t2", "t3"]);
    expect([...new Set(sent.map(t => t.merchant))]).toEqual([create ? merchants[0].id : "m0"]);
  });
}

test("массовая привязка охватывает все 648 строк и сохраняет выбор при отмене", async ({page, zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    const titles = Array.from({length: 648}, (_, i) => i === 0 ? "Булочная у дома" : "Точка " + String(i).padStart(3, "0"));
    return {...diff,
      merchant: titles.slice(0, 96).map((title, i) => ({id:"cp" + i, title, user:sample.user, changed:sample.changed})),
      transaction: titles.map((payee, i) => ({...sample, id:"tx" + i, payee, originalPayee:payee, merchant:null})),
    };
  };
  await connectZen(page,path);
  await viewButton(page).click();
  const menu = page.getByRole("menu",{ name:"Что показать в справочнике" });
  await expect(menu.getByRole("menuitemradio",{name:/Все контрагенты.*96/})).toBeVisible();
  await expect(menu.getByRole("menuitemradio",{name:/Без привязки.*648 получателей/})).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await menu.locator("..").screenshot({path:process.env.E2E_SHOTS + "/views-counts.png",animations:"disabled"});
  }
  await page.keyboard.press("Escape");
  await showDirectoryView(page, "Без привязки");
  await page.getByLabel("Выделить все", {exact:true}).check();
  const panel = page.getByRole("region", {name:"Массовые действия"});
  await expect(panel).toContainText("648 получателей");
  await expect(panel.getByRole("button")).toHaveCount(2);
  await expect(bind(page)).toBeVisible();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({width,height:780});
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.E2E_SHOTS) await panel.screenshot({path:process.env.E2E_SHOTS + "/selection-" + width + ".png",animations:"disabled"});
  }
  await bind(page).click();
  await dialog(page).getByRole("button",{name:"Из таблицы"}).click();
  await expect(approve(page)).toHaveText("Привязать 648 операций");
  const changes = dialog(page).getByRole("region", {name:"Изменения"});
  await expect(changes.getByRole("row")).toHaveCount(649);
  await expect(changes.getByText("Есть в справочнике", {exact:true})).toHaveCount(96);
  expect(await changes.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.E2E_SHOTS) await dialog(page).screenshot({path:process.env.E2E_SHOTS + "/preview-320.png",animations:"disabled"});
  await expect(dialog(page).getByRole("button",{name:"По именам"})).toHaveCount(0);
  await expect(changes.getByText("Создадим", {exact:true})).toHaveCount(552);
  await expect(approve(page)).toHaveText("Привязать 648 операций");
  await dialog(page).getByRole("button",{name:"К одному"}).click();
  await expect(changes.getByRole("row")).toHaveCount(649);
  await dialog(page).getByRole("combobox").fill("  БУЛОЧНАЯ  У  ДОМА ");
  await expect(approve(page)).toHaveText("Привязать 648 операций");
  await dialog(page).getByRole("combobox").press("Tab");
  await dialog(page).getByRole("button",{name:"Из таблицы"}).click();
  await expect(approve(page)).toHaveText("Привязать 648 операций");
  await dialog(page).getByRole("button",{name:"К одному"}).click();
  await expect(dialog(page).getByRole("combobox")).toHaveValue("  БУЛОЧНАЯ  У  ДОМА ");
  await page.keyboard.press("Escape");
  const clear = panel.getByRole("button", {name:"Снять выделение"});
  await expect(clear).toHaveAttribute("title", "Снять выделение (Esc)");
  await clear.click();
  await expect(panel).toHaveCount(0);
  expect(await pending(page)).toEqual([0, 0]);
  expect(zen.pushStarts).toBe(0);
});

test("без подсказок «Из таблицы» показывает все строки и не создаёт дубли при нескольких совпадениях", async ({page, zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,
      merchant: ["Кафе", "Кафе"].map((title,i) => ({id:"cp" + i, title, user:sample.user, changed:sample.changed})),
      transaction: ["Кафе", "Кондитерская"].map((payee,i) =>
        ({...sample, id:"tx" + i, payee, originalPayee:payee, merchant:null, comment:""})),
    };
  };
  await connectZen(page,path);
  await showDirectoryView(page, "Без привязки");
  await page.getByLabel("Выделить все", {exact:true}).check();
  await bind(page).click();
  const box = dialog(page);
  await expect(box.getByRole("button",{name:"По именам"})).toHaveCount(0);
  await expect(box.getByRole("button",{name:"К одному"})).toHaveAttribute("aria-pressed","true");
  await box.getByRole("button",{name:"Из таблицы"}).click();
  await expect(box.getByRole("row").filter({hasText:"Кондитерская"})).toContainText("Создадим");
  await expect(box.getByRole("row").filter({hasText:"Кафе"})).toContainText("Несколько совпадений");
  await expect(approve(page)).toBeDisabled();
  await page.setViewportSize({width:320,height:740});
  const field = box.getByRole("button",{name:/Контрагент для «Кафе»/});
  await field.click();
  const search = page.getByPlaceholder("Поиск по справочнику…");
  const menu = page.locator("[data-popover-surface]").filter({has:search});
  await search.fill("КАФЕ");
  await expect(menu.getByRole("button",{name:/Создать/})).toHaveCount(0);
  await search.press("Enter");
  await expect(menu).toBeVisible();
  await search.fill("Кафе на площади");
  const create = menu.getByRole("button",{name:"Создать «Кафе на площади»"});
  await expect(create).toBeInViewport({ratio:1});
  await create.click();
  await expect(field).toContainText("Создадим");
  await expect(approve(page)).toBeEnabled();
  await box.getByRole("button",{name:"К одному"}).click();
  await box.getByRole("combobox").fill("Кафе на площади");
  await expect(approve(page)).toBeEnabled();
  await box.getByRole("button",{name:"Отмена"}).click();
  expect(await pending(page)).toEqual([0, 0]);
});

test("при сравнении способов привязки переключатель остаётся на месте", async ({page, zen}) => {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,
      merchant: ["Ozon", "ВкусВилл"].map((title,i) => ({id:"cp" + i, title, user:sample.user, changed:sample.changed})),
      transaction: Array.from({length:133}, (_,i) => {
        const payee = i < 82 ? "YM*OZON" : "VKUSVILL 3879";
        return {...sample, id:"tx" + i, payee, originalPayee:payee, merchant:null, comment:""};
      }),
    };
  };
  await connectZen(page,path);
  await setPushMode(page,"manual");
  await showDirectoryView(page, "Без привязки");
  await page.getByLabel("Выделить все", {exact:true}).check();
  const panel = page.getByRole("region", {name:"Массовые действия"});
  await expect(panel).toContainText("133 операции");
  if (process.env.E2E_SHOTS) await panel.screenshot({path:process.env.E2E_SHOTS + "/bind-133.png",animations:"disabled"});
  await bind(page).click();
  const box = dialog(page);
  const methods = box.getByRole("group",{name:"Способ привязки"});
  await expect(methods.getByRole("button")).toHaveText(["К одному", "Из таблицы"]);
  await expect(methods.getByRole("button",{name:"К одному"})).toHaveAttribute("aria-pressed","true");
  await methods.getByRole("button",{name:"Из таблицы"}).click();
  await expect(box.getByText("Есть в справочнике",{exact:true})).toHaveCount(2);
  await expect(approve(page)).toHaveText("Привязать 133 операции");
  if (process.env.E2E_SHOTS) await box.screenshot({path:process.env.E2E_SHOTS + "/preview-133.png",animations:"disabled"});
  await box.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const top = async () => (await methods.boundingBox())!.y;
  const before = await top();
  for (const name of ["К одному", "Из таблицы"]) {
    await methods.getByRole("button",{name}).click();
    if (name === "К одному") {
      const field = box.getByRole("combobox");
      await field.fill("OZON");
      await field.press("Tab");
      await expect(box).not.toContainText(/Выбор в отдельных строках|Из справочника —/);
      await expect(box.locator("tbody td:nth-child(3)")).toHaveText([/Ozon.*Есть в справочнике/, /Ozon.*Есть в справочнике/]);
      if (process.env.E2E_SHOTS) await box.screenshot({path:process.env.E2E_SHOTS + "/common-133.png",animations:"disabled"});
    }
    await expect(box).not.toContainText(/таймер|отсчёт|отправ|в очереди/i);
    expect(await top()).toBeCloseTo(before, 0);
    await expect(approve(page)).toBeInViewport({ratio:1});
  }
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(page.getByLabel("Выделить все", {exact:true})).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.getByLabel("Выделить все", {exact:true})).not.toBeChecked();
  expect(await pending(page)).toEqual([0, 0]);
});

test("Из таблицы — все 174 операции шести получателей, три новых контрагента", async ({page, zen}) => {
  const payees = ["Пекарня", "Кафе у дома", "Книжная лавка", "VKUSVILL 3879", "Маяк", "МТС"];
  const merchants = ["ВкусВилл", "Маяк", "МТС"];
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {...diff,
      merchant: merchants.map((title,i) => ({id:"shop-" + i, title, user:sample.user, changed:sample.changed})),
      transaction: [32,31,30,28,27,26].flatMap((count,i) => Array.from({length:count}, (_,j) => ({
        ...sample, id:`purchase-${i}-${j}`, payee:payees[i], originalPayee:payees[i], merchant:null, comment:"",
      }))),
    };
  };
  await connectZen(page,path);
  await setPushMode(page,"auto");
  await showDirectoryView(page, "Без привязки");
  // Даже без подсказки точное совпадение в строке должно сохраниться.
  await page.getByRole("button",{name:"Контрагент для «Маяк» — Маяк"}).click();
  await page.getByText("Снять выбор",{exact:true}).click();
  await page.getByLabel("Выделить все", {exact:true}).check();
  await bind(page).click();
  const box = dialog(page);
  await box.getByRole("button",{name:"Из таблицы"}).click();
  await expect(box).toContainText("6 получателей · 174 операции");
  await expect(box.getByRole("row")).toHaveCount(7);
  await expect(box.getByText("Создадим",{exact:true})).toHaveCount(3);
  await expect(box.getByText("Есть в справочнике",{exact:true})).toHaveCount(3);
  await expect(approve(page)).toHaveText("Привязать 174 операции");
  if (process.env.E2E_SHOTS) await box.screenshot({path:process.env.E2E_SHOTS + "/table-174.png",animations:"disabled"});
  expect(await pending(page)).toEqual([0,0]);
  await approve(page).click();
  await page.mouse.move(0,0);
  await expect.poll(() => zen.pushes.flatMap(p => p.transaction ?? []).length, {timeout:15000}).toBe(174);
  const added = zen.pushes.flatMap(p => p.merchant ?? []);
  expect(added.map(m => m.title).sort()).toEqual(payees.slice(0,3).sort());
  const ids = payees.map((name,i) => i < 3 ? added.find(m => m.title === name)!.id : "shop-" + (i-3));
  const sent = zen.pushes.flatMap(p => p.transaction ?? []);
  expect(sent.every(t => t.merchant === ids[payees.indexOf(t.payee!)])).toBe(true);
  await expect(page.getByText("Нет получателей без привязки.")).toBeVisible();
});
