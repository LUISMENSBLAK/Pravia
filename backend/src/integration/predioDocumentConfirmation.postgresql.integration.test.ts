import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { runWithActorContext } from '../auth/actorContext';
import { PrediosService } from '../services/predios.service';
import { ExpedientePrediosService } from '../services/expedientePredios.service';
import { downloadFile, uploadFile } from '../storage/storage.service';
import { PDFDocument } from 'pdf-lib';

const provider = vi.hoisted(() => ({ extract: vi.fn() }));
vi.mock('../services/openaiDocument.service', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/openaiDocument.service')>(), extraerPredioDesdeDocumento: provider.extract,
}));

const releaseQaUrl = 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os';
const draftQaUrl = 'postgresql://qa@127.0.0.1:55643/pravia_predio_draft_qa?schema=pravia_os';
const url = process.env.DATABASE_URL === draftQaUrl ? draftQaUrl : releaseQaUrl;
const enabled = process.env.PRAVIA_PREDIO_CONFIRM_QA === '1';
if (enabled && (process.env.DATABASE_URL !== url || process.env.LOCAL_DATABASE_URL !== url || process.env.PRAVIA_DATABASE_MODE !== 'local'
    || process.env.STORAGE_MODE !== 'local' || process.env.AI_EXTERNAL_ENABLED !== 'false')) throw new Error('Predio QA requires the isolated local database, Storage and no external IA.');

