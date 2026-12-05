import catalog from './partyOfficialCatalogs.json';
import { PlatformDomainError } from '../platform/platform.errors';

type Field = 'actividad_economica' | 'giro';
const fold = (s:string) => s.normalize('NFD').replace(/\p{M}/gu,'').replace(/\s+/g,' ').trim().toUpperCase();
export const partyCatalogOptions = (field: Field) =>
  (field === 'giro' ? catalog.giros : catalog.actividades).map(({clave,descripcion}) => ({code:clave,label:descripcion}));
const options = { actividad_economica: partyCatalogOptions('actividad_economica'), giro: partyCatalogOptions('giro') };
export function resolvePartyOption(field: Field, input: unknown) {
  if (typeof input !== 'string' || !input.trim()) return;
  const term = fold(input);
  const matches = options[field].filter(o => o.code === term || fold(o.label) === term || fold(o.code+' — '+o.label) === term);
  if (matches.length === 1) return matches[0].code+' — '+matches[0].label;
}
export function selectedPartyOption(field: Field, value: unknown, historical?: string | null) {
  if (value === undefined || value === historical) return historical ?? null;
  if (value === null || value === '') return null;
  const selected = resolvePartyOption(field,value);
  if (!selected) throw new PlatformDomainError('PARTY_CATALOG_OPTION_INVALID', 'Selecciona una opción del catálogo oficial de '+(field === 'giro' ? 'giro.' : 'actividad económica.'),422);
  return selected;
}
export function admissionClause(value: unknown) {
  if (value == null || value === '') return null;
  if (value === 'CON_ADMISION' || value === 'SIN_ADMISION') return value;
  throw new PlatformDomainError('PARTY_ADMISSION_INVALID','Selecciona una cláusula de extranjeros válida.',422);
}
