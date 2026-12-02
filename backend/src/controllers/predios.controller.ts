import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import { DOCUMENT_UPLOAD_MAX_BYTES } from '../config/uploadLimits';
import type { Request, Response } from 'express';
import prisma from '../config/prisma';
import { PredioError, PrediosService } from '../services/predios.service';
import { deleteFile, getSignedUrl, uploadFile } from '../services/supabase.service';
import { canonicalUploadedDocumentMime } from '../services/documentUploadValidation';

const service = new PrediosService(prisma);
export const uploadPredioDocumentoMulter = multer({ storage: multer.memoryStorage(), limits: { fileSize: DOCUMENT_UPLOAD_MAX_BYTES, files: 1 } });

const actor = (req: Request) => {
  if (!req.user) throw new PredioError(401, 'AUTH_REQUIRED', 'Inicia sesión para continuar.');
  return req.user;
};
const respondError = (res: Response, error: unknown) => {
  if (error instanceof PredioError) return res.status(error.status).json({ code: error.code, error: error.message });
  const code = (error as { code?: string })?.code;
  if (code === 'P2002') return res.status(409).json({ code: 'PREDIO_DUPLICATE_IDENTIFIER', error: 'Ya existe un inmueble con ese identificador registral o catastral.' });
  return res.status(500).json({ code: 'PREDIO_OPERATION_FAILED', error: 'No fue posible completar la operación del inmueble.' });
};

export const listPredios = async (req: Request, res: Response) => {
  try { return res.json(await service.list(actor(req), String(req.query.search || ''), Number(req.query.limit || 30))); }
  catch (error) { return respondError(res, error); }
};
export const listPredioDrafts = async (req: Request, res: Response) => {
  try { return res.json({ data: await service.listDrafts(actor(req)) }); }
  catch (error) { return respondError(res, error); }
};
export const startPredioDraft = async (req: Request, res: Response) => {
  try {
    const user = actor(req);
    const draft = await service.startDraft(user, req.header('Idempotency-Key'));
    return res.status(draft.created ? 201 : 200).json({ data: await service.get(user, draft.id) });
  } catch (error) {
    // Tenant isolation can hide an existing row from Prisma while the primary key
    // still rejects its reuse. Never return another tenant's collision details.
    if ((error as { code?: string })?.code === 'P2002') {
      return respondError(res, new PredioError(403, 'PREDIO_ACCESS_DENIED', 'No tienes acceso a este borrador.'));
    }
    return respondError(res, error);
  }
};
export const getPredio = async (req: Request, res: Response) => {
  try { return res.json({ data: await service.get(actor(req), req.params.id) }); }
  catch (error) { return respondError(res, error); }
};
export const createPredio = async (req: Request, res: Response) => {
  try { const user = actor(req); const created = await service.create(user, req.body || {}); return res.status(201).json({ data: await service.get(user, created.id) }); }
  catch (error) { return respondError(res, error); }
};
export const updatePredio = async (req: Request, res: Response) => {
  try { const user = actor(req); await service.update(user, req.params.id, req.body || {}, req.body?.expected_version, req.body?.confirmar_borrador === true); return res.json({ data: await service.get(user, req.params.id) }); }
  catch (error) { return respondError(res, error); }
};

export const uploadPredioDocumento = async (req: Request, res: Response) => {
  let storageKey: string | null = null;
  let documentId: string | null = null;
  let linked = false;
  try {
    const user = actor(req);
    await service.get(user, req.params.id);
    const file = req.file;
    if (!file) throw new PredioError(400, 'PREDIO_DOCUMENT_REQUIRED', 'Selecciona un documento.');
    let canonicalMime: string;
    try { canonicalMime = canonicalUploadedDocumentMime(file); }
    catch (error) { throw new PredioError(400, 'PREDIO_DOCUMENT_TYPE_INVALID', error instanceof Error ? error.message : 'Carga un PDF, imagen o documento Word compatible.'); }
    const ext = path.extname(file.originalname).toLowerCase() || '.bin';
    storageKey = `organizations/${user.organizationId}/documentos/${crypto.randomUUID()}${ext}`;
    await uploadFile(file.buffer, storageKey, canonicalMime);
    const document = await prisma.documento.create({ data: {
      organization_id: user.organizationId, nombre_original: file.originalname, nombre_interno: storageKey, storage_key: storageKey,
      tipo: String(req.body.tipo || 'DOCUMENTO_INMUEBLE').slice(0, 120), categoria: 'OTROS', mime_type: canonicalMime, size_bytes: file.size,
      checksum_sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'),
      observaciones: String(req.body.observaciones || '').trim() || null, subido_por_id: user.id,
    } });
    documentId = document.id;
    await service.addDocument(user, req.params.id, document.id, req.body.tipo || 'DOCUMENTO_INMUEBLE', req.body.observaciones, { vigencia: req.body.vigencia === 'HISTORICO' ? 'HISTORICO' : 'VIGENTE', principal: req.body.es_antecedente_principal === 'true' });
    linked = true;
    return res.status(201).json({ data: await service.get(user, req.params.id) });
  } catch (error) {
    if (!linked && documentId) await prisma.documento.deleteMany({ where: { id: documentId } }).catch(() => undefined);
    if (!linked && storageKey) await deleteFile(storageKey).catch(() => undefined);
    return respondError(res, error);
  }
};

