import type { MoralStructureExtraction as Structure } from '../services/openaiDocument.service';
import {sameIssuer} from './corporateIssuer';

export const structureTopics = ['accionistas', 'administracion', 'poderes', 'vigilancia', 'beneficiarios_controladores','admision_extranjeros'] as const;
export type Topic = typeof structureTopics[number];
export type CorporateCut = { tema:Topic; sociedad:string; fecha_acuerdo:string; documento_id:string; pagina:number; estado:'RESULTANTE_COMPLETO'|'PARCIAL'|'ANTERIOR'; fragmento:string };
type Row = Structure['accionistas'|'administracion'|'beneficiarios_controladores'][number];
function rowsFor(p:Structure,topic:Exclude<Topic,'admision_extranjeros'>):Row[]{
  if(topic==='accionistas'||topic==='beneficiarios_controladores')return p[topic]||[];
  return (p.administracion||[]).filter(r=>(r.tema||'administracion')===topic);
}
export function currentClause<T extends {campo:string;documento_id?:string}>(fields:T[],structure?:Structure){
  const cuts=structure?.cortes?.filter(c=>c.tema==='admision_extranjeros')||[];
  const active=cuts.filter(c=>c.estado!=='ANTERIOR').sort((a,b)=>b.fecha_acuerdo.localeCompare(a.fecha_acuerdo));
  const latest=active[0];
  const safe=latest && latest.estado==='RESULTANTE_COMPLETO' && sameIssuer(structure?.cortes?.map(c=>c.sociedad)||[],structure?.denominaciones||[]) &&
    !structure?.faltantes.some(m=>m.startsWith('Revisar vigencia de admision_extranjeros')) &&
    !cuts.some(c=>(c.documento_id===latest.documento_id && (c.fecha_acuerdo!==latest.fecha_acuerdo || c.estado!==latest.estado)) ||
      (c.fecha_acuerdo===latest.fecha_acuerdo && c.estado!=='ANTERIOR' && c.documento_id!==latest.documento_id));
  return fields.filter(f=>f.campo!=='admision_extranjeros'||(safe && f.documento_id===latest.documento_id));
}
const text = (s:unknown): s is string => typeof s === 'string' && s.trim().length > 0;
function supported(c:CorporateCut, submitted?:ReadonlySet<string>) {
  if (!text(c.sociedad) || !text(c.documento_id) || !text(c.fragmento) ||
      !Number.isSafeInteger(c.pagina) || c.pagina < 1 || (submitted && !submitted.has(c.documento_id)) ||
      !['RESULTANTE_COMPLETO','PARCIAL','ANTERIOR'].includes(c.estado) || !/^\d{4}-\d{2}-\d{2}$/.test(c.fecha_acuerdo)) return false;
  const date = new Date(c.fecha_acuerdo+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === c.fecha_acuerdo;
}

/** Reconcile by issuer + topic + date of agreement, never by upload order. */
export function reconcileCorporateTimeline(items:Array<Structure|undefined>, submitted?:ReadonlySet<string>):Structure|undefined {
  const parts = items.filter((v):v is Structure => !!v);
  if (!parts.length) return undefined;
  const cuts = parts.flatMap(p=>p.cortes || []);
  const merged:Structure = { accionistas:[],administracion:[],beneficiarios_controladores:[],
    cortes:cuts.filter(c=>c && supported(c,submitted)), cadena_incompleta:parts.some(p=>p.cadena_incompleta),
    personas_por_identificar:[...new Set(parts.flatMap(p=>p.personas_por_identificar || []))],
    faltantes:[...new Set(parts.flatMap(p=>p.faltantes || []))] };
  merged.denominaciones=parts.flatMap(p=>p.denominaciones||[]).filter(l=>!submitted||submitted.has(l.documento_id));
  merged.copias_corroboradas=parts.flatMap(p=>p.copias_corroboradas||[]).filter(c=>supported(c,submitted));
  merged.acuerdos_documentales=[...new Map(parts.flatMap(p=>p.acuerdos_documentales||[]).filter(a=>!submitted||submitted.has(a.documento_id)).map(a=>[JSON.stringify(a),a])).values()];
  const oneCompany=sameIssuer(merged.cortes!.map(c=>c.sociedad),merged.denominaciones);
  for (const topic of structureTopics) {
    if(topic==='admision_extranjeros'){
      if(cuts.some(c=>c?.tema===topic && !supported(c,submitted))){merged.faltantes.push('Revisar vigencia de admision_extranjeros: falta evidencia fechada.');merged.cadena_incompleta=true;}
      continue;
    }
    const readings = parts.filter(p => rowsFor(p,topic).length || p.cortes?.some(c=>c?.tema===topic));
    const assign=(rows:Row[])=>{
      if(topic==='accionistas'||topic==='beneficiarios_controladores') Object.assign(merged,{[topic]:rows});
      else merged.administracion.push(...rows as Structure['administracion']);
    };
    if (!readings.length) continue;
    const prefix = 'Revisar vigencia de '+topic+': ';
    const datedPrefix = 'Estado documental de '+topic+': ';
    merged.faltantes=merged.faltantes.filter(m=>!m.startsWith(datedPrefix));
    const block = (reason:string,dated=false) => { merged.cadena_incompleta=true; merged.faltantes.push((dated?datedPrefix:prefix)+reason); };
    const relevant = cuts.filter(c=>c?.tema===topic);
    if (merged.faltantes.some(m=>m.startsWith(prefix))) continue;
    if (!relevant.length && !submitted && readings.length===1 && readings[0].cortes === undefined) {
      assign(rowsFor(readings[0],topic)); continue; // pre-timeline stored proposal
    }
    if (!oneCompany || !readings.every(p=>p.cortes?.some(c=>c?.tema===topic)) || !relevant.every(c=>supported(c,submitted))) {
      block('sociedad, fecha o referencia documental no acreditadas.'); continue;
    }
    const active = relevant.filter(c=>c.estado!=='ANTERIOR').sort((a,b)=>b.fecha_acuerdo.localeCompare(a.fecha_acuerdo));
    if (!active.length) { block('sólo consta un antecedente histórico.',true); continue; }
    const latest = active.filter(c=>c.fecha_acuerdo===active[0].fecha_acuerdo);
    // Notarial copies can reproduce a dated council resolution verbatim.
    // Never use this exception for ownership, voting rights or powers.
    if((topic==='administracion'||topic==='vigilancia') && new Set(latest.map(c=>c.documento_id)).size>1){
      const norm=(s:string)=>s.toUpperCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/[^A-Z0-9]+/g,' ').trim();
      const sets=latest.map(c=>{
        const refs=relevant.filter(k=>k.documento_id===c.documento_id && k!==c);
        if(c.estado!=='RESULTANTE_COMPLETO'||refs.some(k=>k.estado!=='ANTERIOR'||k.pagina===c.pagina))return null;
        const occurrences=readings.filter(p=>p.cortes?.includes(c));
        if(occurrences.length!==1)return null;
        const rows=occurrences[0].administracion.filter(r=>(r.tema||'administracion')===topic && r.documento_id===c.documento_id);
        if(!rows.length||rows.some(r=>!text(r.nombre)||!text(r.cargo)||!text(r.organo)||!Number.isSafeInteger(r.pagina)||r.pagina<1||!('pagina_corte' in r)||r.pagina_corte!==c.pagina))return null;
        const keys=rows.map(r=>JSON.stringify([norm(r.nombre),norm(r.cargo),norm(r.organo)])).sort();
        if(new Set(keys).size!==keys.length)return null;
        return {key:JSON.stringify(keys),rows,doc:c.documento_id};
      });
      if(sets.every(s=>s!==null) && new Set(sets.map(s=>s!.key)).size===1){
        const chosen=sets.sort((a,b)=>a!.doc.localeCompare(b!.doc))[0]!;
        // Retain the other citations for audit without treating them as
        // independent appointments when a checkpoint is reconciled again.
        const copies=latest.filter(c=>c.documento_id!==chosen.doc);
        merged.copias_corroboradas.push(...copies);
        merged.cortes=merged.cortes!.filter(c=>!copies.includes(c));
        assign(chosen.rows);continue;
      }
      block('las versiones contemporáneas no acreditan el mismo órgano y los mismos cargos.',true);continue;
    }
    const doc = latest[0].documento_id;
    const competing=relevant.filter(c=>c.documento_id===doc && !latest.includes(c));
    const anchorPages=new Set(latest.map(c=>c.pagina));
    const anchored=competing.length>0;
    if (anchorPages.size!==1 || !latest.every(c=>c.estado==='RESULTANTE_COMPLETO' && c.documento_id===doc) ||
        (anchored && competing.some(c=>c.estado!=='ANTERIOR'||anchorPages.has(c.pagina)))) {
      block('acuerdo parcial, concurrente o con más de un estado en la misma escritura.',true); continue;
    }
    const selections = readings.filter(p=>p.cortes?.some(c=>c.tema===topic && c.documento_id===doc && c.fecha_acuerdo===latest[0].fecha_acuerdo))
      .map(p=>{
        const rows=rowsFor(p,topic).filter(r=>r?.documento_id===doc);
        // A dated cut alone cannot identify rows from multiple tables in
        // the same instrument. Legacy output without row anchors stays held.
        if(anchored && rows.some(r=>!('pagina_corte' in r) || !Number.isSafeInteger(r.pagina_corte)))return [];
        return rows.filter(r=>!('pagina_corte' in r)||anchorPages.has(Number(r.pagina_corte)));
      });
    const rowKey=(r:Row)=>JSON.stringify(Object.entries(r).filter(([k])=>k!=='fuente' && k!=='pagina').sort(([a],[b])=>a.localeCompare(b)));
    if (!selections.length || selections.some(rows=>!rows.length || rows.some(r=>!text(r.nombre)||!Number.isSafeInteger(r.pagina)||r.pagina<1)) ||
        new Set(selections.map(rows=>JSON.stringify([...new Set(rows.map(rowKey))].sort()))).size!==1) {
      // This deficiency belongs to this dated instrument. It must still
      // block here, but cannot veto an independently evidenced later change.
      block('las lecturas no acreditan un único cuadro con integrantes y páginas de origen.',true); continue;
    }
    assign([...new Map(selections[0].map(r=>[rowKey(r),r])).values()]);
  }
  merged.faltantes=[...new Set(merged.faltantes)];
  return merged;
}
