const MAX_BYTES = 25 * 1024 * 1024;
const MAX_TEXT = 200_000;

/** Extract the text layer in the app process. No network model or OCR is called. */
export async function internalPdfText(bytes: Uint8Array): Promise<string | null> {
  if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) return null;
  try {
    const { getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(bytes);
    try {
      const pages: string[] = [];
      let total = 0;
      for (let index = 1; index <= pdf.numPages && total < MAX_TEXT; index++) {
        const page = await pdf.getPage(index);
        const { items } = await page.getTextContent();
        let previousY: number | undefined;
        let text = "";
        for (const item of items) {
          if (!("str" in item)) continue;
          const y = item.transform[5];
          if (previousY != null && Math.abs(y - previousY) > 2 && !text.endsWith("\n")) text += "\n";
          text += item.str + (item.hasEOL ? "\n" : " ");
          previousY = y;
        }
        const content = text.trim().slice(0, MAX_TEXT - total);
        total += content.length;
        if (content) pages.push(content);
        page.cleanup();
      }
      return pages.join("\n\n").trim() || null;
    } finally {
      await pdf.cleanup();
    }
  } catch {
    return null;
  }
}
