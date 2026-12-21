import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fullDiff } from "../../e2e/fixtures/zenAccount";
import { useCounterpartyEditsStore } from "../store/useCounterpartyEditsStore";
import { useDataStore } from "../store/useDataStore";
import { useEditsStore } from "../store/useEditsStore";
import { useToastStore } from "../store/useToastStore";
import { bulkEditWithUndo, otherUnlinkedOperations, saveCardBinding } from "./undoable";
import { counterpartyLinks } from "./counterpartyLinks";
import * as db from "./db";
import * as memo from "./zenCacheMemo";
import { applyDiff } from "./zenmoneyCache";
import { buildPushItems } from "./zenmoneyPush";
import { releasePush } from "./pushHold";
import { tx } from "../test/fixtures";

function fixture(names = ["TASTY COFFEE", "Маяк"]) {
  const diff = fullDiff(100);
  const t = diff.transaction.find(t => t.payee === "Пятёрочка")!;
  return applyDiff(null, {
    ...diff,
    merchant: names.map((title,i) => ({id:"m"+i,title,user:t.user,changed:t.changed})),
    transaction: Array.from({length: 20}, (_,i) => ({
      ...t, id:"t"+i, merchant:i < 18 ? "m0" : i === 18 ? "m1" : null, payee:"Банк "+i,
    })),
  });
}

const edits = () => useEditsStore.getState().edits;
const selected = Array.from({length:18}, (_, i) => "t"+i);
beforeEach(() => {
  vi.spyOn(db, "loadJSON").mockResolvedValue(null);
  vi.spyOn(db, "saveJSON").mockResolvedValue(undefined);
  vi.spyOn(memo, "getZenCache").mockResolvedValue(fixture());
  useDataStore.setState({ refresh: vi.fn().mockResolvedValue(undefined) });
});
afterEach(() => {
  vi.restoreAllMocks();
  releasePush();
  useDataStore.setState(useDataStore.getInitialState());
  useEditsStore.setState(useEditsStore.getInitialState());
  useCounterpartyEditsStore.setState(useCounterpartyEditsStore.getInitialState());
  useToastStore.setState(useToastStore.getInitialState());
});

it("при смене регистра сохраняет прежний ID, без очереди и дубля", async () => {
  const cache = fixture(["ALLSOFT"]);
  vi.mocked(memo.getZenCache).mockResolvedValue(cache);
  await bulkEditWithUndo(["t0"], { brand: " AllSoft " });
  expect(edits()).toEqual({});
  expect(useCounterpartyEditsStore.getState().created).toEqual([]);
  expect(db.saveJSON).not.toHaveBeenCalled();
});

it("при совпадении по разделителям привязывает к существующему, при отмене возвращает исходную запись", async () => {
  const cache = fixture(["ALLSOFT", "Яндекс-Маркет"]);
  vi.mocked(memo.getZenCache).mockResolvedValue(cache);
  await bulkEditWithUndo(["t0"], {brand: "Яндекс  маркет."});
  expect(edits()).toEqual({t0: {brand: "Яндекс-Маркет"}});
  expect(buildPushItems(edits(), cache).toPush[0].zen.merchant).toBe("m1");
  expect(useCounterpartyEditsStore.getState().created).toEqual([]);
  await useToastStore.getState().runUndo();
  expect(edits()).toEqual({});
  expect(counterpartyLinks(cache, [], edits(), {}, new Set(), new Set()).byMerchant.get("m0")).toEqual(selected);
});

it("пробелы по краям названия не меняют привязку и не создают правок", async () => {
  expect(await bulkEditWithUndo(selected, {brand:" TASTY COFFEE "})).toBe(true);
  expect(edits()).toEqual({});
  const links = counterpartyLinks(fixture(), [], edits(), {}, new Set(), new Set());
  expect(links.byMerchant.get("m0")).toEqual(selected);
  expect(links.payees.size).toBe(1);
  expect(db.saveJSON).not.toHaveBeenCalled();
});

it("в смешанном списке привязывает получателя и переносит чужую операцию, сохраняя выписку и отмену", async () => {
  const cache = fixture();
  await bulkEditWithUndo([...selected, "t18","t19"], {brand:"TASTY COFFEE"});
  expect(edits()).toEqual({t18:{brand:"TASTY COFFEE"}, t19:{brand:"TASTY COFFEE"}});
  const links = counterpartyLinks(cache, [], edits(), {}, new Set(), new Set());
  expect(links.byMerchant.get("m0")).toHaveLength(20);
  expect(links.payees.size).toBe(0);
  expect(buildPushItems(edits(),cache,101).toPush.map(t => t.zen)).toMatchObject([
    {merchant:"m0",payee:"Банк 18"}, {merchant:"m0",payee:"Банк 19"},
  ]);
  await useToastStore.getState().runUndo();
  expect(edits()).toEqual({});
});

