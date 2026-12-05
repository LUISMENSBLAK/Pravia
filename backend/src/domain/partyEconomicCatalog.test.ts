import { expect,it } from 'vitest';
import {partyCatalogOptions,resolvePartyOption,selectedPartyOption,admissionClause} from './partyEconomicCatalog';
it('mantiene separados los dos catálogos y las selecciones históricas',()=>{
  for(const field of ['giro','actividad_economica'] as const){
    const rows=partyCatalogOptions(field);expect(new Set(rows.map(r=>r.code)).size).toBe(rows.length);
    expect(rows.length).toBe(field==='giro'?136:1332);
    expect(resolvePartyOption(field,rows[0].code)).toBe(rows[0].code+' — '+rows[0].label);
    expect(()=>selectedPartyOption(field,'TEXTO INVENTADO')).toThrow();
    expect(selectedPartyOption(field,'histórico','histórico')).toBe('histórico');
  }
  expect(resolvePartyOption('actividad_economica','1100001')).toBeUndefined();
  expect(resolvePartyOption('giro','2436')).toBeUndefined();
  expect(()=>admissionClause('no consta')).toThrow();expect(admissionClause(null)).toBeNull();
});
