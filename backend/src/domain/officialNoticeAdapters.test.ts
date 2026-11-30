import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateDeclaranotCesacion, validateDeclaranotCesacion } from './declaranotCesacion';
import { generatePldFepConstitucion, generatePldFepModificacionPatrimonial, generatePldFepPoder, validatePldFepXml } from './pldFepPoder';

const omission = { ejercicio: '2026', fecha_operacion: '2026-11-30', fecha_escritura: '29/10/2026',
  numero_escritura: 'QA013', rfc_persona_moral: 'QAS201015QA1', razon_social: 'COMPAÑÍA SINTÉTICA QA' };

const values = {
  mes_reportado: '202611', clave_sujeto_obligado: 'QAXA851212QL1', referencia_aviso: 'QA001', prioridad: 1, tipo_alerta: 521,
  instrumento_publico: '123456', fecha_operacion: '2026-11-15',
  solicitantes: [{ nombre: 'NOMBRE', apellido_paterno: 'PRIMERO', apellido_materno: 'SEGUNDO', fecha_nacimiento: '19850101' }],
  poderdantes: [{ tipo_persona: 'MORAL', denominacion_razon: 'SOCIEDAD QA', fecha_constitucion: '2010-03-05', pais_nacionalidad: 'MX', giro_mercantil: '5313110' }],
  apoderados: [
    { tipo_poder: '2', tipo_persona: 'FISICA', nombre: 'PERSONA', apellido_paterno: 'PRIMERA', apellido_materno: 'SEGUNDA', fecha_nacimiento: '19910512', pais_nacionalidad: 'MX' },
    { tipo_poder: '1', tipo_persona: 'MORAL', denominacion_razon: 'SOCIEDAD B', fecha_constitucion: '2002-05-06', pais_nacionalidad: 'MX' },
  ],
};
const catalogs = { tipo_alerta: ['100', '521', '9999'], clave_otra_alerta: '9999', pais_nacionalidad: ['MX'], tipo_poder: ['1', '2'], giro_mercantil: ['5313110'] };
const asOf = new Date('2026-11-30T18:00:00Z');

describe('DeclaraNOT (manual de carga masiva, omisión por cesación)', () => {
  it('reproduce etiquetas, orden, columnas vacías y UTF-8 sin inventar datos', () => {
    const { bytes, fileName } = generateDeclaranotCesacion(omission);
    expect(fileName).toMatch(/\.txt$/);
    expect(bytes.toString('utf8')).toBe(
      'Configuracion:2026|001|035|26|30/11/2026\r\n880001-Datos Operacion:QA013|29/10/2026|C\r\n'
      + '880002-DatosPM:QAS201015QA1|COMPAÑÍA SINTÉTICA QA\r\n880004-DetalleSociedades-grid:|\r\n'
      + '880004-DetalleSociedades-grid:|\r\n880003-DatosFusion:||||||\r\n',
    );
    expect(generateDeclaranotCesacion(omission).bytes).toEqual(bytes);
  });
  it.each([{ fecha_escritura: '30/02/2026' }, { numero_escritura: 'A|B' }, { rfc_persona_moral: '' },
    { tipo_declaracion: '002' }, { tipo_operacion: 'F' }])('bloquea entrada inválida %j', (patch) => {
    expect(() => generateDeclaranotCesacion({ ...omission, ...patch })).toThrow(expect.objectContaining({ code: 'H6_DECLARANOT_INVALID' }));
  });
  it('el validador de bytes rechaza un registro perdido, otro tipo de informativa y bytes no UTF-8', () => {
    const file = generateDeclaranotCesacion(omission).bytes.toString();
    for (const bad of [Buffer.from(file.replace('|035|26|', '|035|28|')), Buffer.from(file.replace('880004-DetalleSociedades-grid:|\r\n', '')), Buffer.from([0xff])]) {
      expect(() => validateDeclaranotCesacion(bad)).toThrow();
    }
  });
});

