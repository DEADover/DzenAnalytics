import type { Page } from "@playwright/test";
import { showDirectoryView } from "./directoryViews";
import { test, expect, connectZen, preparePage, readMeta, setPushMode, type FakeZen } from "./harness";
import { MARKERS, REMINDERS } from "./fixtures/zenAccount";
import type { ZenCache } from "../src/lib/zenmoneyCache";

const path = "/settings?tab=operations&dictionary=counterparties";
const api = "https://api.zenmoney.ru/v8/diff/";
const pending = (page: Page) => readMeta<{merges: Record<string, string>; renames: Record<string, string>; created: unknown[]}>(page, "counterpartyEdits");
const cache = (page: Page) => readMeta<ZenCache>(page, "zenmoneyCache");
const deletions = (zen: FakeZen) => zen.pushes.flatMap(p => p.deletion ?? []).map(d => d.id);

async function setup(page: Page, zen: FakeZen, count = 2, withPlan = false) {
  zen.patchFull = diff => {
    const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
    return {
      ...diff,
      ...(withPlan && {reminder: [{...REMINDERS[0], merchant: "m0"}], reminderMarker: []}),
      merchant: ["Магазин", "Универмаг", "Кафе"].map((title, i) => ({
        id: "m" + i, title, user: sample.user, changed: sample.changed,
      })),
      transaction: Array.from({length: count}, (_, i) => ({
        ...sample, id: "t" + i, merchant: "m0", payee: "SHOP " + i, comment: "Покупка " + i,
      })),
    };
  };
  await connectZen(page, path);
  await setPushMode(page, "manual");
  await expect(page.getByLabel("Выбрать Магазин", {exact: true})).toBeVisible();
}

function change(page: Page, action = "merge") {
  return page.evaluate(async action => {
    type Store = typeof import("../src/store/useCounterpartyEditsStore");
    const {useCounterpartyEditsStore} = await (window as unknown as {__store: (n: string) => Promise<Store>})
      .__store("useCounterpartyEditsStore");
    const q = useCounterpartyEditsStore.getState();
    if (action === "planned") await q.applyChanges({
      pairs: [{id: "m0", survivorId: "m1"}],
      mergePlans: {m0: {rules: ["rem-advance"], dates: []}},
    });
    if (action === "merge") await q.merge("m0", "m1");
    if (action === "delete") await q.remove("m2");
    if (action === "rename") await q.rename("m2", "Бистро");
    if (action === "create") await q.addNew({id: "new", title: "Кофейня"});
  }, action);
}

function send(page: Page) {
  return page.evaluate(async () => {
    type Store = {useZenmoneyStore: {getState(): {pushPendingEdits(): Promise<{skipped: {id: string}[]}>}}};
    const {useZenmoneyStore} = await (window as unknown as {__store: (n: string) => Promise<Store>})
      .__store("useZenmoneyStore");
    return useZenmoneyStore.getState().pushPendingEdits();
  });
}

for (const fault of ["пропуск", "старый контрагент", "другой контрагент"] as const) {
  test("неполное подтверждение переноса — " + fault, async ({page, zen}) => {
    await setup(page, zen);
    await change(page);
    const respond = zen.respond.bind(zen);
    zen.respond = (body, token) => {
      const result = respond(body, token);
      if (body.transaction?.length) {
        if (fault === "пропуск") result.transaction = result.transaction.slice(1);
        else result.transaction = result.transaction.map(t => t.id === "t0"
          ? {...t, merchant: fault === "старый контрагент" ? "m0" : "m2"} : t);
      }
      return result;
    };
    const result = await send(page);
    expect(deletions(zen)).toEqual([]);
    expect(result.skipped.map(s => s.id)).toContain("t0");
    expect(await pending(page)).toMatchObject({merges: {m0: "m1"}});
    expect((await cache(page))?.merchants.map(m => m.id)).toContain("m0");
    zen.respond = respond;
    await page.reload();
    await expect(page.getByRole("button", {name: "Отменить объединение"})).toBeVisible();
    await send(page);
    expect(deletions(zen)).toEqual(["m0"]);
    expect(zen.pushes.slice(1).flatMap(p => p.transaction ?? []).map(t => t.id))
      .toEqual(fault === "другой контрагент" ? [] : ["t0"]);
    expect((await pending(page))?.merges).toEqual({});
    expect((await cache(page))?.transactions.find(t => t.id === "t0")?.merchant)
      .toBe(fault === "другой контрагент" ? "m2" : "m1");
  });
}

test("нет сверки — объединение и удаление ждут следующей отправки", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  await change(page, "delete");
  await page.route(api, route => route.request().method() === "POST" && route.request().postDataJSON().serverTimestamp && !route.request().postDataJSON().transaction && !route.request().postDataJSON().deletion
    ? route.fulfill({status: 400, headers: {"access-control-allow-origin": "*"}, json: {}}) : route.fallback());
  await send(page);
  expect(zen.pushStarts).toBe(0);
  expect(await pending(page)).toMatchObject({merges: {m0: "m1"}, deleted: ["m2"]});
  await page.unroute(api);
  await send(page);
  expect(deletions(zen).sort()).toEqual(["m0", "m2"]);
});

test("неподтверждённое создание и старое имя остаются в очереди", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "rename");
  await change(page, "create");
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    result.merchant = result.merchant.filter(m => m.id !== "new").map(m => ({...m, title: "Кафе"}));
    return result;
  };
  await send(page);
  expect(await pending(page)).toMatchObject({created: [{id: "new"}], renames: {m2: "Бистро"}});
  zen.respond = respond;
  await send(page);
  expect((await pending(page))?.created).toEqual([]);
  expect((await pending(page))?.renames).toEqual({});
});

