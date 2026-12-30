import { useMemo, useState } from "react";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, ChevronDown, Check } from "lucide-react";
import clsx from "clsx";
import { categoryArchivePatch, type CategoryTag } from "../store/useZenmoneyStore";
import { useTagEditsStore, type TagEdit } from "../store/useTagEditsStore";
import { useCategoryMetaStore } from "../store/useCategoryMetaStore";
import { useNewCategoriesStore, type NewCategory } from "../store/useNewCategoriesStore";
import {
  hexToColorInt,
  colorIntToHex,
  fallbackColorForName,
  tagLook,
} from "../lib/categoryColor";
import { ZenIcon } from "./ZenIcon";
import { IconPicker } from "./IconPicker";
import { ColorPicker } from "./ColorPicker";
import { CategoryDot } from "./CategoryDot";
import { Badge } from "./Badge";
import { Segmented } from "./Segmented";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "./Modal";
import { popSurfaceProps, usePresence } from "../hooks/usePresence";

interface Props {
  /** Root categories eligible as a parent. */
  roots: CategoryTag[];
  onClose: () => void;
  // ── Edit an existing (cached) category ──
  /** The tag being edited, straight from the Zenmoney cache. */
  tag?: CategoryTag;
  /** Latest cloud status, which may change while this editor is open. */
  cachedArchive?: boolean;
  /** Its current pending overlay (may already hold edits). */
  pending?: TagEdit;
  /** True when the tag has sub-categories → it can't itself become a sub. */
  hasChildren?: boolean;
  // ── Create a new category / edit an unpushed new one ──
  /** Fresh create. */
  create?: boolean;
  /** An unpushed new category being edited. */
  draft?: NewCategory;
  /** Preset parent id for a new sub-category («+ подкатегория»). */
  initialParent?: string | null;
}

/** «Обязательная» if `required` is not explicitly `false` (null/true → true). */
const isObligatory = (r: boolean | null) => r !== false;

/**
 * Category editor — rename, icon, colour, type (расходная/доходная),
 * обязательность and hierarchy in one compact card. Handles three modes:
 * editing a cached tag (→ tag-edit overlay), creating a new category/sub, and
 * editing an unpushed new one (→ new-categories store). All paths push to
 * Zenmoney via the normal Push flow; an optimistic `categoryMeta` write keeps
 * dots/charts in sync. Portaled to <body>.
 */
