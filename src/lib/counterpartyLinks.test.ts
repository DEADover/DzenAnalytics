import { expect, it } from "vitest";
import { fullDiff } from "../../e2e/fixtures/zenAccount";
import { applyDiff } from "./zenmoneyCache";
import { counterpartyLinks } from "./counterpartyLinks";
import { buildPushItems } from "./zenmoneyPush";

function fixture() {
  const diff = fullDiff(100);
  const sample = diff.transaction.find(t => t.payee === "Пятёрочка")!;
  return applyDiff(null, {
    ...diff,
    merchant: ["Маяк", "Маяк", "Рынок"].map((title, i) => ({
      title, id: "m" + i, user: sample.user, changed: 100,
    })),
    transaction: ["m0", "m1", "m1", "m2", null].map((merchant, i) => ({
      ...sample, id: "t" + i, merchant, payee: "Банк " + i,
    })),
  });
}

it("сохраняет ID одноимённых контрагентов, учитывает перенос и отмену без изменения кэша", () => {
  const cache = fixture();
  const result = counterpartyLinks(cache, [], {t1: {comment: "Да"}, t2: {brand: " Рынок "}}, {}, new Set(), new Set());
  expect(result.byMerchant.get("m0")).toEqual(["t0"]);
  expect(result.byMerchant.get("m1")).toEqual(["t1"]);
  expect(result.byMerchant.get("m2")).toEqual(["t2", "t3"]);
  expect(counterpartyLinks(cache, [], {}, {}, new Set(), new Set()).byMerchant.get("m1")).toEqual(["t1", "t2"]);
});

it("после появления тёзки не переносит точную привязку в его карточку", () => {
  const cache = fixture();
  cache.transactions[4].payee = "Маяк";
  const edits = { t4: { brand: "Маяк" } };
  const bases = { t4: { brand: { base: null, at: 1, exactMerchantId: "m0" } } };
  const { byMerchant } = counterpartyLinks(cache, [], edits, {}, new Set(), new Set(), {}, {}, bases);
  expect(byMerchant.get("m0")).toEqual(["t0", "t4"]);
  expect(byMerchant.get("m1")).toEqual(["t1", "t2"]);
  const built = buildPushItems(edits, cache, 101, undefined, [], {}, { bases, deleted: [], merges: {} });
  expect(built.toPush).toEqual([]);
  expect(built.skipped[0].reason).toContain("Точного совпадения больше нет");
});

it("выбор контрагента совпадает с отправкой, включая свободный текст, очистку и новую запись", () => {
  const cache = fixture();
  const created = [{id: "local", title: "Сад"}];
  const edits = {t0: {brand: "маяк"}, t1: {brand: null}, t2: {brand: "Сад"}, t3: {brand: "Маяк"}, t4: {brand: "Рынок"}};
  const {byMerchant, payees} = counterpartyLinks(cache, created, edits, {}, new Set(), new Set());
  expect([...payees]).toEqual([["t0", "маяк"]]);
  expect(byMerchant.get("local")).toEqual(["t2"]);
  expect(byMerchant.get("m1")).toEqual(["t3"]);
  expect(byMerchant.get("m2")).toEqual(["t4"]);
  const built = buildPushItems(edits, cache, 101, undefined, created);
  expect(built.toPush).toHaveLength(5);
  for (const {id, zen} of built.toPush) {
    if (zen.merchant) expect(byMerchant.get(zen.merchant)).toContain(id);
    else expect(payees.get(id) ?? null).toBe(zen.payee);
  }
});

it("удалённые операции исключаются, а черновик при ответе сервера не задваивается", () => {
  const cache = fixture();
  const first = cache.transactions[0];
  const drafts = {
    t0: {...first, merchant: "m2"},
    other: {...first, id: "other", merchant: "m2"},
  };
  const hidden = new Set(["t3", "t4"]);
  const initial = counterpartyLinks(cache, [], {}, drafts, new Set(), hidden);
  expect(initial.byMerchant.get("m0")).toEqual(["t0"]);
  expect(initial.byMerchant.get("m2")).toEqual(["other"]);
  expect(initial.payees.size).toBe(0);
  const resend = counterpartyLinks(cache, [], {}, drafts, new Set(["t0"]), hidden);
  expect(resend.byMerchant.has("m0")).toBe(false);
  expect(resend.byMerchant.get("m2")).toEqual(["t0", "other"]);
});

it("новое название доступно до отправки, старое не забирает операции одноимённой записи", () => {
  const cache = fixture();
  const edits = {t0: {brand: "Маяк"}, t2: {brand: "Утро"}, t3: {brand: "Рынок"}, t4: {brand: "Базар"}};
  const renames = {m0: "Утро", m2: "Базар"};
  const {byMerchant} = counterpartyLinks(cache, [], edits, {}, new Set(), new Set(), renames);
  expect(byMerchant.get("m0")).toEqual(["t2"]);
  expect(byMerchant.get("m1")).toEqual(["t0", "t1"]);
  expect(byMerchant.get("m2")).toEqual(["t3", "t4"]);
  const built = buildPushItems(edits, cache, 101, undefined, [], renames);
  expect(built.toPush.map(t => t.zen.merchant)).toEqual(["m1", "m0", "m2", "m2"]);
});

it("объединение учитывает черновик, индивидуальный перенос и снятие связи, отмена сохраняет правки", () => {
  const cache = fixture();
  const edits = {t1: {brand: "Рынок"}, t2: {brand: null}};
  const drafts = {local: {...cache.transactions[1], id: "local"}};
  const preview = counterpartyLinks(cache, [], edits, drafts, new Set(), new Set(), {}, {m1: "m0"});
  expect(preview.byMerchant.get("m0")).toEqual(["t0", "local"]);
  expect(preview.byMerchant.has("m1")).toBe(false);
  expect(preview.byMerchant.get("m2")).toEqual(["t1", "t3"]);
  const reverted = counterpartyLinks(cache, [], edits, drafts, new Set(), new Set());
  expect(reverted.byMerchant.get("m1")).toEqual(["local"]);
  expect(reverted.byMerchant.get("m2")).toEqual(["t1", "t3"]);
});

it("на большой истории каждая видимая операция попадает только в одну группу", () => {
  const cache = fixture();
  const sample = cache.transactions[0];
  const hidden = new Set<string>();
  const edits: Record<string, {brand: string}> = {};
  cache.transactions = Array.from({length: 30000}, (_, i) => {
    const id = "op-" + i;
    if (i % 5 === 0) hidden.add(id);
    if (i % 3 === 0) edits[id] = {brand: "Рынок"};
    return {...sample, id, merchant: i % 2 ? "m1" : null, deleted: i % 7 === 0};
  });
  const {byMerchant, payees} = counterpartyLinks(cache, [], edits, {}, new Set(), hidden);
  const all = [...byMerchant.values()].flat().concat([...payees.keys()]);
  expect(all.length).toBe(cache.transactions.filter(t => !hidden.has(t.id) && !t.deleted).length);
  expect(new Set(all).size).toBe(all.length);
  expect(byMerchant.get("m2")).toHaveLength(cache.transactions.filter(t => !hidden.has(t.id) && !t.deleted && edits[t.id]).length);
});