test("сверка подтверждает переименование без повторного запроса на запись", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "rename");
  const merchant = (await cache(page))!.merchants.find(m => m.id === "m2")!;
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    result.merchant = [{...merchant, title: "Бистро", changed: result.serverTimestamp}];
    return result;
  };
  await send(page);
  expect(zen.pushStarts).toBe(0);
  expect((await pending(page))?.renames).toEqual({});
});

test("205 операций, сбой удаления, повторная отправка только удаления", async ({page, zen}) => {
  await setup(page, zen, 205);
  await change(page);
  await page.route(api, route => route.request().method() === "POST" && route.request().postDataJSON().deletion?.length
    ? route.fulfill({status: 422, headers: {"access-control-allow-origin": "*"}, json: {}}) : route.fallback());
  await expect(send(page)).rejects.toThrow();
  expect(zen.pushes.map(p => p.transaction?.length)).toEqual([100, 100, 5]);
  expect(await pending(page)).toMatchObject({merges: {m0: "m1"}});
  await page.unroute(api);
  await send(page);
  expect(deletions(zen)).toEqual(["m0"]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual(Array.from({length: 205}, (_, i) =>
    expect.objectContaining({id: "t" + i, merchant: "m1", payee: "SHOP " + i, comment: "Покупка " + i})));
  expect((await pending(page))?.merges).toEqual({});
});

const review = (page: Page) => page.locator('button[title^="Просмотреть изменения перед отправкой"]');
const undoMerge = (page: Page) => page.getByRole("button", {name: "Отменить объединение"});

test("во время отправки нельзя снять объединение ни в списке, ни в очереди", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  await expect(undoMerge(page)).toBeEnabled();
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route(api, async route => {
    if (route.request().method() === "POST" && route.request().postDataJSON().transaction?.length) await wait;
    await route.fallback();
  });
  const result = send(page);
  try {
    await expect(undoMerge(page)).toBeDisabled();
    await review(page).click();
    const modal = page.getByRole("dialog");
    await expect(modal.getByRole("button", {name: "Откатить все"})).toBeDisabled();
    await expect(modal.getByRole("button", {name: "Откатить", exact: true})).toBeDisabled();
    if (process.env.E2E_SHOTS) await modal.screenshot({path: process.env.E2E_SHOTS + "/cp-sending.png", animations: "disabled"});
  } finally {
    release();
    await result;
  }
  expect(deletions(zen)).toEqual(["m0"]);
  expect((await pending(page))?.merges).toEqual({});
});

test("после отмены и перезагрузки при синхронизации уходит только соседнее переименование", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  await change(page, "rename");
  await undoMerge(page).click();
  await expect.poll(async () => (await pending(page))?.merges).toEqual({});
  await page.reload();
  await expect(page.getByLabel("Выбрать Бистро", {exact: true})).toBeVisible();
  await setPushMode(page, "on-sync");
  await page.locator('button[title^="Синхронизация с Дзен-мани"]').click();
  await expect.poll(async () => (await pending(page))?.renames).toEqual({});
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toMatchObject([{id: "m2", title: "Бистро"}]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
  expect(deletions(zen)).toEqual([]);
});

test("«Восстановить» после отката всей очереди возвращает разные виды правок", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  await change(page, "delete");
  await change(page, "create");
  const original = await pending(page);
  await review(page).click();
  await page.getByRole("dialog").getByRole("button", {name: "Откатить все"}).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await pending(page)).toEqual({renames: {}, created: [], deleted: [], cleanup: {}, merges: {}});
  const notice = page.locator("[data-toast]");
  await notice.getByRole("button", {name: "Восстановить", exact: true}).click();
  await expect(notice).toContainText("Правки восстановлены");
  await expect.poll(() => pending(page)).toEqual(original);
  await page.reload();
  await expect(undoMerge(page)).toBeEnabled();
  expect(await pending(page)).toEqual(original);
  expect(zen.pushStarts).toBe(0);
});

test("новая операция с другого устройства блокирует удаление до переноса", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.transaction?.length) result.transaction = [...result.transaction,
      {...result.transaction[0], id: "phone", merchant: "m0", comment: "Новая покупка"}];
    return result;
  };
  await send(page);
  expect(deletions(zen)).toEqual([]);
  zen.respond = respond;
  await send(page);
  expect(zen.pushes[1].transaction).toMatchObject([{id: "phone", merchant: "m1", comment: "Новая покупка"}]);
  expect(deletions(zen)).toEqual(["m0"]);
});

test("цель объединения удалена с другого устройства — исходные операции не меняются", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.serverTimestamp) result.deletion = [{object: "merchant", id: "m1", stamp: result.serverTimestamp, user: 1}];
    return result;
  };
  const result = await send(page);
  expect(result.skipped.map(s => s.id)).toContain("m0");
  expect(zen.pushStarts).toBe(0);
  await undoMerge(page).click();
  await expect.poll(async () => (await pending(page))?.merges).toEqual({});
});

test("после обрыва сверка снимает только уже выполненные изменения", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  await change(page, "create");
  await change(page, "delete");
  const state = (await cache(page))!;
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.serverTimestamp) {
      result.merchant = [{...state.merchants[0], id: "new", title: "Кофейня"}];
      result.transaction = state.transactions.map(t => ({...t, merchant: "m1"}));
      result.deletion = ["m0", "m2"].map(id => ({object: "merchant", id, stamp: result.serverTimestamp, user: 1}));
    }
    return result;
  };
  await send(page);
  expect(zen.pushStarts).toBe(0);
  expect(await pending(page)).toEqual({renames: {}, created: [], deleted: [], cleanup: {}, merges: {}});
  await page.reload();
  await expect(page.getByLabel("Выбрать Универмаг", {exact: true})).toBeVisible();
  const brands = await page.evaluate(async () => {
    type Data = typeof import("../src/store/useDataStore");
    const w = window as unknown as {__store: (name: string) => Promise<Data>};
    const {useDataStore} = await w.__store("useDataStore");
    return useDataStore.getState().transactionsRaw.map(t => t.brand);
  });
  expect(brands).toEqual(["Универмаг", "Универмаг"]);
});

