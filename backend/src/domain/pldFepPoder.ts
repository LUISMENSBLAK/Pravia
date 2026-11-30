import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DOMImplementation, XMLSerializer, type Document, type Element } from '@xmldom/xmldom';
import { ComplianceH6Error } from './complianceH6';

export const PLD_FEP_PODER = {
  channel: 'SPPLD',
  layout: 'PLD_FEP_OTORGAMIENTO_PODER',
  version: 'FEP-HASTA-2027-05-31',
  documentSha: 'e365d1b9bd5aa89c55b5a06e3d8c7042ff09ae0aa1fe5836c05a46f8fd7eb66b',
} as const;
export const PLD_FEP_CONSTITUCION = {
  ...PLD_FEP_PODER,
  layout: 'PLD_FEP_CONSTITUCION',
  instructivoSha: '84fd65f2ae2bf6fc3cc353d675bdb3a78ce978a28257eb7c2c2af04bd30cc470',
  sampleSha: '357b7b43dbe697388c7aa5ac965fdd32a708e071bbd67f0675c82a26b00ccbac',
} as const;
const schemaPath = path.resolve(__dirname, '../../assets/compliance/fep.xsd');
const namespace = 'http://www.uif.shcp.gob.mx/recepcion/fep';
const xmlLimit = 256 * 1024;

function incorrect(field: string, correction: string): never {
  throw new ComplianceH6Error('H6_PLD_FIELD_INVALID', `Aviso PLD: ${field}. ${correction}`, 422, { field, correction });
}
const hasValue = (value: unknown) => value !== undefined && value !== null && value !== '';
function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return incorrect(field, 'Completa los datos de esta sección.');
  return value as Record<string, unknown>;
}
function rows(value: unknown, field: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return incorrect(field, 'Captura los participantes correspondientes; el límite local es 100 por sección.');
  return value.map((row, index) => record(row, `${field}[${index + 1}]`));
}
function token(value: unknown, field: string): string {
  const str = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof str !== 'string' || !str.trim() || /[\u0000-\u001f\u007f\ufffd\ufffe\uffff]/u.test(str)
      || Buffer.from(str, 'utf8').toString('utf8') !== str) return incorrect(field, 'Captura un valor confirmado en una sola línea.');
  return str;
}
function date(value: unknown, field: string) {
  const input = value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : token(value, field);
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(input);
  if (m) {
    const parsed = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === `${m[1]}-${m[2]}-${m[3]}`) return m[1] + m[2] + m[3];
  }
  return incorrect(field, 'Indica una fecha de calendario válida.');
}
type XmlField = { tag: string; content: string | XmlField[] };
const wrap = (tag: string, content: string | XmlField[]): XmlField => ({ tag, content });
function appendXml(doc: Document, parent: Element, fields: XmlField[]) {
  for (const field of fields) {
    const child = doc.createElementNS(namespace, field.tag);
    parent.appendChild(child);
    if (typeof field.content === 'string') child.appendChild(doc.createTextNode(field.content));
    else appendXml(doc, child, field.content);
  }
}
function leaf(source: Record<string, unknown>, key: string, context: string, required = true, dateField = false) {
  const value = source[key];
  if (!required && !hasValue(value)) return [];
  const field = `${context}.${key}`;
  return [wrap(key, dateField ? date(value, field) : token(value, field))];
}
function personalFields(person: Record<string, unknown>, context: string, receptionDay: string) {
  if (![person.fecha_nacimiento, person.rfc, person.curp].some(hasValue)) incorrect(context, 'Captura un identificador o fecha de nacimiento confirmados.');
  if (person.apellido_paterno === 'XXXX' && person.apellido_materno === 'XXXX') incorrect(context, 'No pueden faltar ambos apellidos.');
  if (hasValue(person.fecha_nacimiento)) {
    const birth = date(person.fecha_nacimiento, `${context}.fecha_nacimiento`);
    const age = Number(receptionDay.slice(0, 4)) - Number(birth.slice(0, 4)) - Number(receptionDay.slice(4) < birth.slice(4));
    if (birth >= receptionDay || age > 130) incorrect(`${context}.fecha_nacimiento`, 'Revisa la fecha de nacimiento con respecto a la fecha de recepción.');
    for (const key of ['rfc', 'curp']) {
      if (hasValue(person[key]) && token(person[key], `${context}.${key}`).slice(4, 10) !== birth.slice(2)) {
        incorrect(`${context}.${key}`, 'La fecha del identificador no coincide con la fecha de nacimiento confirmada.');
      }
    }
  } else if (hasValue(person.rfc) && hasValue(person.curp) && token(person.rfc, `${context}.rfc`).slice(4, 10) !== token(person.curp, `${context}.curp`).slice(4, 10)) {
    incorrect(context, 'Las fechas del RFC y la CURP no coinciden.');
  }
  return [...['nombre', 'apellido_paterno', 'apellido_materno'].flatMap(key => leaf(person, key, context)),
    ...leaf(person, 'fecha_nacimiento', context, false, true), ...leaf(person, 'rfc', context, false),
    ...leaf(person, 'curp', context, false)];
}
function personXml(row: Record<string, unknown>, context: string, simple: boolean, catalogs: Record<string, unknown>, receptionDay: string) {
  let body: XmlField;
  if (row.tipo_persona === 'FISICA') {
    if (hasValue(row.actividad_economica) || !simple) assertCatalog(catalogs, 'actividad_economica', row.actividad_economica, context);
    body = wrap('persona_fisica', [...personalFields(row, context, receptionDay),
      ...leaf(row, 'pais_nacionalidad', context), ...(simple ? [] : leaf(row, 'actividad_economica', context))]);
  } else if (row.tipo_persona === 'MORAL') {
    if (![row.fecha_constitucion, row.rfc].some(hasValue)) incorrect(context, 'Captura el RFC o la fecha de constitución confirmados.');
    if (hasValue(row.fecha_constitucion) && date(row.fecha_constitucion, `${context}.fecha_constitucion`) >= receptionDay) {
      incorrect(`${context}.fecha_constitucion`, 'La constitución debe ser anterior a la recepción.');
    }
    if (hasValue(row.giro_mercantil) || !simple) assertCatalog(catalogs, 'giro_mercantil', row.giro_mercantil, context);
    body = wrap('persona_moral', [...leaf(row, 'denominacion_razon', context), ...leaf(row, 'fecha_constitucion', context, false, true),
      ...leaf(row, 'rfc', context, false), ...leaf(row, 'pais_nacionalidad', context),
      ...(simple ? [] : leaf(row, 'giro_mercantil', context))]);
  } else return incorrect(`${context}.tipo_persona`, 'La variante disponible sólo admite persona física o moral; no convierte un fideicomiso en persona moral.');
  assertCatalog(catalogs, 'pais_nacionalidad', row.pais_nacionalidad, context);
  return wrap('tipo_persona', [body]);
}

