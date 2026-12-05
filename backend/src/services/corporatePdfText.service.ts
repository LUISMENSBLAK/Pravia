import path from 'node:path';
import {PDFParse} from 'pdf-parse';
import {createWorker,PSM} from 'tesseract.js';
import {createCanvas,loadImage} from '@napi-rs/canvas';

// A literal assertion introducing a table can be followed by headers in
// a different order in the PDF text layer. Require the assertion AND every
// proposed holder and its share counts on that same physical page.
export function corroboratedCapitalTable(page:string,quote:string,rows:ReadonlyArray<{nombre:string;acciones_partes:string}>){
  const norm=(s:string)=>s.toUpperCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/[^A-Z0-9]+/g,' ').trim();
  const prefix=quote.split(/:\s*(?:ACCIONISTAS|CAPITAL FIJO)/iu)[0];
  // Ignore the money column and the totals: neither proves share counts.
  const table=page.slice(page.search(/\bACCIONISTAS\b/iu)).split(/\bTOTAL\b/iu)[0];
  const body=norm(table.replace(/\$\s*[\d,.]+/g,' FINIMPORTE ').replace(/(?<=\d),(?=\d{3}\b)/g,''));
  if((body.match(/\bFINIMPORTE\b/g)||[]).length!==rows.length)return false;
  if(prefix===quote||!/(capital social).{0,30}(?:integrado|conformado)/iu.test(prefix)||!corroboratedCorporateQuote(page,prefix)||!body.includes('ACCIONISTAS')||!body.includes('IMPORTE')||rows.length<2)return false;
  const names=rows.map(r=>norm(r.nombre).replace(/ (?:S A DE C V|SA DE CV)$/,''));
  if(new Set(names).size!==names.length)return false;
  const indices=names.map(n=>(' '+body+' ').indexOf(' '+n+' '));
  if(indices.some((n,i)=>n<0 || names[i].length<6))return false;
  return rows.every((r,i)=>{
    const start=indices[i]+names[i].length;
    const end=Math.min(start+120,...indices.filter(n=>n>indices[i]));
    const part=body.slice(start,end).split('FINIMPORTE')[0];
    const counts=r.acciones_partes.match(/\d{1,3}(?:,\d{3})+|\d+/g)||[];
    const actual=part.match(/\b\d+\b/g)||[];
    return counts.length>0 && actual.length===counts.length && counts.every((n,j)=>actual[j]===n.replace(/,/g,''));
  });
}

// Recover missing headings only as local navigation evidence. A second OCR
// reading does not replace the transcription or certify a current appointment.
const ordinals=['PRIMERO','SEGUNDO','TERCERO','CUARTO','QUINTO','SEXTO','SEPTIMO','OCTAVO','NOVENO','DECIMO'];
export function missingOrdinal(previous:string,current:string){
  const numbers=(s:string)=>[...s.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase().matchAll(/\bACUERDO\s+([A-Z]+)\b/g)].map(m=>ordinals.indexOf(m[1])).filter(n=>n>=0);
  const a=numbers(previous).at(-1),b=numbers(current)[0];
  return a!==undefined && b===a+2?ordinals[a+1]:undefined;
}
export async function recoverOrdinals(parser:PDFParse,pages:ReadonlyArray<{page:number;text:string}>){
  const result:{page:number;text:string}[]=[];
  const missing=pages.flatMap((p,i)=>{
    const gap=i && pages[i-1].page+1===p.page && missingOrdinal(pages[i-1].text,p.text);
    return gap?[{page:p.page,gap}]:[];
  }).slice(0,2);
  if(!missing.length)return result;
  const worker=await createWorker('spa',1,{langPath:path.join(path.dirname(require.resolve('@tesseract.js-data/spa')),'4.0.0_best_int'),cacheMethod:'none'});
  try{
    await worker.setParameters({tessedit_pageseg_mode:PSM.SINGLE_BLOCK});
    const dims=(await parser.getInfo({parsePageInfo:true})).pages;
    for(const {page,gap} of missing){
      const dim=dims.find(d=>d.pageNumber===page);
      if(!dim||!(dim.width>0&&dim.height>0))continue;
      const shot=(await parser.getScreenshot({partial:[page],scale:Math.min(3,1850/Math.max(dim.width,dim.height)),imageDataUrl:false,imageBuffer:true})).pages[0];
      if(shot?.pageNumber!==page||!shot.data?.length)continue;
      const raw=(await worker.recognize(Buffer.from(shot.data))).data.text.replace(/\s+/g,' ');
      const hit=[...raw.matchAll(/\bACUERDO\s+([A-ZÉ]+)\b/giu)].find(m=>m[1].normalize('NFD').replace(/\p{M}/gu,'').toUpperCase()===gap);
      if(hit)result.push({page,text:raw.slice(hit.index,hit.index!+690).split(/(?<=.)\bACUERDO\s+/iu)[0]});
    }
  }finally{await worker.terminate();}
  return result;
}

