import path from 'node:path';
import yauzl from 'yauzl';
import { safeDocumentPath } from './documentArchiveIntake.service';
import { canonicalUploadedDocumentMime } from './documentUploadValidation';

const MAX_DOCUMENTS = 10;
const MAX_ARCHIVE_ENTRIES = 300;
const MAX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
const allowed = new Set(['.pdf', '.doc', '.docx', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.heic', '.heif', '.xml', '.txt']);

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  for (let bit = 0; bit < 8; bit += 1) index = (index >>> 1) ^ ((index & 1) ? 0xedb88320 : 0);
  return index;
});

/** Preflight the central directory, then read only selected, bounded, verified bytes. No archive files are written. */
export async function readDocumentAnalysisZip(buffer: Buffer) {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true }, (error, result) => error ? reject(error) : resolve(result));
  });
  const seen = new Set<string>();
  let expanded = 0;
  try {
    if (zip.entryCount > MAX_ARCHIVE_ENTRIES) throw new Error('El ZIP contiene más de 300 entradas. Divide el paquete antes de analizarlo.');
    const entries = await new Promise<Array<{ name: string; entry: yauzl.Entry }>>((resolve, reject) => {
      const selected: Array<{ name: string; entry: yauzl.Entry }> = [];
      zip.on('error', reject);
      zip.on('end', () => resolve(selected));
      zip.on('entry', (entry: yauzl.Entry) => {
        try {
          const directory = entry.fileName.endsWith('/');
          const safeName = safeDocumentPath(directory ? entry.fileName.slice(0, -1) : entry.fileName);
          if (!directory && !safeName.startsWith('__MACOSX/') && !safeName.endsWith('.DS_Store')) {
            if (seen.has(safeName)) throw new Error('El ZIP repite una ruta documental.');
            seen.add(safeName);
            if (allowed.has(path.posix.extname(safeName).toLowerCase())) {
              if (entry.generalPurposeBitFlag & 1) throw new Error('Un documento del ZIP requiere contraseña.');
              if (selected.length >= MAX_DOCUMENTS) throw new Error('El ZIP supera 10 documentos para análisis. Divide el paquete.');
              expanded += entry.uncompressedSize;
              if (expanded > MAX_UNCOMPRESSED_BYTES) throw new Error('El contenido seleccionado supera el límite seguro de 20 MB descomprimidos.');
              selected.push({ name: path.posix.basename(safeName), entry });
            }
          }
          zip.readEntry();
        } catch (error) { reject(error); }
      });
      zip.readEntry();
    });
    if (!entries.length) throw new Error('El ZIP no contiene documentos compatibles para extracción.');
    const documents: Array<{ buffer: Buffer; name: string; mimeType: string }> = [];
    let readBytes = 0;
    for (const { entry, name } of entries) {
      const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
        zip.openReadStream(entry, (error, payload) => error ? reject(error) : resolve(payload));
      });
      const chunks: Buffer[] = [];
      let size = 0;
      let crc = 0xffffffff;
      for await (const value of stream) {
        const chunk: Buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
        readBytes += chunk.length;
        size += chunk.length;
        if (size > entry.uncompressedSize || readBytes > MAX_UNCOMPRESSED_BYTES) throw new Error('El ZIP excede el tamaño documental declarado.');
        for (const byte of chunk) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
        chunks.push(chunk);
      }
      if (size !== entry.uncompressedSize || ((crc ^ 0xffffffff) >>> 0) !== entry.crc32) throw new Error('El ZIP contiene un documento cuya integridad no se pudo comprobar.');
      const contents = Buffer.concat(chunks, size);
      const mimeType = canonicalUploadedDocumentMime({ originalname: name, buffer: contents });
      documents.push({ buffer: contents, name, mimeType });
    }
    return documents;
  } finally { zip.close(); }
}
