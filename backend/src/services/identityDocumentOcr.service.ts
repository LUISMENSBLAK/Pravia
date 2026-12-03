import { createHash } from 'node:crypto';
import path from 'node:path';
import { PDFParse } from 'pdf-parse';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { createWorker, PSM, type Worker } from 'tesseract.js';
import { validateCurp } from '../domain/mexicanIdentity';
import { ineCurpDigest, type IneCurpBinding } from '../domain/ineCurpCotejo';
import { readIneMrz, readIneMrzExpiry, readInePrintedIssue, readInePrintedValidity, readIneVisibleHolder, readPassportMrz, readPassportMrzCandidate, readPassportMrzName } from '../domain/machineReadableIdentity';

const normalize = (value: string) => value.normalize('NFC').replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim();

type IdentityKind = 'CURP' | 'INE' | 'PASSPORT';
type ScanPage = { page: number; text: string; ineFront?: { holder: string; birth: string; startYear: string }; ineReverse?: NonNullable<ReturnType<typeof readIneMrzExpiry>> };

function recognizesIdentity(text: string, kind: IdentityKind) {
  if (kind === 'INE') return isIneFront(text) || Boolean(readIneMrz(text));
  if (kind === 'PASSPORT') return Boolean(readPassportMrz(text));
  return /CLAVE\s+UNICA\s+DE\s+REGISTRO\s+DE\s+POBLACION|CURP\s+CERTIFICADA/.test(text.toUpperCase().normalize('NFD').replace(/\p{Diacritic}/gu, ''));
}

function rotatedOcrImage(bitmap: Awaited<ReturnType<typeof loadImage>>, quarterTurns: 1 | -1 | 2) {
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = createCanvas(quarterTurns === 2 ? width : height, quarterTurns === 2 ? height : width);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(quarterTurns * Math.PI / 2);
  ctx.drawImage(bitmap, -width / 2, -height / 2, width, height);
  return canvas.toBuffer('image/png');
}

const INE_WINDOWS = [[0.10, 0.30, 0.84, 0.28], [0.14, 0.16, 0.76, 0.36], [0.02, 0.55, 0.96, 0.43]];

function paddedCrop(bitmap: Awaited<ReturnType<typeof loadImage>>, sx: number, sy: number, w: number, h: number, scale: number, padding: number) {
  const width = Math.ceil(w * scale), height = Math.ceil(h * scale);
  const canvas = createCanvas(width + padding * 2, height + padding * 2);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, sx, sy, w, h, padding, padding, width, height);
  return canvas;
}

function contrastChannel(canvas: ReturnType<typeof paddedCrop>, channel: 0 | 1, midpoint: number) {
  const context = canvas.getContext('2d');
  const frame = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < frame.data.length; i += 4) {
    frame.data[i] = frame.data[i + 1] = frame.data[i + 2] = Math.max(0, Math.min(255, (frame.data[i + channel] - midpoint) * 2.8 + 100));
  }
  context.putImageData(frame, 0, 0);
}

/** Use bounded overlapping previews for inset cards; the small date crop is
 * anchored to the OCR word VIGENCIA, never to coordinates of a fixture. */
