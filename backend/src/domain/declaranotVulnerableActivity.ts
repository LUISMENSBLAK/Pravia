import { createHash } from 'node:crypto';
import { ComplianceH6Error } from './complianceH6';
import { catalog, normalRfc } from './declaranotAcquisition';
import { DECLARANOT_CESACION, dateParts, invalid, satDate, textValue } from './declaranotCesacion';
import { hasValidIdentifierStructure } from './mexicanIdentity';

export const DECLARANOT_VULNERABLE = { ...DECLARANOT_CESACION, layout: 'DECLARANOT_28_ACTIVIDAD_VULNERABLE',
  guideSha: '48bf1e487780e99bde2eda9066b784fab5539ccdf6c2679c73f4b12ec0b3310c' } as const;
const section = 'Aviso de derechos reales sobre inmuebles';
const tags = [
  '930001-DatosIdentificacion', '930002-Datos del Aviso', '930003-Datos persona solicita formalizacion-grid',
  '930004-DetalleOperaciones', '930005-Datos de la operacion-grid', '930006-Datos comprador Persona Fisica-grid',
  '930007-Datos comprador Persona Moral-grid', '930008-Representante legal realiza operacion a nombre persona moral-grid',
  '930009-Datos comprador fideicomiso-grid', '930010-Representante legal realiza operacion a nombre fideicomiso-grid',
  '930011-Datos vendedor Persona Fisica-grid', '930012-Datos vendedor Persona Moral-grid',
  '930013-Representante legal realiza operacion a nombre persona moral-grid', '930014-Datos vendedor fideicomiso-grid',
  '930015-Representante legal realiza operacion a nombre fideicomiso-grid', '930016-Datos inmuebles-grid',
  '930017-Datos inmuebles liquidaciones-grid',
] as const;
const identity = ['rfc', 'curp', 'fecha_nacimiento', 'nombre', 'apellido_paterno', 'apellido_materno'];
const domestic = ['entidad_federativa', 'calle', 'numero_exterior', 'numero_interior', 'correo', 'codigo_postal', 'colonia_sat', 'localidad', 'telefono'];
const foreign = ['pais', 'estado', 'ciudad', 'calle', 'numero_exterior', 'numero_interior', 'codigo_postal', 'colonia', 'telefono', 'correo'];
const property = ['tipo_inmueble', 'valor_pactado_mxn', 'superficie_terreno', 'superficie_construida', 'folio_o_antecedente', 'numero_instrumento', 'valor_avaluo_o_catastral', 'descripcion_otro'];
const propertyAddress = ['entidad_federativa', 'calle', 'numero_exterior', 'numero_interior', 'codigo_postal', 'colonia_sat', 'localidad'];
const payment = ['fecha_pago', 'forma_pago', 'instrumento_monetario', 'moneda', 'monto_mxn'];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const money = /^(?:0|[1-9]\d{0,14})(?:\.\d{1,4})?$/;
const needed = (value: string, field: string) => { if (!value.trim()) invalid(field, section, 'Completa el dato confirmado del aviso.'); };
const date = (value: string, field: string) => dateParts(value) || invalid(field, section, 'Captura una fecha válida.');
const num = (value: string, field: string) => { if (!money.test(value)) invalid(field, section, 'El importe o dimensión no es válido.'); };

function identityRow([rfc, curp, birth, name, firstLast]: string[]) {
  const actual = normalRfc(rfc) && rfc.length === 13;
  if (rfc && !actual && !/^(?:XAXX010101|EXTF900101)\d{3}$/.test(rfc)) invalid('rfc', section, 'El RFC de la persona física no es válido.');
  if (curp && !hasValidIdentifierStructure('curp', curp)) invalid('curp', section, 'Corrige la estructura de la CURP.');
  if (birth) date(birth, 'fecha_nacimiento');
  if (!actual && ((!curp && !birth) || !name.trim() || !firstLast.trim())) invalid('persona', section, 'Sin RFC individual, indica nombre, apellido y CURP o fecha de nacimiento.');
}

function nationalAddress(fields: string[], catalogs: Record<string, unknown>, hasContact: boolean) {
  const [entity, street, ext, , postal, colony, locality] = hasContact ? [...fields.slice(0, 4), ...fields.slice(5, 8)] : fields;
  needed(street, 'calle'); needed(ext, 'numero_exterior'); needed(locality, 'localidad');
  catalog(catalogs, 'entidad_federativa', entity, section);
  const entries = catalogs.colonias_por_cp;
  if (!Array.isArray(entries) || !entries.length) throw new ComplianceH6Error('H6_DECLARANOT_CATALOG_NOT_CONFIGURED', 'Falta el catálogo DeclaraNOT verificado de colonias por código postal.', 409);
  if (!/^\d{5}$/.test(postal) || !entries.some(entry => entry?.entidad_federativa === entity && entry.codigo_postal === postal && entry.colonia_sat === colony)) {
    invalid('colonia_sat', section, 'La colonia no corresponde al código postal y entidad fijados.');
  }
}

