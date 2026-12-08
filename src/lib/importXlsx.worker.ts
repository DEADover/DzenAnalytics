import { SHEET_OPS } from "./importTemplate";
import { buildImportPlan, isBlankRow, matchHeader, readRow } from "./importRows";
import { fileFingerprint, type ImportCheckRequest, type ImportCheckResponse } from "./importXlsxCheck";
import { colOf, readXlsxSheet, rowOf } from "./xlsxRead";

async function readFile(file: File) {
  const buffer = await file.arrayBuffer();
  const sheet = await readXlsxSheet(buffer, SHEET_OPS);
  const { columns, missing } = matchHeader(sheet);
  if (missing.length > 0) {
    throw new Error(`В файле не хватает колонок: ${missing.join(", ")}. Скачайте шаблон и заполните его.`);
  }

  // Форматирование и подсказки шаблона могут доходить до конца листа.
  // Проверяем только строки, где есть значения в колонках операции.
  const operationCols = new Set(columns.values());
  const rowNumbers = new Set<number>();
  for (const address of sheet.cells.keys()) {
    const row = rowOf(address);
    if (row > 1 && operationCols.has(colOf(address))) rowNumbers.add(row);
  }
  const rows = [...rowNumbers].sort((a, b) => a - b)
    .map((row) => readRow(sheet, columns, row)).filter((row) => !isBlankRow(row));
  if (rows.length === 0) throw new Error("На листе «Операции» нет ни одной заполненной строки.");
  return { rows, fingerprint: fileFingerprint(file.name, buffer) };
}

self.onmessage = async ({ data: { context, source } }: MessageEvent<ImportCheckRequest>) => {
  try {
    const { rows, fingerprint } = "file" in source ? await readFile(source.file) : source;
    const { dicts, cache, existing, stamp, counterparties } = context;
    const plan = buildImportPlan(rows, dicts, cache, existing, stamp, undefined, counterparties);
    self.postMessage({ plan, fingerprint } satisfies ImportCheckResponse);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies ImportCheckResponse);
  }
};