// Catalog codes not enumerated by the XSD come from the verified revision.
// A missing catalog is a configuration error, never permission to accept any digit.
function assertCatalog(catalogs: Record<string, unknown>, key: string, input: unknown, context: string) {
  const field = `${context}.${key}`;
  const value = token(input, field);
  const entry = catalogs[key];
  const values = Array.isArray(entry) ? entry : entry && typeof entry === 'object' ? (entry as Record<string, unknown>).values : null;
  if (!Array.isArray(values) || !values.length) throw new ComplianceH6Error('H6_PLD_CATALOG_NOT_CONFIGURED', `Falta el catálogo verificado de ${key} en la versión de la especificación.`, 409, { field, catalog: key });
  if (!values.some(item => String(item && typeof item === 'object' ? item.value : item) === value)) return incorrect(field, 'Selecciona una clave del catálogo verificado.');
}

function mexicoDay(now: Date) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('');
}

export async function validatePldFepXml(bytes: Buffer) {
  if (!bytes.length || bytes.length > xmlLimit) throw new ComplianceH6Error('H6_PLD_XML_SIZE', 'El XML está vacío o supera el límite de validación local.', 422);
  let document: string;
  try { document = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new ComplianceH6Error('H6_PLD_XML_ENCODING', 'El aviso XML debe estar en UTF-8.', 422); }
  if (/<!\s*(?:DOCTYPE|ENTITY)|<\?\s*xml-stylesheet/i.test(document) || document.includes('\0')) {
    throw new ComplianceH6Error('H6_PLD_XML_UNSAFE', 'El XML no puede incluir DTD, entidades ni hojas de estilo.', 422);
  }
  if (!/^<\?xml version="1\.0" encoding="UTF-8"\?>/i.test(document)) throw new ComplianceH6Error('H6_PLD_XML_ENCODING', 'Se requiere la declaración XML 1.0 UTF-8.', 422);
  const xsd = await readFile(schemaPath).catch(() => null);
  if (!xsd || createHash('sha256').update(xsd).digest('hex') !== PLD_FEP_PODER.documentSha) throw new ComplianceH6Error('H6_PLD_XSD_UNVERIFIED', 'No está disponible la copia verificada del XSD oficial.', 503);
  // Fixed arguments, local verified XSD, no shell/network and no provider/PII logs.
  await new Promise<void>((resolve, reject) => {
    const unavailable = () => new ComplianceH6Error('H6_PLD_XSD_VALIDATOR_UNAVAILABLE', 'No se pudo ejecutar el validador XSD local.', 503);
    const child = spawn('xmllint', ['--nonet', '--noout', '--schema', schemaPath, '-'], { stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(unavailable()); }, 5000);
    child.once('error', () => { clearTimeout(timer); reject(unavailable()); });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else if (code === 3 || code === 4) reject(new ComplianceH6Error('H6_PLD_XSD_INVALID', 'El XML no pasa el XSD oficial. Revisa fechas, identificadores y campos del aviso.', 422));
      else reject(unavailable());
    });
    child.stdin.on('error', () => { /* error/exit callback decides the result */ });
    child.stdin.end(bytes);
  });
}