async function rereadIneValidity(worker: Worker, image: Buffer, current: string): Promise<Pick<ScanPage, 'ineFront' | 'ineReverse'>> {
  const fullReverse = readIneMrzExpiry(current);
  if (fullReverse) return { ineReverse: fullReverse };
  if (readInePrintedValidity(current)) return {};
  const bitmap = await loadImage(image);
  if (bitmap.width * bitmap.height > 16_000_000) return {};
  const front = isIneFront(current) && !readIneMrz(current);
  const observations = []; const reverses = [];
  const windows = [[0.14, 0.16, 0.76, 0.36], [0.04, 0.26, 0.92, 0.38]];
  for (const [left, top, width, height] of windows) {
    const x = bitmap.width * left, y = bitmap.height * top, w = bitmap.width * width, h = bitmap.height * height;
    const scale = Math.min(2.35, 2050 / Math.max(w, h)), pad = 20;
    const region = paddedCrop(bitmap, x, y, w, h, scale, pad);
    if (!front) {
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
      const read = readIneMrzExpiry((await worker.recognize(region.toBuffer('image/png'))).data.text);
      if (read) reverses.push(read);
      continue;
    }
    contrastChannel(region, 1, 110);
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    const result = (await worker.recognize(region.toBuffer('image/png'), undefined, { blocks: true })).data;
    const layout = result.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines)) || [];
    const nameLabel = layout.find(line => /^NOMBRE\s*:?$/i.test(line.text.trim()));
    const addressLabel = nameLabel && layout.find(line => /^DOMICILIO\b/i.test(line.text.trim()) && line.bbox.y0 > nameLabel.bbox.y1);
    const nameLines = nameLabel && addressLabel ? layout.filter(line => line.bbox.y0 >= nameLabel.bbox.y1 && line.bbox.y1 <= addressLabel.bbox.y0
      && Math.abs(line.bbox.x0 - nameLabel.bbox.x0) <= (nameLabel.bbox.x1 - nameLabel.bbox.x0) * .50)
      .sort((a, b) => a.bbox.y0 - b.bbox.y0).map(line => line.text.trim()) : [];
    const holder = readIneVisibleHolder(nameLines.length ? `NOMBRE\n${nameLines.join('\n')}\nDOMICILIO\n${result.text}` : result.text);
    if (!holder) continue;
    const labels = result.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines.flatMap(line => line.words)))
      .filter(word => /^VIGENCIA[:.]?$/i.test(word.text)) || [];
    if (labels.length !== 1) continue;
    const box = labels[0].bbox;
    const charHeight = (box.y1 - box.y0) / scale, labelWidth = (box.x1 - box.x0) / scale;
    if (charHeight < 4 || labelWidth < 20) continue;
    const leftOfDate = Math.max(0, x + (box.x0 - pad) / scale - labelWidth * .12);
    const aboveDate = Math.max(0, y + (box.y1 - pad) / scale - charHeight * .15);
    const dateWidth = Math.min(bitmap.width - leftOfDate, labelWidth * 1.5);
    const dateHeight = Math.min(bitmap.height - aboveDate, charHeight * 2.35);
    if (dateWidth < 20 || dateHeight < 10) continue;
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE, tessedit_char_whitelist: '0123456789-' });
    try {
      const years = [];
      for (const channel of [0, 1] as const) {
        const crop = paddedCrop(bitmap, leftOfDate, aboveDate, dateWidth, dateHeight, Math.min(5, 720 / dateWidth), 30);
        contrastChannel(crop, channel, channel === 0 ? 100 : 110);
        const text = (await worker.recognize(crop.toBuffer('image/png'))).data.text;
        const start = text.trim().match(/^(20\d{2})\s*-/)?.[1];
        if (start) years.push(start);
      }
      if (years.length === 2 && years[0] === years[1]) observations.push({ ...holder, startYear: years[0] });
    } finally { await worker.setParameters({ tessedit_char_whitelist: '' }); }
  }
  const unique = <T>(reads: T[]) => new Set(reads.map(read => JSON.stringify(read))).size === 1 ? reads[0] : undefined;
  return { ineFront: unique(observations), ineReverse: unique(reverses) };
}

