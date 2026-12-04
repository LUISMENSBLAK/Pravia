import { ArrowLeft, Bot, Building2, Clock3, Download, ExternalLink, FilePlus2, GripVertical, LoaderCircle, Plus, Save, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { DocumentViewer } from '../../components/documents/DocumentViewer';
import { AIProcessingStatus } from '../../components/feedback/AIProcessingStatus';
import { downloadPrivateUrl } from '../../components/documents/documentDownload';
import { useAuth } from '../auth/AuthProvider';
import { resolveExpedienteCreationContext, resolveExpedienteReturn } from '../cases/expedienteNavigation';
import { propertiesService } from './properties.service';
import { PropertyPdfIndexPanel } from './PropertyPdfIndexPanel';
import type { PropertyAIReview, PropertyBoundary, PropertyDocument, PropertyForm, PropertyImportableDocument, PropertyRecord } from './properties.types';
import styles from './PropertyWorkspace.module.css';
import { resolveCommercialPropertyReturn } from './commercialProperty';

const blank: PropertyForm = { apodo: '', clave_catastral: '', cuenta_predial: '', folio_real: '', datos_registrales_texto: '', ubicacion_texto: '', calle: '', numero_exterior: '', numero_interior: '', colonia: '', localidad: '', municipio: '', estado: '', codigo_postal: '', pais: 'México', superficie_terreno_m2: '', superficie_construccion_m2: '', superficie_construccion_comercial_m2: '', valor_catastral: '', valor_avaluo: '', valor_operacion: '', regimen: '', descripcion: '', colindancias: [] };
const documentTypes = ['POR CLASIFICAR', 'TÍTULO / ESCRITURA', 'PREDIAL', 'AVALÚO', 'PREAVALÚO', 'CLG / CERTIFICADO DE LIBERTAD DE GRAVAMEN', 'CERTIFICADO DE NO ADEUDO PREDIAL', 'AVISO PREVENTIVO', 'AVISO CAUTELAR', 'OTRO'];
const formKey = (field: string) => (field === 'datos_registrales' ? 'datos_registrales_texto' : field) as keyof PropertyForm;
const isEmpty = (value: unknown) => value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
function appendPdfPage(range: string, page: number) {
  const pages = new Set<number>([page]);
  for (const token of range.trim() ? range.split(',') : []) {
    const match = token.trim().match(/^([1-9]\d{0,3})(?:\s*-\s*([1-9]\d{0,3}))?$/);
    if (!match) return null;
    const from = Number(match[1]), to = Number(match[2] || match[1]);
    if (to < from || to - from >= 12) return null;
    for (let n = from; n <= to; n++) pages.add(n);
    if (pages.size > 12) return null;
  }
  return [...pages].sort((a, b) => a - b).join(', ');
}
const fieldLabels: Record<string, string> = { apodo: 'Apodo', clave_catastral: 'Clave catastral', cuenta_predial: 'Cuenta predial', folio_real: 'Folio real', datos_registrales: 'Datos registrales', ubicacion_texto: 'Ubicación', calle: 'Calle', numero_exterior: 'Número exterior', numero_interior: 'Número interior', colonia: 'Colonia', localidad: 'Localidad', municipio: 'Municipio', estado: 'Estado', codigo_postal: 'Código postal', pais: 'País', superficie_terreno_m2: 'Superficie de terreno', superficie_construccion_m2: 'Superficie de construcción', superficie_construccion_comercial_m2: 'Componente comercial', valor_catastral: 'Valor fiscal / catastral', valor_avaluo: 'Avalúo', valor_operacion: 'Valor de operación', regimen: 'Régimen de propiedad', descripcion: 'Descripción', colindancias: 'Medidas y colindancias' };
const activityLabels: Record<string, string> = {
  CREATE_PROPERTY_MASTER: 'Creación del predio',
  UPDATE_PROPERTY_MASTER: 'Datos del predio actualizados',
  CREATE_PROPERTY_DRAFT: 'Borrador iniciado',
  UPDATE_PROPERTY_DRAFT: 'Borrador guardado',
  REGISTER_PROPERTY_DRAFT: 'Predio registrado',
  LINK_PROPERTY_DOCUMENT: 'Documento cargado',
  IMPORT_PROPERTY_DOCUMENT_FROM_EXPEDIENT: 'Documento importado desde expediente',
  CLASSIFY_PROPERTY_DOCUMENT: 'Clasificación documental actualizada',
  UNLINK_PROPERTY_DOCUMENT: 'Documento eliminado de la ficha',
  PROPOSE_PROPERTY_FIELDS_AI: 'Extracción IA ejecutada',
  ACCEPT_PROPERTY_AI_PROPOSAL: 'Revisión IA guardada',
  LINK_PROPERTY_TO_EXPEDIENT: 'Predio vinculado a expediente',
  UPDATE_PROPERTY_EXPEDIENT_LINK: 'Vinculación con expediente actualizada',
  UNLINK_PROPERTY_FROM_EXPEDIENT: 'Predio desvinculado de expediente',
};
const humanActivity = (action: string) => activityLabels[action] || action.replaceAll('_', ' ').toLocaleLowerCase('es-MX').replace(/^./, (letter) => letter.toLocaleUpperCase('es-MX'));
const activitySummary = (activity: NonNullable<PropertyRecord['actividad']>[number]) => {
  const before = activity.valores_anteriores || {};
  const after = activity.valores_nuevos || {};
  if (activity.accion === 'CLASSIFY_PROPERTY_DOCUMENT') {
    const from = String(before.vigencia || '').toLocaleLowerCase('es-MX');
    const to = String(after.vigencia || '').toLocaleLowerCase('es-MX');
    return from && to ? `${from} → ${to}` : 'Se actualizó vigencia o antecedente principal.';
  }
  if (activity.accion === 'PROPOSE_PROPERTY_FIELDS_AI') {
    const fields = Array.isArray(after.campos) ? after.campos.length : 0;
    const missing = Array.isArray(after.faltantes) ? after.faltantes.length : 0;
    return `${fields} campo${fields === 1 ? '' : 's'} propuesto${fields === 1 ? '' : 's'} · ${missing} faltante${missing === 1 ? '' : 's'}`;
  }
  return null;
};

const registryText = (value: PropertyRecord['datos_registrales']) => {
  if (!value) return '';
  const reference = value.referencia;
  if (typeof reference === 'string' && Object.keys(value).length === 1) return reference;
  return JSON.stringify(value, null, 2);
};
const registryPayload = (value: string | undefined) => {
  const normalized = value?.trim();
  if (!normalized) return null;
  try {
    const parsed = JSON.parse(normalized);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : normalized;
  } catch {
    return normalized;
  }
};
const toForm = (record: PropertyRecord): PropertyForm => ({ ...record, datos_registrales_texto: registryText(record.datos_registrales), colindancias: record.colindancias || [], expected_version: record.version });
const displayValue = (field: string, value?: string | null) => {
  if (!value) return 'Sin dato registrado';
  let parsed: unknown = value;
  try { parsed = JSON.parse(value); } catch { return value; }
  if (field === 'datos_registrales' && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const entries = Object.entries(parsed as Record<string, unknown>).filter(([, item]) => item != null && String(item).trim());
    if (entries.length === 1 && entries[0][0] === 'referencia') return String(entries[0][1]);
    return entries.map(([key, item]) => `${key.replaceAll('_', ' ')}: ${String(item)}`).join(' · ') || 'Sin dato registrado';
  }
  if (field === 'colindancias' && Array.isArray(parsed)) {
    return parsed.map((item, index) => {
      const boundary = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      const measure = [boundary.medida, boundary.unidad].filter(Boolean).join(' ');
      const adjoining = boundary.colindante ? `con ${boundary.colindante}` : '';
      return `${index + 1}. ${[boundary.referencia, measure, adjoining].filter(Boolean).join(' · ')}`;
    }).join(' | ') || 'Sin dato registrado';
  }
  if (parsed && typeof parsed === 'object') return Object.entries(parsed as Record<string, unknown>).map(([key, item]) => `${key.replaceAll('_', ' ')}: ${String(item)}`).join(' · ');
  return String(parsed);
};

export function PropertyWorkspace() {
  const { id } = useParams(); const isNew = !id || id === 'nuevo'; const location = useLocation(); const navigate = useNavigate(); const { user } = useAuth();
  const creationContext = resolveExpedienteCreationContext(location.search); const commercialContext = resolveCommercialPropertyReturn(location.search);
  const returnPath = resolveExpedienteReturn(location.search) || commercialContext?.returnPath || '/predios';
  const [record, setRecord] = useState<PropertyRecord | null>(null); const [form, setForm] = useState<PropertyForm>(blank);
  const isDraft = Boolean(record?.es_borrador);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading'); const [saving, setSaving] = useState(false); const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  const [documentFiles, setDocumentFiles] = useState<File[]>([]);
  const [documentType, setDocumentType] = useState('POR CLASIFICAR');
  const [uploading, setUploading] = useState(false);
  const [sourceDocumentIds, setSourceDocumentIds] = useState<string[]>([]); const [analyzing, setAnalyzing] = useState(false); const [review, setReview] = useState<PropertyAIReview | null>(null); const [decisions, setDecisions] = useState<Record<string, 'ACCEPT' | 'KEEP'>>({});
  const [pdfPageRanges, setPdfPageRanges] = useState<Record<string, string>>({});
  const [importables, setImportables] = useState<PropertyImportableDocument[]>([]); const [importDocumentId, setImportDocumentId] = useState('');
  const [viewer, setViewer] = useState<{ documentId: string; name: string; mime: string; url?: string; loading?: boolean; error?: string } | null>(null);
  const [showAllActivity, setShowAllActivity] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const newDraftKey = useRef<string | null>(null);
  const canWrite = Boolean(user?.permissions?.includes('expedientes.write')); const canUnlink = Boolean(user?.permissions?.includes('documentos.unlink'));
  const canUpload = canWrite && Boolean(user?.permissions?.includes('documentos.write'));
  const canExtract = canWrite && Boolean(user?.permissions?.includes('ia.execute'));
  const canReadDocuments = Boolean(user?.permissions?.includes('documentos.read'));

  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    if (isNew) {
      if (!canWrite) { setStatus('error'); return; }
      const params = new URLSearchParams(location.search);
      const key = params.get('borrador');
      if (!key) {
        newDraftKey.current ??= crypto.randomUUID();
        params.set('borrador', newDraftKey.current);
        navigate({ pathname: '/predios/nuevo', search: params.toString() }, { replace: true });
        return;
      }
      propertiesService.startDraft(key).then(draft => {
        if (controller.signal.aborted) return;
        params.delete('borrador');
        navigate({ pathname: `/predios/${draft.id}`, search: params.toString() }, { replace: true });
      }).catch(() => { if (!controller.signal.aborted) setStatus('error'); });
    } else {
      propertiesService.get(id!, controller.signal).then(data => {
        if (controller.signal.aborted) return;
        setRecord(data); setForm(toForm(data)); setStatus('ready');
      }).catch(() => { if (!controller.signal.aborted) setStatus('error'); });
    }
    return () => controller.abort();
  }, [id, isNew, canWrite, location.search, navigate, reload]);
  useEffect(() => { if (!record || !creationContext || typeof propertiesService.expedienteDocuments !== 'function') return; const controller = new AbortController(); propertiesService.expedienteDocuments(record.id, creationContext.expedienteId, controller.signal).then(setImportables).catch(() => setImportables([])); return () => controller.abort(); }, [record?.id, creationContext?.expedienteId]);
  const update = (field: keyof PropertyForm, value: unknown) => setForm((current) => ({ ...current, [field]: value }));
  const addBoundary = () => update('colindancias', [...(form.colindancias || []), { referencia: '', medida: '', unidad: 'm', colindante: '', descripcion: '' }]);
  const updateBoundary = (index: number, field: keyof PropertyBoundary, value: string) => update('colindancias', (form.colindancias || []).map((item, position) => position === index ? { ...item, [field]: value } : item));
  const removeBoundary = (index: number) => update('colindancias', (form.colindancias || []).filter((_, position) => position !== index));
  const moveBoundary = (index: number, direction: -1 | 1) => { const next = [...(form.colindancias || [])]; const target = index + direction; if (target < 0 || target >= next.length) return; [next[index], next[target]] = [next[target], next[index]]; update('colindancias', next); };
  const payload = useMemo(() => ({ ...form, datos_registrales: registryPayload(form.datos_registrales_texto), colindancias: form.colindancias || [], expected_version: record?.version }), [form, record?.version]);

  const finishRegistration = (saved: PropertyRecord) => {
    if (creationContext) navigate(creationContext.returnPath, { replace: true, state: { prd001NewPredioId: saved.id } });
    else if (commercialContext) navigate(commercialContext.returnPath, { replace: true, state: { commercialNewPredioId: saved.id } });
    else setMessage('Predio registrado. Ya puedes vincularlo a expedientes y cotizaciones.');
  };
  const save = async (register = false) => {
    if (!record || saving || uploading || analyzing) return;
    setSaving(true); setMessage('');
    try {
      const saved = await propertiesService.update(record.id, { ...payload, ...(register ? { confirmar_borrador: true as const } : {}) });
      setRecord(saved); setForm(toForm(saved));
      if (register) finishRegistration(saved);
      else setMessage(saved.es_borrador ? 'Borrador guardado. Puedes retomarlo desde Mis borradores.' : 'Ficha maestra guardada.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No fue posible guardar la ficha.'); }
    finally { setSaving(false); }
  };
  const upload = async (target = record) => {
    if (!target || !documentFiles.length || uploading) return false;
    setUploading(true); setMessage('');
    const failed: Array<{ file: File; reason: string }> = [];
    try {
      for (const file of documentFiles) {
        try {
          const updated = await propertiesService.uploadDocument(target.id, file, documentType, '', { vigencia: 'VIGENTE', principal: false });
          setRecord(updated);
        } catch (error) {
          failed.push({ file, reason: error instanceof Error ? error.message : 'No fue posible cargar el documento.' });
        }
      }
      const linked = documentFiles.length - failed.length;
      setDocumentFiles(failed.map(({ file }) => file));
      setMessage(`${linked} de ${documentFiles.length} documentos vinculados.${failed.length ? ` Puedes reintentar sólo los pendientes: ${failed.map(({ file, reason }) => `${file.name}: ${reason}`).join('; ')}` : ''}`);
      return !failed.length;
    } finally { setUploading(false); }
  };
  const viewDocument = async (documentId: string, name: string, mime: string) => {
    if (!record) return;
    const request = { documentId, name, mime, loading: true };
    setViewer(request);
    try {
      const { url } = await propertiesService.documentUrl(record.id, documentId);
      setViewer((current) => current === request ? { documentId, name, mime, url } : current);
    } catch {
      setViewer((current) => current === request ? { documentId, name, mime, error: 'No fue posible preparar la vista previa protegida.' } : current);
    }
  };
  const downloadDocument = async (documentId: string, name: string) => { if (!record) return; try { const { url } = await propertiesService.documentUrl(record.id, documentId); await downloadPrivateUrl(url, name); } catch { setMessage('No fue posible descargar el documento.'); } };
  const classifyDocument = async (linkId: string, input: Parameters<typeof propertiesService.updateDocument>[2]) => { if (!record || uploading) return; setUploading(true); try { const updated = await propertiesService.updateDocument(record.id, linkId, input); setRecord(updated); setSourceDocumentIds((ids) => ids.filter((documentId) => updated.documentos.some((link) => link.documento_id === documentId && link.vigencia !== 'HISTORICO'))); } catch (error) { setMessage(error instanceof Error ? error.message : 'No fue posible reclasificar el documento.'); } finally { setUploading(false); } };
  const unlinkDocument = async (documentId: string, name: string) => {
    if (!record) return;
    const reason = window.prompt(`Motivo para eliminar ${name} de esta ficha:`)?.trim();
    if (!reason) return;
    try {
      await propertiesService.unlinkDocument(record.id, documentId, reason);
      const updated = await propertiesService.get(record.id);
      setRecord(updated);
      setSourceDocumentIds((ids) => ids.filter((sourceId) => sourceId !== documentId));
      setMessage('Documento eliminado de la ficha. El archivo maestro y la trazabilidad se conservaron.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No fue posible eliminar el documento de la ficha.'); }
  };
  const importFromExpediente = async () => { if (!record || !creationContext || !importDocumentId) return; setUploading(true); try { const updated = await propertiesService.importExpedienteDocument(record.id, creationContext.expedienteId, importDocumentId, documentType, false); setRecord(updated); setMessage('Documento específico importado por referencia; no se duplicó el archivo.'); } catch (error) { setMessage(error instanceof Error ? error.message : 'No fue posible importar el documento.'); } finally { setUploading(false); } };
  const analyze = async () => {
    if (!record || !sourceDocumentIds.length) return;
    setAnalyzing(true); setMessage('');
    try {
      const ranges = Object.fromEntries(sourceDocumentIds.flatMap((id) => {
        const range = pdfPageRanges[id]?.trim();
        return range ? [[id, range]] : [];
      }));
      const result = Object.keys(ranges).length
        ? await propertiesService.propose(record.id, sourceDocumentIds, ranges)
        : await propertiesService.propose(record.id, sourceDocumentIds);
      setReview(result);
      setDecisions(Object.fromEntries(result.propuestas.map((item) => [
        item.campo, !item.conflicto && !item.discrepancia && item.confianza === 'LECTURA_CLARA' && !!item.valor_propuesto &&
          (isEmpty(item.valor_actual) || (item.campo === 'colindancias' && item.valor_actual === '[]')) && isEmpty(form[formKey(item.campo)]) ? 'ACCEPT' : 'KEEP',
      ])));
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No fue posible analizar los documentos.'); } finally { setAnalyzing(false); }
  };
  const applyReview = async () => {
    if (!record || !review) return;
    setSaving(true);
    try {
      const updated = await propertiesService.applyProposal(record.id, review.extraccion_id, record.version, decisions);
      const saved = toForm(updated);
      const before = toForm(record);
      const accepted = new Set(Object.keys(decisions).filter((field) => decisions[field] === 'ACCEPT').map(formKey));
      setRecord(updated);
      setForm((current) => ({ ...saved, ...Object.fromEntries(Object.keys(blank).map((key) => key as keyof PropertyForm)
        .filter((key) => !accepted.has(key) && JSON.stringify(current[key] ?? null) !== JSON.stringify(before[key] ?? null))
        .map((key) => [key, current[key]])) }));
      setReview(null); setMessage('Decisiones aplicadas con trazabilidad.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'La propuesta cambió o no pudo aplicarse.'); } finally { setSaving(false); }
  };

  const renderDocument = (link: PropertyDocument) => {
    const vigente = link.vigencia !== 'HISTORICO';
    return <article key={link.id}>
      <div><strong>{link.documento.nombre_original}</strong><span>{link.tipo_vinculo} · {vigente ? 'Vigente' : 'Histórico'}{link.es_antecedente_principal ? ' · Antecedente principal' : ''}</span></div>
      <div className={styles.documentActions}>
        <button type="button" className={styles.icon} aria-label={`Visualizar ${link.documento.nombre_original}`} onClick={() => void viewDocument(link.documento_id, link.documento.nombre_original, link.documento.mime_type)}><ExternalLink size={17} /></button>
        <button type="button" className={styles.icon} aria-label={`Descargar ${link.documento.nombre_original}`} onClick={() => void downloadDocument(link.documento_id, link.documento.nombre_original)}><Download size={17} /></button>
        {canWrite && typeof propertiesService.updateDocument === 'function' && <>
          <select aria-label={`Tipo de ${link.documento.nombre_original}`} disabled={uploading} value={link.tipo_vinculo} onChange={(event) => void classifyDocument(link.id, { tipo_vinculo: event.target.value })}>
            {[...new Set([link.tipo_vinculo, ...documentTypes])].map((type) => <option key={type}>{type}</option>)}
          </select>
          <button type="button" className={styles.secondary} disabled={uploading} onClick={() => void classifyDocument(link.id, { vigencia: vigente ? 'HISTORICO' : 'VIGENTE' })}>{vigente ? 'Pasar a histórico' : 'Restaurar vigente'}</button>
          {vigente && !link.es_antecedente_principal && <button type="button" className={styles.secondary} disabled={uploading} onClick={() => void classifyDocument(link.id, { es_antecedente_principal: true })}>Marcar principal</button>}
        </>}
        {canUnlink && <button type="button" className={styles.dangerIcon} disabled={uploading} aria-label={`Eliminar ${link.documento.nombre_original} de la ficha`} onClick={() => void unlinkDocument(link.documento_id, link.documento.nombre_original)}><Trash2 size={17} /></button>}
      </div>
    </article>;
  };
  const uploadControls = () => <div className={styles.upload}>
    <label><span>Tipo de documento</span><select disabled={uploading || saving} value={documentType} onChange={(event) => setDocumentType(event.target.value)}>{documentTypes.map((type) => <option key={type}>{type}</option>)}</select></label>
    <label><span>Archivo</span><input type="file" multiple disabled={uploading || saving} accept=".pdf,.png,.jpg,.jpeg,.bmp,.webp,.doc,.docx,.xml,.zip" onChange={(event) => { setDocumentFiles(Array.from(event.target.files || [])); event.target.value = ''; }} /></label>
    {documentFiles.length > 0 && <small role="status">{documentFiles.length} archivo(s) seleccionado(s)</small>}
    <button type="button" className={styles.secondary} disabled={!documentFiles.length || uploading || saving} onClick={() => void upload()}><FilePlus2 size={16} />{uploading ? 'Cargando…' : documentFiles.length === 1 ? 'Vincular documento' : 'Vincular documentos'}</button>
    {documentFiles.length > 0 && <button type="button" className={styles.secondary} disabled={uploading || saving} onClick={() => setDocumentFiles([])}>Quitar selección</button>}
  </div>;

  if (status === 'loading') return <div className={styles.state} role="status"><LoaderCircle className={styles.spin} aria-hidden="true" />{isNew ? 'Preparando borrador…' : 'Preparando ficha…'}</div>;
  if (status === 'error') return <section className={styles.state} role="alert"><h1>{isNew ? 'No pudimos preparar el borrador.' : 'No pudimos abrir este inmueble.'}</h1>{(!isNew || canWrite) && <button type="button" className={styles.secondary} onClick={() => setReload(value => value + 1)}>Reintentar</button>}<Link to={returnPath}>Volver</Link></section>;
  return <div className={styles.page}>
    <Link className={styles.back} to={returnPath}><ArrowLeft size={17} />{creationContext ? 'Volver al expediente' : commercialContext?.kind === 'cotizacion' ? 'Volver a la cotización' : commercialContext ? 'Volver al prospecto' : 'Volver a Predios'}</Link>
    <header className={styles.header}><div><span className={styles.eyebrow}><Building2 size={16} aria-hidden="true" />{isDraft ? 'Borrador personal' : 'Ficha maestra reutilizable'}</span><h1>{form.apodo || (isDraft ? 'Nuevo predio / inmueble' : 'Predio / inmueble')}</h1><p>{isDraft ? 'Puedes cargar documentos sin capturar el apodo. Cuando tengas una ubicación o un identificador, registra el predio para poder vincularlo.' : 'La identidad vive una sola vez en la organización. Los expedientes, actos e ISR sólo consumen relaciones o copias operativas.'}</p>{isDraft && <a className={styles.back} href="#predio-documentos">Ir a documentos</a>}</div>{canWrite && <div className={styles.saveActions}>
      <button type="button" className={isDraft ? styles.secondary : styles.primary} disabled={saving || uploading || analyzing} onClick={() => void save()}><Save size={17} aria-hidden="true" />{saving ? 'Guardando…' : isDraft ? 'Guardar borrador' : 'Guardar ficha'}</button>
      {isDraft && <button type="button" className={styles.primary} disabled={saving || uploading || analyzing || documentFiles.length > 0} onClick={() => void save(true)}>Registrar predio</button>}
      {isDraft && documentFiles.length > 0 && <small>Vincula o quita los archivos seleccionados antes de registrar.</small>}
    </div>}</header>
    {message && <div className={styles.notice} role="status">{message}</div>}
    <fieldset className={styles.editableFields} disabled={saving || !canWrite} aria-label="Datos del inmueble">
    <section className={styles.card}><div className={styles.sectionTitle}><div><h2>Datos generales</h2><p>Identificación práctica y ubicación sin geocodificación obligatoria.</p></div></div><div className={styles.grid}>
      <label><span>Apodo / nombre corto</span><input value={String(form.apodo || '')} onChange={(event) => update('apodo', event.target.value)} placeholder="Ej. Casa Bucerías" /></label>
      <label className={styles.wide}><span>Ubicación descriptiva</span><input value={String(form.ubicacion_texto || '')} onChange={(event) => update('ubicacion_texto', event.target.value)} /></label>
      <label className={styles.wide}><span>Calle</span><input value={String(form.calle || '')} onChange={(event) => update('calle', event.target.value)} /></label><label><span>Número exterior</span><input value={String(form.numero_exterior || '')} onChange={(event) => update('numero_exterior', event.target.value)} /></label><label><span>Número interior</span><input value={String(form.numero_interior || '')} onChange={(event) => update('numero_interior', event.target.value)} /></label>
      <label><span>Colonia</span><input value={String(form.colonia || '')} onChange={(event) => update('colonia', event.target.value)} /></label><label><span>Localidad</span><input value={String(form.localidad || '')} onChange={(event) => update('localidad', event.target.value)} /></label><label><span>Municipio</span><input value={String(form.municipio || '')} onChange={(event) => update('municipio', event.target.value)} /></label><label><span>Estado</span><input value={String(form.estado || '')} onChange={(event) => update('estado', event.target.value)} /></label><label><span>Código postal</span><input inputMode="numeric" value={String(form.codigo_postal || '')} onChange={(event) => update('codigo_postal', event.target.value)} /></label><label><span>País</span><input value={String(form.pais || '')} onChange={(event) => update('pais', event.target.value)} /></label>
    </div></section>
    <section className={styles.card}><div className={styles.sectionTitle}><div><h2>Registro y catastro</h2><p>Clave catastral, cuenta predial y folio real se conservan como conceptos distintos.</p></div></div><div className={styles.grid}><label><span>Clave catastral</span><input value={String(form.clave_catastral || '')} onChange={(event) => update('clave_catastral', event.target.value)} /></label><label><span>Cuenta predial</span><input value={String(form.cuenta_predial || '')} onChange={(event) => update('cuenta_predial', event.target.value)} /></label><label><span>Folio real</span><input value={String(form.folio_real || '')} onChange={(event) => update('folio_real', event.target.value)} /></label><label><span>Régimen de propiedad</span><input aria-describedby="property-regime-help" value={String(form.regimen || '')} onChange={(event) => update('regimen', event.target.value)} /><small id="property-regime-help">Cómo está constituida la propiedad según el título, por ejemplo, propiedad privada o condominio.</small></label><label className={styles.full}><span>Datos registrales flexibles</span><textarea rows={3} value={String(form.datos_registrales_texto || '')} onChange={(event) => update('datos_registrales_texto', event.target.value)} placeholder="Libro, tomo, partida, sección u otra referencia aplicable" /></label><label className={styles.full}><span>Descripción</span><textarea rows={3} value={String(form.descripcion || '')} onChange={(event) => update('descripcion', event.target.value)} /></label></div></section>
    <section className={styles.card}><div className={styles.sectionTitle}><div><h2>Superficies y valores</h2><p>Importes y superficies separados; esta ficha no ejecuta cálculos ISR.</p></div></div><div className={styles.grid}>
      <label><span>Terreno (m²)</span><input type="number" min="0" step="0.0001" value={String(form.superficie_terreno_m2 ?? '')} onChange={(event) => update('superficie_terreno_m2', event.target.value)} /></label><label><span>Construcción (m²)</span><input type="number" min="0" step="0.0001" value={String(form.superficie_construccion_m2 ?? '')} onChange={(event) => update('superficie_construccion_m2', event.target.value)} /></label><label><span>Componente comercial (m²)</span><input type="number" min="0" step="0.0001" value={String(form.superficie_construccion_comercial_m2 ?? '')} onChange={(event) => update('superficie_construccion_comercial_m2', event.target.value)} /></label>
      <label><span>Valor fiscal / catastral</span><input type="number" min="0" step="0.01" value={String(form.valor_catastral || '')} onChange={(event) => update('valor_catastral', event.target.value)} /></label><label><span>Avalúo</span><input type="number" min="0" step="0.01" value={String(form.valor_avaluo || '')} onChange={(event) => update('valor_avaluo', event.target.value)} /></label><label><span>Valor de operación</span><input type="number" min="0" step="0.01" value={String(form.valor_operacion || '')} onChange={(event) => update('valor_operacion', event.target.value)} /></label>
    </div><div className={styles.snapshotNote}><strong>Separación ISR</strong><span>Un cálculo posterior recibirá una copia operativa. Editar o eliminar ese cálculo nunca modifica ni elimina este maestro.</span></div></section>
    <section className={styles.card}><div className={styles.sectionTitle}><div><h2>Medidas y colindancias</h2><p>Agrega tantos segmentos como requiera el inmueble; la referencia no está limitada a puntos cardinales.</p></div><button type="button" className={styles.secondary} onClick={addBoundary}><Plus size={16} />Agregar colindancia</button></div><div className={styles.boundaries}>{(form.colindancias || []).map((item, index) => <fieldset key={item.id || index} className={styles.boundary}><legend>Segmento {index + 1}</legend><div className={styles.boundaryTools}><GripVertical aria-hidden="true" /><button type="button" aria-label={`Mover segmento ${index + 1} arriba`} onClick={() => moveBoundary(index, -1)}>↑</button><button type="button" aria-label={`Mover segmento ${index + 1} abajo`} onClick={() => moveBoundary(index, 1)}>↓</button><button type="button" aria-label={`Eliminar segmento ${index + 1}`} onClick={() => removeBoundary(index)}><Trash2 size={16} /></button></div><label><span>Orientación / referencia</span><input value={String(item.referencia || '')} onChange={(event) => updateBoundary(index, 'referencia', event.target.value)} placeholder="Ej. Del vértice 1 al 2" /></label><label><span>Medida</span><input type="number" min="0" step="0.0001" value={String(item.medida || '')} onChange={(event) => updateBoundary(index, 'medida', event.target.value)} /></label><label><span>Unidad</span><input value={String(item.unidad || '')} onChange={(event) => updateBoundary(index, 'unidad', event.target.value)} /></label><label><span>Colindante</span><input value={String(item.colindante || '')} onChange={(event) => updateBoundary(index, 'colindante', event.target.value)} placeholder="Ej. Lote 4" /></label><label className={styles.full}><span>Descripción</span><textarea rows={2} value={String(item.descripcion || '')} onChange={(event) => updateBoundary(index, 'descripcion', event.target.value)} /></label></fieldset>)}{!(form.colindancias || []).length && <p className={styles.empty}>Sin colindancias registradas. No se inventan cuatro lados por defecto.</p>}</div></section>
    </fieldset>
    {record && <section className={styles.card} id="predio-documentos">
      <div className={styles.sectionTitle}><div><h2>Documentos y antecedentes</h2><p>Clasifica cada archivo después de cargarlo. El antecedente principal es el título elegido como referencia del inmueble.</p></div></div>
      <div className={styles.documents}>{record.documentos.filter((link) => link.vigencia !== 'HISTORICO').map(renderDocument)}
        {!record.documentos.some((link) => link.vigencia !== 'HISTORICO') && <p className={styles.empty}>No hay documentos vigentes vinculados.</p>}
      </div>
      {record.documentos.some((link) => link.vigencia === 'HISTORICO') && <details className={styles.history} onToggle={(event) => setHistoryOpen(event.currentTarget.open)}>
        <summary>Documentos históricos ({record.documentos.filter((link) => link.vigencia === 'HISTORICO').length})</summary>
        {historyOpen && <div className={styles.documents}>{record.documentos.filter((link) => link.vigencia === 'HISTORICO').map(renderDocument)}</div>}
      </details>}
      {canUpload && uploadControls()}
      {canWrite && creationContext && typeof propertiesService.importExpedienteDocument === 'function' && <div className={styles.importBox}><strong>Importar documento específico del expediente</strong><span>La importación reutiliza el archivo canónico; no copia el blob.</span><select aria-label="Documento del expediente para importar" value={importDocumentId} onChange={(event) => setImportDocumentId(event.target.value)}><option value="">Seleccionar documento…</option>{importables.map((item) => <option key={item.id} value={item.id}>{item.document.nombre_original} · {item.source_name}</option>)}</select><button type="button" className={styles.secondary} disabled={!importDocumentId || uploading} onClick={() => void importFromExpediente()}>Importar seleccionado</button></div>}<div className={styles.aiBox}><div><Bot size={20} /><div><strong>Extracción asistida</strong><span>Controlada: selecciona explícitamente una o varias fuentes vigentes. Los históricos nunca se usan por defecto; toda salida requiere revisión.</span></div></div>{!canExtract && <p role="note">Necesitas permisos de edición de predios y ejecución de IA para extraer datos.</p>}<div className={styles.aiSources}>{record.documentos.filter((link) => link.vigencia !== 'HISTORICO').map((link) => <label key={link.id}><input type="checkbox" checked={sourceDocumentIds.includes(link.documento_id)} onChange={() => setSourceDocumentIds((ids) => ids.includes(link.documento_id) ? ids.filter((id) => id !== link.documento_id) : [...ids, link.documento_id])} />{link.documento.nombre_original}</label>)}</div>
      {record.documentos.filter((link) => link.vigencia !== 'HISTORICO' && sourceDocumentIds.includes(link.documento_id) && (link.documento.mime_type === 'application/pdf' || /\.pdf$/i.test(link.documento.nombre_original))).map((link) => <div className={styles.pdfSource} key={`${record.id}:${link.documento_id}`}>
        <label className={styles.aiPageSelection}>
          <strong>Páginas de {link.documento.nombre_original}</strong>
          <input value={pdfPageRanges[link.documento_id] || ''} maxLength={120} disabled={analyzing} placeholder="Ej. 4-6, 9" onChange={(event) => {
            const value = event.target.value;
            setPdfPageRanges((current) => ({ ...current, [link.documento_id]: value }));
          }} />
          <small>Usa los números del visor. Obligatorio si es un condominio o el PDF tiene más de 12 páginas. Se envían las imágenes de las páginas indicadas, no todo el archivo.</small>
        </label>
        {canReadDocuments && link.documento.mime_type === 'application/pdf' && <PropertyPdfIndexPanel propertyId={record.id} documentId={link.documento_id} canProcess={canExtract} disabled={analyzing}
          onUsePage={page => {
            const next = appendPdfPage(pdfPageRanges[link.documento_id] || '', page);
            if (!next) return 'Corrige el rango manual o deja espacio para incluir la página. El máximo es de 12 por PDF.';
            setPdfPageRanges(current => ({ ...current, [link.documento_id]: next }));
          }} />}
      </div>)}
      <div className={styles.aiActions}><button type="button" className={styles.secondary} disabled={!canExtract || !sourceDocumentIds.length || analyzing || uploading || saving} onClick={() => void analyze()}>{analyzing ? <><LoaderCircle className={styles.spin} size={16}/>Analizando…</> : `Extraer información con IA (${sourceDocumentIds.length} fuente${sourceDocumentIds.length === 1 ? '' : 's'})`}</button></div>{analyzing&&<AIProcessingStatus label="Extrayendo datos del inmueble" detail={`Analizando ${sourceDocumentIds.length} fuente${sourceDocumentIds.length === 1 ? '' : 's'} seleccionada${sourceDocumentIds.length === 1 ? '' : 's'}; ningún dato se aplicará sin tu revisión.`}/>}</div></section>}
    {!isNew && record && <section className={styles.card}><div className={styles.sectionTitle}><div><h2>Actividad / últimos movimientos</h2><p>Historial persistente y compacto de la ficha, sus documentos y sus vinculaciones.</p></div><Clock3 size={20} aria-hidden="true" /></div><div className={styles.activityList}>{(showAllActivity ? record.actividad : record.actividad?.slice(0, 5))?.map((activity) => <article key={activity.id}><span className={styles.activityDot} aria-hidden="true" /><div><strong>{humanActivity(activity.accion)}</strong>{activitySummary(activity) && <p>{activitySummary(activity)}</p>}<small>{new Date(activity.created_at).toLocaleString('es-MX')} · {activity.usuario ? `${activity.usuario.nombre} ${activity.usuario.apellido || ''}`.trim() : 'Sistema'}</small></div></article>)}{!record.actividad?.length && <p className={styles.empty}>Aún no hay movimientos registrados.</p>}</div>{(record.actividad?.length || 0) > 5 && <button type="button" className={styles.activityToggle} onClick={() => setShowAllActivity((value) => !value)}>{showAllActivity ? 'Ver menos' : `Ver todo (${record.actividad?.length})`}</button>}</section>}
    {review && !viewer && <div className={styles.backdrop}><section className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="property-ai-title">
      <header><div><h2 id="property-ai-title">Propuesta desde {(review.documentos || (review.documento ? [review.documento] : [])).length} fuente{(review.documentos || (review.documento ? [review.documento] : [])).length === 1 ? '' : 's'}</h2><p>Revisa el documento de origen antes de aceptar. El apodo y el valor de operación se capturan a mano.</p></div><button type="button" className={styles.icon} aria-label="Cerrar propuesta" onClick={() => setReview(null)}><X /></button></header>
      {(review.conflictos?.length || 0) > 0 && <div className={styles.conflictNotice}>Algunos datos requieren cotejo manual y no se pueden aplicar desde la propuesta.</div>}
      {(review.errores?.length || 0) > 0 && <div className={styles.errorNotice}><strong>Documentos que no pudieron procesarse</strong>{review.errores?.map((error) => <span key={error.documento_id}>{error.nombre}: {error.error}</span>)}</div>}
      {review.alertas?.length > 0 && <div className={styles.alertNotice}>{review.alertas.map((alert) => <span key={alert}>{alert}</span>)}</div>}
      <div className={styles.proposalList}>{review.propuestas.map((proposal) => <article key={proposal.campo}><div className={styles.proposalHeader}><strong>{fieldLabels[proposal.campo] || proposal.campo}</strong><span>{proposal.conflicto ? 'Revisión manual' : proposal.discrepancia ? 'Difiere de otra fuente' : proposal.confianza?.replaceAll('_', ' ').toLowerCase()}</span></div><div className={styles.compare}><div><small>Actual</small><p>{displayValue(proposal.campo, proposal.valor_actual)}</p></div><div><small>Propuesto</small><p>{proposal.conflicto ? 'Sin propuesta automática' : displayValue(proposal.campo, proposal.valor_propuesto)}</p></div></div>{proposal.fuentes?.map((source, index) => <blockquote key={`${proposal.campo}-${source.documento_id}-${index}`}><strong>{source.nombre}{source.tipo ? ` · ${source.tipo.toLowerCase()}` : ''}{source.pagina ? ` · p. ${source.pagina}` : ''}:</strong> {(() => { const link = record?.documentos.find((item) => item.documento_id === source.documento_id); return link ? <button type="button" className={styles.sourceLink} onClick={() => void viewDocument(link.documento_id, link.documento.nombre_original, link.documento.mime_type)}>Abrir fuente</button> : null; })()} {proposal.campo === 'descripcion' ? 'Consulta la transcripción propuesta y cotéjala en el original.' : source.valor || 'Dato detectado'}</blockquote>)}<fieldset><legend>Decisión</legend><label><input type="radio" name={`decision-${proposal.campo}`} checked={decisions[proposal.campo] === 'KEEP'} onChange={() => setDecisions((current) => ({ ...current, [proposal.campo]: 'KEEP' }))} />Conservar actual</label><label><input type="radio" name={`decision-${proposal.campo}`} disabled={proposal.conflicto || !proposal.valor_propuesto} checked={decisions[proposal.campo] === 'ACCEPT'} onChange={() => setDecisions((current) => ({ ...current, [proposal.campo]: 'ACCEPT' }))} />Aceptar propuesto</label></fieldset></article>)}{!review.propuestas.length && <p className={styles.empty}>No se encontraron datos aplicables para proponer. La ficha permanece sin cambios.</p>}</div>
      {!!review.faltantes?.length && <details className={styles.missingNotice}><summary>Campos sin propuesta ({review.faltantes.length})</summary>{review.faltantes.map((field) => <div key={field}>{fieldLabels[field] || field.replaceAll('_', ' ')}</div>)}</details>}
      <footer><button type="button" className={styles.secondary} onClick={() => setReview(null)}>Cerrar</button>{review.propuestas.length > 0 && <button type="button" className={styles.primary} disabled={saving} onClick={() => void applyReview()}>Aplicar decisiones</button>}</footer>
    </section></div>}
    {viewer && <DocumentViewer open name={viewer.name} mimeType={viewer.mime} url={viewer.url} loading={viewer.loading} error={viewer.error} onClose={() => setViewer(null)} onDownload={() => void downloadDocument(viewer.documentId, viewer.name)} />}
  </div>;
}
