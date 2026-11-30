import { ComplianceH6Error } from './complianceH6';
import { DECLARANOT_CESACION, dateParts, invalid, satDate, textValue } from './declaranotCesacion';
import { hasValidIdentifierStructure } from './mexicanIdentity';

export const DECLARANOT_IDENTIFICATION = {
  ...DECLARANOT_CESACION,
  layout: 'DECLARANOT_27_IDENTIFICACION',
  guideSha: '0257e8229e88bfda22be3ce393e3eded14b70a47d6fd54fb29a952419563d885',
} as const;
const rfcMoral = /^[A-ZÑ&]{3}\d{6}[A-Z0-9]{3}$/u;
const rfcPhysical = /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/u;
const genericForeign = /^(EXTF900101|EXT990101)\d{3}$/;
const addressKeys = ['entidad_federativa', 'calle', 'numero_exterior', 'numero_interior', 'codigo_postal', 'colonia_sat', 'localidad'];
const identityKeys = ['tipo_socio', 'rfc', 'nombre', 'apellido_paterno', 'apellido_materno', 'curp',
  ...addressKeys, 'razon_social', 'nacionalidad', 'fecha_nacimiento', 'documento_oficial', 'folio'];
const section = 'Identificación de socios';
function object(value: unknown, key: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(key, section, 'Completa los datos de esta sección.');
  return value as Record<string, unknown>;
}
function catalog(catalogs: Record<string, unknown>, key: string): unknown[] {
  const value = catalogs[key];
  if (!Array.isArray(value) || !value.length) throw new ComplianceH6Error('H6_DECLARANOT_CATALOG_NOT_CONFIGURED', `Falta el catálogo DeclaraNOT verificado de ${key}.`, 409, { field: key });
  return value;
}
function readAddress(input: string[], at: string, catalogs: Record<string, unknown>) {
  const [entity, street, ext, , postal, colony] = input;
  if (!/^\d{1,2}$/.test(entity) || !/^\d{5}$/.test(postal) || !street.trim() || !ext.trim() || !colony.trim() || street.length > 60) {
    invalid(at, section, 'Completa entidad, calle (hasta 60 caracteres), número exterior, CP y colonia.');
  }
  if (!catalog(catalogs, 'colonias_por_cp').some(item => item && typeof item === 'object' &&
    (item as Record<string, unknown>).entidad_federativa === entity && (item as Record<string, unknown>).codigo_postal === postal &&
    (item as Record<string, unknown>).colonia_sat === colony)) invalid(`${at}.colonia_sat`, section, 'La colonia no corresponde al CP y entidad del catálogo DeclaraNOT fijado.');
}