describe.runIf(enabled)('Predios · propuesta y confirmación con PostgreSQL y Storage físicos', () => {
  it('reserva el OCR por documento, reabre el checkpoint, busca por folio y protege tenant, vínculo e integridad', async () => {
    const db = new PrismaClient({ datasourceUrl: url });
    try {
      const suffix = randomUUID().slice(0, 8);
      const org = await db.organization.create({ data: { name: `QA índice Predio ${suffix}` } });
      const unrelated = await db.organization.create({ data: { name: `QA índice tenant ajeno ${suffix}` } });
      const user = await db.user.create({ data: { email: `predio-index-${suffix}@pravia.test`, password_hash: 'LOCAL_QA_NO_LOGIN', nombre: 'QA', apellido: 'Predio', rol: 'DIRECCION' } });
      const membership = await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
      await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
      await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
      const permissions = ['expedientes.read', 'expedientes.write', 'documentos.read', 'documentos.write', 'ia.execute'];
      const actor = { id: user.id, organizationId: org.id, rol: 'DIRECCION', permissions, membershipId: membership.id, sessionId: randomUUID(), scope: 'GLOBAL' } as NonNullable<Request['user']>;
      const asActor = <T>(work: () => T) => runWithActorContext({ userId: user.id, organizationId: org.id, membershipId: membership.id,
        sessionId: actor.sessionId, role: 'DIRECCION', permissions, scope: 'GLOBAL' }, work);
      const service = new PrediosService(db);
      const property = await asActor(() => service.create(actor, { apodo: 'Índice sintético QA', folio_real: '008771' }));
      const pdf = await PDFDocument.create();
      for (let page = 1; page <= 6; page++) {
        const sheet = pdf.addPage();
        sheet.drawText(`Folio real: ${page === 6 ? '008771' : '009915'}. Departamento A-${page}. Antecedente sintetico del expediente.`, { x: 15, y: 680, size: 12 });
        sheet.drawText(`Al norte mide ${page === 6 ? '15.50 M con pasillo comun' : '45.00 M con estacionamiento'}.`, { x: 15, y: 650, size: 12 });
      }
      const bytes = Buffer.from(await pdf.save());
      const key = `organizations/${org.id}/qa/${randomUUID()}.pdf`;
      const checksum = createHash('sha256').update(bytes).digest('hex');
      await asActor(() => uploadFile(bytes, key, 'application/pdf'));
      const source = await db.documento.create({ data: { organization_id: org.id, nombre_original: 'Índice sintético.pdf', nombre_interno: key,
        tipo: 'ANTECEDENTE', categoria: 'OTROS', storage_key: key, mime_type: 'application/pdf', size_bytes: bytes.length,
        checksum_sha256: checksum, estatus: 'VIGENTE', subido_por_id: user.id } });
      const link = await asActor(() => service.addDocument(actor, property.id, source.id, 'ANTECEDENTE', null));
      const advance = () => asActor(() => service.advancePdfIndex(actor, property.id, source.id));
      const attempts = await Promise.allSettled([advance(), advance()]);
      expect(attempts.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(attempts.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'PREDIO_INDEX_BUSY' } });
      const reopened = new PrediosService(db);
      const read = (q = '') => asActor(() => reopened.getPdfIndex(actor, property.id, source.id, q));
      expect(await read()).toMatchObject({ next_page: 6, complete: false, processed_pages: 5 });
      await expect(asActor(() => reopened.getPdfIndex({ ...actor, organizationId: unrelated.id }, property.id, source.id))).rejects.toMatchObject({ code: 'PREDIO_ACCESS_DENIED' });
      expect(await asActor(() => reopened.advancePdfIndex(actor, property.id, source.id))).toEqual({ indexed: 1 });
      const search = await read('008771');
      expect(search).toMatchObject({ next_page: null, complete: true, processed_pages: 6 });
      expect(search.matches.every(hit => hit.page === 6)).toBe(true);
      expect(search.matches).toContainEqual(expect.objectContaining({ identifier: '008771', confirmedIdentifierMatch: true }));
      expect(await advance()).toEqual({ indexed: 0 });
      expect((await db.predio.findUniqueOrThrow({ where: { id: property.id } })).version).toBe(property.version);
      type Extraction = typeof import('../services/openaiDocument.service').extraerPredioDesdeDocumento;
      const { extraerPredioDesdeDocumento: extract } = await vi.importActual<{ extraerPredioDesdeDocumento: Extraction }>('../services/openaiDocument.service');
      const execute = vi.fn().mockResolvedValue({
        status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify({
          tipo_documental: 'ANTECEDENTE', objeto: { alcance: 'MULTIPLE', campo: 'folio_real', valor: '008771', pagina: 1, fragmento: 'Folio real: 008771', paginas_unidad: [1] },
          campos: [{ campo: 'folio_real', valor: '008771', pagina: 1, fragmento: 'Folio real: 008771', confianza: 'LECTURA_CLARA' }],
          colindancias: [
            { referencia: 'NORTE', medida: '15.50', unidad: 'M', colindante: 'PASILLO COMUN', pagina: 1, fragmento: 'Al norte mide 15.50 M con pasillo comun.' },
            { referencia: 'OTRA UNIDAD', medida: '45.00', unidad: 'M', colindante: 'ESTACIONAMIENTO', pagina: 2, fragmento: 'Al norte mide 45.00 M con estacionamiento.' },
          ], alertas: [],
        }) }] }],
      });
      provider.extract.mockImplementationOnce((document: Parameters<Extraction>[0], context: Parameters<Extraction>[1]) => {
        expect(context.pdfPages).toBe('6');
        return extract(document, { ...context, gateway: { execute } });
      });
      const proposal = await asActor(() => service.proposeFromDocument(actor, property.id, [source.id], randomUUID(), { [source.id]: '6' }));
      expect(execute.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(execute.mock.calls.length).toBeLessThanOrEqual(2);
      const payloads = execute.mock.calls.map(([call]) => call.payload.body.input[0].content);
      for (const payload of payloads) {
        expect(payload.filter((item: { type: string }) => item.type === 'input_image')).toHaveLength(1);
        expect(payload.some((item: { type: string }) => item.type === 'input_file')).toBe(false);
      }
      if (payloads.length === 2) {
        const onlyImage = (payload: Array<{ type: string; image_url?: string }>) => payload.find(item => item.type === 'input_image')?.image_url;
        expect(onlyImage(payloads[1])).toBe(onlyImage(payloads[0]));
        expect(execute.mock.calls[1][0].idempotencyKey).toBe(`${execute.mock.calls[0][0].idempotencyKey}:review`);
      }
      const bounds = proposal.propuestas.find(item => item.campo === 'colindancias');
      expect(bounds).toMatchObject({ pagina: 6, fragmento_fuente: 'Al norte mide 15.50 M con pasillo comun.' });
      expect(JSON.parse(bounds!.valor_propuesto!)).toEqual([expect.objectContaining({ referencia: 'NORTE', medida: '15.5' })]);
      expect((await db.predio.findUniqueOrThrow({ where: { id: property.id } })).version).toBe(property.version);
      await asActor(() => service.applyProposal(actor, property.id, proposal.extraccion_id, { expected_version: property.version, decisions: { folio_real: 'KEEP', colindancias: 'ACCEPT' } }));
      const confirmed = await asActor(() => service.get(actor, property.id));
      expect(confirmed.folio_real).toBe('008771');
      expect(confirmed.colindancias.map(item => item.medida?.toFixed(2))).toEqual(['15.50']);
      expect(await db.aiUsageEvent.count({ where: { organization_id: org.id } })).toBe(0);
      expect(await asActor(() => downloadFile(key))).toEqual(bytes);
      await db.documento.update({ where: { id: source.id }, data: { checksum_sha256: '0'.repeat(64) } });
      await expect(advance()).rejects.toMatchObject({ code: 'DOCUMENT_INTEGRITY_MISMATCH' });
      expect(await db.predioIndicePagina.count({ where: { documento_id: source.id, source_sha256: checksum } })).toBe(6);
      await db.documento.update({ where: { id: source.id }, data: { checksum_sha256: checksum } });
      await asActor(() => service.updateDocument(actor, property.id, link.id, { vigencia: 'HISTORICO' }));
      await expect(read()).rejects.toMatchObject({ code: 'PREDIO_INDEX_SOURCE_NOT_FOUND' });
      await expect(advance()).rejects.toMatchObject({ code: 'PREDIO_INDEX_SOURCE_NOT_FOUND' });
    } finally { await db.$disconnect(); }
  }, 45_000);
  it('conserva datos manuales, rechaza fuentes cambiadas, serializa confirmaciones y reutiliza el predio en Expediente', async () => {
    const db = new PrismaClient({ datasourceUrl: url });
    try {
      const suffix = randomUUID().slice(0, 8);
      const org = await db.organization.create({ data: { name: `QA documental Predio ${suffix}` } });
      const user = await db.user.create({ data: { email: `predio-confirm-qa-${suffix}@pravia.test`, password_hash: 'LOCAL_QA_NO_LOGIN', nombre: 'QA', apellido: 'Predio', rol: 'DIRECCION' } });
      const membership = await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
      await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
      await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
      const permissions = ['expedientes.read', 'expedientes.write', 'documentos.read', 'documentos.write', 'ia.execute'];
      const actor = { id: user.id, organizationId: org.id, rol: 'DIRECCION', permissions, membershipId: membership.id, sessionId: randomUUID(), scope: 'GLOBAL' } as NonNullable<Request['user']>;
      const asActor = <T>(work: () => T) => runWithActorContext({ userId: user.id, organizationId: org.id,
        membershipId: membership.id, sessionId: actor.sessionId, role: 'DIRECCION', permissions, scope: 'GLOBAL' }, work);
      const service = new PrediosService(db);
      const property = await asActor(() => service.create(actor, { apodo: 'Apodo manual QA', valor_operacion: '145000.00', calle: 'Calle conservada' }));
      const bytes = Buffer.from('ANTECEDENTE SINTETICO QA SIN VALIDEZ. Predio de prueba; al norte mide 15.50 M con área común.');
      const key = `organizations/${org.id}/qa/${randomUUID()}.txt`;
      const checksum = createHash('sha256').update(bytes).digest('hex');
      await asActor(() => uploadFile(bytes, key, 'text/plain'));
      const source = await db.documento.create({ data: { organization_id: org.id, nombre_original: 'Antecedente sintético.txt', nombre_interno: key,
        tipo: 'ANTECEDENTE', categoria: 'OTROS', storage_key: key, mime_type: 'text/plain', size_bytes: bytes.length,
        checksum_sha256: checksum, estatus: 'VIGENTE', subido_por_id: user.id } });
      const link = await asActor(() => service.addDocument(actor, property.id, source.id, 'ANTECEDENTE', null, { principal: true }));
      provider.extract.mockImplementation(async document => {
        expect(document.buffer).toEqual(bytes);
        return { proveedor: 'SIMULADO_QA', modelo: 'fixture', tipo_documental: 'ANTECEDENTE', alertas: [],
          campos: [
            { campo: 'folio_real', valor: 'FOLIO-QA-001', pagina: 1, fragmento: 'Folio sintético de prueba', confianza: 'LECTURA_CLARA' },
            { campo: 'calle', valor: 'Calle alternativa', pagina: 1, fragmento: 'Calle alternativa', confianza: 'LECTURA_CLARA' },
            { campo: 'apodo', valor: 'NO ESCRIBIR', pagina: 1, confianza: 'LECTURA_CLARA' },
          ], colindancias: [{ referencia: 'NORTE', medida: '15.50', unidad: 'M', colindante: 'ÁREA COMÚN', pagina: 1, fragmento: 'al norte mide 15.50 M con área común' }] };
      });
      const propose = () => asActor(() => service.proposeFromDocument(actor, property.id, [source.id], randomUUID()));
      const old = await propose();
      expect(old.persisted_master).toBe(false);
      expect(old.propuestas.map(item => item.campo)).not.toContain('apodo');
      await asActor(() => service.updateDocument(actor, property.id, link.id, { vigencia: 'HISTORICO' }));
      const decisions = { calle: 'KEEP', folio_real: 'ACCEPT', colindancias: 'ACCEPT' } as const;
      const accept = (id: string) => asActor(() => service.applyProposal(actor, property.id, id, { expected_version: property.version, decisions }));
      await expect(accept(old.extraccion_id)).rejects.toMatchObject({ code: 'PREDIO_AI_PROPOSAL_STALE' });
      expect((await db.predio.findUniqueOrThrow({ where: { id: property.id } })).folio_real).toBeNull();
      await asActor(() => service.updateDocument(actor, property.id, link.id, { vigencia: 'VIGENTE', es_antecedente_principal: true }));
      await expect(accept(old.extraccion_id)).rejects.toMatchObject({ code: 'PREDIO_AI_PROPOSAL_STALE' });
      const current = await propose();
      expect(current.propuestas.find(item => item.campo === 'colindancias')).toMatchObject({ pagina: 1 });
      const outcomes = await Promise.allSettled([accept(current.extraccion_id), accept(current.extraccion_id)]);
      expect(outcomes.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(outcomes.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'PREDIO_AI_PROPOSAL_STALE' } });
      const reloaded = await asActor(() => service.get(actor, property.id));
      expect(reloaded).toMatchObject({ version: property.version + 1, folio_real: 'FOLIO-QA-001', calle: 'CALLE CONSERVADA', apodo: 'APODO MANUAL QA' });
      expect(reloaded.valor_operacion?.toFixed(2)).toBe('145000.00');
      expect(reloaded.colindancias[0].medida?.toFixed(2)).toBe('15.50');
      expect(await db.auditLog.count({ where: { organization_id: org.id, entidad_id: property.id, accion: 'ACCEPT_PROPERTY_AI_PROPOSAL' } })).toBe(1);
      const type = await db.tipoActo.create({ data: { organization_id: org.id, nombre: 'Compraventa sintética para predios' } });
      const caseRow = await db.expediente.create({ data: { organization_id: org.id, numero_pravia: `EXP-PREDIO-QA-${suffix}`, creador_id: user.id, abogado_id: user.id, tipo_acto_id: type.id } });
      const act = await db.expedienteActo.create({ data: { organization_id: org.id, expediente_id: caseRow.id, tipo_acto_id: type.id,
        created_by: user.id, origen: 'ADICIONAL' } });
      const cases = new ExpedientePrediosService(db);
      const command = { operation: 'LINK' as const, predio_id: property.id, expediente_acto_ids: [act.id], reason: 'Prueba de reutilización' };
      const preview = await asActor(() => cases.preview(actor, caseRow.id, command));
      await asActor(() => cases.apply(actor, caseRow.id, { ...command, preview_fingerprint: preview.fingerprint, idempotency_key: randomUUID() }));
      const reused = await asActor(() => cases.list(actor, caseRow.id));
      expect(reused.data[0].predio).toMatchObject({ id: property.id, folio_real: 'FOLIO-QA-001', calle: 'CALLE CONSERVADA' });
      expect(await asActor(() => service.unlinkDocument(actor, property.id, source.id, 'Retiro del vínculo sintético')))
        .toMatchObject({ master_document_preserved: true });
      expect((await db.predioDocumento.findUniqueOrThrow({ where: { id: link.id } })).estatus).toBe('INACTIVO');
      expect((await db.documento.findUniqueOrThrow({ where: { id: source.id } })).checksum_sha256).toBe(checksum);
      expect(await asActor(() => downloadFile(key))).toEqual(bytes);
    } finally { await db.$disconnect(); }
  }, 45_000);
});
