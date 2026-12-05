import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';
import { Prisma } from '@prisma/client';
import prisma from '../config/prisma';
import { PlatformDomainError } from '../platform/platform.errors';
import { comparecienteObjectWhere } from './objectAccess.service';
import { readRelationship } from '../controllers/comparecienteSpouse.controller';
import { functionalDestinationService } from './functionalDestination.service';
import { downloadFile } from '../storage/storage.service';
import { BeneficialControllerService } from './beneficialController.service';
import { calculateBcOwnership,type BcGraphInput } from '../domain/beneficialController';
import { DOCX_MIME } from './functionalDocumentRenderer.service';

type Actor=NonNullable<Express.Request['user']>;
const destinations={PF:'COMPARECIENTE_GENERALES_PF',VISITANTE:'COMPARECIENTE_GENERALES_VISITANTE',PM:'COMPARECIENTE_GENERALES_PM',CADENA:'COMPARECIENTE_CADENA'} as const;
export type PartyForm=keyof typeof destinations;
const pending='Pendiente de integrar';
const date=(v:Date|null|undefined)=>v?.toISOString().slice(0,10);
const combine=(...values:(string|null|undefined)[])=>values.filter(Boolean).join(' · ');
const lines=(values:(string|null|undefined)[])=>values.filter(Boolean).join('\n');
const checksum=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
function fail(message:string,status=422):never { throw new PlatformDomainError('PARTY_FORM_UNAVAILABLE',message,status); }

export function renderPartyMaster(source:Buffer,data:Record<string,unknown>,mapping?:unknown) {
  const zip=new PizZip(source);
  if (!zip.file('word/document.xml')?.asText().includes('{{')) fail('La versión Word no tiene variables de llenado. Usa el maestro editable o configura variables {{campo}}.');
  const values={...data};
  const pairs=(mapping as {placeholders?:Record<string,string>}|undefined)?.placeholders || {};
  for(const [k,v] of Object.entries(pairs)){
    if(!/^[a-zA-Z_]\w*$/.test(k)||['constructor','prototype','__proto__'].includes(k)||!Object.prototype.hasOwnProperty.call(data,v))fail('Una variable del formato no corresponde a la ficha.');
    values[k]=data[v];
  }
  try{
    const doc=new Docxtemplater(zip,{delimiters:{start:'{{',end:'}}'},paragraphLoop:true,linebreaks:true,nullGetter:()=>pending});
    doc.render(values);return doc.getZip().generate({type:'nodebuffer',compression:'DEFLATE'}) as Buffer;
  }catch{ return fail('El archivo Word no pudo combinarse. Revisa las variables de esta versión en Plantillas y formatos.'); }
}

async function profile(actor:Actor,id:string){
  const scoped={organization_id:actor.organizationId,archived_at:null};
  const party=await prisma.compareciente.findFirst({where:{AND:[{...scoped,id,estatus:'ACTIVO'},comparecienteObjectWhere(actor)]},
    include:{personaFisica:true,personaMoral:{include:{instrumentos:{where:{...scoped,vigente:true,tipo_instrumento:'CONSTITUCION'}}}},
      domicilios:{where:{...scoped,vigente:true}},contactos:{where:{...scoped,activo:true}},
      identificaciones:{where:{...scoped,estatus:{not:'RECHAZADO'}}}}});
  if(!party)fail('La ficha no está disponible en tu alcance.',404);
  return party;
}
type Party=Awaited<ReturnType<typeof profile>>;
function selectPrincipal<T extends {principal:boolean|null}>(list:T[]):T|undefined {
  const selected=list.filter(v=>v.principal);return selected.length===1?selected[0]:list.length===1?list[0]:undefined;
}
async function personFacts(actor:Actor,p:Party){
  const pf=p.personaFisica,pm=p.personaMoral;
  const rel=pf?await readRelationship(prisma,actor,pf.id):null;
  const spouse=rel?.spouse, spId=spouse?.identificacion;
  const id=selectPrincipal(p.identificaciones);
  const contacts=(type:'TELEFONO'|'CORREO')=>selectPrincipal(p.contactos.filter(c=>c.tipo===type))?.valor;
  const data:Record<string,string|undefined|null>={nombre:pf?.nombre,apellidos:combine(pf?.apellido_paterno,pf?.apellido_materno).replace(' · ',' '),
    razon_social:pm?.razon_social,nacionalidad:pf?.nacionalidad || pm?.nacionalidad,rfc:pf?.rfc || pm?.rfc,curp:pf?.curp,
    fecha_nacimiento:date(pf?.fecha_nacimiento),lugar_nacimiento:pf?.lugar_nacimiento,pais_nacimiento:pf?.pais_nacimiento,
    estado_civil:pf?.estado_civil,regimen_matrimonial:pf?.regimen_matrimonial,estado_regimen:combine(pf?.estado_civil,pf?.regimen_matrimonial),
    ocupacion:pf?.ocupacion,actividad_economica:pf?.actividad_economica || pm?.actividad_economica,giro:pf?.giro||pm?.giro,
    ocupacion_actividad:combine(pf?.ocupacion,pf?.actividad_economica,pf?.giro),conyuge:spouse?.nombre,identificacion_conyuge:combine(spId?.tipo_identificacion,spId?.numero,spId?.estatus),
    fecha_constitucion:date(pm?.fecha_constitucion),tipo_societario:pm?.tipo_societario,actividad_objeto:combine(pm?.actividad_economica,pm?.giro,pm?.objeto_social_resumido),
    tipo_identificacion:id?.tipo_identificacion,folio_identificacion:id?.numero,autoridad_emisora:id?.autoridad_emisora,fecha_vencimiento:date(id?.fecha_vencimiento),
    identificacion:combine(id?.tipo_identificacion,id?.numero,id?.estatus),calidad_migratoria:pf?.calidad_migratoria,
    telefono:contacts('TELEFONO'),correo:contacts('CORREO'),folio_mercantil:pm?.folio_mercantil,admision_extranjeros:pm?.admision_extranjeros};
  if(pm?.instrumentos.length===1){const i=pm.instrumentos[0];data.constitucion=combine(i.numero,date(i.fecha));data.fedatario=combine(i.notario_o_corredor,i.numero_notaria_o_correduria,i.estado);}
  for(const t of ['PARTICULAR','FISCAL','SOCIAL'] as const){
    const a=selectPrincipal(p.domicilios.filter(a=>a.tipo===t));const key=t.toLowerCase();
    for(const field of ['calle','colonia','municipio','localidad','estado','codigo_postal','pais'] as const)data[key+'_'+field]=a?.[field];
    data[key+'_numeros']=combine(a?.exterior,a?.interior?'Int. '+a.interior:'');
    data['domicilio_'+key]=combine(a?.calle,data[key+'_numeros'],a?.colonia,a?.localidad,a?.municipio,a?.estado,a?.codigo_postal,a?.pais);
  }
  data.complemento=lines([data.lugar_nacimiento && 'Lugar de nacimiento: '+data.lugar_nacimiento,data.tipo_societario && 'Tipo societario: '+data.tipo_societario,data.admision_extranjeros && 'Cláusula de extranjeros: '+data.admision_extranjeros,data.domicilio_fiscal && 'Domicilio fiscal: '+data.domicilio_fiscal,data.identificacion_conyuge && 'Identificación del cónyuge: '+data.identificacion_conyuge]);
  return data;
}

