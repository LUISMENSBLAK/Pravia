import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import PizZip from 'pizzip';
import {renderPartyMaster} from './partyForm.service';
it.each(['PF','VISITANTE'])('%s no declara el domicilio fiscal como dirección de correspondencia',kind=>{
  const source=readFileSync(join(__dirname,'../../assets/party-forms/'+kind+'.docx'));
  const out=renderPartyMaster(source,{particular_calle:'PRIVADA RESIDENCIAL',fiscal_calle:'CALLE FISCAL',complemento:'Domicilio fiscal: CALLE FISCAL'});
  const xml=new PizZip(out).file('word/document.xml')!.asText();
  expect(xml).toContain('PRIVADA RESIDENCIAL');
  expect(xml.split('Datos complementarios de la ficha PRAVIA')[0]).not.toContain('CALLE FISCAL');
  expect(xml).toContain('Domicilio fiscal: CALLE FISCAL');
});
it('repite filas reales de la cadena sin perder personas, convenir el control ni rellenar firmas',()=>{
  const source=readFileSync(join(__dirname,'../../assets/party-forms/CADENA.docx'));
  const directos=Array.from({length:8},(_,i)=>({titular:'Accionista de prueba '+i,capital:'12.5%',voto:'Pendiente',soporte:'Pendiente'}));
  const eslabones=['Intermedia Uno','Intermedia Dos'].map(sociedad=>({sociedad,rama:'Rama de '+sociedad,fiscal_eslabon:'Fiscal de '+sociedad}));
  const out=renderPartyMaster(source,{directos,eslabones,finales:[{titular:'Final única',participacion:'100%',criterio:'Por revisar',referencia:'Ficha'}]});
  const xml=new PizZip(out).file('word/document.xml')!.asText();
  for(const d of directos)expect(xml).toContain(d.titular);
  for(const company of eslabones){const table=xml.split('<w:tbl>').find(t=>t.includes(company.fiscal_eslabon));expect(table).toContain(company.rama);expect(table).not.toContain('Final única');}
  expect(xml).not.toContain('{{');expect(xml).toContain('Final única');expect(xml).toContain('Firma autógrafa');
});
