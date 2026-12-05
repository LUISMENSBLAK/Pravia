/** Navigation evidence, NOT current state: copies of old acts can appear in
 * later instruments. Never assign rights or remove a person from these hits. */
export type ActReference={documento_id:string;pagina:number;rotulo:string;fragmento:string};
/** Add printed money amounts, not shares: different classes may have
 * different nominal values. A mismatch is an OCR observation, never a fix. */
export function capitalAmountWarnings(documento_id:string,pages:ReadonlyArray<{page:number;text:string}>){
  const warnings:string[]=[];
  for(const p of pages){
    const body=p.text.toUpperCase().replace(/\s+/gu,' ');
    const header=/\bACCIONISTAS\b[^$]{0,160}?\bIMPORTE\b/.exec(body);
    if(!header)continue;
    const tail=body.slice(header.index+header[0].length);
    const end=/\bTOTAL\s*:\s*[^$A-Z]{0,110}(\$[\d,]+\.\d{2})(?!\d)/.exec(tail);
    if(!end)continue;
    const rows=tail.slice(0,end.index),money=[...rows.matchAll(/\$(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})(?!\d)/g)];
    if(money.length<2 || money.length!==(rows.match(/\$/g)||[]).length)continue;
    const cents=(s:string)=>BigInt(s.replace(/[,$.]/g,''));
    const diff=money.reduce((s,m)=>s+cents(m[0]),0n)-cents(end[1]);
    if(diff!==0n){
      const abs=diff<0n?-diff:diff;
      warnings.push('Revisar el total impreso del cuadro de capital en '+documento_id+', página '+p.page+': la suma de los importes de las filas difiere del total por '+(abs/100n)+'.'+String(abs%100n).padStart(2,'0')+'. Cotejar el original; no se modificaron importes ni se dedujeron porcentajes.');
    }
  }
  return warnings;
}
// Identity, address and tax evidence may enrich the party, but cannot enact
// a share transfer or appoint its bearer. Unknown categories remain reviewable.
export function isPartySupportOnly(kind:string){
  return /^(INE|PASAPORTE|IDENTIFICACION|CURP|RFC|CSF|CONSTANCIA FISCAL|COMPROBANTE (?:DE )?DOMICILIO|ACTA (?:DE )?(?:NACIMIENTO|MATRIMONIO)|REGIMEN MATRIMONIAL|DOCUMENTO MIGRATORIO|GENERALES|TARJETA RESIDENTE)$/.test(kind.trim().toUpperCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/_/g,' '));
}
export function supportOnlyDocument(declared:string,detected:string[]){
  // An appended INE does not turn a notarised set of resolutions into an ID.
  // Conversely, never promote a separately uploaded identity document to a deed.
  if(isPartySupportOnly(declared))return true;
  const instrument=(s:string)=>/^(ACTA CONSTITUTIVA|PROTOCOLIZACION|ESCRITURA PUBLICA|PODER NOTARIAL|ACTA DE ASAMBLEA)$/.test(s.normalize('NFD').replace(/\p{M}/gu,'').replace(/_/g,' ').toUpperCase().trim());
  return detected.some(isPartySupportOnly) && !(instrument(declared)&&detected.some(instrument));
}
export function corporateActs(documento_id:string,pages:ReadonlyArray<{page:number;text:string}>):ActReference[]{
  const found:ActReference[]=[];
  for(const p of pages){
    const body=p.text.replace(/\s+/gu,' ').trim();
    const marks=[...body.matchAll(/(?<!\p{L})(?:ACUERDO\s+(?:(?:D[EÉ]CIMO|VIG[EÉ]SIMO)\s+)?(?:PRIMER[OA]?|SEGUND[OA]|TERCER[OA]?|CUART[OA]|QUINT[OA]|SEXT[OA]|S[ÉE]PTIM[OA]|OCTAV[OA]|NOVEN[OA]|D[ÉE]CIM[OA])|(?:PRIMERA|SEGUNDA|TERCERA|CUARTA|[ÚU]NICA)(?=[\s.:–—-]+(?:Se |El señor|La sociedad|El presente poder|El apoderado|La apoderada|Real[ií]cense )))(?!\p{L})(?:[\s:.–—-]+)?/giu)];
    for(let i=0;i<marks.length;i++){
      const m=marks[i],start=m.index!,end=Math.min(start+690,marks[i+1]?.index??body.length);
      const s=body.slice(start,end).split(/\bDESAHOGO DEL |\bORDEN DEL D[IÍ]A/iu)[0].trim();
      if(!/^ACUERDO\s/iu.test(s)&&!/(?:vende|transmi|renuncia|revoca|nombra|remueve|designa|aportaci|capital social|otorga a favor|poder general|compraventa|denominaci[oó]n|duraci[oó]n|rendir cuentas|libro de registro|emisi[oó]n correspondiente)/iu.test(s))continue;
      const fragmento=s.replace(/\b[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}\b/giu,'[identificador omitido]').replace(/\b\d{3}-\d{2}-\d{4}\b/g,'[identificador omitido]');
      found.push({documento_id,pagina:p.page,rotulo:m[0].replace(/[\s.:-]+$/u,''),fragmento});
    }
  }
  return found;
}