it("не переносит операции между одноимёнными записями при дополнении комментария", async () => {
  const cache = fixture(["КОФЕ","КОФЕ"]);
  vi.mocked(memo.getZenCache).mockResolvedValue(cache);
  await bulkEditWithUndo(["t0","t18"], {brand:"КОФЕ"}, "чек");
  expect(edits()).toEqual({t0:{comment:"чек"}, t18:{comment:"чек"}});
  expect(buildPushItems(edits(),cache,101).toPush.map(t => t.zen)).toMatchObject([
    {merchant:"m0",payee:"Банк 0",comment:"чек"}, {merchant:"m1",payee:"Банк 18",comment:"чек"},
  ]);
});

it.each(["TASTY COFFEE", "Tasty Coffee", "Tasty-Coffee"])("при дублях выбирает самый частый ID для нового получателя (%s)", async other => {
  const cache = fixture(["TASTY COFFEE", other]);
  cache.merchants.reverse();
  vi.mocked(memo.getZenCache).mockResolvedValue(cache);
  expect(await bulkEditWithUndo(["t0","t19"], {brand:other})).toBe(true);
  expect(edits()).toEqual({t19:{brand:"TASTY COFFEE"}});
  expect(useCounterpartyEditsStore.getState().created).toEqual([]);
  expect(buildPushItems(edits(),cache,101).toPush.map(t => t.zen.merchant)).toEqual(["m0"]);
});

it("учитывает отложенные переименования, новых контрагентов и уже изменённые связи", async () => {
  useCounterpartyEditsStore.setState({renames:{m0:"Кофейня"}, created:[{id:"draft",title:"Булочная"}]});
  await useEditsStore.getState().setEdit("t18",{brand:"Кофейня"});
  await bulkEditWithUndo(["t0","t18","t19"], {brand:"Кофейня"});
  expect(edits()).toEqual({t18:{brand:"Кофейня"},t19:{brand:"Кофейня"}});
  await bulkEditWithUndo(["t18"], {brand:"Булочная"});
  expect(edits().t18.brand).toBe("Булочная");
  await useToastStore.getState().runUndo();
  expect(edits().t18.brand).toBe("Кофейня");
});

it("не применяет нечёткое сравнение и сохраняет свободное написание без словаря", async () => {
  await bulkEditWithUndo(["t0"], {brand:"Tasty Cofee"});
  expect(useCounterpartyEditsStore.getState().created).toMatchObject([{title:"Tasty Cofee"}]);
  vi.mocked(memo.getZenCache).mockResolvedValue(null);
  await bulkEditWithUndo(["t1"], {brand:"Tasty Coffee"});
  expect(useCounterpartyEditsStore.getState().created).toHaveLength(1);
  expect(edits()).toEqual({t0:{brand:"Tasty Cofee"},t1:{brand:"Tasty Coffee"}});
});

it.each(["Apple", "Tasty Coffee 2"])("создаёт одну запись «%s» для 18 операций, сохраняет выписку и отменяет только свою запись", async title => {
  const cache = fixture();
  const prior = {id:"prior", title:"Булочная"};
  useCounterpartyEditsStore.setState({created:[prior]});
  await useEditsStore.getState().setEdit("t0", {comment:"Старый комментарий"});
  await bulkEditWithUndo(selected, {brand:`  ${title}  `});
  const {created} = useCounterpartyEditsStore.getState();
  expect(created).toMatchObject([prior, {title}]);
  expect(created[1].id).not.toBe("m0");
  const links = counterpartyLinks(cache, created, edits(), {}, new Set(), new Set());
  expect(links.byMerchant.get(created[1].id)).toEqual(selected);
  const items = buildPushItems(edits(), cache, 101, undefined, created);
  expect(items.toPush.map(t => t.zen)).toMatchObject(selected.map((id,i)=>({
    id, merchant:created[1].id, payee:"Банк "+i,
  })));
  await useToastStore.getState().runUndo();
  expect(useCounterpartyEditsStore.getState().created).toEqual([prior]);
  expect(edits()).toEqual({t0:{comment:"Старый комментарий"}});
  expect(counterpartyLinks(cache, [prior], edits(), {}, new Set(), new Set()).byMerchant.get("m0")).toEqual(selected);
});

it("две правки до отправки используют одну новую запись при точном совпадении", async () => {
  await Promise.all([
    bulkEditWithUndo(["t0"], {brand:"Apple"}),
    bulkEditWithUndo(["t18"], {brand:"Apple"}),
  ]);
  expect(useCounterpartyEditsStore.getState().created).toMatchObject([{title:"Apple"}]);
  expect(edits()).toEqual({t0:{brand:"Apple"}, t18:{brand:"Apple"}});
  await useToastStore.getState().runUndo();
  expect(edits()).toEqual({t0:{brand:"Apple"}});
  expect(useCounterpartyEditsStore.getState().created).toHaveLength(1);
});

