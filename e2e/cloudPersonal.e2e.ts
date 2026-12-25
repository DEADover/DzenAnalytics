/**
 * Перенос настроек на общем (семейном) аккаунте Дзен-мани: личное у каждого
 * участника своё (#116).
 *
 * Раньше «Счета вне баланса» и «Это я» лежали в общих полях: выбор одного
 * члена семьи приезжал другому, и у того «Балансы счетов» на главной вдруг
 * показывали внебалансовые счета.
 */
import type { Page } from "@playwright/test";
import { test, expect, connectZen, preparePage, setupFakeZen, type FakeZen } from "./harness";
import { NOW, USER } from "./fixtures/zenAccount";
import { CLOUD_APP, SERVICE_ACCOUNT_TITLE, buildDocReminder, buildServiceAccount } from "../src/lib/cloudSettings";
import type { ZenReminder } from "../src/lib/zenmoney";

const SPOUSE = 1002;
const RUB = 2;
const SERVICE = "acc-cloud";

/** Семейный аккаунт со служебной записью настроек, оставленной супругом. */
function familyWithCloud(zen: FakeZen, data: unknown) {
  zen.patchFull = (diff) => {
    const comment = JSON.stringify({ app: CLOUD_APP, type: "settings", v: 1, at: 9, data });
    return {
      ...diff,
      user: [...diff.user, { ...diff.user[0], id: SPOUSE, login: "spouse" }],
      account: [
        ...diff.account,
        { ...buildServiceAccount({ id: SERVICE, user: SPOUSE, instrument: RUB, nowSec: 1 }), title: SERVICE_ACCOUNT_TITLE },
      ],
      reminder: [
        ...(diff.reminder ?? []),
        buildDocReminder({ id: "rem-cloud", user: SPOUSE, accountId: SERVICE, instrument: RUB, comment, changed: 5 }),
      ],
    };
  };
}

/** «Это я» = вы, включить перенос и дождаться его шага. */
async function enableCloudAsMe(page: Page) {
  await page.evaluate(async (me) => {
    type S = { getState: () => Record<string, (...a: unknown[]) => Promise<void>> };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
    const { useMembersStore } = await store("useMembersStore");
    await useMembersStore.getState().setOwnerId(me);
    const { useCloudSettingsStore } = await store("useCloudSettingsStore");
    await useCloudSettingsStore.getState().setEnabled(true);
  }, USER);
  await expect.poll(() => page.evaluate(async () => {
    type S = { getState: () => { lastSyncAt: string | null; busy: boolean } };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
    const { useCloudSettingsStore } = await store("useCloudSettingsStore");
    const s = useCloudSettingsStore.getState();
    return !!s.lastSyncAt && !s.busy;
  }), { message: "Перенос настроек завершился" }).toBe(true);
}

async function localState(page: Page) {
  return page.evaluate(async () => {
    type S = { getState: () => Record<string, unknown> };
    const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
    const { useOffBalanceStore } = await store("useOffBalanceStore");
    const { useMembersStore } = await store("useMembersStore");
    return {
      includeOffBalance: useOffBalanceStore.getState().includeOffBalance,
      owner: useMembersStore.getState().ownerId,
    };
  });
}

/** Что ушло в облако последней записью настроек. */
function pushedSettings(zen: FakeZen) {
  const rems = zen.pushes.flatMap((p) => (p.reminder ?? []) as ZenReminder[]);
  const last = rems.filter((r) => r.comment?.includes('"type":"settings"')).at(-1);
  return last ? (JSON.parse(last.comment!).data as { fields: Record<string, unknown>; people: Record<string, Record<string, { v: unknown }>> }) : null;
}

test("выбор супруга не приезжает: ни «Счета вне баланса», ни «Это я»", async ({ page, zen }) => {
  // Проверяем ожидание отправки, даже если облако отвечает с задержкой.
  zen.pushDelayMs = 200;
  // Так лежит запись, оставленная старой версией на устройстве супруга.
  familyWithCloud(zen, {
    fields: {
      includeOffBalance: { v: true, at: 9 },
      "members.owner": { v: SPOUSE, at: 9 },
      "members.hideForeignPrivate": { v: false, at: 9 },
    },
    people: { [SPOUSE]: { includeOffBalance: { v: true, at: 9 } } },
  });
  await connectZen(page);
  await enableCloudAsMe(page);

  expect(await localState(page)).toEqual({ includeOffBalance: false, owner: USER });
  const sent = pushedSettings(zen);
  expect(sent).not.toBeNull();
  // Своё ушло под своим номером, супруга — не тронуто, старые общие поля —
  // на месте: их ждёт старая версия на другом устройстве.
  expect(sent!.people[USER].includeOffBalance.v).toBe(false);
  expect(sent!.people[SPOUSE].includeOffBalance.v).toBe(true);
  expect(sent!.fields.includeOffBalance).toEqual({ v: true, at: 9 });
});