export function CategoryEditModal({
  roots,
  onClose,
  tag,
  cachedArchive = tag?.archive,
  pending,
  hasChildren: hasChildrenProp,
  create,
  draft,
  initialParent,
}: Props) {
  const isNew = create || !!draft; // works against the new-categories store
  const hasChildren = !isNew && !!hasChildrenProp;

  // Effective seed values by mode: cached tag (+ overlay), existing new draft,
  // or fresh-create defaults (расходная, обязательная).
  const eff = tag
    ? {
        title: pending?.title ?? tag.title,
        parent: pending?.parent !== undefined ? pending.parent : tag.parent,
        showIncome: pending?.showIncome ?? tag.showIncome,
        showOutcome: pending?.showOutcome ?? tag.showOutcome,
        icon: pending?.icon !== undefined ? pending.icon : tag.icon,
        color: pending?.color !== undefined ? pending.color : tag.color,
        required: pending?.required !== undefined ? pending.required : tag.required,
      }
    : draft
      ? { ...draft }
      : {
          title: "",
          parent: initialParent ?? null,
          showIncome: false,
          showOutcome: true,
          icon: null as string | null,
          color: null as number | null,
          required: null as boolean | null,
        };

  const [title, setTitle] = useState(eff.title);
  const [parent, setParent] = useState<string | null>(eff.parent);
  const [showIncome, setShowIncome] = useState(eff.showIncome);
  const [showOutcome, setShowOutcome] = useState(eff.showOutcome);
  const [icon, setIcon] = useState<string | null>(eff.icon);
  const [colorHex, setColorHex] = useState<string | null>(colorIntToHex(eff.color));
  const [obligatory, setObligatory] = useState(isObligatory(eff.required ?? null));
  const [archiveChange, setArchiveChange] = useState<boolean>();
  const savedArchive = pending?.archive ?? cachedArchive ?? false;
  const archived = archiveChange ?? savedArchive;
  const ArchiveIcon = archived ? ArchiveRestore : Archive;

  const selfId = tag?.id ?? draft?.id;
  const parentOptions = useMemo(
    () =>
      roots
        .filter((r) => r.id !== selfId)
        .sort((a, b) => a.title.localeCompare(b.title, "ru")),
    [roots, selfId]
  );

  const previewColor = colorHex || fallbackColorForName(title || "?");

  const nameValid = title.trim().length > 0;
  const typeValid = showIncome || showOutcome;
  const canSave = nameValid && typeValid;

  const kindLabel = isNew
    ? parent
      ? "Новая подкатегория"
      : "Новая категория"
    : tag?.parent
      ? "Подкатегория"
      : hasChildren
        ? "Категория с подкатегориями"
        : "Категория";
  const saveLabel = isNew && !draft ? "Создать" : "Сохранить";

  /** Optimistic categoryMeta write so dots/charts reflect the choice instantly.
   *  `metaTitle`/`parentTitle` identify the meta key. */
  async function patchMetaFor(metaTitle: string, parentTitle: string | undefined) {
    const metaKey = parentTitle ? `${parentTitle} / ${metaTitle}` : metaTitle;
    const store = useCategoryMetaStore.getState();
    if (tag && cachedArchive) {
      // An active category with the same title may own this entry, leave it alone.
      if (store.meta[metaKey] && !store.meta[metaKey].archive) return;
      await store.patchMeta(metaKey, { color: colorHex, icon, archive: true });
      return;
    }
    await store.patchMeta(metaKey, {
      color: colorHex,
      icon,
      showIncome,
      showOutcome,
      required: obligatory ? true : false,
    });
  }

  async function save() {
    if (!canSave) return;
    const newColor = colorHex ? hexToColorInt(colorHex) : null;
    const parentTitle = parent ? roots.find((r) => r.id === parent)?.title : undefined;

    if (isNew) {
      // Create / edit an unpushed new category (new-categories store).
      const cat: NewCategory = {
        id: draft?.id ?? crypto.randomUUID(),
        title: title.trim(),
        parent: parent ?? null,
        showIncome,
        showOutcome,
        icon,
        color: newColor,
        // null = «обязательная» (Zenmoney default); only «необязательная» is explicit.
        required: obligatory ? null : false,
      };
      const store = useNewCategoriesStore.getState();
      if (draft) await store.update(cat.id, cat);
      else await store.add(cat);
      await patchMetaFor(cat.title, parentTitle);
      onClose();
      return;
    }

    // Edit an existing cached tag (tag-edit overlay).
    const t = tag!;
    // Obligation is a 2-state; store an explicit true/false only when it crosses
    // the cached bucket, otherwise clear it (no-op push, and null stays null).
    const cacheObl = isObligatory(t.required ?? null);
    const requiredPatch: boolean | null | undefined =
      obligatory === cacheObl ? undefined : obligatory ? true : false;

    const patch: TagEdit = {
      title: title.trim() !== t.title ? title.trim() : undefined,
      parent: (parent ?? null) !== (t.parent ?? null) ? (parent ?? null) : undefined,
      showIncome: showIncome !== t.showIncome ? showIncome : undefined,
      showOutcome: showOutcome !== t.showOutcome ? showOutcome : undefined,
      icon: (icon ?? null) !== (t.icon ?? null) ? (icon ?? null) : undefined,
      color: (newColor ?? null) !== (t.color ?? null) ? newColor : undefined,
      required: requiredPatch,
    };
    if (archiveChange !== undefined && archiveChange !== savedArchive) {
      patch.archive = categoryArchivePatch(archiveChange, cachedArchive);
    }
    await useTagEditsStore.getState().patch(t.id, patch);

    // Optimistic meta uses the CACHE identity (a rename remaps on the next sync).
    const cacheParentTitle = t.parent
      ? roots.find((r) => r.id === t.parent)?.title
      : undefined;
    if (t.parent ? !!cacheParentTitle : true) {
      await patchMetaFor(t.title, cacheParentTitle);
    }
    onClose();
  }

  return (
    <Modal onClose={onClose} width="md">
      <ModalHeader
        // Живой предпросмотр: плашка цвета категории с выбранным значком.
        badge={
          <span
            className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0 shadow-sm"
            style={{ background: previewColor }}
          >
            <ZenIcon id={icon} className="w-5 h-5 text-white" />
          </span>
        }
        overline={kindLabel}
        title={title || "Без названия"}
      >
        {tag && (
          <span role="status" className="shrink-0">
            <Badge tone={archived ? "neutral" : "income"}>{archived ? "Архив" : "Активная"}</Badge>
          </span>
        )}
      </ModalHeader>

      <ModalBody>
        <div>
          <label htmlFor="cat-name" className="label block mb-1">
            Название
          </label>
          <input
            id="cat-name"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="input w-full text-sm"
            placeholder="Название категории"
            autoComplete="off"
          />
        </div>

        {/* Icon + colour on one row, tops aligned (both controls 40px). */}
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <label className="label block mb-1 h-4">Значок</label>
            <IconPicker value={icon} color={previewColor} onChange={setIcon} />
          </div>
          <div className="relative">
            <label className="label block mb-1 h-4">Цвет</label>
            <ColorPicker value={colorHex} onChange={setColorHex} />
          </div>
        </div>

        {/* Категория может быть одновременно доходной и расходной. */}
        <div>
          <div className="label mb-1">Тип</div>
          <div role="group" aria-label="Тип" className="seg-track flex w-full max-sm:max-w-full max-sm:scroll-soft-x">
            {[
              { label: "Расходная", Icon: ArrowDown, active: showOutcome, setActive: setShowOutcome },
              { label: "Доходная", Icon: ArrowUp, active: showIncome, setActive: setShowIncome },
            ].map(({ label, Icon, active, setActive }) => (
              <button
                key={label}
                type="button"
                aria-pressed={active}
                onClick={() => setActive((value) => !value)}
                className={clsx("seg-item seg-item-sm flex-1 min-w-0", active && "seg-on")}
              >
                <Icon className="w-3.5 h-3.5 shrink-0 hidden sm:block" aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
          {!typeValid && (
            <p className="text-xs text-warn mt-1">Выберите хотя бы один тип.</p>
          )}
        </div>

        {/* Обязательность — общим `Segmented` во всю ширину поля. */}
        <div>
          <div className="label mb-1">Обязательность</div>
          <Segmented
            size="sm"
            block
            label="Обязательность"
            value={obligatory ? "yes" : "no"}
            onChange={(next) => setObligatory(next === "yes")}
            options={[
              { value: "yes", label: "Обязательная" },
              { value: "no", label: "Необязательная" },
            ]}
          />
        </div>

        {/* Hierarchy */}
        <div>
          <div className="label mb-1">Родительская категория</div>
          {hasChildren ? (
            <p className="text-xs text-muted">
              У категории есть подкатегории — она может быть только верхнего уровня.
            </p>
          ) : (
            <ParentSelect value={parent} options={parentOptions} onChange={setParent} />
          )}
        </div>
      </ModalBody>

      <ModalFooter>
        {tag && (
          <button
            type="button"
            onClick={() => {
              const next = !archived;
              setArchiveChange(next === savedArchive ? undefined : next);
            }}
            className="btn-ghost text-sm mr-auto"
          >
            <ArchiveIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
            {archived ? "Восстановить" : "В архив"}
          </button>
        )}
        {draft && (
          <button
            type="button"
            onClick={async () => {
              await useNewCategoriesStore.getState().remove(draft.id);
              onClose();
            }}
            className="btn-ghost text-sm text-expense mr-auto"
          >
            Удалить
          </button>
        )}
        <button type="button" onClick={onClose} className="btn-ghost text-sm">
          Отмена
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!canSave}
          className="btn-primary text-sm"
        >
          {saveLabel}
        </button>
      </ModalFooter>
    </Modal>
  );
}

/** Parent-category dropdown in the app's own style (matches the icon/colour
 *  pickers): a `.input` trigger with the current parent's dot + name, opening a
 *  popover list of root categories (+ a «верхний уровень» option). */
function ParentSelect({
  value,
  options,
  onChange,
}: {
  value: string | null;
  options: CategoryTag[];
  onChange: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const { mounted, closing, openKey } = usePresence(open);
  const edits = useTagEditsStore((s) => s.edits);
  const lookOf = (t: CategoryTag) => tagLook({ ...t, ...edits[t.id] });
  const current = value ? options.find((o) => o.id === value) : undefined;
  const currentTitle = current?.title ?? null;
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="input h-[38px] flex items-center justify-between gap-2 w-full text-left"
      >
        <span className="flex items-center gap-2 min-w-0">
          {current && <CategoryDot category={current.title} look={lookOf(current)} size="w-5 h-5" />}
          <span className={clsx("truncate text-sm", !currentTitle && "text-muted")}>
            {currentTitle ?? "— Нет (верхний уровень) —"}
          </span>
        </span>
        <ChevronDown
          className={clsx("w-4 h-4 text-muted shrink-0 transition-transform", open && "rotate-180")}
        />
      </button>

      {mounted && (
        <div
          key={openKey}
          {...popSurfaceProps(closing)}
          className="absolute left-0 right-0 z-30 mt-2 border border-border rounded-lg bg-panel p-1 shadow-xl max-h-56 overflow-y-auto"
        >
          <button
            type="button"
            onClick={() => {
              onChange(null);
              setOpen(false);
            }}
            className={clsx(
              "w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-sm text-left",
              value === null ? "bg-accent/10 text-accent" : "text-muted hover:bg-panel2"
            )}
          >
            <span className="truncate">— Нет (верхний уровень) —</span>
            {value === null && <Check className="w-3.5 h-3.5 shrink-0" />}
          </button>
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => {
                onChange(o.id);
                setOpen(false);
              }}
              className={clsx(
                "w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-sm text-left",
                value === o.id ? "bg-accent/10 text-accent" : "text-text hover:bg-panel2"
              )}
            >
              <span className="flex items-center gap-2 min-w-0">
                <CategoryDot category={o.title} look={lookOf(o)} size="w-5 h-5" />
                <span className="truncate">{o.title}</span>
              </span>
              {value === o.id && <Check className="w-3.5 h-3.5 shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
