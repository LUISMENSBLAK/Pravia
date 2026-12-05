import {afterEach,expect,it,vi} from 'vitest';
import {PDFDocument} from 'pdf-lib';
import {createHash} from 'node:crypto';
import {auditCorporatePages,holdCorporateState} from '../domain/corporatePageReview';
import {extraerMultiplesDocumentos} from './openaiDocument.service';
import {corporatePdfAid,corroboratedCorporateQuote,corporateVisualPages,corroboratedCapitalTable,marginalFolioOnly,missingOrdinal} from './corporatePdfText.service';
import {createCanvas} from '@napi-rs/canvas';
import {PDFParse} from 'pdf-parse';
import {PlatformDomainError} from '../platform/platform.errors';

const pageMap={documento_id:'doc',leidas:[1,3],sin_contenido:[2],no_analizadas:[]};
it('sólo solicita otra lectura ante un salto de numeración y no inventa acuerdos',()=>{
  expect(missingOrdinal('ACUERDO SÉPTIMO','ACUERDO NOVENO')).toBe('OCTAVO');
  expect(missingOrdinal('ACUERDO SEPTIMO','ACUERDO OCTAVO. ACUERDO NOVENO')).toBeUndefined();
  expect(missingOrdinal('ACUERDO PRIMERO','orden del día')).toBeUndefined();
});
it('coteja cada titular y cantidad en su propia fila aunque cambie el orden de los encabezados',()=>{
  const intro='Se aprueba que el capital social quede integrado de la siguiente manera';
  const page=intro+': ACCIONISTAS IMPORTE CAPITAL FIJO Ana Pérez 2,500 $2,500.00 Juan Gómez 500 $500.00';
  const check=(a:string,b:string,name='Juan Gómez')=>corroboratedCapitalTable(page,intro+': ACCIONISTAS CAPITAL FIJO IMPORTE',[{nombre:'Ana Pérez',acciones_partes:a},{nombre:name,acciones_partes:b}]);
  expect(check('2,500','500')).toBe(true);
  expect(check('2,500','600')).toBe(false);
  expect(check('500','2,500')).toBe(false);
  expect(check('500','500')).toBe(false);
  expect(corroboratedCapitalTable(page.replace('2,500 $','100 $'),intro+': ACCIONISTAS',[{nombre:'Ana Pérez',acciones_partes:'2,500'},{nombre:'Juan Gómez',acciones_partes:'500'}])).toBe(false);
  expect(check('2,500','500','Otra Persona')).toBe(false);
  expect(corroboratedCapitalTable(page,intro+': ACCIONISTAS',[])).toBe(false);
});
it('sólo admite un folio aislado comprobado en imagen y OCR, nunca como página citada',async()=>{
  const c=createCanvas(800,1100),ctx=c.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,800,1100);ctx.fillStyle='black';
  const png=()=>c.toBuffer('image/png');
  expect(await marginalFolioOnly(png(),'1234')).toBe(false);
  ctx.fillText('1234',380,990);
  expect(await marginalFolioOnly(png(),'1234')).toBe(true);
  expect(await marginalFolioOnly(png(),'')).toBe(false);
  ctx.fillRect(130,250,25,25);
  expect(await marginalFolioOnly(png(),'1234')).toBe(false);
  const report={...pageMap,sin_contenido:[],no_analizadas:[2]};
  expect(auditCorporatePages(3,'doc',[report],[],[],new Set([2]))).toBeNull();
  expect(auditCorporatePages(3,'doc',[report],[2],[],new Set([2]))).toBeTruthy();
});
it('prioriza el detalle del cuadro aprobado y no el de una lista de asistencia',()=>{
  expect(corporateVisualPages([{page:10,text:'Lista de asistencia de accionistas'},{page:12,text:'El capital social quede integrado'},{page:14,text:'El capital social quede integrado. Capital variable, serie D.'}])).toEqual([12,14]);
});
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();});
it('distingue hojas en blanco, citas imposibles, páginas omitidas, ilegibles y reportes duplicados',()=>{
  expect(auditCorporatePages(3,'doc',[pageMap],[3])).toBeNull();
  expect(auditCorporatePages(3,'doc',[pageMap],[3],[{page:2,text:'Este documento contiene una lista de acuerdos que fueron tomados durante una asamblea en una sociedad ficticia.'}])).toMatch(/en blanco con texto/);
  expect(auditCorporatePages(3,'doc',[pageMap],[3],[{page:2,text:'Sello'}])).toBeNull();
  for(const [total,records,refs] of [[null,[pageMap],[1]],[3,[pageMap],[2]],[3,[pageMap],[4]],[4,[pageMap],[]],
    [3,[pageMap,pageMap],[]],[3,[{...pageMap,no_analizadas:[2]}],[]],[3,[{...pageMap,sin_contenido:[],no_analizadas:[2]}],[]]] as const){
    expect(auditCorporatePages(total,'doc',[...records],[...refs])).toBeTruthy();
  }
});
it('conserva la numeración física y no acredita una cita de otra página',async()=>{
  const pdf=await PDFDocument.create();
  for(let i=1;i<=6;i++){
    const page=pdf.addPage();
    ['PAGINA '+i,...Array(4).fill('texto de prueba suficiente para la capa nativa'),
      i===3?'se acuerda el nombramiento del nuevo administrador':'se pagan las aportaciones de capital social']
      .forEach((line,j)=>page.drawText(line,{x:40,y:730-j*24,size:12}));
  }
  const parser=new PDFParse({data:Uint8Array.from(await pdf.save())});
  try{
    const pages=await corporatePdfAid(parser,6,40_000);expect(pages.map(p=>p.page)).toEqual([1,2,3,4,5,6]);
    expect(corroboratedCorporateQuote(pages[2].text,'el nombramiento del nuevo administrador')).toBe(true);
    expect(corroboratedCorporateQuote(pages[3].text,'el nombramiento del nuevo administrador')).toBe(false);
  }finally{await parser.destroy()}
});
it.each([false,true,'sin ruta'] as const)('coteja bytes y páginas físicas, reintenta bajo el gateway y retiene la vigencia si aún falta una página: recuperación %s',async recovered=>{
  vi.stubEnv('AI_ESCALATION_ENABLED','true');vi.stubEnv('AI_IDENTITY_LOCAL_ONLY','false');
  const pdf=await PDFDocument.create();for(let i=0;i<3;i++)pdf.addPage().drawText('PRUEBA SIN VALIDEZ '+i);
  const buffer=Buffer.from(await pdf.save()),sha=(v:Buffer)=>createHash('sha256').update(v).digest('hex');
  const expectedHash=sha(buffer);let calls=0;
  const gateway={execute:async(req:any)=>{
    calls++;const body=req.payload.body;
    if(calls===2 && recovered==='sin ruta')throw new PlatformDomainError('AI_ESCALATION_NOT_CONFIGURED','Sin ruta');
    expect(req.billingClass).toBe('CUSTOMER_WALLET');
    expect(body.text.format.schema.required).toContain('cobertura_pdf');
    const file=body.input[0].content.find((v:any)=>v.type==='input_file');
    expect(sha(Buffer.from(file.file_data.split(',')[1],'base64'))).toBe(expectedHash);
    const data={tipo_persona_detectado:'MORAL',alertas:[],campos:[{campo:'razon_social',valor:'Sociedad de Prueba',confianza:'LECTURA_CLARA',pagina:1,documento_id:'doc'}],
      cobertura_pdf:[calls===2 && recovered?pageMap:{...pageMap,sin_contenido:[]}],
      estructura_persona_moral:{accionistas:[],administracion:[],beneficiarios_controladores:[],personas_por_identificar:[],cadena_incompleta:false,cortes:[],faltantes:[]}};
    return {output:[{content:[{type:'output_text',text:JSON.stringify(data)}]}]};
  }};
  const res=await extraerMultiplesDocumentos([{documentoId:'doc',nombreOriginal:'QA.pdf',tipoDocumento:'OTROS',mimeType:'application/pdf',buffer}],
    {actor:{} as any,corporateProfile:true,idempotencyKey:'qa',traceId:'qa',gateway:gateway as any});
  expect(calls).toBe(2);expect(sha(buffer)).toBe(expectedHash);
  expect(res.errores?.length).toBe(recovered===true?0:1);
  if(recovered==='sin ruta')expect(res.alertas.some(a=>a.includes('no está configurada'))).toBe(true);
  const checked=holdCorporateState(res,res.errores||[]);
  expect(checked.estructura_persona_moral?.cadena_incompleta).toBe(recovered!==true);
  expect(checked.campos[0]?.campo).toBe('razon_social');
});

