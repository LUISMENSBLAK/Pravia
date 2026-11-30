import path from 'node:path';
import { PDFParse } from 'pdf-parse';
import { createWorker, PSM } from 'tesseract.js';
import { verifyDocumentaryBytes } from '../domain/documentarySource';
import { extractPropertyPageHits, PROPERTY_PAGE_INDEX_BATCH, PROPERTY_PAGE_INDEX_REVISION, PROPERTY_PAGE_MAX_HITS, type PropertyIndexPage } from '../domain/propertyPageIndex';

const MAX_INDEX_PAGES = 400;
const MAX_INDEX_BYTES = 60 * 1024 * 1024;

function indexReading(page: number, method: 'OCR' | 'NATIVE', hits: PropertyIndexPage['hits']): PropertyIndexPage {
  return { page, method, hits: hits.slice(0, PROPERTY_PAGE_MAX_HITS), ...(hits.length > PROPERTY_PAGE_MAX_HITS ? { truncated: true } : {}) };
}

export async function readPropertyIndexBatch(buffer: Buffer, original: { sha256?: string | null; sizeBytes?: number | null }, first: number) {
  if (!Number.isSafeInteger(first) || first < 1 || first > MAX_INDEX_PAGES || buffer.length > MAX_INDEX_BYTES || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('PROPERTY_INDEX_INVALID_PDF_OR_RANGE');
  }
  const { sha256 } = verifyDocumentaryBytes(buffer, original);
  const parser = new PDFParse({ data: buffer, maxImageSize: 16_000_000 });
  let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
  try {
    const info = await parser.getInfo();
    if (info.total < first || info.total > MAX_INDEX_PAGES) throw new Error('PROPERTY_INDEX_PAGE_LIMIT');
    const last = Math.min(info.total, first + PROPERTY_PAGE_INDEX_BATCH - 1);
    const selection = Array.from({ length: last - first + 1 }, (_, index) => first + index);
    const dimensionsByPage = (await parser.getInfo({ parsePageInfo: true, partial: selection })).pages;
    const pages: PropertyIndexPage[] = [];
    for (const page of selection) {
      try {
        const native = (await parser.getText({ partial: [page] })).pages[0]?.text || '';
        // A page number, footer, or stamp is not a native text layer.
        if (native.replace(/[^\p{L}\p{N}]/gu, '').length >= 45) {
          pages.push(indexReading(page, 'NATIVE', extractPropertyPageHits(native)));
          continue;
        }
        const dimensions = dimensionsByPage.find(item => item.pageNumber === page);
        const side = Math.max(dimensions?.width || 0, dimensions?.height || 0);
        if (!Number.isFinite(side) || side <= 0) throw new Error('PROPERTY_INDEX_PAGE_SIZE');
        const raster = (await parser.getScreenshot({ partial: [page], scale: Math.min(3.2, 2300 / side), imageBuffer: true, imageDataUrl: false })).pages[0];
        if (!raster?.data.length || raster.pageNumber !== page) throw new Error('PROPERTY_INDEX_RENDER_FAILED');
        if (!worker) {
          const langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/spa')), '4.0.0_best_int');
          worker = await createWorker('spa', 1, { langPath, cacheMethod: 'none' });
          await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
        }
        const reading = (await worker.recognize(Buffer.from(raster.data))).data;
        const hits = extractPropertyPageHits(reading.text);
        const usable = reading.confidence >= 35 && (hits.length > 0 || reading.text.replace(/[^\p{L}\p{N}]/gu, '').length >= 18);
        pages.push(usable ? indexReading(page, 'OCR', hits) : { page, method: 'UNREADABLE', hits: [] });
      } catch {
        pages.push({ page, method: 'ERROR', hits: [] });
      }
    }
    return { schema: PROPERTY_PAGE_INDEX_REVISION, sha256, totalPages: info.total, nextPage: last === info.total ? null : last + 1, pages };
  } finally {
    try { await worker?.terminate(); } finally { await parser.destroy(); }
  }
}
