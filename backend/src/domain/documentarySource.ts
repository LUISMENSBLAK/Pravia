import { createHash } from 'node:crypto';

export class DocumentarySourceError extends Error {
  constructor(readonly code: 'DOCUMENT_BYTES_EMPTY' | 'DOCUMENT_INTEGRITY_MISMATCH' | 'DOCUMENT_SOURCE_SCOPE', message: string) { super(message); }
}

export function assertDocumentarySourceScope(owner: string, recordedOwner?: string | null) {
  // Older documents can be unowned internally; the caller must still enforce the authorized record/link.
  if (recordedOwner != null && recordedOwner !== owner) throw new DocumentarySourceError('DOCUMENT_SOURCE_SCOPE', 'El documento no pertenece a esta notaría.');
}

export function verifyDocumentaryBytes(bytes: Buffer, expected: { sha256?: string | null; sizeBytes?: number | null }) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.subarray(0, 18).toString('ascii') === 'DOCUMENTO_FALLBACK') {
    throw new DocumentarySourceError('DOCUMENT_BYTES_EMPTY', 'El original está vacío o no es un archivo disponible para lectura.');
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if ((expected.sizeBytes != null && expected.sizeBytes !== bytes.length)
      || (expected.sha256 != null && !/^[a-f0-9]{64}$/i.test(expected.sha256))
      || (expected.sha256 != null && expected.sha256.toLowerCase() !== sha256)) {
    throw new DocumentarySourceError('DOCUMENT_INTEGRITY_MISMATCH', 'Los bytes no coinciden con el original registrado. No se analizaron ni se modificó el documento.');
  }
  return { sha256, sizeBytes: bytes.length, originalChecksumVerified: expected.sha256 != null };
}

// Explicit schema/extractor revision; increment when a material prompt, parser or normalization changes.
export const CHAT_DOCUMENT_EXTRACTION_REVISION = 'PRAVIA_CHAT_DOCUMENT_V4';

export function chatDocumentReuseKey(input: { organizationId: string; conversationId: string; attachmentId: string; documentId: string | null; sha256: string; mime: string; name: string; source: string | null }, env = process.env) {
  return createHash('sha256').update(JSON.stringify([
    CHAT_DOCUMENT_EXTRACTION_REVISION, 'CHAT', input.organizationId, input.conversationId, input.attachmentId,
    input.documentId, input.sha256, input.mime, input.name, input.source,
    env.OPENAI_DOCUMENT_MODEL || env.AI_DOCUMENT_MODEL || '', env.OPENAI_ESCALATION_MODEL || '',
    env.OPENAI_DOCUMENT_REASONING_EFFORT || '', env.AI_IDENTITY_LOCAL_ONLY || '',
  ])).digest('hex');
}
