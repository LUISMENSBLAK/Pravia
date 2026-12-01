import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { comparecientesService } from '../comparecientes.service';
import type { ComparecienteListItem, SpouseRelationship } from '../comparecientes.types';
import styles from '../Comparecientes.module.css';

export function SpousePanel({ id, canWrite, regime }: { id?: string; canWrite: boolean; regime?: string }) {
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const [data, setData] = useState<SpouseRelationship>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<ComparecienteListItem[]>();
  const [selected, setSelected] = useState('');
  const [unlink, setUnlink] = useState(false);
  useEffect(() => {
    if (!open || !id) return;
    const abort = new AbortController();
    setLoading(true);
    setError('');
    void comparecientesService.spouse(id, abort.signal).then(result => {
      if (!abort.signal.aborted) setData(result);
    }).catch(() => {
      if (!abort.signal.aborted) { setData(undefined); setError('No pudimos consultar el vínculo de cónyuge.'); }
    }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [open, id, retry]);

  const query = search.trim();
  useEffect(() => {
    if (!open || data?.state !== 'SIN_VINCULO' || !canWrite || query.length < 2) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      void comparecientesService.list({ type: 'FISICA', search: query, pageSize: 12 }, abort.signal).then(result => {
        if (!abort.signal.aborted) setResults(result.data.filter(party => party.id !== id && party.tipo_persona === 'FISICA'));
      }).catch(() => {
        if (!abort.signal.aborted) { setResults([]); setError('No pudimos buscar fichas en este momento.'); }
      });
    }, 250);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [open, data?.state, canWrite, query, id]);

  const save = async (input: Parameters<typeof comparecientesService.updateSpouse>[1]) => {
    if (!id || !canWrite || busy || loading) return;
    setBusy(true); setError(''); setNotice('');
    try {
      setData(await comparecientesService.updateSpouse(id, input));
      setNotice(input.operation === 'LINK' ? 'Vínculo de cónyuge guardado en ambas fichas.' : 'Vínculo retirado. Las fichas y la identificación permanecen intactas.');
      setUnlink(false); setSearch(''); setResults(undefined); setSelected('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No pudimos guardar el cambio.');
    } finally { setBusy(false); }
  };

  return <details className={`${styles.formSection} ${styles.spousePanel}`} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Cónyuge e identificación</summary>
    <div className={styles.spouseBody}>
      {!id && <p>Guarda la ficha de esta persona física para vincular al cónyuge desde su propia ficha.</p>}
      {id && loading && <p role="status">Consultando vínculo…</p>}
      {error && <p className={styles.workspaceError} role="alert">{error}</p>}
      {notice && <p className={styles.workspaceSuccess} role="status">{notice}</p>}
      {id && error && !data && !loading && <button className={styles.secondaryButton} type="button" onClick={() => setRetry(value => value + 1)}>Reintentar</button>}
      {data?.state === 'REQUIERE_REVISION' && <p>El vínculo registrado requiere revisión. No se mostrarán datos ni se creará otro vínculo.</p>}
      {data?.state === 'SIN_VINCULO' && <>
        <p>No hay cónyuge vinculado. El vínculo no modifica por sí solo el estado civil ni el régimen matrimonial.</p>
        {canWrite && <>
          <label className={styles.workspaceField}><span>Buscar persona física existente</span><input maxLength={120} value={search} disabled={busy || loading} onChange={event => {
            setSearch(event.target.value);
            if (event.target.value.trim() !== query) { setSelected(''); setResults(undefined); setError(''); }
          }} /></label>
          {query.length >= 2 && !results && <p role="status">Buscando fichas…</p>}
          {!!results?.length && <label className={styles.workspaceField}><span>Ficha del cónyuge</span><select value={selected} disabled={busy} onChange={event => setSelected(event.target.value)}><option value="">Selecciona una ficha</option>{results.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.nombre}{candidate.rfc || candidate.curp ? ` · ${String(candidate.rfc || candidate.curp).slice(-4)}` : ''}</option>)}</select></label>}
          {query.length >= 2 && results?.length === 0 && !error && <p>No se encontraron otras personas físicas. Si falta la ficha, créala en Comparecientes y vuelve aquí.</p>}
          <button type="button" className={styles.secondaryButton} disabled={!selected || busy || loading} onClick={() => void save({ operation: 'LINK', compareciente_id: selected })}>Vincular cónyuge</button>
        </>}
      </>}
      {data?.state === 'VINCULADO' && <>
        <dl>
          <dt>Nombre</dt><dd><Link to={`/comparecientes/${encodeURIComponent(data.spouse.id)}`}>{data.spouse.nombre}</Link></dd>
          <dt>Régimen en esta ficha</dt><dd>{regime?.replaceAll('_', ' ') || 'No especificado'}</dd>
          <dt>Identificación del cónyuge</dt><dd>{!data.spouse.can_read_identity ? 'No tienes permiso para consultar la identificación.' : data.spouse.identificacion ? <>
            {data.spouse.identificacion.tipo_identificacion}{data.spouse.identificacion.numero && ` · ${data.spouse.identificacion.numero}`}{data.spouse.identificacion.fecha_vencimiento && ` · Vencimiento: ${data.spouse.identificacion.fecha_vencimiento.slice(0, 10)}`}
          </> : 'Sin identificación registrada. Puedes consultarla o agregarla desde la ficha del cónyuge.'}</dd>
        </dl>
        {canWrite && (unlink ? <>
          <p>¿Retirar el vínculo de ambas fichas? No se eliminarán sus datos ni los documentos.</p>
          <div className={styles.spouseActions}><button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setUnlink(false)}>Cancelar</button><button type="button" className={styles.secondaryButton} disabled={busy || loading} onClick={() => void save({ operation: 'UNLINK', relation_id: data.relation_id })}>Confirmar retiro</button></div>
        </> : <button type="button" className={styles.secondaryButton} disabled={busy || loading} onClick={() => setUnlink(true)}>Retirar vínculo</button>)}
      </>}
    </div>
  </details>;
}
