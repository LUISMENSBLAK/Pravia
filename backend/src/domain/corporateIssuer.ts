// Only exact, explicit assertions linking denominations. No fuzzy matching
// of founders' names, substrings or similar legal entities.
const normalized=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
const form='(?:SOCIEDAD ANONIMA PROMOTORA DE INVERSION DE CAPITAL VARIABLE|S A P I DE C V|SAPI DE CV)';
const suffix=new RegExp(' '+form+'$');
const key=(s:string)=>normalized(s).replace(suffix,'');
export type IssuerBridge={anterior:string;actual:string;documento_id:string;pagina:number;fragmento:string};
export function issuerBridges(id:string,pages:ReadonlyArray<{page:number;text:string}>):IssuerBridge[]{
  const out:IssuerBridge[]=[];
  for(const p of pages){
    const body=normalized(p.text);
    const pattern=new RegExp('(?:DENOMINADA|DENOMINACION) ([A-Z0-9 ]{2,85}?) '+form+' AHORA ([A-Z0-9 ]{2,85}?) '+form+'(?: |$)','g');
    for(const m of body.matchAll(pattern)){
      if(m[1]!==m[2] && !/\b(?:SOCIEDAD|ANTES|AHORA)\b/.test(m[1]+' '+m[2]))out.push({anterior:m[1],actual:m[2],pagina:p.page,documento_id:id,fragmento:m[0].trim()});
    }
  }
  return out;
}
export function sameIssuer(names:string[],links:IssuerBridge[]){
  const distinct=[...new Set(names.map(normalized))];
  if(distinct.length<2)return distinct.length===1;
  const keys=[...new Set(distinct.map(key))];
  if(keys.length===1)return true;
  // Same legal form on both sides, with the original name and effective
  // name immediately adjacent to the explicit change-of-name wording.
  return links.some(l=>keys.every(k=>k===key(l.anterior)||k===key(l.actual)) &&
    new RegExp('(?:^| )'+key(l.anterior)+' '+form+' AHORA '+key(l.actual)+' '+form+'(?: |$)').test(normalized(l.fragmento)));
}
