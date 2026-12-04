import { Bot, Download, Eye, FileText, LoaderCircle, Sparkles, Tags, Trash2, UploadCloud } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DocumentViewer } from '../../../components/documents/DocumentViewer';
import { AIProcessingStatus } from '../../../components/feedback/AIProcessingStatus';
import { comparecientesService } from '../comparecientes.service';
import { categoryLabel, documentCategories, singleDocumentSlot } from '../documentClassification';
import { DocumentClassificationDialog } from './DocumentClassificationDialog';
import styles from '../Comparecientes.module.css';

export type WorkspaceDocument = { id: string; name: string; mimeType?: string; size?: number; category?: string; suggestedCategory?: string; automatic?: boolean; temporary?: boolean; vigencia?: 'VIGENTE'|'HISTORICO' };

type Props = {
  comparecienteId?: string;
  sessionId?: string;
  documents: WorkspaceDocument[];
  canUpload: boolean;
  canDelete: boolean;
  canExtract: boolean;
  busy?: boolean;
  extractionState?: string;
  retryExtraction?: boolean;
  previewSource?: { documentId: string; page?: number };
  onUpload(files: File[], options: { categoria:string; vigencia:'VIGENTE'|'HISTORICO'; priorDocumentId?:string; replacement:'KEEP_BOTH'|'ARCHIVE_PRIOR' }): Promise<Array<{ file: File; reason: string }>>;
  onDelete(document: WorkspaceDocument): Promise<void>;
  onClassify?(document: WorkspaceDocument, vigencia:'VIGENTE'|'HISTORICO',options?:{categoria?:string;replaceDocumentId?:string}): Promise<void>;
  onExtract(): Promise<void>;
};

