import {expect,it} from 'vitest';
import {ownershipParticipation} from './ownershipParticipation';
import type {OwnershipGraph,OwnershipNode} from './comparecientes.service';
const node=(id:string,party_kind:'PF'|'PM',link=id):OwnershipNode=>({id,party_kind,linked_compareciente_id:link,canonical_label:id,identity_mode:'LINKED'});
const edge=(owner:string,owned:string,percentage:string|null)=>({id:owner+'_'+owned,owner_node_id:owner,owned_node_id:owned,percentage});
const graph:OwnershipGraph={root_node_id:'root',nodes:[node('root','PM'),node('A','PF'),node('B','PF'),node('C','PF'),node('Subsidiaria','PM'),node('D','PF'),node('E','PF')],edges:[...['A','B','C','Subsidiaria'].map(id=>edge(id,'root','25')),edge('D','Subsidiaria','50'),edge('E','Subsidiaria','50')],controls:[]};
it('muestra 25/25/25 directo y 12.5/12.5 indirecto, sin duplicar identidades vinculadas',()=>{
  const result=ownershipParticipation(graph);
  expect(result.incomplete).toBe(false);expect(result.totals.map(a=>a.direct+a.indirect).sort((a,b)=>a-b)).toEqual([12.5,12.5,25,25,25]);
  const shared=ownershipParticipation({...graph,nodes:graph.nodes.map(n=>n.id==='D'?{...n,linked_compareciente_id:'A'}:n)});
  expect(shared.totals.find(t=>t.name==='A')).toMatchObject({direct:25,indirect:12.5});expect(shared.totals).toHaveLength(4);
});
it('no supone 0% o estructura completa al encontrar una rama opaca o un ciclo',()=>{
  const result=ownershipParticipation({...graph,edges:[edge('Subsidiaria','root','100'),edge('root','Subsidiaria','100')]});
  expect(result.incomplete).toBe(true);expect(result.totals).toEqual([]);expect(result.rows.some(r=>r.note.includes('cruzada'))).toBe(true);
  expect(ownershipParticipation({...graph,edges:[edge('Subsidiaria','root',null)]}).rows[0].effective).toBeNull();
});