async function link(page: Page, title = "Кофейня") {
  await page.evaluate(async brand => {
    type Store = {useEditsStore: {getState(): {setEdit(id: string, patch: {brand: string}): Promise<void>}}};
    const {useEditsStore} = await (window as unknown as {__store: (n: string) => Promise<Store>})
      .__store("useEditsStore");
    await useEditsStore.getState().setEdit("t0", {brand});
  }, title);
}

test("нет подтверждения нового контрагента — привязка ждёт, исходная выписка сохраняется", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "create");
  await link(page);
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => ({...respond(body, token), merchant: []});
  await send(page);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
  expect(await readMeta(page, "transactionEdits")).toMatchObject({t0: {brand: "Кофейня"}});
  zen.respond = respond;
  await send(page);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([{id: "t0", merchant: "new", payee: "SHOP 0"}]);
  expect(await readMeta(page, "transactionEdits")).toEqual({});
});

test("подтверждено только создание, повторная попытка не создаёт дубликат", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "create");
  await link(page);
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    result.transaction = result.transaction.map(t => ({...t, merchant: "m0"}));
    return result;
  };
  await send(page);
  expect((await pending(page))?.created).toEqual([]);
  expect(await readMeta(page, "transactionEdits")).toMatchObject({t0: {brand: "Кофейня"}});
  zen.respond = respond;
  await send(page);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toHaveLength(1);
  expect(await readMeta(page, "transactionEdits")).toEqual({});
});

test("после частичного переноса отмена предупреждает и снимает только остаток", async ({page, zen}) => {
  await setup(page, zen);
  await page.getByLabel("Выбрать Магазин", {exact: true}).check();
  await page.getByRole("region", {name: "Массовые действия"}).getByText("Перенести операции").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("region").getByText("Универмаг", {exact: true}).click();
  await dialog.getByText("Перенести и объединить").click();
  await dialog.filter({hasText: "Проверка объединения"}).getByRole("button", {name: "Объединить", exact: true}).click();
  await page.mouse.move(0, 0);
  await expect(undoMerge(page)).toBeEnabled({timeout: 12000});
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.transaction?.length) result.transaction = result.transaction.slice(1);
    return result;
  };
  await send(page);
  await page.reload();
  await undoMerge(page).click();
  await expect(dialog).toContainText("останется 1 операция");
  if (process.env.E2E_SHOTS) await dialog.screenshot({path: process.env.E2E_SHOTS + "/cp-partial.png", animations: "disabled"});
  await page.keyboard.press("Escape");
  expect((await pending(page))?.merges).toEqual({m0: "m1"});
  await undoMerge(page).click();
  await dialog.getByRole("button", {name: "Снять с очереди", exact: true}).click();
  await expect.poll(async () => (await pending(page))?.merges).toEqual({});
  zen.respond = respond;
  await send(page);
  expect(zen.pushes).toHaveLength(1);
  expect(deletions(zen)).toEqual([]);
  expect((await cache(page))?.transactions.map(t => t.merchant)).toEqual(["m0", "m1"]);
});

test("сбой HTTP 500 при переносе — повтор с теми же ID, удаление только после ответа", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  const attempts: string[][] = [];
  await page.route(api, route => {
    if (route.request().method() !== "POST") return route.fallback();
    const rows = route.request().postDataJSON().transaction;
    if (rows?.length) {
      attempts.push(rows.map((t: {id: string}) => t.id));
      if (attempts.length === 1) return route.fulfill({
        status: 500, headers: {"access-control-allow-origin": "*"}, json: {},
      });
    }
    return route.fallback();
  });
  await send(page);
  expect(attempts).toEqual([["t0", "t1"], ["t0", "t1"]]);
  expect(zen.pushes).toHaveLength(2);
  expect(zen.pushes[0].deletion).toBeUndefined();
  expect(deletions(zen)).toEqual(["m0"]);
});

test("два источника — завершается только подтверждённое объединение", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  await page.evaluate(async () => {
    type Store = typeof import("../src/store/useCounterpartyEditsStore");
    const {useCounterpartyEditsStore} = await (window as unknown as {__store: (n: string) => Promise<Store>})
      .__store("useCounterpartyEditsStore");
    await useCounterpartyEditsStore.getState().merge("m2", "m1");
  });
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.transaction?.length) result.transaction = [];
    return result;
  };
  await send(page);
  expect(deletions(zen)).toEqual(["m2"]);
  expect((await pending(page))?.merges).toEqual({m0: "m1"});
});

test("более позднее переименование не теряется во время отправки первой версии", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "rename");
  zen.pushDelayMs = 1200;
  const first = send(page);
  await expect.poll(() => zen.pushStarts).toBe(1);
  await page.evaluate(async () => {
    type Store = typeof import("../src/store/useCounterpartyEditsStore");
    const {useCounterpartyEditsStore} = await (window as unknown as {__store: (n: string) => Promise<Store>})
      .__store("useCounterpartyEditsStore");
    await useCounterpartyEditsStore.getState().rename("m2", "Бистро у парка");
  });
  await first;
  expect((await pending(page))?.renames).toEqual({m2: "Бистро у парка"});
  zen.pushDelayMs = 0;
  await send(page);
  expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.title)).toEqual(["Бистро", "Бистро у парка"]);
  expect((await pending(page))?.renames).toEqual({});
});

