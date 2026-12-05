import type {DocumentExtractionResult} from '../services/openaiDocument.service';

/** The provider reports a disposition for each physical page. This is a
 * consistency check, not independent proof of the accuracy of its reading. */
export type PageManifest = {documento_id:string; leidas:number[]; sin_contenido:number[]; no_analizadas:number[]};
export function auditCorporatePages(total:number|null,id:string,entries:PageManifest[],citations:number[],transcriptions:ReadonlyArray<{page:number;text:string}>=[],confirmedFolios:ReadonlySet<number>=new Set()):string|null {
  if (!total || !Number.isSafeInteger(total) || total<1) return 'No se pudo determinar el número de páginas del original.';
  const rows=entries.filter(e=>e?.documento_id===id);
  if(rows.length!==1)return 'Falta un reporte único de cobertura del documento.';
  const {leidas,sin_contenido,no_analizadas}=rows[0];
  if(![leidas,sin_contenido,no_analizadas].every(Array.isArray)) return 'El reporte de páginas está incompleto.';
  const all=[...leidas,...sin_contenido,...no_analizadas];
  if(all.some(p=>!Number.isSafeInteger(p)||p<1||p>total)||new Set(all).size!==all.length)return 'El reporte contiene páginas duplicadas o fuera del original.';
  const seen=new Set(all), unread=new Set(no_analizadas.filter(p=>!confirmedFolios.has(p)||citations.includes(p)));
  for(let p=1;p<=total;p++)if(!seen.has(p))unread.add(p);
  if(unread.size)return 'Páginas pendientes de analizar: '+[...unread].sort((a,b)=>a-b).join(', ')+'.';
  // Legible sentences contradict a "blank" claim. An empty OCR result,
  // conversely, is not proof of a blank page (a seal or diagram is possible).
  const blanks=new Set(sin_contenido);
  const contradictory=transcriptions.filter(p=>blanks.has(p.page)&&(p.text.match(/\p{L}{3,}/gu)?.length||0)>=15);
  if(contradictory.length)return 'Páginas declaradas en blanco con texto detectado; requieren cotejo: '+contradictory.map(p=>p.page).join(', ')+'.';
  const read=new Set(leidas);
  if(citations.some(p=>!read.has(p)))return 'Una cita societaria remite a una página no leída o fuera del original.';
  return null;
}
export function holdCorporateState(result:DocumentExtractionResult,errors:ReadonlyArray<{error:string}>):DocumentExtractionResult {
  if(!errors.length)return result;
  const warning='Vigencia societaria pendiente: hay documentos o páginas sin verificar. No se propone una estructura actual hasta revisar el conjunto.';
  return {...result,campos:result.campos.filter(f=>f.campo!=='admision_extranjeros'),alertas:[...new Set([...result.alertas,warning])],
    estructura_persona_moral:{accionistas:[],administracion:[],beneficiarios_controladores:[],personas_por_identificar:[],cortes:[],
      cadena_incompleta:true,faltantes:[...new Set([warning,...errors.map(e=>e.error)])]}};
}
