import { CategoryDot } from "./CategoryDot";
import { SortButton } from "./table/TableParts";
import type { DirectoryColumn, DirectorySort } from "../lib/counterpartySummary";

const labels = { title: "Название", category: "Основная категория", count: "Операций", last: "Последняя операция" };
export function DirectoryHeader({column, sort, onChange}: {
  column: DirectoryColumn; sort: DirectorySort; onChange: (sort: DirectorySort) => void;
}) {
  const active = sort.key === column;
  const first = column === "title" || column === "category" ? "asc" : "desc";
  const label = column === "count" ? <>
    <span className="max-sm:sr-only">{labels.count}</span>
    <span aria-hidden className="sm:hidden">Опер.</span>
  </> : labels[column];
  return <SortButton label={label} sort={{
    active, dir: active ? sort.dir : first,
    onToggle: () => onChange(!active ? {key: column, dir: first}
      : sort.dir === first ? {key: column, dir: first === "asc" ? "desc" : "asc"}
      : {key: "title", dir: "asc"}),
  }} />;
}

export function MainCategory({name}: {name?: string}) {
  return name ? <span className="flex items-center gap-2 min-w-0" title={name}>
    <CategoryDot category={name} size="size-4" /><span className="truncate">{name}</span>
  </span> : <span className="text-muted/70">—</span>;
}