export function ComparecienteDocuments(props: Props) {
  const [dragging,setDragging]=useState(false); const [selected,setSelected]=useState<WorkspaceDocument|null>(null); const [viewerUrl,setViewerUrl]=useState(''); const [viewerState,setViewerState]=useState<'idle'|'loading'|'error'>('idle'); const [deleteTarget,setDeleteTarget]=useState<WorkspaceDocument|null>(null); const [error,setError]=useState(''); const [categoria,setCategoria]=useState('OTROS'); const [vigencia,setVigencia]=useState<'VIGENTE'|'HISTORICO'>('VIGENTE'); const [priorDocumentId,setPriorDocumentId]=useState(''); const [replacement,setReplacement]=useState<'KEEP_BOTH'|'ARCHIVE_PRIOR'>('KEEP_BOTH'); const inputRef=useRef<HTMLInputElement>(null);
  useEffect(()=>()=>{ if(viewerUrl) URL.revokeObjectURL(viewerUrl); },[viewerUrl]);
  const [viewerPage, setViewerPage] = useState<number>();
  const previewRevision = useRef(0);
  const handledPreview = useRef<Props['previewSource']>(undefined);
  useEffect(() => () => { previewRevision.current++; }, []);
  const closePreview = useCallback(() => {
    previewRevision.current++;
    setSelected(null);
    setViewerUrl('');
  }, []);
  const openPreview = useCallback(async (document: WorkspaceDocument, page?: number) => {
    const revision = ++previewRevision.current;
    setSelected(document);
    setViewerPage(page);
    setViewerState('loading');
    setError('');
    setViewerUrl('');
    try {
      const ownerId = document.temporary ? props.sessionId : props.comparecienteId;
      if (!ownerId) throw new Error('Vista previa no disponible');
      const url = document.temporary
        ? await comparecientesService.previewAssistedDocument(ownerId, document.id)
        : await comparecientesService.previewDocument(ownerId, document.id);
      if (revision !== previewRevision.current) { URL.revokeObjectURL(url); return; }
      setViewerUrl(url);
      setViewerState('idle');
    } catch {
      if (revision !== previewRevision.current) return;
      setViewerState('error');
      setError('No pudimos preparar la vista previa. Puedes descargar el archivo.');
    }
  }, [props.comparecienteId, props.sessionId]);
  useEffect(() => {
    const request = props.previewSource;
    if (!request || request === handledPreview.current) return;
    handledPreview.current = request;
    const document = props.documents.find(item => item.id === request.documentId);
    if (document) void openPreview(document, request.page);
  }, [openPreview, props.documents, props.previewSource]);
  const download=async(document:WorkspaceDocument)=>{ setError(''); try { if(document.temporary) await comparecientesService.downloadAssistedDocument(props.sessionId!,document.id,document.name); else await comparecientesService.downloadDocument(props.comparecienteId!,document.id,document.name); } catch { setError('No pudimos descargar el documento.'); } };
  const [failedFiles, setFailedFiles] = useState<File[]>([]);
  const [classifying, setClassifying] = useState<{ document: WorkspaceDocument; restore?: boolean } | null>(null);
  const replaceableDocuments = props.documents.filter((document) => !document.temporary && document.vigencia !== 'HISTORICO' && document.category === categoria && !['OTROS', 'IDENTIFICACION'].includes(categoria));
  const receive = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length || props.busy) return;
    setError('');
    try {
      const failed = await props.onUpload(list, { categoria, vigencia, priorDocumentId: replaceableDocuments.some((item) => item.id === priorDocumentId) ? priorDocumentId : undefined, replacement });
      setFailedFiles(failed.map(({ file }) => file));
      if (failed.length) setError(failed.map(({ file, reason }) => `${file.name}: ${reason}`).join('; '));
      else { setPriorDocumentId(''); setReplacement('KEEP_BOTH'); }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No pudimos cargar los documentos.');
    } finally { if (inputRef.current) inputRef.current.value = ''; }
  };
  const confirmDelete=async()=>{if(!deleteTarget)return;setError('');try{await props.onDelete(deleteTarget);setDeleteTarget(null);}catch(err){setError(err instanceof Error?err.message:'No pudimos eliminar el documento.');}};
  const currentDocuments = props.documents.filter(document => document.vigencia !== 'HISTORICO');
  const historicalDocuments = props.documents.filter(document => document.vigencia === 'HISTORICO');
  const toggleHistory = async (document: WorkspaceDocument) => {
    const restore = document.vigencia === 'HISTORICO';
    if (restore && singleDocumentSlot(document.category || '') && currentDocuments.some(item => item.category === document.category)) { setClassifying({ document, restore: true }); return; }
    try { await props.onClassify!(document, restore ? 'VIGENTE' : 'HISTORICO'); }
    catch (err) { setError(err instanceof Error ? err.message : 'No pudimos cambiar el estado del documento.'); }
  };
  const renderDocument = (document: WorkspaceDocument) => <article key={document.id}><span><FileText/></span><div><strong>{document.name}</strong><small>{document.vigencia==='HISTORICO'?'Histórico':document.temporary?'Pendiente de registrar':'Vigente'}{document.size?` · ${Math.max(1,Math.round(document.size/1024))} KB`:''}</small><small>{categoryLabel(document.category)}{document.automatic?' · Detectado en el documento':''}</small>{document.suggestedCategory&&<small>Clasificación sugerida: {categoryLabel(document.suggestedCategory)} · pendiente de confirmar</small>}</div><nav aria-label={`Acciones de ${document.name}`}><button type="button" onClick={()=>void openPreview(document)} aria-label={`Previsualizar ${document.name}`}><Eye/></button><button type="button" onClick={()=>void download(document)} aria-label={`Descargar ${document.name}`}><Download/></button>{props.canUpload&&props.onClassify&&<button type="button" disabled={props.busy} onClick={()=>setClassifying({ document })} aria-label={`Clasificar ${document.name}`}><Tags/></button>}{props.canUpload&&props.onClassify&&<button type="button" disabled={props.busy} onClick={()=>void toggleHistory(document)} aria-label={`${document.vigencia==='HISTORICO'?'Restaurar vigente':'Pasar a histórico'} ${document.name}`}>{document.vigencia==='HISTORICO'?'V':'H'}</button>}{props.canDelete&&<button type="button" onClick={()=>setDeleteTarget(document)} aria-label={`Eliminar ${document.name}`}><Trash2/></button>}</nav></article>;
  return <section className={styles.workspaceDocuments} aria-labelledby="documents-title"><header><div><span>Archivo privado</span><h2 id="documents-title">Documentación</h2><p>{props.documents.length} documento{props.documents.length===1?'':'s'} vinculado{props.documents.length===1?'':'s'}</p></div></header>
    {props.canUpload&&<><div className={styles.documentLifecycle}><label><span>Tipo de documento</span><select aria-label="Tipo de documento" value={categoria} onChange={event=>{ setCategoria(event.target.value); setPriorDocumentId(''); setReplacement('KEEP_BOTH'); }}>{documentCategories.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>{props.comparecienteId&&<><label><span>Clasificación del archivo nuevo</span><select value={vigencia} onChange={event=>setVigencia(event.target.value as 'VIGENTE'|'HISTORICO')}><option value="VIGENTE">Vigente</option><option value="HISTORICO">Histórico</option></select></label>{vigencia==='VIGENTE'&&replaceableDocuments.length > 0&&<><label><span>¿Sustituye un documento?</span><select value={priorDocumentId} onChange={event=>setPriorDocumentId(event.target.value)}><option value="">No / no determinado</option>{replaceableDocuments.map(document=><option key={document.id} value={document.id}>{document.name}</option>)}</select></label>{priorDocumentId&&<label><span>Tratamiento del anterior</span><select value={replacement} onChange={event=>setReplacement(event.target.value as 'KEEP_BOTH'|'ARCHIVE_PRIOR')}><option value="KEEP_BOTH">Conservar ambos vigentes</option><option value="ARCHIVE_PRIOR">Sustituir y pasar anterior a histórico</option></select></label>}</>}</>}</div><label className={`${styles.workspaceUpload} ${dragging?styles.workspaceUploadActive:''}`} onDragEnter={(event)=>{event.preventDefault();setDragging(true)}} onDragOver={(event)=>event.preventDefault()} onDragLeave={()=>setDragging(false)} onDrop={(event)=>{event.preventDefault();setDragging(false);void receive(event.dataTransfer.files)}}><UploadCloud/><strong>{props.busy?'Cargando…':'Arrastra archivos aquí'}</strong><span>o selecciona PDF, imagen, DOC, DOCX, XML o ZIP</span><b>Cargar documento</b><input ref={inputRef} type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.bmp,.webp,.heic,.heif,.gif,.txt,.doc,.docx,.xml,.zip" disabled={props.busy} onChange={(event)=>void receive(event.target.files||[])} /></label></>}
    {error&&<p className={styles.workspaceError} role="alert">{error}</p>}
    {failedFiles.length > 0 && <button type="button" className={styles.secondaryButton} disabled={props.busy} onClick={() => void receive(failedFiles)}>Reintentar archivos pendientes ({failedFiles.length})</button>}
    <div className={styles.workspaceDocumentList}>{currentDocuments.length===0?<div className={styles.workspaceDocumentEmpty}><FileText/><strong>{historicalDocuments.length ? 'Sin documentos vigentes' : 'Sin documentos cargados'}</strong><p>Puedes comenzar por la documentación; después PRAVIA IA propondrá únicamente datos respaldados.</p></div>:currentDocuments.map(renderDocument)}</div>
    {!!historicalDocuments.length && <details><summary>Historial documental ({historicalDocuments.length})</summary><div className={styles.workspaceDocumentList}>{historicalDocuments.map(renderDocument)}</div></details>}
    {props.canExtract&&<section className={styles.extractionCard}><span><Sparkles/></span><div><h2>Extracción con IA</h2><p>Propone datos con sus fuentes. Nada se registra sin tu revisión.</p></div><button type="button" disabled={props.busy||!currentDocuments.length} onClick={()=>void props.onExtract()}>{props.busy&&props.extractionState?<LoaderCircle className={styles.spin}/>:<Bot/>}{props.extractionState||(props.retryExtraction?'Reintentar extracción pendiente':'Extraer información con IA')}</button>{props.busy&&props.extractionState&&<AIProcessingStatus compact label={props.extractionState} detail="PRAVIA está leyendo las fuentes seleccionadas. Puedes permanecer en esta pantalla."/>}</section>}
    {classifying&&props.onClassify&&<DocumentClassificationDialog document={classifying.document} documents={props.documents} restore={classifying.restore} onClose={()=>setClassifying(null)} onSave={(categoria,vigencia,replaceDocumentId)=>props.onClassify!(classifying.document,vigencia,{categoria,replaceDocumentId})}/>}
    <DocumentViewer open={Boolean(selected)} name={selected?.name||''} mimeType={selected?.mimeType} initialPdfFit="width" initialPdfPage={viewerPage} url={viewerUrl} loading={viewerState==='loading'} error={viewerState==='error'?error:undefined} onClose={closePreview} onDownload={selected?()=>void download(selected):undefined}/>
    {deleteTarget&&<div className={styles.dialogBackdrop} role="presentation"><section className={styles.deleteDialog} role="alertdialog" aria-modal="true" aria-labelledby="delete-document-title"><span><Trash2/></span><h2 id="delete-document-title">Eliminar documento</h2><p>Se retirará “{deleteTarget.name}” de esta ficha y se conservará la trazabilidad correspondiente.</p><footer><button type="button" className={styles.secondaryButton} onClick={()=>setDeleteTarget(null)}>Cancelar</button><button type="button" className={styles.dangerButton} onClick={()=>void confirmDelete()}>Eliminar documento</button></footer></section></div>}
  </section>;
}
