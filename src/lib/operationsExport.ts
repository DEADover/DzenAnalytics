import type { CellObject, SheetData } from "write-excel-file/browser";
import logoUrl from "../assets/logo-da.png";
import { buildCsv, downloadCsv } from "../components/table/tableKit";
import { getAccountDirectory } from "../hooks/useAccountDirectory";
import { useDisplayStore } from "../store/useDisplayStore";
import type { Currency, Transaction } from "../types";
import { txAccountKey, txInKey } from "./accountKey";
import { downloadBlob } from "./downloadBlob";
import { currencySymbol, displayPayee, formatMoney, formatNum, stripAmountMarks, transferCounterparty } from "./format";
import { operationTime } from "./operationMarks";
import { A4_LANDSCAPE, buildPdf, type PdfPage } from "./pdf";
import { kindLabel, operationTone } from "./txKindStyle";

export type OperationExportFormat = "csv" | "xlsx" | "pdf";

export interface OperationExportSummary {
  base: Currency;
  income: number;
  expense: number;
  net: number;
  transfers: number;
  signedTransfers: boolean;
  savings: number;
  count: number;
}

// CSV сохраняет порядок ленты. Дата остаётся в строке файла при группировке по дням,
// валюта и тип дополняют сумму, которую в ленте сопровождают знак и значок.
const columns = [
  { key: "date", label: "Дата", width: 90, excelWidth: 13 },
  { key: "category", label: "Категория", width: 156, excelWidth: 25 },
  { key: "time", label: "Время", width: 56, excelWidth: 10 },
  { key: "account", label: "Счёт", width: 125, excelWidth: 21 },
  { key: "payee", label: "Контрагент", width: 149, excelWidth: 26 },
  { key: "comment", label: "Комментарий", width: 224, excelWidth: 38 },
  { key: "amount", label: "Сумма", width: 103, excelWidth: 17 },
  { key: "currency", label: "Валюта", width: 67, excelWidth: 10 },
  { key: "kind", label: "Тип", width: 85, excelWidth: 13 },
] as const;

type ExportColumn = (typeof columns)[number];
const [dateColumn, categoryColumn, timeColumnDefinition, ...remainingColumns] = columns;
const documentColumns = [dateColumn, timeColumnDefinition, categoryColumn, ...remainingColumns];
type Tone = ReturnType<typeof operationTone>;
type ExportRow = {
  [K in ExportColumn["key"]]: K extends "amount" ? number : string;
} & { tone: Tone };

const colors = {
  ink: "#12161D", muted: "#536071", line: "#E5E7EB", header: "#F4F6F8",
  alternate: "#F8FAFC", accent: "#0891B2", accentSoft: "#E6F6F9",
};
const tones: Record<Tone, { text: string; background: string }> = {
  income: { text: "#15803D", background: "#E6F4EA" },
  expense: { text: "#B91C1C", background: "#FCE8E6" },
  accent2: { text: "#0E7490", background: "#E6F6F9" },
  muted: { text: "#475569", background: "#EEF2F6" },
  warn: { text: "#92400E", background: "#FEF3C7" },
};

function summaryMetrics(summary: OperationExportSummary) {
  const signedColor = (value: number) => value > 0 ? tones.income.text : value < 0 ? tones.expense.text : colors.ink;
  return [
    { label: "Доходы", value: summary.income, color: tones.income.text },
    { label: "Расходы", value: summary.expense, color: tones.expense.text },
    { label: "Разница", value: summary.net, color: summary.net >= 0 ? tones.income.text : tones.expense.text, signed: true },
    { label: "Переводы", value: summary.transfers, color: summary.signedTransfers ? signedColor(summary.transfers) : colors.ink, signed: summary.signedTransfers },
    { label: "Накопления", value: summary.savings, color: signedColor(summary.savings), signed: true },
    { label: "Операций", value: summary.count, color: colors.ink, count: true },
  ];
}

