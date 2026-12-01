import { isAbsentDocumentValue } from './documentExtraction';
import { normalizeDocumentText } from './partyDocumentPolicy';

export type PropertyDocumentKind = 'ANTECEDENTE' | 'PREDIAL' | 'CNA' | 'CLG' | 'AVALUO' | 'PREAVALUO';
export function propertyDocumentKind(label: string): PropertyDocumentKind | undefined {
  const text = normalizeDocumentText(label);
  if (/\b(?:CLG|CERTIFICADO (?:DE )?LIBERTAD (?:DE )?GRAVAMEN(?:ES)?)\b/.test(text)) return 'CLG';
  if (/\b(?:PRE ?AVALUO)\b/.test(text)) return 'PREAVALUO';
  if (/\b(?:CNAP?|(?:CERTIFICADO|CONSTANCIA|CARTA) (?:DE )?(?:NO )?ADEUDO (?:DE )?PREDIAL)\b/.test(text)) return 'CNA';
  if (/\b(?:PREDIAL)\b/.test(text)) return 'PREDIAL';
  if (/\b(?:AVALUO)\b/.test(text)) return 'AVALUO';
  if (/\b(?:ESCRITURA|ESC|ANTECEDENTE|TITULO(?: DE PROPIEDAD)?)\b/.test(text)) return 'ANTECEDENTE';
}

const address: PropertyDocumentKind[] = ['PREDIAL', 'AVALUO', 'CNA', 'ANTECEDENTE'];
const registry: PropertyDocumentKind[] = ['PREDIAL', 'AVALUO', 'CNA'];
const measures: PropertyDocumentKind[] = ['PREDIAL', 'AVALUO', 'ANTECEDENTE'];
export const propertyDocumentRules: Record<string, PropertyDocumentKind[]> = {
  ubicacion_texto: ['ANTECEDENTE', 'PREDIAL', 'CNA', 'AVALUO'],
  ...Object.fromEntries(['calle', 'numero_exterior', 'numero_interior', 'colonia', 'localidad', 'municipio', 'estado', 'codigo_postal', 'pais'].map(key => [key, address])),
  clave_catastral: registry, cuenta_predial: registry,
  folio_real: ['CLG', 'ANTECEDENTE'], datos_registrales: ['CLG', 'ANTECEDENTE'], descripcion: ['ANTECEDENTE'], regimen: ['ANTECEDENTE'], colindancias: ['ANTECEDENTE'],
  superficie_terreno_m2: measures, superficie_construccion_m2: measures,
  superficie_construccion_comercial_m2: ['AVALUO', 'PREDIAL', 'ANTECEDENTE'],
  valor_catastral: ['PREDIAL'], valor_avaluo: ['AVALUO', 'PREAVALUO'],
};

/** Allows line-wrap differences from the PDF renderer, not paraphrases or
 * changes in case, punctuation, spelling or figures. */
export function locateLiteralPropertyDescription(nativeText: string, proposed: string) {
  const pattern = proposed.trim().split(/\s+/).filter(Boolean).map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  if (!pattern || pattern.length > 40_000) return null;
  return nativeText.match(new RegExp(pattern, 'u'))?.[0] || null;
}

const identifier = (value: string) => normalizeDocumentText(value).replace(/\s/g, '');

/** Presentation-only decimal comparison; never repair OCR characters or use
 * binary floats to compare monetary values. */
export function propertyDecimalComparison(value: string) {
  const raw = value.trim().replace(/^\$\s*/,'').replace(/\s*(?:MXN|M[²2])$/i,'').trim();
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(raw)) return raw;
  const [whole,fraction=''] = raw.replace(/,/g,'').split('.');
  const tail = fraction.replace(/0+$/,'');
  return BigInt(whole).toString() + (tail ? `.${tail}` : '');
}

export function propertyNumericLiteralMatches(value: string, fragment: string) {
  const expected = propertyDecimalComparison(value);
  if (!/^\d+(?:\.\d+)?$/.test(expected)) return false;
  const literals = fragment.match(/(?<![A-Za-z0-9.,])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![A-Za-z0-9.,])/g) || [];
  return literals.some(literal => propertyDecimalComparison(literal) === expected);
}

export const PROPERTY_ANCHORS = ['folio_real', 'clave_catastral', 'cuenta_predial'] as const;
export type PropertySurfaceScope = 'UNIDAD_PRIVATIVA' | 'PREDIO_COMPLETO' | 'AREAS_COMUNES' | 'PROINDIVISO' | 'INDETERMINADO';

const commercialSurface = 'superficie_construccion_comercial_m2';
const nonCommercialStatement = /\b(?:SIN (?:LOCAL COMERCIAL|LOCALES COMERCIALES|COMPONENTE COMERCIAL)|NO (?:TIENE|CUENTA CON) (?:LOCAL COMERCIAL|LOCALES COMERCIALES|COMPONENTE COMERCIAL)|USO EXCLUSIVAMENTE HABITACIONAL)\b/;

export function isDocumentedCommercialZero(field: { campo: string; valor?: string; fragmento?: string | null }) {
  if (field.campo !== commercialSurface || propertyDecimalComparison(field.valor || '') !== '0' || !field.fragmento?.trim()) return false;
  const fragment = normalizeDocumentText(field.fragmento.replace(/²/g, '2'));
  return nonCommercialStatement.test(fragment) || /\b(?:SUPERFICIE COMERCIAL|COMPONENTE COMERCIAL|LOCAL COMERCIAL)\s+(?:DE\s+)?0(?: 0+)? (?:M2|M 2|METROS CUADRADOS)\b/.test(fragment);
}

