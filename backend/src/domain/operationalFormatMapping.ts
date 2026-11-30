import { PlatformDomainError } from '../platform/platform.errors';

const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const own = (value: Record<string, unknown> | null, key: string) => value && Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
const partyPaths = new Set(['nombre_busqueda', 'nombre', 'apellido_paterno', 'apellido_materno', 'rfc', 'curp', 'razon_social',
  'fecha_nacimiento', 'lugar_nacimiento', 'pais_nacimiento', 'nacionalidad', 'estado_civil', 'regimen_matrimonial',
  'ocupacion', 'actividad_economica', 'giro', 'escolaridad', 'sexo']);
const casePaths = new Set(['expediente.numero_pravia', 'expediente.descripcion', 'expediente.valor_operacion', 'expediente.fecha_estimada_firma']);
const targetPattern = /^[a-zA-Z0-9_][a-zA-Z0-9_. -]{0,99}$/u;
const unsafePart = /(?:^|\.)(?:__proto__|constructor|prototype)(?:\.|$)/u;
const invalid = (message: string) => new PlatformDomainError('EXP006_CONFIGURED_MAPPING_INVALID', message, 422);

export type OperationalFormatMapping = { placeholders: Record<string, string> };

export function readOperationalFormatMapping(raw: unknown, versionId: string, subject: 'EXPEDIENTE' | 'COMPARECIENTE'): OperationalFormatMapping | null {
  const envelope = own(object(raw), 'operational_format');
  if (envelope === undefined) return null;
  const root = object(envelope);
  if (own(root, 'schema_version') !== 1) throw invalid('El mapeo del formato no usa una versión compatible.');
  const pinned = object(own(object(own(root, 'versions')), versionId));
  if (!pinned) throw invalid('Configura el mapeo de esta versión del formato antes de generar.');
  const entries = Object.entries(object(own(pinned, 'placeholders')) || {});
  if (!entries.length || entries.length > 100) throw invalid('Configura entre 1 y 100 variables para esta versión del formato.');
  const allowed = subject === 'COMPARECIENTE' ? partyPaths : casePaths;
  const result: Array<[string, string]> = [];
  for (const [target, field] of entries) {
    if (!targetPattern.test(target) || unsafePart.test(target) || typeof field !== 'string' || !allowed.has(field))
      throw invalid('El mapeo contiene una variable o fuente que no corresponde al sujeto de este formato.');
    result.push([target, field]);
  }
  return { placeholders: Object.fromEntries(result.sort(([a], [b]) => a.localeCompare(b))) };
}

export function resolveOperationalFormatValues(mapping: OperationalFormatMapping, variables: string[], canonicalData: unknown) {
  const approved = mapping.placeholders;
  const missing: string[] = [];
  if (Object.keys(approved).some(key => !variables.includes(key))) throw invalid('Una variable del mapeo no aparece en el archivo maestro de esta versión.');
  const values = variables.map(field => {
    const path = own(approved, field);
    const value = typeof path === 'string' ? path.split('.').reduce<unknown>((current, segment) => own(object(current), segment), canonicalData) : null;
    const scalar = (typeof value === 'string' && value.trim() !== '') || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
    if (!scalar) missing.push(field);
    return [field, scalar ? value : null] as const;
  });
  return { values: Object.fromEntries(values), missing };
}
