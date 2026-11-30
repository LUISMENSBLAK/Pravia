import { ComplianceH6Error } from './complianceH6';
import { DECLARANOT_CESACION, dateParts, invalid, satDate, textValue } from './declaranotCesacion';
import { hasValidIdentifierStructure } from './mexicanIdentity';

export const DECLARANOT_ACQUISITION = { ...DECLARANOT_CESACION, layout: 'DECLARANOT_25_ADQUISICION',
  guideSha: '3933c64b9e55bbe303d90eb0c08db778ae4338ca1b4e924280cf2cc39b1087cd' } as const;
const section = 'Adquisición de bienes';
const partyTags = ['910002-DatosAdquirientes-grid', '910003-DatosEnajenantes-grid'] as const;
export const DECLARANOT_PROPERTY_PARTY_FIELDS = ['tipo_socio', 'rfc', 'nombre', 'apellido_paterno', 'apellido_materno', 'curp', 'razon_social', 'nacionalidad', 'fecha_nacimiento', 'documento_oficial', 'folio'] as const;
const partyFields = DECLARANOT_PROPERTY_PARTY_FIELDS;
const rfc = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/u;
const generic = /^(XAXX010101|EXTF900101|EXT990101)(\d{3})$/;
const monetary = /^(?:0|[1-9]\d{0,14})(?:\.\d{1,2})?$/;
const integer = /^(?:0|[1-9]\d{0,14})$/;
const percentage = /^(?:0|[1-9]\d{0,2})(?:\.\d{1,4})?$/;
const numeric = (value: string, field: string, pattern = monetary) => {
  if (!pattern.test(value)) invalid(field, section, 'Usa un importe confirmado, sin separadores de miles.');
};
export function catalog(catalogs: Record<string, unknown>, key: string, value: string, validationSection = section) {
  const allowed = catalogs[key];
  if (!Array.isArray(allowed) || !allowed.length) throw new ComplianceH6Error('H6_DECLARANOT_CATALOG_NOT_CONFIGURED', `Falta el catálogo DeclaraNOT verificado de ${key}.`, 409, { field: key });
  if (!allowed.includes(value)) invalid(key, validationSection, 'La clave no pertenece al catálogo DeclaraNOT de la revisión.');
}
function present(field: string, value: string) { if (!value.trim()) invalid(field, section, 'Completa el dato confirmado del expediente.'); }
export function normalRfc(value: string) { return rfc.test(value) && !generic.test(value) && !/^(?:XAXX|XEXX)/.test(value); }