it('una cita no corroborada nunca convierte un antecedente histórico en acuerdo activo',async()=>{
  vi.stubEnv('AI_ESCALATION_ENABLED','true');vi.stubEnv('AI_IDENTITY_LOCAL_ONLY','false');
  const reads=vi.spyOn(PDFParse.prototype,'getText');let attempts=0;
  const pdf=await PDFDocument.create();
  for(let i=0;i<6;i++){
    const page=pdf.addPage();
    for(let row=0;row<5;row++)page.drawText('Texto sintético legible para validar la referencia de página.',{x:40,y:730-row*22,size:12});
  }
  const gateway={execute:async()=>{if(++attempts>1)throw new PlatformDomainError('AI_ESCALATION_NOT_CONFIGURED','Sin ruta');
    return {output:[{content:[{type:'output_text',text:JSON.stringify({
    tipo_persona_detectado:'MORAL',alertas:[],campos:[],cobertura_pdf:[{documento_id:'doc',leidas:[1,2,3,4,5,6],sin_contenido:[],no_analizadas:[]}],
    estructura_persona_moral:{accionistas:[],administracion:[],beneficiarios_controladores:[],personas_por_identificar:[],cadena_incompleta:false,faltantes:[],
      cortes:[{tema:'poderes',sociedad:'Sociedad ficticia',fecha_acuerdo:'2020-03-01',documento_id:'doc',pagina:1,estado:'ANTERIOR',fragmento:'Esta frase no existe en la escritura'}]}
  })}]}]};}};
  const result=await extraerMultiplesDocumentos([{documentoId:'doc',nombreOriginal:'QA.pdf',tipoDocumento:'OTROS',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())}],
    {actor:{} as any,corporateProfile:true,idempotencyKey:'qa',traceId:'qa',gateway:gateway as any});
  expect(result.estructura_persona_moral?.cortes?.[0]?.estado).toBe('ANTERIOR');
  expect(result.estructura_persona_moral?.faltantes.some(m=>m.includes('Cita pendiente de cotejo'))).toBe(true);
  expect(attempts).toBe(2);
  expect(reads.mock.calls.filter(([options])=>options?.partial?.length===1)).toHaveLength(6);
});
