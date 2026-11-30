import { DECLARANOT_CESACION, dateParts, invalid, satDate, textValue } from './declaranotCesacion';
import { catalog, normalRfc, DECLARANOT_PROPERTY_PARTY_FIELDS, validateDeclaranotPropertyParties } from './declaranotAcquisition';

export const DECLARANOT_SALE = { ...DECLARANOT_CESACION, layout: 'DECLARANOT_24_ENAJENACION',
  guideSha: '96325759eea7bb277587f337bf67d08f3c9c68b4776df11f8166afc78ceb1961' } as const;
const section = 'Enajenación de bienes';
const sale = '900001-DatosOperacion', transfer = '900002-DatosPago-grid', seller = '900003-DatosEnajenante-grid', information = '900004-DatosInformativos';
const buyer = '900005-DatosAdquiriente-grid', fiscal = '900006-DatosPago-grid', member = '900007-DatosCopropiedad-grid', representative = '900009-RepresentanteLegal';
const joint = '900010-IngresoCopropiedadOSucesion', total = '900011-TotalPorcentajeCopropiedad', hasRepresentative = '900013-PreguntaExisteRepresentanteLegal';
const int = /^(?:0|[1-9]\d{0,14})$/;
const decimal = /^(?:0|[1-9]\d{0,14})(?:\.\d{1,2})?$/;
const percent = /^(?:0|[1-9]\d{0,2})(?:\.\d{1,4})?$/;
const digits = (value: string, field: string, pattern = int) => { if (!pattern.test(value)) invalid(field, section, 'El importe no corresponde al formato declarado.'); };

export function validateDeclaranotSale(bytes: Buffer, catalogInput: unknown) {
  if (!bytes.length || bytes.length > 256 * 1024) invalid('archivo', section, 'Tamaño de TXT fuera del límite local.');
  let wire: string;
  try { wire = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return invalid('archivo', section, 'Se requiere UTF-8.'); }
  const rows = wire.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  let cursor = 0;
  const read = (tag: string, count: number) => {
    const row = rows[cursor++];
    if (!row?.startsWith(`${tag}:`)) invalid('archivo', section, `Falta el registro ${tag} o está fuera de orden.`);
    const data = row.slice(tag.length + 1).split('|');
    if (data.length !== count) invalid('archivo', section, `El registro ${tag} tiene columnas incorrectas.`);
    return data.map(value => textValue(value, tag, section, false));
  };
  const repeated = (tag: string, count: number, min = 1) => {
    const result: string[][] = [];
    while (rows[cursor]?.startsWith(`${tag}:`) && result.length < 100) result.push(read(tag, count));
    if (result.length < min) invalid(tag, section, 'Completa el registro obligatorio.');
    return result;
  };
  const catalogs = catalogInput && typeof catalogInput === 'object' ? catalogInput as Record<string, unknown> : {};
  const binary = (value: string) => {
    catalog(catalogs, 'pregunta_binaria', value, section);
    if (!['1', '2'].includes(value)) invalid('pregunta_binaria', section, 'Clave binaria no disponible.');
    return value === '1';
  };
  const [year, normal, period, code, date] = read('Configuracion', 5);
  if (dateParts(date)?.year !== year || +year < 2025 || normal !== '001' || period !== '035' || code !== '24') invalid('configuracion', section, 'Este diseño normal 001 aplica desde 2025; verifícalo contra la escritura.');
  const [deed, signed, property, other, appraisal] = read(sale, 5);
  if (!deed.trim() || signed !== date) invalid('escritura', section, 'Captura la escritura y la fecha de firma confirmada.');
  catalog(catalogs, 'tipo_inmueble', property, section); digits(appraisal, 'valor_avaluo', decimal);
  if ((property === '9') !== Boolean(other.trim())) invalid('otro_tipo_inmueble', section, 'Especifica otro inmueble sólo cuando el tipo es 9.');
  for (const [amount, kind, bank, account, otherKind] of repeated(transfer, 5)) {
    digits(amount, 'monto_operacion', decimal); catalog(catalogs, 'tipo_pago', kind, section);
    if (['2', '3'].includes(kind)) {
      catalog(catalogs, 'institucion_financiera', bank, section);
      if (!/^\d{1,35}$/.test(account)) invalid('numero_cuenta', section, 'Captura el número de cuenta confirmado para cheque o transferencia.');
    } else if (bank || account) invalid('institucion_financiera', section, 'No incluyas datos bancarios en este tipo de pago.');
    if ((kind === '9') !== Boolean(otherKind.trim())) invalid('otro_tipo_pago', section, 'Especifica otro pago sólo cuando el tipo es 9.');
  }
  validateDeclaranotPropertyParties(repeated(seller, 11), catalogs, seller, section, false);
  const [previousExemption, transaction, withheld] = read(information, 3);
  if (binary(previousExemption)) { digits(transaction, 'monto_operacion_exenta', decimal); digits(withheld, 'impuesto_retenido', decimal); }
  else if (transaction || withheld) invalid('datos_informativos', section, 'Deja vacíos los importes si no aplica el antecedente indicado.');
  validateDeclaranotPropertyParties(repeated(buyer, 11), catalogs, buyer, section, false);
  const proof = (amount: string, reference: string, date: string) => {
    if ((+amount > 0 || reference || date) && (!reference.trim() || !dateParts(date))) invalid('pago_isr', section, 'Indica el número y la fecha confirmados del pago.');
  };
  for (const values of repeated(fiscal, 15)) {
    const [income, exempt, special, deductions, gain, years, taxable, nonTaxable, federal, federalRef, federalDate, state, stateRef, stateDate, paid] = values;
    for (const required of [income, exempt, deductions, years]) digits(required, 'detalle_fiscal');
    if (special) digits(special, 'ingreso_exento_especial');
    const gainValue = +income - +exempt - +special - +deductions;
    for (const value of [taxable, nonTaxable, federal, state]) if (gainValue > 0 || value) digits(value, 'desglose_ganancia');
    if ((gain && (!/^-?\d{1,16}$/.test(gain) || +gain !== gainValue)) || (paid && (!int.test(paid) || +paid !== +federal + +state))) invalid('campos_calculados', section, 'Los importes calculados no coinciden con el desglose.');
    proof(federal, federalRef, federalDate); proof(state, stateRef, stateDate);
  }
  const hasJointOwners = binary(read(joint, 1)[0]), hasRep = binary(read(hasRepresentative, 1)[0]);
  const [rep] = read(representative, 1);
  if (hasRep ? !normalRfc(rep) : Boolean(rep)) invalid('representante', section, 'Registra su RFC sólo si hay representante.');
  let share = 0;
  const seen = new Set<string>();
  const members = repeated(member, 9, hasJointOwners ? 1 : 0);
  for (const [rfc, ratio, income, deductions, gain, taxable, nonTaxable, federal, state] of members) {
    if (rfc && (!normalRfc(rfc) || seen.has(rfc))) invalid('integrante', section, 'Los RFC de integrantes no pueden repetirse.');
    if (rfc) seen.add(rfc);
    if (!percent.test(ratio) || +ratio <= 0 || +ratio > 100) invalid('porcentaje', section, 'Captura una participación entre 0 y 100, con hasta cuatro decimales.');
    share += Math.round(+ratio * 10_000);
    digits(income, 'ingreso_integrante'); digits(deductions, 'deducciones_integrante');
    const difference = +income - +deductions;
    if (gain && (!/^-?\d{1,16}$/.test(gain) || +gain !== difference)) invalid('ganancia_integrante', section, 'La ganancia no coincide con los datos del integrante.');
    for (const value of [taxable, nonTaxable, federal, state]) if (difference > 0 || value) digits(value, 'desglose_integrante');
  }
  const [totalPct] = read(total, 1);
  if (hasJointOwners ? share !== 1_000_000 || Boolean(totalPct && (!percent.test(totalPct) || +totalPct !== 100)) : Boolean(members.length || totalPct)) invalid('copropiedad', section, 'Desglosa 100% sólo si hay copropiedad.');
  if (cursor !== rows.length) invalid('archivo', section, 'El TXT contiene registros fuera de esta informativa.');
}