async function addPlanForNewMerchant(page: Page) {
  await page.evaluate(async action => {
    type Store = {usePlanActionsStore: {getState(): {put(action: unknown): Promise<void>}}};
    const {usePlanActionsStore} = await (window as unknown as {__store: (n: string) => Promise<Store>})
      .__store("usePlanActionsStore");
    await usePlanActionsStore.getState().put(action);
  }, {
    kind: "create", markerId: "new-plan", date: MARKERS[3].date, title: "Новый план",
    reminder: {...REMINDERS[0], id: "new-plan", merchant: "new"},
    markers: [{...MARKERS[3], id: "new-marker", reminder: "new-plan", merchant: "new"}],
  });
}

test("отложенный ID в новом плане не блокирует переименование, план отправляется после сверки", async ({page, zen}) => {
  await setup(page, zen);
  await mergeIntoNew(page);
  await change(page, "rename");
  await addPlanForNewMerchant(page);
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.forceFetch?.includes("reminder")) {
      result.merchant = [{id:"other", user:1001, changed:result.serverTimestamp, title:"БУКЕТЫ"}];
    }
    return result;
  };
  await send(page);
  expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.id)).toEqual(["m2"]);
  expect(zen.pushes.flatMap(p => p.reminder ?? [])).toEqual([]);
  expect(zen.pushes.flatMap(p => p.reminderMarker ?? [])).toEqual([]);
  expect(await readMeta(page, "planActions")).toHaveProperty("new-plan");
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.forceFetch?.includes("reminder")) {
      result.merchant = [{id:"other", user:1001, changed:result.serverTimestamp, title:"Другой"}];
    }
    return result;
  };
  await send(page);
  expect(zen.pushes.flatMap(p => p.reminder ?? [])).toMatchObject([{id: "new-plan", merchant: "new"}]);
  expect(await readMeta(page, "planActions")).toEqual({});
});

test("нет подтверждения справочника — зависимый план остаётся в очереди до повтора", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "create");
  await link(page);
  await addPlanForNewMerchant(page);
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => ({...respond(body, token), merchant: []});
  await send(page);
  expect(zen.pushes.flatMap(p => p.reminder ?? [])).toEqual([]);
  expect(await readMeta(page, "planActions")).toHaveProperty("new-plan");
  zen.respond = respond;
  await send(page);
  expect(zen.pushes.flatMap(p => p.reminder ?? [])).toMatchObject([{id: "new-plan", merchant: "new"}]);
  expect(await readMeta(page, "planActions")).toEqual({});
});

test("отмена объединения во второй вкладке снимает его и в первой", async ({page, zen, context}) => {
  await setup(page, zen);
  const second = await context.newPage();
  await preparePage(second);
  await second.goto(path);
  await expect(second.getByLabel("Выбрать Магазин", {exact: true})).toBeVisible();
  await change(page);
  await expect(undoMerge(page)).toBeEnabled();
  await undoMerge(second).click();
  await expect(undoMerge(page)).toHaveCount(0);
  await send(page);
  expect(zen.pushStarts).toBe(0);
  expect((await pending(page))?.merges).toEqual({});
});

test("сбой второй порции из 201 операции, перезагрузка и отправка только оставшихся 101", async ({page, zen}) => {
  await setup(page, zen, 201);
  await change(page);
  await page.route(api, route => {
    const req = route.request();
    if (req.method() === "POST" && req.postDataJSON().transaction?.[0]?.id === "t100") {
      return route.fulfill({status: 422, headers: {"access-control-allow-origin": "*"}, json: {}});
    }
    return route.fallback();
  });
  await expect(send(page)).rejects.toThrow();
  expect(zen.pushes.map(p => p.transaction?.length)).toEqual([100]);
  expect(deletions(zen)).toEqual([]);
  await page.unroute(api);
  await page.reload();
  await expect(undoMerge(page)).toBeEnabled();
  await send(page);
  const ids = zen.pushes.flatMap(p => p.transaction ?? []).map(t => t.id);
  expect(ids).toHaveLength(201);
  expect(new Set(ids).size).toBe(201);
  expect(deletions(zen)).toEqual(["m0"]);
});

test("переименование новой записи сохраняет привязку и исходный текст выписки", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "create");
  await link(page);
  await page.getByText("Кофейня", {exact: true}).dblclick();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Название").fill("Кофейня у парка");
  await dialog.getByText("Сохранить").click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Выбрать Кофейня у парка", {exact: true})).toBeVisible();
  await send(page);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([{id: "t0", merchant: "new", payee: "SHOP 0"}]);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toMatchObject([{id: "new", title: "Кофейня у парка"}]);
});

test("очередь не позволяет отменить только создание и оставить привязку без контрагента", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "create");
  await link(page);
  await review(page).click();
  const modal = page.getByRole("dialog");
  const item = modal.locator(".group").filter({hasText: "Кофейня"}).filter({has: page.locator("div[title='Кофейня']")});
  await expect(item.getByRole("button", {name: "Откатить", exact: true})).toBeDisabled();
  await modal.getByRole("button", {name: "Откатить все"}).click();
  await expect(modal).toHaveCount(0);
  await send(page);
  expect(zen.pushStarts).toBe(0);
});

test("откат переименования сохраняет привязку к тому же ID и текст выписки", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "rename");
  await link(page, "Бистро");
  await review(page).click();
  const item = page.getByRole("dialog").locator(".group").filter({hasText: "Переименование"});
  await item.getByRole("button", {name: "Откатить", exact: true}).click();
  await expect.poll(async () => (await pending(page))?.renames).toEqual({});
  await expect.poll(() => readMeta(page, "transactionEdits")).toMatchObject({t0: {brand: "Кафе"}});
  await send(page);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toEqual([]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toMatchObject([{id: "t0", merchant: "m2", payee: "SHOP 0"}]);
});