function branchAddress(fields: string[], catalogs: Record<string, unknown>) {
  const [kind, ...details] = fields;
  catalog(catalogs, 'tipo_domicilio', kind, section);
  const local = details.slice(0, 9), foreign = details.slice(9);
  if (kind === '1') {
    if (foreign.some(Boolean)) invalid('domicilio', section, 'Un domicilio nacional no puede mezclar campos extranjeros.');
    nationalAddress(local, catalogs, true);
  } else if (kind === '2') {
    if (local.some(Boolean)) invalid('domicilio', section, 'Un domicilio extranjero no puede mezclar campos nacionales.');
    catalog(catalogs, 'nacionalidad', foreign[0], section);
    for (const index of [1, 2, 3, 4, 6]) needed(foreign[index], 'domicilio extranjero');
  } else invalid('tipo_domicilio', section, 'Selecciona domicilio nacional o extranjero.');
}

// Parses the file itself independently of the object model or GUID writer.
export function validateDeclaranotVulnerableActivity(bytes: Buffer, catalogInput: unknown) {
  if (!bytes.length || bytes.length > 512 * 1024) invalid('archivo', section, 'Tamaño fuera del límite local.');
  let wire: string;
  try { wire = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return invalid('archivo', section, 'Se requiere UTF-8.'); }
  const lines = wire.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length > 2500) invalid('archivo', section, 'El aviso contiene demasiados registros.');
  const read = (line: string, tag: string, length: number, canBeEmpty = false) => {
    if (!line.startsWith(`${tag}:`)) invalid('archivo', section, `Falta ${tag} o está fuera de orden.`);
    const raw = line.slice(tag.length + 1);
    if (!raw && canBeEmpty) return [];
    const values = raw.split('|');
    if (values.length !== length) invalid('archivo', section, `Las columnas de ${tag} no corresponden al diseño SAT.`);
    return values.map(value => textValue(value, tag, section, false));
  };
  const catalogs = catalogInput && typeof catalogInput === 'object' ? catalogInput as Record<string, unknown> : {};
  const [year, normal, period, code, operationDate] = read(lines[0], 'Configuracion', 5);
  const baseDate = date(operationDate, 'fecha_operacion');
  if (year !== baseDate.year || +year < 2009 || normal !== '001' || period !== '035' || code !== '28') invalid('configuracion', section, 'El diseño habilitado sólo corresponde al aviso normal 001.');
  const [subject, activity, collegiate] = read(lines[1] || '', tags[0], 3, true);
  if ((subject && !normalRfc(subject)) || (collegiate && !normalRfc(collegiate))) invalid('rfc_declarante', section, 'El RFC prellenado no es válido.');
  if (activity) catalog(catalogs, 'clave_actividad', activity, section);
  const [reference, priority, alert, description, previous, modification] = read(lines[2] || '', tags[1], 6);
  needed(reference, 'referencia'); catalog(catalogs, 'prioridad', priority, section); catalog(catalogs, 'tipo_alerta', alert, section);
  if (alert === '9999') needed(description, 'descripcion_alerta');
  if (previous || modification) invalid('folio_aviso_previo', section, 'Los datos del aviso previo no corresponden a un aviso normal.');
  let cursor = 3;
  const repeat = (tag: string, count: number) => {
    const rows: string[][] = [];
    while (lines[cursor]?.startsWith(`${tag}:`)) rows.push(read(lines[cursor++], tag, count));
    return rows;
  };
  const applicants = repeat(tags[2], 6);
  if (!applicants.length) invalid('solicitantes', section, 'Captura a la persona que solicita la formalización.');
  applicants.forEach(identityRow);
  const [accumulated] = read(lines[cursor++] || '', tags[3], 1);
  catalog(catalogs, 'pregunta_binaria', accumulated, section);
  if (!['1', '2'].includes(accumulated)) invalid('operaciones_acumuladas', section, 'Elige una respuesta binaria del catálogo.');
  const operations = new Map<string, { kind: string; buyers: number; sellers: number; properties: number }>();
  const references = new Set<string>();
  const reserve = (id: string) => {
    if (!uuid.test(id) || references.has(id.toLowerCase())) invalid('guid', section, 'Cada referencia interna debe ser única.');
    references.add(id.toLowerCase());
  };
  for (const [signed, kind, id] of repeat(tags[4], 3)) {
    if (date(signed, 'fecha_acto').iso > baseDate.iso || (accumulated === '2' && signed !== operationDate)) invalid('fecha_acto', section, 'Revisa la fecha del acto frente al aviso y su acumulación.');
    catalog(catalogs, 'tipo_cesion', kind, section); reserve(id); operations.set(id, { kind, buyers: 0, sellers: 0, properties: 0 });
  }
  if (!operations.size || (accumulated === '2' && operations.size !== 1)) invalid('operaciones', section, 'Sin acumulación se reporta un solo acto.');
  const operationAt = (id: string) => operations.get(id) || invalid('guid_operacion', section, 'Un registro no corresponde a una operación del aviso.');
  const side = (base: number, direction: 'buyers' | 'sellers') => {
    for (const row of repeat(tags[base], 29)) {
      identityRow(row.slice(0, 6)); catalog(catalogs, 'nacionalidad', row[6], section); catalog(catalogs, 'actividad_persona_fisica', row[7], section);
      branchAddress(row.slice(8, 28), catalogs); operationAt(row[28])[direction]++;
    }
    for (const variant of [0, 1]) {
      const baseLength = variant ? 3 : 5;
      const parties = new Map<string, number>();
      for (const row of repeat(tags[base + 1 + variant * 2], baseLength + 22)) {
        const [rfc, name, detail] = row;
        if (rfc && (!normalRfc(rfc) || rfc.length !== 12)) invalid('rfc_entidad', section, 'El RFC de la entidad o fideicomiso no es válido.');
        if (!rfc || variant) needed(name, 'razon_social');
        if (variant) needed(detail, 'referencia_fideicomiso');
        else {
          if (!rfc || detail) date(detail, 'fecha_constitucion');
          catalog(catalogs, 'nacionalidad', row[3], section); catalog(catalogs, 'actividad_persona_moral', row[4], section);
        }
        branchAddress(row.slice(baseLength, baseLength + 20), catalogs);
        operationAt(row[baseLength + 20])[direction]++;
        const id = row[baseLength + 21]; reserve(id); parties.set(id, 0);
      }
      for (const row of repeat(tags[base + 2 + variant * 2], 7)) {
        identityRow(row.slice(0, 6));
        const parent = row[6];
        if (!parties.has(parent)) invalid('guid_representado', section, 'El representante no corresponde a la entidad de esta sección.');
        parties.set(parent, parties.get(parent)! + 1);
      }
      if ([...parties.values()].some(count => count < 1)) invalid('representantes', section, 'Cada persona moral o fideicomiso necesita un representante sustentado.');
    }
  };
  side(5, 'buyers'); side(10, 'sellers');
  const assets = new Map<string, { kind: string; payments: number }>();
  for (const row of repeat(tags[15], 17)) {
    catalog(catalogs, 'tipo_inmueble_av', row[0], section);
    [1, 2, 3, 6].forEach(index => num(row[index], property[index]));
    needed(row[4], 'folio_o_antecedente'); needed(row[5], 'numero_instrumento');
    if (Array.isArray(catalogs.tipo_inmueble_requiere_descripcion) && catalogs.tipo_inmueble_requiere_descripcion.includes(row[0])) needed(row[7], 'descripcion_otro');
    nationalAddress(row.slice(8, 15), catalogs, false);
    const operation = operationAt(row[15]); operation.properties++;
    reserve(row[16]); assets.set(row[16], { kind: operation.kind, payments: 0 });
  }
  if ([...operations.values()].some(op => !op.buyers || !op.sellers || !op.properties)) invalid('operaciones', section, 'Cada acto requiere parte adquirente, parte transmitente y al menos un inmueble.');
  for (const [paid, form, instrument, currency, amount, id] of repeat(tags[16], 6)) {
    const asset = assets.get(id) || invalid('guid_inmueble', section, 'La liquidación no corresponde a un inmueble del aviso.');
    date(paid, 'fecha_pago'); catalog(catalogs, 'moneda_av', currency, section); num(amount, 'monto_mxn');
    if (!Array.isArray(catalogs.cesiones_requieren_liquidacion)) throw new ComplianceH6Error('H6_DECLARANOT_CATALOG_NOT_CONFIGURED', 'Falta la regla verificada de liquidación por tipo de cesión.', 409);
    const required = catalogs.cesiones_requieren_liquidacion.includes(asset.kind);
    if (required || form) catalog(catalogs, 'forma_pago_av', form, section);
    if (required || instrument) catalog(catalogs, 'instrumento_monetario', instrument, section);
    asset.payments++;
  }
  if ([...assets.values()].some(item => !item.payments)) invalid('liquidaciones', section, 'Completa el detalle de liquidación de cada inmueble.');
  if (cursor !== lines.length) invalid('archivo', section, 'El archivo contiene registros no previstos o fuera de orden.');
}

