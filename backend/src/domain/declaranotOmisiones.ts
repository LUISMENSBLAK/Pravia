import { ComplianceH6Error } from './complianceH6';
import { DECLARANOT_CESACION, dateParts, invalid, satDate, textValue } from './declaranotCesacion';

// Form 26, normal 001 only. The pinned manual has a separate example for a merging company without RFC.
export const DECLARANOT_OMISIONES = {
  DECLARANOT_26_ESCISION: { code: 'E', file: 'escision' },
  DECLARANOT_26_FUSION: { code: 'F', file: 'fusion' },
  DECLARANOT_26_INSCRIPCION: { code: 'I', file: 'inscripcion' },
  DECLARANOT_26_LIQUIDACION: { code: 'L', file: 'liquidacion' },
} as const;
export type OmisionLayout = keyof typeof DECLARANOT_OMISIONES;
export function isDeclaranotOmisionLayout(layout: string): layout is OmisionLayout {
  return Object.prototype.hasOwnProperty.call(DECLARANOT_OMISIONES, layout);
}
export const isPinnedOmissionRevision = (version: string, documentSha?: string) => version === DECLARANOT_CESACION.version && documentSha === DECLARANOT_CESACION.documentSha;

const explicitValue = (value: unknown) => value != null && value !== '';
const moralRfc = /^[A-ZÑ&]{3}\d{6}[A-Z0-9]{3}$/u;
const label = { main: 'Persona moral', detail: 'Sociedades', address: 'Domicilio' };
const grid = '880004-DetalleSociedades-grid:';
const addressFields = ['entidad_federativa', 'calle', 'numero_exterior', 'numero_interior', 'codigo_postal', 'colonia_sat', 'localidad'] as const;

function row(value: unknown, section: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(section, section, 'Faltan los datos de esta sección.');
  return value as Record<string, unknown>;
}

function checkIdentity(rfc: string, name: string, requiredRfc: boolean, section: string) {
  if ((rfc && !moralRfc.test(rfc)) || (!rfc && requiredRfc)) invalid('rfc', section, 'Registra un RFC de persona moral confirmado.');
  if (!rfc && !name.trim()) invalid('razon_social', section, 'Completa la razón social cuando no hay RFC admisible.');
}

function checkAddress(fields: string[], catalog: unknown) {
  const [state, street, exterior, , postal, colony] = fields;
  if (!/^\d{1,2}$/.test(state) || !/^\d{5}$/.test(postal) || !street.trim() || !exterior.trim() || !colony.trim()) {
    invalid('domicilio', label.address, 'Completa entidad, calle, exterior, código postal y colonia confirmados.');
  }
  // Catálogos 81 y CP/colonia específicos del canal. No se usa el catálogo de CFDI como sustituto.
  const tuples = catalog && typeof catalog === 'object' ? (catalog as { colonias_por_cp?: unknown }).colonias_por_cp : null;
  if (!Array.isArray(tuples) || !tuples.length) throw new ComplianceH6Error('H6_DECLARANOT_CATALOG_NOT_CONFIGURED', 'Falta la versión verificada del catálogo DeclaraNOT de entidad y colonias por código postal.', 409);
  if (!tuples.some(item => item && item.entidad_federativa === state && item.codigo_postal === postal && item.colonia_sat === colony)) {
    invalid('colonia_sat', label.address, 'La colonia no corresponde al código postal y entidad del catálogo verificado.');
  }
}