describe('PLD, poderes irrevocables, XSD FEP publicado hasta mayo de 2027', () => {
  it('genera XML determinista conforme al XSD preservado y conserva las dos repeticiones', async () => {
    const { bytes, fileName } = await generatePldFepPoder(values, catalogs, asOf);
    const xml = bytes.toString();
    expect(fileName).toMatch(/\.xml$/);
    expect(xml).toContain('<otorgamiento_poder>');
    expect(xml.match(/<datos_apoderado>/g)).toHaveLength(2);
    expect((await generatePldFepPoder(values, catalogs, asOf)).bytes).toEqual(bytes);
    await expect(validatePldFepXml(Buffer.from(xml.replace('<tipo_poder>2</tipo_poder>', '<tipo_poder>22</tipo_poder>'))))
      .rejects.toMatchObject({ code: 'H6_PLD_XSD_INVALID' });
  });
  it('rechaza DTD y codificación diferente antes de invocar el validador', async () => {
    await expect(validatePldFepXml(Buffer.from('<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE archivo><archivo/>')))
      .rejects.toMatchObject({ code: 'H6_PLD_XML_UNSAFE' });
    await expect(validatePldFepXml(Buffer.from('<?xml version="1.0" encoding="UTF-16"?><archivo/>')))
      .rejects.toMatchObject({ code: 'H6_PLD_XML_ENCODING' });
  });
  it.each([{ solicitantes: [] }, { prioridad: 2, tipo_alerta: 100 }, { tipo_alerta: '777' }, { tipo_alerta: '9999' },
    { fecha_operacion: '2026-02-30' }, { fecha_operacion: '2013-08-31' }, { fecha_operacion: '2026-12-01' },
    { mes_reportado: '201308' }, { mes_reportado: '202612' }, { folio_modificacion: 'QA123' }])('bloquea datos o códigos no válidos %j', async (patch) => {
    await expect(generatePldFepPoder({ ...values, ...patch }, catalogs, asOf)).rejects.toMatchObject({ code: 'H6_PLD_FIELD_INVALID' });
  });
  it.each([{ fecha_nacimiento: '18950101' }, { fecha_nacimiento: '20261130' }, { rfc: 'QAXA860101QL1' }, { apellido_paterno: 'XXXX', apellido_materno: 'XXXX' }])('bloquea discrepancias personales %j', async (patch) => {
    await expect(generatePldFepPoder({ ...values, solicitantes: [{ ...values.solicitantes[0], ...patch }] }, catalogs, asOf)).rejects.toMatchObject({ code: 'H6_PLD_FIELD_INVALID' });
  });
  it('bloquea catálogos ausentes y no permite usar un XSD fuera de su ventana', async () => {
    await expect(generatePldFepPoder(values, {}, asOf)).rejects.toMatchObject({ code: 'H6_PLD_CATALOG_NOT_CONFIGURED' });
    await expect(generatePldFepPoder(values, catalogs, new Date('2027-06-01T08:00:00Z'))).rejects.toMatchObject({ code: 'H6_PLD_XSD_OUT_OF_WINDOW' });
  });
});