async function representatives(actor:Actor,p:Party){
  if(!p.personaMoral)return [];
  const now=new Date(),scoped={organization_id:actor.organizationId,archived_at:null};
  const rows=await prisma.personaMoralRepresentante.findMany({where:{...scoped,persona_moral_id:p.personaMoral.id,vigente:true,
    AND:[{OR:[{fecha_inicio:null},{fecha_inicio:{lte:now}}]},{OR:[{fecha_fin:null},{fecha_fin:{gte:new Date(now.toISOString().slice(0,10))}}]}],
    representantePersonaFisica:{is:{...scoped,compareciente:{is:{AND:[{...scoped,estatus:'ACTIVO'},comparecienteObjectWhere(actor)]}}}}},
    include:{representantePersonaFisica:{select:{compareciente_id:true}},instrumento:true},orderBy:{id:'asc'}});
  return Promise.all(rows.map(async r=>{
    const party=await profile(actor,r.representantePersonaFisica.compareciente_id),f=party.personaFisica;
    const ident=selectPrincipal(party.identificaciones),i=r.instrumento;
    return {nombre_representante:f?.nombre_completo_calculado||party.nombre_busqueda,nacimiento_representante:date(f?.fecha_nacimiento),
      ids_representante:combine(f?.rfc,f?.curp),facultades:combine(r.cargo_descripcion,r.facultades_resumen),
      identificacion_representante:combine(ident?.tipo_identificacion,ident?.autoridad_emisora,ident?.numero),vencimiento_representante:date(ident?.fecha_vencimiento),
      instrumento_representante:i?.organization_id===actor.organizationId && i.persona_moral_id===p.personaMoral?.id && i.vigente && !i.archived_at?combine(i.numero,date(i.fecha),i.notario_o_corredor):null};
  }));
}