async function recognizeImages(images: Buffer[], kind?: IdentityKind, preserveColumns = false) {
  const languageDataDir = path.join(path.dirname(require.resolve('@tesseract.js-data/spa')), '4.0.0_best_int');
  const worker = await createWorker('spa', 1, { langPath: languageDataDir, cacheMethod: 'none' });
  try {
    if (preserveColumns) await worker.setParameters({ preserve_interword_spaces: '1' });
    const results: ScanPage[] = [];
    for (const [index, image] of images.entries()) {
      const readText = (await worker.recognize(image)).data.text;
      const original = preserveColumns ? readText.normalize('NFC').replace(/\r/g, '').trim() : normalize(readText);
      const alternatives = [original];
      const isMrzDocument = kind === 'INE' || kind === 'PASSPORT';
      if (isMrzDocument && !(kind === 'INE' ? readIneMrz(original) : readPassportMrz(original))) {
        // Fixed, overlapping search zones cover a card photographed with a
        // wide margin as well as a scanned page. No character substitutions.
        const bitmap = await loadImage(image);
        if (bitmap.width * bitmap.height <= 16_000_000) {
          const windows = kind === 'INE' ? INE_WINDOWS : [[0.02, 0.54, 0.96, 0.44], [0.02, 0.27, 0.96, 0.4], [0.42, 0.14, 0.56, 0.48]];
          await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
          for (const [left, top, width, height] of windows) {
            const w = Math.floor(bitmap.width * width), h = Math.floor(bitmap.height * height);
            if (w < 10 || h < 10) continue;
            const scale = Math.min(2.4, 2150 / w);
            const canvas = createCanvas(Math.ceil(w * scale), Math.ceil(h * scale));
            canvas.getContext('2d').drawImage(bitmap, Math.floor(bitmap.width * left), Math.floor(bitmap.height * top), w, h, 0, 0, canvas.width, canvas.height);
            alternatives.push(normalize((await worker.recognize(canvas.toBuffer('image/png'))).data.text));
          }
          const combined = alternatives.join('\n\n');
          // A portrait photo can leave most of the raster as background. Try
          // two bounded views of the front only when the previous reads haven't
          // recovered the reverse MRZ or a legible front. Same field validators.
          if (kind === 'INE' && bitmap.height > bitmap.width && !readIneMrz(combined)
              && !(isIneFront(combined) && validCurps(combined).length && readInePrintedValidity(combined))) {
            await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
            for (const [left, top, width, height] of [[0.20, 0.17, 0.65, 0.31], [0.43, 0.393, 0.18, 0.036]]) {
              const w = bitmap.width * width, h = bitmap.height * height;
              if (w < 10 || h < 10) continue;
              const scale = Math.min(3.4, 2400 / w, 1600 / h);
              const canvas = createCanvas(Math.ceil(w * scale), Math.ceil(h * scale));
              const ctx = canvas.getContext('2d');
              ctx.drawImage(bitmap, bitmap.width * left, bitmap.height * top, w, h, 0, 0, canvas.width, canvas.height);
              const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
              for (let offset = 0; offset < pixels.data.length; offset += 4) {
                const luminance = .299 * pixels.data[offset] + .587 * pixels.data[offset + 1] + .114 * pixels.data[offset + 2];
                const contrasted = (luminance - 135) * 1.6 + 135;
                pixels.data[offset] = pixels.data[offset + 1] = pixels.data[offset + 2] = contrasted;
              }
              ctx.putImageData(pixels, 0, 0);
              alternatives.push(normalize((await worker.recognize(canvas.toBuffer('image/png'))).data.text));
            }
          }
        }
      }
      if (kind && !recognizesIdentity(alternatives.join('\n\n'), kind)) {
        const bitmap = await loadImage(image);
        if (bitmap.width * bitmap.height <= 16_000_000) {
          await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
          for (const turn of (bitmap.height > bitmap.width ? [1, -1, 2] : [2, 1, -1]) as Array<1 | -1 | 2>) {
            const retry = normalize((await worker.recognize(rotatedOcrImage(bitmap, turn))).data.text);
            if (recognizesIdentity(retry, kind)) { alternatives.push(retry); break; }
          }
        }
      }
      const text = alternatives.join('\n\n');
      // The supplemental read must not discard the primary OCR if a crop fails.
      const evidence = kind === 'INE' ? await rereadIneValidity(worker, image, text).catch(() => ({})) : {};
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
      results.push({ page: index + 1, text, ...evidence });
    }
    return results;
  } finally { await worker.terminate(); }
}

