import { describe,expect,it } from 'vitest';
import { createCanvas,loadImage } from '@napi-rs/canvas';
import { documentFocusImages } from './documentFocusImages';

describe('Additional OCR focus views',()=>{
  it('covers the four corners without altering or replacing the original',async()=>{
    const canvas=createCanvas(1600,1200), ctx=canvas.getContext('2d');
    ctx.fillStyle='#ff0000';ctx.fillRect(0,0,1600,1200);
    const original=canvas.toBuffer('image/png'), copy=Buffer.from(original);
    const tiles=await documentFocusImages(original);
    expect(tiles).toHaveLength(4);expect(original.equals(copy)).toBe(true);
    for(const tile of tiles) {
      const image=await loadImage(tile);expect([image.width,image.height]).toEqual([1040,780]);
    }
  });
  it('does not tile small or unreadable files',async()=>{
    expect(await documentFocusImages(createCanvas(480,300).toBuffer('image/png'))).toEqual([]);
    expect(await documentFocusImages(Buffer.from('not an image'))).toEqual([]);
  });
});
