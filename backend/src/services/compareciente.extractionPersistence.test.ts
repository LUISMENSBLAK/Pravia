import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
const mocks = vi.hoisted(() => ({ extract: vi.fn(), download: vi.fn() }));
vi.mock('./openaiDocument.service', () => ({ extraerMultiplesDocumentos: mocks.extract, missingApplicableComparecienteFields: () => [] }));
vi.mock('./supabase.service', () => ({ downloadFile: mocks.download }));
import { ComparecienteService } from './compareciente.service';

describe('Compareciente: persistencia tras extracción pagada', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.download.mockResolvedValue(Buffer.from('synthetic document'));
    mocks.extract.mockResolvedValue({ proveedor: 'QA', modelo: 'synthetic', tipos_documentales: [{ documento_id: 'doc', tipo_documental: 'GENERALES' }], campos: [{ campo: 'ocupacion', valor: 'ARQUITECTA', documento_id: 'doc', confianza: 'LECTURA_CLARA' }], alertas: [] });
  });
  const setup = () => {
    const tx = { $executeRaw: vi.fn(), comparecienteDatoFuente: { create: vi.fn() }, auditLog: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() } };
    const db = { comparecienteDocumento: { findMany: vi.fn().mockResolvedValue([{ categoria: 'OTRO', documento: { id: 'doc', storage_key: 'local/source', mime_type: 'image/png', nombre_original: 'source.png' } }]) },
      compareciente: { findFirst: vi.fn().mockResolvedValue({ tipo_persona: 'FISICA' }) }, $transaction: vi.fn(async (callback) => callback(tx)) };
    return { db, tx, service: new ComparecienteService(db as any) };
  };
  const actor = { id: 'actor', organizationId: 'org', membershipId: 'member', rol: 'ADMINISTRACION', permissions: ['ia.execute'], scope: 'GLOBAL', sessionId: 'session' } as any;
  it('reintenta únicamente la persistencia revertida, sin otra llamada IA', async () => {
    const { db, tx, service } = setup();
    db.$transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('expired', { code: 'P2028', clientVersion: '5.22.0' }));
    const result = await service.extraerDocumentosExistentesConIA('party', actor, 'request');
    expect(result.values.ocupacion).toBe('ARQUITECTA');
    expect(mocks.extract).toHaveBeenCalledTimes(1);
    expect(db.$transaction).toHaveBeenCalledTimes(2);
    expect(db.$transaction).toHaveBeenLastCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 20_000 });
    expect(tx.comparecienteDatoFuente.create).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });
  it('no reintenta un defecto distinto ni modifica la ficha maestra', async () => {
    const { db, service } = setup();
    db.$transaction.mockRejectedValueOnce(new Error('unexpected'));
    await expect(service.extraerDocumentosExistentesConIA('party', actor, 'request')).rejects.toThrow('unexpected');
    expect(mocks.extract).toHaveBeenCalledTimes(1); expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('excluye un formato generado, propone la CSF y emite una observación con las dos fuentes externas', async () => {
    const { db, tx, service } = setup();
    const doc = (id: string, name: string, marker?: { exp006: { via: string } }) => ({
      categoria:'OTRO', documento: { id, organization_id:'org', storage_key:`local/${id}`, mime_type:'image/png',
        nombre_original:name, tipo:marker ? 'EXP006_PLANTILLA_FORMATO' : 'OTROS', datos_extraidos:marker },
    });
    db.comparecienteDocumento.findMany.mockResolvedValueOnce([
      doc('generated', 'Generales generados por PRAVIA.docx', { exp006:{ via:'IA' } }),
      doc('csf', 'CSF externa.pdf'), doc('general', 'Anexo 3 aportado.docx'),
    ]);
    mocks.extract.mockResolvedValueOnce({ proveedor:'QA', modelo:'synthetic', campos: [], alertas: [], domicilios_detectados: [
      { documento_id:'csf', tipo_sugerido:'FISCAL', calle:'Reforma', numero_exterior:'12', pagina:2, fragmento:'Reforma 12' },
      { documento_id:'general', tipo_sugerido:'DECLARADO', calle:'Allende', numero_exterior:'99', pagina:1 },
    ] });
    const result = await service.extraerDocumentosExistentesConIA('party', actor, 'pf05');
    expect(mocks.download).not.toHaveBeenCalledWith('local/generated');
    expect(result.proposals.dom_particular_calle).toMatchObject({ documento_id:'csf', fuente:'CSF (domicilio fiscal)', confianza:'LECTURA_DUDOSA', estado:'PENDIENTE_CONFIRMACION' });
    expect(result.alertas).toEqual(expect.arrayContaining([
      expect.stringMatching(/Generales generados por PRAVIA.*no se usó/),
      expect.stringMatching(/CSF externa\.pdf.*Reforma.*Anexo 3 aportado\.docx.*Allende/),
    ]));
    expect(tx.comparecienteDatoFuente.create).toHaveBeenCalledWith({ data:expect.objectContaining({
      campo:'dom_particular_calle', documento_id:'csf', pagina:2, fragmento_fuente:expect.stringContaining('CSF propuesto como particular'),
    }) });
  });
});
