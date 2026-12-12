/**
 * Обвязка сквозных тестов: поддельный Дзен-мани, остановленные часы и
 * доступ к сторам приложения.
 *
 * Тесты не ходят в сеть ВООБЩЕ: `/v8/diff/` отвечает выдуманным аккаунтом
 * (`fixtures/zenAccount.ts`), курсы ЦБ — постоянной таблицей, всё остальное
 * за пределами localhost обрывается. Настоящих токенов здесь нет и быть не
 * должно: подключение идёт под заведомо фальшивым.
 *
 * Отправки (push) сервер записывает в `zen.pushes` — по ним тест проверяет,
 * что именно ушло бы в облако.
 */
import { test as base, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { NOW, fullDiff } from "./fixtures/zenAccount";
import type { ZenDiffResponse, ZenTransaction } from "../src/lib/zenmoney";

/** Тело запроса к `/v8/diff/`: метка плюс то, что клиент отправляет. */
export type DiffBody = Partial<Omit<ZenDiffResponse, "serverTimestamp">> & {
  serverTimestamp: number;
  currentClientTimestamp: number;
  forceFetch?: string[];
};

const ENTITY_KEYS = [
  "transaction",
  "account",
  "tag",
  "merchant",
  "budget",
  "reminder",
  "reminderMarker",
  "deletion",
] as const;

/** Заведомо фальшивый токен: поддельный сервер принимает любой, кроме
 *  отмеченных в `rejected`. */
export const FAKE_TOKEN = "e2e-fake-token";

export class FakeZen {
  private stamp = Math.floor(NOW.getTime() / 1000);
  /** Все запросы с данными — то, что приложение отправило в облако. */
  readonly pushes: DiffBody[] = [];
  /** Сколько раз приложение скачивало изменения. */
  pulls = 0;
  /** Сколько отправок дошло до сервера — считая те, что ещё не получили ответ. */
  pushStarts = 0;
  /** Задержка ответа на отправку, мс: чтобы успеть что-то сделать «по ходу». */
  pushDelayMs = 0;
  /** Сколько скачиваний дошло до сервера — считая те, что ещё ждут ответа. */
  pullStarts = 0;
  /** Задержки ответов на скачивания, мс, по одной на запрос, по порядку. */
  pullDelays: number[] = [];
  /** Операции, удалённые «на другом устройстве»: уедут со следующим скачиванием. */
  cloudDeletes: string[] = [];
  /** Изменения напоминаний с другого устройства для следующей обычной синхронизации. */
  cloudReminders: NonNullable<DiffBody["reminder"]> = [];
  /**
   * Операции, изменённые «на другом устройстве»: уедут со следующим
   * скачиванием — поля поверх выдуманной операции, `changed` — когда, в
   * секундах (по умолчанию «сейчас» по часам сервера).
   */
  cloudEdits: { id: string; patch: Partial<ZenTransaction> }[] = [];
  /** Подправить выдуманный аккаунт под тест — до подключения. */
  patchFull: ((diff: ZenDiffResponse) => ZenDiffResponse) | null = null;
  /** Токены, которые сервер больше не принимает (ответ 401). */
  readonly rejected = new Set<string>();
  /** Чей токен: id пользователя. Не указан — пользователь выдуманного аккаунта. */
  readonly owners = new Map<string, number>();

  respond(body: DiffBody, token = FAKE_TOKEN): ZenDiffResponse {
    this.stamp += 1;
    // Как настоящий сервер: forceFetch «user» возвращает пользователей
    // аккаунта, которому принадлежит токен.
    const users = body.forceFetch?.includes("user")
      ? fullDiff(this.stamp).user.map((u) => ({ ...u, id: this.owners.get(token) ?? u.id }))
      : [];
    const sent = ENTITY_KEYS.some((k) => (body[k]?.length ?? 0) > 0);
    if (sent) {
      this.pushes.push(body);
      // Как настоящий сервер: возвращает принятые сущности, кроме удалений.
      return {
        serverTimestamp: this.stamp,
        instrument: [],
        account: body.account ?? [],
        tag: body.tag ?? [],
        merchant: body.merchant ?? [],
        transaction: body.transaction ?? [],
        user: [],
        budget: body.budget ?? [],
        reminder: body.reminder ?? [],
        reminderMarker: body.reminderMarker ?? [],
      };
    }
    this.pulls += 1;
    if (body.serverTimestamp === 0) {
      const diff = fullDiff(this.stamp);
      return this.patchFull ? this.patchFull(diff) : diff;
    }
    const deletion = this.cloudDeletes.map((id) => ({
      id,
      object: "transaction" as const,
      stamp: this.stamp,
      user: fullDiff(this.stamp).user[0]!.id,
    }));
    this.cloudDeletes = [];
    const base = this.cloudEdits.length > 0 ? fullDiff(this.stamp).transaction : [];
    const transaction = this.cloudEdits.flatMap(({ id, patch }) => {
      const t = base.find((x) => x.id === id);
      return t ? [{ ...t, changed: this.stamp, ...patch }] : [];
    });
    this.cloudEdits = [];
    return {
      serverTimestamp: this.stamp,
      instrument: [],
      account: [],
      tag: [],
      merchant: [],
      transaction,
      user: users,
      ...(this.cloudReminders.length ? { reminder: this.cloudReminders.splice(0) } : {}),
      ...(deletion.length > 0 ? { deletion } : {}),
    };
  }
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "POST, GET, OPTIONS",
};

/** Курс ЦБ на любой день — одна и та же таблица. */
const CBR_DAY = JSON.stringify({
  Date: `${NOW.toISOString().slice(0, 10)}T11:30:00+03:00`,
  Valute: {
    USD: { CharCode: "USD", Nominal: 1, Value: 90 },
    EUR: { CharCode: "EUR", Nominal: 1, Value: 98 },
  },
});


/** Несколько изолированных профилей могут работать с одним тестовым сервером. */
export async function setupFakeZen(context: BrowserContext, zen: FakeZen) {
  // Знакомство запускается само при первых данных и закрыло бы экран
  // в каждом тесте — считаем его уже показанным. Тест обучения снимает это.
  await context.addInitScript(() => {
    if (!localStorage.getItem("dzenanalytics:tour")) {
      localStorage.setItem("dzenanalytics:tour", JSON.stringify({ done: [], welcomed: true }));
    }
  });
  // Прокрутка страницы в тестах — мгновенная. В приложении она плавная
  // (`scroll-behavior: smooth`), и Playwright, прокручивая элемент в видимую
  // область перед кликом, запускал такую же: клик приходился на ещё едущую
  // страницу. Меню, привязанное к кнопке, от этого открывалось и тут же
  // закрывалось — его кнопка сдвинулась. Локально этого не видно, в CI тест
  // «окна разделения и создания» падал через раз: там кнопку сначала
  // перекрывала шапка, и Playwright прокручивал страницу несколько раз подряд.
  await context.addInitScript(() => {
    const instant = () => {
      const style = document.createElement("style");
      style.textContent = "html{scroll-behavior:auto!important}";
      document.head.appendChild(style);
    };
    if (document.head) instant();
    else document.addEventListener("DOMContentLoaded", instant, { once: true });
  });
  // Порядок важен: Playwright проверяет маршруты с последнего добавленного.
  await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, (route) => route.abort());
  await context.route("https://www.cbr-xml-daily.ru/**", (route) =>
    route.fulfill({ status: 200, headers: CORS, contentType: "application/json", body: CBR_DAY })
  );
  await context.route("https://api.zenmoney.ru/v8/diff/", async (route) => {
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: CORS });
    }
    const body = route.request().postDataJSON() as DiffBody;
    const token = (route.request().headers()["authorization"] ?? "").replace(/^Bearer\s+/i, "");
    if (zen.rejected.has(token)) {
      return route.fulfill({
        status: 401,
        headers: CORS,
        contentType: "application/json",
        body: JSON.stringify({ error: { message: "Unauthorized" } }),
      });
    }
    if (ENTITY_KEYS.some((k) => (body[k]?.length ?? 0) > 0)) {
      zen.pushStarts += 1;
      if (zen.pushDelayMs > 0) await new Promise((r) => setTimeout(r, zen.pushDelayMs));
    } else {
      zen.pullStarts += 1;
      const delay = zen.pullDelays.shift() ?? 0;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    }
    return route.fulfill({
      status: 200,
      headers: CORS,
      contentType: "application/json",
      body: JSON.stringify(zen.respond(body, token)),
    });
  });
}

