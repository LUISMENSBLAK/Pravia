import { useEffect, useState } from 'react';
import { comparecientesService } from '../../comparecientes/comparecientes.service';
import type { ComparecienteListItem } from '../../comparecientes/comparecientes.types';
import { CatalogCombobox } from '../../prospects/components/CatalogCombobox';
import styles from '../Expedientes.module.css';

export function ExpedienteClientSelector({ value, currentName, disabled, onChange }: {
  value: string; currentName: string; disabled: boolean; onChange(id: string): void;
}) {
  const [search, setSearch] = useState(''); const [rows, setRows] = useState<ComparecienteListItem[]>([]);
  const [error, setError] = useState('');
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (disabled) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      void comparecientesService.list({ page: 1, pageSize: 20, sort: 'nombre:asc', ...(search.trim() ? { search: search.trim() } : {}) }, abort.signal)
        .then((result) => { if (!abort.signal.aborted) { setRows(result.data); setNames((known) => ({ ...known, ...Object.fromEntries(result.data.map((row) => [row.id, row.nombre])) })); } })
        .catch(() => { if (!abort.signal.aborted) setError('No pudimos buscar clientes. La selección guardada se conserva.'); });
    }, 180);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [search, disabled]);
  return <div className={styles.informationClient}>
    <CatalogCombobox label="Cliente" value={value} disabled={disabled} remoteOptions
      placeholder={currentName && !value ? `${currentName} (sin vincular)` : 'Buscar por nombre o RFC'}
      legacyValue={names[value] || currentName || 'Cliente seleccionado'}
      options={rows.map((row) => ({ code: row.id, label: [row.nombre, row.rfc].filter(Boolean).join(' · ') }))}
      onChange={(id) => { if (id) onChange(id); }}
      onQueryChange={(next) => { if (next !== search) { setRows([]); setError(''); setSearch(next); } }}
      error={error || undefined} />
  </div>;
}
