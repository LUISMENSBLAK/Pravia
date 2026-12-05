import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { readDocumentAnalysisZip } from './documentAnalysisZip';

type DocumentOrigin = { tipo?: string; datos_extraidos?: unknown };
const asObject = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** EXP-006 sets this metadata server-side at generation/upload. Do not
 * decide independence from a user-controlled filename or HTML/Word text. */
export function isPraviaGeneratedPartyEvidence(document: DocumentOrigin) {
  const metadata = asObject(document.datos_extraidos);
  if (document.tipo === 'FICHA_EXPEDIENTE') return metadata?.source === 'CFG-002';
  if (document.tipo !== 'EXP006_PLANTILLA_FORMATO') return false;
  const via = asObject(metadata?.exp006)?.via;
  return via === 'IA' || via === 'MAPEO_CONFIGURADO';
}

export async function independentPartyEvidence<T extends { buffer: Buffer; nombreOriginal: string; mimeType: string }>(
  db: Pick<PrismaClient, 'documento'|'auditLog'>, organizationId: string, inputs: T[],
) {
  const hashes = new Map<T, string[]>();
  const sha256 = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');
  for (const input of inputs) {
    if (/(?:pdf|wordprocessingml)/i.test(input.mimeType)) hashes.set(input, [sha256(input.buffer)]);
    else if (/zip/i.test(input.mimeType) || /\.zip$/i.test(input.nombreOriginal)) {
      // Reuse the bounded reader. If an archive cannot be inspected, the
      // extraction path will reject it using its usual file validation.
      const entries = await readDocumentAnalysisZip(input.buffer).catch(() => []);
      const nested = entries.filter(entry => /(?:pdf|wordprocessingml)/i.test(entry.mimeType)).map(entry => sha256(entry.buffer));
      if (nested.length) hashes.set(input, nested);
    }
  }
  if (!hashes.size) return { accepted: inputs, ignored: [] as T[] };
  const matching = await db.documento.findMany({
    where: { organization_id: organizationId, tipo: { in: ['EXP006_PLANTILLA_FORMATO', 'FICHA_EXPEDIENTE'] },
      checksum_sha256: { in: [...new Set([...hashes.values()].flat())] } },
    select: { tipo: true, datos_extraidos: true, checksum_sha256: true },
  });
  const generated = new Set(matching.filter(isPraviaGeneratedPartyEvidence).map(document => document.checksum_sha256));
  // Standalone party forms are streamed, not added to an expediente. Match
  // only tenant-scoped server audit digests, including renamed ZIP entries.
  if(db.auditLog?.findMany){
    const prior=await db.auditLog.findMany({where:{organization_id:organizationId,accion:'PARTY_FORM_GENERATED',entidad:'Compareciente',
      OR:[...new Set([...hashes.values()].flat())].map(hash=>({valores_nuevos:{path:['checksum_salida'],equals:hash}}))},select:{valores_nuevos:true}});
    for(const log of prior){
      const digest=asObject(log.valores_nuevos)?.checksum_salida;
      if(typeof digest==='string')generated.add(digest);
    }
  }
  const ignored = inputs.filter(input => hashes.get(input)?.some(hash => generated.has(hash)));
  return { accepted: inputs.filter(input => !ignored.includes(input)), ignored };
}

export const generatedOriginNotice = (name: string) => /\.zip$/i.test(name)
  ? `${name}: contiene un formato generado por PRAVIA. Retíralo del ZIP y vuelve a adjuntar los originales.`
  : `${name}: no se usó como fuente porque PRAVIA generó el formato con datos del sistema.`;