export const test = base.extend<{ zen: FakeZen }>({
  // `auto`: подделка включается в КАЖДОМ тесте, даже если он её не просит, —
  // иначе запросы тихо уходили бы на настоящий api.zenmoney.ru.
  zen: [async ({ context }, use) => {
    const zen = new FakeZen();
    await setupFakeZen(context, zen);
    await use(zen);
  }, { auto: true }],
  page: async ({ page }, use) => {
    await preparePage(page);
    await use(page);
  },
});

/**
 * Подготовить страницу: остановленные часы и доступ к сторам. Фикстура `page`
 * делает это сама; вторую вкладку того же аккаунта тест готовит этим вызовом.
 */
export async function preparePage(page: Page): Promise<void> {
  await page.clock.setFixedTime(NOW);
  // Доступ к сторам — тем же экземплярам, что у приложения. Адрес модуля
  // прямой: в тестах нет горячей замены, и `?t=…` к нему не прилипает.
  // (Искать его в Resource Timing нельзя — часы Playwright подменяют
  // `performance`, и список ресурсов пуст.)
  await page.addInitScript(() => {
    (window as unknown as { __store: (name: string) => Promise<unknown> }).__store = (name) =>
      import(/* @vite-ignore */ `/src/store/${name}.ts`);
  });
}