export function assertBoundedImage(buffer: Buffer, mimeType: string) {
  let width = 0;
  let height = 0;
  if (mimeType === 'image/png' && buffer.length >= 33 &&
      buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      buffer.readUInt32BE(8) === 13 && buffer.toString('ascii', 12, 16) === 'IHDR') {
    width = buffer.readUInt32BE(16);
    height = buffer.readUInt32BE(20);
  } else if (mimeType === 'image/jpeg' && buffer[0] === 255 && buffer[1] === 216) {
    for (let offset = 2; offset + 4 <= buffer.length;) {
      if (buffer[offset++] !== 255) break;
      while (buffer[offset] === 255) offset++;
      const marker = buffer[offset++];
      if (marker === 0xda || marker === 0xd9 || offset + 2 > buffer.length) break;
      const size = buffer.readUInt16BE(offset);
      if (size < 2 || offset + size > buffer.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
        height = buffer.readUInt16BE(offset + 3);
        width = buffer.readUInt16BE(offset + 5);
        break;
      }
      offset += size;
    }
  }
  if (!width || !height || width > 6000 || height > 6000 || width * height > 16_000_000) {
    throw new Error('IDENTITY_OCR_IMAGE_DIMENSIONS');
  }
}

export async function readSmallScannedPdf(buffer: Buffer, maxPages: 3 | 6 = 3, kind?: IdentityKind, preserveColumns = false) {
  const parser = new PDFParse({ data: buffer, maxImageSize: 16_000_000 });
  try {
    const info = await parser.getInfo();
    if (info.total > maxPages) throw new Error('IDENTITY_OCR_PAGE_LIMIT');
    const sizes = (await parser.getInfo({ parsePageInfo: true })).pages;
    const longestSide = Math.max(0, ...sizes.flatMap((page) => [page.width, page.height]));
    if (sizes.length !== info.total || !Number.isFinite(longestSide) || longestSide <= 0) throw new Error('IDENTITY_OCR_PAGE_SIZE');
    const scale = Math.min(2.5, 2200 / longestSide);
    const pages = (await parser.getScreenshot({ first: maxPages, scale, imageBuffer: true, imageDataUrl: false })).pages;
    if (!pages.length || pages.some((page) => !page.data.length)) throw new Error('IDENTITY_OCR_RENDER_FAILED');
    return await recognizeImages(pages.map((page) => Buffer.from(page.data)), kind, preserveColumns);
  } finally { await parser.destroy(); }
}

const validCurps = (text: string) => {
  const candidates = text.toUpperCase().match(/\b[A-Z][AEIOUX][A-Z]{2}\d{6}[HM][A-Z]{5}[A-Z0-9]\d\b/g) || [];
  return [...new Set(candidates.flatMap((candidate) => {
    try {
      const value = validateCurp(candidate);
      return value ? [value] : [];
    } catch { return []; }
  }))];
};

const isIneFront = (text: string) => {
  const heading = text.toUpperCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
  return /INSTITUTO\s+NACIONAL\s+ELECTORAL|CREDENCIAL\s+PARA\s+VOTAR/.test(heading)
    || (/\bCLAVE\s+DE\s+ELECTOR\b/.test(heading) && /\bCURP\b/.test(heading) && /\b(?:SECCION|VIGENCIA)\b/.test(heading));
};

export type OcrIdentityDocumentResult = {
  document_id: string;
  sha256: string;
  method: 'LOCAL_OCR_PDF' | 'LOCAL_OCR_IMAGE';
  status: 'REVIEW_REQUIRED';
  recognized: boolean;
  fields: Array<{ campo: 'curp' | 'folio_identificacion' | 'fecha_expedicion_identificacion' | 'fecha_vencimiento_identificacion'; valor: string; page: number; fragmento: string; verificacion_local?: 'MRZ_TD3' | 'MRZ_TD3_AMBIGUO'; mrz_control?: string }>;
  identificadores_ine: { cic?: string; ocr?: string };
  passport_name?: { given: string; family: string; issuer: string; page: number };
  ine_validity_evidence?: { fronts: Array<NonNullable<ScanPage['ineFront']> & { page: number }>; reverses: Array<NonNullable<ScanPage['ineReverse']> & { page: number }> };
  uncertain_curp_observations?: Array<{ page: number; position: 17; observed_characters: string[] }>;
  curp_binding?: IneCurpBinding;
  warnings: string[];
};

