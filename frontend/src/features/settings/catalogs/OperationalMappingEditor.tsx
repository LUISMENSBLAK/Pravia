import { useState } from 'react';
import { Button } from '../../../components/ui/Button';
import styles from './Catalogs.module.css';

const sources = [
  ['expediente.numero_pravia', 'Número del expediente'], ['expediente.descripcion', 'Descripción del expediente'],
  ['expediente.valor_operacion', 'Valor de operación'], ['expediente.fecha_estimada_firma', 'Fecha estimada de firma'],
  ['nombre_busqueda', 'Nombre completo del compareciente'], ['nombre', 'Nombre(s)'], ['apellido_paterno', 'Primer apellido'],
  ['apellido_materno', 'Segundo apellido'], ['razon_social', 'Razón social'], ['rfc', 'RFC'], ['curp', 'CURP'],
  ['fecha_nacimiento', 'Fecha de nacimiento'], ['nacionalidad', 'Nacionalidad'], ['estado_civil', 'Estado civil'], ['ocupacion', 'Ocupación'],
] as const;
const asObject = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const operationalMappings = (raw: unknown) => asObject(asObject(asObject(raw).operational_format).versions);

export function OperationalMappingEditor({ stored, apply }: { stored: unknown; apply(value: Record<string, string> | null): void }) {
  const [rows, setRows] = useState(() => Object.entries(asObject(asObject(stored).placeholders)).map(([target, source], id) => ({ id, target, source: String(source) })));
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const update = (id: number, patch: { target?: string; source?: string }) => {
    setNotice(''); setError(''); setRows(current => current.map(row => row.id === id ? { ...row, ...patch } : row));
  };
  return <>
    <p>En Word, escribe el nombre de la variable sin las llaves. Para PDF rellenable, usa el nombre del campo de texto. Usa datos de un solo tipo de sujeto por versión.</p>
    {rows.map((row, index) => <fieldset key={row.id} className={styles.choiceList}>
      <legend>Correspondencia {index + 1}</legend>
      <label>Variable o campo del archivo<input maxLength={100} value={row.target} onChange={event => update(row.id, { target: event.target.value })} /></label>
      <label>Dato de PRAVIA<select value={row.source} onChange={event => update(row.id, { source: event.target.value })}>
        <option value="">Selecciona un dato</option>
        {row.source && !sources.some(([key]) => key === row.source) && <option value={row.source}>{row.source}</option>}
        {sources.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></label>
      <Button type="button" variant="secondary" onClick={() => { setNotice(''); setError(''); setRows(current => current.filter(item => item.id !== row.id)); }}>Quitar correspondencia {index + 1}</Button>
    </fieldset>)}
    <Button type="button" variant="secondary" disabled={rows.length >= 100} onClick={() => {
      setNotice(''); setRows(current => [...current, { id: Math.max(-1, ...current.map(row => row.id)) + 1, target: '', source: '' }]);
    }}>Agregar correspondencia</Button>
    <Button type="button" variant="secondary" onClick={() => {
      setNotice(''); setError('');
      const entries = rows.map(row => [row.target.trim(), row.source] as const);
      if (entries.some(([target, source]) => !/^[a-zA-Z0-9_][a-zA-Z0-9_. -]{0,99}$/.test(target) || /(?:^|\.)(?:__proto__|constructor|prototype)(?:\.|$)/.test(target) || !source)) {
        setError('Completa correctamente el nombre y el dato de cada correspondencia.'); return;
      }
      if (new Set(entries.map(([target]) => target)).size !== entries.length || new Set(entries.map(([, source]) => source.startsWith('expediente.'))).size > 1) {
        setError('No repitas variables ni mezcles datos de expediente y compareciente en la misma versión.'); return;
      }
      apply(entries.length ? Object.fromEntries(entries) : null);
      setNotice('Mapeo aplicado al borrador. Pulsa Guardar conexiones para conservarlo.');
    }}>Aplicar mapeo al borrador</Button>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </>;
}
