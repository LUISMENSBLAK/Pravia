import { useEffect, useRef, useState } from 'react';
import { categoryLabel, documentCategories, singleDocumentSlot } from '../documentClassification';
import type { WorkspaceDocument } from './ComparecienteDocuments';
import styles from '../Comparecientes.module.css';
import dialogStyles from './DocumentClassificationDialog.module.css';

export function DocumentClassificationDialog({ document, documents, restore = false, onClose, onSave }: {
  document: WorkspaceDocument; documents: WorkspaceDocument[]; restore?: boolean; onClose(): void;
  onSave(category: string, vigencia: 'VIGENTE' | 'HISTORICO', replaceDocumentId?: string): Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [category, setCategory] = useState(document.category || 'OTROS');
  const [vigencia, setVigencia] = useState<'VIGENTE'|'HISTORICO'>(restore || document.temporary ? 'VIGENTE' : document.vigencia || 'VIGENTE');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const occupied = !document.temporary && vigencia === 'VIGENTE' && singleDocumentSlot(category)
    ? documents.filter(item => item.id !== document.id && item.vigencia !== 'HISTORICO' && item.category === category) : [];
  useEffect(() => {
    const previous = window.document.activeElement as HTMLElement | null;
    if (typeof ref.current?.showModal === 'function') ref.current.showModal(); else ref.current?.setAttribute('open', '');
    return () => previous?.focus();
  }, []);
  const save = async () => {
    setBusy(true); setError('');
    try { await onSave(category, vigencia, occupied.length === 1 && confirmed ? occupied[0].id : undefined); onClose(); }
    catch (err) { setError(err instanceof Error ? err.message : 'No pudimos guardar la clasificación. Conservamos tus opciones.'); }
    finally { setBusy(false); }
  };
  return <dialog ref={ref} className={dialogStyles.dialog} aria-labelledby="document-classification-title" onCancel={event => { if (busy) event.preventDefault(); else onClose(); }}>
    <h2 id="document-classification-title">Clasificar documento</h2><p>{document.name}</p>
    <label>Tipo de este documento<select aria-label="Tipo de este documento" value={category} disabled={busy} onChange={event => { setCategory(event.target.value); setConfirmed(false); }}>{!documentCategories.some(([value]) => value === category) && <option value={category}>{categoryLabel(category)}</option>}{documentCategories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    {!document.temporary && <label>Estado documental<select value={vigencia} disabled={busy} onChange={event => { setVigencia(event.target.value as typeof vigencia); setConfirmed(false); }}><option value="VIGENTE">Vigente</option><option value="HISTORICO">Histórico</option></select></label>}
    {occupied.length > 0 && <div role="note"><p>La categoría ya tiene documento vigente: {occupied.map(item => item.name).join(', ')}.</p>{occupied.length === 1 ? <label className={dialogStyles.confirmation}><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />Confirmo sustituirlo y conservar el anterior en el historial.</label> : <p>Hay varios documentos de esta categoría. Revisa cuáles deben pasar a histórico antes de continuar.</p>}</div>}
    <p>Se conserva el archivo original. INE, pasaporte y tarjeta de residente pueden permanecer vigentes a la vez.</p>
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" className={styles.secondaryButton} disabled={busy} onClick={onClose}>Cancelar</button><button type="button" className={styles.primaryButton} disabled={busy || occupied.length > 1 || (occupied.length === 1 && !confirmed)} onClick={() => void save()}>{busy ? 'Guardando…' : 'Guardar clasificación'}</button></footer>
  </dialog>;
}