/**
 * Local OCR for a scanned identity PDF. It deliberately returns only values
 * that satisfy closed formats. A readable page with no closed-format value is
 * still a real OCR attempt, but remains REVIEW_REQUIRED and never mutates the
 * master record automatically.
 */
export async function extractIdentityPdfWithLocalOcr(buffer: Buffer, documentId: string, kind: IdentityKind): Promise<OcrIdentityDocumentResult> {
  if (!buffer.length || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('IDENTITY_PDF_INVALID');
  return extractIdentityFields(buffer, documentId, kind, await readSmallScannedPdf(buffer, 3, kind), 'LOCAL_OCR_PDF');
}

export async function extractIdentityImageWithLocalOcr(buffer: Buffer, documentId: string, kind: IdentityKind, mimeType: string): Promise<OcrIdentityDocumentResult> {
  assertBoundedImage(buffer, mimeType);
  return extractIdentityFields(buffer, documentId, kind, await recognizeImages([buffer], kind), 'LOCAL_OCR_IMAGE');
}

function extractIdentityFields(buffer: Buffer, documentId: string, kind: IdentityKind,
  pages: ScanPage[], method: OcrIdentityDocumentResult['method']): OcrIdentityDocumentResult {
  const combined = pages.map((page) => page.text).join('\n');
  const upper = combined.toUpperCase();
  const heading = upper.normalize('NFD').replace(/\p{Diacritic}/gu, '');
  const ineMrz = kind === 'INE' ? readIneMrz(upper) : undefined;
  const passportMrz = kind === 'PASSPORT' ? readPassportMrzCandidate(upper) : undefined;
  const passportName = passportMrz && readPassportMrzName(upper);
  const passportNamePage = passportName && pages.find(({ text }) => {
    const candidate = readPassportMrzName(text);
    return candidate?.given === passportName.given && candidate.family === passportName.family && candidate.issuer === passportName.issuer;
  });
  const recognized = kind === 'CURP'
    ? /CLAVE\s+UNICA\s+DE\s+REGISTRO\s+DE\s+POBLACION|CURP\s+CERTIFICADA/.test(heading)
    : kind === 'PASSPORT' ? Boolean(passportMrz)
    : Boolean(ineMrz) || isIneFront(combined) || pages.some(page => Boolean(page.ineReverse));
  const curps = recognized ? validCurps(upper) : [];
  // This position allows letters and digits. An OCR 0/O or 1/I cannot be
  // disambiguated by the shape validator; never select one silently.
  const ambiguousCurp = curps.length === 1 && /[01OI]/.test(curps[0][16]);
  // Evidence records only characters actually read. It does not expose a
  // full conflicting identifier or manufacture an alternative.
  const observations = kind !== 'PASSPORT' && (ambiguousCurp || curps.length > 1)
    ? pages.flatMap(({ page, text }) => {
      const observed = [...new Set(validCurps(text).map((value) => value[16]).filter((value) => /[01OI]/.test(value)))];
      return observed.length ? [{ page, position: 17 as const, observed_characters: observed }] : [];
    }) : [];
  const sourceSha = createHash('sha256').update(buffer).digest('hex');
  const curpDigests = new Set(curps.map(value => ineCurpDigest(value, sourceSha)));
  const ambiguousPair = (['0O', '1I'] as const).find(pair => curps.every(value => pair.includes(value[16])));
  const curpBinding = kind === 'INE' && observations.length && curpDigests.size === 1 && ambiguousPair
    ? { digest: [...curpDigests][0], page: observations[0].page, ambiguousPair } : undefined;
  const curp = curps.length === 1 && !ambiguousCurp ? curps[0] : undefined;
  const readUnique = (pattern: RegExp) => {
    const values = [...new Set([...upper.matchAll(pattern)].map((match) => match[1]))];
    return values.length === 1 ? values[0] : undefined;
  };
  const labelCic = recognized && kind === 'INE' ? readUnique(/\bCIC[ \t]*[:#-]?[ \t]*((?:IDMEX)?\d{8,12})\b/g) : undefined;
  const labelOcr = recognized && kind === 'INE' ? readUnique(/\bOCR[ \t]*[:#-]?[ \t]*(\d{8,18})\b/g) : undefined;
  const cic = ineMrz && labelCic && labelCic.replace(/^IDMEX/, '') !== ineMrz.cic.replace(/^IDMEX/, '') ? undefined : ineMrz?.cic || labelCic;
  const ocr = ineMrz && labelOcr && labelOcr !== ineMrz.ocr ? undefined : ineMrz?.ocr || labelOcr;
  const curpPage = curp ? pages.find((page) => page.text.toUpperCase().includes(curp))?.page : undefined;
  const validity = recognized && kind === 'INE' ? readInePrintedValidity(combined) : undefined;
  const issue = recognized && kind === 'INE' ? readInePrintedIssue(combined) : undefined;
  const fields: OcrIdentityDocumentResult['fields'] = [];
  if (passportMrz) fields.push({ campo: 'folio_identificacion', valor: passportMrz.uncertainPrefix ? passportMrz.folio.slice(1) : passportMrz.folio,
    page: pages.find(p => readPassportMrzCandidate(p.text)?.folio === passportMrz.folio)?.page || 1, fragmento: passportMrz.fragmento,
    verificacion_local: passportMrz.uncertainPrefix ? 'MRZ_TD3_AMBIGUO' : 'MRZ_TD3', ...(passportMrz.uncertainPrefix ? {mrz_control:passportMrz.control} : {}) });
  else if (curp && curpPage) fields.push({ campo: 'curp', valor: curp, page: curpPage, fragmento: curp });
  if (validity) fields.push({ campo: 'fecha_vencimiento_identificacion', valor: validity.year, page: pages.find(p => readInePrintedValidity(p.text)?.year === validity.year)?.page || 1, fragmento: validity.fragmento });
  if (issue && (!validity || Number(issue.year) < Number(validity.year))) fields.push({ campo: 'fecha_expedicion_identificacion', valor: issue.year,
    page: pages.find(p => readInePrintedIssue(p.text)?.year === issue.year)?.page || 1, fragmento: issue.fragmento });
  return {
    document_id: documentId,
    sha256: sourceSha,
    method,
    status: 'REVIEW_REQUIRED',
    recognized,
    fields,
    identificadores_ine: { cic: cic || undefined, ocr: ocr || undefined },
    ...(passportName && passportNamePage ? { passport_name: { ...passportName, page: passportNamePage.page } } : {}),
    ...(kind === 'INE' ? { ine_validity_evidence: { fronts: pages.flatMap(({ page, ineFront }) => ineFront ? [{ ...ineFront, page }] : []), reverses: pages.flatMap(({ page, ineReverse }) => ineReverse ? [{ ...ineReverse, page }] : []) } } : {}),
    ...(observations.length ? { uncertain_curp_observations: observations } : {}),
    ...(curpBinding ? { curp_binding: curpBinding } : {}),
    warnings: [
      'OCR_LOCAL_REQUIERE_CONFIRMACION_HUMANA',
      ...(!recognized ? ['IDENTIFICACION_NO_RECONOCIDA'] : []),
      ...(kind === 'INE' && !cic ? ['INE_CIC_NO_LEGIBLE_O_AMBIGUO'] : []),
      ...(kind === 'INE' && !ocr ? ['INE_OCR_NO_LEGIBLE_O_AMBIGUO'] : []),
      ...(kind !== 'PASSPORT' && !curp ? [curps.length > 1 ? 'CURP_CONTRADICTORIA'
        : ambiguousCurp ? 'CURP_CARACTER_AMBIGUO' : 'CURP_NO_LEGIBLE_O_INVALIDA'] : []),
    ],
  };
}
