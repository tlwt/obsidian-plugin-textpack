import { loadPdfJs } from "obsidian";

// Uses the PDF.js build that ships with Obsidian (desktop and mobile).
// No bundled copy, no worker download from a CDN: works offline and never
// mismatches Obsidian's own PDF.js version.

/** The small part of PDF.js' API that this plugin uses. */
export interface PdfViewport {
  width: number;
  height: number;
}

export interface PdfTextContent {
  items: { str?: string }[];
}

export interface PdfPage {
  getViewport(params: { scale: number }): PdfViewport;
  render(params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfViewport;
    transform?: number[];
  }): { promise: Promise<void> };
  streamTextContent(params?: { includeMarkedContent?: boolean }): unknown;
  getTextContent(): Promise<PdfTextContent>;
}

export interface PdfDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPage>;
  destroy?: () => unknown;
}

interface TextLayerOptions {
  textContentSource: unknown;
  container: HTMLElement;
  viewport: PdfViewport;
  textDivs?: unknown[];
}

interface PdfJs {
  getDocument(params: { data: Uint8Array }): { promise: Promise<PdfDocument> };
  TextLayer?: new (options: TextLayerOptions) => { render(): Promise<unknown> };
  renderTextLayer?: (options: TextLayerOptions) => { promise: Promise<unknown> };
}

let pdfjsPromise: Promise<PdfJs> | null = null;

export function getPdfJs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    pdfjsPromise = (loadPdfJs() as Promise<PdfJs>).catch((e: unknown) => {
      pdfjsPromise = null;
      throw e;
    });
  }
  return pdfjsPromise;
}

/**
 * Opens a PDF document. The data is copied first because PDF.js transfers the
 * ArrayBuffer to its worker, which would leave the caller's buffer empty.
 */
export async function openPdf(data: ArrayBuffer): Promise<PdfDocument> {
  const pdfjs = await getPdfJs();
  return pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) }).promise;
}

/** Extracts the text of all pages, one line per page. */
export async function extractPdfText(data: ArrayBuffer): Promise<string> {
  const pdf = await openPdf(data);
  const textParts: string[] = [];

  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map((item) => item.str ?? "")
        .join(" ");
      textParts.push(pageText);
    }
  } finally {
    void pdf.destroy?.();
  }

  return textParts.join("\n");
}

/**
 * Renders one PDF page into `container`: a sharp canvas (device pixel ratio) plus PDF.js' text layer
 * on top, so the text can be selected and copied. The page is scaled to `targetWidth` CSS pixels.
 */
export async function renderPdfPage(page: PdfPage, container: HTMLElement, targetWidth: number): Promise<void> {
  const pdfjs = await getPdfJs();
  const base = page.getViewport({ scale: 1 });
  const scale = targetWidth > 0 ? targetWidth / base.width : 1.5;
  const viewport = page.getViewport({ scale });
  const ratio = activeWindow.devicePixelRatio || 1;

  const width = Math.floor(viewport.width);
  const height = Math.floor(viewport.height);
  container.addClass("textpack-pdf-layered");
  // Page size and the variables PDF.js' text layer uses to size and place the text (see styles.css)
  container.setCssProps({
    "--textpack-page-width": `${width}px`,
    "--textpack-page-height": `${height}px`,
    "--scale-factor": String(scale),
    "--total-scale-factor": String(scale),
    "--user-unit": "1",
    "--scale-round-x": "1px",
    "--scale-round-y": "1px",
  });

  const canvas = container.createEl("canvas");
  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  const context = canvas.getContext("2d");
  if (!context) return;
  await page.render({
    canvasContext: context,
    viewport,
    transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
  }).promise;

  const textLayerEl = container.createDiv({ cls: "textLayer" });
  // Without marked content: all text spans are direct children of the text layer, so no
  // wrapper elements need `display: contents` (flagged by the plugin review)
  try {
    if (pdfjs.TextLayer) {
      const textLayer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent({ includeMarkedContent: false }), container: textLayerEl, viewport });
      await textLayer.render();
    } else if (pdfjs.renderTextLayer) {
      await pdfjs.renderTextLayer({ textContentSource: page.streamTextContent({ includeMarkedContent: false }), container: textLayerEl, viewport, textDivs: [] }).promise;
    }
  } catch (e) {
    console.warn("TextPack: PDF text layer failed:", e);
    textLayerEl.remove(); // the page is still shown, just without selectable text
  }
}
