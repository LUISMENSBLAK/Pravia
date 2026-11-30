import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertDocumentarySourceScope, chatDocumentReuseKey, verifyDocumentaryBytes } from './documentarySource';

const original = Buffer.from('Fuente sintética A');
const digest = createHash('sha256').update(original).digest('hex');
describe('Integridad y reutilización del original documental', () => {
  it('coteja los bytes y distingue una huella comprobada de una huella calculada en registros históricos', () => {
    expect(verifyDocumentaryBytes(original, { sha256: digest.toUpperCase(), sizeBytes: original.length })).toEqual({ sha256: digest, sizeBytes: original.length, originalChecksumVerified: true });
    expect(verifyDocumentaryBytes(original, { sha256: null })).toMatchObject({ sha256: digest, originalChecksumVerified: false });
  });
  it.each([{ sha256: 'f'.repeat(64) }, { sizeBytes: original.length - 1 }, { sha256: 'sha inválido' }])('bloquea una referencia inconsistente %j', expected => {
    expect(() => verifyDocumentaryBytes(original, expected)).toThrow(expect.objectContaining({ code: 'DOCUMENT_INTEGRITY_MISMATCH' }));
  });
  it('rechaza documentos vacíos, sustitutos y propietarios contradictorios', () => {
    for (const bytes of [Buffer.alloc(0), Buffer.from('DOCUMENTO_FALLBACK')]) expect(() => verifyDocumentaryBytes(bytes, {})).toThrow(expect.objectContaining({ code: 'DOCUMENT_BYTES_EMPTY' }));
    expect(() => assertDocumentarySourceScope('notaría A', 'notaría B')).toThrow(expect.objectContaining({ code: 'DOCUMENT_SOURCE_SCOPE' }));
  });
  it('no reutiliza entre notaría, conversación, documento, contenido ni configuración', () => {
    const input = { organizationId: 'tenant', conversationId: 'conversation', attachmentId: 'attach', documentId: 'document', sha256: digest, mime: 'text/plain', name: 'sintetico.txt', source: 'OFFICIAL_DOCUMENT' };
    const base = chatDocumentReuseKey(input, {});
    expect(chatDocumentReuseKey(input, {})).toBe(base);
    for (const patch of [{ organizationId: 'otros' }, { conversationId: 'otro' }, { documentId: 'otro' }, { sha256: 'f'.repeat(64) }]) expect(chatDocumentReuseKey({ ...input, ...patch }, {})).not.toBe(base);
    expect(chatDocumentReuseKey(input, { AI_IDENTITY_LOCAL_ONLY: 'true' })).not.toBe(base);
  });
});