function excelSummary(summary: OperationExportSummary, columns: number, decimals: number): SheetData {
  const metrics = summaryMetrics(summary);
  const unit = currencySymbol(summary.base).replace(/["\\]/g, "");
  const amount = `#,##0${decimals ? ".00" : ""} "${unit}"`;
  const spans = [Math.floor(columns / 3), Math.floor((columns + 1) / 3), Math.floor((columns + 2) / 3)];
  return [metrics.slice(0, 3), metrics.slice(3)].flatMap((group) => [
    group.flatMap(({ label }, i) => [{
      value: label, columnSpan: spans[i], height: 19, indent: 1,
      fontSize: 10, fontWeight: "bold", textColor: colors.muted, backgroundColor: colors.header,
      alignVertical: "center",
    } satisfies CellObject, ...Array<null>(spans[i] - 1).fill(null)]),
    group.flatMap(({ value, color, signed, count }, i) => [{
      value, type: Number, format: count ? "#,##0" : signed ? `+${amount};-${amount};${amount}` : amount,
      columnSpan: spans[i], height: 26, indent: 1, fontSize: 15, fontWeight: "bold", textColor: color,
      backgroundColor: colors.header, align: "left", alignVertical: "center",
      bottomBorderColor: colors.line, bottomBorderStyle: "thin",
    } satisfies CellObject, ...Array<null>(spans[i] - 1).fill(null)]),
  ]);
}

function displayDay(iso: string, shortYear = false): string {
  const [year, month, day] = iso.slice(0, 10).split("-");
  return day && month ? `${day}.${month}.${shortYear ? year.slice(-2) : year}` : iso;
}

export async function downloadOperations(
  transactions: readonly Transaction[], format: OperationExportFormat, timeColumn: boolean, summary: OperationExportSummary
): Promise<void> {
  const directory = getAccountDirectory();
  const reportColumns = (format === "csv" ? columns : documentColumns).filter((column) => timeColumn || column.key !== "time");
  const decimals = useDisplayStore.getState().fractionDigits;
  let from = transactions[0]?.date.slice(0, 10) ?? "";
  let to = from;
  const rows = transactions.map<ExportRow>((tx) => {
    const date = tx.date.slice(0, 10);
    if (date < from) from = date;
    if (date > to) to = date;
    const accountKey = txAccountKey(tx);
    const label = kindLabel(tx.kind);
    return {
      date: tx.date,
      category: tx.categoryFull,
      time: timeColumn ? operationTime(tx) : "",
      account: directory.byKey.has(accountKey) ? directory.label(accountKey) : tx.account,
      payee: displayPayee(tx) || (transferCounterparty(tx) ? directory.label(txInKey(tx)) : ""),
      comment: tx.comment || "",
      amount: tx.amount,
      currency: tx.currency,
      kind: label.charAt(0).toUpperCase() + label.slice(1),
      tone: operationTone(tx),
    };
  });
  const fileRange = from === to ? displayDay(from, true) : `${displayDay(from, true)}-${displayDay(to, true)}`;
  const fileName = `DzenAnalytics_Операции${fileRange ? `_${fileRange}` : ""}.${format}`;
  const range = from === to ? displayDay(from) : `${displayDay(from)} – ${displayDay(to)}`;

  if (format === "csv") {
    downloadCsv(fileName, buildCsv(
      reportColumns.map((column) => column.label),
      rows.map((row) => reportColumns.map(({ key }) => row[key]))
    ));
  } else if (format === "xlsx") {
    const { default: writeXlsxFile } = await import("write-excel-file/browser");
    const span = reportColumns.length;
    const blankCells = Array<null>(span - 1).fill(null);
    const data: SheetData = [
      [{ value: "Операции", columnSpan: span, height: 32, fontSize: 19, fontWeight: "bold", indent: 1,
        textColor: colors.ink, backgroundColor: colors.accentSoft, alignVertical: "center" }, ...blankCells],
      [{ value: range ? `DzenAnalytics · ${range}` : "DzenAnalytics", columnSpan: span,
        height: 23, textColor: colors.muted, alignVertical: "center", indent: 1 }, ...blankCells],
      ...excelSummary(summary, span, decimals),
      reportColumns.map(({ key, label }): CellObject => ({
        value: label, fontWeight: "bold", height: 24, textColor: colors.ink, backgroundColor: colors.header,
        align: key === "amount" ? "right" : key === "time" || key === "currency" ? "center" : "left",
        alignVertical: "center",
        bottomBorderColor: colors.accent, bottomBorderStyle: "thin",
      })),
      ...rows.map((row, index) => reportColumns.map(({ key }): CellObject => {
        const cell: CellObject = {
          value: row[key], alignVertical: "top",
          backgroundColor: index % 2 === 0 ? "#FFFFFF" : colors.alternate,
        };
        const tone = tones[row.tone];
        if (key === "amount") {
          return { ...cell, type: Number, format: "#,##0.00######", align: "right", textColor: tone.text, fontWeight: "bold" };
        }
        if (key === "date") {
          const date = new Date(`${row.date.slice(0, 10)}T00:00:00Z`);
          if (!Number.isNaN(date.getTime())) {
            return { ...cell, value: date, type: Date, format: "dd.mm.yyyy", align: "left", textColor: colors.muted };
          }
        }
        if (key === "kind") return { ...cell, textColor: tone.text, backgroundColor: tone.background, fontWeight: "bold", indent: 1 };
        if (key === "time" || key === "currency") return { ...cell, align: "center", textColor: colors.muted };
        return { ...cell, wrap: key !== "date" };
      })),
    ];
    const blob = await writeXlsxFile(data, {
      sheet: "Операции",
      stickyRowsCount: 7,
      showGridLines: false,
      orientation: "landscape",
      columns: reportColumns.map(({ excelWidth }) => ({ width: excelWidth })),
    }, { fontFamily: "Arial", fontSize: 10 }).toBlob();
    downloadBlob(blob, fileName);
  } else {
    const bytes = await operationsPdf(rows, reportColumns, range, summary, decimals);
    downloadBlob(new Blob([bytes], { type: "application/pdf" }), fileName);
  }
}

const PAGE_WIDTH = 1123;
const PAGE_HEIGHT = 794;
const MARGIN = 34;
const ROW_PADDING = 5;
const LINE_HEIGHT = 18;
const TABLE_WIDTH = PAGE_WIDTH - MARGIN * 2;
const FIRST_ROW_Y = 137;
const PDF_SUMMARY_HEIGHT = 62;
const FOOT_Y = PAGE_HEIGHT - 39;
const PDF_SCALE = 1.5;
const pdfAmount = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 8 });
const pdfFont = '"Geist Variable", system-ui, sans-serif';

