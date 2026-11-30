import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import Papa from "papaparse";
import { cellNumber, cellText, readXlsxSheet } from "../src/lib/xlsxRead";
import { connectZen, expect, test } from "./harness";

const exportButton = (page: Page) => page.getByRole("button", { name: "Выгрузить операции" });
const formatOption = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });

async function download(page: Page, format: string, ext: string, range: string) {
  await exportButton(page).click();
  const [file] = await Promise.all([page.waitForEvent("download"), formatOption(page, format).click()]);
  expect(file.suggestedFilename()).toBe(`DzenAnalytics_Операции_${range}.${ext}`);
  return file;
}

test("действующие фильтры и порядок ленты сохраняются в CSV и Excel", async ({ page }) => {
  await connectZen(page, "/transactions");
  const trigger = exportButton(page);
  await expect(trigger).toHaveText("");
  await trigger.click();
  const menu = page.getByRole("menu", { name: "Формат выгрузки" });
  await expect(menu).toBeVisible();
  const buttonBox = (await trigger.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.width).toBeLessThan(90);
  expect(menuBox.x).toBeGreaterThanOrEqual(buttonBox.x - 1);
  expect(menuBox.x + menuBox.width).toBeGreaterThan(buttonBox.x + buttonBox.width);
  await page.keyboard.press("Escape");

  await trigger.press("ArrowDown");
  await expect(formatOption(page, "CSV")).toBeFocused();
  await page.keyboard.press("End");
  await expect(formatOption(page, "PDF")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.press("Enter");
  await expect(formatOption(page, "CSV")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  await page.getByRole("button", { name: "Только новые операции" }).click();
  await page.getByTitle(/^Сортировка:/).click();
  await page.getByRole("button", { name: "Дата ↑", exact: true }).click();

  const csv = await download(page, "CSV", "csv", "14.10.26-15.10.26");
  const parsed = Papa.parse<string[]>(await readFile((await csv.path())!, "utf8"), { delimiter: ";" });
  expect(parsed.errors).toEqual([]);
  const feedHeaders = await page.locator("main .list-head [data-col]").allTextContents();
  const expectedHeaders = ["Дата", ...feedHeaders.map((label) => label.trim()), "Валюта", "Тип"];
  expect(parsed.data[0]).toEqual(expectedHeaders);
  expect(parsed.data.slice(1).map((row) => row[3])).toEqual(["Перекрёсток", "Кофейня у дома"]);
  expect(parsed.data.slice(1).map((row) => row[7])).toEqual(["Расход", "Расход"]);

  const xlsx = await download(page, "Excel", "xlsx", "14.10.26-15.10.26");
  const file = Uint8Array.from(await readFile((await xlsx.path())!));
  const sheet = await readXlsxSheet(file.buffer, "Операции");
  expect(sheet.lastRow).toBe(9);
  expect(cellText(sheet, "A1")).toBe("Операции");
  expect(cellText(sheet, "A2")).toBe("DzenAnalytics · 14.10.2026 – 15.10.2026");
  expect(["A3", "C3", "F3", "A5", "C5", "F5"].map((cell) => cellText(sheet, cell)))
    .toEqual(["Доходы", "Расходы", "Разница", "Переводы", "Накопления", "Операций"]);
  expect(["A4", "C4", "F4", "A6", "C6", "F6"].map((cell) => cellNumber(sheet, cell)))
    .toEqual([0, 2900, -2900, 0, 0, 2]);
  expect("ABCDEFGH".split("").map((column) => cellText(sheet, `${column}7`))).toEqual(expectedHeaders);
  expect([cellText(sheet, "D8"), cellText(sheet, "D9")]).toEqual(["Перекрёсток", "Кофейня у дома"]);
  expect(cellText(sheet, "H8")).toBe("Расход");
  expect([cellNumber(sheet, "F8"), cellNumber(sheet, "F9")]).toEqual([2340, 560]);
  expect(cellNumber(sheet, "A8")).toBeGreaterThan(0);

  const search = page.getByPlaceholder("Быстрый поиск по таблице…");
  await search.fill("Перекрёсток");
  await search.press("Enter");
  await expect(page.locator(".op-row")).toHaveCount(1);
  const searchedXlsx = await download(page, "Excel", "xlsx", "14.10.26");
  const searchedSheet = await readXlsxSheet(Uint8Array.from(await readFile((await searchedXlsx.path())!)).buffer, "Операции");
  expect(cellNumber(searchedSheet, "C4")).toBe(2340);
  expect(cellNumber(searchedSheet, "F6")).toBe(1);
  const pdf = await download(page, "PDF", "pdf", "14.10.26");
  const document = await readFile((await pdf.path())!, "latin1");
  expect(document.startsWith("%PDF-")).toBe(true);
  expect(document).toMatch(/\/Type \/Pages [^\n]+\/Count 1 /);
});

test("выгружается вся выборка ниже прокрутки, PDF разбит на страницы", async ({ page }) => {
  await connectZen(page, "/transactions");
  await page.evaluate(async () => {
    type Stores = { useDisplayStore: { getState(): { setTimeColumn(on: boolean): Promise<void> } } };
    const { useDisplayStore } = await (window as unknown as { __store(name: string): Promise<Stores> })
      .__store("useDisplayStore");
    await useDisplayStore.getState().setTimeColumn(true);
  });
  await page.locator('[data-tour="filters"]').getByRole("button", { name: "Всё", exact: true }).click();
  const visible = page.locator(".op-row");
  await expect(visible).toHaveCount(100);

  const csv = await download(page, "CSV", "csv", "02.05.26-15.10.26");
  const parsed = Papa.parse<string[]>(await readFile((await csv.path())!, "utf8"), { delimiter: ";" });
  expect(parsed.data.length - 1).toBeGreaterThan(100);
  expect(parsed.data[0].slice(0, 4)).toEqual(["Дата", "Категория", "Время", "Счёт"]);
  expect(parsed.data[1][2]).toMatch(/^\d{2}:\d{2}$/);

  const pdf = await download(page, "PDF", "pdf", "02.05.26-15.10.26");
  const xlsx = await download(page, "Excel", "xlsx", "02.05.26-15.10.26");
  const sheet = await readXlsxSheet(Uint8Array.from(await readFile((await xlsx.path())!)).buffer, "Операции");
  expect(["A7", "B7", "C7", "D7"].map((cell) => cellText(sheet, cell))).toEqual(["Дата", "Время", "Категория", "Счёт"]);
  expect(cellText(sheet, "B8")).toMatch(/^\d{2}:\d{2}$/);
  expect(cellNumber(sheet, "G6")).toBe(parsed.data.length - 1);
  if (process.env.E2E_SHOTS) {
    await pdf.saveAs(`${process.env.E2E_SHOTS}/operations.pdf`);
    await xlsx.saveAs(`${process.env.E2E_SHOTS}/operations.xlsx`);
  }
  const document = await readFile((await pdf.path())!, "latin1");
  const count = /\/Type \/Pages [^\n]+\/Count (\d+) /.exec(document);
  expect(Number(count?.[1])).toBeGreaterThan(1);
});
