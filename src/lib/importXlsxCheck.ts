import type { ExistingImportOperation, ImportCache, ImportDicts, ImportPlan, ParsedRow } from "./importRows";
import type { NewCounterpartyDraft } from "./zenmoneyPush";

export interface ImportCheckContext {
  dicts: ImportDicts;
  cache: ImportCache;
  existing: ExistingImportOperation[];
  stamp: number;
  counterparties: NewCounterpartyDraft[];
}

export type ImportCheckRequest = {
  context: ImportCheckContext;
  source: { file: File } | { rows: ParsedRow[]; fingerprint: string };
};

export type ImportCheckResponse =
  | { plan: ImportPlan; fingerprint: string }
  | { error: string };

/** Идентификатор партии импорта. Формат совпадает с уже сохранёнными партиями. */
export function fileFingerprint(name: string, bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < view.length; i++) {
    h1 = (h1 ^ view[i]) >>> 0;
    h1 = (h1 * 16777619) >>> 0;
    if (i % 3 === 0) h2 = ((h2 << 5) - h2 + view[i]) >>> 0;
  }
  return `${name}:${view.length}:${h1.toString(36)}${h2.toString(36)}`;
}
