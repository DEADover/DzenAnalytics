import { expect, it } from "vitest";
import { fullDiff } from "../../e2e/fixtures/zenAccount";
import { applyDiff } from "./zenmoneyCache";
import type { EditsSnapshot, TransactionEdit } from "../store/useEditsStore";
import { directoryIndex, directoryStatus, undoEvent, appendEvent,saveAliases, emptyLog,
  type DirectoryEvent,type DirectoryQueue } from "./counterpartyHistory";
import { directoryStats, yearAgo,recordSeen } from "./counterpartyDetails";
import type { Transaction } from "../types";

function fixture() {
  const diff = fullDiff(100);
  const tx = diff.transaction[0];
  const merchant = ["Кофейня","Coffee","Кофейня 2"].map((title,i) => ({title,id:"m"+i,user:tx.user,changed:100}));
  const cache = applyDiff(null,{...diff,merchant,transaction:[{...tx,id:"t",merchant:"m1"}]});
  const queue:DirectoryQueue = {merges: {m1:"m0",m2:"m0"},deleted:["different"],renames:{},cleanup:{},created:[]};
  const e:DirectoryEvent = {id:"a",label:"Тест",at:1,links:[{from:"Coffee",to:"Кофейня",target:"m0",ids:[]}],
    removed:[{id:"m1",title:"Coffee",target:"m0",rename:"Кафе"},{id:"m2",title:"Кофейня 2",target:"m0"}],
    additions:[],serverLinks:[["t","m1"]],count:1};
  const edits:Record<string,TransactionEdit> = {};
  const local = {queue,edits,drafts:{}};
  const meta:EditsSnapshot = {edits,origins:{},bases:{}};
  return {e,cache,local,meta};
}

it("отменяет только группу, сохраняя прежнее имя и независимую очередь", () => {
  const {e,cache,local,meta} = fixture();
  undoEvent(e,cache,local,meta);
  expect(local.queue).toMatchObject({merges:{},renames:{m1:"Кафе"},deleted:["different"]});
});
it("не позволяет вернуть уже частично отправленную группу", () => {
  const {e,cache,local,meta} = fixture();
  cache.transactions[0].merchant = "m0";
  expect(directoryStatus(e,local,directoryIndex(cache))).toBe("Данные изменились после синхронизации");
  expect(() => undoEvent(e,cache,local,meta)).toThrow();
  expect(local.queue.merges).toEqual({m1:"m0",m2:"m0"});
});
it("при ручной отмене одной строки не снимает оставшиеся, отличает отправленную группу", () => {
  const {e,cache,local,meta} = fixture();
  delete local.queue.merges.m1;
  expect(() => undoEvent(e,cache,local,meta)).toThrow();
  expect(local.queue.merges).toEqual({m2:"m0"});
  local.queue.merges = {};
  cache.transactions[0].merchant = "m0";
  cache.merchants = [cache.merchants[0]];
  expect(directoryStatus(e,local,directoryIndex(cache))).toBe("Отправлено");
});
it("при отмене привязки оставляет исправленный комментарий и версию правки", () => {
  const {e,cache,local,meta} = fixture();
  const link:DirectoryEvent = {...e, removed:[],serverLinks:[],links:[{...e.links[0],ids:["t"]}]};
  local.edits.t = {brand:"Кофейня",comment:"Новая запись"};
  meta.bases.t = {brand:{base:null,at:1},comment:{base:"",at:2}};
  meta.origins.t = ["comment"];
  undoEvent(link,cache,local,meta);
  expect(local.edits.t).toEqual({comment:"Новая запись"});
  expect(meta.origins.t).toEqual(["comment"]);
  expect(meta.bases.t).toEqual({comment:{base:"",at:2}});
});
it("не удаляет нового контрагента, на которого позднее сослались другие операции", () => {
  const {e,cache,local,meta} = fixture();
  const additions = [{id:"new",title:"Сад"}];
  local.queue.created = additions;
  local.edits.another = {brand:"Сад"};
  expect(() => undoEvent({...e,removed:[],links:[],additions},cache,local,meta)).toThrow();
  expect(local.queue.created).toEqual(additions);
});
it("запоминает только после выбора и не создаёт повторных соответствий", () => {
  const {e} = fixture();
  const log = appendEvent(emptyLog,e);
  expect(log.saved).toHaveLength(0);
  const saved = saveAliases(saveAliases(log,e),e);
  expect(saved.saved).toEqual([{event:"a",from:"Coffee",to:"Кофейня",target:"m0"}]);
  expect(appendEvent(saved,{...e,id:"b"}).events[1].superseded).toBe(true);
});
it("даты появления не подменяются временем переименования или первой загрузки", () => {
  const known = recordSeen(undefined,["old"],["local"],10);
  expect(recordSeen(known,["old","local","other"],[],20)).toEqual({old:0,local:10,other:20});
  expect(yearAgo(new Date(2024,1,29))).toBe("2023-02-28");
});
it("возвраты снижают расходы, переводы не завышают обороты, выписка приоритетнее получателя", () => {
  const txs = ["expense","income","refund","transfer"].map((kind,i) => ({
    kind,date:"2026-01-0"+(i+1),amountBase:[500,1200,100,850][i],category:"Продукты",payeeRaw:"BANK",payee:"Кафе",
  })) as Transaction[];
  expect(directoryStats(txs.reverse())).toMatchObject({income:1200,expense:400,first:"2026-01-01",last:"2026-01-04",names:[["BANK",4]]});
});
