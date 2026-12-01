import { describe, expect, it } from 'vitest';
import { readLatestPredialFiscalValue } from './predialFiscalPeriod';

describe('Predial: valor fiscal por periodo, no impuesto pagado', () => {
  const table = 'VALOR FISCAL TARIFA PERIODO MOVIMIENTO IMPUESTO\n$ 1,234,000.00 0.300 1/2025 - 6/2025 N $ 2,700.00\n$ 1,345,000.00 0.300 1/2026 - 6/2026 N $ 3,000.00\nTotal con letras\nTOTAL $5,496.72';
  it('selecciona el valor del último periodo explícito, sin depender del orden o nombre del archivo', () => {
    expect(readLatestPredialFiscalValue(table)).toMatchObject({ value: '1345000.00', year: '2026', multiplePeriods: true });
    expect(readLatestPredialFiscalValue(table)?.fragment).toContain('1/2026 - 6/2026');
  });
  it('no interpreta recibos bancarios, impuesto ni pagos como valor fiscal', () => {
    expect(readLatestPredialFiscalValue('IMPUESTO PREDIAL 2026 TOTAL $5,496.72')).toBeUndefined();
    expect(readLatestPredialFiscalValue('VALOR FISCAL TARIFA PERIODO\n$1,234.00 0.3 13/2026 - 14/2026')).toBeUndefined();
  });
  it('no elige entre valores contradictorios del mismo periodo ni corrige dígitos ilegibles', () => {
    expect(readLatestPredialFiscalValue(table.replace('Total con letras',' $1,346,000.00 0.300 1/2026 - 6/2026 N\nTotal con letras'))).toBeUndefined();
    expect(readLatestPredialFiscalValue(table.replace('1,345,000.00','1,34S,000.00'))).toBeUndefined();
    expect(readLatestPredialFiscalValue('VALOR FISCAL TARIFA PERIODO\n1,234,000.00 0.3 1/2026 - 3/2026\n1,34S,000.00 0.3 4/2026 - 6/2026')).toBeUndefined();
  });
});
