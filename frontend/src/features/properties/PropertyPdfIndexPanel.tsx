import { useEffect, useRef, useState } from 'react';
import { propertiesService, type PropertyPdfIndex } from './properties.service';
import styles from './PropertyWorkspace.module.css';

export function PropertyPdfIndexPanel({ propertyId, documentId, canProcess, disabled, onUsePage }: {
  propertyId: string; documentId: string; canProcess: boolean; disabled: boolean; onUsePage: (page: number) => string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [state, setState] = useState<PropertyPdfIndex>();
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const stop = useRef(false);
  const live = useRef(true);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; stop.current = true; request.current?.abort(); };
  }, []);

  const read = async (term: string, after = 0) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setReading(true); setError('');
    try {
      const result = await propertiesService.pdfIndex(propertyId, documentId, term, after, controller.signal);
      if (live.current && !controller.signal.aborted) { setState(result); setSearched(term); }
    } catch (reason) {
      if (live.current && !controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'No fue posible consultar el avance.');
    } finally { if (live.current && !controller.signal.aborted) setReading(false); }
  };

  const process = async (retryPage?: number) => {
    if (busy || reading || !canProcess) return;
    stop.current = false;
    setBusy(true); setPausing(false); setError(''); setNotice('');
    try {
      let next = state?.next_page;
      do {
        const run = await propertiesService.advancePdfIndex(propertyId, documentId, retryPage);
        if (!live.current) return;
        const result = await propertiesService.pdfIndex(propertyId, documentId, searched);
        if (!live.current) return;
        setState(result);
        if (retryPage !== undefined || !result.next_page) break;
        // A concurrent session may have moved the checkpoint. Refresh once;
        // don't keep retrying if this call could not make progress.
        if (!run.indexed && next === result.next_page) break;
        next = result.next_page;
      } while (!stop.current);
    } catch (reason) { if (live.current) setError(reason instanceof Error ? reason.message : 'No fue posible continuar el OCR.'); }
    finally { if (live.current) { setBusy(false); setPausing(false); } }
  };

  if (!open) return <button type="button" className={styles.secondary} disabled={disabled} onClick={() => { setOpen(true); void read(''); }}>Consultar índice local del PDF</button>;
  return <section className={styles.pdfIndex} aria-label="Índice local del PDF">
    <div><h3>Índice local del PDF</h3><p>Busca la unidad, folio o clave y revisa sus páginas. El índice no envía el PDF a OpenAI ni modifica la ficha.</p></div>
    <div role="status" aria-live="polite">{reading ? 'Consultando el índice…' : state?.total_pages
      ? `${state.processed_pages} de ${state.total_pages} páginas procesadas · ${state.complete ? 'Lectura completa' : 'Lectura parcial'}` : 'Todavía no hay páginas indexadas.'}
      {busy && ` ${pausing ? 'Pausando al guardar este bloque…' : 'Leyendo el siguiente bloque en segundo plano…'}`}</div>
    {state?.total_pages && <progress aria-label="Páginas procesadas" value={state.processed_pages} max={state.total_pages} />}
    <div className={styles.pdfIndexControls}>
      {canProcess && (busy ? <button type="button" className={styles.secondary} disabled={pausing} onClick={() => { stop.current = true; setPausing(true); }}>Pausar después de este bloque</button>
        : state?.next_page != null && <button type="button" className={styles.secondary} disabled={disabled || reading} onClick={() => void process()}>{state.processed_pages ? 'Continuar indexación' : 'Indexar PDF'}</button>)}
      <button type="button" className={styles.secondary} disabled={busy || reading} onClick={() => void read(searched)}>Actualizar avance</button>
      <button type="button" className={styles.secondary} disabled={busy} onClick={() => { request.current?.abort(); setOpen(false); }}>Ocultar índice</button>
    </div>
    {error && <p role="alert" className={styles.notice}>{error}</p>}
    {Boolean(state?.pages_to_review.length) && <details><summary>Páginas pendientes de revisión ({state?.pages_to_review.length})</summary>
      <div className={styles.pdfIndexControls}>{state?.pages_to_review.map(page => <button key={page} type="button" className={styles.secondary} disabled={!canProcess || busy || reading || disabled} onClick={() => void process(page)}>Reintentar página {page}</button>)}</div>
    </details>}
    {Boolean(state?.processed_pages) && <>
      <form className={styles.pdfIndexSearch} onSubmit={event => { event.preventDefault(); if (!busy && !reading) void read(query.trim()); }}>
        <label className={styles.aiPageSelection}><strong>Buscar por unidad, folio o palabra</strong><input type="search" value={query} maxLength={100} onChange={event => setQuery(event.target.value)} /></label>
        <button type="submit" className={styles.secondary} disabled={busy || reading}>Buscar</button>
      </form>
      {notice && <p role="status">{notice}</p>}
      {!state?.matches.length && !reading && <p>{searched ? 'No aparece en las páginas indexadas. Prueba otra palabra o continúa la lectura.' : 'No se detectaron referencias en las páginas indexadas.'}</p>}
      {Boolean(state?.matches.length) && <ol className={styles.pdfIndexMatches}>{state!.matches.map((hit, position) => <li key={`${hit.page}:${position}`}>
        <div><strong>{hit.label}{hit.identifier ? ` ${hit.identifier}` : ''}</strong><small>Página {hit.page} · {hit.method === 'OCR' ? 'Lectura óptica' : 'Texto del PDF'}{hit.confirmedIdentifierMatch ? ' · Coincide con un identificador de la ficha' : ''}</small><p>{hit.snippet}</p></div>
        <button type="button" className={styles.secondary} disabled={disabled} onClick={() => setNotice(onUsePage(hit.page) || `Página ${hit.page} incluida para la extracción.`)}>Incluir página {hit.page}</button>
      </li>)}</ol>}
      {state?.next_result_after_page != null && <button type="button" className={styles.secondary} disabled={busy || reading} onClick={() => void read(searched, state.next_result_after_page!)}>Siguientes coincidencias</button>}
    </>}
  </section>;
}
