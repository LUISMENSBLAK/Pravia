import { CircleCheck, Download, Eye, FilePenLine, FileSearch, FileStack, LoaderCircle, Plus, Settings2, Sparkles, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DocumentViewer } from '../../../../components/documents/DocumentViewer';
import { AIProcessingStatus } from '../../../../components/feedback/AIProcessingStatus';
import { ProjectionObservations } from '../ProjectionObservations';
import { ApiError } from '../../../../services/api/client';
import { useAuth } from '../../../auth/AuthProvider';
import { dateTime } from '../../expedienteFormatters';
import { expedientesService } from '../../expedientes.service';
import type { ExpedienteDetail, ProjectGenerationResult, ProjectState, ProjectVersion, ProjectWorkspace } from '../../expedientes.types';
import styles from '../../Expedientes.module.css';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const observationLabel = (kind: string) => ({
  CONTRADICTION: 'Contradicción documental', POSSIBLE_TEMPLATE_RESIDUE: 'Posible dato residual del machote', CONTEXT_CHRONOLOGY: 'Cronología de antecedentes',
}[kind] || 'Observación de generación');
type PreviewState = { open: boolean; loading: boolean; url?: string; error?: string; version?: ProjectVersion };

export function ProjectTab({ expediente, project, onChanged }: { expediente: ExpedienteDetail; project: ProjectState | null; onChanged(): void }) {
  const { user } = useAuth();
  const reviewInput = useRef<HTMLInputElement>(null);
  const templateInput = useRef<HTMLInputElement>(null);
  const correctionStatus = useRef<HTMLDivElement>(null);
  const [workspace, setWorkspace] = useState<ProjectWorkspace | null>(null);
  const [templateVersionId, setTemplateVersionId] = useState('');
  const [instructions, setInstructions] = useState('');
  const [correctionInstructions, setCorrectionInstructions] = useState('');
  const [correctionFeedback, setCorrectionFeedback] = useState<{ kind: 'success' | 'error'; message: string }>();
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [manualTemplate, setManualTemplate] = useState<File>();
  const [templatePurpose, setTemplatePurpose] = useState<'SAME_ACT' | 'STYLE_REFERENCE'>('SAME_ACT');
  const [templateSourceAct, setTemplateSourceAct] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [busy, setBusy] = useState<'DRAFT' | 'GENERATE' | 'APPLY' | 'UPLOAD' | 'REVIEW' | null>(null);
  const [failedReviewVersion, setFailedReviewVersion] = useState<string>();
  const operationActive = useRef(false);
  const [patches, setPatches] = useState<Array<{ find: string; replace: string }>>([{ find: '', replace: '' }]);
  const [authorizeLearning, setAuthorizeLearning] = useState(false);
  const [learningScope, setLearningScope] = useState<'EXPEDIENTE' | 'TIPO_ACTO' | 'NOTARIA' | 'BANCO' | 'JURISDICCION' | 'ORGANIZACION'>('EXPEDIENTE');
  const [savingTemplate, setSavingTemplate] = useState<string | null>(null);
  const [promotionActId, setPromotionActId] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<ProjectGenerationResult | null>(null);
  const [preview, setPreview] = useState<PreviewState>({ open: false, loading: false });
  const permissions = user?.permissions;
  const allowed = (...required: string[]) => !permissions || required.every((permission) => permissions.includes(permission as never));
  const canDraft = allowed('expedientes.write', 'documentos.write');
  const canGenerate = canDraft && allowed('ia.execute');
  const canReview = allowed('documentos.write', 'ia.execute');
  const canSaveTemplate = Boolean(permissions?.includes('configuracion.plantillas_formatos.manage'));
  const canAuthorizeLearning = Boolean(permissions?.includes('configuracion.manage'));
  const versions = project ? ([project.vigente, ...project.historial].filter(Boolean) as ProjectVersion[]) : [];
  const report = project?.ultimoReporte || null;
  const reviewVersion = project?.vigente;
  const independentReview = Boolean(reviewVersion?.review_status);
  const projectIsFinal = Boolean(reviewVersion?.es_version_final);

  useEffect(() => {
    const controller = new AbortController();
    expedientesService.projectWorkspace(expediente.id, controller.signal).then((next) => {
      setWorkspace(next);
      setPromotionActId(next.expediente.acts[0]?.id || '');
      setTemplateVersionId(next.suggested_template?.version_id || next.templates.find((item) => item.default)?.versions[0]?.id || next.templates[0]?.versions[0]?.id || '');
      setSelectedSourceIds(next.sources.documents.filter((item) => item.selected_by_default).map((item) => item.documento.id));
    }).catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'No fue posible preparar Proyecto.'); });
    return () => controller.abort();
  }, [expediente.id]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('pravia:assistant-project-draft', { detail: { instructions, templateVersionId, sourceDocumentIds: selectedSourceIds, templatePurpose, templateSourceAct, manualTemplateSelected: Boolean(manualTemplate) } }));
    return () => { window.dispatchEvent(new CustomEvent('pravia:assistant-project-draft')); };
  }, [instructions, selectedSourceIds, templateVersionId, templatePurpose, templateSourceAct, manualTemplate]);
  useEffect(() => {
    const openOptions = (event: Event) => {
      const detail = (event as CustomEvent<'sources' | 'template'>).detail;
      const advanced = document.getElementById('project-advanced-options');
      if (advanced instanceof HTMLDetailsElement) advanced.open = true;
      if (detail === 'sources') {
        const sources = document.getElementById('project-source-options');
        if (sources instanceof HTMLDetailsElement) sources.open = true;
      }
      requestAnimationFrame(() => advanced?.querySelector<HTMLElement>('summary')?.focus());
    };
    window.addEventListener('pravia:project-options', openOptions);
    return () => window.removeEventListener('pravia:project-options', openOptions);
  }, []);
  useEffect(() => () => { if (preview.url) URL.revokeObjectURL(preview.url); }, [preview.url]);
  useEffect(() => {
    if (!busy) return;
    // Corrections are authored below generation: keep feedback next to their editor.
    const feedback = busy === 'APPLY' ? correctionStatus.current : document.getElementById('project-operation-status');
    feedback?.scrollIntoView?.({ block: busy === 'APPLY' ? 'nearest' : 'center', behavior: 'auto' });
  }, [busy]);

  const selectedTemplate = workspace?.templates.flatMap((artifact) => artifact.versions.map((version) => ({ artifact, version }))).find((item) => item.version.id === templateVersionId);
  const selectedTemplateLabel = manualTemplate ? `${manualTemplate.name} · exclusivo para esta proyección`
    : selectedTemplate ? `${selectedTemplate.artifact.name} · v${selectedTemplate.version.version}`
      : workspace?.suggested_template ? `${workspace.suggested_template.name} · v${workspace.suggested_template.version}` : 'Sin machote aplicable';

  const generate = async (draftOnly = false) => {
    if (templatePurpose === 'STYLE_REFERENCE' && !templateSourceAct.trim()) { setError('Identifica el acto de origen del machote de referencia.'); return; }
    if (operationActive.current) return; operationActive.current = true;
    setBusy(draftOnly ? 'DRAFT' : 'GENERATE'); setError(''); setNotice(''); setResult(null);
    try {
      const next = draftOnly
        ? await expedientesService.generateProjectDraft(expediente.id, { templateVersionId, sourceDocumentIds: selectedSourceIds, file: manualTemplate })
        : manualTemplate
        ? await expedientesService.generateProjectFromTemplate(expediente.id, manualTemplate, { instructions, sourceDocumentIds: selectedSourceIds, templatePurpose, templateSourceAct })
        : await expedientesService.generateProject(expediente.id, { templateVersionId, instructions, sourceDocumentIds: selectedSourceIds, templatePurpose, templateSourceAct });
      setResult(next);
      setNotice(draftOnly ? 'Borrador generado y guardado. Puedes descargar el Word editable o iniciar la revisión con IA por separado.' : 'Proyecto generado, revisado y guardado con su reporte separado. Revisa los hallazgos antes de validarlo.');
      onChanged();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'No fue posible proyectar la escritura. Revisa el expediente y el machote e intenta de nuevo.'); }
    finally { operationActive.current = false; setBusy(null); }
  };
  const upload = async (file?: File) => {
    if (!file || operationActive.current) return; operationActive.current = true; setBusy('UPLOAD'); setError(''); setNotice('');
    try { await expedientesService.uploadProject(expediente.id, file, 'Nueva versión para revisión notarial'); setNotice('La versión quedó cargada y disponible para revisión.'); onChanged(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'No fue posible cargar la versión.'); }
    finally { operationActive.current = false; setBusy(null); if (reviewInput.current) reviewInput.current.value = ''; }
  };
  const review = async () => {
    if (!reviewVersion || operationActive.current) return; operationActive.current = true;
    setBusy('REVIEW'); setError(''); setNotice('');
    try {
      await expedientesService.reviewProject(expediente.id, { versionId: reviewVersion.id, instructions: instructions.trim() || undefined, sourceDocumentIds: independentReview && workspace ? selectedSourceIds : undefined });
      setFailedReviewVersion(undefined); setNotice('Revisión terminada. Las observaciones quedaron separadas y no modificaron el proyecto.'); onChanged();
    } catch (reason) {
      setFailedReviewVersion(reviewVersion.id);
      setError(reason instanceof Error ? reason.message : 'No fue posible revisar el proyecto.');
    }
    finally { operationActive.current = false; setBusy(null); }
  };
  const applyInstructions = async () => {
    if (operationActive.current) return; operationActive.current = true;
    setBusy('APPLY'); setError(''); setNotice('');
    setCorrectionFeedback(undefined);
    try {
      const instructions = correctionInstructions.trim();
      await expedientesService.applyProjectInstructions(expediente.id, { instructions, patches, authorize_learning: authorizeLearning, learning_scope: learningScope, learning_content: authorizeLearning ? instructions : undefined });
      setCorrectionFeedback({ kind: 'success', message: authorizeLearning ? 'Indicaciones aplicadas y criterio interno guardado con autorización expresa.' : 'Indicaciones aplicadas en una nueva versión. La versión anterior permanece intacta.' });
      setCorrectionInstructions(''); setPatches([{ find: '', replace: '' }]); setAuthorizeLearning(false); onChanged();
    } catch (reason) { setCorrectionFeedback({ kind: 'error', message: reason instanceof Error ? reason.message : 'No fue posible aplicar las indicaciones.' }); }
    finally { operationActive.current = false; setBusy(null); }
  };
  const openPreview = async (version: ProjectVersion) => {
    if (preview.url) URL.revokeObjectURL(preview.url); setPreview({ open: true, loading: true, version });
    try { setPreview({ open: true, loading: false, version, url: await expedientesService.projectPreviewUrl(expediente.id, version.id) }); }
    catch (reason) { setPreview({ open: true, loading: false, version, error: reason instanceof Error ? reason.message : 'No fue posible abrir la vista previa.' }); }
  };
  const saveAsTemplate = async (version: ProjectVersion) => {
    if (!promotionActId) { setError('Selecciona el Acto real al que se asignará este machote.'); return; }
    setSavingTemplate(version.id); setNotice(''); setError('');
    try {
      await expedientesService.saveProjectAsNotaryTemplate(expediente.id, version.id, { act_id: promotionActId });
      setNotice('Machote maestro registrado para el Acto seleccionado.');
    } catch (reason) {
      const code = reason instanceof ApiError && reason.payload && typeof reason.payload === 'object' ? String((reason.payload as { code?: string }).code || '') : '';
      const message = reason instanceof Error ? reason.message : 'No fue posible registrar esta versión como machote maestro.';
      if (code === 'PROJECT_TEMPLATE_CONFLICT' && window.confirm(`${message}\n\n¿Deseas reemplazar el machote maestro actual?`)) {
        await expedientesService.saveProjectAsNotaryTemplate(expediente.id, version.id, { act_id: promotionActId, replace: true });
        setNotice('El machote maestro anterior fue reemplazado; su histórico se conserva.');
      } else setError(message);
    }
    finally { setSavingTemplate(null); }
  };
  const updateLifecycle = async (version: ProjectVersion, action: 'MARCAR_FINAL' | 'REABRIR') => {
    setBusy('UPLOAD'); setNotice(''); setError('');
    try {
      await expedientesService.updateProjectVersion(expediente.id, version.id, { accion: action });
      setNotice(action === 'MARCAR_FINAL' ? 'Proyecto validado. PRAVIA IA no podrá alterarlo sin una reapertura explícita.' : 'Proyecto reabierto en una versión nueva; la versión validada permanece intacta.');
      onChanged();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'No fue posible actualizar el ciclo del proyecto.'); }
    finally { operationActive.current = false; setBusy(null); }
  };

  return <div className={styles.projectWorkspace}>
    <section className={`${styles.sectionCard} ${styles.projectPrimaryCard}`}>
      <header><div><h2>Proyecto de escritura</h2><p>PRAVIA utilizará automáticamente el machote correspondiente, la información del expediente y sus documentos vinculados.</p></div></header>
      {notice && <p className={styles.notice} role="status">{notice}</p>}{error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.projectEasyFlow}>
        <div className={styles.projectSuggestedTemplate}><span>Machote</span><strong>{selectedTemplateLabel}</strong>{workspace && workspace.pending_detectable_count > 0 && <small>{workspace.pending_detectable_count} dato(s) detectable(s) podrían quedar marcados como [PENDIENTE].</small>}</div>
        <label className={styles.projectInstructions}>Indicaciones para la proyección o revisión con IA <span>(opcional)</span><textarea rows={4} disabled={busy !== null} value={instructions} onChange={(event) => setInstructions(event.target.value)} placeholder="Por ejemplo, revisa el antecedente de subdivisión." maxLength={4000}/><small>Se usan en las acciones con IA. El borrador sin IA sólo completa las variables del machote con los datos guardados en PRAVIA.</small></label>
        <div className={styles.projectGenerationActions}>
          <button className={`${styles.primaryButton} ${styles.projectPrimaryAction}`} type="button" disabled={!canDraft || projectIsFinal || busy !== null || (!manualTemplate && !templateVersionId) || templatePurpose === 'STYLE_REFERENCE'} onClick={() => void generate(true)}>{busy === 'DRAFT' ? <LoaderCircle className={styles.spin} aria-hidden="true"/> : <FilePenLine aria-hidden="true"/>}{busy === 'DRAFT' ? 'Guardando borrador…' : 'Generar borrador sin IA'}</button>
          <button className={styles.secondaryButton} type="button" disabled={!canGenerate || projectIsFinal || busy !== null || (!manualTemplate && !templateVersionId)} onClick={() => void generate()}>{busy === 'GENERATE' ? <LoaderCircle className={styles.spin} aria-hidden="true"/> : <Sparkles aria-hidden="true"/>}{busy === 'GENERATE' ? 'Preparando proyecto…' : 'PROYECTAR CON IA'}</button>
        </div>
        {busy && busy !== 'APPLY' && <div id="project-operation-status"><AIProcessingStatus key={busy} expanded label={busy === 'GENERATE' ? 'Proyectando escritura con IA' : busy === 'REVIEW' ? 'Revisando proyecto con IA' : busy === 'DRAFT' ? 'Generando borrador sin IA' : 'Guardando versión del proyecto'} detail={busy === 'GENERATE' ? 'La operación integra las fuentes e indicaciones en el machote y contempla una revisión independiente antes de guardar el proyecto y su reporte.' : busy === 'REVIEW' ? 'La IA contrasta la versión vigente con sus fuentes. Las observaciones se guardarán por separado, sin cambiar automáticamente el Word.' : 'El archivo se conserva con su autor, fecha y trazabilidad.'}/></div>}
        {!canDraft && <p className={styles.projectPermissionNote}>Tu función actual no permite generar proyectos.</p>}
        {projectIsFinal && <p className={styles.projectPermissionNote}>La versión vigente ya está aprobada. Usa «Reabrir nuevo ciclo» en el historial para generar o revisar otra versión.</p>}
        <details id="project-advanced-options" className={styles.projectAdvanced}><summary><Settings2 aria-hidden="true"/>Opciones avanzadas</summary><div className={styles.projectAdvancedBody}>
          <label>Uso del machote<select aria-label="Uso del machote" disabled={busy !== null} value={templatePurpose} onChange={(event) => setTemplatePurpose(event.target.value as typeof templatePurpose)}><option value="SAME_ACT">Machote del mismo acto</option><option value="STYLE_REFERENCE">Otro acto · sólo referencia de estilo</option></select></label>
          {templatePurpose === 'STYLE_REFERENCE' && <><label>Acto de origen del machote<input aria-label="Acto de origen del machote" disabled={busy !== null} value={templateSourceAct} maxLength={200} onChange={(event) => setTemplateSourceAct(event.target.value)}/></label><p role="note">El acto del expediente manda en el contenido. Se conserva el formato, no las cláusulas exclusivas del otro acto. Los fundamentos no acreditados quedarán pendientes para revisión del abogado; el machote original no se sobrescribe.</p></>}
          <label>Cambiar machote<select value={templateVersionId} disabled={Boolean(manualTemplate)} onChange={(event) => { setTemplateVersionId(event.target.value); setManualTemplate(undefined); }}><option value="">Resolver machote sugerido</option>{workspace?.templates.flatMap((item) => item.versions.map((version) => <option key={version.id} value={version.id}>{item.name} · v{version.version}{item.default ? ' · sugerido' : ''}</option>))}</select></label>
          <input ref={templateInput} className={styles.srOnly} type="file" accept=".docx" onChange={(event) => { const file = event.target.files?.[0]; if (file) setManualTemplate(file); }}/>
          <div className={styles.projectManualTemplate}><button className={styles.secondaryButton} type="button" disabled={!canDraft || busy !== null} onClick={() => templateInput.current?.click()}><Upload aria-hidden="true"/>Cargar machote DOCX exclusivo</button>{manualTemplate && <p><strong>{manualTemplate.name}</strong><button type="button" onClick={() => { setManualTemplate(undefined); if (templateInput.current) templateInput.current.value = ''; }}>Retirar</button></p>}</div>
          <details id="project-source-options" className={styles.projectSources}><summary><Settings2 aria-hidden="true"/>Ver / ajustar fuentes <small>{selectedSourceIds.length} seleccionada(s)</small></summary><p>Los datos estructurados siempre se incluyen. Selecciona documentos vigentes para las operaciones con IA.</p><div>{workspace?.sources.documents.filter((source) => !['PROYECTO_ESCRITURA', 'REPORTE_IA_PROYECTO', 'MACHOTE_PROYECTO_EXCEPCIONAL'].includes(source.documento.tipo || '')).map((source) => <label key={source.documento.id}><input type="checkbox" checked={selectedSourceIds.includes(source.documento.id)} onChange={(event) => setSelectedSourceIds((current) => event.target.checked ? [...new Set([...current, source.documento.id])] : current.filter((id) => id !== source.documento.id))}/><span><strong>{source.documento.nombre_original}</strong><small>{source.tipo_vinculo}{source.source_context ? ` · ${source.source_context}` : ''}</small></span></label>)}</div>{workspace && !workspace.sources.documents.length && <p>No hay documentos fuente vigentes vinculados.</p>}</details>
        </div></details>
      </div>
    </section>

    {result && <section className={`${styles.sectionCard} ${styles.projectResultCard}`} aria-label="Proyecto generado"><header><div><span className={styles.projectResultEyebrow}><CircleCheck aria-hidden="true"/>{result.version.review_status ? 'Borrador generado' : 'Proyecto generado'}</span><h2>Versión {result.version.version_numero}</h2><p>{result.version.review_status ? 'Borrador sin revisión IA. Los campos no acreditados quedan marcados para revisión.' : 'La nueva versión quedó persistida y lista para revisión profesional.'}</p></div></header><dl><div><dt>Machote</dt><dd>{result.template.name || selectedTemplateLabel}{result.template.version ? ` · v${result.template.version}` : ''}</dd></div><div><dt>Pendientes</dt><dd>{result.pending_count}</dd></div><div><dt>Observaciones</dt><dd>{result.generation_observation_count}</dd></div>{!result.version.review_status && <div><dt>Críticas</dt><dd>{result.critical_count}</dd></div>}</dl><div className={styles.projectResultActions}><button className={styles.primaryButton} type="button" onClick={() => void openPreview(result.version)}><Eye aria-hidden="true"/>Ver proyecto</button><button className={styles.secondaryButton} type="button" onClick={() => document.getElementById('project-observations')?.scrollIntoView({ behavior: 'smooth' })}><TriangleAlert aria-hidden="true"/>Revisar observaciones</button><button className={styles.secondaryButton} type="button" onClick={() => void expedientesService.downloadProject(expediente.id, result.version.id, result.version.nombre_original || `proyecto-v${result.version.version_numero}.docx`)}><Download aria-hidden="true"/>Descargar Word</button></div></section>}

    {project?.vigente && <section className={`${styles.sectionCard} ${styles.projectInstructionCard}`} aria-label="Aplicar indicaciones a la versión vigente">
      <header><div><h2>Aplicar indicaciones</h2><p>Corrige únicamente textos inequívocos de la versión {project.vigente.version_numero}. PRAVIA creará una versión nueva y conservará la anterior.</p></div></header>
      <div className={styles.projectCorrectionInput}>
        <label className={styles.projectInstructions}>Motivo de la corrección
          <textarea rows={3} value={correctionInstructions} disabled={!canGenerate || busy !== null} maxLength={4000} onChange={(event) => { setCorrectionInstructions(event.target.value); setCorrectionFeedback(undefined); }} placeholder="Describe por qué se corrige este texto." />
          <small>Indica abajo el texto exacto y su reemplazo. Este motivo queda registrado con la nueva versión.</small>
        </label>
      </div>
      <div className={styles.projectPatchList}>{patches.map((patch, index) => <div key={index}>
        <label>Texto actual<input value={patch.find} disabled={!canGenerate || busy !== null} onChange={(event) => setPatches((current) => current.map((item, row) => row === index ? { ...item, find: event.target.value } : item))} placeholder="Texto exacto en el proyecto" /></label>
        <label>Texto corregido<input value={patch.replace} disabled={!canGenerate || busy !== null} onChange={(event) => setPatches((current) => current.map((item, row) => row === index ? { ...item, replace: event.target.value } : item))} placeholder="Reemplazo autorizado" /></label>
        <button type="button" aria-label={`Eliminar corrección ${index + 1}`} disabled={!canGenerate || busy !== null || patches.length === 1} onClick={() => setPatches((current) => current.filter((_, row) => row !== index))}><Trash2 /></button>
      </div>)}</div>
      {canAuthorizeLearning && <div className={styles.projectLearningControl}>
        <label><input type="checkbox" checked={authorizeLearning} disabled={!canGenerate || busy !== null} onChange={(event) => setAuthorizeLearning(event.target.checked)}/>Autorizar expresamente que esta indicación se guarde como criterio interno reutilizable</label>
        {authorizeLearning && <label>Alcance<select value={learningScope} disabled={!canGenerate || busy !== null} onChange={(event) => setLearningScope(event.target.value as typeof learningScope)}><option value="EXPEDIENTE">Solo este expediente</option><option value="TIPO_ACTO">Este tipo de acto</option><option value="NOTARIA">Esta notaría</option><option value="BANCO">Este banco</option><option value="JURISDICCION">Esta jurisdicción</option><option value="ORGANIZACION">Toda la organización</option></select></label>}
      </div>}
      <div className={styles.projectInstructionActions}>
        <button className={styles.secondaryButton} type="button" onClick={() => setPatches((current) => [...current, { find: '', replace: '' }])} disabled={!canGenerate || patches.length >= 25 || busy !== null}><Plus />Agregar corrección</button>
        <button className={styles.primaryButton} type="button" onClick={() => void applyInstructions()} disabled={!canGenerate || busy !== null || !correctionInstructions.trim() || patches.some((patch) => !patch.find.trim() || !patch.replace.trim())}>{busy === 'APPLY' ? <LoaderCircle className={styles.spin} /> : <FilePenLine />}APLICAR INDICACIONES</button>
      </div>
      {busy === 'APPLY' && <div ref={correctionStatus} className={styles.projectCorrectionStatus}><AIProcessingStatus expanded label="Guardando corrección" detail="PRAVIA verifica el texto exacto y guarda una nueva versión sin alterar la anterior."/></div>}
      {correctionFeedback && <p className={correctionFeedback.kind === 'error' ? styles.error : styles.notice} role={correctionFeedback.kind === 'error' ? 'alert' : 'status'}>{correctionFeedback.message}</p>}
    </section>}

    <section className={`${styles.sectionCard} ${styles.projectReviewCard}`} aria-label="Revisión independiente del proyecto">
      <header><div><h2>{independentReview ? 'Revisión con IA' : '¿Ya tienes un proyecto?'}</h2><p>PRAVIA compara la versión vigente con sus fuentes y guarda las observaciones en un reporte separado. El Word no se modifica.</p></div>
        <button className={styles.secondaryButton} type="button" aria-expanded={reviewOpen} onClick={() => setReviewOpen((current) => !current)}>{independentReview ? <Upload aria-hidden="true"/> : <FileSearch aria-hidden="true"/>}{independentReview ? 'Cargar otro Word' : 'REVISAR PROYECTO'}</button>
      </header>
      {reviewOpen && <div className={styles.projectReviewBody}><input ref={reviewInput} className={styles.srOnly} type="file" accept=".docx" onChange={(event) => void upload(event.target.files?.[0])}/><button className={styles.secondaryButton} type="button" disabled={!canDraft || busy !== null} onClick={() => reviewInput.current?.click()}><Upload aria-hidden="true"/>{busy === 'UPLOAD' ? 'Cargando…' : 'Cargar nueva versión'}</button></div>}
      {reviewVersion && (independentReview || reviewOpen) && <div className={styles.projectReviewBody}>
        <p className={styles.projectReviewState} role="status"><strong>Versión {reviewVersion.version_numero}: </strong>{reviewVersion.es_version_final ? 'Aprobado por usuario autorizado' : busy === 'REVIEW' ? 'Revisión en proceso' : failedReviewVersion === reviewVersion.id ? 'Revisión no disponible. El Word quedó intacto; puedes reintentar.' : reviewVersion.review_status === 'COMPLETED' ? 'Revisión completada. Requiere confirmación humana.' : independentReview ? 'Borrador sin revisión IA · Revisión pendiente' : 'Disponible para revisar'}</p>
        <button className={styles.secondaryButton} type="button" disabled={!canReview || busy !== null || Boolean(reviewVersion.es_version_final)} onClick={() => void review()}>{busy === 'REVIEW' ? <LoaderCircle className={styles.spin} aria-hidden="true"/> : <FileSearch aria-hidden="true"/>}{failedReviewVersion === reviewVersion.id ? 'Reintentar revisión con IA' : independentReview ? 'Revisar versión vigente con IA' : 'Revisar versión vigente'}</button>
      </div>}
    </section>

    {project?.vigente?.fact_snapshot && <details className={`${styles.sectionCard} ${styles.projectFactSheet}`}><summary><FileSearch aria-hidden="true"/><span><strong>Ver fuentes de los datos</strong><small>Ficha de hechos congelada de la versión {project.vigente.version_numero}</small></span><b>{project.vigente.fact_snapshot.facts.length} dato(s)</b></summary><div className={styles.projectFactGrid}>{project.vigente.fact_snapshot.facts.map((fact) => <article key={fact.field} data-status={fact.status}><header><code>{fact.field}</code><span>{fact.mutability === 'FIJO' ? 'Fijo' : 'Variable'} · {fact.status === 'CONFIRMADO' ? 'Confirmado' : fact.status === 'PENDIENTE' ? 'Pendiente' : 'Conflicto'}</span></header><p>{fact.value}</p><footer><strong>Procedencia:</strong> {fact.provenance.type === 'USER_CONFIRMED' ? 'Confirmación humana autorizada' : fact.provenance.type === 'STRUCTURED_AND_DOCUMENTARY' ? 'Maestros PRAVIA + documentos seleccionados' : 'Maestros estructurados PRAVIA'}{fact.provenance.document_ids.length > 0 && ` · ${fact.provenance.document_ids.length} documento(s)`}</footer></article>)}</div></details>}

    {project?.vigente && (Number(project.vigente.pending_count || 0) > 0 || Boolean(project.vigente.generation_observations?.length)) && <section id="project-observations" className={styles.sectionCard} aria-label="Observaciones automáticas de generación"><header><div><h2>Observaciones de generación</h2><p>Proyecto V{project.vigente.version_numero} · estos pendientes y observaciones pertenecen exclusivamente a esta versión.</p></div></header>{Number(project.vigente.pending_count || 0) > 0 && <div className={styles.projectReviewSummary}><TriangleAlert aria-hidden="true"/><div><strong>{project.vigente.pending_count} pendiente(s) explícito(s) dentro del proyecto</strong><p>Se conservaron como pendientes para revisión humana; PRAVIA no inventó ni los marcó como resueltos.</p></div></div>}{Boolean(project.vigente.generation_observations?.length) && <><div className={styles.projectReviewSummary}><TriangleAlert aria-hidden="true"/><div><strong>{project.vigente.generation_observations!.length} observación(es) para revisión humana</strong><p>El machote no fue modificado automáticamente para resolverlas.</p></div></div><div className={styles.projectObservations}>{project.vigente.generation_observations!.map((observation, index) => <article key={`${observation.kind}-${index}`} data-risk="MEDIO"><header><strong>OBSERVACIÓN {String(index + 1).padStart(2, '0')}</strong><span>{observationLabel(observation.kind)}</span></header><dl>{observation.field && <div><dt>Campo</dt><dd>{observation.field}</dd></div>}{observation.master_value && <div><dt>Dato maestro</dt><dd>{observation.master_value}</dd></div>}{observation.document_value && <div><dt>Dato documental</dt><dd>{observation.document_value}</dd></div>}{observation.value && <div><dt>Valor detectado</dt><dd>{observation.value}</dd></div>}<div><dt>Ubicación / detalle</dt><dd>{observation.location || observation.detail || 'Requiere revisión humana.'}</dd></div></dl></article>)}</div></>}</section>}

    {report && <section className={styles.sectionCard} aria-label="Resultado de la revisión notarial"><header><div><h2>OBSERVACIONES DE PROYECCIÓN</h2><p>Proyecto V{report.proyecto_version_numero} · {report.documentos_analizados_count} de {report.documentos_totales_count} fuentes analizadas · {dateTime(report.created_at)}</p></div><button className={styles.secondaryButton} type="button" onClick={() => void expedientesService.downloadProjectReport(expediente.id, report.nombre_reporte)}><Download aria-hidden="true"/>Descargar reporte</button></header><div className={styles.projectReviewSummary}>{report.observaciones.length ? <><TriangleAlert aria-hidden="true"/><div><strong>{report.observaciones.length} observación(es) para revisión humana</strong><p>Las observaciones no modifican el Word.</p></div></> : <><CircleCheck aria-hidden="true"/><div><strong>Sin discrepancias comprobables</strong><p>El resultado no sustituye la revisión profesional del abogado y del Notario.</p></div></>}</div>{report.areas_revision?.length > 0 && <div className={styles.projectReviewAreas} aria-label="Cobertura de 17 áreas"><h3>Cobertura de las 17 áreas</h3><ol>{report.areas_revision.map((area) => <li key={area.area} data-status={area.estado}><div><strong>{area.etiqueta}</strong><span>{area.estado === 'REVISADO_SIN_HALLAZGOS' ? 'Revisado sin hallazgos' : area.estado === 'HALLAZGOS' ? `${area.hallazgos} hallazgo(s)` : 'No verificable'}</span></div><p>{area.resumen}</p></li>)}</ol></div>}{report.documentos_no_leidos.length > 0 && <><p className={styles.projectUnreadSources}><strong>Fuentes no leídas:</strong> {report.documentos_no_leidos.join(', ')}</p>{report.documentos_no_leidos.some((name) => /\.doc$/i.test(name)) && <p className={styles.projectUnreadSources}><strong>Formato .DOC antiguo:</strong> el original se conserva con trazabilidad, pero requiere revisión manual o una copia validada en .DOCX o PDF. PRAVIA no lo marca como leído.</p>}</>}{project?.vigente && report.proyecto_version_id !== project.vigente.id && <p role="alert" className={styles.projectUnreadSources}>Este reporte corresponde a una versión anterior. La versión vigente requiere una nueva revisión; no se trasladan sus conclusiones automáticamente.</p>}<ProjectionObservations observations={report.observaciones}/></section>}

    {versions.length > 0 && <section className={styles.sectionCard}><header><div><h2>Historial de versiones</h2><p>Procedencia, autor, machote y revisión persistidos por versión.</p></div></header><div className={styles.projectList}>{versions.map((version) => <article key={version.id}><span><FilePenLine aria-hidden="true"/></span><div><strong>Versión {version.version_numero}</strong><small>{version.nombre_original || version.nota_version || 'Proyecto de escritura'} · {version.subido_por_nombre || version.cargado_por_nombre || 'Autor no registrado'}</small><small>{version.generation_origin ? `Origen ${version.generation_origin}` : 'Origen histórico'}{version.template_name ? ` · ${version.template_name}${version.template_version ? ` v${version.template_version}` : ''}` : ''}</small>{version.template_use?.purpose === 'STYLE_REFERENCE' && <small>Referencia de estilo: {version.template_use.source_act} → acto real: {version.template_use.target_act}</small>}{version.review_status === 'PENDING' && <small>Borrador sin revisión IA</small>}{version.review_status === 'COMPLETED' && !version.es_version_final && <small>Revisión completada · requiere confirmación</small>}{version.instructions && <small>Indicaciones: {version.instructions}</small>}{version.validated_at && <small>Validado el {dateTime(version.validated_at)} · ciclo {version.validation_cycle || 1}</small>}</div><div><b>{version.es_vigente ? version.es_version_final ? 'Validada' : 'Vigente' : version.es_version_final ? 'Validada histórica' : 'Histórica'}</b><time>{dateTime(version.created_at)}</time></div><button type="button" aria-label={`Ver versión ${version.version_numero}`} onClick={() => void openPreview(version)}><Eye aria-hidden="true"/></button><button type="button" aria-label={`Descargar versión ${version.version_numero}`} onClick={() => void expedientesService.downloadProject(expediente.id, version.id, version.nombre_original || `proyecto-v${version.version_numero}.docx`)}><Download aria-hidden="true"/></button>{version.es_vigente && !version.es_version_final && <button type="button" className={styles.projectTemplateAction} disabled={!canDraft || busy !== null || version.review_status === 'PENDING'} onClick={() => void updateLifecycle(version, 'MARCAR_FINAL')}><CircleCheck aria-hidden="true"/>Validar proyecto</button>}{version.es_vigente && version.es_version_final && <button type="button" className={styles.projectTemplateAction} disabled={busy !== null} onClick={() => void updateLifecycle(version, 'REABRIR')}><FilePenLine aria-hidden="true"/>Reabrir nuevo ciclo</button>}{version.es_vigente && canSaveTemplate && <div className={styles.projectTemplatePromotion}><label>Acto para el machote<select aria-label="Acto para el machote maestro" value={promotionActId} onChange={(event) => setPromotionActId(event.target.value)}>{workspace?.expediente.acts.map((act) => <option key={act.id} value={act.id}>{act.name}</option>)}</select></label><button type="button" className={styles.projectTemplateAction} disabled={savingTemplate === version.id || !promotionActId} onClick={() => void saveAsTemplate(version)}>{savingTemplate === version.id ? <LoaderCircle className={styles.spin} aria-hidden="true"/> : <FileStack aria-hidden="true"/>}Registrar como machote maestro</button></div>}</article>)}</div></section>}

    <DocumentViewer open={preview.open} name={preview.version?.nombre_original || 'Proyecto de escritura.docx'} mimeType={DOCX} url={preview.url} loading={preview.loading} error={preview.error} onClose={() => { if (preview.url) URL.revokeObjectURL(preview.url); setPreview({ open: false, loading: false }); }} onDownload={preview.version ? () => void expedientesService.downloadProject(expediente.id, preview.version!.id, preview.version!.nombre_original || `proyecto-v${preview.version!.version_numero}.docx`) : undefined}/>
  </div>;
}
