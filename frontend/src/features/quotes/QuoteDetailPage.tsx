import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Download, Eye, FilePlus2, FileText, LoaderCircle, Send, Trash2, X } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { DocumentViewer } from '../../components/documents/DocumentViewer';
import { downloadPrivateUrl } from '../../components/documents/documentDownload';
import { RecordCollaborators } from '../../components/collaboration/RecordCollaborators';
import { useAuth } from '../auth/AuthProvider';
import { ConvertQuoteDialog } from './components/ConvertQuoteDialog';
import { QuoteActivity } from './components/QuoteActivity';
import { QuoteConcepts } from './components/QuoteConcepts';
import { QuotePropertySection } from './components/QuotePropertySection';
import { QuoteActSelector } from './components/QuoteActSelector';
import { QuoteContractActionDialog } from './components/QuoteContractActionDialog';
import type { QuoteAcceptanceResume } from './components/QuoteContractActionDialog';
import { QuoteProgress } from './components/QuoteProgress';
import { QuoteStatusBadge } from './components/QuoteStatusBadge';
import { QuotesLoading } from './components/QuotesLoading';
import { RegisterDeliveryDialog } from './components/RegisterDeliveryDialog';
import { money, quoteDeadline, shortDate, quoteClientName, quoteActName } from './quoteFormatters';
import { quotesService } from './quotes.service';
import type { Quote, QuoteContractAction, QuoteDocument, QuoteState } from './quotes.types';
import styles from './Quotes.module.css';

type ContractDialogAction = 'COMENZAR_ELABORACION' | 'INICIAR_SEGUIMIENTO' | 'ACEPTAR' | 'RECHAZAR' | 'SUSPENDER' | 'CANCELAR';

