import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../config/prisma';
import { DECLARANOT_CESACION } from '../domain/declaranotCesacion';
import { relevantSourceFingerprint, semanticHash } from '../domain/complianceH6';
import { downloadFile } from '../storage/storage.service';
import { ComplianceH6Service } from './complianceH6.service';

vi.mock('../config/prisma', () => ({ default: {
  $transaction: vi.fn(), expediente: { findFirst: vi.fn() }, complianceObligation: { findFirst: vi.fn() }, complianceOfficialProduct: { findFirst: vi.fn() },
} }));
vi.mock('../storage/storage.service', () => ({ downloadFile: vi.fn(), uploadFile: vi.fn(), deleteFile: vi.fn() }));
vi.mock('../middleware/auth.middleware', () => ({ expedienteAccessWhere: () => ({ assigned_access_test: true }) }));

const user = { id: 'user', organizationId: 'org' } as NonNullable<Request['user']>;
const bytes = Buffer.from('PRUEBA SINTÉTICA\r\n', 'utf8');
const checksum = createHash('sha256').update(bytes).digest('hex');
const doc = { organization_id: 'org', expediente_id: 'case', tipo: 'H6_AVISO_OFICIAL_GENERADO', estatus: 'VIGENTE', mime_type: 'text/plain', nombre_original: 'sintetico.txt', storage_key: 'private-key', checksum_sha256: checksum, size_bytes: bytes.length };

describe('Archivo generado de H6', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.complianceObligation.findFirst).mockResolvedValue({ id: 'obligation', expediente_id: 'case' } as any);
    vi.mocked(prisma.expediente.findFirst).mockResolvedValue({ id: 'case' } as any);
    vi.mocked(prisma.complianceOfficialProduct.findFirst).mockResolvedValue({ checksum, documento: doc } as any);
    vi.mocked(downloadFile).mockResolvedValue(bytes);
  });

  it('recupera los bytes exactos y exige permiso del expediente y alcance de la organización', async () => {
    await expect(ComplianceH6Service.readOfficialProduct(user, 'obligation', 'product')).resolves.toEqual({ bytes, mimeType: 'text/plain', fileName: 'sintetico.txt', checksum });
    expect(prisma.expediente.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'case', organization_id: 'org', assigned_access_test: true }) }));
    expect(prisma.complianceOfficialProduct.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'product', obligation_id: 'obligation', organization_id: 'org' } }));
  });

  it('no abre almacenamiento si el expediente no está autorizado', async () => {
    vi.mocked(prisma.expediente.findFirst).mockResolvedValue(null);
    await expect(ComplianceH6Service.readOfficialProduct(user, 'obligation', 'product')).rejects.toMatchObject({ code: 'H6_CASE_NOT_FOUND' });
    expect(prisma.complianceOfficialProduct.findFirst).not.toHaveBeenCalled();
    expect(downloadFile).not.toHaveBeenCalled();
  });

  it.each([{ organization_id: 'otra-notaria' }, { expediente_id: 'otro-expediente' }, { estatus: 'RECHAZADO' }, { tipo: 'ACUSE' }])('rechaza la asociación de documento inválida %j', async (change) => {
    vi.mocked(prisma.complianceOfficialProduct.findFirst).mockResolvedValue({ checksum, documento: { ...doc, ...change } } as any);
    await expect(ComplianceH6Service.readOfficialProduct(user, 'obligation', 'product')).rejects.toMatchObject({ code: 'H6_PRODUCT_NOT_FOUND' });
    expect(downloadFile).not.toHaveBeenCalled();
  });

  it('rechaza el cambio de un solo byte y no envía el archivo', async () => {
    const changed = Buffer.from(bytes); changed[0] ^= 1;
    vi.mocked(downloadFile).mockResolvedValue(changed);
    await expect(ComplianceH6Service.readOfficialProduct(user, 'obligation', 'product')).rejects.toMatchObject({ code: 'H6_PRODUCT_STORAGE_MISMATCH' });
  });

  it('devuelve un mensaje recuperable si no encuentra los bytes', async () => {
    vi.mocked(downloadFile).mockRejectedValue(new Error('detalle privado de almacenamiento'));
    await expect(ComplianceH6Service.readOfficialProduct(user, 'obligation', 'product')).rejects.toMatchObject({ code: 'H6_PRODUCT_STORAGE_UNAVAILABLE' });
  });
});

