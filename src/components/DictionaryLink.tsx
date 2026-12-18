import { BookOpen } from "lucide-react";
import { Link } from "react-router-dom";

export function DictionaryLink({ dictionary }: { dictionary: "categories" | "counterparties" }) {
  return (
    <Link
      to={`/settings?tab=operations&dictionary=${dictionary}`}
      className="chip size-[42px] justify-center p-0 hover:bg-border"
      aria-label="Справочник"
      title={dictionary === "categories" ? "Справочник категорий" : "Справочник контрагентов"}
    >
      <BookOpen className="w-4 h-4" aria-hidden="true" />
    </Link>
  );
}
