import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { Request, Response } from 'express';
import { Document, Packer, Paragraph } from 'docx';
import { describe, expect, it, vi } from 'vitest';
import { runWithActorContext } from '../auth/actorContext';
import { analizarProyectoConIA, updateProyectoVersion } from '../controllers/proyectos.controller';
import { projectGenerationService } from '../services/projectGeneration.service';
import { projectRepository } from '../services/projectRepository.service';
import { projectTemplateAssignmentService } from '../services/projectTemplateAssignment.service';
import { templatesAndFormatsService } from '../services/configurationCatalog.service';
import { DOCX_MIME } from '../services/functionalDocumentRenderer.service';
import { downloadFile, uploadFile } from '../storage/storage.service';

const adapter = vi.hoisted(() => ({ review: vi.fn() }));
vi.mock('../services/openaiDocument.service', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/openaiDocument.service')>(), analizarProyectoNotarialConOpenAI: adapter.review,
}));

const url = 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os';
const enabled = process.env.PRAVIA_PROJECT_REVIEW_CONTRACT_QA === '1';
if (enabled && (process.env.DATABASE_URL !== url || process.env.LOCAL_DATABASE_URL !== url || process.env.PRAVIA_DATABASE_MODE !== 'local'
    || process.env.STORAGE_MODE !== 'local' || process.env.AI_EXTERNAL_ENABLED !== 'false')) throw new Error('Review QA requires the isolated local database, Storage, and disabled external IA.');

const checksum = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const docx = (line: string) => Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(line)] }] }));

