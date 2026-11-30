import type { CsfExtraction } from './finance.service';

export function csfRegimeCandidates(result: Pick<CsfExtraction, 'regimenes_fiscales'> & Partial<Pick<CsfExtraction, 'regimenes_documentales'>>) {
  const candidates = [...result.regimenes_fiscales, ...(result.regimenes_documentales || []).flatMap(item => item.match ? [item.match] : [])];
  return [...new Map(candidates.map(item => [item.clave, { clave: item.clave, descripcion: item.descripcion }])).values()];
}
