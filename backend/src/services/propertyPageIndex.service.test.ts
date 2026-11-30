import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { extractPropertyPageHits, propertyIndexProgress } from '../domain/propertyPageIndex';
import { readPropertyIndexBatch } from './propertyPageIndex.service';

describe('índice local de Predios', () => {
  it('conserva etiquetas y fragmentos sin convertir áreas o años en unidades', () => {
    const hits = extractPropertyPageHits('Departamento A-401. El predio se construyó en 1991. Área común: 115 m2. Folio real: 008771.');
    expect(hits).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'DEPARTAMENTO', identifier: 'A-401' }),
      expect.objectContaining({ label: 'PREDIO', identifier: null }),
      expect.objectContaining({ label: 'AREA COMUN', identifier: null }),
      expect.objectContaining({ label: 'FOLIO REAL', identifier: '008771' }),
    ]));
  });
  it('procesa por bloques: conserva números, usa OCR sólo en escaneos y no da cobertura completa por una página vacía', async () => {
    const pdf = await PDFDocument.create();
    for (let n = 1; n <= 5; n++) pdf.addPage().drawText(`Departamento A-${n}. Superficie privativa y medidas de la escritura constitutiva.`, { x: 25, y: 680, size: 12 });
    const canvas = createCanvas(1200, 400);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#111'; ctx.font = '44px sans-serif';
    ctx.fillText('DEPARTAMENTO B-711', 75, 120);
    ctx.fillText('SUPERFICIE PRIVATIVA Y COLINDANCIAS', 75, 215);
    const scan = await pdf.embedPng(canvas.toBuffer('image/png'));
    pdf.addPage([600, 260]).drawImage(scan, { x: 0, y: 0, width: 600, height: 200 });
    pdf.addPage();
    const bytes = Buffer.from(await pdf.save());
    const first = await readPropertyIndexBatch(bytes, { sizeBytes: bytes.length }, 1);
    expect(first.nextPage).toBe(6);
    expect(first.pages.map(page => page.method)).toEqual(Array(5).fill('NATIVE'));
    const second = await readPropertyIndexBatch(bytes, { sha256: first.sha256 }, first.nextPage!);
    expect(second.nextPage).toBeNull();
    expect(second.pages[0]).toMatchObject({ page: 6, method: 'OCR', hits: expect.arrayContaining([expect.objectContaining({ label: 'DEPARTAMENTO', identifier: 'B-711' })]) });
    expect(second.pages[1]).toEqual({ page: 7, method: 'UNREADABLE', hits: [] });
    expect(propertyIndexProgress(7, [...first.pages, ...second.pages])).toEqual({ complete: false, readablePages: 6, pendingPages: 1 });
    await expect(readPropertyIndexBatch(bytes, { sha256: '0'.repeat(64) }, 1)).rejects.toMatchObject({ code: 'DOCUMENT_INTEGRITY_MISMATCH' });
  }, 30_000);
});
