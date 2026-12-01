import {
  AlertTriangle,
  Check,
  ExternalLink,
  FileText,
  LoaderCircle,
  RefreshCw,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { DocumentViewer } from "../../../../components/documents/DocumentViewer";
import { downloadPrivateUrl } from "../../../../components/documents/documentDownload";
import { useAuth } from "../../../auth/AuthProvider";
import { expedientesService } from "../../expedientes.service";
import type {
  ExpedienteArtifactPending,
  ExpedienteArtifacts,
  ExpedienteDetail,
} from "../../expedientes.types";
import styles from "../../Expedientes.module.css";
import { CaseSheetPanel } from "../CaseSheetPanel";
import { CaseInstitutions } from "../CaseInstitutions";
import { CaseManualFormats } from "../CaseManualFormats";

const stateLabel: Record<ExpedienteArtifactPending["estado"], string> = {
  PENDIENTE: "Pendiente",
  PENDIENTE_REVISION: "Pendiente de revisión",
  VALIDADO: "Validado",
  NO_APLICA: "No aplica",
};

export function TemplatesFormatsTab({ expediente }: { expediente: ExpedienteDetail }) {
  return <TemplatesFormatsWorkspace key={expediente.id} expediente={expediente} />;
}

function TemplatesFormatsWorkspace({
  expediente,
}: {
  expediente: ExpedienteDetail;
}) {
  const { user } = useAuth();
  const [snapshot, setSnapshot] = useState<{ caseId: string; data: ExpedienteArtifacts } | null>(null);
  const data = snapshot?.caseId === expediente.id ? snapshot.data : null;
  const loadSequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [batchStatus, setBatchStatus] = useState("");
  const [batchGroup, setBatchGroup] = useState("");
  const [generation, setGeneration] = useState<{
    pending: ExpedienteArtifactPending;
    preview: Awaited<
      ReturnType<typeof expedientesService.previewArtifactGeneration>
    >;
  } | null>(null);
  const [viewer, setViewer] = useState<{
    pending: ExpedienteArtifactPending;
    name: string;
    url?: string;
    loading?: boolean;
    error?: string;
  } | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const uploadTarget = useRef<ExpedienteArtifactPending | null>(null);
  const canWrite =
    expediente.capabilities.canWrite &&
    expediente.capabilities.canUploadDocuments;
  const canAI =
    canWrite && (!user?.permissions || user.permissions.includes("ia.execute"));
  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError("");
    try {
      const result = await expedientesService.artifacts(expediente.id);
      if (sequence === loadSequence.current) setSnapshot({ caseId: expediente.id, data: result });
    } catch {
      if (sequence === loadSequence.current) setError("No pudimos cargar las Plantillas y formatos del expediente.");
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [expediente.id]);
  useEffect(() => {
    void load();
    return () => { loadSequence.current++; };
  }, [load]);
  const materialize = async () => {
    if (!data) return;
    setBusy("materialize");
    setError("");
    try {
      await expedientesService.materializeArtifacts(
        expediente.id,
        data.preview.revision,
      );
      await load();
    } catch {
      setError(
        "El expediente o CFG-002 cambió. Recarga y revisa los pendientes antes de aplicar.",
      );
    } finally {
      setBusy("");
    }
  };
  const previewGeneration = async (pending: ExpedienteArtifactPending) => {
    setBusy(pending.id);
    setError("");
    try {
      setGeneration({
        pending,
        preview: await expedientesService.previewArtifactGeneration(
          expediente.id,
          pending.id,
        ),
      });
    } catch {
      setError("No fue posible preparar fuentes estrictas para este formato.");
    } finally {
      setBusy("");
    }
  };
  const confirmGeneration = async () => {
    if (!generation) return;
    setBusy(generation.pending.id);
    setError("");
    try {
      await expedientesService.generateArtifact(
        expediente.id,
        generation.pending.id,
        {
          expected_version: generation.preview.pending_version,
          source_revision: generation.preview.source_revision,
          idempotency_key: crypto.randomUUID(),
        },
      );
      setGeneration(null);
      await load();
    } catch {
      setError(
        "Las fuentes cambiaron o el proveedor no pudo completar la generación. No se creó un documento validado.",
      );
    } finally {
      setBusy("");
    }
  };
  const selectUpload = (pending: ExpedienteArtifactPending) => {
    uploadTarget.current = pending;
    fileInput.current?.click();
  };
  const upload = async (file?: File) => {
    const pending = uploadTarget.current;
    if (!pending || !file) return;
    setBusy(pending.id);
    setError("");
    try {
      await expedientesService.uploadArtifact(
        expediente.id,
        pending.id,
        file,
        pending.version,
        crypto.randomUUID(),
      );
      await load();
    } catch {
      setError(
        "No pudimos cargar el archivo. Comprueba el tipo, tamaño y versión del pendiente.",
      );
    } finally {
      setBusy("");
      if (fileInput.current) fileInput.current.value = "";
      uploadTarget.current = null;
    }
  };
  const validate = async (pending: ExpedienteArtifactPending) => {
    setBusy(pending.id);
    setError("");
    try {
      await expedientesService.validateArtifact(
        expediente.id,
        pending.id,
        pending.version,
        crypto.randomUUID(),
      );
      await load();
    } catch {
      setError("El pendiente cambió o todavía requiere una revisión válida.");
    } finally {
      setBusy("");
    }
  };
  const generateAll = async (pendingItems: ExpedienteArtifactPending[]) => {
    if (!canAI || busy || !pendingItems.length) return;
    setBusy("generate-all");
    setError("");
    setBatchGroup("");
    setBatchStatus("Preparando borradores del grupo…");
    let completed = 0;
    let currentName = '';
    let failed = false;
    try {
      for (const pending of pendingItems) {
        currentName = pending.explanation.artifact_name || 'Formato operativo';
        const preview = await expedientesService.previewArtifactGeneration(
          expediente.id,
          pending.id,
        );
        if (!preview.can_generate || preview.pending_id !== pending.id) throw new Error('Pending is not generatable');
        await expedientesService.generateArtifact(expediente.id, pending.id, {
          expected_version: preview.pending_version,
          source_revision: preview.source_revision,
          idempotency_key: crypto.randomUUID(),
        });
        completed++;
        setBatchStatus(`${completed} de ${pendingItems.length} borradores generados. Quedan pendientes de revisión.`);
      }
    } catch {
      failed = true;
    } finally {
      await load();
      if (failed) {
        setBatchStatus("");
        setError(`La generación se detuvo en «${currentName}». Se confirmaron ${completed} de ${pendingItems.length} borradores. Revisa los documentos antes de reintentar; los ya creados se conservaron.`);
      }
      setBusy("");
    }
  };
  const openDocument = async (pending: ExpedienteArtifactPending) => {
    setBusy(pending.id);
    setError("");
    const name = pending.explanation.artifact_name || "Documento operativo";
    setViewer({ pending, name, loading: true });
    try {
      const result = await expedientesService.artifactUrl(
        expediente.id,
        pending.id,
      );
      setViewer({ pending, name: result.file_name || name, url: result.url });
    } catch {
      setViewer({
        pending,
        name,
        error: "No pudimos preparar la vista previa protegida.",
      });
    } finally {
      setBusy("");
    }
  };
  const downloadDocument = async (
    pending: ExpedienteArtifactPending,
    name: string,
  ) => {
    try {
      const result = await expedientesService.artifactUrl(
        expediente.id,
        pending.id,
      );
      await downloadPrivateUrl(result.url, result.file_name || name);
    } catch {
      setError("No pudimos descargar el documento privado.");
    }
  };
  if (loading && !data)
    return (
      <section className={styles.sectionCard}>
        <div className={styles.inlineState} role="status">
          <LoaderCircle className={styles.spin} />
          Resolviendo Plantillas y formatos…
        </div>
      </section>
    );
  const current = data?.data.filter((item) => item.in_scope) || [];
  const generatable = (item: ExpedienteArtifactPending) =>
    item.in_scope && !item.document_id && item.estado === 'PENDIENTE' &&
    (item.subject_type === 'EXPEDIENTE' || item.subject_type === 'COMPARECIENTE' && Boolean(item.subject_id));
  const institutions = new Map(data?.institutions?.map(item => [item.id, item]));
  const relations = new Map(expediente.comparecientes?.map(item => [item.id, item]));
  const subjects = new Map<string, { label: string; kind: string; groups: Map<string, { label: string; items: ExpedienteArtifactPending[] }> }>();
  for (const item of current) {
    const relation = item.subject_type === 'COMPARECIENTE' && item.subject_id ? relations.get(item.subject_id) : undefined;
    const id = item.subject_type === 'EXPEDIENTE' ? expediente.id : relation?.compareciente_id || item.subject_id || item.id;
    const subjectKey = `${item.subject_type}:${id}`;
    const subject = subjects.get(subjectKey) || {
      label: relation?.compareciente.nombre_busqueda || item.explanation.subject_name || (item.subject_type === 'EXPEDIENTE' ? 'Expediente' : 'Sujeto sin nombre'),
      kind: { EXPEDIENTE: 'Expediente', COMPARECIENTE: 'Compareciente', INMUEBLE: 'Inmueble', FIJO: 'Sujeto fijo' }[item.subject_type],
      groups: new Map<string, { label: string; items: ExpedienteArtifactPending[] }>(),
    };
    const ownerId = String(item.explanation.owner_id || '');
    const institutional = item.explanation.owner_type === 'INSTITUCION';
    const institution = institutional ? institutions.get(ownerId) : undefined;
    const groupKey = institutional ? `institution:${ownerId || item.artifact_id}` : 'notary';
    const institutionKind = institution?.tipo === 'FIDUCIARIA' ? 'Fiduciaria' : institution?.tipo === 'BANCO' ? 'Banco' : 'Institución';
    const group = subject.groups.get(groupKey) || {
      label: institutional ? `${institutionKind}${institution ? ` · ${institution.nombre}` : ''}` : 'Notaría',
      items: [],
    };
    group.items.push(item);
    subject.groups.set(groupKey, group);
    subjects.set(subjectKey, subject);
  }
  return (
    <div className={styles.tabStack} aria-busy={loading}>
      <CaseSheetPanel id={expediente.id} canWrite={canWrite} />
      <CaseInstitutions
        id={expediente.id}
        canWrite={canWrite}
        refresh={data}
        onChanged={() => void load()}
      />
      <CaseManualFormats id={expediente.id} canWrite={canWrite} refresh={data} onChanged={() => void load()} />
      <section className={styles.sectionCard} aria-labelledby="exp006-title">
        <header>
          <div>
            <h2 id="exp006-title">Obligaciones y formatos</h2>
            <p>
              Obligaciones pendientes resueltas por Cumplimiento y CFG-002. Los
              documentos sólo se crean al pulsar Generar. Aquí no se editan
              reglas ni archivos maestros.
            </p>
          </div>
          <div className={styles.headerActions}>
            {canWrite && (
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={Boolean(busy)}
                onClick={() => void materialize()}
              >
                {busy === "materialize" ? (
                  <LoaderCircle className={styles.spin} size={16} />
                ) : (
                  <RefreshCw size={16} />
                )}
                Actualizar pendientes
              </button>
            )}
          </div>
        </header>
        {error && (
          <div className={styles.inlineError} role="alert">
            {error}
          </div>
        )}
        {batchStatus && <p className={styles.exp006BatchStatus} role="status">{batchStatus}</p>}
        <div className={styles.exp006Summary}>
          <article>
            <strong>{current.length}</strong>
            <span>Aplicables</span>
          </article>
          <article>
            <strong>{current.filter((item) => item.obligatoria).length}</strong>
            <span>Obligatorios</span>
          </article>
          <article>
            <strong>
              {current.filter((item) => item.estado === "PENDIENTE").length}
            </strong>
            <span>Pendientes</span>
          </article>
          <article>
            <strong>
              {current.filter((item) => item.estado === "VALIDADO").length}
            </strong>
            <span>Validados</span>
          </article>
        </div>
        {[...subjects].map(([subjectKey, subject], subjectIndex) => (
          <section key={subjectKey} className={styles.exp006Subject} aria-labelledby={`exp006-subject-${subjectIndex}`}>
            <header><span>{subject.kind}</span><h3 id={`exp006-subject-${subjectIndex}`}>{subject.label}</h3></header>
            {[...subject.groups].map(([groupKey, group]) => {
              const pendingItems = group.items.filter(generatable);
              const batchKey = JSON.stringify([subjectKey, groupKey, pendingItems.map(item => [item.id, item.version])]);
              return <details key={groupKey} className={styles.exp006Group} open>
            <summary><FileText size={17} aria-hidden="true" /> <strong>{group.label}</strong> <span>{group.items.length} formato(s)</span></summary>
            {canAI && pendingItems.length > 0 && <div className={styles.exp006Batch}>
              {batchGroup === batchKey ? <>
                <p>Generar {pendingItems.length} borrador(es) de {group.label} para {subject.label}. Cada documento quedará pendiente de revisión.</p>
                <button type="button" className={styles.secondaryButton} onClick={() => setBatchGroup('')}>Cancelar</button>
                <button type="button" className={styles.primaryButton} disabled={Boolean(busy)} onClick={() => void generateAll(pendingItems)}>Confirmar generación del grupo</button>
              </> : <button type="button" className={styles.secondaryButton} disabled={Boolean(busy)} onClick={() => setBatchGroup(batchKey)}>Generar todos ({pendingItems.length})</button>}
            </div>}
            <div className={styles.exp006Grid}>
              {group.items.map((pending) => (
                <article
                  key={pending.id}
                  className={styles.exp006Card}
                  data-state={pending.estado}
                >
                  <header>
                    <div>
                      <small>
                        {pending.obligatoria ? "OBLIGATORIO" : "OPCIONAL"} · v
                        {pending.explanation.master_version || "—"}
                      </small>
                      <h4>
                        {pending.explanation.artifact_name ||
                          "Formato operativo"}
                      </h4>
                    </div>
                    <span className={styles.exp006State}>
                      {pending.estado === "VALIDADO" && <Check size={13} />}
                      {stateLabel[pending.estado]}
                    </span>
                  </header>
                  <dl>
                    <div>
                      <dt>Acto</dt>
                      <dd>
                        {pending.explanation.act_names?.join(", ") ||
                          "Expediente"}
                      </dd>
                    </div>
                    <div>
                      <dt>Sujeto</dt>
                      <dd>
                        {subject.label}
                        {pending.ordinal > 1 ? ` · ${pending.ordinal}` : ""}
                      </dd>
                    </div>
                  </dl>
                  {pending.review_required && (
                    <div className={styles.reviewSignal}>
                      <AlertTriangle size={14} />
                      {pending.review_reason || "Requiere revisión humana."}
                    </div>
                  )}
                  <footer>
                    {pending.document_id && (
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void openDocument(pending)}
                      >
                        <ExternalLink size={14} />
                        Ver documento
                      </button>
                    )}
                    {canAI && generatable(pending) && (
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => void previewGeneration(pending)}
                        >
                          <FileText size={14} />
                          Generar
                        </button>
                      )}
                    {canWrite && pending.estado !== "VALIDADO" && (
                      <button
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => selectUpload(pending)}
                      >
                        <Upload size={14} />
                        Cargar externo
                      </button>
                    )}
                    {canWrite && pending.estado === "PENDIENTE_REVISION" && (
                      <button
                        type="button"
                        className={styles.exp006Validate}
                        disabled={Boolean(busy)}
                        onClick={() => void validate(pending)}
                      >
                        <Check size={14} />
                        Validar
                      </button>
                    )}
                    {busy === pending.id && (
                      <LoaderCircle className={styles.spin} size={16} />
                    )}
                  </footer>
                </article>
              ))}
            </div>
            </details>;
            })}
          </section>
        ))}
        {!current.length && (
          <div className={styles.sectionEmpty}>
            No hay obligaciones materializadas. “Actualizar pendientes” evalúa
            reglas; no genera documentos ni llama a IA.
          </div>
        )}
        {data?.data.some(p=>!p.in_scope&&p.document_id)&&<details className={styles.exp006Group}><summary>Historial de formatos que dejaron de aplicar</summary><p>Se conservan los documentos existentes; retirarlos de la selección no los borra.</p>{data.data.filter(p=>!p.in_scope&&p.document_id).map(p=><article className={styles.exp006Card} key={p.id}><h4>{p.explanation.artifact_name} · {String(p.explanation.subject_name||'Expediente')}</h4><p>{p.review_reason}</p><button type="button" className={styles.secondaryButton} disabled={Boolean(busy)} onClick={()=>void openDocument(p)}>Ver documento conservado</button></article>)}</details>}
        <input
          ref={fileInput}
          className={styles.visuallyHiddenInput}
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,.bmp,.webp,.doc,.docx,.xml,.zip"
          aria-label="Cargar documento externo"
          onChange={(event) => void upload(event.target.files?.[0])}
        />
      </section>
      {generation && (
        <div className={styles.dialogBackdrop}>
          <section
            className={styles.dialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="exp006-generation-title"
          >
            <header>
              <div>
                <h2 id="exp006-generation-title">
                  Generar con fuentes estrictas
                </h2>
                <p>
                  {generation.pending.subject_type === 'EXPEDIENTE' ? 'PRAVIA usará únicamente datos estructurados de este expediente, sus comparecientes, actos, predios e instituciones seleccionadas.' : 'PRAVIA usará únicamente datos estructurados y documentos vigentes del mismo compareciente.'}
                </p>
              </div>
            </header>
            <div className={styles.dialogBody}>
              <div className={styles.sourcePolicy}>
                <strong>{generation.preview.source_manifest.policy}</strong>
                <span>
                  {generation.preview.source_manifest.currentDocumentIds.length}{" "}
                  documento(s) vigente(s)
                </span>
                <small>
                  {generation.pending.subject_type === 'EXPEDIENTE' ? 'Se excluyen otros expedientes, otras organizaciones y documentos no seleccionados. El navegador no puede inyectar fuentes.' : 'Se excluyen documentos históricos, de otras personas, del expediente general, inmuebles, bancos y Notaría. El navegador no puede inyectar fuentes.'}
                </small>
              </div>
              {generation.preview.missing.length > 0 && (
                <div className={styles.reviewSignal}>
                  <AlertTriangle size={14} />
                  Faltan: {generation.preview.missing.join(", ")}
                </div>
              )}
              <p>
                El resultado quedará <strong>Pendiente de revisión</strong>.
                Nunca se valida automáticamente.
              </p>
            </div>
            <footer>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => setGeneration(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={busy === generation.pending.id}
                onClick={() => void confirmGeneration()}
              >
                {busy === generation.pending.id && (
                  <LoaderCircle className={styles.spin} size={15} />
                )}
                Generar borrador
              </button>
            </footer>
          </section>
        </div>
      )}
      {viewer && (
        <DocumentViewer
          open
          name={viewer.name}
          url={viewer.url}
          loading={viewer.loading}
          error={viewer.error}
          onClose={() => setViewer(null)}
          onDownload={() => void downloadDocument(viewer.pending, viewer.name)}
        />
      )}
    </div>
  );
}
