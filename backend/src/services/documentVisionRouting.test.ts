import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { PDFDocument, rgb } from 'pdf-lib';
import { consolidateExtractedFields } from '../domain/documentExtraction';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActorContext } from '../auth/actorContext';
import type { AiGatewayRequest } from '../platform/aiGateway.service';
import { AI_OPERATION_CODES } from '../platform/aiBillingPolicy';
import { extraerFinanzasDesdeDocumento, extraerMultiplesDocumentos, extraerPredioDesdeDocumento } from './openaiDocument.service';
import { PlatformDomainError } from '../platform/platform.errors';

const actor: ActorContext = { userId:'qa', organizationId:'org-qa', membershipId:'member-qa',
  role:'DIRECCION', permissions:['ia.execute'], scope:'GLOBAL', sessionId:'session-qa' };
const photo = (id: string) => {
  const canvas = createCanvas(480, 300);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f1e8d5'; ctx.fillRect(0, 0, 480, 300);
  ctx.font = '22px sans-serif'; ctx.fillStyle = '#333'; ctx.fillText(`FOTO SINTÉTICA QA ${id}`, 20, 90);
  return { buffer:canvas.toBuffer('image/jpeg', 75), mimeType:'image/jpeg', tipoDocumento:'OTRO', documentoId:id, nombreOriginal:`${id}.jpg` };
};
const reply = (value: unknown) => ({ status:'completed', output:[{ content:[{ type:'output_text', text:JSON.stringify(value) }] }] });
const field = (id: string, campo: string, valor: string, confianza: string) => ({ documento_id:id, campo, valor, confianza, fragmento:valor, pagina:1 });
afterEach(() => vi.unstubAllEnvs());

