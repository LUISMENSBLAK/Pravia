import {useState} from 'react';
import {apiBlobRequest} from '../../../services/api/client';

export function PartyForms({id,physical,chain}:{id:string;physical:boolean;chain:boolean}) {
  const [busy,setBusy]=useState(''),[error,setError]=useState('');
  const options=physical?[['PF','Generales de persona física mexicana o residente'],['VISITANTE','Generales de visitante extranjera']]:[['PM','Generales de persona moral'],...(chain?[['CADENA','Cadena de titularidad']]:[])];
  async function generate(kind:string){
    setBusy(kind);setError('');
    try {
      const blob=await apiBlobRequest('/comparecientes/'+encodeURIComponent(id)+'/formatos/'+kind,{method:'POST'});
      const url=URL.createObjectURL(blob), a=document.createElement('a');a.href=url;a.download='PRAVIA-'+kind+'.docx';
      document.body.append(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
    }catch(cause){setError(cause instanceof Error?cause.message:'No pudimos generar el formato.');}
    finally{setBusy('');}
  }
  return <section aria-label="Formatos del compareciente"><h3>Formatos disponibles</h3>
    <p>Se usa la información guardada en la ficha. Revisa los datos pendientes antes de firmar.</p>
    {options.map(([kind,label])=><button type="button" disabled={!!busy} key={kind} onClick={()=>generate(kind)}>{busy===kind?'Generando…':'Generar '+label}</button>)}
    {error && <p role="alert">{error}</p>}</section>;
}
