export const PROPERTY_PAGE_INDEX_REVISION = 'PREDIO_PAGINA_V1';
export const PROPERTY_PAGE_INDEX_BATCH = 5;

const phrases = /(?<![\p{L}\p{N}])(?:departamento|unidad(?:\s+privativa)?|lote|local\s+comercial|predio|folio\s+real|clave\s+catastral|superficie|medidas?|colindancias?|antecedente(?:\s+registral)?|[áa]reas?\s+com[uú]n(?:es)?|[áa]reas?\s+privativas?|proindiviso|datos\s+registrales|partida\s+registral)(?![\p{L}\p{N}])/giu;
const unitPattern = /^\s*(?:(?:n[uú]m(?:ero)?\.?|no\.)\s*|#\s*|[:–—]\s*)?([a-z]{0,5}[-/]?\d{1,12}(?:[-/][a-z0-9]{1,12})*)(?=\s|[,.;:)]|$)/iu;

export type PropertyIndexPage = { page: number; method: 'NATIVE' | 'OCR' | 'UNREADABLE' | 'ERROR'; truncated?: true; hits: Array<{ label: string; identifier: string | null; snippet: string }> };
export const PROPERTY_PAGE_MAX_HITS = 100;

const indexKey = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toUpperCase().replace(/\s+/g, ' ').trim();
export function extractPropertyPageHits(raw: string): PropertyIndexPage['hits'] {
  // Keep the text as read, except the whitespace introduced by extraction.
  const text = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  const matches = text.matchAll(phrases);
  const entries: PropertyIndexPage['hits'] = [];
  const seen = new Set<string>();
  for (const match of matches) {
    const label = indexKey(match[0]);
    const end = match.index + match[0].length;
    const isIdentifier = /^(?:DEPARTAMENTO|UNIDAD|LOTE|LOCAL|PREDIO|FOLIO REAL|CLAVE CATASTRAL)/.test(label);
    // Must occur adjacently to the explicit label. Never infer that a later
    // number, including a measurement or a year, identifies this unit.
    const tail = text.slice(end, end + 65);
    const identifier = (isIdentifier ? tail.match(unitPattern)?.[1] : undefined) || null;
    const snippet = text.slice(Math.max(0, match.index - 38), Math.min(text.length, end + 110));
    const key = `${label}:${identifier || ''}:${snippet}`;
    if (!seen.has(key)) entries.push({ label, identifier, snippet });
    seen.add(key);
    if (entries.length > PROPERTY_PAGE_MAX_HITS) break;
  }
  return entries;
}

export function propertyIndexProgress(totalPages: number, pages: PropertyIndexPage[]) {
  const expected = new Set(Array.from({ length: totalPages }, (_, index) => index + 1));
  for (const page of pages) if (!page.truncated && (page.method === 'NATIVE' || page.method === 'OCR')) expected.delete(page.page);
  return { complete: expected.size === 0, readablePages: totalPages - expected.size, pendingPages: expected.size };
}
