import { afterEach, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { parseCourseFile } from '@/lib/document/parse-course-file';
import {
  buildDocumentBundle,
  fitCourseImages,
  MAX_COURSE_IMAGE_BYTES,
} from '@/lib/document/bundle';

function parse(file: File, provider = 'unpdf', signal = new AbortController().signal) {
  const form = new FormData();
  form.set('file', file);
  form.set('providerId', provider);
  return parseCourseFile(file, form, signal, (key) => key);
}

afterEach(() => vi.unstubAllGlobals());

it('reads a PDF beyond the function limit without attempting to upload it', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const doc = await PDFDocument.create();
  doc.addPage().drawText('Sample space');
  doc.addPage().drawText('Conditional probability');
  // Use an uncompressed embedded attachment, not an invalid trailing PDF fragment.
  const { randomFillSync } = await import('node:crypto');
  await doc.attach(randomFillSync(new Uint8Array(5 * 1024 * 1024)), 'attachment.bin');
  const bytes = await doc.save();
  const file = new File([bytes.slice().buffer], 'lecture.pdf', { type: 'application/pdf' });
  expect(file.size).toBeGreaterThan(5 * 1024 * 1024);
  const data = await parse(file);
  expect(data.text).toContain('Sample space');
  expect(data.text).toContain('Conditional probability');
  expect(data.metadata?.pageCount).toBe(2);
  expect(fetch).not.toHaveBeenCalled();
});

it('recovers from a non-JSON 413 for a small text file, including a UTF-16 BOM', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('too large', { status: 413 })));
  const file = new File([new Uint8Array([255, 254, 65, 0, 66, 0])], 'notes.md');
  expect((await parse(file)).text).toBe('AB');
});

it('keeps custom extractors and reports the affected filename on a 413', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('too large', { status: 413 })));
  await expect(parse(new File(['pdf'], 'notes.pdf'), 'mineru')).rejects.toThrow(
    'notes.pdf: generation.courseMaterialUploadLimit',
  );
});

it('keeps a priority image from each file when a combined request would be too big', () => {
  const images = buildDocumentBundle(
    [1, 2].map((order) => ({
      source: {
        id: `s${order}`,
        order,
        size: 123,
        name: `${order}.pdf`,
        mimeType: 'application/pdf',
      },
      text: '',
      rawTextLength: 0,
      images: [1, 2].map((i) => ({
        id: `img_${i}`,
        pageNumber: i,
        src: 'x'.repeat(MAX_COURSE_IMAGE_BYTES / 2),
      })),
    })),
  ).images;
  const selected = fitCourseImages(images);
  expect(selected.map((i) => i.id)).toEqual(['img_1', 'img_3']);
  expect(selected.reduce((n, i) => n + i.src.length, 0)).toBeLessThanOrEqual(
    MAX_COURSE_IMAGE_BYTES,
  );
});