test("после отката последней правки пустая очередь не сообщает об отправке", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "rename");
  await review(page).click();
  const modal = page.getByRole("dialog");
  await modal.getByRole("button", {name: "Откатить", exact: true}).click();
  await expect(modal).toContainText("Нет изменений для отправки.");
  await expect(modal).not.toContainText(/всё отправлено|ждут отправки/i);
  await expect.poll(async () => (await pending(page))?.renames).toEqual({});
  expect(zen.pushStarts).toBe(0);
  if (process.env.E2E_SHOTS) {
    await modal.screenshot({path:process.env.E2E_SHOTS+"/cp-queue-empty.png",animations:"disabled"});
  }
});

async function mergeIntoNew(page: Page, title = "Букеты") {
  await page.evaluate(async title => {
    type Store = typeof import("../src/store/useCounterpartyEditsStore");
    const {useCounterpartyEditsStore} = await (window as unknown as {__store: (n: string) => Promise<Store>})
      .__store("useCounterpartyEditsStore");
    await useCounterpartyEditsStore.getState().applyChanges({
      newTarget: {id:"new", title},
      pairs: [{id:"m0",survivorId:"new"}, {id:"m1",survivorId:"new"}],
    });
  }, title);
}

test("новая цель переноса — без подтверждения создания нельзя перенести операции или удалить даже пустую запись", async ({page,zen}) => {
  await setup(page,zen);
  await mergeIntoNew(page);
  await review(page).click();
  const item = page.getByRole("dialog").locator(".group").filter({has:page.locator("div[title='Букеты']")});
  await expect(item.getByRole("button",{name:"Откатить", exact:true})).toBeDisabled();
  await page.keyboard.press("Escape");
  const respond = zen.respond.bind(zen);
  zen.respond = (body,token) => ({...respond(body,token),merchant:[]});
  await send(page);
  expect(zen.pushes).toHaveLength(1);
  expect(zen.pushes[0].merchant).toMatchObject([{id:"new",title:"Букеты"}]);
  expect(zen.pushes[0].transaction ?? []).toHaveLength(0);
  expect(deletions(zen)).toEqual([]);
  expect(await pending(page)).toMatchObject({created:[{id:"new"}],merges:{m0:"new",m1:"new"}});
  zen.respond = respond;
  await send(page);
  expect(deletions(zen).sort()).toEqual(["m0","m1"]);
  expect(await pending(page)).toMatchObject({created:[], merges:{}});
});

test("новая цель переноса — сверка недоступна, затем частичное подтверждение и повтор без второго создания",async ({page,zen}) => {
  await setup(page,zen);
  await mergeIntoNew(page);
  await page.route(api, route => route.request().method() === "POST" && !route.request().postDataJSON().merchant &&
    !route.request().postDataJSON().transaction && !route.request().postDataJSON().deletion
    ? route.fulfill({status:400,headers:{"access-control-allow-origin":"*"},json:{}}) : route.fallback());
  const deferred = await send(page);
  expect(zen.pushStarts).toBe(0);
  expect(deferred.skipped).toHaveLength(2);
  expect(deferred.skipped).toEqual(expect.arrayContaining(["m0", "m1"].map(id =>
    expect.objectContaining({ id, reason: expect.stringContaining("отложено до следующей отправки") })
  )));
  expect(await pending(page)).toMatchObject({created:[{id:"new"}],merges:{m0:"new",m1:"new"}});
  await page.unroute(api);
  const respond = zen.respond.bind(zen);
  zen.respond = (body,token) => {
    const result = respond(body,token);
    if (body.transaction?.length) result.transaction = result.transaction.slice(1);
    return result;
  };
  await send(page);
  expect(deletions(zen)).toEqual(["m1"]);
  expect(await pending(page)).toMatchObject({created:[],merges:{m0:"new"}});
  zen.respond = respond;
  await send(page);
  expect(deletions(zen).sort()).toEqual(["m0","m1"]);
  expect(zen.pushes.flatMap(p=>p.merchant ?? [])).toHaveLength(1);
  expect((await cache(page))?.transactions.map(t=>t.merchant)).toEqual(["new","new"]);
  expect(await pending(page)).toMatchObject({created:[],merges:{}});
});

test("успешная сверка обнаружила новый план — причина относится к контрагенту, а не к операции", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.forceFetch?.includes("reminder")) {
      result.reminder = [{...REMINDERS[0], id: "later", merchant: "m0"}];
      result.reminderMarker = [];
    }
    return result;
  };
  const result = await send(page);
  expect(result.skipped).toEqual([{id: "m0", reason: expect.stringContaining("Связанные планы изменились")}]);
  expect(zen.pushStarts).toBe(0);
  expect(await pending(page)).toMatchObject({merges: {m0: "m1"}});
});

test("после сбоя сверки все переносы заблокированы новыми планами — пустая цель не отправляется", async ({page, zen}) => {
  await setup(page, zen);
  await mergeIntoNew(page);
  await page.route(api, route => route.request().method() === "POST"
    ? route.fulfill({status: 400, headers: {"access-control-allow-origin": "*"}, json: {}})
    : route.fallback());
  const first = await send(page);
  expect(first.skipped).toHaveLength(2);
  expect(await readMeta(page, "zenmoneyPendingIssues") ?? {}).toEqual({});
  await page.unroute(api);
  await page.reload();
  await expect(review(page)).toBeVisible();
  for (const merchant of ["m0", "m1"]) {
    zen.cloudReminders.push({...REMINDERS[0], id: "plan-" + merchant, merchant});
  }
  await change(page, "rename");
  const blocked = await send(page);
  expect(blocked.skipped).toHaveLength(2);
  expect(await readMeta(page, "zenmoneyPendingIssues") ?? {}).toEqual({});
  expect(deletions(zen)).toEqual([]);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
  expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.id)).toEqual(["m2"]);
  expect(await pending(page)).toMatchObject({created: [{id:"new"}], merges: {m0:"new", m1:"new"}, renames:{}});
});