export function validateDeclaranotAcquisition(bytes: Buffer, catalogInput: unknown) {
  if (!bytes.length || bytes.length > 256 * 1024) invalid('archivo', section, 'Tamaño de TXT fuera del límite local.');
  let wire: string;
  try { wire = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return invalid('archivo', section, 'Se requiere UTF-8.'); }
  const rows = wire.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  let cursor = 0;
  const columns = (tag: string, count: number) => {
    const row = rows[cursor++];
    const prefix = `${tag}:`;
    if (!row?.startsWith(prefix)) invalid('archivo', section, `Falta el registro ${tag} o está fuera de orden.`);
    const result = row.slice(prefix.length).split('|');
    if (result.length !== count) invalid('archivo', section, `Las columnas de ${tag} no corresponden al diseño SAT.`);
    return result.map(value => textValue(value, tag, section, false));
  };
  const repeated = (tag: string, count: number, min: number) => {
    const result: string[][] = [];
    while (rows[cursor]?.startsWith(`${tag}:`) && result.length < 100) result.push(columns(tag, count));
    if (result.length < min) invalid(tag, section, 'El registro iterativo obligatorio no está presente.');
    return result;
  };
  const catalogs = catalogInput && typeof catalogInput === 'object' ? catalogInput as Record<string, unknown> : {};
  const [year, normal, period, code, operation] = columns('Configuracion', 5);
  const reference = dateParts(operation);
  if (!reference || reference.year !== year || +year < 2009 || normal !== '001' || period !== '035' || code !== '25') invalid('configuracion', section, 'Selecciona ejercicio y fecha de firma de una adquisición normal 001.');
  const [deed, signed, kind, appraisal, amount, otherKind] = columns('910001-DatosOperacion', 6);
  present('numero_escritura', deed);
  if (signed !== operation) invalid('fecha_escritura', section, 'La fecha de operación debe coincidir con la firma de la escritura.');
  catalog(catalogs, 'tipo_inmueble', kind); numeric(appraisal, 'valor_avaluo'); numeric(amount, 'monto_operacion');
  if ((kind === '9') !== Boolean(otherKind.trim())) invalid('otro_tipo_inmueble', section, 'Especifica otro inmueble sólo cuando el tipo es 9.');

  for (const tag of partyTags) validateDeclaranotPropertyParties(repeated(tag, 11, 1), catalogs, tag, section, true);
  for (const [income, isr, paidFolio, paidDate] of repeated('910004-DatosPago-grid', 4, 1)) {
    numeric(income, 'ingreso_acumulable'); numeric(isr, 'isr_federacion');
    if ((+isr > 0 || paidFolio || paidDate) && (!paidFolio.trim() || !dateParts(paidDate))) invalid('declaracion_pago', section, 'Si hubo ISR, captura el número y la fecha reales de su declaración de pago.');
  }
  const [joint] = columns('910005-IngresoCopropiedadOSucesion', 1);
  const [represented] = columns('910011-PreguntaExisteRepresentanteLegal', 1);
  for (const value of [joint, represented]) { catalog(catalogs, 'pregunta_binaria', value); if (value !== '1' && value !== '2') invalid('copropiedad', section, 'La clave binaria no está cubierta por esta variante.'); }
  const [representative] = columns('910006-RepresentanteLegal', 1);
  if (represented === '1' ? !normalRfc(representative) : Boolean(representative)) invalid('rfc_representante', section, 'Registra el RFC confirmado sólo cuando hay representante.');
  const members = repeated('910007-DatosCopropiedad-grid', 6, joint === '1' ? 1 : 0);
  const [total] = columns('910009-TotalPorcentajeCopropiedad', 1);
  const memberRfcs = new Set<string>();
  let share = 0;
  for (const [member, percent, paid, assessed, income, isr] of members) {
    if (!normalRfc(member) || memberRfcs.has(member)) invalid('rfc_integrante', section, 'Cada integrante requiere un RFC confirmado y distinto.');
    memberRfcs.add(member);
    if (!percentage.test(percent) || +percent <= 0 || +percent > 100) invalid('porcentaje', section, 'El porciento debe ser mayor a cero y hasta 100, con máximo cuatro decimales.');
    share += Math.round(+percent * 10_000);
    for (const val of [paid, assessed, income, isr]) numeric(val, 'importes_copropiedad', integer);
  }
  if (joint === '1' ? (share !== 1_000_000 || (total && (!percentage.test(total) || +total !== 100))) : (members.length > 0 || total)) invalid('copropiedad', section, 'Desglosa exactamente 100% en copropiedad o deja vacíos sus registros cuando no aplica.');
  if (cursor !== rows.length) invalid('archivo', section, 'El TXT contiene registros fuera de esta informativa.');
}

