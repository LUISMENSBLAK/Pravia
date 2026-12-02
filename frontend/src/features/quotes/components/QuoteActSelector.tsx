import { useEffect, useState, type FormEvent } from 'react';
import { quotesService } from '../quotes.service';
import type { Quote, QuoteActTypeOption } from '../quotes.types';
import styles from '../Quotes.module.css';

export function QuoteActSelector({ quote, canEdit, onSaved }: { quote: Quote; canEdit: boolean; onSaved: () => void | Promise<void> }) {
  const [options, setOptions] = useState<QuoteActTypeOption[]>([]); const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(''); const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const [editing, setEditing] = useState<{ id: string; kind: 'QUITAR' | 'REEMPLAZAR'; name: string } | null>(null);
  useEffect(() => { if (!canEdit) return; const abort = new AbortController(); void quotesService.actTypes(abort.signal).then((data) => setOptions(data))
    .catch(() => { if (!abort.signal.aborted) setError('No pudimos cargar los actos. Recarga la ficha para reintentar.'); })
    .finally(() => { if (!abort.signal.aborted) setLoading(false); }); return () => abort.abort(); }, [canEdit]);
  const available = options.filter((option) => !quote.actos?.some((act) => act.tipo_acto_id === option.id));
  const visible = available.filter((option) => option.nombre.toLocaleLowerCase('es').includes(search.toLocaleLowerCase('es')));
  const reset = () => { setEditing(null); setSelected(''); setSearch(''); setError(''); };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (!canEdit || (editing?.kind !== 'QUITAR' && !selected) || saving) return; setSaving(true); setError('');
    try {
      if (editing?.kind === 'QUITAR') await quotesService.reviseAct(quote.id, editing.id, { action: 'QUITAR' });
      else if (editing) await quotesService.reviseAct(quote.id, editing.id, { action: 'REEMPLAZAR', tipo_acto_id: selected });
      else await quotesService.attachAct(quote.id, selected);
      reset(); await onSaved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'No pudimos guardar el cambio de acto.'); } finally { setSaving(false); }
  };
  return <>{quote.actos?.length ? <ul className={styles.documentList}>{quote.actos.map((item) => <li key={item.id}>
    <span><strong>{item.tipo_acto.nombre}</strong><small>{item.tipo_acto.codigo_catalogo || 'Acto de esta Notaría'}</small></span>
    {canEdit && !editing && <div className={styles.quoteActActions}>
      <button type="button" className={styles.secondaryButton} disabled={saving} aria-label={`Cambiar ${item.tipo_acto.nombre}`} onClick={() => { reset(); setEditing({ id: item.id, name: item.tipo_acto.nombre, kind: 'REEMPLAZAR' }); }}>Cambiar</button>
      <button type="button" className={styles.secondaryButton} disabled={saving} aria-label={`Quitar ${item.tipo_acto.nombre}`} onClick={() => { reset(); setEditing({ id: item.id, name: item.tipo_acto.nombre, kind: 'QUITAR' }); }}>Quitar</button>
    </div>}
  </li>)}</ul> : <p className={styles.sectionEmpty}>Sin actos vinculados.</p>}
  {canEdit && <form className={styles.dialogForm} style={{ padding: 'var(--space-4)' }} onSubmit={submit} aria-label={editing ? `${editing.kind === 'QUITAR' ? 'Quitar' : 'Cambiar'} ${editing.name}` : 'Agregar acto'}>
    {error && <p role="alert" className={styles.formError}>{error}</p>}
    {!quote.actos?.length && <p className={styles.contractNotice}>Selecciona un acto antes de generar la cotización.</p>}
    {editing && <p className={styles.contractNotice}><strong>{editing.kind === 'QUITAR' ? 'Quitar' : 'Cambiar'} {editing.name}.</strong> El presupuesto no se modifica; revisa los conceptos si dependían de este acto.</p>}
    {editing?.kind !== 'QUITAR' && <>
    <label><span>Buscar acto existente</span><input type="search" value={search} disabled={saving} onChange={(event) => { setSearch(event.target.value); setSelected(''); }} /></label>
    <label><span>Acto del catálogo</span><select value={selected} disabled={loading || saving} onChange={(event) => setSelected(event.target.value)}>
      <option value="">{loading ? 'Cargando actos…' : 'Selecciona un acto'}</option>{visible.map((option) => <option key={option.id} value={option.id}>{option.nombre}</option>)}
    </select></label></>}
    <div className={styles.quoteActActions}>
      {editing && <button type="button" className={styles.secondaryButton} disabled={saving} onClick={reset}>Cancelar</button>}
      <button type="submit" className={editing ? styles.primaryButton : styles.secondaryButton} disabled={(editing?.kind !== 'QUITAR' && !selected) || saving}>{saving ? 'Guardando…' : editing?.kind === 'QUITAR' ? 'Confirmar retiro' : editing ? 'Confirmar cambio' : 'Agregar acto a la cotización'}</button>
    </div>
  </form>}</>;
}
