/** Offline acceptance checks for the two opt-in identity QA batches from
 * 2026-12-04. Never opens a database or calls an AI provider. No personal
 * values, private paths or checksums are printed, including on failure. */
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { cotejarIneCurp } from '../src/domain/ineCurpCotejo';
import { consolidatePartyDocuments, documentedPartyName, partyDocumentSources, resolvePartyAddresses } from '../src/domain/partyDocumentPolicy';
import { consolidateExtractedFields } from '../src/domain/documentExtraction';
import type { extraerMultiplesDocumentos } from '../src/services/openaiDocument.service';

async function replay(batch: 's'|'j') {
  const dir = await realpath(process.env.QA_REVIEW_DIR || '.');
  if (!/^\/(?:private\/)?tmp\/pravia-document-review-[\w-]+$/.test(dir)) throw Error('PRIVATE_QA_DIR_REQUIRED');
  const manifest: {mode:string; documents:Array<{path:string;type?:string}>} = JSON.parse(await readFile(path.join(dir,batch+'.json'),'utf8'));
  const snapshot: {originals:Array<{id:string;sha256:string}>; result:Awaited<ReturnType<typeof extraerMultiplesDocumentos>>}
    = JSON.parse(await readFile(path.join(dir,batch+'.result.json'),'utf8'));
  const count = batch === 's' ? 6 : 3;
  if (manifest.mode !== 'IDENTITY' || manifest.documents.length !== count || snapshot.originals.length !== count) throw Error('BATCH_MISMATCH');
  const downloads = await realpath('/Users/15indicado/Downloads');
  const docs = await Promise.all(manifest.documents.map(async (d,index) => {
    const file = await realpath(d.path), id = 'source-'+(index+1), ref = snapshot.originals[index];
    if (path.dirname(file) !== downloads || ref.id !== id || createHash('sha256').update(await readFile(file)).digest('hex') !== ref.sha256) throw Error('ORIGINAL_MISMATCH');
    return {documentoId:id, nombreOriginal:path.basename(file), tipoDocumento:d.type || 'OTRO'};
  }));
  const r=snapshot.result, sources=partyDocumentSources(docs,r.tipos_documentales);
  const checked=cotejarIneCurp(r.campos,{ine:r.documentos_ine,supporting:r.curp_cotejo_sources});
  const c=consolidatePartyDocuments(checked.fields,sources,'FISICA');
  const addresses=resolvePartyAddresses((r.domicilios_detectados || []).filter(a=>!c.excludedDocumentIds.includes(a.documento_id || '')),
    sources,Boolean(c.proposals.nombre_completo),Boolean(r.errores?.length),documentedPartyName(c.values),'FISICA');
  const proposals={...c.proposals,...consolidateExtractedFields(addresses.fields).proposals};
  const expected=batch==='s' ? [6,4,5,3,4] : [3,1,2,3,1];
  const fields=['nombre','rfc','curp','dom_particular_calle','dom_fiscal_calle'] as const;
  const checks:Record<string,boolean>=Object.fromEntries(fields.map((f,i)=>[f,proposals[f]?.documento_id==='source-'+expected[i]]));
  const fiscalId='source-'+expected[4];
  const noProof=resolvePartyAddresses((r.domicilios_detectados || []).filter(a=>a.documento_id===fiscalId || (batch==='s' && a.documento_id==='source-2')),
    sources,false,false,documentedPartyName(c.values),'FISICA');
  const fiscalFallback=noProof.fields.find(field=>field.campo==='dom_particular_calle');
  checks.fiscal_fallback_marked=Boolean(fiscalFallback && fiscalFallback.documento_id===fiscalId &&
    fiscalFallback.fuente==='CSF (domicilio fiscal)' && fiscalFallback.confianza==='LECTURA_DUDOSA');
  console.log(JSON.stringify({batch,originals_verified:count,source_checks:checks}));
  if (Object.values(checks).some(v=>!v)) process.exitCode=1;
}
Promise.resolve().then(()=>replay('s')).then(()=>replay('j')).catch(()=>{console.error('No se pudo verificar el lote privado.');process.exitCode=1;});
