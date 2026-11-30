import type { Request } from 'express';
import { Prisma } from '@prisma/client';
import { serializeAssistantDocumentContext } from '../domain/assistantDocumentContext';
import { assistantImageForAnalysis } from './assistantImage.service';
import prisma from '../config/prisma';
import { assistantConversationService } from './assistantConversation.service';
import { extraerMultiplesDocumentos, type AIUsageMetrics, type DocumentExtractionResult } from './openaiDocument.service';
import { CHAT_DOCUMENT_EXTRACTION_REVISION, chatDocumentReuseKey, DocumentarySourceError, verifyDocumentaryBytes } from '../domain/documentarySource';
import { readDocumentAnalysisZip } from './documentAnalysisZip';

type AuthUser = NonNullable<Request['user']>;

function storedExtraction(result: DocumentExtractionResult, metadata?: Record<string, unknown>) {
  return {
    schema_version: CHAT_DOCUMENT_EXTRACTION_REVISION,
    proveedor: result.proveedor,
    modelo: result.modelo,
    resumen_ejecutivo: result.resumen_ejecutivo,
    campos: result.campos,
    contenido_documental: result.contenido_documental || [],
    alertas: result.alertas,
    domicilios_detectados: result.domicilios_detectados,
    actividades_economicas: result.actividades_economicas,
    regimenes: result.regimenes,
    errores: result.errores || [],
    trazabilidad: metadata,
  };
}

function contextFromExtraction(name: string, extraction: any) {
  return {
    archivo: name,
    resumen: String(extraction?.resumen_ejecutivo || '').slice(0, 2_000),
    contenido_documental: (Array.isArray(extraction?.contenido_documental) ? extraction.contenido_documental : []).slice(0, 10),
    domicilios_detectados: (Array.isArray(extraction?.domicilios_detectados) ? extraction.domicilios_detectados : []).slice(0, 6),
    actividades_economicas: (Array.isArray(extraction?.actividades_economicas) ? extraction.actividades_economicas : []).slice(0, 10),
    regimenes: (Array.isArray(extraction?.regimenes) ? extraction.regimenes : []).slice(0, 10),
    campos: (Array.isArray(extraction?.campos) ? extraction.campos : []).slice(0, 40).map((field: any) => ({
      campo: String(field?.campo || '').slice(0, 100),
      valor: String(field?.valor || '').slice(0, 500),
      confianza: String(field?.confianza || '').slice(0, 40),
      pagina: Number.isFinite(Number(field?.pagina)) ? Number(field.pagina) : undefined,
      fragmento: String(field?.fragmento || '').slice(0, 300) || undefined,
    })),
    alertas: (Array.isArray(extraction?.alertas) ? extraction.alertas : []).slice(0, 20).map((value: unknown) => String(value).slice(0, 300)),
    errores: (Array.isArray(extraction?.errores) ? extraction.errores : []).slice(0, 20).map((value: any) => ({ archivo: String(value.nombre || '').slice(0,180), aviso: String(value.error || 'Lectura incompleta').slice(0,300) })),
    trazabilidad: extraction?.trazabilidad ? { source: extraction.trazabilidad.source, extracted_at: extraction.trazabilidad.extracted_at,
      original_checksum_verified: extraction.trazabilidad.original_checksum_verified } : undefined,
  };
}

async function documentsFromZip(buffer: Buffer, attachmentId: string) {
  const entries = await readDocumentAnalysisZip(buffer);
  return entries.map(({ buffer: content, mimeType, name }, index) => ({ buffer: content, mimeType,
    tipoDocumento: 'ADJUNTO_ZIP_CONVERSACION', documentoId: `${attachmentId}:${index + 1}`, nombreOriginal: name }));
}

