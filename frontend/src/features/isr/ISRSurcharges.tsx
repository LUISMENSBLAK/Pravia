import { useState } from 'react';
import { isrService } from './isr.service';
import type { ISRV3PartyResult } from './isr.types';
import styles from './ISRSurcharges.module.css';

const money = (value: unknown) => typeof value === 'string' && value !== '' && Number.isFinite(Number(value)) ? new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(value)) : 'Sin información';
type Payment = { id: string; date: string; amount: string; evidence: string };
export function ISRSurcharges({ calculationId, version, parties, acquisitionParties = [], disabled }: { calculationId: string; version: number; parties: ISRV3PartyResult[]; acquisitionParties?: ISRV3PartyResult[]; disabled: boolean }) {
  const eligible = [
    ...parties.map(item => ({ ...item, principal: item.distribution?.status === 'PENDIENTE_INFORMACION' ? null : item.distribution?.status === 'DETERMINADO' ? item.distribution.federalRemainder : item.amount, obligation: 'ENAJENACION' as const })),
    ...acquisitionParties.map(item => ({ ...item, principal: item.amount, obligation: 'ADQUISICION' as const })),
  ].filter(item => item.principal !== null && Number(item.principal) > 0);
  const [partyId, setPartyId] = useState(''), [due, setDue] = useState(''), [paid, setPaid] = useState('');
  const [payments, setPayments] = useState<Payment[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [result, setResult] = useState<Record<string, unknown> | null>(null);
  if (!eligible.length) return null;
  const selected = eligible.find(item => item.partyId === partyId);
  const change = (setter: (value: string) => void, value: string) => { setter(value); setResult(null); setError(''); };
  const changePayments = (next: Payment[]) => { setPayments(next); setResult(null); setError(''); };
  const calculate = async () => {
    if (!selected || disabled || busy) return;
    setBusy(true); setError(''); setResult(null);
    try { setResult(await isrService.surcharges({ calculation_id: calculationId, expected_version: version, party_id: partyId, due_date: due, payment_date: paid,
      ...(selected.obligation === 'ADQUISICION' && { obligation: selected.obligation }),
      ...(payments.length > 0 && { prior_payments: payments.map(({ amount, date, evidence }) => ({ amount, date, evidence })) }),
    })); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'No fue posible estimar los accesorios.'); }
    finally { setBusy(false); }
  };
  return <details className={styles.panel}><summary>Calcular actualización y recargos</summary>
    <p>Simulación de accesorios federales sobre la versión {version}. No cambia el ISR original, no registra pagos y no incluye multas.</p>
    <div className={styles.fields}>
      <label><span>Contribuyente e ISR original</span><select value={partyId} disabled={disabled || busy} onChange={(event) => { change(setPartyId, event.target.value); setPayments([]); }}><option value="">Selecciona una obligación</option>{eligible.map((party) => <option key={party.partyId} value={party.partyId}>{party.partyName} · {party.obligation === 'ADQUISICION' ? 'Adquisición' : 'Enajenación'} · {money(party.principal)}</option>)}</select></label>
      <label><span>Fecha legal de vencimiento confirmada</span><input type="date" value={due} disabled={disabled || busy} onChange={(event) => change(setDue, event.target.value)} /></label>
      <label><span>Fecha hipotética de pago</span><input type="date" value={paid} disabled={disabled || busy} onChange={(event) => change(setPaid, event.target.value)} /></label>
    </div>
    {selected && <div><p>Si hubo abonos acreditados a capital antes del vencimiento, puedes deducirlos aquí. Los abonos extemporáneos requieren revisión separada.</p>
      {payments.map((payment, index) => <fieldset key={payment.id} className={styles.fields} disabled={disabled || busy}><legend>Abono {index + 1} acreditado a capital</legend>
        {([{ key: 'date', label: 'Fecha del abono', type: 'date' }, { key: 'amount', label: 'Importe abonado a capital', type: 'text' }, { key: 'evidence', label: 'Referencia de acreditación', type: 'text' }] as const).map(field => <label key={field.key}><span>{field.label}</span><input type={field.type} inputMode={field.key === 'amount' ? 'decimal' : undefined} value={payment[field.key]} maxLength={field.key === 'evidence' ? 250 : undefined} onChange={event => changePayments(payments.map(item => item.id === payment.id ? { ...item, [field.key]: event.target.value } : item))} /></label>)}
        <button type="button" onClick={() => changePayments(payments.filter(item => item.id !== payment.id))}>Quitar abono {index + 1}</button>
      </fieldset>)}
      <button type="button" disabled={disabled || busy || payments.length >= 50} onClick={() => changePayments([...payments, { id: crypto.randomUUID(), amount: '', date: '', evidence: '' }])}>Agregar abono a capital</button>
    </div>}
    <button type="button" disabled={disabled || busy || !selected || !due || !paid || payments.some(item => !item.amount.trim() || !item.date || !item.evidence.trim())} onClick={() => void calculate()}>{busy ? 'Calculando accesorios…' : 'Estimar actualización y recargos'}</button>
    {error && <p role="alert">{error}</p>}
    {result && <section aria-label="Estimación de actualización y recargos"><dl>{[['ISR original', result.originalPrincipal ?? result.principal], ...(Number(result.priorPrincipal) > 0 ? [['Abonos acreditados', result.priorPrincipal], ['Principal pendiente', result.principal]] : []), ['Actualización', result.updateAmount], ['Recargos', result.surcharges], ['Total estimado a la fecha', result.total]].map(([label, value]) => <div key={String(label)}><dt>{String(label)}</dt><dd>{money(value)}</dd></div>)}</dl>
      <p>{String(result.delayMonths)} periodo(s) de mora · factor {String(result.updateFactor)}. Se conserva la procedencia de las referencias en auditoría.</p>
    </section>}
  </details>;
}
