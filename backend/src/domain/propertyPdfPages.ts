import { PlatformDomainError } from '../platform/platform.errors';

export const PROPERTY_PDF_ANALYSIS_MAX_PAGES = 12;

export function parsePropertyPdfPages(value: unknown): number[] {
  const invalid = () => new PlatformDomainError('PREDIO_PDF_PAGES_INVALID', 'Indica hasta 12 páginas del PDF, por ejemplo 4-6, 9. Usa el número de la página en el visor.', 400);
  if (typeof value !== 'string' || value.length > 120 || !value.trim()) throw invalid();
  const pages = new Set<number>();
  for (const part of value.split(',')) {
    const match = part.trim().match(/^([1-9]\d{0,3})(?:\s*-\s*([1-9]\d{0,3}))?$/);
    if (!match) throw invalid();
    const first = Number(match[1]), last = Number(match[2] || match[1]);
    if (last < first || last - first >= PROPERTY_PDF_ANALYSIS_MAX_PAGES) throw invalid();
    for (let page = first; page <= last; page++) {
      pages.add(page);
      if (pages.size > PROPERTY_PDF_ANALYSIS_MAX_PAGES) throw invalid();
    }
  }
  return [...pages].sort((a, b) => a - b);
}
