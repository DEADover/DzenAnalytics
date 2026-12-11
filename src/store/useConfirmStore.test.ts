import { beforeEach, describe, expect, it } from "vitest";
import { confirm, useConfirmStore } from "./useConfirmStore";

describe("confirm — три исхода", () => {
  beforeEach(() => {
    useConfirmStore.setState({ isOpen: false, options: null, _resolve: null });
  });

  it("Да → true, Нет → false, закрытие → null", async () => {
    const yes = confirm({ message: "?", confirmLabel: "Да", cancelLabel: "Нет" });
    expect(useConfirmStore.getState().isOpen).toBe(true);
    useConfirmStore.getState().close(true);
    await expect(yes).resolves.toBe(true);

    const no = confirm({ message: "?" });
    useConfirmStore.getState().close(false);
    await expect(no).resolves.toBe(false);

    const dismiss = confirm({ message: "?" });
    useConfirmStore.getState().close(null);
    await expect(dismiss).resolves.toBe(null);
  });
});