export function validateDeclaranotIdentification(bytes: Buffer, catalogInput: unknown) {
  if (!bytes.length || bytes.length > 256 * 1024) invalid('archivo', section, 'Tamaño fuera del límite local.');
  let wire: string;
  try { wire = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return invalid('archivo', section, 'Se requiere UTF-8.'); }
  const lines = wire.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length < 5 || lines.length > 104) invalid('socios', section, 'Se requiere entre 1 y 100 socios.');
  const fields = (line: string, prefix: string, count: number) => {
    if (!line.startsWith(prefix)) invalid('archivo', section, `Se esperaba el registro ${prefix}`);
    const values = line.slice(prefix.length).split('|');
    if (values.length !== count) invalid('archivo', section, `Columnas incorrectas en ${prefix}`);
    return values.map(value => textValue(value, prefix, section, false));
  };
  const header = fields(lines[0], 'Configuracion:', 5);
  if (!/^\d{4}$/.test(header[0]) || +header[0] < 2009 || header[1] !== '001' || header[2] !== '035' || header[3] !== '27' || !dateParts(header[4])) {
    invalid('configuracion', section, 'Se requiere el encabezado normal 001 de la informativa 27.');
  }
  const [number, signed] = fields(lines[1], '950001-DatosEscritura:', 2);
  if (!number.trim() || !dateParts(signed)) invalid('escritura', section, 'Completa el número y la fecha de la escritura.');
  const [society] = fields(lines[2], '950002-DatosSociedad:', 1);
  if (society && (!rfcMoral.test(society) || genericForeign.test(society))) invalid('rfc_sociedad', section, 'Revisa el RFC de la sociedad.');
  const catalogs = catalogInput && typeof catalogInput === 'object' ? catalogInput as Record<string, unknown> : {};
  readAddress(fields(lines[3], '950003-DomicilioSociedad:', 7), 'domicilio_sociedad', catalogs);
  const generics = new Set<string>();
  const lastSuffix = new Map<string, number>();
  for (const [index, line] of lines.slice(4).entries()) {
    const values = fields(line, '950004-DatosSocios-grid:', 18);
    const [kind, rfc, name, firstLast, secondLast, curp] = values;
    const address = values.slice(6, 13);
    const [company, nationality, birth, document, folio] = values.slice(13);
    const at = `socios[${index + 1}]`;
    if (!catalog(catalogs, 'tipo_socio').includes(kind) || !['1', '2'].includes(kind)) invalid(`${at}.tipo_socio`, section, 'Elige Nacional o Extranjero del catálogo fijado.');
    if (curp && !hasValidIdentifierStructure('curp', curp)) invalid(`${at}.curp`, section, 'Corrige la estructura de la CURP.');
    if (kind === '1') {
      if (genericForeign.test(rfc) || (rfc && !rfcPhysical.test(rfc) && !rfcMoral.test(rfc))) invalid(`${at}.rfc`, section, 'Revisa el RFC nacional.');
      if (!rfc && !(curp && name.trim() && firstLast.trim())) invalid(`${at}.rfc`, section, 'Sin RFC nacional, captura CURP, nombre y primer apellido.');
      if (rfcMoral.test(rfc) && [name, firstLast, secondLast, curp].some(Boolean)) invalid(at, section, 'No incluyas datos de persona física para un RFC de persona moral.');
      if ([nationality, birth, document, folio].some(Boolean)) invalid(at, section, 'Los campos de identificación extranjera no corresponden al socio nacional.');
      readAddress(address, `${at}.domicilio`, catalogs);
    } else {
      const match = genericForeign.exec(rfc);
      if (!match || generics.has(rfc)) invalid(`${at}.rfc`, section, 'Captura un RFC genérico extranjero confirmado, sin repetir sufijo.');
      const suffix = Number(rfc.slice(-3));
      const last = lastSuffix.get(match[1]);
      if (last !== undefined && suffix !== last + 1) invalid(`${at}.rfc`, section, 'Los sufijos extranjeros de la misma clase deben ser consecutivos en el lote.');
      generics.add(rfc); lastSuffix.set(match[1], suffix);
      if (address.some(Boolean)) invalid(`${at}.domicilio`, section, 'El ejemplo del socio extranjero sin establecimiento permanente no declara domicilio nacional.');
      if (!catalog(catalogs, 'nacionalidad').includes(nationality)) invalid(`${at}.nacionalidad`, section, 'Selecciona la nacionalidad del catálogo 143.');
      if (match[1] === 'EXTF900101') {
        if (!name.trim() || !firstLast.trim() || !dateParts(birth) || !document.trim() || !folio.trim() || company) invalid(at, section, 'Completa nombre, primer apellido, fecha, documento y folio del socio extranjero físico.');
      } else if (!company.trim() || [name, firstLast, secondLast, curp, birth, document, folio].some(Boolean)) {
        invalid(at, section, 'Captura sólo razón social y nacionalidad del socio extranjero moral.');
      }
    }
  }
}

export function generateDeclaranotIdentification(values: Record<string, unknown>, catalogInput: unknown) {
  if (values.tipo_declaracion && values.tipo_declaracion !== '001') invalid('tipo_declaracion', section, 'Sólo se ha homologado localmente la declaración normal 001.');
  if (!Array.isArray(values.socios) || values.socios.length < 1 || values.socios.length > 100) invalid('socios', section, 'Captura entre 1 y 100 socios.');
  const house = object(values.domicilio_sociedad, 'domicilio_sociedad');
  const people = values.socios.map((item, index) => {
    const at = `socios[${index + 1}]`;
    const person = object(item, at);
    const address = person.domicilio ? object(person.domicilio, `${at}.domicilio`) : {};
    const values = { ...person, ...Object.fromEntries(addressKeys.map(key => [key, address[key]])) };
    return `950004-DatosSocios-grid:${identityKeys.map(key => key === 'fecha_nacimiento' && values[key]
      ? satDate(values[key], `${at}.${key}`, section) : textValue(values[key], `${at}.${key}`, section, false)).join('|')}`;
  });
  const bytes = Buffer.from([`Configuracion:${String(values.ejercicio ?? '')}|001|035|27|${satDate(values.fecha_operacion, 'fecha_operacion', section)}`,
    `950001-DatosEscritura:${textValue(values.numero_escritura, 'numero_escritura', section)}|${satDate(values.fecha_escritura, 'fecha_escritura', section)}`,
    `950002-DatosSociedad:${textValue(values.rfc_sociedad, 'rfc_sociedad', section, false)}`,
    `950003-DomicilioSociedad:${addressKeys.map(key => textValue(house[key], `domicilio_sociedad.${key}`, section, false)).join('|')}`, ...people, ''].join('\r\n'));
  validateDeclaranotIdentification(bytes, catalogInput);
  return { bytes, mimeType: 'text/plain; charset=utf-8', fileName: 'DeclaraNOT-27-identificacion.txt' };
}
