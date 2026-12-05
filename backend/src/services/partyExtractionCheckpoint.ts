import type { DocumentExtractionResult, DocumentoParaExtraccion } from './openaiDocument.service';
import { currentClause,reconcileCorporateTimeline } from '../domain/corporateTimeline';

export const EXTRACTION_CHECKPOINT_KEY = '_ia_checkpoint_v2';
type Profile = 'FISICA' | 'MORAL';
type Source = { id: string; sha256?: string | null; tipo_documento: string };
type Checkpoint = { profile: Profile; sources: Array<Source & { complete: boolean }>; result: DocumentExtractionResult };

export function privateCheckpoint(draft: unknown) {
  const { [EXTRACTION_CHECKPOINT_KEY]: _checkpoint, _ia_checkpoint_v1: _obsolete, ...visible } =
    (draft && typeof draft === 'object' && !Array.isArray(draft) ? draft : {}) as Record<string, unknown>;
  return visible;
}

export function loadPartyCheckpoint(draft: unknown, profile: Profile, current: Source[]): Checkpoint | undefined {
  const prior = (draft as Record<string, unknown> | null)?.[EXTRACTION_CHECKPOINT_KEY] as Checkpoint | undefined;
  if (!prior || prior.profile !== profile || !prior.sources?.length || !Array.isArray(prior.result?.campos)) return;
  const byId = new Map(current.map(source => [source.id, source]));
  // A reclassification, replacement, archival or deselection invalidates the
  // checkpoint. Never use evidence from a different set of active originals.
  if (prior.sources.some(source => {
    const active = byId.get(source.id);
    return !active || active.sha256 !== source.sha256 || active.tipo_documento !== source.tipo_documento;
  })) return;
  return prior;
}

const unique = <T>(a: T[] = [], b: T[] = []) => [...new Map([...a, ...b].map(value => [JSON.stringify(value), value])).values()];

export function combinePartyCheckpoint(prior: DocumentExtractionResult | undefined, next: DocumentExtractionResult | undefined): DocumentExtractionResult {
  if (!prior || !next) return (prior || next)!;
  const previousIne = prior.identificadores_ine, currentIne = next.identificadores_ine;
  const conflictingIne = previousIne && currentIne && (['cic','ocr'] as const).some(key => previousIne[key] && currentIne[key] && previousIne[key] !== currentIne[key]);
  const a = prior.estructura_persona_moral, b = next.estructura_persona_moral;
  const structure=reconcileCorporateTimeline([a,b]);
  return {
    ...next,
    campos: currentClause(unique(prior.campos, next.campos),structure),
    lecturas_descartadas: unique(prior.lecturas_descartadas, next.lecturas_descartadas),
    tipos_documentales: unique(prior.tipos_documentales, next.tipos_documentales),
    domicilios_detectados: unique(prior.domicilios_detectados, next.domicilios_detectados),
    actividades_economicas: unique(prior.actividades_economicas, next.actividades_economicas),
    regimenes: unique(prior.regimenes, next.regimenes),
    documentos_ine: unique(prior.documentos_ine, next.documentos_ine),
    documentos_curp: unique(prior.documentos_curp, next.documentos_curp),
    documentos_csf: unique(prior.documentos_csf, next.documentos_csf),
    curp_cotejo_sources: unique(prior.curp_cotejo_sources, next.curp_cotejo_sources),
    identificadores_ine: conflictingIne ? undefined : currentIne?.cic && currentIne?.ocr ? currentIne : previousIne || currentIne,
    estructura_persona_moral: structure,
  };
}

export function makePartyCheckpoint(profile: Profile, current: Source[], used: Array<Pick<DocumentoParaExtraccion, 'documentoId'>>, completed: Set<string>, result: DocumentExtractionResult): Checkpoint {
  const included = new Set(used.map(doc => doc.documentoId));
  // Keep the evidence needed to consolidate; not the full OCR transcription,
  // previous error text or billing details. Never expose this checkpoint to clients.
  const { contenido_documental: _text, uso: _usage, usos: _usages, errores: _errors, resumen_ejecutivo: _summary, ...rest } = result;
  return { profile, sources: current.filter(source => included.has(source.id)).map(source => ({
    id: source.id, sha256: source.sha256, tipo_documento: source.tipo_documento, complete: completed.has(source.id),
  })), result: { ...rest, alertas: [] } };
}
