import { ComplianceH6Error } from './complianceH6';

// SAT, Carga masiva DeclaraNOT en línea, enero de 2025, pp. 3, 4, 19 y 21.
// Deliberadamente se admite sólo la declaración normal (001) de cesación (C).
export const DECLARANOT_CESACION = {
  channel: 'DECLARANOT',
  layout: 'DECLARANOT_26_CESACION',
  version: 'SAT-2025-01',
  documentSha: 'f85aa6a524afe93f721dfb8d184eaf7cea17e31a48694b263cd076b3985f9fc7',
} as const;

export function invalid(field: string, section: string, correction: string): never {
  throw new ComplianceH6Error('H6_DECLARANOT_INVALID', `${section}: ${correction}`, 422, { field, section, correction });
}

export function dateParts(value: string) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? { year: m[3], iso } : null;
}

export function textValue(value: unknown, field: string, section: string, required = true): string {
  if ((value === undefined || value === null || value === '') && !required) return '';
  if (typeof value !== 'string' || (required && !value.trim()) || /[|\u0000-\u001f\u007f\ufffd\ufeff]/u.test(value)
      || Buffer.from(value, 'utf8').toString('utf8') !== value) {
    invalid(field, section, `Completa o corrige ${field}; no se admiten separadores ni saltos de línea.`);
  }
  return value as string;
}

export function satDate(value: unknown, field: string, section: string) {
  const date = value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : value;
  const token = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.split('-').reverse().join('/') : date;
  if (typeof token !== 'string' || !dateParts(token)) invalid(field, section, `Captura ${field} con una fecha válida (dd/mm/aaaa).`);
  return token as string;
}

// Reads the resulting wire format independently. It never calls the serializer.
export function validateDeclaranotCesacion(bytes: Buffer) {
  if (!bytes.length || bytes.length > 256 * 1024) invalid('archivo', 'Archivo TXT', 'El archivo está vacío o excede el límite local de seguridad.');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return invalid('codificación', 'Archivo TXT', 'Guarda el archivo como UTF-8.'); }
  const rows = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (rows.length !== 6) invalid('registros', 'Archivo TXT', 'La variante de cesación no contiene los seis registros del ejemplo oficial.');
  const header = /^Configuracion:(\d{4})\|001\|035\|26\|([^|]+)$/.exec(rows[0]);
  const referenceDate = header && dateParts(header[2]);
  if (!header || !referenceDate || +header[1] < 2009) {
    invalid('configuración', 'Encabezado', 'Verifica ejercicio, tipo de declaración, periodo, informativa y fecha de operación.');
  }
  const operation = /^880001-Datos Operacion:([^|]+)\|([^|]+)\|C$/.exec(rows[1]);
  if (!operation || !dateParts(operation[2])) invalid('escritura', 'Operación', 'Verifica número y fecha de firma de la escritura.');
  textValue(operation[1], 'número de escritura', 'Operación');
  const entity = /^880002-DatosPM:([A-ZÑ&]{3}\d{6}[A-Z0-9]{3})\|([^|]*)$/u.exec(rows[2]);
  if (!entity || /^(XAXX|XEXX)/.test(entity[1])) invalid('RFC', 'Persona moral', 'Registra el RFC confirmado de la persona moral que cesa.');
  textValue(entity[2], 'razón social', 'Persona moral', false);
  if (rows[3] !== '880004-DetalleSociedades-grid:|' || rows[4] !== '880004-DetalleSociedades-grid:|'
      || rows[5] !== '880003-DatosFusion:||||||') invalid('anexos', 'Archivo TXT', 'Los registros de sociedades y fusión deben quedar vacíos para cesación.');
}

export function generateDeclaranotCesacion(values: Record<string, unknown>) {
  if (values.tipo_declaracion != null && values.tipo_declaracion !== '' && values.tipo_declaracion !== '001')
    invalid('tipo de declaración', 'Encabezado', 'Este adaptador sólo admite el tipo normal 001.');
  if (values.tipo_operacion != null && values.tipo_operacion !== '' && values.tipo_operacion !== 'C')
    invalid('tipo de operación', 'Operación', 'Este adaptador sólo admite la variante de cesación C.');
  const operationDate = satDate(values.fecha_operacion, 'fecha de operación', 'Encabezado');
  const deedDate = satDate(values.fecha_escritura, 'fecha de escritura', 'Operación');
  const exercise = String(values.ejercicio ?? '');
  if (!/^\d{4}$/.test(exercise) || Number(exercise) < 2009) invalid('ejercicio', 'Encabezado', 'Selecciona el ejercicio de la declaración.');
  const deed = textValue(values.numero_escritura, 'número de escritura', 'Operación');
  const rfc = textValue(values.rfc_persona_moral, 'RFC', 'Persona moral');
  const name = textValue(values.razon_social, 'razón social', 'Persona moral', false);
  const bytes = Buffer.from([
    `Configuracion:${exercise}|001|035|26|${operationDate}`,
    `880001-Datos Operacion:${deed}|${deedDate}|C`,
    `880002-DatosPM:${rfc}|${name}`,
    '880004-DetalleSociedades-grid:|',
    '880004-DetalleSociedades-grid:|',
    '880003-DatosFusion:||||||',
    '',
  ].join('\r\n'), 'utf8');
  validateDeclaranotCesacion(bytes);
  return { bytes, mimeType: 'text/plain; charset=utf-8', fileName: 'DeclaraNOT-26-cesacion.txt' };
}
