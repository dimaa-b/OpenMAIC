import { getDocumentProxy } from 'unpdf';
import { MAX_VISION_IMAGES } from '@/lib/constants/generation';
import { MAX_COURSE_IMAGE_BYTES } from './bundle';
import type { ParsedPdfContent } from '@/lib/types/pdf';

// Keep room for the prompt, outlines and slide metadata in subsequent requests.
// This is the encoded size: image data URLs are ASCII in the JSON payload.
const MAX_PREVIEW_LENGTH = Math.floor(MAX_COURSE_IMAGE_BYTES / MAX_VISION_IMAGES);

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>;
type PdfPage = Awaited<ReturnType<Pdf['getPage']>>;

async function pagePreview(page: PdfPage, signal: AbortSignal) {
  const bounds = page.getViewport({ scale: 1 });
  const canvas = document.createElement('canvas');
  try {
    // Retain annotations, equations and scanned handwriting along with the text.
    for (let edge = 1440; edge >= 300; edge *= 0.7) {
      signal.throwIfAborted();
      const viewport = page.getViewport({ scale: edge / Math.max(bounds.width, bounds.height) });
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      await page.render({ canvas, viewport }).promise;
      const src = canvas.toDataURL('image/jpeg', 0.82);
      if (src.startsWith('data:image/jpeg;') && src.length <= MAX_PREVIEW_LENGTH) {
        return { src, width: canvas.width, height: canvas.height };
      }
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/** Read the original locally, visiting one page at a time to bound decoded image memory. */
export async function readBrowserPdf(file: File, signal: AbortSignal): Promise<ParsedPdfContent> {
  const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()), {
    maxImageSize: 32_000_000,
    isEvalSupported: false,
  });
  try {
    const pages: string[] = [];
    const pdfImages: NonNullable<ParsedPdfContent['metadata']>['pdfImages'] = [];
    // Sample across the document rather than only showing the first chapter.
    const count = Math.min(pdf.numPages, MAX_VISION_IMAGES);
    const previewPages = new Set(
      Array.from(
        { length: count },
        (_, i) => 1 + Math.round((i * (pdf.numPages - 1)) / Math.max(count - 1, 1)),
      ),
    );
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(pageNumber);
      try {
        const { items } = await page.getTextContent();
        const text = items
          .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
          .join('')
          .trim();
        pages.push(text);
        if (previewPages.has(pageNumber)) {
          const preview = await pagePreview(page, signal).catch((error) => {
            signal.throwIfAborted();
            if (!text) throw error;
            // An unsupported graphic must not discard readable text.
            return undefined;
          });
          if (preview)
            pdfImages.push({ id: `img_${pdfImages.length + 1}`, pageNumber, ...preview });
        }
      } finally {
        page.cleanup();
      }
    }
    signal.throwIfAborted();
    if (!pdfImages.length && !pages.some(Boolean)) throw new Error('No readable PDF content');
    return {
      text: pages.join('\n\n'),
      images: pdfImages.map((image) => image.src),
      metadata: { pageCount: pdf.numPages, parser: 'unpdf', pdfImages },
    };
  } finally {
    await pdf.destroy();
  }
}
