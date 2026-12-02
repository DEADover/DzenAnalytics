import type { CellObject, SheetData } from "write-excel-file/browser";
import type { Column, SortState } from "../components/DataTable";
import type { ExportFormat } from "../components/FileExportMenu";
import { COLUMN_TYPES, buildCsv, downloadCsv, sortRows } from "../components/table/tableKit";
import { useDisplayStore } from "../store/useDisplayStore";
import { downloadBlob } from "./downloadBlob";
import { currencySymbol, formatMoney, formatNum, formatPct, stripAmountMarks } from "./format";
import type { TagMode } from "./operationTags";
import { exportDateRange, reportColors as colors, tablePdf } from "./tableDocumentExport";
import { addRowOutline, type RowOutline } from "./xlsxOutline";

interface TagExportRow<Row> {
  expense: number;
  income: number;
  children?: readonly Row[];
}

const incomeColor = "#15803D";
const expenseColor = "#B91C1C";

export async function downloadTags<Row extends TagExportRow<Row>>({
  rows, columns, format, mode, base, taggedCount, transactions, sort,
}: {
  rows: readonly Row[];
  columns: readonly Column<Row>[];
  format: ExportFormat;
  mode: TagMode;
  base: string;
  taggedCount: number;
  transactions: readonly { date: string }[];
  sort: SortState;
}): Promise<void> {
  const title = mode === "hashtags" ? "Теги" : "Вторые категории";
  const { fileRange, range } = exportDateRange(transactions);
  const fileName = `DzenAnalytics_${title.replaceAll(" ", "_")}${fileRange ? `_${fileRange}` : ""}.${format}`;
  const reportColumns = columns.filter((column) => COLUMN_TYPES[column.type].exported && !column.exportSkip);
  const valuesOf = (row: Row) => reportColumns.map((column) => (column.exportValue ?? column.sortValue)?.(row) ?? "");
  const labels = reportColumns.map(({ label }) => label);
  if (format === "csv") {
    downloadCsv(fileName, buildCsv(labels, rows.map(valuesOf)));
    return;
  }

  const decimals = useDisplayStore.getState().fractionDigits;
  const unit = currencySymbol(base).replace(/["\\]/g, "");
  const amountFormat = `#,##0${decimals ? ".00" : ""} "${unit}"`;
  const money = (value: number, signed = false) => stripAmountMarks(formatMoney(value, base, { decimals, signed }));
  const metrics = [
    { label: mode === "hashtags" ? "Тегов" : "Вторых категорий", value: rows.length, count: true, color: colors.ink },
    { label: "Операций", value: taggedCount, count: true, color: colors.ink },
    { label: "Расход по тегам", value: rows.reduce((sum, row) => sum + row.expense, 0), color: expenseColor },
    { label: "Доход по тегам", value: rows.reduce((sum, row) => sum + row.income, 0), color: incomeColor },
  ];
  const layout = reportColumns.map(({ label, type }) => ({
    label,
    width: type === "text" ? 205 : type === "count" ? 95 : 132,
    excelWidth: type === "text" ? 36 : type === "count" ? 13 : 20,
    right: COLUMN_TYPES[type].align === "right",
  }));
  const netColor = (value: number) => value > 0 ? incomeColor : value < 0 ? expenseColor : colors.muted;

  if (format === "pdf") {
    const bytes = await tablePdf({
      title,
      range,
      columns: layout,
      rows: rows.map(valuesOf),
      summary: metrics.map(({ label, value, count, color }) => ({
        label, color, text: count ? formatNum(value) : money(value),
      })),
      cell(row, index) {
        const value = row[index];
        if (typeof value !== "number") return { text: value || "—" };
        const { type } = reportColumns[index];
        if (type === "main") return { text: money(value, true), color: netColor(value), bold: true };
        if (type === "money") return { text: money(value) };
        return { text: type === "count" ? formatNum(value) : formatPct(value), color: colors.muted };
      },
    });
    downloadBlob(new Blob([bytes], { type: "application/pdf" }), fileName);
    return;
  }

  const { default: writeXlsxFile } = await import("write-excel-file/browser");
  const span = layout.length;
  const blank = Array<null>(span - 1).fill(null);
  const metricSpans = metrics.map((_, i) => Math.floor((i + 1) * span / metrics.length) - Math.floor(i * span / metrics.length));
  const data: SheetData = [
    [{ value: title, columnSpan: span, height: 32, fontSize: 19, fontWeight: "bold", indent: 1,
      textColor: colors.ink, backgroundColor: colors.accentSoft, alignVertical: "center" }, ...blank],
    [{ value: range ? `DzenAnalytics · ${range}` : "DzenAnalytics", columnSpan: span,
      height: 23, textColor: colors.muted, alignVertical: "center", indent: 1 }, ...blank],
    metrics.flatMap(({ label }, i) => [{
      value: label, columnSpan: metricSpans[i], height: 19, indent: 1, fontWeight: "bold",
      textColor: colors.muted, backgroundColor: colors.header, alignVertical: "center",
    } satisfies CellObject, ...Array<null>(metricSpans[i] - 1).fill(null)]),
    metrics.flatMap(({ value, color, count }, i) => [{
      value, type: Number, format: count ? "#,##0" : amountFormat, columnSpan: metricSpans[i], height: 26,
      indent: 1, fontSize: 15, fontWeight: "bold", textColor: color,
      backgroundColor: colors.header, align: "left", alignVertical: "center",
    } satisfies CellObject, ...Array<null>(metricSpans[i] - 1).fill(null)]),
    layout.map(({ label, right }): CellObject => ({
      value: label, align: right ? "right" : "left", alignVertical: "center", height: 24,
      fontWeight: "bold", textColor: colors.ink, backgroundColor: colors.header,
      bottomBorderColor: colors.accent, bottomBorderStyle: "thin",
    })),
  ];
  const headerRows = data.length;
  const outline = new Map<number, RowOutline>();
  const sortValue = reportColumns.find((column) => column.key === sort.key)?.sortValue;
  let rowIndex = 0;
  const addRows = (group: readonly Row[], level: number) => {
    for (const row of group) {
      const { children } = row;
      const collapsed = Boolean(children?.length);
      if (level > 0 || collapsed) {
        outline.set(data.length + 1, { level, collapsed, hidden: level > 0 });
      }
      const backgroundColor = rowIndex++ % 2 === 0 ? "#FFFFFF" : colors.alternate;
      data.push(valuesOf(row).map((value, index): CellObject => {
        const { type } = reportColumns[index];
        const cell: CellObject = { value, backgroundColor, alignVertical: "top" };
        if (type === "text") return { ...cell, wrap: true, indent: level, fontWeight: collapsed ? "bold" : undefined, align: "left" };
        if (typeof value !== "number") return { ...cell, align: "right" };
        const numeric: CellObject = { ...cell, type: Number, align: "right" };
        if (type === "main") return { ...numeric, format: `+${amountFormat};-${amountFormat};${amountFormat}`, textColor: netColor(value), fontWeight: "bold" };
        if (type === "money") return { ...numeric, format: amountFormat };
        return { ...numeric, format: type === "count" ? "#,##0" : "0.0%", textColor: colors.muted };
      }));
      if (children?.length) addRows(sortValue ? sortRows(children, sortValue, sort.dir) : children, level + 1);
    }
  };
  addRows(rows, 0);

  const blob = await writeXlsxFile(data, {
    sheet: title,
    stickyRowsCount: headerRows,
    showGridLines: false,
    orientation: "landscape",
    columns: layout.map(({ excelWidth }) => ({ width: excelWidth })),
  }, {
    fontFamily: "Arial",
    fontSize: 10,
    features: [{
      files: { transform: { "xl/worksheets/sheet{id}.xml": { transform: (xml) => addRowOutline(xml, outline) } } },
    }],
  }).toBlob();
  downloadBlob(blob, fileName);
}