export const getPredioDocumentoUrl = async (req: Request, res: Response) => {
  try {
    const property = await service.get(actor(req), req.params.id);
    const link = property.documentos.find((item) => item.documento_id === req.params.documentoId && item.estatus === 'ACTIVO');
    if (!link) throw new PredioError(404, 'PREDIO_DOCUMENT_NOT_FOUND', 'El documento ya no está vinculado a este inmueble.');
    return res.json({ url: await getSignedUrl(link.documento.storage_key) });
  } catch (error) { return respondError(res, error); }
};

export const unlinkPredioDocumento = async (req: Request, res: Response) => {
  try {
    return res.json(await service.unlinkDocument(actor(req), req.params.id, req.params.documentoId, String(req.body?.reason || '')));
  } catch (error) { return respondError(res, error); }
};

export const proposePredioFromDocument = async (req: Request, res: Response) => {
  try {
    const ids = Array.isArray(req.body?.documento_ids) ? req.body.documento_ids.map(String) : [String(req.body?.documento_id || '')];
    const idempotencyKey = String(req.header('Idempotency-Key') || req.body?.idempotency_key || '').trim();
    return res.json({ data: await service.proposeFromDocument(actor(req), req.params.id, ids, idempotencyKey, req.body?.page_selection) });
  }
  catch (error) { return respondError(res, error); }
};
export const applyPredioProposal = async (req: Request, res: Response) => {
  try { const user = actor(req); await service.applyProposal(user, req.params.id, req.params.extraccionId, req.body || {}); return res.json({ data: await service.get(user, req.params.id) }); }
  catch (error) { return respondError(res, error); }
};

export const getPredioPdfIndex = async (req: Request, res: Response) => {
  try {
    const after = req.query.after === undefined ? 0 : Number(req.query.after);
    if (!Number.isInteger(after) || after < 0 || after > 400) throw new PredioError(400, 'PREDIO_INDEX_PAGE_INVALID', 'El cursor de resultados no es válido.');
    return res.json({ data: await service.getPdfIndex(actor(req), req.params.id, req.params.documentoId, typeof req.query.q === 'string' ? req.query.q : '', after) });
  } catch (error) { return respondError(res, error); }
};

export const advancePredioPdfIndex = async (req: Request, res: Response) => {
  try { return res.json({ data: await service.advancePdfIndex(actor(req), req.params.id, req.params.documentoId, req.body?.retry_page) }); }
  catch (error) { return respondError(res, error); }
};

export const updatePredioDocumento = async (req: Request, res: Response) => {
  try { await service.updateDocument(actor(req), req.params.id, req.params.linkId, req.body || {}); return res.json({ data: await service.get(actor(req), req.params.id) }); }
  catch (error) { return respondError(res, error); }
};

export const listPredioExpedienteDocuments = async (req: Request, res: Response) => {
  try { return res.json({ data: await service.listExpedienteDocuments(actor(req), req.params.id, req.params.expedienteId) }); }
  catch (error) { return respondError(res, error); }
};

export const importPredioExpedienteDocument = async (req: Request, res: Response) => {
  try {
    const user = actor(req); const result = await service.importExpedienteDocument(user, req.params.id, req.params.expedienteId, String(req.body?.expediente_documento_id || ''), String(req.body?.tipo || 'ANTECEDENTE'), Boolean(req.body?.es_antecedente_principal));
    return res.status(result.idempotent ? 200 : 201).json({ data: await service.get(user, req.params.id), import: result });
  } catch (error) { return respondError(res, error); }
};