test("своё со второго устройства — приезжает", async ({ page, zen }) => {
  familyWithCloud(zen, {
    fields: {},
    people: { [USER]: { includeOffBalance: { v: true, at: 9 } } },
  });
  await connectZen(page);
  await enableCloudAsMe(page);
  expect(await localState(page)).toEqual({ includeOffBalance: true, owner: USER });
});

test("бюджет: «Счета вне баланса» переносятся в обе стороны при расхождении часов", async ({ browser, page, zen }) => {
  const key = "budget.includeOffBalance";
  const toggle = (p: Page) => p.getByRole("switch", { name: "Счета вне баланса в бюджете" });
  const settings = (p: Page) => p.getByRole("button", { name: "Настройки бюджета" });
  const savings = (p: Page) => p.locator("main").getByRole("button", { name: "Накопления", exact: true });
  // Полная синхронизация видит служебный счёт и последние версии записей обоих профилей.
  zen.patchFull = (diff) => ({
    ...diff,
    user: diff.user.map((u) => ({ ...u, planBalanceMode: "balance", planSettings: "[]" })),
    account: [
      ...diff.account.map((a) => a.id === "acc-save" ? { ...a, inBalance: false } : a),
      ...zen.pushes.flatMap((p) => p.account ?? []),
    ],
    reminder: [...(diff.reminder ?? []), ...new Map(zen.pushes.flatMap((p) => p.reminder ?? []).map((r) => [r.id, r])).values()],
  });

  await connectZen(page, "/budgets");
  await enableCloudAsMe(page);
  await expect(savings(page)).toHaveCount(1);
  await settings(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-checked", "false");
  await toggle(page).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => pushedSettings(zen)?.fields[key]).toMatchObject({ v: true });
  expect(zen.pushes.flatMap((p) => p.account ?? [])).toHaveLength(1);

  const other = await browser.newPage();
  try {
    await setupFakeZen(other.context(), zen);
    await preparePage(other);
    await other.clock.setFixedTime(new Date(NOW.getTime() - 60_000));
    await connectZen(other, "/budgets");
    await expect(savings(other)).toHaveCount(1);
    await enableCloudAsMe(other);
    await expect(savings(other)).toHaveCount(0);
    expect((await localState(other)).includeOffBalance).toBe(false);
    await other.reload();
    await settings(other).click();
    await expect(toggle(other)).toHaveAttribute("aria-checked", "true");
    if (process.env.E2E_SHOTS) {
      await other.locator("[data-popover-surface]").filter({ has: toggle(other) }).screenshot({
        path: `${process.env.E2E_SHOTS}/budget-cloud.png`,
      });
    }
    await toggle(other).click();
    await expect(toggle(other)).toHaveAttribute("aria-checked", "false");
    await expect.poll(() => pushedSettings(zen)?.fields[key]).toMatchObject({ v: false });

    // На первом устройстве достаточно обычной синхронизации с последней записью второго.
    zen.cloudReminders = [...(zen.pushes.at(-1)?.reminder ?? [])];
    await page.evaluate(async () => {
      type S = { getState: () => { sync: (opts: { skipPush: boolean }) => Promise<unknown> } };
      const store = (window as unknown as { __store: (n: string) => Promise<Record<string, S>> }).__store;
      const { useZenmoneyStore } = await store("useZenmoneyStore");
      await useZenmoneyStore.getState().sync({ skipPush: true });
    });
    await expect(savings(page)).toHaveCount(1);
    await settings(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-checked", "false");
  } finally {
    await other.close();
  }
});

test("пересчёт в базовую валюту приходит из облака и выключается на всех устройствах (#176)", async ({ page, zen }) => {
  const key = "display.amountInBase";
  familyWithCloud(zen, { fields: { [key]: { v: true, at: 9 } } });
  await connectZen(page, "/settings?tab=interface");
  const toggle = page.getByRole("switch", { name: "Показывать пересчёт в базовую валюту" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await enableCloudAsMe(page);
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect.poll(() => pushedSettings(zen)?.fields[key]).toMatchObject({ v: false });
});