test("новый план блокирует один из двух переносов — второй получает общую цель", async ({page, zen}) => {
  await setup(page, zen);
  await mergeIntoNew(page);
  zen.cloudReminders.push({...REMINDERS[0], id: "later", merchant: "m1"});
  const result = await send(page);
  expect(result.skipped.map(s => s.id)).toEqual(["m1"]);
  expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.id)).toEqual(["new"]);
  expect(deletions(zen)).toEqual(["m0"]);
  expect((await cache(page))?.transactions.map(t => t.merchant)).toEqual(["new", "new"]);
  expect(await pending(page)).toMatchObject({created: [], merges: {m1: "new"}});
});

test("новое написание имени заблокированного источника не создаёт дубль", async ({page, zen}) => {
  await setup(page, zen);
  await mergeIntoNew(page, "УНИВЕРМАГ");
  zen.cloudReminders.push({...REMINDERS[0], id: "later", merchant: "m1"});
  const result = await send(page);
  expect(zen.pushStarts).toBe(0);
  expect(result.skipped.map(s => s.id).sort()).toEqual(["m0", "m1"]);
  expect(await pending(page)).toMatchObject({created: [{id:"new"}], merges:{m0:"new",m1:"new"}});
  await review(page).click();
  const modal = page.getByRole("dialog");
  for (const name of ["Магазин", "Универмаг"]) {
    const row = modal.locator(".group").filter({has: page.locator('div[title="' + name + '"]')});
    await row.getByRole("button", {name:"Откатить", exact:true}).click();
    await expect(row).toHaveCount(0);
    if (name === "Магазин") expect((await pending(page))?.created).toHaveLength(1);
  }
  await page.keyboard.press("Escape");
  expect(await pending(page)).toMatchObject({created:[], merges:{}});
  await send(page);
  expect(zen.pushStarts).toBe(0);
});

for (const state of ["переименована", "создана", "не записана"]) {
  test("автоповтор после 503 сверяет создание цели — запись " + state, async ({page, zen}) => {
    const renamed = state === "переименована";
    await setup(page, zen);
    await mergeIntoNew(page);
    let attempts = 0;
    let reads = 0;
    await page.route(api, route => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON();
      const headers = {"access-control-allow-origin":"*"};
      if (body.merchant?.length && ++attempts === 1) {
        return route.fulfill({status:503, headers, json:{}});
      }
      if (attempts && !body.merchant?.length && !body.transaction?.length && !body.deletion?.length) {
        reads++;
        const result = zen.respond(body);
        result.merchant = state === "не записана" ? [] : [{id:"new", user:1001, changed:result.serverTimestamp,
          title:renamed ? "Имя с телефона" : "Букеты"}];
        return route.fulfill({status:200, headers, json:result});
      }
      return route.fallback();
    });
    if (renamed) await expect(send(page)).rejects.toThrow(/контрагент/i);
    else await send(page);
    expect(reads).toBeGreaterThan(0);
    expect(attempts).toBe(state === "не записана" ? 2 : 1);
    expect(deletions(zen).sort()).toEqual(renamed ? [] : ["m0","m1"]);
    if (renamed) {
      expect(zen.pushStarts).toBe(0);
      expect((await pending(page))?.merges).toEqual({m0:"new",m1:"new"});
    }
  });
}

for (const draft of [true, false]) {
  test("отложенный ID не блокирует независимое переименование, черновик " + draft, async ({page, zen}) => {
    await setup(page, zen);
    await mergeIntoNew(page);
    await change(page, "rename");
    const sample = (await cache(page))!.transactions[0];
    await page.evaluate(async ({draft, sample}) => {
      type Stores = typeof import("../src/store/useDraftsStore") & typeof import("../src/store/useEditsStore");
      const w = window as unknown as {__store: (name:string) => Promise<Stores>};
      if (draft) {
        const {useDraftsStore} = await w.__store("useDraftsStore");
        await useDraftsStore.getState().addMany([{...sample,id:"extra",merchant:"new"}]);
      } else {
        const {useEditsStore} = await w.__store("useEditsStore");
        await useEditsStore.getState().setEditEach({t1:{brand:"Букеты"}}, "user", "new");
      }
    }, {draft, sample});
    const respond = zen.respond.bind(zen);
    zen.respond = (body, token) => {
      const result = respond(body, token);
      if (body.forceFetch?.includes("reminder")) {
        result.merchant = [{id:draft ? "new" : "other", user:1001, changed:result.serverTimestamp,
          title:draft ? "Имя с телефона" : "БУКЕТЫ"}];
      }
      return result;
    };
    const result = await send(page);
    expect(result.skipped.map(s => s.id)).toContain(draft ? "extra" : "t1");
    expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
    expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.id)).toEqual(["m2"]);
    expect(deletions(zen)).toEqual([]);
    expect(await readMeta(page, draft ? "pendingTransactions" : "transactionEdits")).toHaveProperty(draft ? "extra" : "t1");
  });
}

test("синхронизация не подтверждает привязку по одному имени тёзки", async ({page, zen}) => {
  await setup(page, zen);
  await page.evaluate(async () => {
    type Store = typeof import("../src/store/useEditsStore");
    const {useEditsStore} = await (window as unknown as {__store: (name:string) => Promise<Store>})
      .__store("useEditsStore");
    await useEditsStore.getState().setEditEach({t0:{brand:"Кафе"}, t1:{brand:"Кафе"}}, "user", "m2");
  });
  const respond = zen.respond.bind(zen);
  const transactions = (await cache(page))!.transactions;
  zen.respond = (body, token) => {
    const result = respond(body,token);
    result.merchant = [{id:"other", user:1001, changed:result.serverTimestamp, title:"Кафе"}];
    result.transaction = transactions.map(t => ({...t, changed:result.serverTimestamp, merchant:t.id === "t0" ? "other" : "m2"}));
    return result;
  };
  await page.evaluate(async () => {
    type Store = typeof import("../src/store/useZenmoneyStore");
    const {useZenmoneyStore} = await (window as unknown as {__store: (name:string) => Promise<Store>})
      .__store("useZenmoneyStore");
    await useZenmoneyStore.getState().sync({force:false});
  });
  expect(await readMeta(page,"transactionEdits")).toEqual({t0:{brand:"Кафе"}});
  expect(await readMeta(page,"transactionEditBases")).toMatchObject({
    t0: {brand:{selectedMerchantId:"m2"}, conflict:{cloud:{brand:"Кафе"}}},
  });
  expect(zen.pushStarts).toBe(0);
});

