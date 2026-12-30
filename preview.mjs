import WordExtractor from "word-extractor";
import { createCanvas } from "@napi-rs/canvas";

export async function preview(name, buffer) {
  if (!name.endsWith(".pdf")) {
    const text = (await new WordExtractor().extract(buffer)).getBody().trim();
    if (!text) throw Error("No readable Word text");
    return { text };
  }
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
  });
  try {
    const doc = await task.promise;
    const pages = [];
    const pageText = [];
    let size = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: Math.min(1440 / base.width, 2000 / base.height),
      });
      const canvas = createCanvas(
        Math.ceil(viewport.width),
        Math.ceil(viewport.height),
      );
      await page.render({ canvasContext: canvas.getContext("2d"), viewport })
        .promise;
      const image = canvas.toDataURL("image/jpeg", 0.89);
      size += image.length;
      if (size > 25 * 1024 ** 2) throw Error("Preview exceeds storage limit");
      pages.push(image);
      // Text extraction is optional. Keep image previews for scores and scans.
      const content = await page.getTextContent().catch(() => null);
      pageText.push(
        content?.items
          .map((item) => (item.str ?? "") + (item.hasEOL ? "\n" : ""))
          .join("")
          .trim(),
      );
      page.cleanup();
    }
    return pageText.every(Boolean) && pages.length
      ? { pages, readingText: pageText.join("\n\n") }
      : { pages };
  } finally {
    await task.destroy();
  }
}
