/** Для одиночной суммы или группы с одинаковым шрифтом. Уменьшаем
 * только при переполнении, после расширения возвращаем размер из CSS. */
export function fitAmounts(amounts: HTMLElement[], group?: HTMLElement) {
  if (!amounts.length) return;
  const reset = () => {
    group?.removeAttribute("data-wide-amounts");
    amounts.forEach(el => el.style.removeProperty("font-size"));
  };
  const fit = () => {
    reset();
    let scale = 1;
    for (const el of amounts) {
      if (el.clientWidth && el.scrollWidth > el.clientWidth) {
        scale = Math.min(scale, (el.clientWidth - 1) / el.scrollWidth);
      }
    }
    if (scale < 1) {
      const size = Math.floor(parseFloat(getComputedStyle(amounts[0]).fontSize) * scale);
      if (size < 14) group?.setAttribute("data-wide-amounts", "");
      amounts.forEach(el => { el.style.fontSize = Math.max(14, size) + "px"; });
    }
  };
  fit();
  let frame = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fit);
  };
  const resize = new ResizeObserver(schedule);
  const text = new MutationObserver(schedule);
  for (const el of amounts) {
    resize.observe(el);
    text.observe(el, {childList: true, characterData: true, subtree: true});
  }
  document.fonts.addEventListener("loadingdone", schedule);
  return () => {
    resize.disconnect();
    text.disconnect();
    document.fonts.removeEventListener("loadingdone", schedule);
    cancelAnimationFrame(frame);
    reset();
  };
}

export function fitAmount(el: HTMLElement | null) {
  if (el) return fitAmounts([el]);
}