it("переиспользует ещё не отправленного контрагента независимо от регистра", async () => {
  await bulkEditWithUndo(["t0","t1"], {brand:"Apple"});
  await bulkEditWithUndo(["t1","t18"], {brand:"APPLE"});
  const {created} = useCounterpartyEditsStore.getState();
  expect(created).toMatchObject([{title:"Apple"}]);
  const links = counterpartyLinks(fixture(), created, edits(), {}, new Set(), new Set());
  expect(links.byMerchant.get(created[0].id)).toEqual(["t0","t1","t18"]);
});

it("не оставляет пустого контрагента при ошибке записи операции", async () => {
  vi.mocked(db.saveJSON).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("quota"));
  await expect(bulkEditWithUndo(["t0"], {brand:"Apple"})).rejects.toThrow("quota");
  expect(useCounterpartyEditsStore.getState().created).toEqual([]);
  expect(edits()).toEqual({});
});

it("не создаёт контрагента для переводов между своими счетами, в смешанном списке привязывает покупки", async () => {
  useDataStore.setState({transactions: [
    tx({id: "t0", kind: "transfer", category: "Перевод"}), tx({id: "t1"}),
  ]});
  expect(await bulkEditWithUndo(["t0"], {brand: "Apple"})).toBe(false);
  expect(useCounterpartyEditsStore.getState().created).toHaveLength(0);
  expect(await bulkEditWithUndo(["t0", "t1"], {brand: "Apple"})).toBe(true);
  expect(edits()).toEqual({t1: {brand: "Apple"}});
  expect(useCounterpartyEditsStore.getState().created).toMatchObject([{title: "Apple"}]);
});

it("отправка не заменяет выбранный ID другим одноимённым контрагентом", () => {
  const cache = fixture(["Дубль", "Дубль"]);
  const result = buildPushItems({ t19: { brand: "Дубль" } }, cache, 101, undefined, [], {}, {
    bases: { t19: { brand: { base: null, at: 1, selectedMerchantId: "m1" } } },
    deleted: [], merges: {},
  });
  expect(result.toPush).toEqual([]);
  expect(result.skipped).toEqual([{ id: "t19", reason: "Справочник изменился. Выберите контрагента заново." }]);
});

function cardFixture() {
  const cache = fixture();
  const base = cache.transactions.find(t => t.id === "t19")!;
  cache.transactions = [
    base, {...base, id:"same", payee:"  БАНК   19 "},
    {...base, id:"linked", merchant:"m0"}, {...base, id:"unknown", merchant:"unknown"},
    {...base, id:"other", payee:"Банк 19 А"}, {...base, id:"transfer"},
    {...base, id:"pending"}, {...base, id:"deleted", deleted:true},
  ];
  vi.spyOn(memo, "peekZenCache").mockReturnValue(cache);
  vi.mocked(memo.getZenCache).mockResolvedValue(cache);
  useDataStore.setState({transactions:cache.transactions.map(({id}) =>
    tx({id, kind:id === "transfer" ? "transfer" : "expense"}))});
  useEditsStore.setState({edits:{pending:{brand:"Маяк"}}});
  return cache;
}

it("в карточке выбирает только операции без связи с тем же получателем, не копирует остальные поля", async () => {
  cardFixture();
  const payee = "Банк 19";
  const otherIds = otherUnlinkedOperations("t19", payee).map(t => t.id);
  expect(otherIds).toEqual(["same"]);
  const patch = {brand:"Маяк", comment:"Только эта покупка", date:"2026-03-01"};
  expect(await saveCardBinding("t19", patch, {payee, otherIds, merchantId:"m1"})).toBe(true);
  expect(edits()).toEqual({pending:{brand:"Маяк"}, same:{brand:"Маяк"}, t19:patch});
  await useToastStore.getState().runUndo();
  expect(edits()).toEqual({pending:{brand:"Маяк"}});
});

it.each(["получатель", "привязка", "контрагент"])("если изменился элемент выбора (%s), не сохраняет группу частично", async change => {
  const cache = cardFixture();
  const payee = "Банк 19";
  const otherIds = otherUnlinkedOperations("t19", payee).map(t => t.id);
  if (change === "получатель") cache.transactions[1].payee = "Другой";
  if (change === "привязка") cache.transactions[1].merchant = "m0";
  if (change === "контрагент") cache.merchants[1].id = "новый-id";
  expect(await saveCardBinding("t19", {brand:"Маяк"}, {payee, otherIds, merchantId:"m1"})).toBe(false);
  expect(edits()).toEqual({pending:{brand:"Маяк"}});
  expect(useCounterpartyEditsStore.getState().created).toHaveLength(0);
  expect(db.saveJSON).not.toHaveBeenCalled();
});
