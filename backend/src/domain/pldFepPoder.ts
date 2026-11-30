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
export const PLD_FEP_MODIFICACION_PATRIMONIAL = {
  ...PLD_FEP_PODER,
  layout: 'PLD_FEP_MODIFICACION_PATRIMONIAL',
  instructivoSha: PLD_FEP_CONSTITUCION.instructivoSha,
  sampleSha: 'b737e5bcf4458cd336124177a5084e7af7bd72ede1a84cb1916a508ff21c0f91',
  templateSha: '884ca206aae1b952ce0e9f5c688b7d8203cd5e5006672e91ed400625ab739dfb',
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

function shareOwnerXml(person: Record<string, unknown>, context: string, catalogs: Record<string, unknown>, receptionDay: string) {
  if (person.tipo_persona !== 'FIDEICOMISO') return personXml(person, context, true, catalogs, receptionDay);
  if (![person.rfc, person.identificador_fideicomiso].some(hasValue)) incorrect(context, 'Captura el RFC o identificador del fideicomiso confirmado.');
  return wrap('tipo_persona', [wrap('fideicomiso', [...leaf(person, 'denominacion_razon', context),
    ...leaf(person, 'rfc', context, false), ...leaf(person, 'identificador_fideicomiso', context, false)])]);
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
      const identity = shareOwnerXml(person, ctx, catalogs, generationDay);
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

function fepAmount(value: unknown, field: string) {
  const formatted = token(value, field);
  if (!/^\d{1,14}\.\d{2}$/.test(formatted)) incorrect(field, 'Indica el importe confirmado con hasta 14 dígitos enteros y dos decimales; no lo redondees.');
  return BigInt(formatted.replace('.', ''));
}

export function generatePldFepModificacionPatrimonial(values: Record<string, unknown>, catalogInput: unknown, now = new Date()) {
  return generatePldFep(values, catalogInput, now, 'PLD-FEP-modificacion-patrimonial.xml', (data, catalogs, generationDay) => {
    const root = record(data.modificacion_patrimonial, 'modificacion_patrimonial');
    const companyContext = 'modificacion_patrimonial.persona_moral_modifica';
    const company = record(root.persona_moral_modifica, companyContext);
    if (![company.rfc, company.fecha_constitucion].some(hasValue)) incorrect(companyContext, 'Captura el RFC o la fecha de constitución.');
    if (hasValue(company.fecha_constitucion) && date(company.fecha_constitucion, `${companyContext}.fecha_constitucion`) >= generationDay) {
      incorrect(`${companyContext}.fecha_constitucion`, 'La constitución debe ser anterior a la recepción.');
    }
    for (const key of ['pais_nacionalidad', 'giro_mercantil', 'motivo_modificacion']) assertCatalog(catalogs, key, company[key], companyContext);
    fepAmount(company.numero_total_acciones, `${companyContext}.numero_total_acciones`);
    const requiresPreviousDeed = ['1', '2'].includes(String(company.motivo_modificacion));
    if (requiresPreviousDeed !== hasValue(company.instrumento_publico_relacionado)) {
      incorrect(`${companyContext}.instrumento_publico_relacionado`, 'Incluye el instrumento relacionado únicamente si el motivo es fusión o escisión.');
    }
    const changeContext = 'modificacion_patrimonial.datos_modificacion';
    const changes = record(root.datos_modificacion, changeContext);
    const capitalFields = ['fijo', 'variable'].flatMap((kind) => {
      const code = `tipo_modificacion_capital_${kind}`;
      const initial = `inicial_capital_${kind}`;
      const final = `final_capital_${kind}`;
      const direction = token(changes[code], `${changeContext}.${code}`);
      assertCatalog(catalogs, 'tipo_modificacion_capital', direction, changeContext);
      const before = fepAmount(changes[initial], `${changeContext}.${initial}`);
      const after = fepAmount(changes[final], `${changeContext}.${final}`);
      if (!(direction === '1' ? after > before : direction === '2' ? after < before : direction === '3' && after === before)) {
        incorrect(`${changeContext}.${final}`, 'El capital anterior y el final deben corresponder al tipo de modificación elegido.');
      }
      return [code, initial, final].flatMap((key) => leaf(changes, key, changeContext));
    });
    if (String(changes.tipo_modificacion_capital_fijo) === '3' && String(changes.tipo_modificacion_capital_variable) === '3') {
      incorrect(changeContext, 'Al menos uno de los dos conceptos debe cambiar.');
    }
    const participants = rows(changes.accionistas, `${changeContext}.accionistas`);
    if (typeof changes.cotiza_en_bolsa !== 'boolean') incorrect(`${changeContext}.cotiza_en_bolsa`, 'Confirma si la emisora cotiza en bolsa.');
    if (changes.cotiza_en_bolsa) {
      const [listed] = participants;
      const sameIdentifier = hasValue(company.rfc)
        ? listed.rfc === company.rfc
        : hasValue(listed.fecha_constitucion) && date(listed.fecha_constitucion, `${changeContext}.accionistas[1].fecha_constitucion`) === date(company.fecha_constitucion, `${companyContext}.fecha_constitucion`);
      if (participants.length !== 1 || listed.tipo_persona !== 'MORAL' || listed.denominacion_razon !== company.denominacion_razon || !sameIdentifier) {
        incorrect(`${changeContext}.accionistas`, 'Si cotiza en bolsa, registra únicamente a la misma persona moral emisora.');
      }
    }
    const shareholders = participants.map((person, i) => {
      const context = `${changeContext}.accionistas[${i + 1}]`;
      fepAmount(person.numero_acciones, `${context}.numero_acciones`);
      return wrap('datos_accionista', [shareOwnerXml(person, context, catalogs, generationDay), ...leaf(person, 'numero_acciones', context)]);
    });
    return wrap('modificacion_patrimonial', [
      wrap('persona_moral_modifica', [...leaf(company, 'denominacion_razon', companyContext), ...leaf(company, 'fecha_constitucion', companyContext, false, true),
        ...leaf(company, 'rfc', companyContext, false), ...['pais_nacionalidad', 'giro_mercantil', 'numero_total_acciones', 'motivo_modificacion'].flatMap((key) => leaf(company, key, companyContext)),
        ...(requiresPreviousDeed ? [wrap('instrumento_publico', token(company.instrumento_publico_relacionado, `${companyContext}.instrumento_publico_relacionado`))] : [])]),
      wrap('datos_modificacion', [...capitalFields, ...shareholders]),
    ]);
  });
}

const yesNo = (value: unknown, field: string) => {
  if (value !== 'SI' && value !== 'NO') return incorrect(field, 'Confirma SI o NO.');
  return value;
};
const flag = (value: unknown, field: string) => {
  if (typeof value !== 'boolean') return incorrect(field, 'Confirma si aplica.');
  return value;
};
const optionalRows = (value: unknown, field: string) => !hasValue(value) || (Array.isArray(value) && !value.length) ? [] : rows(value, field);
const parts = (data: Record<string, unknown>, context: string, keys: string[]) => keys.flatMap(key => leaf(data, key, context));
const amounts = (data: Record<string, unknown>, context: string, keys: string[]) => keys.flatMap(key => {
  fepAmount(data[key], `${context}.${key}`);
  return leaf(data, key, context);
});
const code = (data: Record<string, unknown>, key: string, catalogs: Record<string, unknown>, context: string, catalog = key) => {
  assertCatalog(catalogs, catalog, data[key], context);
  return leaf(data, key, context);
};
const trustIdentity = (data: Record<string, unknown>, context: string) => {
  if (![data.rfc, data.identificador_fideicomiso].some(hasValue)) incorrect(context, 'Captura el RFC o el identificador del fideicomiso confirmado.');
};
function corporateIdentity(data: Record<string, unknown>, context: string, catalogs: Record<string, unknown>, day: string, profile: 'CAPITAL' | 'SIMPLE' | 'GUARANTOR') {
  if (![data.fecha_constitucion, data.rfc].some(hasValue)) incorrect(context, 'Captura el RFC o la fecha de constitución.');
  if (hasValue(data.fecha_constitucion) && date(data.fecha_constitucion, `${context}.fecha_constitucion`) >= day) incorrect(`${context}.fecha_constitucion`, 'La constitución debe ser anterior a la recepción.');
  return [
    ...leaf(data, 'denominacion_razon', context), ...leaf(data, 'fecha_constitucion', context, false, true), ...leaf(data, 'rfc', context, false),
    ...(profile !== 'GUARANTOR' ? code(data, 'pais_nacionalidad', catalogs, context) : []),
    ...(profile === 'CAPITAL' ? [...code(data, 'giro_mercantil', catalogs, context), ...amounts(data, context, ['capital_social_fijo']),
      ...(hasValue(data.capital_social_variable) ? amounts(data, context, ['capital_social_variable']) : []), ...leaf(data, 'folio_mercantil', context, false)] : []),
  ];
}
function partyFep(data: Record<string, unknown>, context: string, catalogs: Record<string, unknown>, day: string, profile: 'SIMPLE' | 'COMPLETE' | 'GUARANTOR') {
  if (data.tipo_persona === 'FIDEICOMISO') return shareOwnerXml(data, context, catalogs, day);
  if (profile !== 'GUARANTOR') return personXml(data, context, profile === 'SIMPLE', catalogs, day);
  if (data.tipo_persona === 'FISICA') return wrap('tipo_persona', [wrap('persona_fisica', personalFields(data, context, day))]);
  if (data.tipo_persona === 'MORAL') return wrap('tipo_persona', [wrap('persona_moral', corporateIdentity(data, context, catalogs, day, 'GUARANTOR'))]);
  return incorrect(`${context}.tipo_persona`, 'Elige persona física, moral o fideicomiso.');
}
function shareholders(data: Record<string, unknown>, context: string, catalogs: Record<string, unknown>, day: string, tag = 'datos_accionista') {
  const people = rows(data.accionistas, `${context}.accionistas`);
  if (flag(data.cotiza_en_bolsa, `${context}.cotiza_en_bolsa`)) {
    const [issuer] = people;
    const sameIdentity = hasValue(data.rfc) ? data.rfc === issuer.rfc : hasValue(issuer.fecha_constitucion) &&
      date(data.fecha_constitucion, `${context}.fecha_constitucion`) === date(issuer.fecha_constitucion, `${context}.accionistas[1].fecha_constitucion`);
    if (people.length !== 1 || issuer.tipo_persona !== 'MORAL' || issuer.denominacion_razon !== data.denominacion_razon || !sameIdentity) {
      incorrect(`${context}.accionistas`, 'Si cotiza en bolsa, declara únicamente a la misma persona moral emisora.');
    }
  }
  return people.map((party, index) => {
    const item = `${context}.accionistas[${index + 1}]`;
    return wrap(tag, [partyFep(party, item, catalogs, day, 'SIMPLE'), ...amounts(party, item, ['numero_acciones'])]);
  });
}
function issuerWithShares(data: Record<string, unknown>, context: string, catalogs: Record<string, unknown>, day: string) {
  return [...corporateIdentity(data, context, catalogs, day, 'CAPITAL'), ...amounts(data, context, ['numero_total_acciones']), ...shareholders(data, context, catalogs, day)];
}

const remainingFepBuilders = {
  FUSION(data, catalogs, day) {
    const context = 'fusion';
    const f = record(data[context], context);
    const current = rows(f.fusionadas, 'fusion.fusionadas').map((item, i) => wrap('datos_fusionada', corporateIdentity(item, `fusion.fusionadas[${i + 1}]`, catalogs, day, 'CAPITAL')));
    const known = yesNo(f.fusionante_determinadas, 'fusion.fusionante_determinadas') === 'SI';
    if (known !== hasValue(f.fusionante)) incorrect('fusion.fusionante', 'Indica la persona moral fusionante únicamente cuando esté determinada.');
    return wrap(context, [...code(f, 'tipo_fusion', catalogs, context), wrap('datos_fusionadas', current), wrap('datos_fusionante', [
      ...leaf(f, 'fusionante_determinadas', context), ...(known ? [wrap('fusionante', issuerWithShares(record(f.fusionante, 'fusion.fusionante'), 'fusion.fusionante', catalogs, day))] : []),
    ])]);
  },
  ESCISION(data, catalogs, day) {
    const f = record(data.escision, 'escision');
    const issuerContext = 'escision.escindente';
    const issuer = record(f.escindente, issuerContext);
    const survives = yesNo(issuer.escindente_subsiste, `${issuerContext}.escindente_subsiste`) === 'SI';
    const known = yesNo(f.escindidas_determinadas, 'escision.escindidas_determinadas') === 'SI';
    const newCompanies = optionalRows(f.escindidas, 'escision.escindidas');
    if (known !== Boolean(newCompanies.length)) incorrect('escision.escindidas', 'Captura cada escindida sólo cuando estén determinadas.');
    if (!survives && optionalRows(issuer.accionistas, `${issuerContext}.accionistas`).length) incorrect(`${issuerContext}.accionistas`, 'No incluyas accionistas de la escindente que no subsiste.');
    return wrap('escision', [wrap('datos_escindente', [...corporateIdentity(issuer, issuerContext, catalogs, day, 'CAPITAL'),
      ...leaf(issuer, 'escindente_subsiste', issuerContext), ...(survives ? shareholders(issuer, issuerContext, catalogs, day, 'datos_accionista_escindente') : [])]),
    wrap('datos_escindidas', [...leaf(f, 'escindidas_determinadas', 'escision'),
      ...newCompanies.map((item, i) => wrap('dato_escindida', issuerWithShares(item, `escision.escindidas[${i + 1}]`, catalogs, day)))])]);
  },
  COMPRAVENTA_ACCIONES(data, catalogs, day) {
    const context = 'compra_venta_acciones';
    const f = record(data[context], context);
    const firms = rows(f.emisoras, `${context}.emisoras`).map((issuer, i) => {
      const location = `${context}.emisoras[${i + 1}]`;
      const people = (key: 'vendedores' | 'compradores', tag: string, amountKey: string) => rows(issuer[key], `${location}.${key}`).map((entry, index) => {
        const item = `${location}.${key}[${index + 1}]`;
        return wrap(tag, [...amounts(entry, item, [amountKey]), partyFep(entry, item, catalogs, day, 'SIMPLE')]);
      });
      return wrap('persona_moral_acciones', [...corporateIdentity(issuer, location, catalogs, day, 'SIMPLE'),
        ...amounts(issuer, location, ['valor_nominal', 'numero_acciones']), ...people('vendedores', 'datos_vendedor', 'numero_acciones_vendidas'), ...people('compradores', 'datos_comprador', 'numero_acciones_compradas')]);
    });
    const payments = rows(f.liquidaciones, `${context}.liquidaciones`).map((payment, i) => {
      const item = `${context}.liquidaciones[${i + 1}]`;
      assertCatalog(catalogs, 'forma_pago_acciones', payment.forma_pago, item);
      if (['1', '2'].includes(String(payment.forma_pago)) && !hasValue(payment.instrumento_monetario)) incorrect(`${item}.instrumento_monetario`, 'Captura el instrumento para pagos de contado o en parcialidades.');
      return wrap('datos_liquidacion', [...leaf(payment, 'fecha_pago', item, true, true),
        ...(hasValue(payment.instrumento_monetario) ? code(payment, 'instrumento_monetario', catalogs, item) : []), ...code(payment, 'moneda', catalogs, item), ...amounts(payment, item, ['monto_operacion'])]);
    });
    return wrap(context, [...code(f, 'tipo_operacion', catalogs, context, 'tipo_operacion_acciones'), ...firms, ...payments]);
  },
  FIDEICOMISO(data, catalogs, day) {
    const context = 'constitucion_modificacion_fideicomiso';
    const f = record(data[context], context);
    trustIdentity(f, context);
    const movement = token(f.tipo_movimiento, `${context}.tipo_movimiento`);
    if (String(f.tipo_fideicomiso) === '4' && !hasValue(f.descripcion)) incorrect(`${context}.descripcion`, 'Describe el otro tipo de fideicomiso.');
    const settlors = rows(f.fideicomitentes, `${context}.fideicomitentes`).map((item, i) => {
      const location = `${context}.fideicomitentes[${i + 1}]`;
      const assets = optionalRows(item.patrimonios, `${location}.patrimonios`);
      if (['1', '2', '3'].includes(movement) && !assets.length) incorrect(`${location}.patrimonios`, 'Captura el patrimonio del movimiento.');
      const details = assets.map((asset, index) => {
        const ctx = `${location}.patrimonios[${index + 1}]`;
        let detail;
        if (asset.tipo === 'MONETARIO') detail = wrap('patrimonio_monetario', [...code(asset, 'moneda', catalogs, ctx), ...amounts(asset, ctx, ['monto_operacion'])]);
        else if (asset.tipo === 'INMUEBLE') detail = wrap('patrimonio_inmueble', [...code(asset, 'tipo_inmueble', catalogs, ctx), ...code(asset, 'codigo_postal', catalogs, ctx), ...leaf(asset, 'folio_real', ctx), ...amounts(asset, ctx, ['importe_garantia'])]);
        else if (asset.tipo === 'OTRO') detail = wrap('patrimonio_otro_bien', [...leaf(asset, 'descripcion', ctx), ...amounts(asset, ctx, ['valor_bien'])]);
        else return incorrect(`${ctx}.tipo`, 'Selecciona un solo tipo de patrimonio.');
        return wrap('datos_tipo_patrimonio', [detail]);
      });
      return wrap('datos_fideicomitente', [...code(item, 'tipo_movimiento_fideicomitente', catalogs, location, 'tipo_movimiento_participante'),
        partyFep(item, location, catalogs, day, 'COMPLETE'), ...details]);
    });
    const officialBeneficiaries = optionalRows(f.beneficiarios, `${context}.beneficiarios`);
    if (movement !== '6' && !officialBeneficiaries.length) incorrect(`${context}.beneficiarios`, 'Indica si los fideicomisarios están determinados.');
    const beneficiaries = officialBeneficiaries.map((group, i) => {
      const location = `${context}.beneficiarios[${i + 1}]`;
      const known = yesNo(group.datos_fideicomisarios_determinados, location) === 'SI';
      const entries = optionalRows(group.personas, `${location}.personas`);
      if (known !== Boolean(entries.length)) incorrect(`${location}.personas`, 'Captura las personas sólo cuando estén determinadas.');
      return wrap('datos_fideicomisarios', [...leaf(group, 'datos_fideicomisarios_determinados', location), ...entries.map((person, j) => {
        const ctx = `${location}.personas[${j + 1}]`;
        const identity = partyFep(person, ctx, catalogs, day, 'COMPLETE').content as XmlField[];
        return wrap('tipo_persona', [...code(person, 'tipo_movimiento_fideicomisario', catalogs, ctx, 'tipo_movimiento_participante'), ...identity]);
      })]);
    });
    if (movement !== '4' && !hasValue(f.comite)) incorrect(`${context}.comite`, 'Indica el estado del comité técnico.');
    const committee = hasValue(f.comite) ? record(f.comite, `${context}.comite`) : null;
    if (committee) for (const key of ['comite_tecnico', 'modificacion_comite_tecnico']) yesNo(committee[key], `${context}.comite.${key}`);
    return wrap(context, [...code(f, 'tipo_movimiento', catalogs, context), ...code(f, 'tipo_fideicomiso', catalogs, context), ...leaf(f, 'descripcion', context, false),
      ...leaf(f, 'rfc', context, false), ...leaf(f, 'identificador_fideicomiso', context, false), ...leaf(f, 'denominacion_razon', context), ...amounts(f, context, ['monto_patrimonio']),
      ...settlors, ...beneficiaries, ...(committee ? [wrap('datos_miembro_comite_tecnico', parts(committee, `${context}.comite`, ['comite_tecnico', 'modificacion_comite_tecnico']))] : [])]);
  },
  CESION_DERECHOS(data, catalogs, day) {
    const context = 'cesion_derechos_fideicomitente_fideicomisario';
    const f = record(data[context], context);
    trustIdentity(f, context);
    return wrap(context, [...leaf(f, 'identificador_fideicomiso', context, false), ...leaf(f, 'rfc', context, false), ...leaf(f, 'denominacion_razon', context),
      ...code(f, 'tipo_cesion', catalogs, context), ...['cedente', 'cesionario'].map(key => {
        const location = `${context}.${key}`;
        return wrap(`datos_${key}`, [partyFep(record(f[key], location), location, catalogs, day, 'COMPLETE')]);
      }), wrap('datos_cesion', amounts(f, context, ['monto_cesion']))]);
  },
  MUTUO_CREDITO(data, catalogs, day) {
    const context = 'contrato_mutuo_credito';
    const f = record(data[context], context);
    const people = (key: string, tag: string) => rows(f[key], `${context}.${key}`).map((item, i) => wrap(tag, [partyFep(item, `${context}.${key}[${i + 1}]`, catalogs, day, 'COMPLETE')]));
    const guarantee = optionalRows(f.garantias, `${context}.garantias`);
    if ((String(f.tipo_otorgamiento) === '2') !== Boolean(guarantee.length)) incorrect(`${context}.garantias`, 'Captura la garantía sólo si el otorgamiento es con garantía.');
    const guarantees = guarantee.map((item, i) => {
      const location = `${context}.garantias[${i + 1}]`;
      const kind = String(item.tipo_garantia);
      const assetRequired = ['2', '99'].includes(kind);
      if (kind === '1' || hasValue(item.bien) !== assetRequired) incorrect(`${location}.bien`, 'Captura un bien únicamente para garantía inmueble u otra garantía.');
      const asset = assetRequired ? record(item.bien, `${location}.bien`) : null;
      const thirdParty = flag(item.garante_distinto, `${location}.garante_distinto`);
      if (thirdParty !== hasValue(item.garante)) incorrect(`${location}.garante`, 'Indica al garante únicamente si es distinto de la persona objeto del aviso.');
      return wrap('datos_garantia', [...code(item, 'tipo_garantia', catalogs, location),
        ...(asset ? [wrap('datos_bien_mutuo', [kind === '2' ? wrap('datos_inmueble', [...code(asset, 'tipo_inmueble', catalogs, location),
          ...amounts(asset, location, ['valor_referencia']), ...code(asset, 'codigo_postal', catalogs, location), ...leaf(asset, 'folio_real', location)]) :
          wrap('datos_otro', leaf(asset, 'descripcion_garantia', location))])] : []),
        ...(thirdParty ? [partyFep(record(item.garante, `${location}.garante`), `${location}.garante`, catalogs, day, 'GUARANTOR')] : [])]);
    });
    const installments = rows(f.liquidaciones, `${context}.liquidaciones`).map((item, i) => {
      const location = `${context}.liquidaciones[${i + 1}]`;
      return wrap('datos_liquidacion', [...code(item, 'moneda', catalogs, location), ...amounts(item, location, ['monto_operacion'])]);
    });
    return wrap(context, [...code(f, 'tipo_otorgamiento', catalogs, context), ...people('acreedores', 'datos_acreedor'), ...people('deudores', 'datos_deudor'), ...guarantees, ...installments]);
  },
  AVALUO(data, catalogs, day) {
    const context = 'avaluo';
    const f = record(data[context], context);
    // Eligibility is not inferred from the layout. The jurisdiction/role must
    // have been configured and reviewed in the obligation definition.
    if (f.calidad_fedatario !== 'CORREDOR_PUBLICO') incorrect(`${context}.calidad_fedatario`, 'Esta variante requiere el carácter confirmado de corredor público.');
    if (String(f.tipo_bien) === '99' && !hasValue(f.descripcion)) incorrect(`${context}.descripcion`, 'Describe el otro bien valuado.');
    const ownerIsRequester = yesNo(f.propietario_solicita, `${context}.propietario_solicita`) === 'SI';
    if (ownerIsRequester === hasValue(f.propietario)) incorrect(`${context}.propietario`, 'Captura al propietario por separado únicamente si no solicitó el avalúo.');
    return wrap(context, [...code(f, 'tipo_bien', catalogs, context), ...leaf(f, 'descripcion', context, false), ...amounts(f, context, ['valor_avaluo']),
      wrap('datos_propietario', [...leaf(f, 'propietario_solicita', context), ...(!ownerIsRequester ? [partyFep(record(f.propietario, `${context}.propietario`), `${context}.propietario`, catalogs, day, 'SIMPLE')] : [])])]);
  },
} satisfies Record<string, FepActivityBuilder>;

const remainingFepSources = {
  FUSION: ['b2e70a5d949bd04aee0496e408c409bb730a20b50cc0e5a9b76d57c6dcd3f4c2', '69783984feef86706d40f4af01e01f9d3b3001f2f4c6a42ad20ca6a37de8424d'],
  ESCISION: ['a16398f09a2f80db5cc55bb1931cbc741279cf78bc09434f109d230f33380a99', '5e9ff1b13b0ef045fcbc12bb734733386dfc2f4f5bb22c1350b5c00c558203d7'],
  COMPRAVENTA_ACCIONES: ['0423e6187fd974ef6d44951ffcb2dd857ab6d2aefe56e9f27034a262f967b048', 'debcb2d5e8ace5a3cb8363c6a98c565f03793139670a5f37b3b5c4fdf6c25399'],
  FIDEICOMISO: ['bf6146b243a2ed2a4de5b967c2dea69bdcc8c6ea993ecae0270489196f659b0e', '8be652294c7850bf10d72b68c24b4b7e01d131786c102b1305d068e4b6b7bc74'],
  CESION_DERECHOS: ['05fa36d81e777b08472bf9403c916dd4936e94b64801c87182679935d219061e', '74a768c2b5a7c6580bdd473cf5cfb2b957167b30efabaf156891b5b877239b90'],
  MUTUO_CREDITO: ['f48e94fe46190ea3295f9876ce72d1a7e0cc72c42e5c4d064f045204306862cf', '2684ff3207981c6e2a0c009560e26be091f57f1343700546d833bec55ee1c56e'],
  AVALUO: ['0e91c9d1638e88db584c7f9a83b6ec4ee413f91e4af6b742f2311934790bf1fc', '9b9aa24174c2ff6103b3d44f24f8e634d4546a043b28bbf55cdf66af5bb1ca6a'],
} as const;
export type PldFepFamily = keyof typeof remainingFepBuilders;
export const PLD_FEP_ADDITIONAL = (Object.keys(remainingFepSources) as PldFepFamily[]).map((family) => ({
  ...PLD_FEP_PODER, family, layout: `PLD_FEP_${family}`,
  instructivoSha: PLD_FEP_CONSTITUCION.instructivoSha, sampleSha: remainingFepSources[family][0], templateSha: remainingFepSources[family][1],
}));
export function generatePldFepFamily(family: PldFepFamily, values: Record<string, unknown>, catalogs: unknown, now = new Date()) {
  return generatePldFep(values, catalogs, now, `PLD-FEP-${family.toLowerCase().replace(/_/g, '-')}.xml`, remainingFepBuilders[family]);
}
