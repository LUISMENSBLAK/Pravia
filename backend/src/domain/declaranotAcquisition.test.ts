import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateDeclaranotAcquisition, validateDeclaranotAcquisition } from './declaranotAcquisition';

const catalog = { tipo_inmueble: ['1', '9'], tipo_socio: ['1', '2'], nacionalidad: ['AF', 'DE'], pregunta_binaria: ['1', '2'] };
const acquisition = {
  ejercicio: 2026, fecha_operacion: '2026-10-28', numero_escritura: 'QA-025', fecha_escritura: '2026-10-28', tipo_inmueble: 9,
  valor_avaluo: '500000.50', monto_operacion: '400000', otro_tipo_inmueble: 'OTRO TIPO SINTÉTICO',
  adquirentes: [{ tipo_socio: 1, rfc: 'GARA900101AA1' }, { tipo_socio: 2, rfc: 'EXTF900101000', nombre: 'PERSONA QA', apellido_paterno: 'SINTÉTICA',
    nacionalidad: 'DE', fecha_nacimiento: '1990-01-01', documento_oficial: 'PASAPORTE', folio: 'FOLIO-SINTETICO' }],
  enajenantes: [{ tipo_socio: 1, rfc: 'XAXX010101000', nombre: 'PERSONA QA', apellido_paterno: 'SINTÉTICA', curp: 'GARA900101HDFRBC09' },
    { tipo_socio: 2, rfc: 'EXT990101000', razon_social: 'PERSONA MORAL SINTÉTICA', nacionalidad: 'DE' }],
  pagos: [{ ingreso_acumulable: 100000, isr_federacion: 20000, numero_declaracion_pago: 'PAGO-QA', fecha_declaracion_pago: '2026-11-03' }],
  copropiedad: 1, representado: 1, rfc_representante: 'GARA900101AA1',
  integrantes: [{ rfc: 'GARA900101AA1', porcentaje: '60.0000', monto_operacion: 240000, valor_avaluo: 300000, ingreso_acumulable: 60000, isr_federacion: 12000 },
    { rfc: 'GOMA900101BB2', porcentaje: '40.0000', monto_operacion: 160000, valor_avaluo: 200000, ingreso_acumulable: 40000, isr_federacion: 8000 }],
};

describe('DeclaraNOT 25 normal, adquisición', () => {
  it('genera TXT físico con columnas y SHA deterministas; lee las condiciones aparte', () => {
    const result = generateDeclaranotAcquisition(acquisition, catalog);
    const target = path.join(mkdtempSync(path.join(tmpdir(), 'declaranot-adquisicion-qa-')), result.fileName);
    writeFileSync(target, result.bytes, { mode: 0o600 });
    const actual = readFileSync(target);
    expect(actual.toString()).toContain('910001-DatosOperacion:QA-025|28/10/2026|9|500000.50|400000|OTRO TIPO SINTÉTICO\r\n');
    expect(actual.toString()).toContain('910009-TotalPorcentajeCopropiedad:\r\n');
    const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    expect(sha(actual)).toBe(sha(generateDeclaranotAcquisition(acquisition, catalog).bytes));
    expect(() => validateDeclaranotAcquisition(actual, catalog)).not.toThrow();
    expect(() => validateDeclaranotAcquisition(Buffer.from(actual.toString().replace('910004-DatosPago-grid', '910003-DatosEnajenantes-grid')), catalog)).toThrow();
  });
  it('no inventa pago ni representante cuando no corresponden', () => {
    const result = generateDeclaranotAcquisition({ ...acquisition, copropiedad: 2, representado: 2, integrantes: [], rfc_representante: '',
      pagos: [{ ingreso_acumulable: 100000, isr_federacion: 0 }] }, catalog);
    expect(result.bytes.toString()).toContain('910004-DatosPago-grid:100000|0||\r\n');
    expect(result.bytes.toString()).toContain('910006-RepresentanteLegal:\r\n');
    expect(result.bytes.toString()).not.toContain('910007-DatosCopropiedad-grid:');
  });
  it.each([
    ['tipo complementario', { tipo_declaracion: '002' }],
    ['ejercicio incorrecto', { ejercicio: 2025 }],
    ['tipo fuera de catálogo', { tipo_inmueble: '90' }],
    ['sin dato de otro inmueble', { otro_tipo_inmueble: '' }],
    ['ISR sin evidencia de pago', { pagos: [{ ingreso_acumulable: 32000, isr_federacion: 300 }] }],
    ['sumatoria incompleta', { integrantes: [acquisition.integrantes[0]] }],
    ['folio extranjero omitido', { adquirentes: [{ ...acquisition.adquirentes[1], folio: '' }] }],
    ['representante sin RFC', { rfc_representante: '' }],
  ])('bloquea %s', (_description, fields) => {
    expect(() => generateDeclaranotAcquisition({ ...acquisition, ...fields }, catalog)).toThrow();
  });
});
