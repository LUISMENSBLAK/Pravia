import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { LoaderCircle } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { ComparecientePicker } from '../../comparecientes/components/ComparecientePicker';
import type { ComparecienteListItem } from '../../comparecientes/comparecientes.types';
import type { Quote } from '../quotes.types';
import { quotesService } from '../quotes.service';
import { QuoteDrawer } from './QuoteDrawer';
import styles from '../Quotes.module.css';

export function NewQuoteFlow({ initialProspectId, onClose, onCreated }: { initialProspectId?: string; onClose: () => void; onCreated: (quote: Quote) => void }) {
  const { user } = useAuth();
  const [key] = useState(() => crypto.randomUUID());
  const [applicant, setApplicant] = useState<ComparecienteListItem | null>(null);
  const [provisionalName, setProvisionalName] = useState(''); const [context, setContext] = useState('');
  const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const inFlight = useRef(false);
  const canReadParties = user?.permissions?.includes('comparecientes.read') ?? false;
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (inFlight.current) return;
    inFlight.current = true; setSaving(true); setError('');
    try { onCreated(await quotesService.createDirect({ formalApplicantId: applicant?.id ?? null, ...(!applicant && provisionalName.trim() ? { provisionalApplicantName: provisionalName.trim() } : {}), operationContext: context.trim(), idempotencyKey: key, confirm: true })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'No pudimos crear la cotización.'); }
    finally { inFlight.current = false; setSaving(false); }
  };
  if (initialProspectId) return <QuoteDrawer title="Nueva cotización desde Prospecto" onClose={onClose}>
    <p>Conserva los datos y documentos del prospecto utilizando su acción Convertir en cotización.</p>
    <Link className={styles.primaryButton} to={`/prospectos/${encodeURIComponent(initialProspectId)}`} onClick={onClose}>Ir al prospecto de origen</Link>
  </QuoteDrawer>;
  return <QuoteDrawer title="Nueva cotización" subtitle="Alta directa, sin crear un Prospecto." onClose={saving ? () => {} : onClose} footer={<>
    <button type="button" className={styles.secondaryButton} disabled={saving} onClick={onClose}>Cancelar</button>
    <button type="submit" form="direct-quote-form" className={styles.primaryButton} disabled={saving}>{saving && <LoaderCircle className={styles.spin} size={17} />}{saving ? 'Creando cotización…' : 'Crear cotización'}</button>
  </>}>
    <form id="direct-quote-form" className={styles.dialogForm} onSubmit={submit}>
      {error && <div role="alert" className={styles.formError}>{error}</div>}
      <p>Responsable inicial: <strong>{user?.name || 'Tu usuario actual'}</strong>. Se asignará folio automáticamente.</p>
      {canReadParties
        ? <ComparecientePicker label="Cliente (opcional)" value={applicant} onChange={setApplicant} freeText={{ value: provisionalName, onChange: setProvisionalName }} disabled={saving} />
        : <label><span>Cliente (opcional)</span><input value={provisionalName} maxLength={200} disabled={saving} onChange={(event) => setProvisionalName(event.target.value)} /></label>}
      <small>Escribe el nombre para guardarlo sólo en esta cotización, o selecciona un compareciente existente. El vínculo a una ficha será obligatorio al convertir en expediente.</small>
      <label><span>Contexto de la operación (opcional)</span><textarea rows={3} maxLength={4000} value={context} disabled={saving} onChange={(event) => setContext(event.target.value)} /></label>
      <p className={styles.contractNotice}>El acto puede seleccionarse en la ficha. Será obligatorio antes de generar la cotización. No se crean presupuestos, pagos ni documentos al abrir este borrador.</p>
    </form>
  </QuoteDrawer>;
}
