import { apiRequest } from '../../services/api/client';
import type { PropertyAIReview, PropertyForm, PropertyImportableDocument, PropertyListItem, PropertyRecord } from './properties.types';

export type PropertyPdfIndex = {
  total_pages: number | null; processed_pages: number; complete: boolean; next_page: number | null; pages_to_review: number[];
  matches: Array<{ label: string; identifier: string | null; snippet: string; page: number; method: 'NATIVE' | 'OCR'; confirmedIdentifierMatch: boolean }>;
  next_result_after_page: number | null;
};
const pdfIndexPath = (id: string, documentId: string) => `/predios/${encodeURIComponent(id)}/documentos/${encodeURIComponent(documentId)}/indice`;

export const propertiesService = {
  list(search = '', signal?: AbortSignal) { const params = new URLSearchParams({ search, limit: '50' }); return apiRequest<{ data: PropertyListItem[] }>(`/predios?${params}`, { signal }); },
  listDrafts(signal?: AbortSignal) { return apiRequest<{ data: PropertyListItem[] }>('/predios/borradores', { signal }).then((payload) => payload.data); },
  startDraft(key: string) { return apiRequest<{ data: PropertyRecord }>('/predios/borradores', { method: 'POST', headers: { 'Idempotency-Key': key } }).then((payload) => payload.data); },
  get(id: string, signal?: AbortSignal) { return apiRequest<{ data: PropertyRecord }>(`/predios/${encodeURIComponent(id)}`, { signal }).then((payload) => payload.data); },
  create(input: PropertyForm) { return apiRequest<{ data: PropertyRecord }>('/predios', { method: 'POST', body: JSON.stringify(input) }).then((payload) => payload.data); },
  update(id: string, input: PropertyForm) { return apiRequest<{ data: PropertyRecord }>(`/predios/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }).then((payload) => payload.data); },
  uploadDocument(id: string, file: File, tipo: string, observaciones = '', options: { vigencia?: 'VIGENTE' | 'HISTORICO'; principal?: boolean } = {}) {
    const body = new FormData(); body.set('file', file); body.set('tipo', tipo); body.set('vigencia', options.vigencia || 'VIGENTE'); body.set('es_antecedente_principal', String(Boolean(options.principal))); if (observaciones) body.set('observaciones', observaciones);
    return apiRequest<{ data: PropertyRecord }>(`/predios/${encodeURIComponent(id)}/documentos`, { method: 'POST', body }).then((payload) => payload.data);
  },
  documentUrl(id: string, documentId: string) { return apiRequest<{ url: string }>(`/predios/${encodeURIComponent(id)}/documentos/${encodeURIComponent(documentId)}/url`); },
  pdfIndex(id: string, documentId: string, q = '', after = 0, signal?: AbortSignal) {
    const params = new URLSearchParams({ q, after: String(after) });
    return apiRequest<{ data: PropertyPdfIndex }>(`${pdfIndexPath(id, documentId)}?${params}`, { signal }).then(payload => payload.data);
  },
  advancePdfIndex(id: string, documentId: string, retryPage?: number) {
    return apiRequest<{ data: { indexed: number } }>(pdfIndexPath(id, documentId), { method: 'POST', body: JSON.stringify({ retry_page: retryPage }) }).then(payload => payload.data);
  },
  updateDocument(id: string, linkId: string, input: { vigencia?: 'VIGENTE' | 'HISTORICO'; es_antecedente_principal?: boolean; tipo_vinculo?: string }) { return apiRequest<{ data: PropertyRecord }>(`/predios/${encodeURIComponent(id)}/documentos/vinculos/${encodeURIComponent(linkId)}`, { method: 'PATCH', body: JSON.stringify(input) }).then((payload) => payload.data); },
  unlinkDocument(id: string, documentId: string, reason: string) { return apiRequest<{ success: true; master_document_preserved: true }>(`/predios/${encodeURIComponent(id)}/documentos/${encodeURIComponent(documentId)}/desvincular`, { method: 'POST', body: JSON.stringify({ reason }) }); },
  expedienteDocuments(id: string, expedienteId: string, signal?: AbortSignal) { return apiRequest<{ data: PropertyImportableDocument[] }>(`/predios/${encodeURIComponent(id)}/expedientes/${encodeURIComponent(expedienteId)}/documentos`, { signal }).then((payload) => payload.data); },
  importExpedienteDocument(id: string, expedienteId: string, expedienteDocumentoId: string, tipo: string, principal = false) { return apiRequest<{ data: PropertyRecord }>(`/predios/${encodeURIComponent(id)}/expedientes/${encodeURIComponent(expedienteId)}/documentos/importar`, { method: 'POST', body: JSON.stringify({ expediente_documento_id: expedienteDocumentoId, tipo, es_antecedente_principal: principal }) }).then((payload) => payload.data); },
  propose(id: string, documentIds: string[], pageSelection?: Record<string, string>) {
    const idempotencyKey = crypto.randomUUID();
    return apiRequest<{ data: PropertyAIReview }>(`/predios/${encodeURIComponent(id)}/extracciones/preview`, {
      method: 'POST', headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ documento_ids: documentIds, idempotency_key: idempotencyKey, ...(pageSelection ? { page_selection: pageSelection } : {}) }),
    }).then((payload) => payload.data);
  },
  applyProposal(id: string, extractionId: string, expectedVersion: number, decisions: Record<string, 'ACCEPT' | 'KEEP'>) {
    return apiRequest<{ data: PropertyRecord }>(`/predios/${encodeURIComponent(id)}/extracciones/${encodeURIComponent(extractionId)}/aplicar`, { method: 'POST', body: JSON.stringify({ expected_version: expectedVersion, decisions }) }).then((payload) => payload.data);
  },
};
