import { describe, expect, it } from "vitest";
import { DEMO_TODAY, demoDiff, updateDemoBalances } from "./demoAccount";
import { DEMO_TOKEN, isDemoToken, respondDemo } from "./demoServer";

describe("demoDiff — история до «сегодня»", () => {
  it("для любой даты операции доходят ровно до неё, текущий месяц не пустой", () => {
    for (const today of ["2026-10-05", "2027-03-31", "2026-02-28", DEMO_TODAY]) {
      const d = demoDiff(1, today);
      const dates = d.transaction.map((t) => t.date).sort();
      expect(dates[dates.length - 1] <= today).toBe(true);
      expect(dates.some((x) => x.slice(0, 7) === today.slice(0, 7))).toBe(true);
      // Без малого два года истории.
      expect(dates[0].slice(0, 7) <= `${Number(today.slice(0, 4)) - 1}-${today.slice(5, 7)}`).toBe(true);
    }
  });

  it("события года — в своих месяцах при любом «сегодня»", () => {
    for (const today of ["2027-03-10", "2026-10-05", "2028-01-20"]) {
      const d = demoDiff(1, today);
      const salary = d.transaction.filter((t) => t.comment?.startsWith("Зарплата за"));
      expect(salary.every((t) => t.date.endsWith("-05"))).toBe(true);
      const months = (tag: string) => new Set(d.transaction.filter((t) => t.tag?.[0] === tag).map((t) => t.date.slice(5, 7)));
      // Отпуск — летом, подарки — в декабре и к 8 Марта.
      for (const m of months("t-travel")) expect(["06", "07"]).toContain(m);
      for (const m of months("t-gifts")) expect(["03", "12"]).toContain(m);
      expect(months("t-travel").size).toBeGreaterThan(0);
    }
  });

  it("пять лет истории, комментарий у каждой операции, хэштеги и удалённые дубли", () => {
    const d = demoDiff(1, "2026-10-05");
    const dates = d.transaction.map((t) => t.date).sort();
    expect(dates[0].slice(0, 7)).toBe("2021-11");
    expect(d.transaction.every((t) => !!t.comment && t.comment.trim().length > 0)).toBe(true);
    const text = d.transaction.map((t) => t.comment).join(" ");
    for (const tag of ["#Отпуск", "#Лечение", "#Кот", "#Собака"]) expect(text).toContain(tag);
    // Хэштеги — не у каждой второй операции.
    const tagged = d.transaction.filter((t) => t.comment?.includes("#")).length;
    expect(tagged / d.transaction.length).toBeLessThan(0.1);
    expect(d.transaction.filter((t) => t.deleted).length).toBeGreaterThan(10);
    expect(d.tag.find((t) => t.id === "t-pets")?.title).toBe("Животные");
  });

  it("есть возвраты — поступления в категорию расходов, после покупки", () => {
    const d = demoDiff(1, "2026-10-05");
    const expenseTags = new Set(d.tag.filter((t) => t.showOutcome && !t.showIncome).map((t) => t.id));
    const refunds = d.transaction.filter((t) => t.income > 0 && t.outcome === 0 && expenseTags.has(t.tag?.[0] ?? ""));
    expect(refunds.length).toBeGreaterThan(20);
    expect(new Set(refunds.map((t) => t.tag![0])).size).toBeGreaterThanOrEqual(3);
    expect(refunds.every((t) => t.comment && /возврат|вернул/i.test(t.comment))).toBe(true);
  });

  it("комментарии разнообразные: ни один не повторяется слишком часто", () => {
    const d = demoDiff(1, "2026-10-05");
    const counts = new Map<string, number>();
    for (const t of d.transaction) counts.set(t.comment!, (counts.get(t.comment!) ?? 0) + 1);
    expect(counts.size).toBeGreaterThan(250);
    const top = Math.max(...counts.values());
    expect(top / d.transaction.length).toBeLessThan(0.05);
    // Шаблоны заполнены.
    expect([...counts.keys()].some((c) => c.includes("{"))).toBe(false);
    expect([...counts.keys()]).toContain("Зарплата за август");
  });

  it("остатки счетов не уходят в минус ни на один день (кредитка — в пределах лимита)", () => {
    for (const today of ["2026-10-05", "2028-02-10", "2027-07-01"]) {
      const d = demoDiff(1, today);
      const bal = new Map(d.account.map((a) => [a.id, a.startBalance]));
      // Проверяем каждый промежуточный остаток. Подробности нужны только
      // для нарушений, иначе тысячи отдельных expect замедляют весь прогон.
      const breaches: string[] = [];
      for (const t of d.transaction.filter((x) => !x.deleted).sort((a, b) => a.date.localeCompare(b.date))) {
        bal.set(t.outcomeAccount, bal.get(t.outcomeAccount)! - t.outcome);
        bal.set(t.incomeAccount, bal.get(t.incomeAccount)! + t.income);
        for (const a of d.account) {
          const floor = a.creditLimit ? -a.creditLimit : 0;
          const balance = bal.get(a.id)!;
          if (!(balance >= floor)) breaches.push(`${a.title} ${t.date} — ${balance}, минимум ${floor}`);
        }
      }
      expect(breaches, today).toEqual([]);
    }
  });

  it("одна и та же дата — один и тот же аккаунт", () => {
    expect(JSON.stringify(demoDiff(1, "2026-11-02"))).toBe(JSON.stringify(demoDiff(1, "2026-11-02")));
  });

  it("планы — только будущие даты, от текущего месяца на три вперёд", () => {
    const today = "2026-10-15";
    const m = demoDiff(1, today).reminderMarker ?? [];
    expect(m.length).toBeGreaterThan(0);
    expect(m.every((x) => x.date > today && x.date <= "2027-01-31")).toBe(true);
  });
});

