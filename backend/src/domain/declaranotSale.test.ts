import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateDeclaranotSale, validateDeclaranotSale } from './declaranotSale';

const catalog = { tipo_inmueble: ['1', '9'], tipo_pago: ['3', '9'], institucion_financiera: ['102'], tipo_socio: ['1', '2'], nacionalidad: ['DE'], pregunta_binaria: ['1', '2'] };
const isr = { ingresos_enajenacion: 700000, ingresos_exentos: 0, deducciones: 75000, anos_transcurridos: 1,
  ganancia_acumulable: 625000, ganancia_no_acumulable: 0, isr_federacion: 72000, numero_operacion_federacion: 'FED-QA', fecha_pago_federacion: '2026-10-28',
  isr_entidad: 32000, numero_operacion_entidad: 'QA-ENT', fecha_pago_entidad: '2026-10-28' };
const payment = { monto_operacion: 700000, tipo_pago: 3, institucion_financiera: '102', numero_cuenta: '00012345' };
const sale = { ejercicio: 2026, fecha_operacion: '2026-10-28', numero_escritura: 'QA-024', fecha_escritura: '2026-10-28', tipo_inmueble: 1,
  valor_avaluo: '720000.50', pagos_operacion: [payment], exencion_previa: 2, pagos_isr: [isr], copropiedad: 2, representado: 2,
  enajenantes: [{ tipo_socio: 1, rfc: 'GARA900101AA1' }], adquirentes: [{ tipo_socio: 2, rfc: 'EXT990101000', razon_social: 'PERSONA MORAL SINTÉTICA', nacionalidad: 'DE' }] };

describe('DeclaraNOT 24 normal con avalúo, enajenación', () => {
  it('produce TXT físico determinista, conserva ceros iniciales y separa pago, ISR y participantes', () => {
    const result = generateDeclaranotSale(sale, catalog);
    const target = path.join(mkdtempSync(path.join(tmpdir(), 'declaranot-venta-qa-')), result.fileName);
    writeFileSync(target, result.bytes, { mode: 0o600 });
    const bytes = readFileSync(target);
    const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
    expect(hash(bytes)).toBe(hash(generateDeclaranotSale(sale, catalog).bytes));
    expect(bytes.toString()).toContain('900001-DatosOperacion:QA-024|28/10/2026|1||720000.50\r\n');
    expect(bytes.toString()).toContain('900002-DatosPago-grid:700000|3|102|00012345|\r\n');
    expect(bytes.toString()).toContain('900006-DatosPago-grid:700000|0||75000||1|625000|0|72000|FED-QA|28/10/2026|32000|QA-ENT|28/10/2026|\r\n');
    expect(() => validateDeclaranotSale(bytes, catalog)).not.toThrow();
    expect(() => validateDeclaranotSale(Buffer.from(bytes.toString().replace('900002-DatosPago-grid:', '900006-DatosPago-grid:')), catalog)).toThrow();
  });
  it('valida copropiedad con dos registros, pérdida y total calculado vacío', () => {
    const result = generateDeclaranotSale({ ...sale, copropiedad: 1, integrantes: [{ porcentaje: '25.0000', ingreso: 100, deducciones: 120 },
      { rfc: 'GARA900101AA1', porcentaje: '75.0000', ingreso: 100, deducciones: 120 }] }, catalog);
    expect(result.bytes.toString()).toContain('900007-DatosCopropiedad-grid:|25.0000|100|120|||||\r\n');
    expect(result.bytes.toString()).toContain('900011-TotalPorcentajeCopropiedad:\r\n');
  });
  it.each([
    ['complementaria', { tipo_declaracion: '002' }], ['ejercicio anterior', { ejercicio: 2024 }], ['sin avalúo', { valor_avaluo: null }],
    ['transferencia sin cuenta', { pagos_operacion: [{ ...payment, numero_cuenta: '' }] }],
    ['importe de exención cuando no aplica', { monto_operacion_exenta: 80 }],
    ['entero estatal sin folio', { pagos_isr: [{ ...isr, numero_operacion_entidad: '' }] }],
    ['tasa de copropiedad incompleta', { copropiedad: 1, integrantes: [{ porcentaje: 50, ingreso: 10, deducciones: 10 }] }],
  ])('rechaza %s', (_reason, override) => expect(() => generateDeclaranotSale({ ...sale, ...override }, catalog)).toThrow());
});