type FepActivityBuilder = (values: Record<string, unknown>, catalogs: Record<string, unknown>, generationDay: string) => XmlField;
async function generatePldFep(values: Record<string, unknown>, catalogInput: unknown, now: Date, fileName: string, buildActivity: FepActivityBuilder) {
  const generationDay = mexicoDay(now);
  if (!generationDay || generationDay > '20270531') throw new ComplianceH6Error('H6_PLD_XSD_OUT_OF_WINDOW', 'Este XSD no se usa después del 31 de mayo de 2027. Configura y homologa la nueva versión.', 409);
  const catalogs = catalogInput && typeof catalogInput === 'object' ? catalogInput as Record<string, unknown> : {};
  const reportMonth = token(values.mes_reportado, 'informe.mes_reportado');
  if (!/^\d{4}(0[1-9]|1[0-2])$/.test(reportMonth) || reportMonth < '201309' || reportMonth > generationDay.slice(0, 6)) incorrect('informe.mes_reportado', 'Captura en AAAAMM un mes entre septiembre de 2013 y el mes de recepción.');
  const operationDate = date(values.fecha_operacion, 'datos_operacion.fecha_operacion');
  if (operationDate > '20270531') throw new ComplianceH6Error('H6_PLD_XSD_OUT_OF_WINDOW', 'La operación queda fuera del periodo del XSD fijado.', 409);
  if (operationDate < '20130901' || operationDate > generationDay) incorrect('datos_operacion.fecha_operacion', 'La fecha debe ser desde septiembre de 2013 y no posterior a la recepción.');
  if (hasValue(values.folio_modificacion) || hasValue(values.descripcion_modificacion)) incorrect('aviso.modificatorio', 'Este adaptador sólo admite el aviso ordinario sin modificación.');
  assertCatalog(catalogs, 'tipo_alerta', values.tipo_alerta, 'aviso');
  assertCatalog(catalogs, 'tipo_alerta', catalogs.clave_otra_alerta, 'catalogos');
  if (String(values.prioridad) === '2' && String(values.tipo_alerta) === '100') incorrect('aviso.tipo_alerta', 'La prioridad de 24 horas no admite la alerta 100.');
  if (String(values.tipo_alerta) === String(catalogs.clave_otra_alerta) && !hasValue(values.descripcion_alerta)) incorrect('aviso.descripcion_alerta', 'Describe el motivo de la otra alerta según el catálogo.');
  const applicants = rows(values.solicitantes, 'solicitantes').map((p, i) => {
    const ctx = `solicitantes[${i + 1}]`;
    return wrap('persona_aviso', personalFields(p, ctx, generationDay));
  });
  const activity = wrap('tipo_actividad', [buildActivity(values, catalogs, generationDay)]);
  const operations = wrap('detalle_operaciones', [wrap('datos_operacion', [...leaf(values, 'instrumento_publico', 'datos_operacion'), wrap('fecha_operacion', operationDate), activity])]);
  const obligated = wrap('sujeto_obligado', [...leaf(values, 'clave_entidad_colegiada', 'sujeto_obligado', false), ...leaf(values, 'clave_sujeto_obligado', 'sujeto_obligado'), wrap('clave_actividad', 'FEP')]);
  const alert = wrap('alerta', [...leaf(values, 'tipo_alerta', 'alerta'), ...leaf(values, 'descripcion_alerta', 'alerta', false)]);
  const notice = wrap('aviso', [...leaf(values, 'referencia_aviso', 'aviso'), ...leaf(values, 'prioridad', 'aviso'), alert, ...applicants, operations]);
  const doc = new DOMImplementation().createDocument(namespace, 'archivo', null);
  appendXml(doc, doc.documentElement!, [wrap('informe', [wrap('mes_reportado', reportMonth), obligated, notice])]);
  const bytes = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(doc)}\n`, 'utf8');
  await validatePldFepXml(bytes);
  return { bytes, mimeType: 'application/xml', fileName };
}

export function generatePldFepPoder(values: Record<string, unknown>, catalogInput: unknown, now = new Date()) {
  return generatePldFep(values, catalogInput, now, 'PLD-FEP-otorgamiento-poder.xml', (data, catalogs, generationDay) => {
    const grantors = rows(data.poderdantes, 'poderdantes').map((p, i) => wrap('datos_poderdante', [personXml(p, `poderdantes[${i + 1}]`, false, catalogs, generationDay)]));
    const proxies = rows(data.apoderados, 'apoderados').map((p, i) => {
      const ctx = `apoderados[${i + 1}]`;
      assertCatalog(catalogs, 'tipo_poder', p.tipo_poder, ctx);
      return wrap('datos_apoderado', [...leaf(p, 'tipo_poder', ctx), personXml(p, ctx, true, catalogs, generationDay)]);
    });
    return wrap('otorgamiento_poder', [...grantors, ...proxies]);
  });
}

export function generatePldFepConstitucion(values: Record<string, unknown>, catalogInput: unknown, now = new Date()) {
  return generatePldFep(values, catalogInput, now, 'PLD-FEP-constitucion.xml', (data, catalogs, generationDay) => {
    const context = 'constitucion';
    const company = record(data.constitucion, context);
    for (const key of ['tipo_persona_moral', 'giro_mercantil', 'entidad_federativa', 'motivo_constitucion']) assertCatalog(catalogs, key, company[key], context);
    const other = String(company.tipo_persona_moral) === '99';
    if (other !== hasValue(company.tipo_persona_moral_otra)) incorrect(`${context}.tipo_persona_moral_otra`, 'Especifica el tipo únicamente si se eligió la opción 99.');
    const needsDeed = ['1', '2'].includes(String(company.motivo_constitucion));
    const relatedDeed = company.instrumento_publico_fusion_escision;
    if (needsDeed !== hasValue(relatedDeed)) incorrect(`${context}.instrumento_publico_fusion_escision`, 'Indica el número del instrumento relacionado únicamente cuando el motivo es fusión o escisión.');
    const shareholders = rows(company.accionistas, `${context}.accionistas`).map((person, i) => {
      const ctx = `${context}.accionistas[${i + 1}]`;
      assertCatalog(catalogs, 'cargo_accionista', person.cargo_accionista, ctx);
      let identity: XmlField;
      if (person.tipo_persona === 'FIDEICOMISO') {
        if (![person.rfc, person.identificador_fideicomiso].some(hasValue)) incorrect(ctx, 'Captura el RFC o identificador del fideicomiso confirmado.');
        identity = wrap('tipo_persona', [wrap('fideicomiso', [...leaf(person, 'denominacion_razon', ctx),
          ...leaf(person, 'rfc', ctx, false), ...leaf(person, 'identificador_fideicomiso', ctx, false)])]);
      } else identity = personXml(person, ctx, true, catalogs, generationDay);
      return wrap('datos_accionista', [...leaf(person, 'cargo_accionista', ctx), identity, ...leaf(person, 'numero_acciones', ctx)]);
    });
    const equity = record(company.capital_social, `${context}.capital_social`);
    return wrap('constitucion_personas_morales', [...leaf(company, 'tipo_persona_moral', context), ...leaf(company, 'tipo_persona_moral_otra', context, false),
      ...leaf(company, 'denominacion_razon', context), ...leaf(company, 'giro_mercantil', context), ...leaf(company, 'folio_mercantil', context, false),
      ...['numero_total_acciones', 'entidad_federativa', 'consejo_vigilancia', 'motivo_constitucion'].flatMap(key => leaf(company, key, context)),
      ...(needsDeed ? [wrap('instrumento_publico', token(relatedDeed, `${context}.instrumento_publico_fusion_escision`))] : []),
      ...shareholders, wrap('capital_social', [...leaf(equity, 'capital_fijo', `${context}.capital_social`), ...leaf(equity, 'capital_variable', `${context}.capital_social`, false)])]);
  });
}
