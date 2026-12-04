type Recipient = {
  titular_literal?: string; calle: string; numero_exterior: string; codigo_postal: string;
  localidad: string; estado?: string; fragmento: string;
};

const textual = (line: string) => line.normalize('NFC').toLocaleUpperCase('es-MX');
const key = (line: string) => line.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^A-Z0-9]+/g, ' ').trim();

export function isCfeReceipt(text: string) {
  const whole = key(textual(text));
  return /COMISION FEDERAL DE ELECTRICIDAD|CFE SUMINISTRADOR DE SERVICIOS BASICOS/.test(whole) &&
    /(?:TOTAL A PAGAR|NO DE SERVICIO|PERIODO FACTURADO)/.test(whole);
}

const addressKey = (read: Pick<Recipient, 'calle' | 'codigo_postal' | 'localidad'>) => [read.calle, read.codigo_postal, read.localidad].map(key).join('|');

function readCfeSubscriberLines(text: string) {
  const lines = textual(text).split(/\r?\n/u).map(line => line.trim()).filter(Boolean).slice(0, 25);
  const postalLines = lines.flatMap((line, index) => {
    const match = line.match(/^([\p{L}\p{M}][\p{L}\p{M} .'-]{3,48})[.,]?\s+C\s*\.?\s*P\.?\s*(\d{5})\b/u);
    return match ? [{ line, index, locality: match[1].replace(/[., ]+$/u, '').trim(), postal: match[2] }] : [];
  });
  if (new Set(postalLines.map(entry => `${key(entry.locality)}:${entry.postal}`)).size !== 1) return;
  const postal = postalLines[0];
  const window = lines.slice(Math.max(0, postal.index - 6), postal.index);
  const streetLines = window.flatMap((line, index) => {
    const match = line.match(/^([\p{L}\p{M}][\p{L}\p{M} '’.-]{2,45})\s+(\d[\d.]*[A-Z]?)(?=\s|$|,)/u);
    if (!match || /\b(?:SERVICIO|RFC|FECHA|CUENTA|PAGAR|CORTE|MEDIDOR)\b/u.test(match[1])) return [];
    const number = match[2].replace(/\.$/u, '');
    return [{ line, index, street: match[1].trim(), exterior: /^\d{1,5}[A-Z]?$/u.test(number) ? number : undefined }];
  });
  if (streetLines.length !== 1) return;
  const street = streetLines[0];
  const holder = window[street.index - 1]?.replace(/^[\W_]+/u, '').match(/^([\p{L}\p{M}]{2,}(?:\s+[\p{L}\p{M}]{2,}){2,7})(?=\s+\p{L}(?:\s|$)|\s*[,|]|$)/u)?.[1];
  const stateRow = lines.slice(postal.index + 1, postal.index + 5).find(line => key(line).startsWith(`${key(postal.locality)} `));
  const region = stateRow ? key(stateRow).slice(key(postal.locality).length).trim() : '';
  const state = /^(?:NAY|NAYARIT)\b/u.test(region) ? 'Nayarit' : undefined;
  return { titular_literal: holder, calle: street.street, numero_exterior: street.exterior, codigo_postal: postal.postal, localidad: postal.locality, estado: state };
}

const excerpt = (read: Omit<Recipient, 'fragmento'>) => [read.titular_literal, `${read.calle} ${read.numero_exterior}`,
  `${read.localidad} · C.P. ${read.codigo_postal}`, read.estado].filter(Boolean).join(' · ');

export function readCfeRecipientBlock(text: string): Recipient | undefined {
  const parsed = readCfeSubscriberLines(text);
  if (!parsed?.numero_exterior) return;
  const read = { ...parsed, numero_exterior: parsed.numero_exterior };
  return { ...read, fragmento: excerpt(read) };
}

export function corroboratedCfeRecipient(readings: string[]): Recipient | undefined {
  const reads = readings.map(readCfeSubscriberLines).filter(read => read !== undefined);
  const groups = new Map<string, Array<Omit<Recipient, 'fragmento'>>>();
  for (const read of reads) {
    if (!read.numero_exterior) continue;
    const ident = `${addressKey(read)}|${key(read.numero_exterior)}`;
    groups.set(ident, [...(groups.get(ident) || []), { ...read, numero_exterior: read.numero_exterior }]);
  }
  const matching = [...groups.values()].filter(group => group.length >= 2);
  if (matching.length !== 1) return;
  const group = matching[0];
  const anchor = group[0];
  const candidates = reads.flatMap(read => {
    // A clipped reading may add a single-letter margin before the street
    // and break its number. It may corroborate only the holder, never replace
    // the street or number, and only if postal code and locality still match.
    const clippedStreet = !read.numero_exterior && /^[A-Z] /u.test(key(read.calle)) && key(read.calle).slice(2) === key(anchor.calle) &&
      key(read.localidad) === key(anchor.localidad) && read.codigo_postal === anchor.codigo_postal;
    return (addressKey(read) === addressKey(anchor) || clippedStreet) &&
      (!read.numero_exterior || read.numero_exterior === anchor.numero_exterior) && read.titular_literal ? [read.titular_literal] : [];
  });
  const names = [...new Set(candidates.map(key))].filter(name => candidates.filter(candidate => key(candidate) === name).length >= 2);
  const holder = names.length === 1 ? candidates.find(candidate => key(candidate) === names[0]) : undefined;
  const read = { ...(group.find(candidate => candidate.estado) || group[0]), titular_literal: holder };
  return { ...read, fragmento: excerpt(read) };
}
