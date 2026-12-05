import type { OwnershipGraph } from './comparecientes.service';

/** Display-only traversal. Every edge points from an owner to the entity it owns. */
export function ownershipParticipation(graph:OwnershipGraph) {
  const nodes = new Map(graph.nodes.map(n => [n.id,n]));
  const byOwned = new Map<string,OwnershipGraph['edges']>();
  for (const edge of graph.edges) {
    const list = byOwned.get(edge.owned_node_id) || [];
    list.push(edge); byOwned.set(edge.owned_node_id,list);
  }
  const identity = (id:string) => nodes.get(id)?.linked_compareciente_id || id;
  const rows:Array<{id:string;depth:number;name:string;parentName:string;share:number|null;effective:number|null;note:string}> = [];
  const totals = new Map<string,{name:string;direct:number;indirect:number}>();
  const pending = [{id:graph.root_node_id,path:new Set([identity(graph.root_node_id)]),depth:0,factor:100 as number|null}];
  let incomplete = Boolean(graph.incomplete_markers?.length), limited = false;
  while (pending.length) {
    const parent = pending.pop()!;
    const links = byOwned.get(parent.id) || [];
    if (!links.length || Math.abs(links.reduce((n,e)=>n+Number(e.percentage || 0),0)-100)>0.000001) incomplete=true;
    for (const edge of links) {
      if (rows.length >= 2000) {limited=true;incomplete=true;break;}
      const owner = nodes.get(edge.owner_node_id);
      if (!owner) {incomplete=true;continue;}
      const raw = edge.percentage;
      const share = raw != null && /^\d+(?:\.\d+)?$/.test(raw) && Number(raw)<=100 ? Number(raw) : null;
      const effective = parent.factor !== null && share !== null ? parent.factor * share/100 : null;
      const key = identity(owner.id), cycle = parent.path.has(key);
      const name = owner.canonical_label || owner.display_name || 'Titular por identificar';
      const note = cycle ? 'Participación cruzada · requiere revisión' : owner.party_kind === 'PM' && !byOwned.has(owner.id) ? 'Estructura pendiente' : !owner.linked_compareciente_id ? 'Pendiente de vincular' : '';
      if (note || effective === null) incomplete=true;
      const parentNode=nodes.get(parent.id);
      rows.push({id:owner.id,depth:parent.depth+1,name,parentName:parentNode?.canonical_label || parentNode?.display_name || 'Sociedad por identificar',share,effective,note});
      if (cycle) continue;
      if (owner.party_kind === 'PM') {
        pending.push({id:owner.id,path:new Set([...parent.path,key]),depth:parent.depth+1,factor:effective});
      } else if (effective !== null) {
        const total = totals.get(key) || {name,direct:0,indirect:0};
        total[parent.depth===0?'direct':'indirect'] += effective;
        totals.set(key,total);
      }
    }
    if (limited) break;
  }
  return {rows,totals:[...totals.values()],incomplete,limited};
}