/** Переносим слова и длинные фрагменты без пробелов, чтобы комментарий помещался целиком. */
function wrapCell(ctx: CanvasRenderingContext2D, value: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r\n?|\n/)) {
    let line = "";
    for (const word of paragraph.trim().split(/\s+/)) {
      const combined = line ? `${line} ${word}` : word;
      if (ctx.measureText(combined).width <= width) {
        line = combined;
        continue;
      }
      if (line) lines.push(line);
      if (ctx.measureText(word).width <= width) {
        line = word;
        continue;
      }
      line = "";
      for (const char of word) {
        if (ctx.measureText(line + char).width > width) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Те же страницы JPEG, что в PDF-отчётах, с отдельной шапкой на каждом листе. */
async function operationsPdf(
  rows: readonly ExportRow[], reportColumns: readonly ExportColumn[], range: string,
  summary: OperationExportSummary, decimals: number
): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = document.createElement("canvas");
  canvas.width = PAGE_WIDTH * PDF_SCALE;
  canvas.height = PAGE_HEIGHT * PDF_SCALE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Не удалось подготовить страницу для PDF");
  ctx.scale(PDF_SCALE, PDF_SCALE);
  ctx.textBaseline = "top";
  const logo = new Image();
  logo.src = logoUrl;
  await logo.decode().catch(() => undefined);
  await document.fonts.load(`13px ${pdfFont}`, "Операции DzenAnalytics").catch(() => undefined);

  const totalWidth = reportColumns.reduce((sum, { width }) => sum + width, 0);
  let nextX = MARGIN;
  const layout = reportColumns.map((column) => {
    const width = column.width * TABLE_WIDTH / totalWidth;
    const x = nextX;
    nextX += width;
    return { ...column, x, width, right: column.key === "amount" };
  });

  const pages: PdfPage[] = [];
  let firstRowY = FIRST_ROW_Y;
  let y = FIRST_ROW_Y;
  const startPage = () => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
    if (logo.naturalWidth > 0) ctx.drawImage(logo, MARGIN, 26, 19 * logo.naturalWidth / logo.naturalHeight, 19);
    ctx.fillStyle = colors.muted;
    ctx.font = `600 13px ${pdfFont}`;
    ctx.fillText("DzenAnalytics", MARGIN + (logo.naturalWidth > 0 ? 38 : 0), 27);
    ctx.fillStyle = colors.ink;
    ctx.font = `700 34px ${pdfFont}`;
    ctx.fillText("Операции", MARGIN, 55);
    ctx.textAlign = "right";
    ctx.fillStyle = colors.muted;
    ctx.font = `13px ${pdfFont}`;
    ctx.fillText(range, PAGE_WIDTH - MARGIN, 65);
    ctx.fillStyle = colors.accent;
    ctx.fillRect(MARGIN, 101, TABLE_WIDTH, 2);
    ctx.fillStyle = colors.line;
    ctx.fillRect(MARGIN, FOOT_Y, TABLE_WIDTH, 1);
    ctx.fillStyle = colors.muted;
    ctx.fillText(String(pages.length + 1), PAGE_WIDTH - MARGIN, FOOT_Y + 9);
    firstRowY = FIRST_ROW_Y;
    if (pages.length === 0) {
      const metrics = summaryMetrics(summary);
      const width = TABLE_WIDTH / metrics.length;
      ctx.fillStyle = colors.alternate;
      ctx.fillRect(MARGIN, 108, TABLE_WIDTH, PDF_SUMMARY_HEIGHT - 6);
      ctx.textAlign = "left";
      metrics.forEach(({ label, value, color, signed, count }, i) => {
        const x = MARGIN + i * width;
        if (i > 0) {
          ctx.fillStyle = colors.line;
          ctx.fillRect(x, 118, 1, 36);
        }
        ctx.font = `600 11px ${pdfFont}`;
        ctx.fillStyle = colors.muted;
        ctx.fillText(label.toUpperCase(), x + 12, 117);
        ctx.font = `700 22px ${pdfFont}`;
        ctx.fillStyle = color;
        const text = count ? formatNum(value) : stripAmountMarks(formatMoney(value, summary.base, { signed, decimals }));
        ctx.fillText(text, x + 12, 135, width - 24);
      });
      firstRowY += PDF_SUMMARY_HEIGHT;
    }
    ctx.fillStyle = colors.header;
    ctx.fillRect(MARGIN, firstRowY - 29, TABLE_WIDTH, 29);
    ctx.fillStyle = colors.muted;
    ctx.font = `600 11px ${pdfFont}`;
    for (const { label, x, width, right } of layout) {
      ctx.textAlign = right ? "right" : "left";
      ctx.fillText(label.toUpperCase(), x + (right ? width - ROW_PADDING : ROW_PADDING), firstRowY - 21);
    }
    ctx.textAlign = "left";
    ctx.font = `13px ${pdfFont}`;
    y = firstRowY;
  };

  async function finishPage() {
    const jpeg = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => blob ? resolve(blob) : reject(new Error("Не удалось сохранить страницу PDF")),
        "image/jpeg",
        0.88
      );
    });
    pages.push({ jpeg: new Uint8Array(await jpeg.arrayBuffer()), width: canvas.width, height: canvas.height });
  }

  const linesFit = () => Math.floor((FOOT_Y - 7 - y - ROW_PADDING * 2) / LINE_HEIGHT);
  startPage();
  for (const [rowIndex, row] of rows.entries()) {
    const tone = tones[row.tone];
    const cells = layout.map(({ key, width }) => {
      const value = key === "date" ? displayDay(row.date) : key === "amount" ? pdfAmount.format(row.amount) : row[key];
      ctx.font = `${key === "amount" || key === "kind" ? "600 " : ""}13px ${pdfFont}`;
      return wrapCell(ctx, value, width - ROW_PADDING * 2);
    });
    const lineCount = Math.max(...cells.map((lines) => lines.length));
    if (lineCount > linesFit() && y !== firstRowY) {
      await finishPage();
      startPage();
    }
    // Если одна операция занимает больше листа, продолжаем её на следующем.
    for (let offset = 0; offset < lineCount;) {
      const count = Math.min(lineCount - offset, linesFit());
      const height = count * LINE_HEIGHT + ROW_PADDING * 2;
      if (rowIndex % 2 !== 0) {
        ctx.fillStyle = colors.alternate;
        ctx.fillRect(MARGIN, y, TABLE_WIDTH, height);
      }
      for (const [index, lines] of cells.entries()) {
        const { key, x, width, right } = layout[index];
        if (key === "kind" && offset === 0) {
          ctx.fillStyle = tone.background;
          ctx.fillRect(x + 2, y + 3, width - 4, LINE_HEIGHT + ROW_PADDING);
        }
        const emphasized = key === "amount" || key === "kind";
        ctx.fillStyle = emphasized ? tone.text : key === "date" || key === "time" || key === "currency" ? colors.muted : colors.ink;
        ctx.font = `${emphasized ? "600 " : ""}13px ${pdfFont}`;
        ctx.textAlign = right ? "right" : "left";
        const textX = x + (right ? width - ROW_PADDING : ROW_PADDING);
        lines.slice(offset, offset + count).forEach((line, index) => {
          ctx.fillText(line, textX, y + ROW_PADDING + index * LINE_HEIGHT);
        });
      }
      ctx.textAlign = "left";
      y += height;
      ctx.fillStyle = colors.line;
      ctx.fillRect(MARGIN, y - 1, TABLE_WIDTH, 1);
      offset += count;
      if (offset < lineCount) {
        await finishPage();
        startPage();
      }
    }
  }
  await finishPage();
  return buildPdf(pages, { page: A4_LANDSCAPE, title: "Операции — DzenAnalytics" });
}
