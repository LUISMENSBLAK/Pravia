/** ICAO Doc 9303 (parts 3 and 4). This checks transcription consistency, not authenticity. */
export function mrzCheckDigit(raw: string): number {
  return [...raw].reduce((sum, char, index) => {
    const code = char === '<' ? 0 : /[0-9]/.test(char) ? Number(char) : char.charCodeAt(0) - 55;
    return sum + code * [7, 3, 1][index % 3];
  }, 0) % 10;
}

const lines = (text: string) => text.toUpperCase().split(/\r?\n/).map(line => line.replace(/[\s\u00ad]/gu, '').replace(/[‹«〈]/gu, char => char === '«' ? '<<' : '<')).filter(Boolean);

/** Use the first nine characters and validate their check digit. The name
 * line and the date checks tie the candidate to a TD3 passport, not a random number. */
export function readPassportMrzCandidate(text: string) {
  const rows = lines(text);
  const result = new Map<string, { folio: string; control: string; uncertainPrefix: boolean; fragmento: string }>();
  for (let index = 1; index < rows.length; index += 1) {
    const first = rows[index - 1], second = rows[index];
    if (!/^P[A-Z<][A-Z<]{3}[A-Z<]{10,39}$/.test(first) || !first.includes('<<')) continue;
    const match = second.match(/^([A-Z0-9]{1,9}<*)(\d)([A-Z<]{3})(\d{6})(\d)([MFX<])(\d{6})(\d)[A-Z0-9<]{0,16}$/);
    if (!match || match[1].length !== 9) continue;
    const [, number, check, , birth, birthCheck, , expiry, expiryCheck] = match;
    const confirmed = mrzCheckDigit(number) === Number(check) && mrzCheckDigit(birth) === Number(birthCheck) && mrzCheckDigit(expiry) === Number(expiryCheck);
    if (!confirmed) continue;
    if (second.length === 44 && mrzCheckDigit(second.slice(0, 10) + second.slice(13, 20) + second.slice(21, 43)) !== Number(second[43])) continue;
    let folio = number.replace(/<+$/, '');
    let opticalProof = false;
    let uncertainPrefix = false;
    if (first.slice(2, 5) === 'MEX' && /^\d{9}$/.test(folio)) {
      // Some characters have the same weight modulo ten. In a Mexican
      // passport, for an all-digit reading, look for a separately printed
      // alphanumeric candidate with an identical tail and matching control.
      // If there is no such evidence, abstain; never infer a leading letter.
      const printed = rows.flatMap((row, i) => i === index || i === index - 1 ? [] : [...row.matchAll(/([A-Z]\d{8})(?!\d)/g)].map(item => item[1]))
        .filter(value => value.slice(1) === folio.slice(1) && mrzCheckDigit(value) === Number(check));
      const uniquePrinted = [...new Set(printed)];
      if (uniquePrinted.length === 1) {
        [folio] = uniquePrinted;
        opticalProof = true;
      } else uncertainPrefix = true;
    }
    result.set(folio, { folio, control: check, uncertainPrefix, fragmento: uncertainPrefix ? 'Primer carácter incierto; se requiere cotejo independiente.'
      : `${folio} · Número cotejado con dígitos de control de la zona de lectura mecánica${opticalProof ? ' y lectura visual independiente' : ''}.` });
  }
  const reconstructed = [...result.values()];
  const proven = reconstructed.filter(item => !item.uncertainPrefix);
  if (proven.length === 1 && reconstructed.every(item => !item.uncertainPrefix || (item.folio.slice(1) === proven[0].folio.slice(1) && item.control === proven[0].control))) return proven[0];
  return reconstructed.length === 1 ? reconstructed[0] : undefined;
}

export function readPassportMrz(text: string) {
  const candidate = readPassportMrzCandidate(text);
  return candidate && !candidate.uncertainPrefix ? candidate : undefined;
}

/** Names in TD3 are not themselves checksummed. Return the two printed
 * groups as evidence only, without guessing where separate surnames start. */
export function readPassportMrzName(text: string) {
  const rows = lines(text);
  const candidates = new Map<string, { given: string; family: string; issuer: string }>();
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index - 1];
    const match = row.match(/^P[A-Z<][A-Z]{3}([A-Z]+(?:<[A-Z]+)*)<<([A-Z]+(?:<[A-Z]+)*)<*$/);
    if (!match || row.length > 44 || !readPassportMrzCandidate(`${row}\n${rows[index]}`)) continue;
    const [, family, given] = match;
    const issuer = row.slice(2, 5);
    candidates.set(`${issuer}:${family}<<${given}`, { family: family.replace(/</g, ' '), given: given.replace(/</g, ' '), issuer });
  }
  return candidates.size === 1 ? [...candidates.values()][0] : undefined;
}