export function validateDeclaranotPropertyParties(rows: string[][], catalogs: Record<string, unknown>, tag: string, section: string, requireMoralName: boolean) {
  const seen = new Map<string, number>();
  for (const [type, identifier, name, firstLast, last, curp, company, nationality, birth, document, folio] of rows) {
      catalog(catalogs, 'tipo_socio', type, section);
      const gen = generic.exec(identifier);
      if (gen) {
        const previous = seen.get(gen[1]);
        if (previous !== undefined && +gen[2] !== previous + 1) invalid('rfc', section, 'Las homoclaves genéricas por tipo y sección deben ser consecutivas.');
        seen.set(gen[1], +gen[2]);
      }
      if (curp && !hasValidIdentifierStructure('curp', curp)) invalid('curp', section, 'Revisa la estructura de la CURP.');
      if (birth && !dateParts(birth)) invalid('fecha_nacimiento', section, 'La fecha de nacimiento no es válida.');
      if (type === '1') {
        if ((gen?.[1] !== 'XAXX010101' && !normalRfc(identifier)) || nationality || document || folio) invalid(tag, section, 'Identifica al participante nacional con RFC confirmado o genérico nacional explícito.');
        if (gen) {
          if (!name.trim() || !firstLast.trim() || (!curp && !birth) || company) invalid(tag, section, 'El RFC genérico nacional requiere nombre, primer apellido y CURP o fecha de nacimiento.');
        } else if (identifier.length === 12 ? (requireMoralName && !company.trim()) || [name, firstLast, last, curp, birth].some(Boolean) : Boolean(company)) {
          invalid(tag, section, 'Revisa los datos de persona física o moral del participante.');
        }
      } else if (type === '2' && gen && gen[1] !== 'XAXX010101') {
        catalog(catalogs, 'nacionalidad', nationality, section);
        if (gen[1] === 'EXTF900101' ? !name.trim() || !firstLast.trim() || !birth || !document.trim() || !folio.trim() || Boolean(company)
          : !company.trim() || [name, firstLast, last, curp, birth, document, folio].some(Boolean)) invalid(tag, section, 'Completa los datos de la persona extranjera según su tipo.');
      } else invalid(tag, section, 'El tipo de participante o su RFC extranjero no corresponde a esta variante.');
  }
}

export function generateDeclaranotAcquisition(input: Record<string, unknown>, catalogs: unknown) {
  if (input.tipo_declaracion && input.tipo_declaracion !== '001') invalid('tipo_declaracion', section, 'Sólo se admite la variante normal 001.');
  const list = (key: string, tag: string, keys: readonly string[], min = 1) => {
    const value = input[key] ?? [];
    if (!Array.isArray(value) || value.length < min || value.length > 100) invalid(key, section, 'Comprueba el número de registros del expediente.');
    return value.map((row, i) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) invalid(`${key}[${i}]`, section, 'Completa los datos de esta fila.');
      return serialize(tag, keys, row);
    });
  };
  function serialize(tag: string, keys: readonly string[], row = input) {
    return `${tag}:${keys.map(key => {
      const value = row[key];
      if (value && key.startsWith('fecha_')) return satDate(value, key, section);
      if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      return textValue(value, key, section, false);
    }).join('|')}`;
  }
  const bytes = Buffer.from([`Configuracion:${String(input.ejercicio ?? '')}|001|035|25|${satDate(input.fecha_operacion, 'fecha_operacion', section)}`,
    serialize('910001-DatosOperacion', ['numero_escritura', 'fecha_escritura', 'tipo_inmueble', 'valor_avaluo', 'monto_operacion', 'otro_tipo_inmueble']),
    ...list('adquirentes', partyTags[0], partyFields), ...list('enajenantes', partyTags[1], partyFields),
    ...list('pagos', '910004-DatosPago-grid', ['ingreso_acumulable', 'isr_federacion', 'numero_declaracion_pago', 'fecha_declaracion_pago']),
    serialize('910005-IngresoCopropiedadOSucesion', ['copropiedad']), serialize('910011-PreguntaExisteRepresentanteLegal', ['representado']),
    serialize('910006-RepresentanteLegal', ['rfc_representante']),
    ...list('integrantes', '910007-DatosCopropiedad-grid', ['rfc', 'porcentaje', 'monto_operacion', 'valor_avaluo', 'ingreso_acumulable', 'isr_federacion'], 0),
    // The SAT example leaves its calculated total blank on the wire. The local validation still requires the detail to add up to 100%.
    '910009-TotalPorcentajeCopropiedad:', ''].join('\r\n'));
  validateDeclaranotAcquisition(bytes, catalogs);
  return { bytes, mimeType: 'text/plain; charset=utf-8', fileName: 'DeclaraNOT-25-adquisicion.txt' };
}