export async function prepareAssistantAttachmentContext(
  user: AuthUser,
  conversationId: string,
  rawIds: unknown,
  operationId: string,
): Promise<{ context?: string; usages: AIUsageMetrics[]; facts?: Array<{ field: string; value: string; confidence?: string; attachmentId: string }> }> {
  const ids = [...new Set((Array.isArray(rawIds) ? rawIds : []).map((value) => String(value)).filter(Boolean))].slice(0, 6);
  if (!ids.length) return { usages: [] };
  const usages: AIUsageMetrics[] = [];
  const contexts: unknown[] = [];
  const facts: Array<{ field: string; value: string; confidence?: string; attachmentId: string }> = [];

  for (const attachmentId of ids) {
    let acquired: Awaited<ReturnType<typeof assistantConversationService.attachmentBuffer>>;
    try { acquired = await assistantConversationService.attachmentBuffer(user, conversationId, attachmentId); }
    catch (error) {
      if (!(error instanceof DocumentarySourceError)) throw error;
      contexts.push({ estado: 'NO_PROCESADO', aviso: `${error.message} No infieras datos de este archivo.` });
      continue;
    }
    const { attachment, buffer } = acquired;
    if (attachment.mime_type.startsWith('audio/')) {
      contexts.push({
        archivo: attachment.original_name,
        tipo: 'AUDIO',
        transcripcion: attachment.transcription || 'Audio adjunto sin transcripción confirmada.',
      });
      continue;
    }

    const evidence = acquired.evidence || verifyDocumentaryBytes(buffer, {});
    const reuseKey = chatDocumentReuseKey({ organizationId: user.organizationId, conversationId, attachmentId: attachment.id,
      documentId: attachment.documento_id || null, sha256: evidence.sha256, mime: attachment.mime_type, name: attachment.original_name,
      source: attachment.source || null });
    let extraction = attachment.extraction as any;
    if (!extraction || extraction.schema_version !== CHAT_DOCUMENT_EXTRACTION_REVISION || extraction.trazabilidad?.reuse_key !== reuseKey) {
      try {
        const documents = attachment.mime_type === 'application/zip'
          ? await documentsFromZip(buffer, attachment.id)
          : [{
            buffer,
            mimeType: attachment.mime_type,
            tipoDocumento: 'ADJUNTO_CONVERSACION',
            documentoId: attachment.documento_id || attachment.id,
            nombreOriginal: attachment.original_name,
          }];
        const analysisDocuments = await Promise.all(documents.map(async document => ({ ...document, ...await assistantImageForAnalysis(document.buffer, document.mimeType) })));
        const result = await extraerMultiplesDocumentos(analysisDocuments, {
          actor: { userId: user.id, organizationId: user.organizationId, membershipId: user.membershipId,
            role: user.rol, permissions: user.permissions, scope: user.scope, sessionId: user.sessionId },
          idempotencyKey: `${operationId}:attachment:${attachment.id}`,
          traceId: `${operationId}:attachment:${attachment.id}`,
          purpose: 'CHAT',
        });
        usages.push(...(result.usos || (result.uso ? [result.uso] : [])));
        extraction = storedExtraction(result, {
          attachment_id: attachment.id,
          documento_id: attachment.documento_id || null,
          source: attachment.source,
          extracted_at: new Date().toISOString(),
          requested_by: user.id,
          organization_id: user.organizationId,
          reuse_key: reuseKey,
          source_sha256: evidence.sha256,
          original_checksum_verified: evidence.originalChecksumVerified,
          files_analyzed: documents.map((item) => item.nombreOriginal),
          derivatives: analysisDocuments.filter((item, index) => item.mimeType !== documents[index].mimeType).map(item => ({ source: item.nombreOriginal, analysis_mime: item.mimeType, original_preserved: true })),
        });
        if (!result.errores?.length) await prisma.assistantAttachment.update({
          where: { id: attachment.id, organization_id: user.organizationId, conversation_id: conversationId, archived_at: null },
          data: { extraction: extraction as Prisma.InputJsonValue },
        });
      } catch (error: any) {
        const code = typeof error?.code === 'string' && /^[A-Z0-9_]{3,80}$/.test(error.code) ? error.code : 'DOCUMENT_EXTRACTION_FAILED';
        console.error(JSON.stringify({ type: 'assistant_attachment_extraction_failed', code, error_name: error?.name || 'Error', operation_id: operationId, attachment_id: attachment.id }));
        contexts.push({
          archivo: attachment.original_name,
          estado: 'NO_PROCESADO',
          aviso: 'No fue posible extraer el contenido. No infieras datos de este archivo.',
          motivo: code === 'AI_BALANCE_EXHAUSTED' ? 'El saldo IA no alcanza para esta extracción.' : code === 'AI_EXTERNAL_DISABLED' ? 'El procesamiento IA está deshabilitado.' : 'La lectura no terminó. Puedes reintentar; no es necesario crear datos a mano ni asumirlos.',
        });
        continue;
      }
    }
    contexts.push(contextFromExtraction(attachment.original_name, extraction));
    for (const field of (Array.isArray(extraction?.campos) ? extraction.campos : []).slice(0, 80)) {
      const name = String(field?.campo || '').trim().toLocaleLowerCase('es-MX').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      const value = String(field?.valor || '').trim().slice(0, 2_000);
      if (name && value) facts.push({ field: name, value, confidence: String(field?.confianza || '').slice(0, 40) || undefined, attachmentId: attachment.id });
    }
  }

  return {
    context: serializeAssistantDocumentContext(contexts),
    usages,
    facts,
  };
}