/** A total for a condominium is not the unit's terrain/construction area.
 * Require area-type evidence, not a percentage calculation or an unlabelled
 * "superficie según escritura". Ambiguous areas remain a manual task. */
export function isUnitSurfaceEvidence(field: { campo: string; valor?: string; ambito_superficie?: PropertySurfaceScope | null; fragmento?: string | null }, condominium: boolean) {
  if (!field.campo.startsWith('superficie_')) return true;
  if (!condominium && field.campo !== commercialSurface) return true;
  if ((condominium && field.ambito_superficie !== 'UNIDAD_PRIVATIVA') || !field.fragmento?.trim()) return false;
  const text = normalizeDocumentText(field.fragmento);
  if (/\b(?:TERRENO MATRIZ|TOTAL DEL CONDOMINIO|TOTAL DEL CONJUNTO|AREAS COMUNES|PROINDIVISO)\b/.test(text)) return false;
  if (field.campo === commercialSurface) {
    if (propertyDecimalComparison(field.valor || '') === '0') return isDocumentedCommercialZero(field);
    return /\bLOCAL COMERCIAL\b/.test(text) && !nonCommercialStatement.test(text)
      && propertyNumericLiteralMatches(field.valor || '', field.fragmento);
  }
  if (field.campo === 'superficie_terreno_m2') return /\bTERRENO\b/.test(text);
  if (field.campo === 'superficie_construccion_m2') return /\b(?:CONSTRUCCION|CONSTRUIDA|CONSTRUIDO|HABITABLE)\b/.test(text);
  return false;
}
type PropertyAnchorKey = typeof PROPERTY_ANCHORS[number];
export type PropertyTarget = Partial<Record<PropertyAnchorKey, string>>;
export type PropertyScopeReading = { alcance?: string; campo?: string; valor?: string; pagina?: number; fragmento?: string; paginas_unidad?: number[] };

export function propertyTargetFrom(record: Record<string, unknown> = {}): PropertyTarget {
  return Object.fromEntries(PROPERTY_ANCHORS.flatMap(key => {
    const raw = record[key];
    return typeof raw === 'string' && raw.length <= 180 && identifier(raw).length >= 3 ? [[key, raw.trim()]] : [];
  }));
}

/** More than one unit cannot be narrowed down by the AI's guess, a nickname,
 * or a number that merely appears inside a longer folio. */
export function propertyScopePages(scope: PropertyScopeReading | undefined, target: PropertyTarget, requiresAnchor: boolean, totalPages?: number) {
  if (scope?.alcance === 'INDETERMINADO') return { safe: false, allowedPages: undefined };
  if (!requiresAnchor && scope?.alcance !== 'MULTIPLE') return { safe: true, allowedPages: undefined };
  const campo = scope?.campo as PropertyAnchorKey | undefined;
  const targetValue = campo && PROPERTY_ANCHORS.includes(campo) ? target[campo] : undefined;
  if (!scope || !campo || !targetValue || typeof scope.valor !== 'string' || identifier(scope.valor) !== identifier(targetValue) || !scope.fragmento) return { safe: false, allowedPages: undefined };
  const label = { folio_real: 'FOLIO REAL(?: ELECTRONICO)?', clave_catastral: 'CLAVE CATASTRAL', cuenta_predial: 'CUENTA PREDIAL' }[campo];
  const token = identifier(targetValue).split('').join(' *');
  if (!new RegExp(`\\b${label} (?:NUMERO |NO )?${token}(?![A-Z0-9])`).test(normalizeDocumentText(scope.fragmento))) return { safe: false, allowedPages: undefined };
  const safePage = (page: unknown): page is number => typeof page === 'number' && Number.isSafeInteger(page) && page >= 1 && (!totalPages || page <= totalPages);
  if (!safePage(scope.pagina) || !Array.isArray(scope.paginas_unidad)) return { safe: false, allowedPages: undefined };
  const allowedPages = new Set(scope.paginas_unidad.filter(safePage));
  if (allowedPages.size > 40 || !allowedPages.has(scope.pagina)) return { safe: false, allowedPages: undefined };
  return { safe: true, allowedPages };
}

export function propertyIdentityMismatch(a: Record<string, unknown>, b: Record<string, unknown>) {
  return ['clave_catastral', 'cuenta_predial', 'folio_real'].some(key => typeof a[key] === 'string' && typeof b[key] === 'string' && identifier(a[key] as string) !== identifier(b[key] as string));
}

export function orderPropertyCandidates<T extends { campo: string; valor: string; tipo: PropertyDocumentKind; confianza: string; principal: boolean }>(campo: string, candidates: T[], numericKey?: (value: string) => string) {
  const rules = propertyDocumentRules[campo] || [];
  const ordered = candidates.filter(item => item.campo === campo && rules.includes(item.tipo) && item.confianza !== 'LECTURA_DEFICIENTE' && !isAbsentDocumentValue(item.valor)).sort((a, b) => rules.indexOf(a.tipo) - rules.indexOf(b.tipo) || Number(b.principal) - Number(a.principal));
  let key = (value: string) => normalizeDocumentText(value);
  if (numericKey && /^(?:superficie_|valor_)/.test(campo)) key = numericKey;
  if (campo === 'colindancias') key = value => value;
  if (['clave_catastral', 'cuenta_predial', 'folio_real'].includes(campo)) key = identifier;
  const selected = ordered[0];
  const conflict = selected && ordered.some(candidate => key(candidate.valor) !== key(selected.valor));
  const unresolved = conflict && ordered.some(candidate => candidate.tipo === selected.tipo && candidate.principal === selected.principal && key(candidate.valor) !== key(selected.valor));
  return { ordered, selected, conflict: Boolean(conflict), unresolved: Boolean(unresolved) };
}