describe('Registro manual de presentación de un formato oficial', () => {
  const evidenceId = 'aaaa0000-0000-4000-8000-000000000001';
  const evidenceInput = { product_id: 'product', presented_at: '2026-11-29T12:00:00Z', external_folio: 'QA-EXT', idempotency_key: 'QA-REGISTER-1', presentation_evidence_id: evidenceId, metadata: { explicit_human_action: true, fabricated_field: true } };
  const fingerprint = relevantSourceFingerprint({ legalSource: { obligation_id: 'obligation' }, officialRevision: { id: 'rev', checksum }, validatedFiche: { id: 'fiche', source_fingerprint: semanticHash([]) }, localValues: {}, sourceManifest: [] });
  const tx = {
    $executeRaw: vi.fn(),
    complianceOfficialProduct: { findFirst: vi.fn() },
    complianceObligation: { findFirst: vi.fn(), update: vi.fn() },
    complianceNoticePresentation: { findFirst: vi.fn(), create: vi.fn() },
    complianceEvidence: { findFirst: vi.fn() },
  };

  beforeEach(() => {
    vi.resetAllMocks(); vi.restoreAllMocks();
    vi.mocked(prisma.complianceObligation.findFirst).mockResolvedValue({ id: 'obligation', expediente_id: 'case' } as any);
    vi.mocked(prisma.expediente.findFirst).mockResolvedValue({ id: 'case' } as any);
    vi.mocked(prisma.$transaction).mockImplementation(((handler: Function) => handler(tx)) as any);
    vi.spyOn(ComplianceH6Service, 'refreshObligationState').mockResolvedValue({} as any);
    vi.spyOn(ComplianceH6Service as any, 'sourceContext').mockResolvedValue({});
    tx.complianceObligation.findFirst.mockResolvedValue({ id: 'obligation', expediente_id: 'case', freshness: 'CURRENT' });
    tx.complianceOfficialProduct.findFirst.mockResolvedValue({ id: 'product', adapter_key: DECLARANOT_CESACION.layout, created_at: new Date('2026-11-29T10:00:00Z'), source_fingerprint: fingerprint,
      fiche_revision_id: 'fiche', ficheRevision: { id: 'fiche', status: 'VALIDATED', official_revision_id: 'rev', source_fingerprint: fingerprint, local_values: {}, officialRevision: { checksum } } });
  });

  it('bloquea si el operador no suministra evidencia y folio', async () => {
    await expect(ComplianceH6Service.registerPresentation(user, 'obligation', { ...evidenceInput, external_folio: null, presentation_evidence_id: null })).rejects.toMatchObject({ code: 'H6_PRESENTATION_EVIDENCE_REQUIRED' });
    expect(tx.complianceNoticePresentation.create).not.toHaveBeenCalled();
  });

  it('restringe la constancia a la misma notaría y obligación y rechaza documentos cambiados', async () => {
    tx.complianceEvidence.findFirst.mockResolvedValue({ id: evidenceId, document_checksum_snapshot: checksum, documento: { checksum_sha256: 'different' } });
    await expect(ComplianceH6Service.registerPresentation(user, 'obligation', evidenceInput)).rejects.toMatchObject({ code: 'H6_PRESENTATION_EVIDENCE_INVALID' });
    expect(tx.complianceEvidence.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: evidenceId, organization_id: 'org', expediente_id: 'case', validation_status: 'VALIDATED', requirement: { obligation_id: { in: ['obligation'] } } }) }));
    expect(tx.complianceNoticePresentation.create).not.toHaveBeenCalled();
    expect(tx.complianceObligation.update).not.toHaveBeenCalled();
  });
});
