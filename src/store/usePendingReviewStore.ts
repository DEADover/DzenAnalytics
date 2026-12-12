import { create } from "zustand";

/** Одна очередь для шапки, настроек и перехода к операции из уведомления. */
export const usePendingReviewStore = create<{
  review: { editId?: string } | null;
  open: (editId?: string) => void;
  close: () => void;
}>((set) => ({
  review: null,
  open: (editId) => set({ review: { editId } }),
  close: () => set({ review: null }),
}));
