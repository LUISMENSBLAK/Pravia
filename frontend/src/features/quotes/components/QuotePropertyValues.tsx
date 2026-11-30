import { useEffect, useId, useState, type FormEvent } from 'react';
import { LoaderCircle, Save } from 'lucide-react';
import { quotesService } from '../quotes.service';
import type { Quote } from '../quotes.types';
import styles from '../Quotes.module.css';
import propertyStyles from './QuotePropertyValues.module.css';
import type { CommercialPropertyState } from '../../properties/commercialProperty';

const fromQuote = (quote: Quote) => ({ operationValue: quote.valor_operacion == null ? '' : String(quote.valor_operacion),
  cadastralValue: quote.valor_catastral == null ? '' : String(quote.valor_catastral),
  appraisalValue: quote.valor_avaluo == null ? '' : String(quote.valor_avaluo) });
const fromSimulation = (quote: Quote) => ({ operationValue: quote.valores_simulacion_predio?.valor_operacion ?? '',
  cadastralValue: quote.valores_simulacion_predio?.valor_catastral ?? '', appraisalValue: quote.valores_simulacion_predio?.valor_avaluo ?? '' });
const fields = [
  { key: 'operationValue', label: 'Valor de operación (MXN)', money: true },
  { key: 'cadastralValue', label: 'Valor catastral (MXN)', money: true },
  { key: 'appraisalValue', label: 'Valor de avalúo (MXN)', money: true },
] as const;

export function QuotePropertyValues({ quote, canWrite: allowed, onSaved, notify, linkedState, onDirtyChange }: {
  quote: Quote; canWrite: boolean; onSaved: () => Promise<void> | void; notify: (message: string) => void;
  linkedState?: CommercialPropertyState; onDirtyChange?: (dirty: boolean) => void;
}) {
  const linked = linkedState?.source === 'PREDIO_MASTER';
  const stored = linked ? fromSimulation(quote) : fromQuote(quote);
  const [values, setValues] = useState(stored);
  const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const fieldId = useId();
  const canWrite = allowed && !linkedState?.property?.archived_at && !['ACEPTADA', 'ACEPTO_ANTICIPO', 'CONVERTIDA_EXPEDIENTE'].includes(String(quote.workflow?.stage ?? quote.estado));
  useEffect(() => { setValues(stored); setError(''); }, [quote.id, quote.updated_at, linked, stored.operationValue, stored.cadastralValue, stored.appraisalValue]);
  const dirty = JSON.stringify(values) !== JSON.stringify(stored);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  const master = linkedState?.property;
  const baseline = { operationValue: master?.valor_operacion, cadastralValue: master?.valor_catastral, appraisalValue: master?.valor_avaluo };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canWrite || saving) return;
    const invalid = fields.find((field) => field.money && values[field.key].trim() && !/^\d{1,14}(?:\.\d{1,2})?$/.test(values[field.key].trim()));
    if (invalid) return setError(`${invalid.label}: captura un importe no negativo con máximo dos decimales.`);
    setSaving(true); setError('');
    try {
      const update = linked ? quotesService.updatePropertySimulation : quotesService.updatePropertyValues;
      await update(quote.id, {
        operationValue: values.operationValue.trim() || null,
        cadastralValue: values.cadastralValue.trim() || null,
        appraisalValue: values.appraisalValue.trim() || null,
      }, quote.updated_at);
      await onSaved(); notify(linked ? 'Simulación guardada sólo en esta cotización. La ficha maestra no cambió.' : 'Datos del inmueble guardados. El presupuesto y los cobros no cambiaron.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'No pudimos guardar los datos del inmueble.'); }
    finally { setSaving(false); }
  };
  return <section className={styles.detailSection} aria-labelledby="quote-property-values-title">
    <header><div><h2 id="quote-property-values-title">Datos del inmueble y de la operación</h2>
    <p>{linked ? 'La ficha maestra aporta los valores de referencia. Escribe importes alternativos para simular únicamente en esta cotización. Un campo vacío conserva el valor del predio.' : 'Operación, catastro y avalúo son opcionales. Capturarlos no agrega cargos ni registra pagos. Los datos prediales históricos se conservan.'}</p></div></header>
    <div className={propertyStyles.body}>
    {error && <div className={styles.formError} role="alert">{error}</div>}
    <form onSubmit={submit}>
      <fieldset className={propertyStyles.fields} disabled={!canWrite || saving}>
        <legend>{linked ? 'Valores de simulación · opcionales' : 'Valores del inmueble · opcionales'}</legend>
        <div className={propertyStyles.grid}>{fields.map((field) => <label key={field.key}>
          <span id={`${fieldId}-${field.key}-name`}>{field.label}</span><input type={field.money ? 'number' : 'text'} inputMode={field.money ? 'decimal' : 'text'}
            aria-labelledby={`${fieldId}-${field.key}-name`} aria-describedby={linked ? `${fieldId}-${field.key}-reference` : undefined}
            min={field.money ? '0' : undefined} step={field.money ? '0.01' : undefined} maxLength={field.money ? undefined : 180}
            value={values[field.key]} placeholder={baseline[field.key] == null ? 'Sin información' : String(baseline[field.key])} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} />
          {linked && <small id={`${fieldId}-${field.key}-reference`}>Ficha maestra: {baseline[field.key] == null ? 'sin dato' : String(baseline[field.key])}</small>}
        </label>)}</div>
      </fieldset>
      {canWrite && <footer className={`${styles.inlineBudgetActions} ${propertyStyles.actions}`}><span>{dirty ? 'Hay cambios sin guardar.' : 'Datos guardados.'}</span><div>
        <button type="button" className={styles.secondaryButton} disabled={!dirty || saving} onClick={() => { setValues(stored); setError(''); }}>Descartar</button>
        <button type="submit" className={styles.primaryButton} disabled={!dirty || saving}>{saving ? <LoaderCircle className={styles.spin} size={17} /> : <Save size={17} />}{linked ? 'Guardar simulación' : 'Guardar datos del inmueble'}</button>
      </div></footer>}
    </form></div>
  </section>;
}
