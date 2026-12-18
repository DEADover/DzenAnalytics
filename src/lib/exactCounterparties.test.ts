import { describe, expect, it } from "vitest";
import { fullDiff } from "../../e2e/fixtures/zenAccount";
import { exactLink, exactMerchantIndex } from "./exactCounterparties";
import { applyDiff } from "./zenmoneyCache";
import { buildPushItems, reconcilePendingEdits } from "./zenmoneyPush";

const diff = fullDiff(100);
const row = { ...diff.transaction.find(tx => tx.payee === "Пятёрочка")!, payee: "Кофе", originalPayee: "BANK 22", viewed: false };
const merchant = { id: "coffee", title: "Кофе", user: row.user, changed: 100 };
const changes = { created: [], deleted: [], renames: {}, merges: {} };
const index = exactMerchantIndex([merchant], changes);

describe("точная привязка контрагентов", () => {
  it("сверяет payee, игнорируя только пробелы по краям", () => {
    expect(exactLink({ ...row, payee: "  Кофе " }, index)).toEqual({ id: row.id, title: "Кофе", merchant: "coffee" });
    for (const payee of [null, "", " ", "Кофё", "Кофе.", "Кофе 1", "кофе", "Ко фе", "Coffee"]) {
      expect(exactLink({ ...row, payee, originalPayee: "Кофе" }, index)).toBeNull();
    }
  });

  it("пропускает переводы, удалённые операции и любые имеющиеся привязки", () => {
    for (const patch of [{ income: 1 }, { deleted: true }, { merchant: "unknown" }, { merchant: merchant.id }]) {
      expect(exactLink({ ...row, ...patch }, index)).toBeNull();
    }
  });

  it("исключает дубли и незавершённые правки справочника", () => {
    const duplicate = { ...merchant, id: "other", title: " Кофе " };
    expect(exactLink(row, exactMerchantIndex([merchant, duplicate], changes))).toBeNull();
    const pending: Partial<Parameters<typeof exactMerchantIndex>[1]>[] = [
      { created: [duplicate] }, { deleted: ["coffee"] }, { merges: { coffee: "other" } },
      { renames: { coffee: "Кофейня" } }, { renames: { other: "Кофе" } },
    ];
    for (const patch of pending) {
      expect(exactLink(row, exactMerchantIndex([merchant], { ...changes, ...patch }))).toBeNull();
    }
    expect(exactLink(row, exactMerchantIndex([], { ...changes, created: [merchant] }))).toBeNull();
  });

  const cache = applyDiff(null, { ...diff, merchant: [merchant], transaction: [row] });
  const bases = { [row.id]: { brand: { at: 100, base: null, exactMerchantId: merchant.id } } };
  const build = (cloud = cache) => buildPushItems({ [row.id]: { brand: "Кофе" } }, cloud, 200,
    undefined, [], {}, { bases, deleted: [], merges: {} });

  it("меняет только merchant и время правки, без отметки о просмотре", () => {
    expect(build().toPush).toEqual([{ id: row.id, zen: { ...row, merchant: merchant.id, changed: 200 } }]);
  });

  it("снова проверяет уникальность, получателя и id перед отправкой", () => {
    const other = { ...merchant, id: "other" };
    for (const patch of [
      { merchants: [] }, { merchants: [other] }, { merchants: [merchant, other] },
      { transactions: [{ ...row, payee: "Другое" }] }, { transactions: [{ ...row, merchant: other.id }] },
    ]) {
      const result = build({ ...cache, ...patch });
      expect(result.toPush).toEqual([]);
      expect(result.skipped).toHaveLength(1);
    }
  });

  it("распознаёт уже принятую привязку после потери ответа", () => {
    const cloud = { ...cache, transactions: [{ ...row, merchant: merchant.id }] };
    const result = reconcilePendingEdits(build(cloud), bases, cloud, new Set(), {});
    expect(result.confirmed).toEqual([row.id]);
    expect(result.pending).toEqual([]);
  });
});