/** On documented Mexican INE models, CIC consists of nine digits before
 * its verifier. Keep OCR separate and require its full printed block. */
export function readIneMrz(text: string) {
  const unique = new Map<string, { cic: string; ocr: string }>();
  for (const row of lines(text)) {
    const found = row.match(/^IDMEX(\d{9})(\d)<<(\d{13})$/);
    if (!found || mrzCheckDigit(found[1]) !== Number(found[2])) continue;
    const [, cic, , ocr] = found;
    unique.set(`${cic}:${ocr}`, { cic: `IDMEX${cic}`, ocr });
  }
  return unique.size === 1 ? [...unique.values()][0] : undefined;
}

/** Read the expiry of a fully checked Mexican TD1 block. An isolated date,
 * truncated machine line or guessed OCR character is not evidence. */
export function readIneMrzExpiry(text: string) {
  const rows = lines(text);
  const candidates = new Map<string, { expiry: string; cic: string; birth: string; holder: string }>();
  for (let index = 0; index + 1 < rows.length; index += 1) {
    const upper = rows[index], middle = rows[index + 1];
    const identity = readIneMrz(upper);
    if (!identity || !/^\d{7}[A-Z<]\d{7}MEX[A-Z0-9<]{11}\d$/.test(middle)) continue;
    if (mrzCheckDigit(middle.slice(0, 6)) !== Number(middle[6]) ||
        mrzCheckDigit(middle.slice(8, 14)) !== Number(middle[14]) ||
        mrzCheckDigit(upper.slice(5) + middle.slice(0, 7) + middle.slice(8, 15) + middle.slice(18, 29)) !== Number(middle[29])) continue;
    const expiry = middle.slice(8, 14);
    const birth = middle.slice(0, 6);
    // A scan may include the card edge or opening guillemet before the name.
    // Strip that margin noise only, never alter any of the name characters.
    const name = rows[index + 2]?.replace(/^[|»›]+/, '').match(/^([A-Z]+(?:<[A-Z]+)*)<<([A-Z]+(?:<[A-Z]+)*)<+$/);
    if (!name) continue;
    const holder = `${name[1]} ${name[2]}`.replace(/</g, ' ');
    // The century is deliberately not inferred from the machine code. A
    // caller needs four-digit evidence from the visible face to resolve it.
    const date = `20${expiry.slice(0, 2)}-${expiry.slice(2, 4)}-${expiry.slice(4, 6)}`;
    const calendar = new Date(`${date}T00:00:00Z`);
    if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== date) continue;
    candidates.set(`${identity.cic}:${expiry}:${birth}:${holder}`, { cic: identity.cic, expiry, birth, holder });
  }
  return candidates.size === 1 ? [...candidates.values()][0] : undefined;
}

const visibleIneText = (text: string) => text.toUpperCase().normalize('NFD').replace(/\p{M}/gu, '');

/** Use the printed holder block and labelled date, not OCR text elsewhere on the photo. */
export function readIneVisibleHolder(text: string) {
  const rows = visibleIneText(text).split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  const start = rows.findIndex(row => row === 'NOMBRE' || row === 'NOMBRE:');
  const end = rows.findIndex((row, i) => i > start && /^DOMICILIO\b/.test(row));
  if (start < 0 || end < 0 || end - start > 6) return;
  const holder = rows.slice(start + 1, end).join(' ').replace(/\s+/gu, ' ');
  if (!/^[A-Z]{2,}(?: [A-Z]{2,}){2,7}$/.test(holder)) return;
  const births = rows.flatMap((row, i) => {
    if (!/\bFECHA DE NACIMIENTO\b/.test(row)) return [];
    const near = `${row.split(/\bFECHA DE NACIMIENTO\b/)[1]} ${rows[i + 1] || ''}`;
    return [...near.matchAll(/\b(\d{2})\s*[/.-]\s*(\d{2})\s*[/.-]\s*((?:19|20)\d{2})\b/g)].map(([, day, month, year]) => {
      const iso = `${year}-${month}-${day}`;
      const date = new Date(`${iso}T00:00:00Z`);
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? `${year.slice(2)}${month}${day}` : '';
    }).filter(Boolean);
  });
  if (new Set(births).size !== 1) return;
  return { holder, birth: births[0] };
}