// Independent reader: recognize physical records, their ordering, cardinality and conditional fields.
export function validateDeclaranotOmision(bytes: Buffer, layout: OmisionLayout, catalog: unknown) {
  if (!bytes.length || bytes.length > 256 * 1024) invalid('archivo', 'TXT', 'Tamaño fuera de los límites locales de validación.');
  let raw: string;
  try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return invalid('archivo', 'TXT', 'Se requiere UTF-8.'); }
  const lines = raw.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const config = /^Configuracion:(\d{4})\|001\|035\|26\|([^|]+)$/.exec(lines[0] || '');
  if (!config || +config[1] < 2009 || !dateParts(config[2])) invalid('configuracion', 'Encabezado', 'El encabezado no corresponde al formato normal de omisión.');
  const deed = /^880001-Datos Operacion:([^|]+)\|([^|]+)\|([EFIL])$/.exec(lines[1] || '');
  const { code } = DECLARANOT_OMISIONES[layout];
  if (!deed || deed[3] !== code || !dateParts(deed[2])) invalid('escritura', 'Operación', 'No coincide el tipo fijado o la fecha de escritura.');
  textValue(deed[1], 'número de escritura', 'Operación');
  const person = /^880002-DatosPM:([^|]*)\|([^|]*)$/.exec(lines[2] || '');
  if (!person) invalid('persona_moral', label.main, 'El registro principal no contiene las dos columnas esperadas.');
  checkIdentity(person[1], textValue(person[2], 'razón social', label.main, false), code === 'E' || code === 'L', label.main);
  if (code === 'I' && person[1]) invalid('rfc', label.main, 'La inscripción del ejemplo no incluye RFC ya asignado.');
  const related = lines.slice(3, -1);
  if (code === 'L' || code === 'I') {
    if (related.length !== 2 || related.some(line => line !== `${grid}|`)) invalid('sociedades', label.detail, 'Esta variante sólo usa las dos líneas vacías del ejemplo SAT.');
  } else {
    if (!related.length || related.length > 100) invalid('sociedades', label.detail, 'Faltan sociedades o se supera el límite local de 100.');
    for (const line of related) {
      const identity = /^880004-DetalleSociedades-grid:([^|]*)\|([^|]*)$/.exec(line);
      if (!identity) invalid('sociedades', label.detail, 'Registro de sociedad inesperado o incompleto.');
      checkIdentity(identity[1], textValue(identity[2], 'razón social', label.detail, false), code === 'F', label.detail);
    }
  }
  const address = lines[lines.length - 1]?.match(/^880003-DatosFusion:(.*)$/)?.[1]?.split('|');
  if (!address || address.length !== 7) invalid('domicilio', label.address, 'El registro de domicilio debe contener siete columnas.');
  address.forEach((value, index) => textValue(value, addressFields[index], label.address, false));
  if (code === 'I' || (code === 'F' && !person[1])) checkAddress(address, catalog);
  else if (address.some(Boolean)) invalid('domicilio', label.address, 'El domicilio no aplica a este caso del layout.');
}

export function generateDeclaranotOmision(layout: OmisionLayout, values: Record<string, unknown>, catalog: unknown) {
  const { code, file } = DECLARANOT_OMISIONES[layout];
  if (explicitValue(values.tipo_declaracion) && values.tipo_declaracion !== '001') invalid('tipo_declaracion', 'Encabezado', 'Este adaptador sólo admite declaraciones normales.');
  if (explicitValue(values.tipo_operacion) && values.tipo_operacion !== code) invalid('tipo_operacion', 'Operación', 'El tipo no coincide con la variante verificada.');
  const year = String(values.ejercicio ?? '');
  const operationDate = satDate(values.fecha_operacion, 'fecha de operación', 'Encabezado');
  const deedDate = satDate(values.fecha_escritura, 'fecha de escritura', 'Operación');
  const deed = textValue(values.numero_escritura, 'número de escritura', 'Operación');
  const rfc = textValue(values.rfc_persona_moral, 'RFC', label.main, false);
  const name = textValue(values.razon_social, 'razón social', label.main, false);
  const hasGrid = code === 'E' || code === 'F';
  const hasAddress = code === 'I' || (code === 'F' && !rfc);
  if (hasGrid && (!Array.isArray(values.sociedades) || !values.sociedades.length || values.sociedades.length > 100)) invalid('sociedades', label.detail, 'Captura las sociedades de esta operación (máximo local: 100).');
  if (!hasGrid && explicitValue(values.sociedades) && (!Array.isArray(values.sociedades) || values.sociedades.length > 0)) invalid('sociedades', label.detail, 'No corresponde agregar sociedades a esta modalidad.');
  const detailLines = hasGrid ? (values.sociedades as unknown[]).map(value => {
    const company = row(value, label.detail);
    return `${grid}${textValue(company.rfc, 'RFC', label.detail, false)}|${textValue(company.razon_social, 'razón social', label.detail, false)}`;
  }) : [`${grid}|`, `${grid}|`];
  if (!hasAddress && explicitValue(values.domicilio)) invalid('domicilio', label.address, 'No agregues un domicilio cuando esta variante no lo solicita.');
  const address = hasAddress ? row(values.domicilio, label.address) : {};
  const addressLine = addressFields.map(field => textValue(address[field], field, label.address, false)).join('|');
  const bytes = Buffer.from([`Configuracion:${year}|001|035|26|${operationDate}`, `880001-Datos Operacion:${deed}|${deedDate}|${code}`,
    `880002-DatosPM:${rfc}|${name}`, ...detailLines, `880003-DatosFusion:${addressLine}`, ''].join('\r\n'), 'utf8');
  validateDeclaranotOmision(bytes, layout, catalog);
  return { bytes, fileName: `DeclaraNOT-26-${file}.txt`, mimeType: 'text/plain; charset=utf-8' };
}