const map = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid('ficha', section, 'Falta la sección estructurada.');
const fields = (data: Record<string, unknown>, keys: readonly string[]) => keys.map(key => {
  const value = data[key];
  if (key.startsWith('fecha_') && value) return satDate(value, key, section);
  return textValue(typeof value === 'number' && Number.isFinite(value) ? String(value) : value, key, section, false);
});
function array(value: unknown, min = 0): Record<string, unknown>[] {
  const items = value ?? [];
  if (!Array.isArray(items) || items.length < min || items.length > 100) invalid('ficha', section, 'Revisa las filas de esta sección.');
  return items.map(map);
}

export function generateDeclaranotVulnerableActivity(input: Record<string, unknown>, catalogs: unknown) {
  if ((input.tipo_declaracion && input.tipo_declaracion !== '001') || input.folio_aviso_previo || input.descripcion_modificacion) invalid('tipo_declaracion', section, 'Sólo está disponible el aviso normal; las complementarias requieren otro diseño verificado.');
  const rows = tags.map(() => [] as string[]);
  const emit = (index: number, values: string[]) => rows[index].push(`${tags[index]}:${values.join('|')}`);
  const signed = satDate(input.fecha_operacion, 'fecha_operacion', section);
  const reference = textValue(input.referencia, 'referencia', section);
  const guid = (position: string) => {
    const h = createHash('sha256').update(JSON.stringify(['pravia-declaranot-28-v1', input.ejercicio, signed, reference, position])).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  const address = (entity: Record<string, unknown>) => [
    ...fields(entity, ['tipo_domicilio']),
    ...fields(entity.domicilio_nacional ? map(entity.domicilio_nacional) : {}, domestic),
    ...fields(entity.domicilio_extranjero ? map(entity.domicilio_extranjero) : {}, foreign),
  ];
  emit(0, input.identificacion ? fields(map(input.identificacion), ['rfc', 'clave_actividad', 'rfc_entidad_colegiada']) : []);
  emit(1, [reference, ...fields(input, ['prioridad', 'tipo_alerta', 'descripcion_alerta']), '', '']);
  for (const applicant of array(input.solicitantes, 1)) emit(2, fields(applicant, identity));
  emit(3, fields(input, ['operaciones_acumuladas']));
  for (const [index, operation] of array(input.operaciones, 1).entries()) {
    const operationId = guid(`act:${index}`);
    emit(4, [...fields(operation, ['fecha_acto', 'tipo_cesion']), operationId]);
    for (const [role, base] of [['adquirentes', 5], ['transmitentes', 10]] as const) {
      for (const [position, entity] of array(operation[role], 1).entries()) {
        if (entity.tipo_persona === 'FISICA') emit(base, [...fields(entity, [...identity, 'nacionalidad', 'actividad']), ...address(entity), operationId]);
        else if (entity.tipo_persona === 'MORAL' || entity.tipo_persona === 'FIDEICOMISO') {
          const trust = entity.tipo_persona === 'FIDEICOMISO';
          const partyId = guid(`act:${index}:${role}:${position}`);
          const keys = trust ? ['rfc', 'razon_social_fiduciario', 'referencia_fideicomiso'] : ['rfc', 'razon_social', 'fecha_constitucion', 'nacionalidad', 'actividad'];
          emit(base + (trust ? 3 : 1), [...fields(entity, keys), ...address(entity), operationId, partyId]);
          for (const representative of array(entity.representantes, 1)) emit(base + (trust ? 4 : 2), [...fields(representative, identity), partyId]);
        } else invalid('tipo_persona', section, 'Selecciona persona física, moral o fideicomiso.');
      }
    }
    for (const [position, asset] of array(operation.inmuebles, 1).entries()) {
      const propertyId = guid(`act:${index}:property:${position}`);
      emit(15, [...fields(asset, property), ...fields(map(asset.domicilio), propertyAddress), operationId, propertyId]);
      for (const row of array(asset.liquidaciones, 1)) emit(16, [...fields(row, payment), propertyId]);
    }
  }
  const bytes = Buffer.from([`Configuracion:${String(input.ejercicio ?? '')}|001|035|28|${signed}`, ...rows.flat(), ''].join('\r\n'));
  validateDeclaranotVulnerableActivity(bytes, catalogs);
  return { bytes, mimeType: 'text/plain; charset=utf-8', fileName: 'DeclaraNOT-28-actividad-vulnerable.txt' };
}
