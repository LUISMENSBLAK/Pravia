import { createCanvas, loadImage } from '@napi-rs/canvas';
import { assertBoundedImage } from './identityDocumentOcr.service';

/** Additional views only, never replacements for the original. Overlapping
 * tiles help the reviewer read a small document photographed on a large desk.
 * No sharpening, character repair or generated pixels are used. */
export async function documentFocusImages(buffer: Buffer): Promise<Buffer[]> {
  if (buffer.length > 12 * 1024 * 1024) return [];
  try {
    // Inspect encoded dimensions before asking the native decoder to allocate.
    assertBoundedImage(buffer, buffer[0] === 137 ? 'image/png' : 'image/jpeg');
    const image = await loadImage(buffer);
    const { width, height } = image;
    if (Math.max(width,height) < 1200) return [];
    const w = Math.ceil(width * 0.65), h = Math.ceil(height * 0.65);
    const views: Buffer[] = [];
    for (const [x,y] of [[0,0],[width-w,0],[0,height-h],[width-w,height-h]]) {
      const canvas = createCanvas(w,h);
      canvas.getContext('2d').drawImage(image,x,y,w,h,0,0,w,h);
      views.push(canvas.toBuffer('image/png'));
    }
    return views.reduce((sum,view)=>sum+view.length,0) <= 16 * 1024 * 1024 ? views : [];
  } catch { return []; } // The original still goes to the reviewer.
}