const incorporation = { tipo_persona_moral: '2', denominacion_razon: 'SOCIEDAD SINTETICA', giro_mercantil: '5313110',
  numero_total_acciones: '65.00', entidad_federativa: '18', consejo_vigilancia: 'NO', motivo_constitucion: '3',
  capital_social: { capital_fijo: '10000.00', capital_variable: '0.00' },
  accionistas: [
    { ...values.apoderados[0], cargo_accionista: '1', numero_acciones: '30.00' },
    { ...values.apoderados[1], cargo_accionista: '5', numero_acciones: '20.00' },
    { tipo_persona: 'FIDEICOMISO', denominacion_razon: 'FIDEICOMISO SINTETICO', identificador_fideicomiso: 'QA2026', cargo_accionista: '5', numero_acciones: '15.00' },
  ],
};
const incorporationCatalogs = { ...catalogs, tipo_persona_moral: ['2', '99'], entidad_federativa: ['18'], motivo_constitucion: ['1', '2', '3'], cargo_accionista: ['1', '5'] };
describe('PLD, constitución de personas morales, XSD e instructivo FEP vigentes', () => {
  it('genera, lee y valida independientemente el XML físico de tres tipos de accionistas', async () => {
    const input = { ...values, constitucion: incorporation };
    const { bytes, fileName } = await generatePldFepConstitucion(input, incorporationCatalogs, asOf);
    const tmp = await mkdtemp(path.join(tmpdir(), 'pravia-fep-'));
    try {
      const target = path.join(tmp, fileName);
      await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
      const physical = await readFile(target);
      const xml = physical.toString('utf8');
      expect(xml).toContain('<constitucion_personas_morales>');
      expect(xml.match(/<datos_accionista>/g)).toHaveLength(3);
      expect(xml.match(/<instrumento_publico>/g)).toHaveLength(1);
      expect(xml).toContain('<capital_variable>0.00</capital_variable>');
      expect(xml).toContain('<fideicomiso>');
      await expect(validatePldFepXml(physical)).resolves.toBeUndefined();
      const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
      expect(hash(physical)).toBe(hash((await generatePldFepConstitucion(input, incorporationCatalogs, asOf)).bytes));
      await expect(validatePldFepXml(Buffer.from(xml.replace('<capital_fijo>10000.00</capital_fijo>', ''))))
        .rejects.toMatchObject({ code: 'H6_PLD_XSD_INVALID' });
    } finally { await rm(tmp, { recursive: true }); }
  });
  it.each(['1', '2'])('exige instrumento público relacionado para motivo %s', async motivo => {
    const input = { ...values, constitucion: { ...incorporation, motivo_constitucion: motivo } };
    await expect(generatePldFepConstitucion(input, incorporationCatalogs, asOf)).rejects.toMatchObject({
      detail: { field: 'constitucion.instrumento_publico_fusion_escision' },
    });
    const generated = await generatePldFepConstitucion({ ...input,
      constitucion: { ...input.constitucion, instrumento_publico_fusion_escision: 'QA-123' } }, incorporationCatalogs, asOf);
    expect(generated.bytes.toString()).toContain('<instrumento_publico>QA-123</instrumento_publico>');
  });
  it.each([{ accionistas: [] }, { tipo_persona_moral: '99' }, { tipo_persona_moral_otra: 'OTRA' },
    { instrumento_publico_fusion_escision: 'QA-123' }, { entidad_federativa: '999' }, { capital_social: {} },
    { accionistas: [{ ...incorporation.accionistas[2], identificador_fideicomiso: '' }] }])('rechaza reglas condicionales o campos incompletos %j', async patch => {
    await expect(generatePldFepConstitucion({ ...values, constitucion: { ...incorporation, ...patch } }, incorporationCatalogs, asOf))
      .rejects.toMatchObject({ code: 'H6_PLD_FIELD_INVALID' });
  });
  it('no infiere una clave si la revisión no tiene el catálogo de accionistas', async () => {
    await expect(generatePldFepConstitucion({ ...values, constitucion: incorporation }, { ...incorporationCatalogs, cargo_accionista: null }, asOf))
      .rejects.toMatchObject({ code: 'H6_PLD_CATALOG_NOT_CONFIGURED' });
  });
});