export function generateDeclaranotSale(values: Record<string, unknown>, catalogs: unknown) {
  if (values.tipo_declaracion && values.tipo_declaracion !== '001') invalid('tipo_declaracion', section, 'Sólo se admite la informativa normal 001.');
  const write = (tag: string, cols: readonly string[], input = values) => `${tag}:${cols.map(key => {
    const value = input[key];
    if (key === '-') return '';
    if (value && key.startsWith('fecha_')) return satDate(value, key, section);
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return textValue(value, key, section, false);
  }).join('|')}`;
  const list = (field: string, tag: string, cols: readonly string[]) => {
    const input = values[field] ?? [];
    if (!Array.isArray(input) || input.length > 100) invalid(field, section, 'Comprueba los registros del expediente.');
    return input.map((row, i) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) invalid(`${field}[${i}]`, section, 'Completa los datos de esta fila.');
      return write(tag, cols, row);
    });
  };
  const bytes = Buffer.from([`Configuracion:${String(values.ejercicio ?? '')}|001|035|24|${satDate(values.fecha_operacion, 'fecha_operacion', section)}`,
    write(sale, ['numero_escritura', 'fecha_escritura', 'tipo_inmueble', 'otro_tipo_inmueble', 'valor_avaluo']),
    ...list('pagos_operacion', transfer, ['monto_operacion', 'tipo_pago', 'institucion_financiera', 'numero_cuenta', 'otro_tipo_pago']),
    ...list('enajenantes', seller, DECLARANOT_PROPERTY_PARTY_FIELDS), write(information, ['exencion_previa', 'monto_operacion_exenta', 'impuesto_retenido']),
    ...list('adquirentes', buyer, DECLARANOT_PROPERTY_PARTY_FIELDS),
    ...list('pagos_isr', fiscal, ['ingresos_enajenacion', 'ingresos_exentos', 'ingresos_exentos_especiales', 'deducciones', '-', 'anos_transcurridos', 'ganancia_acumulable', 'ganancia_no_acumulable', 'isr_federacion', 'numero_operacion_federacion', 'fecha_pago_federacion', 'isr_entidad', 'numero_operacion_entidad', 'fecha_pago_entidad', '-']),
    write(joint, ['copropiedad']), write(hasRepresentative, ['representado']), write(representative, ['rfc_representante']),
    ...list('integrantes', member, ['rfc', 'porcentaje', 'ingreso', 'deducciones', '-', 'ganancia_acumulable', 'ganancia_no_acumulable', 'isr_federacion', 'isr_entidad']),
    `${total}:`, ''].join('\r\n'));
  validateDeclaranotSale(bytes, catalogs);
  return { bytes, mimeType: 'text/plain; charset=utf-8', fileName: 'DeclaraNOT-24-enajenacion.txt' };
}