describe.runIf(enabled)('Proyecto · ciclo independiente con PostgreSQL, Storage y adaptador simulado', () => {
  it('guarda el reporte para los bytes revisados y exige nuevo cotejo cuando se reabre el proyecto', async () => {
    const db = new PrismaClient({ datasourceUrl: url });
    try {
      adapter.review.mockReset();
      const suffix = randomUUID().slice(0, 8);
      const org = await db.organization.create({ data: { name: `QA Proyección independiente ${suffix}` } });
      const user = await db.user.create({ data: { email: `project-review-qa-${suffix}@pravia.test`, nombre: 'QA', apellido: 'Proyecto', rol: 'DIRECCION', activo: true, password_hash: 'LOCAL_QA_NO_LOGIN' } });
      const membership = await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
      await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
      await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
      const permissions = ['expedientes.read', 'expedientes.write', 'documentos.read', 'documentos.write', 'ia.execute', 'configuracion.plantillas_formatos.manage'];
      const sessionId = randomUUID();
      const actor = { id: user.id, organizationId: org.id, rol: 'DIRECCION', permissions, membershipId: membership.id, sessionId, scope: 'GLOBAL' } as NonNullable<Request['user']>;
      const asActor = <T>(work: () => T) => runWithActorContext({ userId: user.id, organizationId: org.id, membershipId: membership.id,
        sessionId, role: 'DIRECCION', permissions, scope: 'GLOBAL' }, work);
      const act = await db.tipoActo.create({ data: { organization_id: org.id, nombre: 'Compraventa sintética' } });
      const caseRow = await db.expediente.create({ data: { organization_id: org.id, abogado_id: user.id, creador_id: user.id,
        tipo_acto_id: act.id, numero_pravia: `EXP-REVIEW-QA-${suffix}` } });
      const source = await docx('Fuente sintética sin validez. No acredita la superficie.');
      const storageKey = `organizations/${org.id}/qa/${randomUUID()}.docx`;
      await asActor(() => uploadFile(source, storageKey, DOCX_MIME));
      const sourceRow = await db.documento.create({ data: { organization_id: org.id, expediente_id: caseRow.id, nombre_original: 'Fuente sintética.docx',
        nombre_interno: storageKey, storage_key: storageKey, tipo: 'ANTECEDENTE', categoria: 'PROYECTO', mime_type: DOCX_MIME,
        size_bytes: source.length, subido_por_id: user.id, checksum_sha256: checksum(source),
        datos_extraidos: { project_template_values: { 'qa.superficie': 'SUPERFICIE SIN CONFIRMAR' } } } });
      await db.expedienteDocumento.create({ data: { organization_id: org.id, expediente_id: caseRow.id, documento_id: sourceRow.id, tipo_vinculo: 'FUENTE_PROYECTO',
        creado_por_id: user.id, source_key: `QA:FUENTE_PROYECTO:${sourceRow.id}` } });
      const template = await docx('BORRADOR DE QA SIN VALIDEZ. {{expediente.folio}}. Superficie: {{qa.superficie}}.');
      const draft = await asActor(() => projectGenerationService.generateFromManualTemplate(actor, caseRow.id, {
        idempotency_key: randomUUID(), source_document_ids: [sourceRow.id], confirmed_values: { 'qa.superficie': 'NO VINCULAR' },
      }, { buffer: template, originalname: 'Machote QA.docx', mimetype: DOCX_MIME } as Express.Multer.File, true));
      expect(draft).toMatchObject({ pending_count: 1, version: { review_status: 'PENDING' } });
      expect(adapter.review).not.toHaveBeenCalled();
      const versionId = draft.version!.id;
      const persisted = await db.documento.findUniqueOrThrow({ where: { id: versionId } });
      const initial = await asActor(() => downloadFile(persisted.storage_key));
      let payload: any;
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn((value) => { payload = value; return res; }) } as unknown as Response;
      const call = (handler: (req: Request, response: Response) => Promise<unknown>, body: Record<string, unknown>, id = versionId) => {
        vi.mocked(res.status).mockClear();
        return asActor(() => handler({ params: { id: caseRow.id, versionId: id }, user: actor, body, get: () => undefined } as unknown as Request, res));
      };
      await call(updateProyectoVersion, { accion: 'MARCAR_FINAL' });
      expect(res.status).toHaveBeenLastCalledWith(409);
      expect(payload.code).toBe('PROJECT_REVIEW_REQUIRED_FOR_APPROVAL');
      adapter.review.mockImplementation(async (word, sources, context, baseline) => {
        expect(word.buffer).toEqual(initial);
        expect(sources.map((item: any) => item.documentoId)).toEqual([sourceRow.id]);
        expect(context.indicaciones).toBe('Revisa la superficie.');
        expect(baseline.buffer).toEqual(template);
        return { proveedor: 'SIMULADO_QA', modelo: 'fixture', observaciones: [], areas_revision: [], documentos_no_leidos: [],
          resumen_ejecutivo: 'SIMULACIÓN QA: no acredita superficie.' };
      });
      const request = { idempotency_key: randomUUID(), project_version_id: versionId, source_document_ids: [sourceRow.id], instructions: 'Revisa la superficie.' };
      await call(analizarProyectoConIA, request);
      expect(res.status).toHaveBeenLastCalledWith(201);
      expect(payload.proyecto_version_id).toBe(versionId);
      const reportId = payload.id;
      const report = await db.documento.findUniqueOrThrow({ where: { id: reportId } });
      expect(checksum(await asActor(() => downloadFile(report.storage_key)))).toBe(report.checksum_sha256);
      expect((await asActor(() => projectRepository.getVersion(caseRow.id, versionId)))?.record.review_status).toBe('COMPLETED');
      expect(await asActor(() => downloadFile(persisted.storage_key))).toEqual(initial);
      await call(analizarProyectoConIA, request);
      expect(payload).toMatchObject({ id: reportId, idempotent: true });
      expect(adapter.review).toHaveBeenCalledTimes(1);
      await call(updateProyectoVersion, { accion: 'MARCAR_FINAL' });
      expect(payload).toMatchObject({ id: versionId, es_version_final: true });
      await call(analizarProyectoConIA, { ...request, idempotency_key: randomUUID() });
      expect(payload.code).toBe('PROJECT_VALIDATED_REOPEN_REQUIRED');
      expect(adapter.review).toHaveBeenCalledTimes(1);
      await call(updateProyectoVersion, { accion: 'REABRIR' });
      expect(res.status).toHaveBeenLastCalledWith(201);
      expect(payload).toMatchObject({ es_version_final: false, review_status: 'PENDING' });
      const nextId = payload.id;
      await call(updateProyectoVersion, { accion: 'MARCAR_FINAL' }, nextId);
      expect(payload.code).toBe('PROJECT_REVIEW_REQUIRED_FOR_APPROVAL');
      const master = await asActor(() => templatesAndFormatsService.createArtifact(actor, {
        nombre: 'Machote editable sintético', tipo: 'PLANTILLA', propietario_tipo: 'ORGANIZACION', organization_id: org.id, activo: true,
      }, { buffer: template, size: template.length, originalname: 'Máster QA.docx', mimetype: DOCX_MIME } as Express.Multer.File));
      const pinned = master.versiones[0];
      await asActor(() => projectTemplateAssignmentService.assign(actor, { actId: act.id, artifactId: master.id, versionId: pinned.id }));
      const assigned = await asActor(() => projectGenerationService.generate(actor, caseRow.id, {
        idempotency_key: randomUUID(), template_version_id: pinned.id,
      }, { draftOnly: true }));
      expect(assigned).toMatchObject({ pending_count: 1, version: { review_status: 'PENDING', template_version_id: pinned.id }, template: { exclusive: false } });
      expect(await asActor(() => downloadFile(pinned.storage_key!))).toEqual(template);
      expect(adapter.review).toHaveBeenCalledTimes(1);
      expect(await db.aiUsageEvent.count({ where: { organization_id: org.id } })).toBe(0);
    } finally { await db.$disconnect(); }
  }, 90_000);
});
