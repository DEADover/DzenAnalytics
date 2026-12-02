import logoUrl from "../assets/logo-da.png";
import { A4_LANDSCAPE, buildPdf, type PdfPage } from "./pdf";

export const reportColors = {
  ink: "#12161D", muted: "#536071", line: "#E5E7EB", header: "#F4F6F8",
  alternate: "#F8FAFC", accent: "#0891B2", accentSoft: "#E6F6F9",
};
const colors = reportColors;

export function displayDay(iso: string, shortYear = false): string {
  const [year, month, day] = iso.slice(0, 10).split("-");
  return day && month ? `${day}.${month}.${shortYear ? year.slice(-2) : year}` : iso;
}

/** Даты первой и последней операции выборки, независимо от порядка таблицы. */
export function exportDateRange(transactions: readonly { date: string }[]) {
  let from = transactions[0]?.date.slice(0, 10) ?? "";
  let to = from;
  for (const transaction of transactions) {
    const date = transaction.date.slice(0, 10);
    if (date < from) from = date;
    if (date > to) to = date;
  }
  return {
    fileRange: from === to ? displayDay(from, true) : `${displayDay(from, true)}-${displayDay(to, true)}`,
    range: from === to ? displayDay(from) : `${displayDay(from)} – ${displayDay(to)}`,
  };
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

interface PdfCell {
  text: string;
  color?: string;
  background?: string;
  bold?: boolean;
}

/** Альбомная таблица с фирменной шапкой и повтором заголовков на каждом листе. */
export async function tablePdf<Row>({
  title, range, columns, rows, summary, cell,
}: {
  title: string;
  range: string;
  columns: readonly { label: string; width: number; right?: boolean }[];
  rows: readonly Row[];
  summary: readonly { label: string; text: string; color: string }[];
  cell: (row: Row, index: number) => PdfCell;
}): Promise<Uint8Array<ArrayBuffer>> {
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
  await document.fonts.load(`13px ${pdfFont}`, `${title} DzenAnalytics`).catch(() => undefined);

  const totalWidth = columns.reduce((sum, { width }) => sum + width, 0);
  let nextX = MARGIN;
  const layout = columns.map((column) => {
    const width = column.width * TABLE_WIDTH / totalWidth;
    const x = nextX;
    nextX += width;
    return { ...column, x, width };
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
    ctx.fillText(title, MARGIN, 55);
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
    if (pages.length === 0 && summary.length) {
      const width = TABLE_WIDTH / summary.length;
      ctx.fillStyle = colors.alternate;
      ctx.fillRect(MARGIN, 108, TABLE_WIDTH, PDF_SUMMARY_HEIGHT - 6);
      ctx.textAlign = "left";
      summary.forEach(({ label, text, color }, i) => {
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
      ctx.fillText(label.toUpperCase(), x + (right ? width - ROW_PADDING : ROW_PADDING), firstRowY - 21, width - ROW_PADDING * 2);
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
    const cells = layout.map(({ width }, index) => {
      const content = cell(row, index);
      ctx.font = `${content.bold ? "600 " : ""}13px ${pdfFont}`;
      return { ...content, lines: wrapCell(ctx, content.text, width - ROW_PADDING * 2) };
    });
    const lineCount = Math.max(...cells.map(({ lines }) => lines.length));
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
      for (const [index, { lines, color, background, bold }] of cells.entries()) {
        const { x, width, right } = layout[index];
        if (background && offset === 0) {
          ctx.fillStyle = background;
          ctx.fillRect(x + 2, y + 3, width - 4, LINE_HEIGHT + ROW_PADDING);
        }
        ctx.fillStyle = color ?? colors.ink;
        ctx.font = `${bold ? "600 " : ""}13px ${pdfFont}`;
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
  return buildPdf(pages, { page: A4_LANDSCAPE, title: `${title} — DzenAnalytics` });
}
