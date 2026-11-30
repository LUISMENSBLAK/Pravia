import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Document, Packer, Paragraph } from 'docx';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { runWithActorContext } from '../auth/actorContext';
import { templatesAndFormatsService } from '../services/configurationCatalog.service';
import { ExpedienteArtifactsService, type Exp006Actor } from '../services/expedienteArtifacts.service';
import { extractDocxText } from '../services/docxText';
import { DOCX_MIME } from '../services/functionalDocumentRenderer.service';
import { downloadFile } from '../storage/storage.service';

const enabled = process.env.PRAVIA_INSTITUTION_FORMAT_QA === '1';
const url = 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os';
if (enabled && (process.env.LOCAL_DATABASE_URL !== url || process.env.DATABASE_URL !== url || process.env.PRAVIA_DATABASE_MODE !== 'local'
    || process.env.STORAGE_MODE !== 'local' || process.env.AI_EXTERNAL_ENABLED !== 'false')) throw new Error('Institution QA requires the isolated local database, Storage, and disabled external AI.');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

describe.runIf(enabled)('Formato institucional en PostgreSQL y Storage aislados', () => {
  it('carga, clasifica, mapea, selecciona, genera y conserva el maestro', async () => {
    const db = new PrismaClient({ datasourceUrl: url });
    try {
      const suffix = randomUUID().slice(0, 8);
      const user = await db.user.create({ data: { email: `banco-qa-${suffix}@pravia.test`, password_hash: 'LOCAL_QA_NO_LOGIN', nombre: 'QA', apellido: 'Formato', rol: 'DIRECCION' } });
      const org = await db.organization.create({ data: { name: `QA banco ${suffix}` } });
      const membership = await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
      await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1024n * 1024n,
        total_storage_capacity_bytes: 1024n * 1024n } });
      await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
      const permissions = ['expedientes.read', 'expedientes.write', 'documentos.read', 'documentos.write', 'configuracion.catalogos.read', 'configuracion.plantillas_formatos.manage'];
      const actor: Exp006Actor = { id: user.id, organizationId: org.id, rol: 'DIRECCION', permissions, membershipId: membership.id, sessionId: randomUUID(), scope: 'GLOBAL' };
      const asActor = <T>(work: () => T) => runWithActorContext({ userId: user.id, organizationId: org.id,
        membershipId: membership.id, sessionId: actor.sessionId, role: 'DIRECCION', permissions, scope: 'GLOBAL' }, work);
      const settingsActor = actor as NonNullable<Request['user']>;
      const caseRow = await db.expediente.create({ data: { organization_id: org.id,
        numero_pravia: `EXP-BANCO-QA-${suffix}`, abogado_id: user.id, creador_id: user.id } });
      const bank = await db.catalogoInstitucion.create({ data: { organization_id: org.id, nombre: 'Banco sintético QA', tipo: 'BANCO' } });
      const original = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('EJEMPLAR SINTÉTICO SIN VALIDEZ. Expediente: {{numero}}.')] }] }));
      const artifact = await asActor(() => templatesAndFormatsService.createArtifact(settingsActor, { nombre: 'Formato sintético de banco',
        tipo: 'FORMATO', propietario_tipo: 'INSTITUCION', institucion_id: bank.id, activo: false }, {
        buffer: original, size: original.length, originalname: 'banco_sintetico.docx', mimetype: DOCX_MIME,
      } as Express.Multer.File));
      const master = artifact.versiones[0];
      expect(master.checksum_sha256).toBe(hash(original));
      const activate = (source: string) => asActor(() => templatesAndFormatsService.updateArtifact(settingsActor, artifact.id, {
        activo: true, destinos_funcionales: [{ destino: 'EXPEDIENTE_DOCUMENTO_GENERICO', activo: true, predeterminado: false,
          mapeo_datos_json: { operational_format: { schema_version: 1, versions: { [master.id]: { placeholders: { numero: source } } } } } }],
      }));
      await activate('expediente.numero_pravia');
      const service = new ExpedienteArtifactsService(db);
      expect((await asActor(() => service.manualOptions(actor, caseRow.id))).artifacts).toEqual([]);
      await asActor(() => service.selectInstitutions(actor, caseRow.id, { ids: [bank.id], expected_version: caseRow.version, reason: 'Prueba sintética de asignación' }));
      const available = await asActor(() => service.manualOptions(actor, caseRow.id));
      expect(available.artifacts).toMatchObject([{ id: artifact.id, institution_id: bank.id, owner: 'INSTITUCION' }]);
      await asActor(() => service.selectManual(actor, caseRow.id, { expected_version: available.version, reason: 'Formato sintético propio',
        selections: [{ artifact_id: artifact.id, subject_id: caseRow.id, subject_type: 'EXPEDIENTE' }] }));
      const pending = await db.expedienteArtefactoPendiente.findFirstOrThrow({ where: { expediente_id: caseRow.id, artefacto_id: artifact.id } });
      const preview = await asActor(() => service.generationPreview(actor, caseRow.id, pending.id));
      expect(preview.source_manifest.configured_mapping).toBe(true);
      await activate('expediente.descripcion');
      const request = { expected_version: pending.version, source_revision: preview.source_revision, idempotency_key: randomUUID() };
      await expect(asActor(() => service.generate(actor, caseRow.id, pending.id, request))).rejects.toMatchObject({ code: 'EXP006_GENERATION_SOURCES_STALE' });
      await activate('expediente.numero_pravia');
      const result = await asActor(() => service.generate(actor, caseRow.id, pending.id, request));
      expect(result).toMatchObject({ estado: 'PENDIENTE_REVISION', missing: [], idempotent: false });
      const stored = await db.documento.findUniqueOrThrow({ where: { id: result.document_id } });
      expect((await db.expedienteArtefactoDocumento.findFirstOrThrow({ where: { documento_id: stored.id } })).via).toBe('MAPEO_CONFIGURADO');
      expect((await asActor(() => service.signedUrl(actor, caseRow.id, pending.id))).url).toContain('/api/storage/local?');
      const file = await asActor(() => downloadFile(stored.storage_key));
      expect(hash(file)).toBe(stored.checksum_sha256);
      expect(await extractDocxText(file)).toContain(`EJEMPLAR SINTÉTICO SIN VALIDEZ. Expediente: ${caseRow.numero_pravia}.`);
      expect(await asActor(() => downloadFile(master.storage_key!))).toEqual(original);
      expect((await asActor(() => service.generate(actor, caseRow.id, pending.id, request))).idempotent).toBe(true);

      const role = await db.caracterCompareciente.create({ data: { organization_id: org.id, clave: `QA_BANCO_${suffix}`, nombre: 'Titular sintético' } });
      const parties = [];
      const fixtureSuffix = suffix.slice(0, 3).toUpperCase();
      for (const [label, rfc] of [['QA ANEXO TITULAR ALFA', `QAFA010101${fixtureSuffix}`], ['QA ANEXO TITULAR BETA', `QAFB020202${fixtureSuffix}`]]) {
        const person = await db.compareciente.create({ data: { organization_id: org.id, creado_por_id: user.id, nombre_busqueda: label, tipo_persona: 'FISICA' } });
        await db.personaFisica.create({ data: { organization_id: org.id, compareciente_id: person.id, nombre: label, nombre_completo_calculado: label, rfc } });
        const relation = await db.expedienteCompareciente.create({ data: { organization_id: org.id, expediente_id: caseRow.id,
          compareciente_id: person.id, caracter_id: role.id, creado_por_id: user.id } });
        parties.push({ label, rfc, relationId: relation.id });
      }
      const individualOriginal = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('ANEXO INDIVIDUAL SINTÉTICO SIN VALIDEZ. {{titular}} | {{rfc}}.')] }] }));
      const individual = await asActor(() => templatesAndFormatsService.createArtifact(settingsActor, { nombre: 'Anexo de titular sintético',
        tipo: 'FORMATO', propietario_tipo: 'INSTITUCION', institucion_id: bank.id, activo: false }, {
        buffer: individualOriginal, size: individualOriginal.length, originalname: 'banco_titular_sintetico.docx', mimetype: DOCX_MIME,
      } as Express.Multer.File));
      const pinned = individual.versiones[0];
      await asActor(() => templatesAndFormatsService.updateArtifact(settingsActor, individual.id, {
        activo: true, destinos_funcionales: [{ destino: 'EXPEDIENTE_DOCUMENTO_GENERICO', activo: true, predeterminado: false,
          mapeo_datos_json: { operational_format: { schema_version: 1, versions: { [pinned.id]: { placeholders: { titular: 'nombre_busqueda', rfc: 'rfc' } } } } } }],
      }));
      const perPartyOptions = await asActor(() => service.manualOptions(actor, caseRow.id));
      expect(perPartyOptions.subjects).toEqual(expect.arrayContaining(parties.map((party) => ({ id: party.relationId, type: 'COMPARECIENTE', name: party.label }))));
      await asActor(() => service.selectManual(actor, caseRow.id, {
        expected_version: perPartyOptions.version, reason: 'Separación de titulares sintéticos',
        selections: parties.map((party) => ({ artifact_id: individual.id, subject_id: party.relationId, subject_type: 'COMPARECIENTE' })),
      }));
      for (const party of parties) {
        const personalPending = await db.expedienteArtefactoPendiente.findFirstOrThrow({ where: { expediente_id: caseRow.id, artefacto_id: individual.id, sujeto_id: party.relationId } });
        const personalPreview = await asActor(() => service.generationPreview(actor, caseRow.id, personalPending.id));
        const personalResult = await asActor(() => service.generate(actor, caseRow.id, personalPending.id, {
          expected_version: personalPending.version, source_revision: personalPreview.source_revision, idempotency_key: randomUUID(),
        }));
        const generated = await db.documento.findUniqueOrThrow({ where: { id: personalResult.document_id } });
        const bytes = await asActor(() => downloadFile(generated.storage_key));
        const text = await extractDocxText(bytes);
        const other = parties.find((item) => item.relationId !== party.relationId)!;
        expect(hash(bytes)).toBe(generated.checksum_sha256);
        expect(text).toContain(party.label);
        expect(text).toContain(party.rfc);
        expect(text).not.toContain(other.label);
        expect(text).not.toContain(other.rfc);
        expect((await asActor(() => service.signedUrl(actor, caseRow.id, personalPending.id))).url).toContain('/api/storage/local?');
      }
      expect(await asActor(() => downloadFile(pinned.storage_key!))).toEqual(individualOriginal);
    } finally { await db.$disconnect(); }
  }, 60_000);
});
