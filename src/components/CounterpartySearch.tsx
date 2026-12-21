import { ArrowRight, Combine, FileText, SearchX, User, UserPlus, Users } from "lucide-react";
import { literalIndex, type directorySearch, type DirectoryHit } from "../lib/counterpartyDetails";
import { formatNum } from "../lib/format";
import { pluralOps, pluralRu } from "../lib/plural";
import type { CounterpartyView } from "./CounterpartyViewMenu";

export type DirectorySearch = NonNullable<ReturnType<typeof directorySearch>> & {
  counts: Record<CounterpartyView, number>;
  orphanOps: number;
  go: (view: CounterpartyView) => void;
  clear: () => void;
};

function Highlight({text, query}: {text: string; query: string}) {
  const pos = literalIndex(text, query);
  // При совпадении по транслитерации или раскладке границы букв могут различаться.
  if (pos < 0) return text;
  return <>{text.slice(0, pos)}<mark className="rounded-sm bg-accent/15 text-inherit">{text.slice(pos, pos + query.length)}</mark>{text.slice(pos + query.length)}</>;
}

export function SearchName({title, query, hint}: {title: string; query?: string; hint?: DirectoryHit | null}) {
  if (!query) return title;
  const Icon = hint?.label === "В выписке" ? FileText : User;
  return <>
    <Highlight text={title} query={query} />
    {hint && <span className="block truncate text-xs leading-4 text-muted font-normal" title={hint.text}>
      <Icon aria-hidden className="hidden max-sm:inline size-3 mr-1 align-text-bottom" />
      <span className="max-sm:sr-only">{hint.label} · </span><Highlight text={hint.text} query={query} />
    </span>}
  </>;
}

const targets = [
  {id: "all", label: "Все контрагенты", icon: Users},
  {id: "duplicates", label: "Дубли", icon: Combine},
  {id: "orphans", label: "Без привязки", icon: UserPlus},
] as const;

export function SearchJumps({view, search, empty}: {
  view: CounterpartyView; search: DirectorySearch; empty: boolean;
}) {
  const {counts, query, go, clear, orphanOps} = search;
  const other = targets.filter(t => t.id !== view && counts[t.id] > 0);
  const recipients = formatNum(counts.orphans) + " " + pluralRu(counts.orphans, ["получатель", "получателя", "получателей"]);
  const links = other.map(({id, label, icon: Icon}) => {
    const n = counts[id];
    if (empty && id === "orphans") return (
      <button key={id} type="button" className="btn-primary text-sm" onClick={() => go(id)}>
        <Icon className="size-4" /> {n === 1 ? "Показать получателя" : "Показать получателей"} <ArrowRight className="size-4"/>
      </button>
    );
    return <button key={id} type="button" onClick={() => go(id)}
      className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-left text-sm max-sm:text-xs font-medium rounded-control-sm bg-accent/10 hover:bg-accent/20 text-accent transition-colors max-sm:flex-1 max-sm:px-1.5">
      <Icon className="size-4 shrink-0 max-[380px]:hidden"/>
      <span>{label}<span className="tabular-nums max-sm:block max-sm:font-normal">
        <span className="max-sm:hidden"> · </span>
        {id === "orphans" ? recipients : formatNum(n)}
        {id === "duplicates" && " " + pluralRu(n, ["группа", "группы", "групп"])}
      </span></span>
      <ArrowRight className="size-3.5 shrink-0 max-sm:ml-auto max-[380px]:hidden"/>
    </button>;
  });
  if (!empty) return links.length ? <div className="flex gap-1.5 flex-wrap justify-end">{links}</div> : null;

  const what = view === "all" ? "Контрагентов" : view === "orphans" ? "Получателей без привязки"
    : view === "duplicates" ? "Групп дублей" : "Записей в этом разделе";
  return <div className="px-3 py-9 text-center space-y-4 max-sm:py-6">
    <div className="grid place-items-center mx-auto size-11 rounded-control-lg bg-accent/10 text-accent"><SearchX className="size-6"/></div>
    <div role="status" className="space-y-1">
      <p className="font-semibold text-balance break-words max-sm:text-sm">{what} по запросу «{query}» нет</p>
      {view !== "orphans" && counts.orphans > 0 && <p className="text-muted text-sm">
        Без привязки · {recipients} · {formatNum(orphanOps)} {pluralOps(orphanOps)}
      </p>}
      {!links.length && <p className="text-muted text-sm">Попробуйте другое название или часть текста из выписки.</p>}
    </div>
    <div className="flex items-center flex-wrap justify-center gap-2 max-sm:flex-col">
      {links.length ? links : <button type="button" className="btn-ghost" onClick={clear}>Сбросить поиск</button>}
    </div>
  </div>;
}