for (const rename of [false, true]) {
  test("«Без привязки» сохраняет ID цели при совпадении имён, переименование " + rename, async ({page, zen}) => {
    zen.patchFull = diff => {
      const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
      return {...diff,
        merchant: ["Магазин","Универмаг","Кафе"].map((title,i) =>
          ({id:"m"+i,title,user:sample.user,changed:sample.changed})),
        transaction: ["m0","m1",null].map((merchant,i) => ({...sample,id:"t"+i,merchant,
          payee:i === 2 ? "Букеты" : "SHOP "+i,originalPayee:i === 2 ? "Букеты" : "SHOP "+i})),
      };
    };
    await connectZen(page,path);
    await setPushMode(page,"manual");
    await expect(page.getByLabel("Выбрать Магазин",{exact:true})).toBeVisible();
    await mergeIntoNew(page);
    await showDirectoryView(page,"Без привязки");
    await page.getByRole("button",{name:"Привязать «Букеты» к «Букеты»"}).click();
    await page.getByRole("dialog").getByRole("button",{name:/^Привязать /}).click();
    await expect.poll(() => readMeta(page,"transactionEdits"),{timeout:12000}).toMatchObject({t2:{brand:"Букеты"}});
    let confirmed = false;
    const respond = zen.respond.bind(zen);
    zen.respond = (body,token) => {
      const r = respond(body,token);
      if (body.forceFetch?.includes("reminder")) {
        const item = {id:"aaa",user:1001,changed:r.serverTimestamp,title:"Букеты"};
        r.merchant = confirmed ? [item,{...item,id:"new"}] : [item];
      }
      return r;
    };
    await send(page);
    expect(zen.pushStarts).toBe(0);
    await page.reload();
    await expect(review(page)).toBeVisible();
    if (rename) {
      await showDirectoryView(page,"Все контрагенты");
      await page.getByText("Букеты",{exact:true}).last().dblclick();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Название").fill("Лавка");
      await dialog.getByText("Сохранить").click();
      await expect(dialog).toHaveCount(0);
      expect((await pending(page))?.created).toMatchObject([{id:"new",title:"Лавка"}]);
    } else confirmed = true;
    await send(page);
    const moved = zen.pushes.flatMap(p => p.transaction ?? []);
    expect(moved.map(t => [t.id,t.merchant]).sort()).toEqual([["t0","new"],["t1","new"],["t2","new"]]);
    expect(await readMeta(page, "transactionEdits")).toEqual({});
    expect(deletions(zen).sort()).toEqual(["m0","m1"]);
  });
}

test("новое написание имени разрешено, если одноимённый источник уходит", async ({page, zen}) => {
  await setup(page, zen);
  await mergeIntoNew(page, "УНИВЕРМАГ");
  const result = await send(page);
  expect(result.skipped).toEqual([]);
  expect(deletions(zen).sort()).toEqual(["m0", "m1"]);
  expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.title)).toEqual(["УНИВЕРМАГ"]);
});

test("переименованная после потери ответа цель не перезаписывается при повторе", async ({page, zen}) => {
  await setup(page, zen);
  await mergeIntoNew(page);
  const respond = zen.respond.bind(zen);
  let title = "Цветочная лавка";
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.forceFetch?.includes("reminder")) {
      result.merchant = [{id:"new", user:1001, changed:result.serverTimestamp, title}];
    }
    return result;
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await send(page);
    expect(zen.pushStarts).toBe(0);
    expect(result.skipped.map(s => s.id).sort()).toEqual(["m0","m1"]);
    expect(await pending(page)).toMatchObject({created:[{id:"new"}],merges:{m0:"new",m1:"new"}});
  }
  // После восстановления выбранного имени перенос не создаёт получателя повторно.
  title = "Букеты";
  expect((await send(page)).skipped).toEqual([]);
  expect(zen.pushes.flatMap(p => p.merchant ?? [])).toEqual([]);
  expect(deletions(zen).sort()).toEqual(["m0","m1"]);
  expect(await pending(page)).toMatchObject({created:[], merges:{}});
});

for (const title of ["Букеты", "БУКЕТЫ"]) {
  test("при конфликте имён привязка ждёт, независимое переименование уходит — " + title, async ({page, zen}) => {
    await setup(page, zen);
    await mergeIntoNew(page);
    await link(page, "Букеты");
    await change(page, "rename");
    const respond = zen.respond.bind(zen);
    zen.respond = (body, token) => {
      const result = respond(body, token);
      if (body.forceFetch?.includes("reminder")) {
        result.merchant = [{id:"remote", user:1001, changed:result.serverTimestamp, title}];
      }
      return result;
    };
    const result = await send(page);
    expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
    expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.id)).toEqual(["m2"]);
    expect(deletions(zen)).toEqual([]);
    expect(result.skipped.map(s => s.id).sort()).toEqual(["m0","m1","t0"]);
    expect(await pending(page)).toMatchObject({created:[{id:"new"}],merges:{m0:"new",m1:"new"},renames:{}});
    expect(await readMeta(page, "zenmoneyPendingIssues")).toHaveProperty("t0");
    // После перезагрузки правка остаётся привязана к исходному намерению.
    await page.reload();
    await expect(review(page)).toBeVisible();
    await send(page);
    expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
    expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.id)).toEqual(["m2"]);
    expect((await pending(page))?.merges).toEqual({m0:"new",m1:"new"});
  });
}

