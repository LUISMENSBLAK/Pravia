import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { readDocumentAnalysisZip } from './documentAnalysisZip';

describe('Selección acotada de documentos ZIP', () => {
  it('lee documentos compatibles en orden, ignora entradas ajenas y conserva bytes exactos', async () => {
    const zip = new JSZip();
    zip.file('fuentes/constancia.txt', 'DATOS SINTÉTICOS');
    zip.file('soporte.xml', '<prueba/>');
    zip.file('otro.bin', 'no utilizar');
    const documents = await readDocumentAnalysisZip(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
    expect(documents).toEqual([{ name: 'constancia.txt', mimeType: 'text/plain', buffer: Buffer.from('DATOS SINTÉTICOS') }, { name: 'soporte.xml', mimeType: 'application/xml', buffer: Buffer.from('<prueba/>') }]);
  });
  it('rechaza un lote demasiado numeroso sin omitir documentos silenciosamente', async () => {
    const zip = new JSZip();
    for (let i = 0; i < 11; i++) zip.file(`prueba-${i}.txt`, 'QA');
    await expect(readDocumentAnalysisZip(await zip.generateAsync({ type: 'nodebuffer' }))).rejects.toThrow('supera 10 documentos');
  });
  it('no utiliza un documento cuyo contenido no corresponde a su extensión', async () => {
    const zip = new JSZip(); zip.file('prueba.pdf', 'QA sin PDF');
    await expect(readDocumentAnalysisZip(await zip.generateAsync({ type: 'nodebuffer' }))).rejects.toThrow('no corresponde');
  });
});
