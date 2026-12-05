import { describe,expect,it } from 'vitest';
import { currentClause,reconcileCorporateTimeline as reconcile, type CorporateCut } from './corporateTimeline';
import type { MoralStructureExtraction as Structure } from '../services/openaiDocument.service';
function sample(doc:string,name:string,date='2024-01-01',patch:Partial<CorporateCut>={}):Structure {
  return {accionistas:[{nombre:name, tipo_persona:'FISICA', acciones_partes:'10',porcentaje:'100',clase_serie:'A',tipo_relacion:'socio',fuente:'instrumento',documento_id:doc,pagina:2}],
    administracion:[],beneficiarios_controladores:[],personas_por_identificar:[],cadena_incompleta:false,faltantes:[],
    cortes:[{tema:'accionistas',sociedad:'Sociedad de Prueba',fecha_acuerdo:date,estado:'RESULTANTE_COMPLETO',documento_id:doc,pagina:1,fragmento:'Así queda íntegramente el capital',...patch}]};
}
describe('cuadros societarios por vigencia documental',()=>{
  const council=(doc:string,page:number,name:string,cargo='Presidenta')=>{
    const s=sample(doc,'','2025-03-29',{tema:'administracion',pagina:page});
    s.accionistas=[];
    s.administracion=[{tema:'administracion',nombre:name,organo:'Consejo',cargo,documento_id:doc,pagina:page+1,pagina_corte:page,fuente:'PDF'}];
    return s;
  };
  it('una copia idéntica no duplica el consejo ni lo pierde al reanudar',()=>{
    const a=council('a',12,'María Pérez'),b=council('b',9,'MARIA PEREZ','PRESIDENTA');
    for(const docs of [[a,b],[b,a]]){
      const result=reconcile(docs)!;
      expect(result.administracion).toEqual(a.administracion);
      expect(result.copias_corroboradas).toEqual(b.cortes);
      expect(reconcile([JSON.parse(JSON.stringify(result)),sample('c','Socio')])!.administracion).toEqual(a.administracion);
    }
  });
  it('no fusiona nombramientos parciales, roles distintos, integrantes faltantes ni citas equivocadas',()=>{
    const a=council('a',12,'Persona Uno');
    const partial=council('b',9,'Persona Uno');partial.cortes![0].estado='PARCIAL';
    const wrong=council('b',9,'Persona Uno');wrong.administracion[0].pagina_corte=8;
    const extra=council('b',9,'Persona Uno');extra.administracion.push({...extra.administracion[0],nombre:'Persona Dos',cargo:'Secretario'});
    for(const b of [partial,wrong,extra,council('b',9,'Persona Dos'),council('b',9,'Persona Uno','Secretaria')])
      expect(reconcile([a,b])!.administracion).toEqual([]);
    expect(reconcile([sample('a','Misma'),sample('b','Misma')])!.accionistas).toEqual([]);
  });
  it('un cuadro histórico fechado sin filas no veta una sustitución posterior respaldada',()=>{
    const first=sample('old','Primer socio','2013-01-01');first.accionistas=[];
    const old=reconcile([first],new Set(['old']))!;
    expect(old.accionistas).toEqual([]);
    expect(reconcile([old,sample('new','Nueva accionista','2023-08-01')])!.accionistas.map(r=>r.nombre)).toEqual(['Nueva accionista']);
    expect(reconcile([sample('older','Anterior','2010-01-01'),old])!.accionistas).toEqual([]);
  });
  it('resuelve 2020 → 2022 → 2024 → 2026 por tema y sustituye sólo la cláusula reformada',()=>{
    const old=sample('constitución','Accionista original','2020-01-01');
    const transfer=sample('transmisión','Actual','2022-01-01');
    old.cortes!.push({...old.cortes![0],tema:'admision_extranjeros'});
    transfer.cortes!.push({...transfer.cortes![0],tema:'admision_extranjeros'});
    const governance=(tema:'poderes'|'administracion',fecha:string)=>{
      const doc=sample(tema,'',fecha,{tema});doc.accionistas=[];
      doc.administracion.push({tema,nombre:tema==='poderes'?'Apoderada':'Administrador',organo:'Sociedad',cargo:tema,fuente:'Instrumento',documento_id:tema,pagina:4});return doc;
    };
    const result=reconcile([governance('poderes','2026-01-01'),transfer,old,governance('administracion','2024-01-01')])!;
    expect(result.administracion.map(r=>r.nombre)).toEqual(['Administrador','Apoderada']);
    expect(result.accionistas.map(r=>r.nombre)).toEqual(['Actual']);
    const clauses=['constitución','transmisión'].map(documento_id=>({campo:'admision_extranjeros',documento_id}));
    expect(currentClause(clauses,result)).toEqual([clauses[1]]);
    expect(currentClause(clauses,undefined)).toEqual([]);
  });
  it('conserva órganos y elige el último cuadro, no el orden de carga',()=>{
    const first=sample('a','Anterior'),last=sample('b','Actual','2026-03-01');
    first.cortes!.push({...first.cortes![0],tema:'administracion'});
    first.administracion=[{nombre:'Administradora',organo:'Consejo',cargo:'Presidenta',documento_id:'a',pagina:3,fuente:'instrumento'}];
    for (const list of [[first,last],[last,first]]) {
      const actual=reconcile(list)!;
      expect(actual.accionistas.map(r=>r.nombre)).toEqual(['Actual']);
      expect(actual.administracion.map(r=>r.nombre)).toEqual(['Administradora']);
    }
  });
  it('un acto parcial posterior impide presentar el antiguo como vigente',()=>{
    const actual=reconcile([sample('a','Antes'),sample('b','Accionista mencionado','2026-01-01',{estado:'PARCIAL'})])!;
    expect(actual.accionistas).toEqual([]);expect(actual.cadena_incompleta).toBe(true);
  });
  it('un acuerdo completo posterior resuelve el corte parcial anterior entre lotes',()=>{
    const partial=reconcile([sample('a','Histórico','2024-01-01',{estado:'PARCIAL'})],new Set(['a']));
    expect(reconcile([partial,sample('b','Actual','2026-01-01')])!.accionistas[0].nombre).toBe('Actual');
  });
  it('bloquea sociedades distintas, fechas imposibles, páginas ausentes y documentos no enviados',()=>{
    for(const input of [sample('a','B','2024-01-01',{sociedad:'Otra'}),sample('a','B','2026-02-31'),sample('a','B','2026-01-01',{pagina:0}),sample('otro','B')]){
      expect(reconcile([sample('a','A'),input],new Set(['a']))!.accionistas).toEqual([]);
    }
  });
  it('no une dos versiones discordantes ni atribuye un estado histórico del mismo instrumento',()=>{
    expect(reconcile([sample('a','A'),sample('a','B')])!.accionistas).toEqual([]);
    const earlier=sample('a','A','2020-01-01',{estado:'ANTERIOR'});
    expect(reconcile([earlier,sample('a','B')])!.accionistas).toEqual([]);
    expect(reconcile([sample('a','A'),sample('a','A')])!.accionistas).toHaveLength(1);
  });
});