describe("respondDemo — «Дзен-мани» в браузере", () => {
  it("один долг меняет оба остатка, повтор, правка и удаление не удваивают сумму", () => {
    const demo = demoDiff(1, DEMO_TODAY);
    const cash = demo.account.find(a => a.id === "a-cash")!;
    const debt = demo.account.find(a => a.id === "a-debt-rub")!;
    const loan = { ...demo.transaction[0], deleted: false, outcomeAccount: cash.id,
      incomeAccount: debt.id, income: 123.45, outcome: 123.45 };
    const start = [cash, debt];
    const sent = updateDemoBalances(start, [], [loan]);
    expect(sent.map(a => a.balance)).toEqual([cash.balance - 123.45, 123.45]);
    expect(updateDemoBalances(sent, [loan], [loan])).toEqual(sent);
    const edit = { ...loan, income: 44.12, outcome: 44.12 };
    const edited = updateDemoBalances(sent, [loan], [edit]);
    expect(edited.map(a => a.balance)).toEqual([cash.balance - 44.12, 44.12]);
    expect(updateDemoBalances(edited, [edit], [{ ...edit, deleted: true }])).toEqual(start);
    expect(updateDemoBalances(edited, [edit], [])).toEqual(start);
  });

  it("первая синхронизация — аккаунт целиком, следующая — пусто", () => {
    expect(isDemoToken(DEMO_TOKEN)).toBe(true);
    expect(isDemoToken("настоящий")).toBe(false);
    const first = respondDemo({ serverTimestamp: 0 });
    expect(first.transaction.length).toBeGreaterThan(500);
    const next = respondDemo({ serverTimestamp: first.serverTimestamp });
    expect(next.transaction).toEqual([]);
    expect(next.serverTimestamp).toBeGreaterThan(first.serverTimestamp);
  });

  it("отправленное возвращается как принятое", () => {
    const tx = { id: "x1" } as never;
    const res = respondDemo({ serverTimestamp: 5, transaction: [tx] });
    expect(res.transaction).toEqual([tx]);
  });

  it("дозапрос справочника — целиком", () => {
    const res = respondDemo({ serverTimestamp: 5, forceFetch: ["user", "reminderMarker"] });
    expect(res.user.length).toBe(1);
    expect((res.reminderMarker ?? []).length).toBeGreaterThan(0);
    expect(res.transaction).toEqual([]);
  });
});
