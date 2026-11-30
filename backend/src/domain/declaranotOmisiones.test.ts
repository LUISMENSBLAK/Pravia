import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateDeclaranotOmision, validateDeclaranotOmision, type OmisionLayout } from './declaranotOmisiones';

const main = { ejercicio: '2026', fecha_operacion: '2026-11-30', fecha_escritura: '29/10/2026', numero_escritura: 'QA013',
  rfc_persona_moral: 'QAS201015QA1', razon_social: 'COMPAÑÍA SINTÉTICA QA' };
const domicilio = { entidad_federativa: '4', codigo_postal: '01000', colonia_sat: 'COLONIA SINTÉTICA QA', calle: 'CALLE QA', numero_exterior: '1' };
const catalog = { colonias_por_cp: [domicilio] }; // Synthetic only; never approved or activated as a SAT catalog.
const subsidiaries = [{ rfc: 'QAF200615AA2', razon_social: 'SOCIEDAD A QA' }, { rfc: 'QAZ200615AB2', razon_social: 'SOCIEDAD B QA' }];
const head = 'Configuracion:2026|001|035|26|30/11/2026\r\n';
const grid = '880004-DetalleSociedades-grid:';
const appendix = '880003-DatosFusion:';
const cases: Array<[string, OmisionLayout, Record<string, unknown>, string]> = [
  ['L', 'DECLARANOT_26_LIQUIDACION', main, `QAS201015QA1|COMPAÑÍA SINTÉTICA QA\r\n${grid}|\r\n${grid}|\r\n${appendix}||||||\r\n`],
  ['E', 'DECLARANOT_26_ESCISION', { ...main, sociedades: [{ razon_social: 'SOCIEDAD A QA' }] }, `QAS201015QA1|COMPAÑÍA SINTÉTICA QA\r\n${grid}|SOCIEDAD A QA\r\n${appendix}||||||\r\n`],
  ['F', 'DECLARANOT_26_FUSION', { ...main, sociedades: subsidiaries }, `QAS201015QA1|COMPAÑÍA SINTÉTICA QA\r\n${grid}QAF200615AA2|SOCIEDAD A QA\r\n${grid}QAZ200615AB2|SOCIEDAD B QA\r\n${appendix}||||||\r\n`],
  ['F', 'DECLARANOT_26_FUSION', { ...main, sociedades: subsidiaries, domicilio, rfc_persona_moral: '' }, `|COMPAÑÍA SINTÉTICA QA\r\n${grid}QAF200615AA2|SOCIEDAD A QA\r\n${grid}QAZ200615AB2|SOCIEDAD B QA\r\n${appendix}4|CALLE QA|1||01000|COLONIA SINTÉTICA QA|\r\n`],
  ['I', 'DECLARANOT_26_INSCRIPCION', { ...main, domicilio, rfc_persona_moral: '' }, `|COMPAÑÍA SINTÉTICA QA\r\n${grid}|\r\n${grid}|\r\n${appendix}4|CALLE QA|1||01000|COLONIA SINTÉTICA QA|\r\n`],
];

describe('DeclaraNOT 26: omisiones ordinarias según los ejemplos del manual', () => {
  it.each(cases)('%s %s: conserva los bytes esperados después de guardar y volver a leer', async (code, layout, values, records) => {
    const generated = generateDeclaranotOmision(layout, values, catalog);
    const dir = await mkdtemp(path.join(tmpdir(), 'pravia-txt-qa-'));
    try {
      const file = path.join(dir, generated.fileName);
      await writeFile(file, generated.bytes, { flag: 'wx', mode: 0o600 });
      const physical = await readFile(file);
      const expected = Buffer.from(`${head}880001-Datos Operacion:QA013|29/10/2026|${code}\r\n880002-DatosPM:${records}`);
      expect(physical).toEqual(expected);
      expect(createHash('sha256').update(physical).digest('hex')).toEqual(createHash('sha256').update(expected).digest('hex'));
      expect(() => validateDeclaranotOmision(physical, layout, catalog)).not.toThrow();
      expect(() => validateDeclaranotOmision(Buffer.from(physical.toString().replace('880002-DatosPM:', '880009-Extra:')), layout, catalog)).toThrow();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('bloquea datos incompletos e inconsistentes según cada rama', () => {
    expect(() => generateDeclaranotOmision('DECLARANOT_26_LIQUIDACION', { ...main, rfc_persona_moral: '' }, catalog)).toThrow(/RFC/);
    expect(() => generateDeclaranotOmision('DECLARANOT_26_INSCRIPCION', { ...main, rfc_persona_moral: '', domicilio }, {})).toThrow(expect.objectContaining({ code: 'H6_DECLARANOT_CATALOG_NOT_CONFIGURED' }));
    expect(() => generateDeclaranotOmision('DECLARANOT_26_INSCRIPCION', { ...main, rfc_persona_moral: '', domicilio: { ...domicilio, codigo_postal: '02000' } }, catalog)).toThrow(/colonia/);
    expect(() => generateDeclaranotOmision('DECLARANOT_26_FUSION', { ...main, rfc_persona_moral: '', sociedades: subsidiaries }, catalog)).toThrow(/Faltan/);
    expect(() => generateDeclaranotOmision('DECLARANOT_26_ESCISION', { ...main, sociedades: [{ razon_social: 'NO|VÁLIDA' }] }, catalog)).toThrow(/separadores/);
    expect(() => generateDeclaranotOmision('DECLARANOT_26_LIQUIDACION', { ...main, tipo_declaracion: '002' }, catalog)).toThrow(/normales/);
  });
  it('el validador no intercambia variantes ni admite UTF-8 corrupto', () => {
    const file = generateDeclaranotOmision('DECLARANOT_26_LIQUIDACION', main, catalog);
    expect(() => validateDeclaranotOmision(file.bytes, 'DECLARANOT_26_FUSION', catalog)).toThrow(/no coincide/i);
    expect(() => validateDeclaranotOmision(Buffer.from([0xff]), 'DECLARANOT_26_LIQUIDACION', catalog)).toThrow(/UTF-8/);
  });
});