test("одноимённая цель с другого устройства не создаёт дубль и не подменяет выбранный ID", async ({page, zen}) => {
  await setup(page, zen);
  await mergeIntoNew(page);
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.forceFetch?.includes("reminder")) {
      result.merchant = [{id:"remote", user:1001, changed:result.serverTimestamp, title:"БУКЕТЫ"}];
    }
    return result;
  };
  const result = await send(page);
  expect(zen.pushStarts).toBe(0);
  expect(result.skipped).toHaveLength(2);
  expect(await pending(page)).toMatchObject({created:[{id:"new"}],merges:{m0:"new",m1:"new"}});
});

test("план появился между переносом операций и удалением дубля", async ({page, zen}) => {
  await setup(page, zen);
  await change(page);
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.transaction?.length) result.reminder = [{...REMINDERS[0], id:"later", merchant:"m0"}];
    return result;
  };
  const result = await send(page);
  expect(zen.pushes[0].transaction?.length).toBe(2);
  expect(deletions(zen)).toEqual([]);
  expect(result.skipped.map(s => s.id)).toContain("m0");
  expect((await pending(page))?.merges).toEqual({m0:"m1"});
});

test("план остался у источника при повторной сверке — удаление запрещено", async ({page, zen}) => {
  await setup(page, zen, 0, true);
  await change(page, "planned");
  const respond = zen.respond.bind(zen);
  let reads = 0;
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.forceFetch?.includes("reminder")) {
      reads++;
      result.reminder = [{...REMINDERS[0], merchant: "m0"}];
      result.reminderMarker = [];
    }
    return result;
  };
  await send(page);
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(zen.pushes.flatMap(p => p.reminder ?? [])).toContainEqual(expect.objectContaining({merchant:"m1"}));
  expect(deletions(zen)).toEqual([]);
  expect(await pending(page)).toMatchObject({merges: {m0: "m1"}});
});

for (const stage of ["merchant", "transaction", "deletion"] as const) {
  test("HTTP 503 на этапе " + stage + " — изменение с телефона останавливает перенос", async ({page, zen}) => {
    await setup(page, zen);
    if (stage === "merchant") await mergeIntoNew(page);
    else await change(page);
    const original = (await cache(page))!.transactions[0];
    let failed = false;
    let checked = false;
    await page.route(api, route => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON();
      const headers = {"access-control-allow-origin":"*"};
      if (!failed && body[stage]?.length) {
        failed = true;
        return route.fulfill({status:503, headers, json:{}});
      }
      if (!failed || body.transaction?.length || body.merchant?.length || body.deletion?.length) {
        return route.fallback();
      }
      checked = true;
      const result = zen.respond(body);
      if (stage === "merchant") {
        result.merchant = [{id:"new", title:"Букеты", user:original.user, changed:result.serverTimestamp}];
      }
      // К моменту удаления у источника уже появилась новая операция.
      result.transaction = [{...original, id:stage === "deletion" ? "incoming" : original.id,
        changed:result.serverTimestamp, comment:"С телефона"}];
      return route.fulfill({status:200, headers, json:result});
    });
    await expect(send(page)).rejects.toThrow(/изменил|изменён|изменилась/i);
    expect(checked).toBe(true);
    expect(deletions(zen)).toEqual([]);
    if (stage !== "deletion") expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
    expect((await pending(page))?.merges.m0).toBe(stage === "merchant" ? "new" : "m1");
  });
}

test("ответ на создание получателя приносит правку операции с телефона", async ({page, zen}) => {
  await setup(page, zen);
  await mergeIntoNew(page);
  const original = (await cache(page))!.transactions[0];
  const respond = zen.respond.bind(zen);
  zen.respond = (body, token) => {
    const result = respond(body, token);
    if (body.merchant?.length) {
      result.transaction = [{...original, changed:result.serverTimestamp, comment:"С телефона"}];
    }
    return result;
  };
  await expect(send(page)).rejects.toThrow(/изменилась/i);
  expect(zen.pushes.flatMap(p => p.transaction ?? [])).toEqual([]);
  expect(deletions(zen)).toEqual([]);
  expect((await pending(page))?.merges.m0).toBe("new");
  expect((await cache(page))?.transactions.find(t => t.id === original.id)?.comment).toBe("С телефона");
});

test("нет сверки — независимое переименование не снимает удаление неизвестной даты плана", async ({page, zen}) => {
  await setup(page, zen);
  await change(page, "rename");
  await page.evaluate(async () => {
    type Store = typeof import("../src/store/usePlannedDeletionsStore");
    const {usePlannedDeletionsStore} = await (window as unknown as {__store: (name:string) => Promise<Store>})
      .__store("usePlannedDeletionsStore");
    await usePlannedDeletionsStore.getState().remove({id:"missing", date:"2026-01-01", title:"План", wholePlan:false});
  });
  await page.route(api, route => route.request().method() === "POST" && !route.request().postDataJSON().merchant
    ? route.fulfill({status:400, headers:{"access-control-allow-origin":"*"}, json:{}}) : route.fallback());
  await send(page);
  expect(zen.pushes.flatMap(p => p.merchant ?? []).map(m => m.id)).toEqual(["m2"]);
  expect(await readMeta(page,"plannedDeletions")).toHaveProperty("missing");
  await page.unroute(api);
  await send(page);
  expect(await readMeta(page,"plannedDeletions")).toEqual({});
});
