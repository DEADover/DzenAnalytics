/**
 * «Остатки по счетам»: режим «С внебалансовыми» добавляет на график
 * счета вне баланса и открывает их в меню «Счета» и быстром выборе.
 */
import { test, expect, connectZen } from "./harness";

test("график остатков: переключение между счетами в балансе и всеми счетами", async ({ page, zen }) => {
  zen.patchFull = (diff) => ({
    ...diff,
    account: diff.account.map((a) => (a.id === "acc-save" ? { ...a, inBalance: false } : a)),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await connectZen(page, "/accounts");
  const main = page.locator("main");
  const seg = main.getByRole("group", { name: "Накопительные счета на графике" });
  const scope = main.getByRole("group", { name: "Учёт внебалансовых счетов на графике" });
  const inBalance = scope.getByRole("button", { name: "В балансе", exact: true });
  const withOff = scope.getByRole("button", { name: "С внебалансовыми", exact: true });
  await expect(scope).toHaveText("");
  await expect(inBalance.locator("svg")).toBeVisible();
  await expect(withOff.locator("svg")).toHaveCount(2);
  await expect(inBalance).toHaveAttribute("aria-pressed", "true");
  await expect(withOff).toHaveAttribute("aria-pressed", "false");

  const menuButton = main.getByRole("button", { name: /^Счета: Все$/ });
  const menuCount = (text: string) => page.getByText(text, { exact: true });

  // Выключен — только счета в балансе; единственный накопительный вне баланса.
  await expect(seg.getByRole("button", { name: "Накопления" })).toBeDisabled();
  await menuButton.click();
  await expect(menuCount("4 счёта")).toBeVisible();
  await page.keyboard.press("Escape");

  // Включён — счёт вне баланса в меню и в быстром выборе.
  await withOff.click();
  await expect(scope).toHaveText("");
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(5, 5);
    await scope.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/balance-icons-on.png` });
  }
  await expect(withOff).toHaveAttribute("aria-pressed", "true");
  await expect(inBalance).toHaveAttribute("aria-pressed", "false");
  await expect(seg.getByRole("button", { name: "Все", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(seg.getByRole("button", { name: "Накопления" })).toBeEnabled();
  await menuButton.click();
  await expect(menuCount("5 счетов")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(withOff).toHaveAttribute("aria-pressed", "true");

  // Выключили — меню снова без внебалансовых.
  await inBalance.click();
  await expect(inBalance).toHaveAttribute("aria-pressed", "true");
  await expect(withOff).toHaveAttribute("aria-pressed", "false");
  await menuButton.click();
  await expect(menuCount("4 счёта")).toBeVisible();
});

test("фильтры графика не возвращают подпись под заголовком", async ({ page, zen }) => {
  zen.patchFull = diff => ({
    ...diff,
    company: [{ id: 101, title: "Т-Банк" }],
    account: [...diff.account, ...Array.from({ length: 10 }, (_, i) => ({
      ...diff.account[0], id: "extra-" + i, title: "Счёт " + i, inBalance: i !== 0, company: 101,
    }))],
  });
  await page.setViewportSize({ width: 1512, height: 750 });
  await connectZen(page, "/accounts");
  const chart = page.getByRole("region", { name: "График остатков по счетам" });
  const presets = chart.getByRole("group", { name: "Накопительные счета на графике" });
  const title = chart.getByText("Остатки по счетам", { exact: true });
  const menu = chart.getByRole("button", { name: /^Счета:/ });
  const checkHeader = async () => {
    await expect(title).toBeVisible();
    await expect(chart).not.toContainText(/Только выбранные счета|Выбранный период|Вся история|слоями/);
  };
  for (const position of ["снизу", "справа"]) {
    await page.getByRole("radio", { name: "График " + position }).click();
    for (const name of ["Накопления", "Без накоплений"]) {
      await presets.getByRole("button", { name, exact: true }).click();
      await expect(menu).toContainText("из");
      await checkHeader();
    }
    if (position === "справа") {
      const panel = page.locator(".accounts-panel");
      await panel.scrollIntoViewIfNeeded();
      const group = (name: string) => panel.getByRole("group", { name, exact: true });
      const top = async (name: string) => (await group(name).boundingBox())!.y;
      expect(await top("Вид графика")).toBeCloseTo(await top("Вид списка счетов"), 0);
      const bank = group("Фильтры и сортировка счетов").getByRole("button", { name: /^Банк:/ });
      const bankY = (await bank.boundingBox())!.y;
      expect((await presets.boundingBox())!.y).toBeCloseTo(bankY, 0);
      expect((await menu.boundingBox())!.y).toBeCloseTo(bankY, 0);
      expect(await top("Учёт внебалансовых счетов на графике")).toBeCloseTo(bankY, 0);
      if (process.env.E2E_SHOTS) {
        await page.mouse.move(5, 5);
        await panel.screenshot({ animations: "disabled", path: `${process.env.E2E_SHOTS}/accounts-aligned.png` });
      }
    }
    if (process.env.E2E_SHOTS) {
      await page.mouse.move(5, 5);
      await chart.screenshot({ animations: "disabled",
        path: `${process.env.E2E_SHOTS}/balances-filter-${position}.png` });
    }
    await menu.click();
    await page.getByText("Наличные", { exact: true }).last().click();
    await page.keyboard.press("Escape");
    await expect(menu).toContainText("12 из 14");
    await checkHeader();
    await presets.getByRole("button", { name: "Все", exact: true }).click();
    await checkHeader();
  }
});
