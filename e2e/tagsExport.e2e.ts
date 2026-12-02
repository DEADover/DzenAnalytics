import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import Papa from "papaparse";
import { cellNumber, cellText, readXlsxSheet } from "../src/lib/xlsxRead";
import { connectZen, expect, test } from "./harness";

test("теги выгружаются в трёх форматах с текущими фильтрами и сортировкой", async ({ page, zen }) => {
  zen.patchFull = (diff) => {
    const sample = diff.transaction.find((tx) => tx.outcome > 0 && tx.income === 0)!;
    const operation = (id: string, date: string, tag: string, outcome: number, category = "tag-food", payee = "Получатель") => ({
      ...sample, id, date, payee, outcome, income: 0,
      tag: [category, "tag-home"], comment: `#${tag}`,
    });
    return {
      ...diff,
      transaction: [
        ...diff.transaction,
        operation("export-a", "2026-10-10", "альфа", 100),
        operation("export-taxi-beta", "2026-10-10", "альфа", 170, "tag-taxi", "Такси Бета"),
        operation("export-taxi-alpha", "2026-10-10", "альфа", 130, "tag-taxi", "Такси Альфа"),
        operation("export-z", "2026-10-12", "зета", 600),
        operation("export-excluded", "2026-09-10", "внепериода", 900),
      ],
    };
  };
  await connectZen(page, "/tags");

  const table = page.getByRole("table");
  await table.getByRole("button", { name: "Тег", exact: true }).click();
  await table.getByRole("row").filter({ hasText: "альфа" }).getByRole("button", { name: "Раскрыть", exact: true }).click();
  await expect(table.getByText("Продукты", { exact: true })).toBeVisible();
  const button = page.getByRole("button", { name: "Выгрузить теги" });
  const options = page.getByRole("menu", { name: "Формат выгрузки" }).getByRole("menuitem");
  await button.press("ArrowDown");
  await expect(options).toHaveText(["CSV", "Excel", "PDF"]);
  await expect(options.first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();

  const download = async (option: string, name: string) => {
    await button.click();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      options.filter({ hasText: option }).click(),
    ]);
    expect(file.suggestedFilename()).toBe(name);
    return file;
  };
  const prefix = "DzenAnalytics_Теги_10.10.26-12.10.26";
  const csv = await download("CSV", `${prefix}.csv`);
  const parsed = Papa.parse<string[]>(await readFile((await csv.path())!, "utf8"), { delimiter: ";" });
  expect(parsed.errors).toEqual([]);
  const headers = await table.getByRole("columnheader").getByRole("button").filter({ hasText: /\S/ }).allTextContents();
  expect(parsed.data[0]).toEqual(headers);
  expect(parsed.data.slice(1).map((row) => row.slice(0, 4))).toEqual([
    ["альфа", "400", "0", "-400"],
    ["зета", "600", "0", "-600"],
  ]);

  const excel = await download("Excel", `${prefix}.xlsx`);
  const bytes = Uint8Array.from(await readFile((await excel.path())!));
  const sheet = await readXlsxSheet(bytes.buffer, "Теги");
  expect(cellText(sheet, "A2")).toBe("DzenAnalytics · 10.10.2026 – 12.10.2026");
  expect(["A4", "C4", "E4", "G4"].map((cell) => cellNumber(sheet, cell))).toEqual([2, 4, 1000, 0]);
  expect("ABCDEFGH".split("").map((column) => cellText(sheet, `${column}5`))).toEqual(headers);
  expect(Array.from({ length: 10 }, (_, i) => cellText(sheet, `A${6 + i}`))).toEqual([
    "альфа", "Продукты", "Получатель", "Транспорт", "Такси", "Такси Альфа", "Такси Бета", "зета", "Продукты", "Получатель",
  ]);
  expect([cellNumber(sheet, "B6"), cellNumber(sheet, "B11"), cellNumber(sheet, "D13"), cellNumber(sheet, "E13")]).toEqual([400, 130, -600, -1]);
  expect(sheet.lastRow).toBe(15);
  const sheetXml = strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]);
  expect(sheetXml).toContain('<outlinePr summaryBelow="0"/>');
  expect(sheetXml).toContain('<row r="6" collapsed="1"');
  expect(sheetXml).toContain('<row r="9" outlineLevel="1" hidden="1" collapsed="1"');
  expect(sheetXml).toContain('<row r="10" outlineLevel="2" hidden="1" collapsed="1"');
  expect(sheetXml).toContain('<row r="11" outlineLevel="3" hidden="1">');
  expect(sheetXml).toContain('<row r="13" collapsed="1"');
  if (process.env.E2E_SHOTS) {
    await excel.saveAs(`${process.env.E2E_SHOTS}/tags.xlsx`);
  }

  const pdf = await download("PDF", `${prefix}.pdf`);
  const document = await readFile((await pdf.path())!, "latin1");
  expect(document.startsWith("%PDF-")).toBe(true);
  expect(document).toMatch(/\/Type \/Pages [^\n]+\/Count 1 /);
  if (process.env.E2E_SHOTS) {
    await pdf.saveAs(`${process.env.E2E_SHOTS}/tags.pdf`);
  }

  await page.getByRole("button", { name: "Вторые категории", exact: true }).click();
  const categories = await download("CSV", "DzenAnalytics_Вторые_категории_10.10.26-12.10.26.csv");
  const secondary = Papa.parse<string[]>(await readFile((await categories.path())!, "utf8"), { delimiter: ";" });
  expect(secondary.data[1].slice(0, 2)).toEqual(["Дом", "1000"]);
  const categoryExcel = await download("Excel", "DzenAnalytics_Вторые_категории_10.10.26-12.10.26.xlsx");
  const categoryBytes = Uint8Array.from(await readFile((await categoryExcel.path())!));
  const categorySheet = await readXlsxSheet(categoryBytes.buffer, "Вторые категории");
  expect(cellText(categorySheet, "A6")).toBe("Дом");
  expect(cellText(categorySheet, "A11")).toBe("Такси Альфа");
  expect(strFromU8(unzipSync(categoryBytes)["xl/worksheets/sheet1.xml"])).toContain('outlineLevel="3" hidden="1"');
});
