import { useMemo, useState } from "react";
import { usePayeeOptions } from "../hooks/usePayeeOptions";
import { CounterpartyStatus } from "./CounterpartyStatus";
import { toast } from "../store/useToastStore";
import { Layers } from "lucide-react";
import { Combobox } from "./Combobox";
import { HashtagTextarea } from "./HashtagTextarea";
import { bulkEditWithUndo } from "../lib/undoable";
import { operationError } from "../lib/noticeText";
import { pluralOps } from "../lib/plural";
import { extractHashtags } from "../lib/aggregations";
import { useCategoryDictionary } from "../hooks/useCategoryDictionary";
import type { Transaction } from "../types";
import type { TransactionEdit } from "../store/useEditsStore";
import { Segmented } from "./Segmented";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { DateField } from "./DateField";
import { CategoryCascadePicker, type CategoryNode } from "./CategoryCascadePicker";
import { buildCategoryNodes } from "../lib/categoryNodes";
import { useZenTags } from "../hooks/useCategoryNodes";

/**
 * Bulk-edit modal. Lets the user change Категория (+подкатегория),
 * Получатель and/or Комментарий for many selected transactions at once.
 *
 * All fields are open inputs. A field is applied only if the user typed
 * something into it; empty fields are left untouched (their placeholder
 * reads "… без изменений"). So the user can change one, two, or all
 * three in one go.
 *
 * The patch mirrors the single-row modal: Получатель maps to `brand`
 * (Zenmoney's curated counterparty), category/subcategory feed the
 * pipeline which derives categoryFull. Portaled to <body> so it isn't
 * affected by ancestor layout (e.g. `space-y` margins).
 */
interface Props {
  selected: ReadonlySet<string>;
  allTransactions: Transaction[];
  onApplied: () => void;
  onClose: () => void;
}

export function BulkEditModal({ selected, allTransactions, onApplied, onClose }: Props) {
  const count = selected.size;
  // No enable-checkboxes: a field is "to be changed" iff the user typed
  // something into it. Empty = leave that field untouched.
  const [category, setCategory] = useState("");
  const [subcategory, setSubcategory] = useState("");
  const [payee, setPayee] = useState("");
  const [comment, setComment] = useState("");
  // Дата — всем выбранным одна. Удобно, когда операции внесли «сегодня» по
  // привычке, а были они на неделе. Время у каждой остаётся своим.
  const [date, setDate] = useState("");
  // «Заменить» overwrites the comment; «Дополнить» appends to the existing one.
  const [commentMode, setCommentMode] = useState<"replace" | "append">("replace");

  const [saving, setSaving] = useState(false);

  // Categories come from the dictionary as well as the dataset, so a category
  // created in Справочники can be used before it has a single operation.
  const dict = useCategoryDictionary();
  const payees = usePayeeOptions(allTransactions, category);

  const { categoryOptions, subcatByCategory, tagOptions } = useMemo(() => {
    const cats = new Set<string>(dict.roots);
    const subByCat = new Map<string, Set<string>>();
    for (const [root, subs] of dict.subsByRoot) {
      subByCat.set(root, new Set(subs));
    }
    const tags = new Set<string>();
    for (const t of allTransactions) {
      if (t.category) cats.add(t.category);
      if (t.category && t.subcategory) {
        let bucket = subByCat.get(t.category);
        if (!bucket) {
          bucket = new Set<string>();
          subByCat.set(t.category, bucket);
        }
        bucket.add(t.subcategory);
      }
      for (const h of extractHashtags(t.comment)) tags.add(h);
    }
    const cmp = (a: string, b: string) => a.localeCompare(b, "ru");
    return {
      categoryOptions: Array.from(cats).sort(cmp),
      subcatByCategory: subByCat,
      tagOptions: Array.from(tags).sort(cmp),
    };
  }, [allTransactions, dict]);

  // Тот же выбор категории, что в карточке операции: одно поле, родители
  // слева, подкатегории справа, поиск по обоим уровням.
  const zenTags = useZenTags();
  const categoryNodes = useMemo<CategoryNode[]>(
    () => buildCategoryNodes(categoryOptions, subcatByCategory, zenTags),
    [categoryOptions, subcatByCategory, zenTags]
  );

  const canApply =
    category.trim() !== "" || payee.trim() !== "" || comment.trim() !== "" || date !== "";

  async function apply() {
    const patch: TransactionEdit = {};
    if (category.trim()) {
      patch.category = category.trim();
      // Subcategory only travels with a category; empty → clear it.
      patch.subcategory = subcategory.trim() || null;
    }
    if (payee.trim()) {
      patch.brand = payee.trim();
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      patch.date = date;
    }
    const append = commentMode === "append" ? comment.trim() : "";
    if (comment.trim() && commentMode === "replace") {
      patch.comment = comment.trim();
    }
    if (Object.keys(patch).length === 0 && !append) return;
    setSaving(true);
    try {
      if (!await bulkEditWithUndo([...selected], patch, append)) return;
      onApplied();
      onClose();
    } catch (error) {
      toast(operationError(error, "Не удалось сохранить изменения. Проверьте выбранные операции."), {tone: "err", aboveModal: true});
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} width="lg">
      <ModalHeader
        icon={Layers}
        title="Массовое изменение"
        subtitle={`Выбрано ${count} ${pluralOps(count)}`}
      />

      <ModalBody>
        <p className="text-xs text-muted">
          Изменения применятся ко всем выбранным операциям.
        </p>

        {/* Category + subcategory */}
        <div>
          <label className="label block mb-1">Категория</label>
          <CategoryCascadePicker
            category={category}
            subcategory={subcategory}
            categories={categoryNodes}
            placeholder="Категория без изменений"
            clearable
            portal
            onChange={(cat, sub) => {
              setCategory(cat);
              setSubcategory(sub);
            }}
          />
        </div>

        {/* Payee */}
        <div>
          <div className="mb-1 flex items-center gap-1.5">
            <label className="label">Контрагент</label>
            <CounterpartyStatus value={payee} directory={payees.directory} />
          </div>
          <Combobox
            value={payee}
            {...payees.props}
            onChange={setPayee}
            placeholder="Контрагент без изменений"
            maxHeight="200px"
          />
        </div>

        {/* Date */}
        <div>
          <label className="label block mb-1">Дата</label>
          <DateField
            typeable
            value={date}
            onChange={(e) => setDate(e.target.value)}
            placeholder="Дата без изменений"
            className="input text-sm w-full"
          />
        </div>

        {/* Comment */}
        <div>
          <div className="flex items-center justify-between mb-1 gap-2">
            <label className="label">Комментарий</label>
            <Segmented
              size="sm"
              label="Как изменить комментарий"
              value={commentMode}
              onChange={setCommentMode}
              options={[
                { value: "replace", label: "Заменить" },
                { value: "append", label: "Дополнить" },
              ]}
            />
          </div>
          <HashtagTextarea
            value={comment}
            onChange={setComment}
            tags={tagOptions}
            rows={2}
            placeholder={
              commentMode === "append"
                ? "Текст добавится к текущему комментарию"
                : "Комментарий без изменений"
            }
            className="input text-sm w-full resize-y min-h-[2.5rem]"
          />
        </div>
      </ModalBody>

      <ModalFooter>
        <button onClick={onClose} className="btn-ghost text-sm">
          Отмена
        </button>
        <button
          onClick={apply}
          disabled={!canApply || saving}
          className="btn-primary text-sm"
        >
          Применить к выбранным ({count})
        </button>
      </ModalFooter>
    </Modal>
  );
}
