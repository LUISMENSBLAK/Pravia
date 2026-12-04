import JSZip from 'jszip';
import { Readable } from 'node:stream';
import { DOMParser } from '@xmldom/xmldom';

/** Extracts visible paragraph text from a DOCX using the project's pinned XML parser. */
export async function extractDocxText(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const entry = zip.file('word/document.xml');
  if (!entry) throw new Error('El archivo DOCX no contiene word/document.xml.');
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of new Readable({read() {}}).wrap(entry.nodeStream('nodebuffer'))) {
    bytes += part.length;
    if (bytes > 12 * 1024 * 1024) throw new Error('El texto del DOCX excede el límite de lectura.');
    parts.push(part);
  }
  const xml = Buffer.concat(parts, bytes).toString('utf8');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const paragraphs = Array.from(document.getElementsByTagName('w:p'));
  return paragraphs
    .map((paragraph) => Array.from(paragraph.getElementsByTagName('w:t')).map((node) => node.textContent || '').join(''))
    .filter(Boolean)
    .join('\n');
}
