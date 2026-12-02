export interface RowOutline {
  level: number;
  hidden?: boolean;
  collapsed?: boolean;
}

/**
 * Группировка строк в листах write-excel-file. Итоговая строка находится над
 * деталями. Проверяем номера, чтобы обновление писателя не отключило группировку.
 */
export function addRowOutline(sheetXml: string, rows: number[] | ReadonlyMap<number, RowOutline>): string {
  const wanted = Array.isArray(rows)
    ? new Map<number, RowOutline>(rows.map((n) => [n, { level: 1 }]))
    : rows;
  if (wanted.size === 0) return sheetXml;

  let xml = sheetXml;
  if (!xml.includes("<sheetPr")) {
    xml = xml.replace(
      /(<worksheet\b[^>]*>)/,
      '$1<sheetPr><outlinePr summaryBelow="0"/></sheetPr>'
    );
  }
  let patched = 0;
  xml = xml.replace(/<row r="(\d+)"/g, (match, n: string) => {
    const row = wanted.get(Number(n));
    if (!row) return match;
    patched++;
    const level = row.level > 0 ? ` outlineLevel="${row.level}"` : "";
    return match + level + (row.hidden ? ' hidden="1"' : "") + (row.collapsed ? ' collapsed="1"' : "");
  });
  if (patched !== wanted.size) {
    throw new Error(`группировка строк: ожидали ${wanted.size}, разметили ${patched}`);
  }
  return xml;
}