async function chainFacts(actor:Actor,id:string){
  const structure=await new BeneficialControllerService().current(actor,id);
  if(!structure.configured || !('expanded' in structure) || !structure.expanded?.root_node_id)fail('Integra primero la estructura de titularidad.');
  const g:BcGraphInput=structure.expanded, root=g.root_node_id!;
  const nodes=new Map(g.nodes.map(n=>[n.id,n]));
  const name=(k:string)=>nodes.get(k)?.canonical_label || nodes.get(k)?.display_name || pending;
  const directos=g.edges.filter(e=>e.owned_node_id===root).map(e=>({titular:name(e.owner_node_id),capital:e.percentage==null?pending:e.percentage+'%',voto:pending,soporte:e.evidence_document_id?'Referencia documental registrada':pending}));
  const final=new Map<string,{titular:string;total:Prisma.Decimal;partial:boolean;referencia:string}>();
  const ramas:string[]=[],vinculos:string[]=[],porcentajes:string[]=[];
  const eslabones:Record<string,string|null|undefined>[]=[];
  const details:string[]=[];
  for(const row of calculateBcOwnership(g,root)){
    const node=nodes.get(row.subject_node_id);if(!node)continue;
    for(const path of row.paths){const label=path.path.map(name).join(' → ');ramas.push(label);porcentajes.push(label+': '+(path.percentage==null?pending:path.percentage+'%'));}
    if(node.party_kind==='PM'){
      const facts=node.linked_compareciente_id?await personFacts(actor,await profile(actor,node.linked_compareciente_id)):null;
      for(const path of row.paths){
        const edge=g.edges.find(e=>e.id===path.edge_ids[0]);
        eslabones.push({rama:path.path.map(name).join(' → '),sociedad:name(node.id),entidad_poseida:name(path.path[1]),
          rfc_eslabon:facts?.rfc,fiscal_eslabon:facts?.domicilio_fiscal,folio_eslabon:facts?.folio_mercantil,
          directa:edge?.percentage==null?pending:edge.percentage+'%',indirecta:path.percentage==null?pending:path.percentage+'%',
          vinculo:path.path.slice(1).map(name).join(' → ')});
      }
      continue;
    }
    const key=node.linked_compareciente_id||node.id;
    if(!final.has(key)){
      const owner=node.linked_compareciente_id?await personFacts(actor,await profile(actor,node.linked_compareciente_id)):null;
      const ref=owner?combine(owner.identificacion,owner.estado_regimen,owner.conyuge && 'Cónyuge: '+owner.conyuge,owner.identificacion_conyuge):'Sin ficha vinculada';
      details.push(combine(name(node.id),ref));
      final.set(key,{titular:name(node.id),total:new Prisma.Decimal(0),partial:false,referencia:ref || pending});
    }
    const v=final.get(key)!;v.total=v.total.plus(row.known_minimum);v.partial ||=row.incomplete;
  }
  for(const edge of g.edges)vinculos.push(name(edge.owner_node_id)+' → '+name(edge.owned_node_id));
  const control=lines(g.controls.filter(c=>c.human_confirmed).map(c=>combine(name(c.subject_node_id),c.kind,c.description)));
  return {directos,eslabones,finales:[...final.values()].map(v=>({titular:v.titular,participacion:v.partial?'Parcial: '+v.total+'%':v.total+'%',criterio:'Participación económica; no equivale a determinación de control.',referencia:v.referencia})),
    ramas:lines(ramas),vinculos:lines(vinculos),entidades:lines([...new Set(g.edges.map(e=>name(e.owned_node_id)))]),titulares:lines([...final.values()].map(v=>v.titular)),porcentajes_rama:lines(porcentajes),control,
    complemento:lines(['Datos de accionistas y relaciones registradas',...details,'La participación no determina por sí sola el resultado PLD ni CFF. Requiere revisión.'])};
}

export async function generatePartyForm(actor:Actor,id:string,kind:string){
  if(!Object.prototype.hasOwnProperty.call(destinations,kind))fail('Formato desconocido.',404);
  if(!actor.permissions.includes('comparecientes.read') || !actor.permissions.includes('documentos.read') || (kind==='CADENA' && !actor.permissions.includes('compliance.read')))fail('No tienes permiso para generar este formato.',403);
  const p=await profile(actor,id), type=kind as PartyForm;
  if((type==='PF' || type==='VISITANTE')!==(p.tipo_persona==='FISICA'))fail('Este formato no corresponde al tipo de persona.');
  const data={...await personFacts(actor,p),...(type==='CADENA'?await chainFacts(actor,id):{}),...(type==='PM'?{representantes:await representatives(actor,p)}:{})};
  const destination=destinations[type];
  const hasAssignment=await prisma.catalogoArtefactoDestino.findFirst({where:{organization_id:actor.organizationId,destino:destination,activo:true,artefacto:{activo:true}},select:{id:true}});
  let source:Buffer,mapping:unknown,version='PRAVIA-V1';
  if(hasAssignment){
    const resolved=await functionalDestinationService.resolve(actor,destination);
    if(!resolved.version.storage_key || resolved.version.mime_type!==DOCX_MIME)fail('Selecciona una versión Word activa en Plantillas y formatos.');
    source=await downloadFile(resolved.version.storage_key);
    if(!resolved.version.checksum_sha256 || checksum(source)!==resolved.version.checksum_sha256)fail('No se pudo verificar el archivo maestro.',409);
    mapping=resolved.data_mapping;version=resolved.version.id;
  }else source=await readFile(join(__dirname,'../../assets/party-forms',type+'.docx'));
  const buffer=renderPartyMaster(source,data,mapping);
  await prisma.auditLog.create({data:{organization_id:actor.organizationId,user_id:actor.id,session_id:actor.sessionId,accion:'PARTY_FORM_GENERATED',entidad:'Compareciente',entidad_id:id,valores_nuevos:{formato:type,version,checksum_maestro:checksum(source),checksum_salida:checksum(buffer)}}});
  return buffer;
}
