import {describe,it,expect} from 'vitest';
import {corporateActs,isPartySupportOnly,capitalAmountWarnings,supportOnlyDocument} from './corporateActs';
import {issuerBridges,sameIssuer} from './corporateIssuer';
import {reconcileCorporateTimeline as reconcile} from './corporateTimeline';
import type {MoralStructureExtraction as Structure} from '../services/openaiDocument.service';
describe('acuerdos por página',()=>{
  it('distingue una escritura con anexos de un documento de identidad independiente',()=>{
    expect(supportOnlyDocument('PROTOCOLIZACION',['INE','GENERALES','PROTOCOLIZACIÓN'])).toBe(false);
    expect(supportOnlyDocument('INE',['PROTOCOLIZACION'])).toBe(true);
    expect(supportOnlyDocument('PROTOCOLIZACION',['INE'])).toBe(true);
  });
  it('separa el otorgamiento, plazo y rendición de cuentas del poder y conserva una resolución única',()=>{
    const list=corporateActs('doc',[{page:1,text:'PRIMERA. - El señor A otorga a favor del señor B un poder general.'},
      {page:4,text:'TERCERA.- El presente poder tiene una duración máxima de 5 años. CUARTA.- El apoderado deberá rendir cuentas.'},
      {page:5,text:'ÚNICA. Se designa a los delegados especiales.'}]);
    expect(list.map(a=>[a.rotulo,a.pagina])).toEqual([['PRIMERA',1],['TERCERA',4],['CUARTA',4],['ÚNICA',5]]);
  });
  it('coteja la columna monetaria con el total impreso sin equiparar acciones a pesos',()=>{
    const check=(total:string)=>capitalAmountWarnings('doc',[{page:14,text:'ACCIONISTAS CAPITAL FIJO IMPORTE Titular Uno 100 $800.50 Titular Dos 200 $900.30 TOTAL: 300 $'+total}]);
    expect(check('1,700.80')).toEqual([]);expect(check('1,200.80')[0]).toContain('500.00');
    expect(capitalAmountWarnings('doc',[{page:1,text:'Aportación: $3.00 y $4.00'}])).toEqual([]);
  });
  it('un documento de identidad o domicilio no acredita la transmisión ni un cargo',()=>{
    for(const k of ['INE','ACTA DE MATRIMONIO','CONSTANCIA_FISCAL','COMPROBANTE DOMICILIO','GENERALES'])expect(isPartySupportOnly(k)).toBe(true);
    for(const k of ['ACTA_CONSTITUTIVA','REFORMAS','PODERES','ASAMBLEAS'])expect(isPartySupportOnly(k)).toBe(false);
  });
  it('conserva actos de transmisión separados, no un nombre suelto ni un identificador',()=>{
    const text='ACUERDO CUARTO.- Se aprueba la compraventa y vende 500 acciones. ACUERDO QUINTO.- Se nombra Secretaria a Persona de Prueba, RFC: XAXX010101000. DESAHOGO DEL SIGUIENTE PUNTO';
    const list=corporateActs('original',[{page:7,text},{page:9,text:'Orden del día: posible revocación del poder'}]);
    expect(list.map(a=>[a.rotulo,a.pagina])).toEqual([['ACUERDO CUARTO',7],['ACUERDO QUINTO',7]]);
    expect(list[0].fragmento).not.toContain('Secretaria');expect(list[1].fragmento).not.toContain('XAXX');
  });
  it('relaciona denominaciones sólo cuando una fuente demuestra el cambio',()=>{
    const old='Empresa Original',last='Empresa Nueva',s='SOCIEDAD ANÓNIMA PROMOTORA DE INVERSIÓN DE CAPITAL VARIABLE';
    const links=issuerBridges('doc',[{page:1,text:'sociedad denominada “Empresa Original”, '+s+', ahora “Empresa Nueva” '+s+' solicita...'}]);
    expect(links).toHaveLength(1);expect(sameIssuer([old,last+' S.A.P.I. de C.V.'],links)).toBe(true);
    expect(sameIssuer([old,last],[])).toBe(false);expect(sameIssuer([old,'Otra Empresa Nueva'],links)).toBe(false);
  });
  it('usa las filas vinculadas al acuerdo final, nunca las de la lista de asistencia',()=>{
    const row=(nombre:string,pagina:number)=>({nombre,pagina,pagina_corte:pagina,tipo_persona:'FISICA' as const,acciones_partes:'10',porcentaje:'',clase_serie:'',tipo_relacion:'socio',fuente:'PDF',documento_id:'doc'});
    const cut=(pagina:number,estado:'ANTERIOR'|'RESULTANTE_COMPLETO')=>({tema:'accionistas' as const,sociedad:'Prueba',fecha_acuerdo:'2023-08-01',documento_id:'doc',pagina,estado,fragmento:'Se aprueba el cuadro de capital'});
    const src:Structure={cortes:[cut(10,'ANTERIOR'),cut(12,'ANTERIOR'),cut(14,'RESULTANTE_COMPLETO')],accionistas:[row('Inicial',10),row('Final',14)],administracion:[],beneficiarios_controladores:[],faltantes:[],personas_por_identificar:[],cadena_incompleta:false};
    expect(reconcile([src])?.accionistas.map(r=>r.nombre)).toEqual(['Final']);
    src.cortes![1].estado='RESULTANTE_COMPLETO';
    expect(reconcile([src])?.accionistas).toEqual([]);
  });
});