export { expect };

/** Открыть приложение и подключить выдуманный аккаунт Дзен-мани. */
export async function connectZen(page: Page, path = "/"): Promise<void> {
  await page.goto(path);
  await page.getByRole("banner").waitFor();
  await page.evaluate(async (token) => {
    type ZenStore = {
      useZenmoneyStore: {
        getState: () => {
          loaded: boolean;
          hydrate: () => Promise<void>;
          saveToken: (t: string) => Promise<void>;
          sync: (o: { force: boolean }) => Promise<unknown>;
        };
      };
    };
    const store = (window as unknown as { __store: (n: string) => Promise<ZenStore> }).__store;
    const { useZenmoneyStore } = await store("useZenmoneyStore");
    if (!useZenmoneyStore.getState().loaded) await useZenmoneyStore.getState().hydrate();
    await useZenmoneyStore.getState().saveToken(token);
    await useZenmoneyStore.getState().sync({ force: true });
  }, FAKE_TOKEN);
  // Синхронизация раскладывает данные по сторам асинхронно — ждём ленту.
  await page.waitForFunction(async () => {
    type DataStore = { useDataStore: { getState: () => { transactions: unknown[] } } };
    const store = (window as unknown as { __store: (n: string) => Promise<DataStore> }).__store;
    const { useDataStore } = await store("useDataStore");
    return useDataStore.getState().transactions.length > 0;
  });
  // Код раздела приходит отдельным куском — ждём, пока он нарисуется.
  await page.locator("[data-page-loading]").waitFor({ state: "detached" });
}

/** Режим отправки: «Выключено», «Вручную», «Авто», «При синке». */
/**
 * Кнопка выбора варианта (`ChoiceMenu`) в `scope`: её имя — «Подпись: вариант».
 */
export function choiceButton(scope: Locator | Page, label: string): Locator {
  return scope.getByRole("button", { name: new RegExp(`^${label}:`) });
}

/** Выбрать вариант в кнопке выбора: открыть список и кликнуть пункт. */
export async function choose(scope: Locator | Page, label: string, option: string): Promise<void> {
  const page = "page" in scope && typeof scope.page === "function" ? scope.page() : (scope as Page);
  await choiceButton(scope, label).click();
  await page.getByRole("menu", { name: label }).getByRole("menuitemradio", { name: option, exact: true }).click();
}

export async function setPushMode(page: Page, mode: "off" | "manual" | "auto" | "on-sync"): Promise<void> {
  await page.evaluate(async (m) => {
    type ZenStore = { useZenmoneyStore: { getState: () => { setPushMode: (m: string) => Promise<void> } } };
    const store = (window as unknown as { __store: (n: string) => Promise<ZenStore> }).__store;
    const { useZenmoneyStore } = await store("useZenmoneyStore");
    await useZenmoneyStore.getState().setPushMode(m);
  }, mode);
}

/** Ширина документа больше окна — страница прокручивается вбок. */
export async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

/**
 * Значение из служебной таблицы `meta` базы панели — то, что переживёт
 * перезагрузку. Настройки и журнал пишутся в базу следом за действием, и
 * `page.goto` до конца записи их теряет: перед перезагрузкой ждём значение
 * здесь (`expect.poll(() => readMeta(page, key))`).
 */
export async function readMeta<T = unknown>(page: Page, key: string): Promise<T | undefined> {
  return page.evaluate(
    (k) =>
      new Promise<T | undefined>((resolve) => {
        const req = indexedDB.open("dzenanalytics");
        req.onsuccess = () => {
          const get = req.result.transaction("meta").objectStore("meta").get(k);
          get.onsuccess = () => resolve(get.result as T | undefined);
          get.onerror = () => resolve(undefined);
        };
        req.onerror = () => resolve(undefined);
      }),
    key
  );
}