type IneEvidenceOrigin = { documentId: string; filename: string; page: number };
export type IneValidityFront = IneEvidenceOrigin & NonNullable<ReturnType<typeof readIneVisibleHolder>> & { startYear: string };
export type IneValidityReverse = IneEvidenceOrigin & NonNullable<ReturnType<typeof readIneMrzExpiry>>;

export function corroborateIneValidity(fronts: IneValidityFront[], reverses: IneValidityReverse[]) {
  const left = new Set(fronts.map(({ holder, birth, startYear }) => JSON.stringify([holder, birth, startYear])));
  const right = new Set(reverses.map(({ holder, birth, cic, expiry }) => JSON.stringify([holder, birth, cic, expiry])));
  if (left.size !== 1 || right.size !== 1) return;
  const [front] = fronts, [reverse] = reverses;
  if (front.holder !== reverse.holder || front.birth !== reverse.birth || !/^20\d{2}$/.test(front.startYear) || !/^\d{2}1231$/.test(reverse.expiry)) return;
  const start = Number(front.startYear);
  const end = Math.floor(start / 100) * 100 + Number(reverse.expiry.slice(0, 2));
  const resolvedEnd = end < start ? end + 100 : end;
  // Compare the independently read years with the documented ten-year model.
  // Never obtain the end year by adding ten to an otherwise unverified start.
  if (resolvedEnd - start !== 10) return;
  return { front, reverse, expiry: `${resolvedEnd}-12-31` };
}

export function readInePrintedValidity(text: string) {
  const plain = text.toUpperCase().normalize('NFD').replace(/\p{M}/gu, '');
  const ranges = [...plain.matchAll(/\bVIGENCIA\s*[:.]?\s*(20\d{2})\s*[-–—]\s*(20\d{2})(?!\d)/g)];
  const valid = ranges.filter(row => Number(row[2]) > Number(row[1]) && Number(row[2]) - Number(row[1]) <= 15);
  const intervals = new Set(valid.map(row => `${row[1]}-${row[2]}`));
  if (intervals.size !== 1) return undefined;
  return { year: valid[0][2], startYear: valid[0][1], fragmento: valid[0][0].replace(/\s+/g,' ') };
}

/** Read the labelled date, never DOB, MRZ or an inferred ten-year interval. */
export function readPassportPrintedDates(text: string) {
  const rows = text.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase().split(/\r?\n/);
  const found: Array<{ campo: 'fecha_expedicion_identificacion' | 'fecha_vencimiento_identificacion'; valor: string; fragmento: string }> = [];
  for (const [campo, label] of [
    ['fecha_expedicion_identificacion', /\b(?:DATE OF ISSUE|FECHA DE EXPEDICION|DATE DE DELIVRANCE)\b/],
    ['fecha_vencimiento_identificacion', /\b(?:DATE OF EXPIR(?:ATION|Y)|FECHA DE (?:VENCIMIENTO|CADUCIDAD)|DATE D.EXPIRATION)\b/],
  ] as const) {
    for (const [i,row] of rows.entries()) {
      const match = label.exec(row);
      if (!match) continue;
      const after = row.slice(match.index+match[0].length);
      if (/\b(?:DATE OF|FECHA DE)\b/.test(after)) continue;
      const line = /\d/.test(after) ? after : (rows[i+1] || '');
      const date = line.match(/^\s*[:/-]?\s*(\d{1,2}\s+[A-Z]{3,10}\s+\d{4}|\d{4}-\d{2}-\d{2})\s*$/);
      if (date) found.push({campo,valor:date[1],fragmento:match[0]+': '+date[1]});
    }
  }
  return found;
}

export function readInePrintedIssue(text: string) {
  const plain = text.toUpperCase().normalize('NFD').replace(/\p{M}/gu, '');
  const rows = [...plain.matchAll(/\b(?:(?:ANO|FECHA)\s+DE\s+)?(?:EMISION|EXPEDICION)\s*[:.]?\s*((?:19|20)\d{2})(?!\d|\s*[-–—/]\s*\d)/g)];
  const years = new Set(rows.map(row => row[1]));
  if (years.size === 1) return { year: rows[0][1], fragmento: rows[0][0].replace(/\s+/g, ' ') };
  return undefined;
}
