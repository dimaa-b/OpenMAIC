import { MAX_EXTRACT_DOCUMENT_FILE_SIZE_BYTES } from '@/lib/constants/generation';
import type { ParsePdfResponse, ParsedPdfContent } from '@/lib/types/pdf';
import { DOCUMENT_MIME_TYPES, normalizeDocumentMimeType } from './mime';

// Allow room for multipart framing below Vercel's default function body limit.
const LOCAL_PARSE_THRESHOLD = 4 * 1024 * 1024;

type Translate = (key: string, values?: Record<string, unknown>) => string;

export async function parseCourseFile(
  file: File,
  form: FormData,
  signal: AbortSignal,
  t: Translate,
): Promise<ParsedPdfContent> {
  signal.throwIfAborted();
  if (file.size > MAX_EXTRACT_DOCUMENT_FILE_SIZE_BYTES) throw new Error(t('upload.fileTooLarge'));
  const mime = normalizeDocumentMimeType({ mimeType: file.type, fileName: file.name });
  const provider = form.get('providerId');
  const pdf = mime === DOCUMENT_MIME_TYPES.pdf && (!provider || provider === 'unpdf');
  const plain = mime === DOCUMENT_MIME_TYPES.txt || mime === DOCUMENT_MIME_TYPES.markdown;
  const failed = `${file.name}: ${t('generation.courseMaterialParseFailed')}`;

  async function readLocally(): Promise<ParsedPdfContent> {
    try {
      if (plain) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const encoding =
          bytes[0] === 0xff && bytes[1] === 0xfe
            ? 'utf-16le'
            : bytes[0] === 0xfe && bytes[1] === 0xff
              ? 'utf-16be'
              : 'utf-8';
        return { text: new TextDecoder(encoding).decode(bytes), images: [] };
      }
      const { readBrowserPdf } = await import('./browser-pdf');
      return await readBrowserPdf(file, signal);
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(failed, { cause: error });
    }
  }

  if ((pdf || plain) && file.size >= LOCAL_PARSE_THRESHOLD) return readLocally();
  const response = await fetch('/api/extract-document', { method: 'POST', body: form, signal });
  if (response.status === 413) {
    if (pdf || plain) return readLocally();
    throw new Error(`${file.name}: ${t('generation.courseMaterialUploadLimit')}`);
  }
  if (!response.ok) throw new Error(`${failed} (HTTP ${response.status})`);
  const result: ParsePdfResponse | null = await response.json().catch(() => null);
  if (!result?.success || typeof result.data?.text !== 'string') throw new Error(failed);
  return result.data;
}
