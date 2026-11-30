import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { extractPresupuestoData, parseBudgetLines } from './claude.service';

describe('lectura de partidas de presupuestos de ejemplo', () => {
  it('distingue cinco partidas, valor de operación, fecha y total', () => {
    const result = parseBudgetLines(`FECHA: 28/11/2026
VALOR DE OPERACIÓN: $2000000.00
CONCEPTO\tIMPORTE
ISABI\t$40000.00
REGISTRO PÚBLICO\t$12,000.00
AVALÚO
$5,000.00
HONORARIOS\t$20000.00
IVA\t$3,200.00
TOTAL\t$80,200.00`);
    expect(result.rubros.map(row => row.monto)).toEqual([40000,12000,5000,20000,3200]);
    expect(result.rubros.map(row => row.categoria)).toEqual(['IMPUESTOS_DERECHOS','IMPUESTOS_DERECHOS','GASTOS_TERCEROS','HONORARIOS','IVA_HONORARIOS']);
    expect(result.totalPdfDeclarado).toBe(80200);
  });

  it('conserva partidas desconocidas para revisión y no adivina entre dos importes', () => {
    expect(parseBudgetLines('Trámite especial $1250.00\nHonorarios $400.00 $200.00\nFecha de entrega: 22/12/2026\nAjuste -$10.00\nDescuento $100.00').rubros).toEqual([
      expect.objectContaining({ concepto:'Trámite especial', monto: 1250, categoria:'PENDIENTE_CLASIFICACION' }),
    ]);
  });

  it('lee un PDF real y coteja los importes completos con el total impreso', async () => {
    const pdf = await PDFDocument.create();
    const p = pdf.addPage();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    ['Valor de operación: $2000000.00','Honorarios notariales    $20000.00','IVA    $3,200.00','TOTAL    $23,200.00'].forEach((line, i) => p.drawText(line, { x: 40, y: 680 - i * 20, font, size: 12 }));
    const result = await extractPresupuestoData(Buffer.from(await pdf.save()), 'QA.pdf');
    expect(result.rubros.map(row => row.monto)).toEqual([20000,3200]);
    expect(result.suma_valida).toBe(true);
  }, 60_000);
});