describe('Contrato de visión documental · Gateway simulado, no proveedor real', () => {
  it('recupera un lote truncado una sola vez, sin confiar en el JSON parcial ni omitir la fuente ilegible', async () => {
    vi.stubEnv('AI_ESCALATION_ENABLED','true'); vi.stubEnv('AI_IDENTITY_LOCAL_ONLY','false');
    const execute = vi.fn().mockResolvedValueOnce({ status:'incomplete', incomplete_details:{reason:'max_output_tokens'}, output:[{content:[{type:'output_text',text:'{"campos":'}]}], usage:{input_tokens:100,output_tokens:55} })
      .mockResolvedValueOnce(reply({ campos:[field('ok','nombre','ELISA','LECTURA_CLARA')], alertas:[] }));
    const result = await extraerMultiplesDocumentos([photo('ok'),photo('unread')],{actor,gateway:{execute},idempotencyKey:'recover',traceId:'recover'});
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][0]).toMatchObject({routingProfile:'ESCALATED'});
    expect(execute.mock.calls[1][0].idempotencyKey).not.toBe(execute.mock.calls[0][0].idempotencyKey);
    expect(result.campos).toEqual([expect.objectContaining({valor:'ELISA',pagina:1,confianza:'LECTURA_DUDOSA'})]);
    expect(result.errores).toEqual([expect.objectContaining({documento_id:'unread',code:'DOCUMENT_REVIEW_UNREAD'})]);
    expect(result.usos).toHaveLength(2);
  });
  it.each(['content_filter','max_output_tokens'])('no reintenta %s con escalamiento desactivado o filtro activo', async reason => {
    vi.stubEnv('AI_ESCALATION_ENABLED',reason === 'content_filter' ? 'true' : 'false'); vi.stubEnv('AI_IDENTITY_LOCAL_ONLY','false');
    const execute = vi.fn().mockResolvedValue({status:'incomplete',incomplete_details:{reason}});
    await expect(extraerMultiplesDocumentos([photo('x')],{actor,gateway:{execute},idempotencyKey:'failed',traceId:'failed'})).rejects.toMatchObject({code:'DOCUMENT_RESPONSE_INCOMPLETE'});
    expect(execute).toHaveBeenCalledOnce();
  });
  it('revisa una foto identificada por contenido como INE aunque se adjunte como Otro', async () => {
    vi.stubEnv('AI_ESCALATION_ENABLED','true'); vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false');
    const execute = vi.fn().mockResolvedValue(reply({ tipo_persona_detectado: 'FISICA', tipos_documentales: [{ documento_id: 'photo-generic', tipo_documental: 'INE' }], campos: [field('photo-generic', 'nombre', 'ELISA', 'LECTURA_CLARA')], alertas: [] }));
    const result = await extraerMultiplesDocumentos([photo('photo-generic')], { actor, idempotencyKey: 'generic-id-photo', traceId: 'generic-id-photo', gateway: { execute }, fullProfile: true });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][0]).toMatchObject({ routingProfile: 'ESCALATED' });
    expect(result.campos).toEqual([expect.objectContaining({ campo: 'nombre', valor: 'ELISA' })]);
  });
  it('revisa una unidad indeterminada sólo si hay identificador de ficha y nunca aplica el de otra unidad',async()=>{
    vi.stubEnv('AI_ESCALATION_ENABLED','true');
    const first=reply({tipo_documental:'AVALUO',objeto:{alcance:'INDETERMINADO'},campos:[],colindancias:[],alertas:[]});
    const second=reply({tipo_documental:'AVALUO',objeto:{alcance:'MULTIPLE',campo:'cuenta_predial',valor:'QA123',fragmento:'Cuenta predial QA123',pagina:1,paginas_unidad:[1]},campos:[{campo:'cuenta_predial',valor:'QA123',pagina:1,fragmento:'Cuenta predial QA123',confianza:'LECTURA_CLARA'}],colindancias:[],alertas:[]});
    const execute=vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const context={actor,idempotencyKey:'known-unit',traceId:'known-unit',gateway:{execute},propertyTarget:{cuenta_predial:'QA123'}};
    const result=await extraerPredioDesdeDocumento(photo('unit'),context);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(result.campos).toEqual([expect.objectContaining({campo:'cuenta_predial',valor:'QA123',confianza:'LECTURA_DUDOSA'})]);
    const unknown=vi.fn().mockResolvedValue(first);
    expect((await extraerPredioDesdeDocumento(photo('unit'),{...context,gateway:{execute:unknown},propertyTarget:{}})).campos).toEqual([]);
    expect(unknown).toHaveBeenCalledTimes(1);
  });
  it('conserva la primera lectura pero no su etiqueta CLARA si la revisión requerida falla',async()=>{
    vi.stubEnv('AI_ESCALATION_ENABLED','true');
    const execute=vi.fn().mockResolvedValueOnce(reply({tipo_documental:'AVALUO',objeto:{alcance:'UNICO'},campos:[{campo:'valor_avaluo',valor:'1000000.00',confianza:'LECTURA_CLARA'}],colindancias:[],alertas:[]})).mockRejectedValueOnce(new Error('synthetic review failure'));
    const result=await extraerPredioDesdeDocumento(photo('failed-review'),{actor,idempotencyKey:'review-failure',traceId:'review-failure',gateway:{execute}});
    expect(result.campos).toEqual([expect.objectContaining({valor:'1000000.00',confianza:'LECTURA_DUDOSA'})]);
    expect(result.errores?.[0].code).toBe('PROPERTY_REVIEW_FAILED');
  });
  it('no conserva el valor del año anterior si la tabla nativa del periodo nuevo está corrupta',async()=>{
    vi.stubEnv('AI_ESCALATION_ENABLED','false');
    const pdf=await PDFDocument.create();const page=pdf.addPage();
    page.drawText('VALOR FISCAL TARIFA PERIODO\n1,234,000.00 0.3 1/2025 - 6/2025\n1,34S,000.00 0.3 1/2026 - 6/2026');
    const execute=vi.fn().mockResolvedValue(reply({tipo_documental:'PREDIAL',objeto:{alcance:'UNICO'},campos:[{campo:'valor_catastral',valor:'1234000.00',confianza:'LECTURA_CLARA'}],colindancias:[],alertas:[]}));
    const result=await extraerPredioDesdeDocumento({buffer:Buffer.from(await pdf.save()),mimeType:'application/pdf',nombreOriginal:'predial.pdf',tipoDocumento:'PREDIAL',documentoId:'predial'}, {actor,idempotencyKey:'bad-period',traceId:'bad-period',gateway:{execute}});
    expect(result.campos).toEqual([]);expect(result.alertas.join(' ')).toContain('No se propuso un valor anterior');
  });
  it('no propone la superficie matriz aunque ambas lecturas del avalúo la repitan como clara',async()=>{
    vi.stubEnv('AI_ESCALATION_ENABLED','true');
    const data=reply({tipo_documental:'AVALUO',objeto:{alcance:'UNICO',es_condominio:true},campos:[
      {campo:'superficie_terreno_m2',valor:'550',ambito_superficie:'PREDIO_COMPLETO',fragmento:'Terreno matriz 550 m2',confianza:'LECTURA_CLARA'},
      {campo:'superficie_construccion_m2',valor:'90.70',ambito_superficie:'UNIDAD_PRIVATIVA',fragmento:'Superficie según escrituras 90.70 m2',confianza:'LECTURA_CLARA'},
      {campo:'valor_avaluo',valor:'1000000.00',confianza:'LECTURA_CLARA'},
    ],colindancias:[],alertas:[]});
    const execute=vi.fn().mockResolvedValue(data);
    const result=await extraerPredioDesdeDocumento(photo('unit'),{actor,idempotencyKey:'unit-area',traceId:'unit-area',gateway:{execute}});
    expect(result.campos.map(f=>f.campo)).toEqual(['valor_avaluo']);
    expect(result.alertas.join(' ')).toContain('No se calcularon ni trasladaron');
    expect(execute).toHaveBeenCalledTimes(2);
  });
  it('mantiene pendiente el cero comercial no sustentado y conserva el cero expresamente documentado', async () => {
    vi.stubEnv('AI_ESCALATION_ENABLED','false');
    const data = (fragmento: string) => reply({ tipo_documental:'AVALUO', objeto:{ alcance:'UNICO' }, colindancias:[], alertas:[], campos:[{
      campo:'superficie_construccion_comercial_m2', valor:'0.00', pagina:1, fragmento, confianza:'LECTURA_CLARA',
    }] });
    const execute = vi.fn().mockResolvedValueOnce(data('Uso habitacional')).mockResolvedValueOnce(data('La unidad no cuenta con local comercial'));
    const run = (key: string) => extraerPredioDesdeDocumento(photo(key), { actor, gateway:{execute}, idempotencyKey:key, traceId:key });
    expect(await run('commercial-unknown')).toMatchObject({ campos:[], alertas:expect.arrayContaining([expect.stringContaining('desconocido')]) });
    expect((await run('commercial-zero')).campos).toEqual([expect.objectContaining({ campo:'superficie_construccion_comercial_m2', valor:'0.00', pagina:1 })]);
  });
  it('un importe idéntico con separadores no crea una contradicción en la revisión',async()=>{
    vi.stubEnv('AI_ESCALATION_ENABLED','true');
    const data=(value:string)=>reply({tipo_documental:'AVALUO',objeto:{alcance:'UNICO'},campos:[{campo:'valor_avaluo',valor:value,confianza:'LECTURA_DUDOSA'}],colindancias:[],alertas:[]});
    const execute=vi.fn().mockResolvedValueOnce(data('1776558.04')).mockResolvedValueOnce(data('1,776,558.040'));
    const result=await extraerPredioDesdeDocumento(photo('amount'),{actor,idempotencyKey:'decimal-format',traceId:'decimal-format',gateway:{execute}});
    expect(result.campos).toHaveLength(1);
    expect(result.alertas.join(' ')).not.toContain('lecturas contradictorias');
  });
  it('un aviso SRE no acredita campos ni linderos aunque el modelo los devuelva como claros', async () => {
    vi.stubEnv('AI_ESCALATION_ENABLED','false');
    const execute = vi.fn().mockResolvedValue(reply({ tipo_documental:'OTRO', objeto:{ alcance:'UNICO' }, campos:[{campo:'apodo',valor:'UNIDAD INVENTADA',confianza:'LECTURA_CLARA'},{campo:'superficie_terreno_m2',valor:'550',confianza:'LECTURA_CLARA'}], colindancias:[{referencia:'Norte',medida:'20',colindante:'CALLE'}],alertas:[] }));
    const result = await extraerPredioDesdeDocumento(photo('sre'),{actor,idempotencyKey:'sre-not-title',traceId:'sre-not-title',gateway:{execute}});
    expect(result.campos).toEqual([]); expect(result.colindancias).toEqual([]);
    expect(result.alertas.join(' ')).toContain('no acredita el antecedente');
  });
  it('un PDF escaneado exige contraste independiente aunque el modelo afirme lectura clara', async () => {
    vi.stubEnv('AI_ESCALATION_ENABLED','true');
    const pdf = await PDFDocument.create(); pdf.addPage([180,90]);
    const execute = vi.fn().mockResolvedValue(reply({ tipo_documental:'CNA',objeto:{alcance:'UNICO'},campos:[{campo:'cuenta_predial',valor:'171111',confianza:'LECTURA_CLARA'}],colindancias:[],alertas:[] }));
    await extraerPredioDesdeDocumento({buffer:Buffer.from(await pdf.save()),mimeType:'application/pdf',nombreOriginal:'scan.pdf',documentoId:'scan',tipoDocumento:'OTRO'}, {actor,idempotencyKey:'scan-review',traceId:'scan-review',gateway:{execute}});
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][0]).toMatchObject({routingProfile:'ESCALATED'});
  });
  it('revisa ambas caras de una identificación fotográfica completa aunque la primera se etiquete CLARA', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'true');
    const execute = vi.fn().mockResolvedValueOnce(reply({ campos: [field('front','nombre','ELISA','LECTURA_CLARA')], alertas: [] }))
      .mockResolvedValueOnce(reply({ campos: [field('front','nombre','ELISA','LECTURA_CLARA')], alertas: [] }));
    await extraerMultiplesDocumentos([{...photo('front'),tipoDocumento:'INE'}, {...photo('back'),tipoDocumento:'INE'}], { actor, idempotencyKey:'both-faces',traceId:'both-faces',gateway:{execute},fullProfile:true });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][0]).toMatchObject({routingProfile:'ESCALATED',payload:{body:{reasoning:{effort:'medium'}}}});
    const content = execute.mock.calls[1][0].payload.body.input[0].content[0].text;
    expect(content).toContain('ID: front'); expect(content).toContain('ID: back');
  }, 15_000); // Includes two bounded local OCR passes, not just the mock.
  it('Predios descarta domicilio del contribuyente y relee con ruta aprobada sin sobrescribir discrepancias', async () => {
    vi.stubEnv('AI_ESCALATION_ENABLED', 'true');
    const scope = { alcance:'UNICO' };
    const execute = vi.fn().mockResolvedValueOnce(reply({tipo_documental:'CNA',objeto:scope,campos:[{campo:'calle',valor:'DOMICILIO DEL DUEÑO',seccion:'DATOS DEL CONTRIBUYENTE',confianza:'LECTURA_CLARA'},{campo:'cuenta_predial',valor:'171111',confianza:'LECTURA_CLARA'}],colindancias:[],alertas:[]}))
      .mockResolvedValueOnce(reply({tipo_documental:'CNA',objeto:scope,campos:[{campo:'calle',valor:'CALLE DEL PREDIO',seccion:'DATOS DEL PREDIO',confianza:'LECTURA_CLARA'},{campo:'cuenta_predial',valor:'171112',confianza:'LECTURA_CLARA'}],colindancias:[],alertas:[]}));
    const result = await extraerPredioDesdeDocumento(photo('property'),{actor,idempotencyKey:'property-review',traceId:'property-review',gateway:{execute}});
    expect(result.campos).not.toContainEqual(expect.objectContaining({valor:'DOMICILIO DEL DUEÑO'}));
    expect(result.campos).toContainEqual(expect.objectContaining({campo:'calle',valor:'CALLE DEL PREDIO'}));
    expect(result.campos.filter(field=>field.campo==='cuenta_predial')).toHaveLength(2);
    expect(result.campos.filter(field=>field.campo==='cuenta_predial').every(field=>field.confianza==='LECTURA_DUDOSA')).toBe(true);
    expect(execute.mock.calls[1][0]).toMatchObject({routingProfile:'ESCALATED'});
    expect(execute.mock.calls[0][0].payload.body.reasoning.effort).toBe('low');
    expect(execute.mock.calls[1][0].payload.body.reasoning.effort).toBe('medium');
    expect(execute.mock.calls[0][0].payload.body.max_output_tokens).toBe(8192);
    expect(execute.mock.calls[1][0].payload.body.max_output_tokens).toBe(16384);
  });
  it('no inventa persona física cuando una fuente no permite determinar el tipo', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'false');
    const execute = vi.fn().mockResolvedValue(reply({ tipo_persona_detectado: null, campos: [], alertas: [] }));
    const result = await extraerMultiplesDocumentos([photo('unclassified')], { actor, idempotencyKey: 'person-type-null', traceId: 'person-type-null', gateway: { execute } });
    expect(result.tipo_persona_detectado).toBeUndefined();
    expect(execute).toHaveBeenCalledOnce();
  });
  it('lotes con PF y PM distintas requieren revisión y no escogen la primera', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'false'); vi.stubEnv('AI_IDENTITY_EXTRACTION_BATCH_DOCUMENTS', '1');
    const execute = vi.fn().mockResolvedValueOnce(reply({ tipo_persona_detectado: 'MORAL', campos: [], alertas: [] })).mockResolvedValueOnce(reply({ tipo_persona_detectado: 'FISICA', campos: [], alertas: [] }));
    const result = await extraerMultiplesDocumentos([photo('company'), photo('representative')], { actor, idempotencyKey: 'person-type-conflict', traceId: 'person-type-conflict', gateway: { execute } });
    expect(result.tipo_persona_detectado).toBeUndefined();
    expect(result.alertas.join(' ')).toContain('discrepan sobre el tipo de persona');
    expect(execute).toHaveBeenCalledTimes(2);
  });
  it('bloquea un condominio de 97 páginas sin unidad o selección y transmite sólo los rásteres escogidos', async () => {
    const pdf = await PDFDocument.create();
    for (let i=1;i<=97;i+=1) {
      const page = pdf.addPage([180, 90]);
      page.drawRectangle({ x: 0, y: 0, width: 180, height: 90, color: i === 4 ? rgb(1, 0, 0) : i === 91 ? rgb(0, 0, 1) : rgb(0, 1, 0) });
    }
    const doc = { buffer: Buffer.from(await pdf.save()), mimeType: 'application/pdf', nombreOriginal:'Escritura de condominio QA.pdf', tipoDocumento:'ANTECEDENTE', documentoId:'unit-qa' };
    const execute = vi.fn().mockResolvedValue(reply({tipo_documental:'ANTECEDENTE',objeto:{alcance:'MULTIPLE',campo:'folio_real',valor:'QA123',fragmento:'Folio real: QA-123',pagina:1,paginas_unidad:[1,2]},
      campos:[{campo:'folio_real',valor:'QA-123',pagina:1,fragmento:'Folio real: QA-123',confianza:'LECTURA_CLARA'},{campo:'regimen',valor:'Unidad ajena',pagina:8,fragmento:'Otra unidad',confianza:'LECTURA_CLARA'}],
      colindancias:[{referencia:'Norte',pagina:2,fragmento:'Norte con pasillo'},{referencia:'Sur',pagina:8,fragmento:'En otra unidad'}],alertas:[]}));
    const context={actor,idempotencyKey:'property-unit',traceId:'property-unit',gateway:{execute}};
    const blocked=await extraerPredioDesdeDocumento(doc,context);
    expect(execute).not.toHaveBeenCalled();
    expect(blocked).toMatchObject({proveedor:'LOCAL',campos:[],colindancias:[]});
    const noPages = await extraerPredioDesdeDocumento(doc,{...context,propertyTarget:{folio_real:'QA-123'}});
    expect(noPages.alertas.join(' ')).toContain('97 páginas');
    await expect(extraerPredioDesdeDocumento(doc,{...context,propertyTarget:{folio_real:'QA-123'},pdfPages:'98'})).rejects.toMatchObject({ code: 'PREDIO_PDF_PAGES_INVALID' });
    await expect(extraerPredioDesdeDocumento(doc,{...context,propertyTarget:{folio_real:'QA-123'},pdfPages:'1-13'})).rejects.toMatchObject({ code: 'PREDIO_PDF_PAGES_INVALID' });
    expect(execute).not.toHaveBeenCalled();
    const scoped=await extraerPredioDesdeDocumento(doc,{...context,propertyTarget:{folio_real:'QA-123'},pdfPages:'91, 4'});
    expect(scoped.campos).toEqual([expect.objectContaining({campo:'folio_real',pagina:4,confianza:'LECTURA_DUDOSA'})]);
    expect(scoped.colindancias).toEqual([expect.objectContaining({referencia:'Norte',pagina:91})]);
    const content = execute.mock.calls[0][0].payload.body.input[0].content;
    expect(content.some((item: any) => item.type === 'input_file')).toBe(false);
    const images = content.filter((item: any) => item.type === 'input_image');
    expect(images).toHaveLength(2);
    const colors = await Promise.all(images.map(async (item: any) => {
      const image = await loadImage(Buffer.from(item.image_url.split(',')[1], 'base64'));
      const canvas = createCanvas(1, 1);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }));
    expect(colors).toEqual([[255, 0, 0], [0, 0, 255]]);
    const outOfScope=await extraerPredioDesdeDocumento(doc,{...context,propertyTarget:{folio_real:'QA-999'},pdfPages:'4,91'});
    expect(outOfScope).toMatchObject({campos:[],colindancias:[]});
  });
  it.each([
    [{ status:'incomplete', incomplete_details:{reason:'max_output_tokens'}, output:[] }, 'DOCUMENT_RESPONSE_INCOMPLETE'],
    [{ output:[{content:[{type:'refusal',refusal:'private provider details'}]}] }, 'DOCUMENT_RESPONSE_REFUSED'],
    [{ output:[] }, 'DOCUMENT_RESPONSE_EMPTY'],
    [{ output:[{content:[{type:'output_text',text:'invalid private text'}]}] }, 'DOCUMENT_RESPONSE_INVALID'],
  ])('conserva la primera lectura y comunica un código seguro ante fallo de revisión', async (response, code) => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY','false'); vi.stubEnv('AI_ESCALATION_ENABLED','true');
    const execute=vi.fn().mockResolvedValueOnce(reply({campos:[field('source','nombre','ELISA','LECTURA_DUDOSA')],alertas:[]})).mockResolvedValueOnce(response);
    const result=await extraerMultiplesDocumentos([photo('source')],{actor,idempotencyKey:'partial',traceId:'partial',gateway:{execute}});
    expect(result.campos[0].valor).toBe('ELISA');
    expect(result.errores?.[0].code).toBe(code);
    expect(JSON.stringify(result.errores)).not.toContain('private');
  });
  it('conserva el correo literal etiquetado de Word si la IA lo omite y no oculta otra lectura distinta', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY','false'); vi.stubEnv('AI_ESCALATION_ENABLED','false');
    const zip = new JSZip(); zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Correo electrónico (Email address): qa_contact@example.test</w:t></w:r></w:p></w:body></w:document>');
    const doc={buffer:await zip.generateAsync({type:'nodebuffer'}),mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',nombreOriginal:'ficha.docx',documentoId:'word',tipoDocumento:'OTRO'};
    const execute=vi.fn().mockResolvedValueOnce(reply({campos:[],alertas:[]})).mockResolvedValueOnce(reply({campos:[field('word','correo_electronico','otro@example.test','LECTURA_CLARA')],alertas:[]}));
    const first=await extraerMultiplesDocumentos([doc],{actor,idempotencyKey:'email',traceId:'email',gateway:{execute}});
    expect(first.campos).toContainEqual(expect.objectContaining({campo:'correo',valor:'qa_contact@example.test',documento_id:'word',fragmento:'Correo electrónico (Email address): qa_contact@example.test'}));
    const second=await extraerMultiplesDocumentos([doc],{actor,idempotencyKey:'email-conflict',traceId:'email-conflict',gateway:{execute}});
    expect(consolidateExtractedFields(second.campos).values.correo).toBeUndefined();
    expect(consolidateExtractedFields(second.campos).proposals.correo.estado).toBe('EN_CONFLICTO');
  });
  it('contrasta la foto del chat aunque diga CLARA y conserva referencias discrepantes para revisión', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY','false'); vi.stubEnv('AI_ESCALATION_ENABLED','true');
    const execute=vi.fn().mockResolvedValueOnce(reply({campos:[],alertas:[],contenido_documental:[{documento_id:'receipt',texto:'Referencia QA-QRD-73',confianza:'LECTURA_CLARA'}]}))
      .mockResolvedValueOnce(reply({campos:[],alertas:[],contenido_documental:[{documento_id:'receipt',texto:'Referencia QA-ORD-73',confianza:'LECTURA_CLARA'}]}));
    const result=await extraerMultiplesDocumentos([photo('receipt')],{actor,idempotencyKey:'photo-check',traceId:'photo-check',purpose:'CHAT',gateway:{execute}});
    expect(execute).toHaveBeenCalledTimes(2);
    expect(result.contenido_documental).toEqual([{documento_id:'receipt',texto:'Referencia QA-QRD-73',confianza:'LECTURA_DUDOSA'},{documento_id:'receipt',texto:'Referencia QA-ORD-73',confianza:'LECTURA_DUDOSA'}]);
    expect(result.alertas.join(' ')).toContain('transcripciones difieren');
  });
  it.skipIf(!process.env.QA_SYNTHETIC_HEIC)('convierte HEIC físico para Predios/Finanzas sin tocar los bytes originales', async () => {
    const buffer = readFileSync(process.env.QA_SYNTHETIC_HEIC!), before = Buffer.from(buffer);
    const doc = { buffer, mimeType: 'image/heic', nombreOriginal: 'SINTETICO.heic', tipoDocumento: 'OTRO', documentoId: 'heic' };
    for (const kind of ['predio','finanzas']) {
      const execute = vi.fn().mockResolvedValue(reply({ campos: [], colindancias: [], alertas: [], faltantes: [], conflictos: [] }));
      const context = { actor, idempotencyKey: kind, traceId: kind, gateway: { execute } };
      if (kind === 'predio') await extraerPredioDesdeDocumento(doc, context);
      else await extraerFinanzasDesdeDocumento(doc, 'H5_OPERATION_PAYMENT', 'GENERAL', context);
      expect(execute.mock.calls[0][0].payload.body.input[0].content).toContainEqual(expect.objectContaining({ type: 'input_image', image_url: expect.stringMatching(/^data:image\/jpeg;base64,/) }));
      expect(doc.buffer.equals(before)).toBe(true); expect(doc.mimeType).toBe('image/heic');
    }
  }, 60000);
  it.each(['image/webp', 'image/gif'])('Predios y Finanzas no rechazan una imagen común %s aceptada por el archivo documental', async mime => {
    const doc = { ...photo('source'), mimeType: mime, nombreOriginal: mime === 'image/webp' ? 'source.webp' : 'source.gif' };
    for (const kind of ['predio', 'finanzas']) {
      const execute = vi.fn().mockResolvedValue(reply({ campos: [], colindancias: [], alertas: [], faltantes: [], conflictos: [] }));
      const context = { actor, idempotencyKey: kind, traceId: kind, gateway: { execute } };
      if (kind === 'predio') await extraerPredioDesdeDocumento(doc, context);
      else await extraerFinanzasDesdeDocumento(doc, 'H5_OPERATION_PAYMENT', 'GENERAL', context);
      expect(execute.mock.calls[0][0].payload.body.input[0].content).toContainEqual({ type: 'input_image', detail: 'high', image_url: `data:${mime};base64,${doc.buffer.toString('base64')}` });
    }
  });
  it.each(['predio', 'finanzas'])('informa el modelo real del Gateway en %s y no el nombre solicitado', async kind => {
    const execute = vi.fn().mockResolvedValue({ ...reply({ campos: [], colindancias: [], alertas: [], faltantes: [], conflictos: [] }), model: 'actual-approved-model' });
    const context = { actor, idempotencyKey: 'actual-model', traceId: 'actual-model', gateway: { execute } };
    const result = kind === 'predio' ? await extraerPredioDesdeDocumento(photo('source'), context) : await extraerFinanzasDesdeDocumento(photo('source'), 'EXP008', 'GENERAL', context);
    expect(result.modelo).toBe('actual-approved-model'); expect(result.uso?.modelo).toBe('actual-approved-model');
  });
  it('relee una ficha omitida sin volver a pedirle al modelo elegir entre dos personas', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'true');
    const execute = vi.fn().mockResolvedValueOnce(reply({ campos: [field('one', 'nombre', 'ELISA', 'LECTURA_DUDOSA')], alertas: [] }))
      .mockResolvedValueOnce(reply({ campos: [field('two', 'nombre', 'BRUNO', 'LECTURA_CLARA')], alertas: [] }));
    const result = await extraerMultiplesDocumentos([photo('one'), photo('two')], { actor, idempotencyKey: 'people', traceId: 'people', gateway: { execute } });
    const prompt = execute.mock.calls[1][0].payload.body.input[0].content[0].text;
    expect(prompt).toContain('ID: two'); expect(prompt).not.toContain('ID: one');
    expect(result.campos.map(f => f.valor)).toEqual(['ELISA','BRUNO']);
  });
  it('ISR conserva valores documentales aprobados sin ampliar el esquema de Comparecientes', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'false');
    const execute = vi.fn().mockResolvedValue(reply({ campos: [
      field('source', 'valor_operacion', '250000.00', 'LECTURA_CLARA'),
      field('source', 'fecha_enajenacion', '2026-11-26', 'LECTURA_CLARA'),
      field('source', 'valor_catastral', '190000.00', 'LECTURA_CLARA'),
      field('source', 'taxpayer.verified', 'true', 'LECTURA_CLARA'),
      field('foreign', 'valor_avaluo', '999999.00', 'LECTURA_CLARA'),
    ], alertas: [] }));
    const result = await extraerMultiplesDocumentos([photo('source')], { actor, idempotencyKey: 'isr', traceId: 'isr', purpose: 'ISR', gateway: { execute } } as any);
    expect(result.campos.map(f => f.campo)).toEqual(['valor_operacion', 'fecha_enajenacion', 'valor_catastral']);
    const identityOnly = await extraerMultiplesDocumentos([photo('source')], { actor, idempotencyKey: 'party', traceId: 'party', gateway: { execute } });
    expect(identityOnly.campos).toEqual([]);
  });
  it('propone la actividad de la tabla CSF con fuente sin inventarla ni confundirla con ocupación', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'false');
    const execute = vi.fn().mockResolvedValue(reply({ campos: [], alertas: [], actividades_economicas: [
      { actividad: 'Actividad QA uno', documento_id: 'csf', confianza: 'LECTURA_CLARA' },
      { actividad: 'Actividad QA dos', documento_id: 'csf', confianza: 'LECTURA_CLARA' },
      { actividad: 'Emisor ajeno', documento_id: 'other-tenant', confianza: 'LECTURA_CLARA' },
      { actividad: 'Sin fuente' },
    ] }));
    const result = await extraerMultiplesDocumentos([photo('csf')], { actor, idempotencyKey: 'activity', traceId: 'activity', gateway: { execute } });
    expect(result.campos).toEqual([{ campo: 'actividad_economica', valor: 'Actividad QA uno; Actividad QA dos', fuente: 'csf.jpg', documento_id: 'csf', pagina:1, fragmento: 'Actividad QA uno; Actividad QA dos', confianza: 'LECTURA_CLARA' }]);
    expect(result.campos.some(f => f.campo === 'ocupacion' || f.campo === 'giro')).toBe(false);
  });
  it('no confía en LECTURA_CLARA si el identificador tiene longitud inválida', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'true');
    const execute = vi.fn().mockResolvedValueOnce(reply({ campos: [field('photo', 'curp', 'GARA900101HDRFRBC78', 'LECTURA_CLARA')], alertas: [] }))
      .mockResolvedValueOnce(reply({ campos: [field('photo', 'curp', 'GARA900101HDFRBC78', 'LECTURA_CLARA')], alertas: [] }));
    const result = await extraerMultiplesDocumentos([photo('photo')], { actor, idempotencyKey: 'bad-clear', traceId: 'bad-clear', gateway: { execute } });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(result.campos).toEqual([field('photo', 'curp', 'GARA900101HDFRBC78', 'LECTURA_CLARA')]);
    expect(result.lecturas_descartadas).toHaveLength(1);
  });
  it.each([false, true])('no sustituye una lectura de CURP estructuralmente válida por una inválida (orden invertido=%s)', async reversed => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'true');
    const valid = field('photo', 'curp', 'GARA900101HDFRBC78', 'LECTURA_DUDOSA');
    const invalid = field('photo', 'curp', 'GARA900101HDRFBC78', 'LECTURA_DUDOSA');
    const execute = vi.fn().mockResolvedValueOnce(reply({ campos: [reversed ? valid : invalid], alertas: [] }))
      .mockResolvedValueOnce(reply({ campos: [reversed ? invalid : valid], alertas: [] }));
    const result = await extraerMultiplesDocumentos([photo('photo')], { actor, idempotencyKey: 'closed-format', traceId: 'closed-format', gateway: { execute } });
    expect(result.campos).toEqual([valid]);
    expect(result.lecturas_descartadas).toEqual([invalid]);
    expect(result.alertas.join(' ')).toContain('no implica validación ante RENAPO');
  });
  it('el chat conserva texto documental no personal y rechaza fuentes ajenas', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'false');
    const execute = vi.fn().mockResolvedValue(reply({ model: 'ignored', campos: [], alertas: [], contenido_documental: [
      { documento_id: 'receipt', texto: 'Anticipo 12500 MXN. Referencia QA-ORD-73.', confianza: 'LECTURA_CLARA' },
      { documento_id: 'other-tenant', texto: 'No usar', confianza: 'LECTURA_CLARA' },
    ] }));
    const result = await extraerMultiplesDocumentos([photo('receipt')], { actor, idempotencyKey: 'general', traceId: 'general', purpose: 'CHAT', gateway: { execute } });
    expect(result.campos).toEqual([]);
    expect(result.contenido_documental).toEqual([{ documento_id: 'receipt', texto: 'Anticipo 12500 MXN. Referencia QA-ORD-73.', confianza: 'LECTURA_CLARA' }]);
    expect(execute.mock.calls[0][0].payload.body.text.format.schema.required).toContain('contenido_documental');
  });

  it('una foto sin campos provoca una segunda lectura high y no inventa datos si sigue ilegible', async () => {
    vi.stubEnv('OPENAI_DOCUMENT_ESCALATION_REASONING_EFFORT', 'high');
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'true');
    const execute = vi.fn().mockResolvedValue(reply({ campos: [], alertas: ['Texto ilegible'] }));
    const result = await extraerMultiplesDocumentos([photo('illegible')], { actor, idempotencyKey: 'blank', traceId: 'blank', gateway: { execute } });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][0].payload.body.reasoning.effort).toBe('high');
    expect(result.campos).toEqual([]);
    expect(result.alertas).toContain('Texto ilegible');
  });
  it('ocho fuentes y revisiones tienen trazas únicas, como exige PostgreSQL', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false');
    vi.stubEnv('AI_ESCALATION_ENABLED', 'true');
    const traces = new Set<string>();
    const execute = vi.fn(async (request: AiGatewayRequest) => {
      if (traces.has(request.traceId)) throw new Error('uq_ai_usage_events_trace');
      traces.add(request.traceId);
      const content = (request.payload as any).body.input[0].content;
      const ids = [...String(content[0].text).matchAll(/ID: ([^)]+)\)/g)].map(match => match[1]);
      return reply({ campos: ids.map(id => field(id, 'nombre', `PERSONA ${id}`, 'LECTURA_DUDOSA')), alertas: [] });
    });
    const result = await extraerMultiplesDocumentos(Array.from({ length: 8 }, (_, i) => photo(`qa-${i}`)),
      { actor, idempotencyKey: 'eight-sources', traceId: 'eight-sources', gateway: { execute } });
    expect(execute).toHaveBeenCalledTimes(4);
    expect(traces.size).toBe(4);
    expect(new Set(result.campos.map(f => f.documento_id)).size).toBe(8);
    expect(result.errores || []).toEqual([]);
  });

  it('si falla la revisión ampliada conserva la primera lectura como parcial, sin ocultar el fallo', async () => {
    vi.stubEnv('OPENAI_DOCUMENT_ESCALATION_REASONING_EFFORT', 'high');
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'true');
    const execute = vi.fn().mockResolvedValueOnce(reply({ campos: [field('photo', 'nombre', 'ELISA', 'LECTURA_DUDOSA')], alertas: [] }))
      .mockRejectedValueOnce(new PlatformDomainError('AI_PROVIDER_TIMEOUT', 'Tiempo agotado', 504));
    const result = await extraerMultiplesDocumentos([photo('photo')], { actor, idempotencyKey: 'reread-fails', traceId: 'reread-fails', gateway: { execute } });
    expect(result.campos).toEqual([field('photo', 'nombre', 'ELISA', 'LECTURA_DUDOSA')]);
    expect(result.errores).toEqual([expect.objectContaining({ documento_id: 'photo', code: 'AI_PROVIDER_TIMEOUT' })]);
    expect(result.alertas.join(' ')).toContain('primera lectura');
    expect((execute.mock.calls[1][0].payload as any).body.reasoning.effort).toBe('high');
  });

  it.each(['image/webp', 'image/gif', 'text/plain'])('pasa contenido real compatible de %s, no octet-stream', async mimeType => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false'); vi.stubEnv('AI_ESCALATION_ENABLED', 'false');
    const buffer = Buffer.from(mimeType === 'text/plain' ? 'SINTETICO QA - Nombre: ELISA' : 'synthetic encoded image bytes');
    const execute = vi.fn().mockResolvedValue(reply({ campos: [], alertas: [] }));
    await extraerMultiplesDocumentos([{ buffer, mimeType, tipoDocumento: 'ADJUNTO_CONVERSACION', documentoId: 'source', nombreOriginal: mimeType === 'text/plain' ? 'qa.txt' : mimeType === 'image/gif' ? 'qa.gif' : 'qa.webp' }], { actor, idempotencyKey: 'formats', traceId: 'formats', gateway: { execute } });
    const content = execute.mock.calls[0][0].payload.body.input[0].content;
    expect(content).toContainEqual(mimeType === 'text/plain' ? expect.objectContaining({ type: 'input_text', text: expect.stringContaining('Nombre: ELISA') }) : { type: 'input_image', detail: 'high', image_url: `data:${mimeType};base64,${buffer.toString('base64')}` });
    expect(execute.mock.calls[0][0].payload.fitOutputToOperationLimit).toBe(true);
  });
  it('envía bytes de la foto; una segunda lectura conserva las otras fuentes y declara discrepancias', async () => {
    vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'false');
    vi.stubEnv('AI_ESCALATION_ENABLED', 'true');
    const first = photo('ficha'); const second = { ...photo('foto'), tipoDocumento:'IDENTIFICACION' };
    const execute = vi.fn().mockResolvedValueOnce(reply({ campos:[
      field('ficha','nombre','PERSONA QA','LECTURA_CLARA'),
      field('foto','vigencia_ine','2023–2033','LECTURA_DUDOSA'),
      field('ajeno','rfc','NO USAR','LECTURA_CLARA'),
    ], identificadores_ine:{ cic:'123456789' } })).mockResolvedValueOnce(reply({ campos:[
      field('foto','vigencia_ine','2023–2038','LECTURA_CLARA'),
    ], identificadores_ine:{ cic:'987654321' } }));
    const result = await extraerMultiplesDocumentos([first, second], { actor, idempotencyKey:'qa-vision', traceId:'qa-vision', gateway:{ execute } });
    expect(execute).toHaveBeenCalledTimes(2);
    const [primary, escalated] = execute.mock.calls.map(([call]) => call as AiGatewayRequest);
    expect(primary).toMatchObject({ operationCode:AI_OPERATION_CODES.documentExtraction, billingClass:'CUSTOMER_WALLET', idempotencyKey:'qa-vision:batch:0:primary' });
    expect(escalated).toMatchObject({ operationCode:AI_OPERATION_CODES.documentExtraction, idempotencyKey:'qa-vision:batch:0:escalated' });
    const input = (request: AiGatewayRequest) => (request.payload as any).body.input[0].content;
    expect(input(escalated).filter((item: { type:string }) => item.type === 'input_image')).toEqual([
      { type:'input_image', detail:'high', image_url:`data:image/jpeg;base64,${second.buffer.toString('base64')}` },
    ]);
    expect(JSON.stringify(input(primary)[0])).toContain('Nunca completes día o mes por defecto');
    expect(result.campos).toEqual([
      field('ficha','nombre','PERSONA QA','LECTURA_CLARA'),
      field('foto','vigencia_ine','2023–2033','LECTURA_DUDOSA'),
      field('foto','vigencia_ine','2023–2038','LECTURA_DUDOSA'),
    ]);
    expect(result.identificadores_ine?.cic).toBeUndefined();
    expect(result.alertas).toEqual(expect.arrayContaining([expect.stringContaining('Lecturas CIC contradictorias')]));
  });

  it.each(['predio','finanzas','cumplimiento'] as const)('%s pasa los píxeles originales y respeta una respuesta sin datos', async (kind) => {
    const document = photo(kind);
    const execute = vi.fn().mockResolvedValue(reply({ campos:[], colindancias:[], faltantes:['monto'], conflictos:[] }));
    const context = { actor, idempotencyKey:`qa-${kind}`, traceId:`qa-${kind}`, gateway:{ execute } };
    const result = kind === 'predio' ? await extraerPredioDesdeDocumento(document, context)
      : await extraerFinanzasDesdeDocumento(document, kind === 'finanzas' ? 'EXP008' : 'H5_OPERATION_PAYMENT', 'AMOUNT', context);
    expect(result.campos).toEqual([]);
    const request = execute.mock.calls[0][0];
    expect(request).toMatchObject({ operationCode:kind === 'predio' ? AI_OPERATION_CODES.propertyExtraction : AI_OPERATION_CODES.financialExtraction, billingClass:'CUSTOMER_WALLET' });
    expect(request.payload.body.input[0].content).toContainEqual({ type:'input_image', detail:'high', image_url:`data:image/jpeg;base64,${document.buffer.toString('base64')}` });
  });
});
