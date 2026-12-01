/** Read the labelled fiscal-value/period table, never the payment total.
 * No OCR digit repair, no annualization, and no preference by filename. */
export function readLatestPredialFiscalValue(text: string) {
  const header = /VALOR\s+FISCAL[\s\S]{0,140}?PER[IÍ]ODO/i.exec(text);
  if (!header) return;
  const table = text.slice(header.index, header.index + 6000).split(/TOTAL\s+CON\s+LETRAS|FORMA\s+DE\s+PAGO/i)[0];
  const rows = [...table.matchAll(/(?<![\d,A-Za-z.])(?:\$\s*)?(\d[\d,]*\.\d{2})\s+(\d+(?:\.\d+)?)\s+(\d{1,2})\s*\/\s*((?:19|20)\d{2})\s*[-–—]\s*(\d{1,2})\s*\/\s*((?:19|20)\d{2})/g)].filter(row => {
    const from = Number(row[3]), to = Number(row[5]);
    return /^(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2}$/.test(row[1]) && from >= 1 && from <= 12 && to >= 1 && to <= 12 && Number(row[4]) === Number(row[6]) && from <= to;
  });
  if (!rows.length) return;
  const latest = Math.max(...rows.map(row => Number(row[6]) * 12 + Number(row[5])));
  const mentionedEnds = [...table.matchAll(/\b(?:1[0-2]|[1-9])\s*\/\s*(?:19|20)\d{2}\s*[-–—]\s*(1[0-2]|[1-9])\s*\/\s*((?:19|20)\d{2})\b/g)].map(row=>Number(row[2])*12+Number(row[1]));
  // An unreadable amount in a later period of the SAME year must not let
  // an earlier period win either.
  if (Math.max(...mentionedEnds) > latest) return;
  const current = rows.filter(row => Number(row[6]) * 12 + Number(row[5]) === latest);
  const values = new Set(current.map(row => row[1].replace(/,/g, '')));
  if (values.size !== 1) return;
  return { value: [...values][0], year: current[0][6], fragment: current[0][0], multiplePeriods: new Set(rows.map(row => `${row[4]}-${row[3]}-${row[5]}`)).size > 1 };
}
