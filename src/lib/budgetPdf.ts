/**
 * Скачивание печатного дашборда в PDF.
 *
 * Кнопка отдаёт ФАЙЛ, а не открывает диалог печати: «Экспорт → PDF» рядом с
 * «Экспорт → Excel» должен вести себя одинаково, иначе одно и то же действие
 * работает двумя разными способами.
 *
 * Как это устроено: печатная вёрстка уже есть в DOM (она скрыта на экране),
 * поэтому мы на время показываем её за пределами окна, снимаем каждую страницу
 * в JPEG и складываем страницы в PDF (см. `pdf.ts`). Рисовать дашборд второй
 * раз примитивами PDF было бы и дольше, и хуже: пришлось бы встраивать шрифт
 * ради кириллицы и повторять всю раскладку вручную.
 */

import { downloadBlob } from "./downloadBlob";
import { A4_LANDSCAPE, A4_PORTRAIT, buildPdf, jpegFromDataUrl, type PdfPage } from "./pdf";

/**
 * Размер листа в пикселях при 96 точках на дюйм — те же пропорции, что у A4.
 * Вёрстка снимается ровно в этом размере, поэтому картинка ложится на лист без
 * искажений.
 *
 * Ориентаций две: сводка идёт альбомным листом, разрезы по статьям — книжными
 * (issue #68). Какая у страницы — говорит класс `print-portrait`, тот же, что
 * задаёт ей размер в разметке.
 */
const SHEET_PX = { width: 1123, height: 794 } as const;
const SHEET_PX_PORTRAIT = { width: 794, height: 1123 } as const;
/** Класс книжной страницы — должен совпадать с `.print-portrait` в стилях. */
const PORTRAIT_CLASS = "print-portrait";

/** Во сколько раз снимаем крупнее экрана: 2 ≈ 190 точек на дюйм на листе. */
const SCALE = 2;

/** Класс, который на время съёмки выводит скрытую вёрстку в поток. */
const EXPORT_CLASS = "print-export";

/**
 * На титульный альбомный лист ничего не добавляем. На книжных размещаем
 * подряд столько целых блоков, сколько помещается с учётом шрифта, итогов
 * и переносов заголовков. Работаем только с копией печатной вёрстки.
 */
function packPortraitPages(root: HTMLElement): HTMLElement[] {
  const pages: HTMLElement[] = [];
  let sheet: HTMLElement | undefined;
  for (const block of root.querySelectorAll<HTMLElement>(".print-page")) {
    if (!block.classList.contains(PORTRAIT_CLASS)) {
      pages.push(block);
      sheet = undefined;
      continue;
    }
    const newSheet = () => {
      const page = document.createElement("div");
      page.className = "print-page print-portrait print-sheet";
      root.append(page);
      pages.push(page);
      return page;
    };
    sheet ??= newSheet();
    block.className = "print-part";
    sheet.append(block);
    if (sheet.childElementCount > 1 && sheet.scrollHeight > sheet.clientHeight) {
      sheet = newSheet();
      sheet.append(block);
    }
  }
  return pages;
}

function downloadBytes(bytes: Uint8Array, fileName: string): void {
  downloadBlob(new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }), fileName);
}

/**
 * Снять печатный дашборд и отдать PDF-файл.
 *
 * `root` — узел печатной вёрстки (`.print-root`). Он остаётся скрытым для
 * пользователя всё время съёмки: показываем его за левым краем окна, а не в
 * потоке страницы, чтобы под ним ничего не дёрнулось.
 */
export async function downloadDashboardPdf(
  root: HTMLElement,
  fileName: string,
  title?: string
): Promise<void> {
  const { toJpeg } = await import("html-to-image");
  const copy = root.cloneNode(true) as HTMLElement;
  copy.classList.add(EXPORT_CLASS);
  document.body.append(copy);
  try {
    await document.fonts.ready;
    const pages = packPortraitPages(copy);
    if (!pages.length) throw new Error("Печатная вёрстка пуста — нечего выгружать");
    const shots: PdfPage[] = [];
    for (const page of pages) {
      const portrait = page.classList.contains(PORTRAIT_CLASS);
      const px = portrait ? SHEET_PX_PORTRAIT : SHEET_PX;
      const dataUrl = await toJpeg(page, {
        width: px.width,
        height: px.height,
        pixelRatio: SCALE,
        quality: 0.94,
        // Без явного фона JPEG (он не умеет прозрачность) залил бы страницу
        // чёрным — ровно то, что видно в тёмной теме.
        backgroundColor: "#ffffff",
      });
      shots.push({
        jpeg: jpegFromDataUrl(dataUrl),
        width: px.width * SCALE,
        height: px.height * SCALE,
        sheet: portrait ? A4_PORTRAIT : A4_LANDSCAPE,
      });
    }
    downloadBytes(buildPdf(shots, { page: A4_LANDSCAPE, title }), fileName);
  } finally {
    copy.remove();
  }
}
