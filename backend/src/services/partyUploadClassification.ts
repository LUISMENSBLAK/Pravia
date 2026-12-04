import { PDFParse } from 'pdf-parse';
import { createWorker, PSM, type Worker } from 'tesseract.js';
import path from 'node:path';
import { normalizeDocumentText } from '../domain/partyDocumentPolicy';
import { readPartyGeneralForm } from '../domain/partyGeneralForm';
import { readIneMrz, readPassportMrzCandidate } from '../domain/machineReadableIdentity';
import { assertBoundedImage } from './identityDocumentOcr.service';
import { extractDocxText } from './docxText';

/** Classify the original, not its filename, owner or a reference to another
 * document. Multiple applicable headers require manual review. No fields are saved. */
export function detectPartyUploadText(text: string) {
  // A verified, labelled Anexo describes the holder's other documents in
  // later rows. Those rows are evidence for extraction, not separate covers.
  const general = readPartyGeneralForm(text).length > 0;
  const cover = general ? text.split(/^\s*datos generales\b/im, 1)[0] : text;
  const head = normalizeDocumentText(cover.slice(0, 3600));
  const kinds = new Set<string>();
  const has = (label: RegExp, second: RegExp, category: string) => {
    if (label.test(head) && second.test(head)) kinds.add(category);
  };
  if (general) kinds.add('GENERALES');
  has(/\bACTA DE NACIMIENTO\b/, /\b(?:PERSONA REGISTRADA|ENTIDAD DE REGISTRO|OFICIALIA|FILIACION|REGISTRO CIVIL)\b/, 'ACTA_NACIMIENTO');
  has(/\bCONSTANCIA DE SITUACION FISCAL\b/, /\b(?:CEDULA DE IDENTIFICACION FISCAL|DATOS DE IDENTIFICACION DEL CONTRIBUYENTE|ID CIF|IDCIF)\b/, 'CONSTANCIA_FISCAL');
  if (/\bIDENTIFICACION FISCAL\b/.test(head) && /\bCONTRIBUYENTE\b/.test(head) && /\bCONSTANCIA\b/.test(head)) kinds.add('CONSTANCIA_FISCAL');
  // An acta also prints the CURP and the registration state. Only the
  // dedicated certificate has a certified CURP or the certificate's heading.
  has(/\bCLAVE UNICA DE REGISTRO DE POBLACION\b/, /\b(?:CURP CERTIFICADA|CONSTANCIA DE LA CLAVE UNICA|CONSTANCIA DE CLAVE UNICA)\b/, 'CURP');
  has(/\b(?:COMISION FEDERAL DE ELECTRICIDAD|CFE SUMINISTRADOR)\b/, /\b(?:NO DE SERVICIO|TOTAL A PAGAR|PERIODO FACTURADO)\b/, 'COMPROBANTE_DOMICILIO');
  has(/\b(?:PASAPORTE|PASSPORT)\b/, /\b(?:PASSPORT NO|PASSPORT NUMBER|NUMERO DE PASAPORTE|NACIONALIDAD NATIONALITY|APELLIDOS SURNAMES)\b/, 'PASAPORTE');
  has(/\b(?:INSTITUTO NACIONAL ELECTORAL|CREDENCIAL PARA VOTAR)\b/, /\b(?:CLAVE DE ELECTOR|SECCION|VIGENCIA)\b/, 'INE');
  if ((/\bIDMEX\s*\d{7,}/.test(head) && /\bELECTOR\b/.test(head)) || (/\bCLAVE DE ELECTOR\b/.test(head) && /\bCURP\b/.test(head))) kinds.add('INE');
  if (readIneMrz(cover)) kinds.add('INE');
  if (readPassportMrzCandidate(cover)) kinds.add('PASAPORTE');
  return kinds.size === 1 ? [...kinds][0] : undefined;
}

let active = 0;
/** A bounded, local first-page preview. No network, model charge or file copy.
 * If the preview cannot classify it, the later full reading can still suggest a type. */
export async function detectPartyUpload(buffer: Buffer, mime: string) {
  if (!buffer.length || buffer.length > 8 * 1024 * 1024 || active >= 2) return;
  active++;
  let parser: PDFParse | undefined, worker: Worker | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      return detectPartyUploadText(await extractDocxText(buffer));
    }
    let image: Buffer;
    const pdf = mime === 'application/pdf';
    if (mime === 'application/pdf' && buffer.subarray(0,5).toString() === '%PDF-') {
      parser = new PDFParse({data:buffer,maxImageSize:16_000_000});
      const info = await parser.getInfo();
      if (!info.total || info.total > 8) return;
      const native = (await parser.getText({ first:1 })).text;
      const kind = detectPartyUploadText(native);
      if (kind) return kind;
      if (native.replace(/\s/g,'').length > 160) return;
      const first = (await parser.getInfo({parsePageInfo:true})).pages[0];
      if (!first || !Number.isFinite(first.width + first.height) || Math.min(first.width,first.height) <= 0) return;
      const scale = Math.min(1500 / first.width,2100 / first.height,3);
      const shots = await parser.getScreenshot({first:1,scale,imageBuffer:true,imageDataUrl:false});
      if (!shots.pages[0]?.data) return;
      image = Buffer.from(shots.pages[0].data);
      assertBoundedImage(image,'image/png');
    } else if (['image/jpeg','image/png'].includes(mime)) {
      assertBoundedImage(buffer,mime); image=buffer;
    } else return;
    worker = await createWorker('spa',1,{langPath:path.join(path.dirname(require.resolve('@tesseract.js-data/spa')), '4.0.0_best_int'),cacheMethod:'none'});
    // A scanned page benefits from reading its layout before any sparse
    // fallback. For a photo, sparse text instead handles surrounding space.
    await worker.setParameters({tessedit_pageseg_mode:pdf ? PSM.AUTO : PSM.SPARSE_TEXT});
    const ocr = async () => {
      const initial = detectPartyUploadText((await worker!.recognize(image)).data.text);
      if (initial) return initial;
      await worker!.setParameters({ tessedit_pageseg_mode:pdf ? PSM.SPARSE_TEXT : PSM.AUTO });
      return detectPartyUploadText((await worker!.recognize(image)).data.text);
    };
    return await Promise.race([ocr(),new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined),30000); })]);
  } catch { return undefined; }
  finally {
    if (timer) clearTimeout(timer);
    try { await worker?.terminate(); } finally { active--; await parser?.destroy(); }
  }
}