export function QuoteDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const processedReturnedAct = useRef('');
  const { user } = useAuth();
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const [delivery, setDelivery] = useState<'NOTARIA' | 'CLIENTE' | null>(null);
  const [contractAction, setContractAction] = useState<ContractDialogAction | null>(null);
  const [acceptanceResume, setAcceptanceResume] = useState<QuoteAcceptanceResume | null>(null);
  const [convert, setConvert] = useState(() => new URLSearchParams(location.search).get('convertir') === '1');
  const [viewer, setViewer] = useState<{ document: QuoteDocument; url?: string; loading?: boolean; error?: string; source?: boolean } | null>(null);
  const canWrite = Boolean(user?.permissions?.includes('cotizaciones.write') && quote &&
    (['DIRECCION', 'ADMINISTRACION'].includes(user.role ?? '') || quote.user_id === user.id ||
      quote.collaborators?.some((item) => item.user_id === user.id)));
  const canConvert = canWrite && (user?.permissions?.includes('expedientes.write') ?? false);
  const canReadDocuments = user?.permissions?.includes('documentos.read') ?? false;
  const canDeleteDocuments = canWrite && (user?.permissions?.includes('documentos.unlink') ?? false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try { setQuote(await quotesService.getDetail(id, signal)); setStatus('ready'); }
    catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) setStatus('error'); }
  }, [id]);
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);
  const notify = (message: string) => { setToast(message); window.setTimeout(() => setToast(''), 3500); };
  useEffect(() => {
    const returned = location.state as { cfg001CreatedActId?: string; cfg001CreatedActName?: string } | null;
    const actId = returned?.cfg001CreatedActId;
    if (!actId || status !== 'ready' || !canWrite || processedReturnedAct.current === actId) return;
    processedReturnedAct.current = actId;
    void quotesService.attachAct(id, actId)
      .then(async () => { await load(); notify(`${returned?.cfg001CreatedActName || 'Acto'} quedó seleccionado en la cotización.`); })
      .catch((cause) => notify(cause instanceof Error ? cause.message : 'El acto se creó, pero no pudo vincularse a la cotización.'))
      .finally(() => navigate(`/cotizaciones/${id}`, { replace: true, state: null }));
  }, [id, load, location.state, navigate, status]);
  useEffect(() => {
    const returned = location.state as {
      quoteNewComparecienteId?: unknown;
      quoteNewComparecienteName?: unknown;
      quoteAcceptanceDraft?: { effectiveAt?: unknown; reason?: unknown; confirmedActIds?: unknown };
    } | null;
    if (status !== 'ready' || !quote || !canWrite || typeof returned?.quoteNewComparecienteId !== 'string') return;
    const actions = quote.workflow?.actions?.map((action) => typeof action === 'string' ? action : action.code) ?? [];
    if (actions.includes('ACEPTAR')) {
      const prior = returned.quoteAcceptanceDraft;
      setAcceptanceResume({
        applicantId: returned.quoteNewComparecienteId,
        applicantName: typeof returned.quoteNewComparecienteName === 'string' ? returned.quoteNewComparecienteName : 'Nuevo compareciente',
        effectiveAt: typeof prior?.effectiveAt === 'string' ? prior.effectiveAt : new Date().toISOString().slice(0, 23),
        reason: typeof prior?.reason === 'string' ? prior.reason : '',
        confirmedActIds: Array.isArray(prior?.confirmedActIds) && prior.confirmedActIds.every((value) => typeof value === 'string')
          ? prior.confirmedActIds : quote.actos?.map((item) => item.id) ?? [],
      });
      setContractAction('ACEPTAR');
    }
    navigate(`/cotizaciones/${id}`, { replace: true, state: null });
  }, [canWrite, id, location.state, navigate, quote, status]);
  const updateLegacyState = async (state: QuoteState) => {
    if (!quote) return;
    setBusy(state);
    try { await quotesService.updateState(quote.id, state); await load(); notify(state === 'ACEPTADA' ? 'Cotización histórica aceptada.' : 'Estado histórico actualizado.'); }
    catch { notify('No fue posible actualizar el estado.'); }
    finally { setBusy(''); }
  };
  const download = async (document?: QuoteDocument) => {
    if (!quote) return;
    const selected = document ?? quote.documentos?.[0]; setBusy(`download:${selected?.id ?? ''}`);
    try {
      if (!selected) throw new Error('missing');
      await quotesService.downloadQuoteDocument(quote.id, selected); notify('Descarga iniciada.');
    } catch { notify('No fue posible descargar el documento.'); }
    finally { setBusy(''); }
  };
  const view = async (document: QuoteDocument) => {
    if (!quote) return;
    setBusy(`view:${document.id}`);
    setViewer({ document, loading: true });
    try { setViewer({ document, url: await quotesService.quoteDocumentPreviewUrl(quote.id, document.id) }); }
    catch { setViewer({ document, error: 'No fue posible preparar la vista previa del documento.' }); }
    finally { setBusy(''); }
  };
  const viewSource = async () => {
    const document = quote?.fuente_notarial?.documento;
    if (!document) return;
    setViewer({ document, loading: true, source: true });
    try { setViewer({ document, url: await quotesService.documentUrl(document.id), source: true }); }
    catch { setViewer({ document, error: 'No fue posible preparar la vista previa de la fuente.', source: true }); }
  };
  const downloadSource = async (document: QuoteDocument) => {
    try { await downloadPrivateUrl(await quotesService.documentUrl(document.id), document.nombre_original); notify('Descarga iniciada.'); }
    catch { notify('No fue posible descargar la fuente notarial.'); }
  };
  const closeViewer = () => {
    if (viewer?.url) URL.revokeObjectURL(viewer.url);
    setViewer(null);
  };
  const removeDocument = async (document: QuoteDocument) => {
    if (!quote || !window.confirm(`¿Retirar “${document.nombre_original}” de esta cotización? El archivo histórico no se elimina físicamente.`)) return;
    setBusy(`delete:${document.id}`);
    try { await quotesService.deleteQuoteDocument(quote.id, document.id); await load(); notify('Documento retirado de la cotización.'); }
    catch (cause) { notify(cause instanceof Error ? cause.message : 'No fue posible retirar el documento.'); }
    finally { setBusy(''); }
  };
  const generateDocument = async () => {
    if (!quote) return;
    setBusy('generate-word');
    try {
      const word = await quotesService.generateDocument(quote.id);
      setBusy('convert-pdf');
      try {
        await quotesService.generateDocumentPdf(quote.id, word.id);
        setBusy('saving-documents');
        await load();
        notify('Word y PDF de cotización disponibles.');
      } catch (cause) {
        await load();
        notify(cause instanceof Error ? `Word guardado. Falló el PDF: ${cause.message}` : 'Word guardado. No se pudo convertir a PDF; puedes reintentar.');
      }
    }
    catch (cause) { notify(cause instanceof Error ? cause.message : 'No fue posible generar la cotización.'); }
    finally { setBusy(''); }
  };
  const retryPdf = async (document: QuoteDocument) => {
    if (!quote) return;
    setBusy(`pdf:${document.id}`);
    try { await quotesService.generateDocumentPdf(quote.id, document.id); await load(); notify('PDF de cotización disponible.'); }
    catch (cause) { await load(); notify(cause instanceof Error ? cause.message : 'No fue posible convertir a PDF. El Word permanece disponible.'); }
    finally { setBusy(''); }
  };

  if (status === 'loading') return <QuotesLoading />;
  if (status === 'error' || !quote) return <section className={styles.pageState} role="alert"><span><FileText /></span><h1>No pudimos abrir esta cotización.</h1><p>Puede que ya no exista o que no tengas acceso.</p><Link className={styles.secondaryButton} to="/cotizaciones">Volver a Cotizaciones</Link></section>;

  const deadline = quoteDeadline(quote);
  const legacyAllowed = quote.transiciones_permitidas ?? [];
  const canonical = Boolean(quote.workflow?.stage);
  const actions = (quote.workflow?.actions ?? []).map((action) => typeof action === 'string' ? action : action.code) as QuoteContractAction[];
  const accepted = quote.workflow?.stage === 'ACEPTADA' || quote.workflow?.stage === 'ACEPTO_ANTICIPO' || (!canonical && quote.estado === 'ACEPTADA');
  const nextAction = (['COMENZAR_ELABORACION', 'ENVIAR_CLIENTE', 'INICIAR_SEGUIMIENTO', 'ACEPTAR', 'CONVERTIR'] as const)
    .find((action) => actions.includes(action) && (action === 'CONVERTIR' ? canConvert && !quote.expediente : canWrite));

  return <div className={styles.detailPage} data-ai-trigger={accepted && !quote.expediente ? 'COTIZACION_ACEPTADA_SIN_EXPEDIENTE' : undefined}>
    <Link className={styles.backLink} to="/cotizaciones"><ArrowLeft size={17} />Cotizaciones</Link>
    <header className={styles.detailHeader}>
      <div><div className={styles.detailEyebrow}><QuoteStatusBadge quote={quote} />{!canonical && <span>Registro histórico</span>}</div><h1>{quote.numero_cotizacion || quote.numero_solicitud || 'Cotización'}</h1><p>{quoteClientName(quote)} · {quoteActName(quote)}</p></div>
      <div className={styles.detailActions}>
        {canWrite && (quote.presupuesto?.concepts?.length ?? 0) > 0 && <button type="button" className={styles.primaryButton} onClick={() => void generateDocument()} disabled={Boolean(busy)}>{busy ? <LoaderCircle className={styles.spin} size={17} /> : <FilePlus2 size={17} />}{busy === 'generate-word' ? 'Generando Word…' : busy === 'convert-pdf' ? 'Convirtiendo a PDF…' : busy === 'saving-documents' ? 'Guardando documentos…' : 'Generar cotización'}</button>}
        {canonical && canWrite && actions.includes('REENVIAR_CLIENTE') && <button type="button" className={styles.secondaryButton} onClick={() => setDelivery('CLIENTE')}><Send size={17} />Registrar reenvío</button>}
        {!canonical && canWrite && legacyAllowed.includes('ENVIADA_NOTARIA') && <button type="button" className={styles.secondaryButton} onClick={() => setDelivery('NOTARIA')}><Send size={17} />Enviar a notaría</button>}
        {!canonical && canWrite && legacyAllowed.includes('ENVIADA_CLIENTE') && <button type="button" className={styles.secondaryButton} onClick={() => setDelivery('CLIENTE')}><Send size={17} />Enviar a cliente</button>}
      </div>
    </header>

    <QuoteProgress quote={quote} />
    {canonical && (nextAction || quote.expediente) && <div className={styles.quoteNextAction} aria-label="Siguiente paso de la cotización">
      {nextAction === 'COMENZAR_ELABORACION' && <button type="button" className={styles.primaryButton} onClick={() => setContractAction('COMENZAR_ELABORACION')}>Comenzar elaboración</button>}
      {nextAction === 'ENVIAR_CLIENTE' && <button type="button" className={styles.primaryButton} onClick={() => setDelivery('CLIENTE')}><Send size={17} />Registrar envío al cliente</button>}
      {nextAction === 'INICIAR_SEGUIMIENTO' && <button type="button" className={styles.primaryButton} onClick={() => setContractAction('INICIAR_SEGUIMIENTO')}>Iniciar seguimiento</button>}
      {nextAction === 'ACEPTAR' && <button type="button" className={styles.primaryButton} onClick={() => { setAcceptanceResume(null); setContractAction('ACEPTAR'); }}><Check size={17} />Marcar como aceptada</button>}
      {nextAction === 'CONVERTIR' && <button type="button" className={styles.primaryButton} onClick={() => setConvert(true)}>Convertir en expediente</button>}
      {quote.expediente && <Link className={styles.secondaryButton} to={`/expedientes/${quote.expediente.id}`}>Ir al expediente</Link>}
    </div>}

    <section className={styles.detailOverview} aria-label="Resumen de cotización">
      <article><small>Cliente</small><strong>{quoteClientName(quote)}</strong><span>{quote.prospecto?.email || quote.prospecto?.telefono || 'Sin contacto visible'}</span></article>
      <article><small>Importe cliente</small><strong>{quote.total_cliente == null ? 'Sin importe' : money(quote.total_cliente)}</strong><span>Total de la cotización</span></article>
      <article><small>{quote.workflow?.daysWithoutResponse != null ? 'Días sin respuesta' : canonical ? 'Hito actual' : 'Vigencia / plazo histórico'}</small><strong className={styles[`deadline-${deadline.tone}`]}>{quote.workflow?.daysWithoutResponse != null ? `${quote.workflow.daysWithoutResponse} día${quote.workflow.daysWithoutResponse === 1 ? '' : 's'}` : deadline.label}</strong><span>{quote.workflow?.daysWithoutResponse != null ? `Desde el primer envío confirmado · ${shortDate(quote.workflow.firstSentAt)}` : canonical ? 'Fecha contractual registrada' : quote.fecha_limite_respuesta_notaria ? shortDate(quote.fecha_limite_respuesta_notaria) : 'Sin vencimiento registrado'}</span></article>
      <article><small>Responsable</small><strong>{quote.creada_por?.nombre || 'Sin asignar'}</strong><span>Presupuesto estructurado vigente</span></article>
    </section>

    <div className={styles.detailGrid}>
      <main>
        {quote.fuente_notarial && <section className={styles.detailSection}><h2>Cotización de Notaría · Fuente de origen</h2><p>Primera recepción: {shortDate(quote.fuente_notarial.received_at)} · Versión {quote.fuente_notarial.version}</p><button type="button" className={styles.secondaryButton} onClick={() => void viewSource()}>Visualizar {quote.fuente_notarial.documento.nombre_original}</button></section>}
        <QuotePropertySection key={quote.id} quote={quote} canWrite={canWrite} onSaved={() => load()} notify={notify} />
        <QuoteConcepts quote={quote} canWrite={canWrite} onSaved={() => load()} notify={notify} />
        <QuoteActivity quote={quote} />
      </main>
      <aside>
        <RecordCollaborators kind="cotizacion" recordId={quote.id} canManage={user?.role === 'DIRECCION' || user?.role === 'ADMINISTRACION'} />
        <section className={styles.detailSection}><header><div><h2>Actos de la cotización</h2><p>Fuente canónica compartida con Prospectos y Expedientes.</p></div></header>{quote.actos?.length ? <ul className={styles.documentList}>{quote.actos.map((item) => <li key={item.id}><span><strong>{item.tipo_acto.nombre}</strong><small>{item.tipo_acto.codigo_catalogo || 'Acto de esta Notaría'}</small></span></li>)}</ul> : <p className={styles.sectionEmpty}>Sin actos vinculados.</p>}{canonical && canWrite && ['BORRADOR', 'EN_ELABORACION'].includes(quote.workflow?.stage || '') && <><QuoteActSelector quote={quote} onSaved={() => load()} /><Link className={styles.secondaryButton} to={`/configuracion/actos-tiempos?returnTo=${encodeURIComponent(`/cotizaciones/${quote.id}`)}`}>+ Crear nuevo acto en Actos y tiempos</Link></>}</section>
        <section className={styles.detailSection}><header><div><h2>Acciones de negocio</h2><p>{canonical ? 'Acciones contractuales disponibles para el hito actual.' : 'Compatibilidad operativa del registro histórico.'}</p></div></header><div className={styles.businessActions}>
          {canonical && canWrite && actions.includes('RECHAZAR') && <button type="button" className={styles.dangerAction} onClick={() => setContractAction('RECHAZAR')}><X size={17} />Registrar rechazo</button>}
          {canonical && canWrite && actions.includes('SUSPENDER') && <button type="button" onClick={() => setContractAction('SUSPENDER')}>Suspender cotización</button>}
          {canonical && canWrite && actions.includes('CANCELAR') && <button type="button" className={styles.dangerAction} onClick={() => setContractAction('CANCELAR')}><X size={17} />Cancelar cotización</button>}
          {!canonical && quote.fuente_notarial_id && legacyAllowed.includes('EN_REVISION_ABOGADO') && canWrite && <button type="button" onClick={() => void updateLegacyState('EN_REVISION_ABOGADO')} disabled={Boolean(busy)}>Pasar a revisión</button>}
          {!canonical && legacyAllowed.includes('ACEPTADA') && canWrite && <button type="button" onClick={() => void updateLegacyState('ACEPTADA')} disabled={Boolean(busy)}><Check size={17} />Aceptar cotización histórica</button>}
          {!canonical && legacyAllowed.includes('RECHAZADA') && canWrite && <button type="button" className={styles.dangerAction} onClick={() => void updateLegacyState('RECHAZADA')} disabled={Boolean(busy)}><X size={17} />Registrar rechazo histórico</button>}
          {!canonical && canConvert && quote.estado === 'ACEPTADA' && !quote.expediente && <button type="button" className={styles.primaryButton} onClick={() => setConvert(true)}>Convertir registro histórico</button>}
          {!canonical && quote.expediente && <Link className={styles.secondaryButton} to={`/expedientes/${quote.expediente.id}`}>Ir al expediente</Link>}
          {!actions.some((action) => ['RECHAZAR', 'SUSPENDER', 'CANCELAR'].includes(action)) && !legacyAllowed.length && <p>No hay acciones excepcionales disponibles en el estado actual.</p>}
        </div></section>
        <section className={styles.detailSection}><header><div><h2>Documentos</h2><p>Archivos operativos y cotizaciones generadas conservadas como evidencia.</p></div></header>{quote.documentos?.length ? <ul className={styles.documentList}>{quote.documentos.map((document) => <li key={document.id}><FileText size={17} /><span><strong>{document.nombre_original}</strong><small>{document.origen_etiqueta || 'Cotización'} · {document.tipo || 'Documento'}{document.tipo === 'COTIZACION_GENERADA' && document.datos_extraidos?.generation?.pdf_status === 'ERROR' ? ' · Error de conversión PDF' : document.tipo === 'COTIZACION_GENERADA' && document.datos_extraidos?.generation?.pdf_status === 'PENDING' ? ' · PDF pendiente' : ''}</small></span><div className={styles.documentActions}>{canWrite && document.tipo === 'COTIZACION_GENERADA' && <button type="button" aria-label={`${document.datos_extraidos?.generation?.pdf_status === 'READY' ? 'Verificar PDF de' : 'Reintentar PDF de'} ${document.nombre_original}`} onClick={() => void retryPdf(document)} disabled={Boolean(busy)}>{busy === `pdf:${document.id}` ? <LoaderCircle className={styles.spin} size={16} /> : <FilePlus2 size={16} />}{document.datos_extraidos?.generation?.pdf_status === 'READY' ? 'Verificar PDF' : 'Reintentar PDF'}</button>}{canReadDocuments && <button type="button" aria-label={`Ver ${document.nombre_original}`} onClick={() => void view(document)} disabled={Boolean(busy)}>{busy === `view:${document.id}` ? <LoaderCircle className={styles.spin} size={16} /> : <Eye size={16} />}Ver</button>}{canReadDocuments && <button type="button" aria-label={`Descargar ${document.nombre_original}`} onClick={() => void download(document)} disabled={Boolean(busy)}>{busy === `download:${document.id}` ? <LoaderCircle className={styles.spin} size={16} /> : <Download size={16} />}Descargar</button>}{canDeleteDocuments && document.can_delete && <button type="button" className={styles.documentDelete} aria-label={`Eliminar ${document.nombre_original}`} onClick={() => void removeDocument(document)} disabled={Boolean(busy)}>{busy === `delete:${document.id}` ? <LoaderCircle className={styles.spin} size={16} /> : <Trash2 size={16} />}Eliminar</button>}</div></li>)}</ul> : <p className={styles.sectionEmpty}>Sin documentos vinculados.</p>}</section>
      </aside>
    </div>

    {delivery && <RegisterDeliveryDialog quote={quote} target={delivery} onClose={() => setDelivery(null)} onDone={() => { setDelivery(null); void load(); notify(canonical && quote.workflow?.stage === 'ENVIADA_CLIENTE' ? 'Reenvío registrado sin cambiar el primer envío.' : 'Envío registrado con evidencia.'); }} />}
    {contractAction && <QuoteContractActionDialog quote={quote} action={contractAction} resume={contractAction === 'ACEPTAR' ? acceptanceResume : null} onClose={() => { setContractAction(null); setAcceptanceResume(null); }} onDone={() => { const completed = contractAction; setContractAction(null); setAcceptanceResume(null); setStatus('loading'); void load(); notify(completed === 'ACEPTAR' ? 'Aceptación registrada.' : completed === 'SUSPENDER' ? 'Cotización suspendida.' : 'Acción registrada.'); }} />}
    {convert && canConvert && !quote.expediente && <ConvertQuoteDialog quote={quote} onClose={() => { setConvert(false); if (new URLSearchParams(location.search).has('convertir')) navigate(location.pathname, { replace: true }); }} onDone={(result) => { setConvert(false); notify(result.idempotent ? 'La cotización ya tenía expediente.' : 'Expediente creado correctamente.'); navigate(`/expedientes/${result.id}`); }} />}
    {viewer && <DocumentViewer open name={viewer.document.nombre_original} mimeType={viewer.document.mime_type} url={viewer.url} loading={viewer.loading} error={viewer.error} onClose={closeViewer} onDownload={() => void (viewer.source ? downloadSource(viewer.document) : download(viewer.document))} />}
    <div className={`${styles.toast} ${toast ? styles.toastVisible : ''}`} role="status" aria-live="polite">{toast}</div>
  </div>;
}
