import { useEffect, useState } from 'react';
import { CatalogCombobox } from '../../prospects/components/CatalogCombobox';
import { comparecientesService } from '../comparecientes.service';
import type { ComparecienteListItem } from '../comparecientes.types';

export function ComparecientePicker({ label, value, onChange, freeText, disabled }: {
  label: string;
  value: ComparecienteListItem | null;
  onChange: (value: ComparecienteListItem | null) => void;
  freeText?: { value: string; onChange: (value: string) => void };
  disabled?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<ComparecienteListItem[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void comparecientesService.list({ page: 1, pageSize: 20, sort: 'nombre:asc', ...(query.trim() ? { search: query.trim() } : {}) }, controller.signal)
        .then((result) => { if (!controller.signal.aborted) setRows(result.data); })
        .catch(() => { if (!controller.signal.aborted) setError('No pudimos buscar comparecientes.'); });
    }, 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [query]);
  return <CatalogCombobox label={label} placeholder="Nombre o RFC" value={value?.id ?? ''}
    options={rows.map((row) => ({ code: row.id, label: [row.nombre, row.rfc].filter(Boolean).join(' · ') }))}
    legacyValue={value?.nombre} onChange={(id) => onChange(rows.find((row) => row.id === id) ?? null)}
    onQueryChange={(next) => { if (next !== query) { setRows([]); setError(''); setQuery(next); } }}
    freeText={freeText} remoteOptions maxLength={200} disabled={disabled} error={error || undefined} />;
}
