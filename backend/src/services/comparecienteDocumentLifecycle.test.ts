import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithActorContext, TEST_ORGANIZATION_ID, TEST_MEMBERSHIP_ID } from '../auth/actorContext';
import { ComparecienteService } from './compareciente.service';

const actor = { userId: 'user-1', organizationId: TEST_ORGANIZATION_ID, membershipId: TEST_MEMBERSHIP_ID, role: 'DIRECCION', permissions: [], scope: 'GLOBAL', sessionId: 'session' } as const;
const run = <T>(fn: () => T) => runWithActorContext({ ...actor, permissions: [] }, fn);
const link = (id = 'target', patch = {}) => ({ id, documento_id: `${id}-doc`, organization_id: TEST_ORGANIZATION_ID, compareciente_id: 'party', categoria: 'IDENTIFICACION', subcategoria: 'PASAPORTE', vigencia: 'HISTORICO', archived_at: null, estatus: 'ACTIVO', ...patch });
let tx: any;
let service: ComparecienteService;
beforeEach(() => {
  tx = { $executeRaw: vi.fn(async () => 1), comparecienteDocumento: { findFirst: vi.fn(), update: vi.fn(async ({ where, data }) => ({ id: where.id, ...data })) }, auditLog: { create: vi.fn(async () => ({})) } };
  service = new ComparecienteService({ $transaction: async (fn: any) => fn(tx) } as any);
});

describe('Ciclo de clasificación documental: sustitución explícita y originales', () => {
  it('restaurar categoría ocupada no altera ninguno de los documentos', async () => {
    tx.comparecienteDocumento.findFirst.mockResolvedValueOnce(link()).mockResolvedValueOnce(link('occupied', { vigencia: 'VIGENTE' }));
    await expect(run(() => service.actualizarVigenciaDocumentoMaster('party', 'target-doc', 'VIGENTE', 'user-1'))).rejects.toMatchObject({ status: 409, code: 'DOCUMENT_CATEGORY_OCCUPIED' });
    expect(tx.comparecienteDocumento.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
  it('sustituye categoría, nunca por nombre de archivo, y audita ambas relaciones', async () => {
    tx.comparecienteDocumento.findFirst.mockResolvedValueOnce(link()).mockResolvedValueOnce(link('prior', { vigencia: 'VIGENTE' })).mockResolvedValueOnce(null);
    await run(() => service.actualizarVigenciaDocumentoMaster('party', 'target-doc', 'VIGENTE', 'user-1', { categoria: 'PASAPORTE', replaceDocumentId: 'prior-doc' }));
    expect(tx.comparecienteDocumento.update.mock.calls).toEqual([
      [{ where: { id: 'prior' }, data: { vigencia: 'HISTORICO' } }],
      [{ where: { id: 'target' }, data: { vigencia: 'VIGENTE', categoria: 'IDENTIFICACION', subcategoria: 'PASAPORTE', clasificacion_automatica: false } }],
    ]);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(2);
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
    expect(tx.comparecienteDocumento.findFirst.mock.calls[1][0].where).toMatchObject({ organization_id: TEST_ORGANIZATION_ID, categoria: 'IDENTIFICACION', subcategoria: 'PASAPORTE', documento_id: 'prior-doc', vigencia: 'VIGENTE' });
  });
  it.each(['INE', 'PASAPORTE', 'TARJETA_RESIDENTE'])('reclasifica %s sin escribir bytes, master ni documentos ajenos', async category => {
    tx.comparecienteDocumento.findFirst.mockResolvedValueOnce(link()).mockResolvedValueOnce(null);
    const result = await run(() => service.actualizarVigenciaDocumentoMaster('party', 'target-doc', 'VIGENTE', 'user-1', { categoria: category }));
    expect(result.subcategoria).toBe(category);
    expect(tx.comparecienteDocumento.findFirst.mock.calls[0][0].where).toMatchObject({ organization_id: TEST_ORGANIZATION_ID, compareciente_id: 'party', documento_id: 'target-doc', archived_at: null, estatus: 'ACTIVO' });
    expect(tx.auditLog.create).toHaveBeenCalledOnce();
  });
  it('archivo histórico no sustituye al vigente y repetir estado no duplica auditoría', async () => {
    tx.comparecienteDocumento.findFirst.mockResolvedValue(link());
    expect(await run(() => service.actualizarVigenciaDocumentoMaster('party', 'target-doc', 'HISTORICO', 'user-1'))).toMatchObject({ id: 'target' });
    expect(tx.comparecienteDocumento.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
  it('cancelación implícita, sustituto obsoleto o de otra categoría no archiva nada', async () => {
    tx.comparecienteDocumento.findFirst.mockResolvedValueOnce(link()).mockResolvedValueOnce(null);
    await expect(run(() => service.actualizarVigenciaDocumentoMaster('party', 'target-doc', 'VIGENTE', 'user-1', { categoria: 'PASAPORTE', replaceDocumentId: 'other-doc' }))).rejects.toThrow('cambió');
    expect(tx.comparecienteDocumento.update).not.toHaveBeenCalled();
  });
  it('un documento ajeno o retirado no se clasifica; falta contexto no alcanza la transacción', async () => {
    tx.comparecienteDocumento.findFirst.mockResolvedValueOnce(null);
    await expect(run(() => service.actualizarVigenciaDocumentoMaster('party', 'foreign-doc', 'VIGENTE', 'user-1'))).rejects.toThrow('no está disponible');
    tx.$executeRaw.mockClear();
    await expect(service.actualizarVigenciaDocumentoMaster('party', 'foreign-doc', 'VIGENTE', 'user-1')).rejects.toMatchObject({ code: 'TENANT_CONTEXT_REQUIRED' });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});
