import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { createWorker, PSM } from 'tesseract.js';
import { corroboratedCfeRecipient, isCfeReceipt } from '../domain/cfeReceipt';
import { assertBoundedImage } from './identityDocumentOcr.service';

export async function readCfeReceiptImage(buffer: Buffer, mimeType: string) {
  assertBoundedImage(buffer, mimeType);
  const langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/spa')), '4.0.0_best_int');
  const worker = await createWorker('spa', 1, { langPath, cacheMethod: 'none' });
  try {
    const original = (await worker.recognize(buffer)).data.text;
    if (!isCfeReceipt(original)) return undefined;
    const image = await loadImage(buffer);
    const readings = [];
    // Overlap two readings of the subscriber's column under the CFE masthead.
    // A hit on the provider's address, QR/payment block or the footer is not enough.
    for (const [left, top, width, height, mode] of [
      [.035, .068, .59, .15, PSM.SINGLE_BLOCK],
      [.04, .075, .53, .13, PSM.SINGLE_BLOCK],
      [.02, .08, .56, .14, PSM.SPARSE_TEXT],
    ] as const) {
      const w = width * image.width, h = height * image.height;
      const scale = Math.min(2.7, 2100 / w);
      const crop = createCanvas(Math.floor(w * scale), Math.floor(h * scale));
      crop.getContext('2d').drawImage(image, left * image.width, top * image.height, w, h, 0, 0, crop.width, crop.height);
      await worker.setParameters({ tessedit_pageseg_mode: mode });
      readings.push((await worker.recognize(crop.toBuffer('image/png'))).data.text);
    }
    return corroboratedCfeRecipient(readings);
  } finally { await worker.terminate(); }
}
