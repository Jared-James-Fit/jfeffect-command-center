import { getDocumentProxy } from "unpdf";

const MAX_PAGES = 40;
const MAX_CHARS = 60_000;
const MAX_BYTES = 20 * 1024 * 1024;

/** Read the embedded text layer inside JF Effect, without a model or network call. */
export async function readPrivatePdf(bytes: Uint8Array): Promise<{ text: string; complete: boolean }> {
  if (!bytes.length || bytes.length > MAX_BYTES) return { text: "", complete: false };
  const pdf = await getDocumentProxy(bytes.slice(), {
    enableXfa: false,
    isEvalSupported: false,
    useWorkerFetch: false,
    disableFontFace: true,
  });
  try {
    let text = "";
    let complete = pdf.numPages <= MAX_PAGES;
    for (let index = 1; index <= Math.min(pdf.numPages, MAX_PAGES); index++) {
      const page = await pdf.getPage(index);
      try {
        const { items } = await page.getTextContent();
        let pageText = "";
        let previousY: number | null = null;
        for (const item of items) {
          if (!("str" in item)) continue;
          const y = item.transform[5];
          if (previousY != null && Math.abs(previousY - y) > 2 && !pageText.endsWith("\n")) pageText += "\n";
          pageText += item.str + (item.hasEOL ? "\n" : " ");
          previousY = y;
          if (pageText.length > MAX_CHARS) break;
        }
        const content = pageText.trim();
        if (!content) complete = false;
        else text += (text ? "\n\n" : "") + content;
        if (text.length >= MAX_CHARS) return { text: text.slice(0, MAX_CHARS), complete: false };
      } finally {
        page.cleanup();
      }
    }
    return { text, complete };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
