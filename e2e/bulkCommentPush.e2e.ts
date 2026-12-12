import { test, expect, connectZen, setPushMode, type DiffBody } from "./harness";
import type { ZenTransaction } from "../src/lib/zenmoney";

for (const append of [false, true]) {
  test(`массовый комментарий «${append ? "Дополнить" : "Заменить"}»: после HTTP 500 сверяем и досылаем только оставшиеся`, async ({ page, zen }) => {
    const attempts: ZenTransaction[][] = [];
    // Запрос упал после записи одной строки. При сверке сервер возвращает её
    // с собственной меткой времени, остальные операции не изменились.
    zen.patchFull = (diff) => ({
      ...diff,
      transaction: diff.transaction.map((row) => row.id === attempts[0]?.[0].id
        ? { ...attempts[0][0], changed: diff.serverTimestamp }
        : { ...row, comment: "Исходный" }),
    });
    let checked = false;
    await page.route("https://api.zenmoney.ru/v8/diff/", (route) => {
      const body = route.request().postDataJSON() as DiffBody | null;
      if (!body?.transaction?.length) {
        if (attempts.length && body?.serverTimestamp === 0) checked = true;
        return route.fallback();
      }
      attempts.push(body.transaction);
      if (body.transaction.length === 1) return route.fallback();
      return route.fulfill({ status: 500, headers: { "Access-Control-Allow-Origin": "*" }, json: {} });
    });
    await connectZen(page, "/transactions");
    await setPushMode(page, append ? "auto" : "manual");
    const rows = page.locator("main .op-row");
    for (const i of [0, 1, 2]) await rows.nth(i).getByLabel("Выбрать операцию").click();
    await page.getByRole("button", { name: "Изменить", exact: true }).click();
    const modal = page.getByRole("dialog").filter({ hasText: "Массовое изменение" });
    await modal.getByText(append ? "Дополнить" : "Заменить", { exact: true }).click();
    await modal.locator("textarea").fill("Проверено");
    await modal.getByRole("button", { name: /Применить к выбранным/ }).click();
    await expect(page.getByTitle(/^Просмотреть изменения перед отправкой/)).toHaveText("3");
    if (!append) {
      await page.getByTitle("Отправить изменения в Дзен-мани", { exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Отправить" }).click();
    }
    await expect.poll(() => attempts.map((rows) => rows.length), { timeout: 15_000 }).toEqual([3, 1, 1]);
    expect(checked).toBe(true);
    expect(attempts.slice(1).flat()).toEqual(attempts[0].slice(1));
    for (const row of attempts[0]) expect(row.comment).toBe(append ? "Исходный Проверено" : "Проверено");
    await expect(page.getByTitle(/^Просмотреть изменения перед отправкой/)).toHaveCount(0);
  });
}

for (const mode of ["повторы категорий", "связи с планами", "одна ошибка", "нет сверки", "серия ошибок"] as const) {
  test(`массовая правка после HTTP 500 — ${mode}`, async ({ page, zen }) => {
    const duplicates = mode === "повторы категорий";
    const linked = mode === "связи с планами" || duplicates;
    if (linked) {
      zen.patchFull = (diff) => ({
        ...diff,
        transaction: diff.transaction.slice(-3).map((row, i) => ({
          ...row,
          reminderMarker: i === 0 ? null : diff.reminderMarker![i - 1].id,
          tag: i === 0 ? ["tag-cafe"] : ["tag-food", duplicates ? "tag-food" : "tag-home"],
        })),
      });
    }
    await connectZen(page, "/transactions");
    await setPushMode(page, "manual");
    const attempts: string[][] = [];
    await page.route("https://api.zenmoney.ru/v8/diff/", (route) => {
      const body = route.request().postDataJSON() as DiffBody | null;
      const ids = body?.transaction?.map((row) => row.id);
      if (ids?.length) {
        attempts.push(ids);
        if (duplicates && body?.transaction?.every((row) => row.tag?.length === 1)) return route.fallback();
        if (ids.length === 1 && (linked || (mode === "одна ошибка" && ids[0] !== attempts[0][1]))) return route.fallback();
      } else if (mode !== "нет сверки" || !attempts.length || body?.serverTimestamp !== 0) {
        return route.fallback();
      }
      return route.fulfill({ status: 500, headers: { "Access-Control-Allow-Origin": "*" }, json: {} });
    });
    const result = await page.evaluate(async () => {
      type Stores = {
        useDataStore: { getState(): { transactions: { id: string }[] } };
        useEditsStore: { getState(): { edits: Record<string, unknown>; setEditMany(ids: string[], patch: { comment: string }): Promise<void> } };
        useZenmoneyStore: { getState(): { pushPendingEdits(): Promise<unknown>; pendingIssues: Record<string, { reason: string }> } };
      };
      const store = (window as unknown as { __store: (name: string) => Promise<Stores> }).__store;
      const { useDataStore } = await store("useDataStore");
      const { useEditsStore } = await store("useEditsStore");
      const { useZenmoneyStore } = await store("useZenmoneyStore");
      const ids = useDataStore.getState().transactions.slice(0, 3).map((t) => t.id);
      await useEditsStore.getState().setEditMany(ids, { comment: "Отмечено" });
      const failed = await useZenmoneyStore.getState().pushPendingEdits().then(() => false, () => true);
      return { failed, ids, pending: Object.keys(useEditsStore.getState().edits), issues: useZenmoneyStore.getState().pendingIssues };
    });
    const [a, b, c] = result.ids;
    expect(attempts[0]).toEqual(result.ids);
    if (linked) {
      expect(attempts).toEqual(duplicates ? [[a, b, c]] : [[a, b, c], [a], [b], [c]]);
      expect(result.failed).toBe(false);
      expect(result.pending).toEqual([]);
      const sent = zen.pushes.flatMap((p) => p.transaction ?? []);
      expect(sent.filter((row) => row.reminderMarker)).toHaveLength(2);
      expect(sent.filter((row) => row.tag?.length === 2)).toHaveLength(duplicates ? 0 : 2);
      expect(sent.every((row) => row.comment === "Отмечено")).toBe(true);
      return;
    }
    expect(result.failed).toBe(true);
    if (mode === "одна ошибка") {
      expect(result.pending).toEqual([b]);
      expect(result.issues[b].reason).toContain("HTTP 500");
      expect(zen.pushes.flatMap((p) => p.transaction?.map((t) => t.id))).toEqual([a, c]);
    } else {
      expect(result.pending).toEqual(result.ids);
      expect(attempts.slice(1)).toEqual(mode === "нет сверки" ? [] : [[a], [b]]);
    }
  });
}