// Independent corroboration only for an explicitly folio-like OCR result
// AND a single small marginal ink region on a mostly white, upright original.
// Failure, a seal, scattered text, an unreadable scan or a cited page stays pending.
export async function marginalFolioOnly(bytes:Buffer,ocr:string){
  if(!/^(?:N[Oº°9.]?\s*)?\d{1,7}$/iu.test(ocr.trim()))return false;
  const image=await loadImage(bytes),w=image.width,h=image.height;
  if(w<500 || h<700 || h<=w || w*h>4e6)return false;
  const ctx=createCanvas(w,h).getContext('2d');ctx.drawImage(image,0,0);
  const rgba=ctx.getImageData(0,0,w,h).data,size=24,nx=Math.ceil(w/size),tiles=new Uint16Array(nx*Math.ceil(h/size));let strong=0;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=4*(y*w+x);if(rgba[i+3]!==255)return false;
    const v=Math.min(rgba[i],rgba[i+1],rgba[i+2]);
    if(v<148)strong++;if(v<229)tiles[Math.floor(y/size)*nx+Math.floor(x/size)]++;
  }
  const marks=Array.from(tiles.keys()).filter(i=>tiles[i]>=7);
  if(strong<6||strong>w*h*.001||!marks.length||marks.length>16)return false;
  const xs=marks.map(i=>(i%nx)*size),ys=marks.map(i=>Math.floor(i/nx)*size);
  return Math.min(...ys)>h*.67 && Math.max(...ys)-Math.min(...ys)<h*.045 && Math.max(...xs)-Math.min(...xs)<w*.17;
}

/** Supplement (never replace) the complete original. No cache of private
 * text. Per-batch character and page limits bound memory and provider input. */
export function corroboratedCorporateQuote(page:string,quote:string) {
  const words=(s:string)=>s.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').match(/[a-z0-9]+/g)||[];
  const literal=words(quote),body=' '+words(page).join(' ')+' ';
  if(literal.length<3)return false;
  const width=Math.min(literal.length,4);
  let matches=0;
  for(let i=0;i<=literal.length-width;i++)if(body.includes(' '+literal.slice(i,i+width).join(' ')+' '))matches++;
  return matches/(literal.length-width+1)>=0.5;
}

/** Reading aid only. Select the most useful operative pages, never a new
 * source or an automatic declaration that the last table is in force. */
export function corporateVisualPages(pages:ReadonlyArray<{page:number;text:string}>){
  const scored=pages.map(p=>{
    const t=p.text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
    const capital=/capital social (?:quedara|quede|queda) (?:conformado|integrado)|capital social.{0,50}a partir de esta fecha.{0,45}asciend/.test(t);
    const governance=/nuevo consejo de administracion|se remueve al actual comisario|se nombra como comisario/.test(t);
    const attendance=/lista de asistencia/.test(t);
    return {page:p.page,score:(capital?6:0)+(governance?4:0)+(/capital variable|serie.{0,5}d/.test(t)&&capital?1:0)-(attendance&&!capital?2:0)};
  }).filter(p=>p.score>0).sort((a,b)=>b.score-a.score||b.page-a.page);
  return scored.slice(0,3).map(p=>p.page).sort((a,b)=>a-b);
}

export async function corporatePdfAid(parser:PDFParse,total:number,maxChars:number) {
  if(total<6 || total>40 || maxChars<total*500)return [];
  const pages:{page:number;text:string;method:string;partial:boolean}[]=[];
  let worker:Awaited<ReturnType<typeof createWorker>>|undefined;
  const perPage=Math.min(5200,Math.floor(maxChars/total)-100);
  try{
    const dimensions=(await parser.getInfo({parsePageInfo:true})).pages;
    for(let page=1;page<=total;page++){
      let raw='',method='TEXTO NATIVO';
      try{
        raw=(await parser.getText({partial:[page]})).pages[0]?.text||'';
        if(raw.replace(/[^\p{L}\p{N}]/gu,'').length<100){
          const dim=dimensions.find(d=>d.pageNumber===page),side=Math.max(dim?.width||0,dim?.height||0);
          if(!Number.isFinite(side)||side<=0)throw Error();
          const image=(await parser.getScreenshot({partial:[page],scale:Math.min(3,1850/side),imageDataUrl:false,imageBuffer:true})).pages[0];
          if(image?.pageNumber!==page || !image.data?.length)throw Error();
          if(!worker){worker=await createWorker('spa',1,{langPath:path.join(path.dirname(require.resolve('@tesseract.js-data/spa')),'4.0.0_best_int'),cacheMethod:'none'});await worker.setParameters({tessedit_pageseg_mode:PSM.AUTO});}
          raw=(await worker.recognize(Buffer.from(image.data))).data.text;method='OCR LOCAL, CONTRASTAR CON ORIGINAL';
        }
      }catch{raw='';}
      const clean=raw.replace(/\s+/gu,' ').trim();
      pages.push({page,text:clean.slice(0,perPage),method,partial:clean.length>perPage});
    }
    return pages;
  }finally{await worker?.terminate();}
}
