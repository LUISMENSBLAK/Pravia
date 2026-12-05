import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {apiRequest} from '../../../services/api/client';
type Company={id:string;nombre:string;cargo:string;participacion:string|null};
export function PartyCompanies({id}:{id:string}){
  const [rows,setRows]=useState<Company[]>(),[error,setError]=useState(false),[retry,setRetry]=useState(0);
  useEffect(()=>{
    const request=new AbortController();setRows(undefined);setError(false);
    apiRequest<{data:Company[]}>('/comparecientes/'+encodeURIComponent(id)+'/sociedades',{signal:request.signal})
      .then(r=>{if(!request.signal.aborted)setRows(r.data);}).catch(()=>{if(!request.signal.aborted)setError(true);});
    return ()=>request.abort();
  },[id,retry]);
  return <section aria-label="Sociedades vinculadas"><h3>Sociedades vinculadas</h3>
    {error?<button type="button" onClick={()=>setRetry(r=>r+1)}>Reintentar consulta de sociedades</button>:rows?.length?
      <table><thead><tr><th>Sociedad</th><th>Cargo</th><th>Participación</th></tr></thead><tbody>
      {rows.map((r,i)=><tr key={r.id+i}><td><Link to={'/comparecientes/'+r.id+'#ownership'}>{r.nombre}</Link></td><td>{r.cargo}</td><td>{r.participacion!==null?r.participacion+'%':/accionista/i.test(r.cargo)?'Pendiente':'No aplica'}</td></tr>)}</tbody></table>
      :<p>{rows?'Sin vínculos registrados dentro de tu alcance.':'Consultando sociedades…'}</p>}</section>;
}
