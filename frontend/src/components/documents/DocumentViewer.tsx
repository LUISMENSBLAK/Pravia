import { ArrowLeftRight, ChevronLeft, ChevronRight, Download, FileWarning, LoaderCircle, Maximize2, Search, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './DocumentViewer.module.css';

type Props = {
  open: boolean;
  name: string;
  mimeType?: string | null;
  url?: string;
  loading?: boolean;
  error?: string;
  initialPdfFit?: 'page' | 'width';
  initialPdfPage?: number;
  onClose(): void;
  onDownload?(): void;
  onAsk?(): void;
};

const previewKind = (mime = '', name = '') => {
  const value = `${mime} ${name}`.toLowerCase();
  const normalizedName = name.toLowerCase();
  if (value.includes('pdf') || value.endsWith('.pdf')) return 'pdf';
  if (normalizedName.endsWith('.doc') || (value.includes('msword') && !normalizedName.endsWith('.docx'))) return 'legacy-doc';
  if (value.includes('wordprocessingml') || normalizedName.endsWith('.docx')) return 'docx';
  if (value.includes('image/') || /\.(png|jpe?g|webp|bmp)$/.test(value)) return 'image';
  return 'unsupported';
};

function PreviewFallback({ onDownload }: { onDownload?: () => void }) {
  return <div className={styles.previewFallback} role="alert">
    <FileWarning aria-hidden="true" />
    <strong>No pudimos mostrar la vista previa de este documento.</strong>
    <p>Puedes descargar el archivo para abrirlo con una aplicación compatible.</p>
    {onDownload && <button type="button" onClick={onDownload}><Download />Descargar documento</button>}
  </div>;
}

function PdfPreview({ url, name, onDownload, initialFit = 'page', initialPage = 1 }: { url: string; name: string; onDownload?: () => void; initialFit?: 'page' | 'width'; initialPage?: number }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [pages, setPages] = useState<Array<{ number: number; page: any; text: string }>>([]);
  const [totalPages, setTotalPages] = useState(0);
  const [zoom, setZoom] = useState<{ mode: 'page' | 'width' | 'manual'; scale: number }>({ mode: initialFit, scale: 1 });
  const [space, setSpace] = useState({ width: 796, height: 570, top: 76 });
  const [currentPage, setCurrentPage] = useState(1);
  const [query, setQuery] = useState('');
  const [searchMessage, setSearchMessage] = useState('');
  const [unavailableSourcePage, setUnavailableSourcePage] = useState(false);
  const sourcePage = Number.isSafeInteger(initialPage) && initialPage > 1 ? initialPage : 1;
  const targetPending = useRef(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let frame = 0;
    const measure = () => {
      if (!container.clientWidth || !container.clientHeight) return;
      const style = getComputedStyle(container);
      const top = Math.ceil((toolbarRef.current?.getBoundingClientRect().height || 52) + 24);
      const next = {
        width: Math.max(1, container.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0')),
        height: Math.max(1, container.clientHeight - top - parseFloat(style.paddingBottom || '0') - 28),
        top,
      };
      setSpace(previous => previous.width === next.width && previous.height === next.height && previous.top === next.top ? previous : next);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(container);
    if (toolbarRef.current) observer?.observe(toolbarRef.current);
    window.addEventListener('resize', schedule);
    measure();
    return () => { observer?.disconnect(); window.removeEventListener('resize', schedule); cancelAnimationFrame(frame); };
  }, [state]);

  useEffect(() => {
    let active = true;
    let loadingTask: { destroy(): Promise<void> } | undefined;

    const loadPages = async () => {
      setState('loading');
      setPages([]);
      setTotalPages(0);
      setCurrentPage(1);
      setUnavailableSourcePage(false);
      targetPending.current = false;
      setZoom({ mode: initialFit, scale: 1 });
      setSearchMessage('');
      try {
        const [pdfjs, worker] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ]);
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        const decoderUrl = new URL(`${import.meta.env.BASE_URL}assets/pdfjs-${pdfjs.version}/`, window.location.href).href;
        // Use the packaged JS image decoders with the existing production CSP;
        // JBIG2/CCITT (scans) and JPEG 2000 must not need script-policy changes.
        const task = pdfjs.getDocument({ url, wasmUrl: decoderUrl, useWasm: false });
        loadingTask = task;
        const pdf = await task.promise;
        if (!active) return;
        setTotalPages(pdf.numPages);
        const validTarget = sourcePage > 1 && sourcePage <= pdf.numPages;
        targetPending.current = validTarget;
        setCurrentPage(validTarget ? sourcePage : 1);
        setUnavailableSourcePage(sourcePage > pdf.numPages);
        setState('ready');

        // Publish each page as soon as PDF.js resolves it. Text extraction remains
        // asynchronous so a large/searchable PDF never blocks its first visible page.
        for (let number = 1; number <= pdf.numPages; number += 1) {
          const page = await pdf.getPage(number);
          if (!active) return;
          setPages((current) => [...current, { number, page, text: '' }]);
          if (typeof page.getTextContent === 'function') {
            void page.getTextContent().then((content: { items?: unknown[] }) => {
              if (!active) return;
              const text = (content.items || []).map((item) => typeof item === 'object' && item !== null && 'str' in item ? String((item as { str?: unknown }).str || '') : '').join(' ');
              setPages((current) => current.map((entry) => entry.number === number ? { ...entry, text } : entry));
            }).catch(() => undefined);
          }
        }
      } catch (error) {
        if (active && !(error instanceof Error && error.name === 'RenderingCancelledException')) setState('error');
      }
    };

    void loadPages();
    return () => {
      active = false;
      void loadingTask?.destroy();
    };
  }, [url, initialFit, sourcePage]);

  const targetMounted = pages.some((item) => item.number === sourcePage);
  useEffect(() => {
    if (!targetMounted || !targetPending.current) return;
    const frame = requestAnimationFrame(() => {
      if (!targetPending.current) return;
      containerRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${sourcePage}"]`)?.scrollIntoView({ behavior: 'instant', block: 'start' });
      targetPending.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [sourcePage, targetMounted]);

  const goToPage = (page: number) => {
    const next = Math.min(Math.max(page, 1), totalPages || 1);
    if (!pages.some((item) => item.number === next)) {
      setSearchMessage(`La página ${next} todavía se está cargando.`);
      return;
    }
    targetPending.current = false;
    setCurrentPage(next);
    containerRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${next}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const search = () => {
    const term = query.trim().toLocaleLowerCase('es');
    if (!term) { setSearchMessage('Escribe un texto para buscar.'); return; }
    const found = pages.find((item, index) => index >= currentPage && item.text.toLocaleLowerCase('es').includes(term))
      || pages.find((item) => item.text.toLocaleLowerCase('es').includes(term));
    if (!found && pages.length < totalPages) { setSearchMessage(`Buscando mientras se cargan ${pages.length} de ${totalPages} páginas…`); return; }
    if (!found) { setSearchMessage('No se encontró el texto en el PDF.'); return; }
    goToPage(found.number); setSearchMessage(`Coincidencia en la página ${found.number}.`);
  };
  const scaleFor = (page: any) => {
    const base = page.getViewport({ scale: 1 });
    return zoom.mode === 'manual' ? zoom.scale : zoom.mode === 'width'
      ? space.width / base.width : Math.min(space.width / base.width, space.height / base.height);
  };
  const activePage = pages.find(item => item.number === currentPage)?.page;
  const currentScale = activePage ? scaleFor(activePage) : 1;
  const manualZoom = (delta: number) => setZoom({ mode: 'manual', scale: Math.min(4, Math.max(.1, currentScale + delta)) });
  return <div ref={containerRef} className={styles.pdfPreview} data-zoom-mode={zoom.mode} style={{ paddingTop: space.top }} aria-label={`Vista previa de ${name}`}>
    {state === 'loading' && <p className={styles.previewLoading} role="status"><LoaderCircle aria-hidden="true" />Renderizando documento…</p>}
    {state === 'error' && <PreviewFallback onDownload={onDownload} />}
    {state === 'ready' && <>
      <div ref={toolbarRef} className={styles.pdfToolbar}>
        <div className={styles.searchControl} role="search"><label htmlFor="document-viewer-search">Buscar en documento</label><div><input id="document-viewer-search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); search(); } }} /><button type="button" aria-label="Buscar en PDF" onClick={search}><Search /></button></div></div>
        <div className={styles.pageControl} aria-label="Navegación de páginas"><button type="button" aria-label="Página anterior" disabled={currentPage <= 1} onClick={() => goToPage(currentPage - 1)}><ChevronLeft /></button><span>{currentPage} / {totalPages || '—'}</span><button type="button" aria-label="Página siguiente" disabled={currentPage >= totalPages || !pages.some((item) => item.number === currentPage + 1)} onClick={() => goToPage(currentPage + 1)}><ChevronRight /></button></div>
        <div className={styles.zoomToolbar} aria-label="Controles de zoom">
          <button type="button" aria-label="Ajustar a página" aria-pressed={zoom.mode === 'page'} onClick={() => setZoom({ mode: 'page', scale: 1 })}><Maximize2 /></button>
          <button type="button" aria-label="Ajustar al ancho" aria-pressed={zoom.mode === 'width'} onClick={() => setZoom({ mode: 'width', scale: 1 })}><ArrowLeftRight /></button>
          <button type="button" aria-label="Reducir zoom" onClick={() => manualZoom(-.15)}><ZoomOut /></button><span aria-label="Nivel de zoom">{Math.round(currentScale * 100)}%</span><button type="button" aria-label="Aumentar zoom" onClick={() => manualZoom(.15)}><ZoomIn /></button>
        </div>
      </div>
      <p className={styles.visuallyHidden} aria-live="polite">{searchMessage}</p>
      {unavailableSourcePage && <p className={styles.pageLoadProgress} role="status">La página de la fuente no existe en este archivo. Se muestra la primera página.</p>}
      {pages.length < totalPages && <p className={styles.pageLoadProgress} role="status"><LoaderCircle aria-hidden="true" />Cargando páginas {pages.length} de {totalPages}…</p>}
      <div className={styles.pdfPages}>{pages.map(item => <PdfCanvas key={item.number} page={item.page} number={item.number} total={totalPages} name={name} scale={scaleFor(item.page)} />)}</div>
    </>}
  </div>;
}

function PdfCanvas({ page, number, total, name, scale }: { page: any; number: number; total: number; name: string; scale: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true; let task: { promise: Promise<void>; cancel(): void } | undefined;
    const render = async () => {
      setReady(false);
      setFailed(false);
      const canvas = ref.current; if (!canvas) return;
      try {
        const viewport = page.getViewport({ scale });
        const pixelRatio = Math.min(window.devicePixelRatio || 1, 2); const context = canvas.getContext('2d', { alpha: false }); if (!context) return;
        canvas.width = Math.floor(viewport.width * pixelRatio); canvas.height = Math.floor(viewport.height * pixelRatio); canvas.style.width = `${Math.floor(viewport.width)}px`; canvas.style.height = `${Math.floor(viewport.height)}px`;
        const renderTask = page.render({ canvas, canvasContext: context, viewport, transform: pixelRatio === 1 ? undefined : [pixelRatio, 0, 0, pixelRatio, 0, 0] });
        task = renderTask;
        await renderTask.promise;
        if (active) setReady(true);
      } catch (error) {
        if (active && !(error instanceof Error && error.name === 'RenderingCancelledException')) setFailed(true);
      }
    };
    void render(); return () => { active = false; task?.cancel(); };
  }, [page, scale]);
  return <figure data-pdf-page={number}><canvas ref={ref} data-preview-loaded={ready ? 'true' : 'false'} aria-label={`Página ${number} de ${name}`} />{failed && <p role="alert">No se pudo dibujar esta página.</p>}<figcaption>Página {number} de {total}</figcaption></figure>;
}

const sanitizeDocxPreview = (root: HTMLElement) => {
  root.querySelectorAll('script,iframe,object,embed,form,meta,link').forEach((node) => node.remove());
  root.querySelectorAll('*').forEach((node) => [...node.attributes].forEach((attribute) => {
    const name = attribute.name.toLowerCase();
    const value = attribute.value.trim();
    if (name.startsWith('on') || name === 'contenteditable'
      || (/^(href|src|xlink:href)$/i.test(name) && !/^(#|blob:|data:image\/|data:font\/)/i.test(value))) {
      node.removeAttribute(attribute.name);
    }
  }));
};

function DocxPreview({ url, name, onDownload }: { url: string; name: string; onDownload?: () => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stylesRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [pageWidth, setPageWidth] = useState(816);
  const [viewportWidth, setViewportWidth] = useState(1100);
  const [zoom, setZoom] = useState<number | null>(null);
  const fitZoom = Math.min(1, Math.max(.25, (viewportWidth - 56) / pageWidth));
  const effectiveZoom = zoom ?? fitZoom;
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const update = () => setViewportWidth(container.clientWidth || 1100);
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(container);
    return () => observer?.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    const objectUrls: string[] = [];
    const load = async () => {
      setState('loading');
      setZoom(null);
      try {
        const [response, { renderAsync }] = await Promise.all([fetch(url), import('docx-preview')]);
        if (!response.ok) throw new Error('download failed');
        const body = document.createElement('div');
        const styles = document.createElement('div');
        await renderAsync(await response.arrayBuffer(), body, styles, {
          breakPages: true,
          ignoreLastRenderedPageBreak: false,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          renderAltChunks: false,
          className: 'pravia-docx',
        });
        sanitizeDocxPreview(body);
        sanitizeDocxPreview(styles);
        if (!active) return;
        const firstPage = body.querySelector<HTMLElement>('section.pravia-docx');
        if (!firstPage) throw new Error('no pages');
        body.querySelectorAll<HTMLElement>('[src], [href]').forEach((element) => {
          for (const attribute of ['src', 'href']) {
            const value = element.getAttribute(attribute);
            if (value?.startsWith('blob:')) objectUrls.push(value);
          }
        });
        contentRef.current?.replaceChildren(...Array.from(body.childNodes));
        stylesRef.current?.replaceChildren(...Array.from(styles.childNodes));
        setPageWidth(firstPage.offsetWidth || 816);
        setState('ready');
      } catch {
        if (active) setState('error');
      }
    };
    void load();
    return () => {
      active = false;
      objectUrls.forEach((value) => URL.revokeObjectURL(value));
      contentRef.current?.replaceChildren();
      stylesRef.current?.replaceChildren();
    };
  }, [url]);
  return <div ref={containerRef} className={styles.docxPreview} aria-label={`Vista previa de ${name}`}>
    {state === 'loading' && <p className={styles.previewLoading} role="status"><LoaderCircle aria-hidden="true" />Maquetando páginas de Word…</p>}
    {state === 'error' && <PreviewFallback onDownload={onDownload} />}
    {state === 'ready' && <><div className={styles.zoomToolbar} aria-label="Controles de zoom"><button type="button" aria-label="Ajustar al ancho" onClick={() => setZoom(null)}><Maximize2 /></button><button type="button" aria-label="Reducir zoom" onClick={() => setZoom((value) => Math.max(.25, (value ?? fitZoom) - .1))}><ZoomOut /></button><span>{Math.round(effectiveZoom * 100)}%</span><button type="button" aria-label="Aumentar zoom" onClick={() => setZoom((value) => Math.min(1.6, (value ?? fitZoom) + .1))}><ZoomIn /></button></div><p className={styles.docxPageCount}>Vista maquetada · la paginación puede variar respecto a Word</p></>}
    <div ref={stylesRef} hidden aria-hidden="true" />
    <div ref={contentRef} className={styles.docxContent} style={{ zoom: effectiveZoom }} data-preview-loaded={state === 'ready' ? 'true' : 'false'} onClick={(event) => { if ((event.target as Element).closest('a')) event.preventDefault(); }} />
  </div>;
}

function ImagePreview({ url, name, onDownload }: { url: string; name: string; onDownload?: () => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [zoom, setZoom] = useState(1);
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 800, height: 600 });
  useEffect(() => {
    if (state !== 'ready') return;
    const update = () => {
      const container = containerRef.current;
      if (!container) return;
      setViewport({ width: Math.max(1, container.clientWidth - 48), height: Math.max(1, container.clientHeight - 88) });
    };
    update();
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (containerRef.current) observer?.observe(containerRef.current);
    return () => { window.removeEventListener('resize', update); observer?.disconnect(); };
  }, [state]);
  const fit = naturalSize.width && naturalSize.height ? Math.min(1, viewport.width / naturalSize.width, viewport.height / naturalSize.height) : 1;
  const renderedWidth = Math.max(1, naturalSize.width * fit * zoom);
  const renderedHeight = Math.max(1, naturalSize.height * fit * zoom);
  return <div ref={containerRef} className={styles.imagePreview}>
    {state === 'loading' && <p className={styles.previewLoading} role="status"><LoaderCircle aria-hidden="true" />Preparando imagen…</p>}
    {state === 'error' && <PreviewFallback onDownload={onDownload} />}
    {state === 'ready' && <div className={styles.zoomToolbar} aria-label="Controles de zoom"><button type="button" aria-label="Ajustar a página" onClick={() => setZoom(1)}><Maximize2 /></button><button type="button" aria-label="Reducir zoom" onClick={() => setZoom((value) => Math.max(.5, value - .15))}><ZoomOut /></button><span>{Math.round(zoom * 100)}%</span><button type="button" aria-label="Aumentar zoom" onClick={() => setZoom((value) => Math.min(2.5, value + .15))}><ZoomIn /></button></div>}
    <div className={styles.imageStage} style={state === 'ready' ? { width: `${Math.max(viewport.width, renderedWidth)}px`, height: `${Math.max(viewport.height, renderedHeight)}px` } : undefined}>
      <img
        src={url}
        alt={`Vista previa de ${name}`}
        data-preview-loaded={state === 'ready' ? 'true' : 'false'}
        hidden={state === 'error'}
        style={state === 'ready' ? { width: `${renderedWidth}px`, height: `${renderedHeight}px` } : undefined}
        onLoad={(event) => { setNaturalSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }); setState('ready'); }}
        onError={() => setState('error')}
      />
    </div>
  </div>;
}

export function DocumentViewer({ open, name, mimeType, url, loading, error, initialPdfFit, initialPdfPage, onClose, onDownload, onAsk }: Props) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusables = () => [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),[href],select,textarea,[tabindex]:not([tabindex="-1"])') || [])];
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { onClose(); return; }
      if (event.key !== 'Tab') return;
      const items = focusables(); if (!items.length) return;
      const first = items[0]; const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', keyboard);
    const frame = requestAnimationFrame(() => (dialogRef.current?.querySelector<HTMLElement>('[data-viewer-close]') ?? focusables()[0])?.focus());
    return () => { cancelAnimationFrame(frame); window.removeEventListener('keydown', keyboard); document.body.style.overflow = previousOverflow; previous?.focus(); };
  }, [open, onClose]);
  if (!open) return null;
  const kind = previewKind(mimeType || '', name);
  return createPortal(<div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} className={styles.viewer} role="dialog" aria-modal="true" aria-labelledby="document-viewer-title">
      <header><div><span>Vista previa protegida</span><h2 id="document-viewer-title">{name}</h2></div><div>{onAsk && <button type="button" className={styles.askButton} onClick={onAsk}>Preguntar a IA</button>}{onDownload && <button type="button" onClick={onDownload} aria-label={`Descargar ${name}`}><Download /></button>}<button type="button" onClick={onClose} data-viewer-close aria-label="Cerrar vista previa"><X /></button></div></header>
      <div className={styles.canvas}>
        {loading && <p className={styles.previewLoading} role="status"><LoaderCircle aria-hidden="true" />Preparando vista previa…</p>}
        {error && <PreviewFallback onDownload={onDownload} />}
        {!loading && !error && url && kind === 'pdf' && <PdfPreview url={url} name={name} onDownload={onDownload} initialFit={initialPdfFit} initialPage={initialPdfPage} />}
        {!loading && !error && url && kind === 'docx' && <DocxPreview url={url} name={name} onDownload={onDownload} />}
        {!loading && !error && url && kind === 'image' && <ImagePreview url={url} name={name} onDownload={onDownload} />}
        {!loading && !error && kind === 'legacy-doc' && <div className={styles.unsupported} role="alert"><strong>El archivo usa el formato antiguo .DOC</strong><p>PRAVIA conserva el original y su trazabilidad, pero no puede extraerlo ni mostrarlo de forma fiable. Descárgalo para revisión manual o guarda una copia como .DOCX o PDF.</p>{onDownload && <button type="button" onClick={onDownload}><Download />Descargar documento</button>}</div>}
        {!loading && !error && !url && kind !== 'unsupported' && kind !== 'legacy-doc' && <PreviewFallback onDownload={onDownload} />}
        {!loading && !error && kind === 'unsupported' && <div className={styles.unsupported}><strong>Vista previa no disponible para este formato</strong><p>Puedes descargar el archivo para abrirlo con una aplicación compatible.</p>{onDownload && <button type="button" onClick={onDownload}><Download />Descargar documento</button>}</div>}
      </div>
    </section>
  </div>, document.body);
}