describe('PLD, modificación patrimonial (aumento y disminución)', () => {
  const company = { denominacion_razon: 'SOCIEDAD SINTETICA DE PRUEBA', fecha_constitucion: '2010-03-05', rfc: 'QAF100305QA1',
    pais_nacionalidad: 'MX', giro_mercantil: '5313110', numero_total_acciones: '75.00', motivo_modificacion: '3' };
  const capital = { tipo_modificacion_capital_fijo: '1', inicial_capital_fijo: '99999999999998.99', final_capital_fijo: '99999999999999.00',
    tipo_modificacion_capital_variable: '2', inicial_capital_variable: '400.00', final_capital_variable: '300.00', cotiza_en_bolsa: false,
    accionistas: incorporation.accionistas };
  const verifiedCatalogs = { ...catalogs, motivo_modificacion: ['1', '2', '3'], tipo_modificacion_capital: ['1', '2', '3'] };
  const generate = (patch: Record<string, unknown> = {}, companyPatch: Record<string, unknown> = {}, data: unknown = verifiedCatalogs, now = asOf) =>
    generatePldFepModificacionPatrimonial({ ...values, modificacion_patrimonial: {
      persona_moral_modifica: { ...company, ...companyPatch }, datos_modificacion: { ...capital, ...patch },
    } }, data, now);
  it('genera bytes repetibles, distingue aumento y disminución y verifica el XML físico contra el XSD', async () => {
    const { bytes, fileName } = await generate();
    const tmp = await mkdtemp(path.join(tmpdir(), 'pravia-fep-capital-'));
    try {
      const location = path.join(tmp, fileName);
      await writeFile(location, bytes, { flag: 'wx', mode: 0o600 });
      const physical = await readFile(location);
      const xml = physical.toString();
      expect(xml).toContain('<modificacion_patrimonial><persona_moral_modifica>');
      expect(xml).toContain('<tipo_modificacion_capital_fijo>1</tipo_modificacion_capital_fijo>');
      expect(xml).toContain('<tipo_modificacion_capital_variable>2</tipo_modificacion_capital_variable>');
      expect(xml.match(/<datos_accionista>/g)).toHaveLength(3);
      expect(xml.match(/<instrumento_publico>/g)).toHaveLength(1);
      expect(physical).toEqual((await generate()).bytes);
      await expect(validatePldFepXml(physical)).resolves.toBeUndefined();
      await expect(validatePldFepXml(Buffer.from(xml.replace('<final_capital_variable>300.00</final_capital_variable>', '')))).rejects.toMatchObject({ code: 'H6_PLD_XSD_INVALID' });
    } finally { await rm(tmp, { recursive: true }); }
  });
  it.each([
    { final_capital_fijo: '99999999999998.98' }, { final_capital_variable: '500.00' },
    { inicial_capital_variable: '400' }, { tipo_modificacion_capital_fijo: '3' }, { accionistas: [] },
    { tipo_modificacion_capital_fijo: '3', final_capital_fijo: capital.inicial_capital_fijo, tipo_modificacion_capital_variable: '3', final_capital_variable: capital.inicial_capital_variable },
    { cotiza_en_bolsa: true },
  ])('bloquea importes, tipos o accionistas incompatibles: %j', async patch => {
    await expect(generate(patch)).rejects.toMatchObject({ code: 'H6_PLD_FIELD_INVALID' });
  });
  it('verifica motivo, ausencia de catálogo, emisora bursátil y vigencia', async () => {
    await expect(generate({}, { instrumento_publico_relacionado: 'QA-12' })).rejects.toMatchObject({ code: 'H6_PLD_FIELD_INVALID' });
    await expect(generate({}, { motivo_modificacion: '1' })).rejects.toMatchObject({ code: 'H6_PLD_FIELD_INVALID' });
    const paired = await generate({}, { motivo_modificacion: '2', instrumento_publico_relacionado: 'QA-12' });
    expect(paired.bytes.toString()).toContain('<instrumento_publico>QA-12</instrumento_publico>');
    await expect(generate({}, {}, { ...verifiedCatalogs, tipo_modificacion_capital: null })).rejects.toMatchObject({ code: 'H6_PLD_CATALOG_NOT_CONFIGURED' });
    const listed = await generate({ cotiza_en_bolsa: true, accionistas: [{ ...company, tipo_persona: 'MORAL', numero_acciones: '75.00' }] });
    expect(listed.bytes.toString().match(/<datos_accionista>/g)).toHaveLength(1);
    await expect(generate({}, {}, verifiedCatalogs, new Date('2027-06-02T18:00:00Z'))).rejects.toMatchObject({ code: 'H6_PLD_XSD_OUT_OF_WINDOW' });
  });
});
