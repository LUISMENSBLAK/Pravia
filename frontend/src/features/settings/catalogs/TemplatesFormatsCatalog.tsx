import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Building2,
  ChevronRight,
  Download,
  FileStack,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Landmark,
  LoaderCircle,
  Plus,
  Power,
  Pencil,
  UploadCloud,
} from "lucide-react";
import { Button } from "../../../components/ui/Button";
import { Skeleton } from "../../../components/ui/Skeleton";
import { DocumentViewer } from "../../../components/documents/DocumentViewer";
import { downloadPrivateUrl } from "../../../components/documents/documentDownload";
import { useAuth } from "../../auth/AuthProvider";
import { settingsService } from "../settings.service";
import type {
  ArtifactType,
  CatalogArtifact,
  CatalogOwner,
  ExplorerPayload,
  OwnerType,
  SupportingCatalogs,
  CatalogImportPreview,
  FunctionalDestinationOption,
  FunctionalDestination,
  ArtifactDestination,
  ArtifactVersion,
  ProjectTemplateAssignment,
} from "./catalogs.types";
import { CatalogModal } from "./CatalogModal";
import styles from "./Catalogs.module.css";
import { OperationalMappingEditor, operationalMappings } from './OperationalMappingEditor';

type Selection = {
  ownerType: OwnerType;
  owner: CatalogOwner;
  kind?: ArtifactType;
  folderId?: string | null;
};
type ModalState =
  "institution" | "folder" | "quick" | "import" | { renameFolder: true } | { organize: CatalogArtifact } | { version: CatalogArtifact } | { destinations: CatalogArtifact } | null;
type Multiplicity =
  "EXPEDIENTE" | "COMPARECIENTE" | "INMUEBLE" | "CANTIDAD_FIJA";
type FileOverride = {
  act_ids?: string[];
  obligatoria?: boolean;
  multiplicidad?: Multiplicity;
  etapa_requerida_id?: string;
  momento_limite_etapa_id?: string;
  caracter_compareciente_id?: string;
  tipo_persona?: "" | "FISICA" | "MORAL";
  cantidad_fija?: number;
  fundamento_normativo?: string;
  version_normativa?: string;
  vigencia_desde?: string;
  actividad_vulnerable?: boolean;
  regimen_simplificado?: boolean;
  requiere_bc?: boolean;
  requiere_riesgo?: boolean;
  requiere_pep?: boolean;
  requiere_perfil?: boolean;
  requiere_alto_riesgo?: boolean;
  destinos_funcionales?: FunctionalDestination[];
};
const ownerLabel = (owner: CatalogOwner) =>
  owner.numero_notaria
    ? `Notaría ${owner.numero_notaria} · ${owner.nombre}`
    : owner.nombre;

type QuoteEconomicMappingDraft = { table_index: number; detail_row_index: number; total_row_index: number; label_column: number; amount_column: number; base_column?: number };
const quoteVersionMappings = (value: unknown): Record<string, QuoteEconomicMappingDraft> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const quote = (value as Record<string, unknown>).quote_economic;
  if (!quote || typeof quote !== "object" || Array.isArray(quote)) return {};
  const versions = (quote as Record<string, unknown>).versions;
  return versions && typeof versions === "object" && !Array.isArray(versions) ? versions as Record<string, QuoteEconomicMappingDraft> : {};
};
const RepositorySkeleton = () => (
  <div
    className={styles.repositorySkeleton}
    role="status"
    aria-label="Cargando repositorio"
  >
    <div className={styles.ownerColumns}>
      {[0, 1].map((item) => (
        <Skeleton key={item} className={styles.ownerSkeleton} />
      ))}
    </div>
  </div>
);

export function TemplatesFormatsCatalog() {
  const { user } = useAuth();
  const canManage = Boolean(
    user?.permissions?.includes("configuracion.plantillas_formatos.manage"),
  );
  const [root, setRoot] = useState<{
    organization: CatalogOwner | null;
    institutions: CatalogOwner[];
  }>({ organization: null, institutions: [] });
  const [support, setSupport] = useState<SupportingCatalogs | null>(null);
  const [destinationCatalog, setDestinationCatalog] = useState<FunctionalDestinationOption[]>([]);
  const [projectAssignments, setProjectAssignments] = useState<ProjectTemplateAssignment[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [explorer, setExplorer] = useState<ExplorerPayload | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [institutionForm, setInstitutionForm] = useState({
    nombre: "",
    tipo: "BANCO",
  });
  const [folderName, setFolderName] = useState("");
  const [versionFile, setVersionFile] = useState<File | null>(null);
  const [quickFile, setQuickFile] = useState<File | null>(null);
  const [quickName, setQuickName] = useState("");
  const [quickDestination, setQuickDestination] = useState<FunctionalDestination | "">("");
  const [quickActId, setQuickActId] = useState("");
  const [quickReplaceProjectTemplate, setQuickReplaceProjectTemplate] = useState(false);
  const [quickDefault, setQuickDefault] = useState(true);
  const [quickActive, setQuickActive] = useState(true);
  const [manageName, setManageName] = useState("");
  const [manageFolderId, setManageFolderId] = useState("");
  const [destinationDraft, setDestinationDraft] = useState<ArtifactDestination[]>([]);
  const [quoteMappingVersionId, setQuoteMappingVersionId] = useState("");
  const [expedienteMappingVersionId, setExpedienteMappingVersionId] = useState("");
  const [importFiles, setImportFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<CatalogImportPreview | null>(null);
  const [viewer, setViewer] = useState<{ version: ArtifactVersion; url?: string; loading?: boolean; error?: string } | null>(null);
  const [overrides, setOverrides] = useState<Record<string, FileOverride>>({});
  const [bulk, setBulk] = useState({
    act_ids: [] as string[],
    obligatoria: false,
    multiplicidad: "EXPEDIENTE" as Multiplicity,
    etapa_requerida_id: "",
    momento_limite_etapa_id: "",
    caracter_compareciente_id: "",
    tipo_persona: "" as "" | "FISICA" | "MORAL",
    cantidad_fija: 1,
    fundamento_normativo: "",
    version_normativa: "",
    vigencia_desde: "",
    actividad_vulnerable: false,
    regimen_simplificado: false,
    requiere_bc: false,
    requiere_riesgo: false,
    requiere_pep: false,
    requiere_perfil: false,
    requiere_alto_riesgo: false,
    destinos_funcionales: [] as FunctionalDestination[],
  });

  const loadRoot = async () => {
    setLoading(true);
    setError("");
    try {
      const [data, supporting, destinations] = await Promise.all([
        settingsService.catalogArtifactRoot(),
        settingsService.catalogSupporting(),
        settingsService.functionalDestinations(),
      ]);
      setRoot(data);
      setSupport(supporting);
      setDestinationCatalog(destinations);
    } catch {
      setError("No pudimos cargar el repositorio privado.");
    } finally {
      setLoading(false);
    }
  };
  const loadExplorer = async (next = selection) => {
    if (!next?.kind) return;
    setLoading(true);
    setError("");
    try {
      const [nextExplorer, nextAssignments] = await Promise.all([
        settingsService.catalogExplorer(
          next.ownerType,
          next.owner.id,
          next.kind,
          next.folderId,
        ),
        next.kind === "PLANTILLA" && next.ownerType === "ORGANIZACION"
          ? settingsService.projectTemplateAssignments()
          : Promise.resolve([]),
      ]);
      setExplorer(nextExplorer);
      setProjectAssignments(nextAssignments);
    } catch {
      setError("No pudimos cargar esta carpeta.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void loadRoot();
  }, []);
  useEffect(() => {
    if (selection?.kind) void loadExplorer(selection);
    else setExplorer(null);
  }, [
    selection?.owner.id,
    selection?.ownerType,
    selection?.kind,
    selection?.folderId,
  ]);

  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError("");
    try {
      await action();
      setNotice(message);
      setModal(null);
      if (selection?.kind) await loadExplorer();
      else await loadRoot();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "No fue posible completar la operación.",
      );
    } finally {
      setBusy(false);
    }
  };
  const bootstrap = () =>
    void run(
      () => settingsService.bootstrapCatalogLibraryV4(),
      "Biblioteca estándar verificada e inicializada.",
    );
  const createInstitution = (event: FormEvent) => {
    event.preventDefault();
    void run(
      () => settingsService.createCatalogInstitution(institutionForm),
      "Institución agregada.",
    );
  };
  const createFolder = (event: FormEvent) => {
    event.preventDefault();
    if (!selection?.kind) return;
    void run(
      () =>
        settingsService.createCatalogFolder({
          propietario_tipo: selection.ownerType,
          tipo: selection.kind,
          organization_id: selection.ownerType === "ORGANIZACION" ? selection.owner.id : null,
          institucion_id:
            selection.ownerType === "INSTITUCION" ? selection.owner.id : null,
          parent_id: selection.folderId || null,
          nombre: folderName,
        }),
      "Carpeta creada.",
    );
  };
  const analyze = async () => {
    setBusy(true);
    setError("");
    try {
      setPreview(await settingsService.previewCatalogImport(importFiles));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "No pudimos analizar los archivos.",
      );
    } finally {
      setBusy(false);
    }
  };
  const createQuickArtifact = (event: FormEvent) => {
    event.preventDefault();
    if (!selection?.kind || !quickFile || !quickDestination) return;
    void run(
      () => settingsService.createCatalogArtifact({
        tipo: selection.kind,
        propietario_tipo: selection.ownerType,
        organization_id: selection.ownerType === "ORGANIZACION" ? selection.owner.id : null,
        institucion_id: selection.ownerType === "INSTITUCION" ? selection.owner.id : null,
        carpeta_id: selection.folderId || null,
        nombre: quickName.trim(),
        activo: quickActive,
        act_ids: quickDestination === "PROYECTO_MACHOTE" ? [quickActId] : [],
        replace_project_template: quickDestination === "PROYECTO_MACHOTE" && quickReplaceProjectTemplate,
        destinos_funcionales: [{ destino: quickDestination, activo: quickActive, predeterminado: quickDestination === "PROYECTO_MACHOTE" ? false : quickDefault }],
      }, quickFile),
      `${selection.kind === "PLANTILLA" ? "Plantilla" : "Formato"} creado en la carpeta actual.`,
    );
  };
  const renameCurrentFolder = (event: FormEvent) => {
    event.preventDefault();
    if (!explorer?.folder) return;
    void run(
      () => settingsService.updateCatalogFolder(explorer.folder!.id, { nombre: manageName.trim() }),
      "Carpeta renombrada; sus destinos funcionales permanecen intactos.",
    );
  };
  const organizeArtifact = (event: FormEvent) => {
    event.preventDefault();
    if (!modal || typeof modal === "string" || !("organize" in modal)) return;
    void run(
      () => settingsService.updateCatalogArtifact(modal.organize.id, { nombre: manageName.trim(), carpeta_id: manageFolderId || null }),
      "Archivo organizado sin cambiar sus conexiones funcionales.",
    );
  };
  const confirmImport = async () => {
    if (!selection?.kind || !preview) return;
    const makeRule = (override: FileOverride = {}) => ({
      obligatoria: override.obligatoria ?? bulk.obligatoria,
      multiplicidad: override.multiplicidad || bulk.multiplicidad,
      cantidad_fija:
        (override.multiplicidad || bulk.multiplicidad) === "CANTIDAD_FIJA"
          ? (override.cantidad_fija ?? bulk.cantidad_fija)
          : null,
      tipo_persona: override.tipo_persona || bulk.tipo_persona || null,
      caracter_compareciente_id:
        override.caracter_compareciente_id ||
        bulk.caracter_compareciente_id ||
        null,
      etapa_requerida_id:
        override.etapa_requerida_id || bulk.etapa_requerida_id || null,
      momento_limite_etapa_id:
        override.momento_limite_etapa_id ||
        bulk.momento_limite_etapa_id ||
        null,
    });
    const makeNormative = (override: FileOverride = {}) => ({
      fundamento_normativo:
        override.fundamento_normativo ?? bulk.fundamento_normativo,
      version_normativa: override.version_normativa ?? bulk.version_normativa,
      vigencia_desde: `${override.vigencia_desde ?? bulk.vigencia_desde}T00:00:00.000Z`,
      actividad_vulnerable:
        override.actividad_vulnerable ?? bulk.actividad_vulnerable,
      regimen_simplificado:
        override.regimen_simplificado ?? bulk.regimen_simplificado,
      requiere_bc: override.requiere_bc ?? bulk.requiere_bc,
      requiere_riesgo: override.requiere_riesgo ?? bulk.requiere_riesgo,
      requiere_pep: override.requiere_pep ?? bulk.requiere_pep,
      requiere_perfil: override.requiere_perfil ?? bulk.requiere_perfil,
      requiere_alto_riesgo:
        override.requiere_alto_riesgo ?? bulk.requiere_alto_riesgo,
    });
    const fileOverrides = Object.fromEntries(
      Object.entries(overrides).map(([filePath, override]) => [
        filePath,
        {
          act_ids: override.act_ids ?? bulk.act_ids,
          rules: [makeRule(override)],
          normative: makeNormative(override),
          destinos_funcionales: (override.destinos_funcionales ?? bulk.destinos_funcionales).map((destino, index) => ({ destino, activo: true, predeterminado: index === 0 })),
        },
      ]),
    );
    await run(
      () =>
        settingsService.confirmCatalogImport(
          {
            owner_type: selection.ownerType,
            owner_id: selection.owner.id,
            type: selection.kind,
            parent_id: selection.folderId || null,
            bulk: {
              act_ids: bulk.act_ids,
              rules: [makeRule()],
              normative: makeNormative(),
              destinos_funcionales: bulk.destinos_funcionales.map((destino, index) => ({ destino, activo: true, predeterminado: index === 0 })),
            },
            overrides: fileOverrides,
          },
          importFiles,
        ),
      `${preview.total_files} archivo(s) importados con trazabilidad y checksum.`,
    );
    setPreview(null);
    setImportFiles([]);
    setOverrides({});
  };
  const addVersion = (event: FormEvent) => {
    event.preventDefault();
    if (!versionFile || !modal || typeof modal === "string" || !("version" in modal)) return;
    void run(
      () =>
        settingsService.addCatalogArtifactVersion(
          modal.version.id,
          versionFile,
        ),
      "Nueva versión guardada sin sobrescribir el histórico.",
    );
  };
  const saveDestinations = (event: FormEvent) => {
    event.preventDefault();
    if (!modal || typeof modal === "string" || !("destinations" in modal)) return;
    void run(() => settingsService.assignFunctionalDestinations(modal.destinations.id, destinationDraft), "Conexiones funcionales actualizadas.");
  };
  const updateExpedienteMapping = (placeholders: Record<string, string> | null) => {
    if (!expedienteMappingVersionId) return;
    setDestinationDraft(current => current.map(item => {
      if (item.destino !== 'EXPEDIENTE_DOCUMENTO_GENERICO') return item;
      const original = item.mapeo_datos_json && typeof item.mapeo_datos_json === 'object' && !Array.isArray(item.mapeo_datos_json)
        ? item.mapeo_datos_json as Record<string, unknown> : {};
      const versions = { ...operationalMappings(original) };
      if (placeholders) versions[expedienteMappingVersionId] = { placeholders };
      else delete versions[expedienteMappingVersionId];
      const { operational_format: _previous, ...other } = original;
      return { ...item, mapeo_datos_json: Object.keys(versions).length ? { ...other, operational_format: { schema_version: 1, versions } }
        : Object.keys(other).length ? other : null };
    }));
  };
  const updateQuoteMapping = (value: QuoteEconomicMappingDraft | null) => {
    if (!quoteMappingVersionId) return;
    setDestinationDraft((current) => current.map((item) => {
      if (item.destino !== "COTIZACION_SERVICIOS") return item;
      const original = item.mapeo_datos_json && typeof item.mapeo_datos_json === "object" && !Array.isArray(item.mapeo_datos_json)
        ? item.mapeo_datos_json as Record<string, unknown> : {};
      const versions = { ...quoteVersionMappings(original) };
      if (value) versions[quoteMappingVersionId] = value;
      else delete versions[quoteMappingVersionId];
      const { quote_economic: _previous, ...otherMappings } = original;
      return { ...item, mapeo_datos_json: Object.keys(versions).length
        ? { ...otherMappings, quote_economic: { schema_version: 1, versions } }
        : Object.keys(otherMappings).length ? otherMappings : null };
    }));
  };
  const openVersion = async (version: ArtifactVersion) => {
    setViewer({ version, loading: true });
    try {
      const { url } = await settingsService.catalogArtifactVersionUrl(version.id);
      setViewer({ version, url });
    } catch {
      setViewer({ version, error: "No pudimos preparar la vista previa protegida." });
    }
  };
  const downloadVersion = async (version: ArtifactVersion) => {
    try {
      const { url } = await settingsService.catalogArtifactVersionUrl(version.id);
      await downloadPrivateUrl(url, version.nombre_original);
    } catch { setError("No pudimos descargar el archivo privado."); }
  };
  const toggleAct = (id: string) =>
    setBulk((current) => ({
      ...current,
      act_ids: current.act_ids.includes(id)
        ? current.act_ids.filter((item) => item !== id)
        : [...current.act_ids, id],
    }));
  const patchOverride = (filePath: string, patch: Partial<FileOverride>) =>
    setOverrides((current) => ({
      ...current,
      [filePath]: { ...(current[filePath] || {}), ...patch },
    }));
  const toggleOverrideAct = (filePath: string, actId: string) => {
    const selected = overrides[filePath]?.act_ids ?? bulk.act_ids;
    patchOverride(filePath, {
      act_ids: selected.includes(actId)
        ? selected.filter((item) => item !== actId)
        : [...selected, actId],
    });
  };
  const selectedActs = useMemo(() => new Set(bulk.act_ids), [bulk.act_ids]);

  return <>{renderCurrent()}{viewer && <DocumentViewer open name={viewer.version.nombre_original} mimeType={viewer.version.mime_type} url={viewer.url} loading={viewer.loading} error={viewer.error} onClose={() => setViewer(null)} onDownload={() => void downloadVersion(viewer.version)} />}</>;

  function renderCurrent() {
    if (!selection) return renderRoot();
    if (!selection.kind) return renderKinds();
    return renderExplorer();
  }

  function renderRoot() {
    return (
      <div className={styles.catalogPage}>
        <header className={styles.catalogHeader}>
          <div>
            <span>Repositorio maestro privado</span>
            <h2>Plantillas y formatos</h2>
            <p>
              Una biblioteca documental de la organización y los Formatos propios de
              Bancos o Fiduciarias.
            </p>
          </div>
          {canManage && (
            <div className={styles.headerActions}>
              <Button variant="secondary" onClick={bootstrap} disabled={busy}>
                {busy ? <LoaderCircle /> : <FileStack />}Inicializar biblioteca
                estándar
              </Button>
              <Button
                variant="secondary"
                onClick={() => setModal("institution")}
              >
                <Plus />
                Banco / Fiduciaria
              </Button>
            </div>
          )}
        </header>
        {notice && (
          <p className={styles.notice} role="status">
            {notice}
          </p>
        )}
        {error && (
          <div className={styles.error} role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => void loadRoot()}>
              Reintentar
            </button>
          </div>
        )}
        {loading ? (
          <RepositorySkeleton />
        ) : (
          <div className={styles.ownerColumns}>
            <section>
              <header>
                <Building2 />
                <div>
                  <h3>Organización</h3>
                  <p>Plantillas y Formatos</p>
                </div>
              </header>
              {root.organization ? (
                <div className={styles.ownerGrid}>
                  <button
                    type="button"
                    onClick={() =>
                      setSelection({
                        ownerType: "ORGANIZACION",
                        owner: root.organization!,
                        folderId: null,
                      })
                    }
                  >
                    <span>
                      <Building2 />
                    </span>
                    <div>
                      <strong>Organización</strong>
                      <small>{ownerLabel(root.organization)}</small>
                    </div>
                    <ChevronRight />
                  </button>
                </div>
              ) : (
                <div className={styles.sectionEmpty}>
                  <Building2 />
                  <strong>Organización no disponible</strong>
                  <p>
                    Revisa la organización activa antes de administrar la biblioteca.
                  </p>
                </div>
              )}
            </section>
            <section>
              <header>
                <Landmark />
                <div>
                  <h3>Bancos / Fiduciarias</h3>
                  <p>Únicamente Formatos</p>
                </div>
              </header>
              <div className={styles.ownerGrid}>
                {root.institutions.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      setSelection({
                        ownerType: "INSTITUCION",
                        owner: item,
                        folderId: null,
                      })
                    }
                  >
                    <span>
                      <Landmark />
                    </span>
                    <div>
                      <strong>{item.nombre}</strong>
                      <small>
                        {item.tipo === "FIDUCIARIA"
                          ? "Fiduciaria"
                          : item.tipo === "BANCO"
                            ? "Banco"
                            : "Institución"}
                      </small>
                    </div>
                    <ChevronRight />
                  </button>
                ))}
              </div>
              {!root.institutions.length && (
                <div className={styles.sectionEmpty}>
                  <Landmark />
                  <strong>Sin instituciones</strong>
                  <p>No se inventan formatos bancarios.</p>
                </div>
              )}
            </section>
          </div>
        )}
        {modal === "institution" && (
          <CatalogModal
            title="Nuevo banco o fiduciaria"
            description="Reutiliza el catálogo institucional compartido con Actos y tiempos."
            onClose={() => setModal(null)}
          >
            <form className={styles.modalForm} onSubmit={createInstitution}>
              <label>
                Nombre
                <input
                  required
                  value={institutionForm.nombre}
                  onChange={(event) =>
                    setInstitutionForm({
                      ...institutionForm,
                      nombre: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                Tipo
                <select
                  value={institutionForm.tipo}
                  onChange={(event) =>
                    setInstitutionForm({
                      ...institutionForm,
                      tipo: event.target.value,
                    })
                  }
                >
                  <option value="BANCO">Banco</option>
                  <option value="FIDUCIARIA">Fiduciaria</option>
                  <option value="OTRA">Otra institución</option>
                </select>
              </label>
              <footer>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setModal(null)}
                >
                  Cancelar
                </Button>
                <Button type="submit">Guardar</Button>
              </footer>
            </form>
          </CatalogModal>
        )}
      </div>
    );
  }

  function renderKinds() {
    const title = ownerLabel(selection!.owner);
    return (
      <div className={styles.catalogPage}>
        <button
          className={styles.backButton}
          type="button"
          onClick={() => setSelection(null)}
        >
          <ArrowLeft />
          Plantillas y formatos
        </button>
        <header className={styles.catalogHeader}>
          <div>
            <span>
              {selection!.ownerType === "ORGANIZACION"
                ? "Organización"
                : "Banco / Fiduciaria"}
            </span>
            <h2>{title}</h2>
            <p>Selecciona el repositorio documental.</p>
          </div>
        </header>
        <section className={styles.kindGrid}>
          {selection!.ownerType === "ORGANIZACION" && (
            <button
              type="button"
              onClick={() => setSelection({ ...selection!, kind: "PLANTILLA" })}
            >
              <span>
                <FileStack />
              </span>
              <div>
                <small>MACHOTE JURÍDICO</small>
                <h3>Plantillas</h3>
                <p>Proyectos y machotes propios de la organización.</p>
              </div>
              <ChevronRight />
            </button>
          )}
          <button
            type="button"
            onClick={() => setSelection({ ...selection!, kind: "FORMATO" })}
          >
            <span>
              <FileText />
            </span>
            <div>
              <small>DOCUMENTO PARA LLENADO</small>
              <h3>Formatos</h3>
              <p>Formatos administrativos, PLD/UIF o institucionales.</p>
            </div>
            <ChevronRight />
          </button>
        </section>
        {selection!.ownerType === "INSTITUCION" && (
          <div className={styles.definitionNote}>
            <Landmark />
            <div>
              <strong>Las instituciones sólo contienen Formatos</strong>
              <p>Las Plantillas pertenecen a la organización activa.</p>
            </div>
          </div>
        )}
      </div>
    );
  }

  function renderExplorer() {
    const current = selection!;
    const title = ownerLabel(current.owner);
    return (
      <div className={styles.catalogPage}>
        <nav className={styles.breadcrumb} aria-label="Ruta de carpetas">
          <button type="button" onClick={() => setSelection(null)}>
            Plantillas y formatos
          </button>
          <ChevronRight />
          <button
            type="button"
            onClick={() =>
              setSelection({ ...current, kind: undefined, folderId: null })
            }
          >
            {current.ownerType === "ORGANIZACION" ? "Organización" : title}
          </button>
          <ChevronRight />
          <button
            type="button"
            onClick={() => setSelection({ ...current, folderId: null })}
          >
            {current.kind === "PLANTILLA" ? "Plantillas" : "Formatos"}
          </button>
          {explorer?.breadcrumbs.map((item) => (
            <span key={item.id}>
              <ChevronRight />
              <button
                type="button"
                aria-current={current.folderId === item.id ? "page" : undefined}
                onClick={() => setSelection({ ...current, folderId: item.id })}
              >
                {item.name}
              </button>
            </span>
          ))}
        </nav>
        <header className={styles.catalogHeader}>
          <div>
            <span>{current.kind}</span>
            <h2>
              {explorer?.folder?.nombre ||
                (current.kind === "PLANTILLA" ? "Plantillas" : "Formatos")}
            </h2>
            <p>
              Los archivos maestros permanecen versionados; EXP-006 consume
              referencias y snapshots, no copias editables.
            </p>
          </div>
          {canManage && (
            <div className={styles.headerActions}>
              <Button
                variant="secondary"
                onClick={() => {
                  setQuickFile(null);
                  setQuickName("");
                  setQuickDestination("");
                  setQuickActId("");
                  setQuickReplaceProjectTemplate(false);
                  setQuickDefault(true);
                  setQuickActive(true);
                  setError("");
                  setModal("quick");
                }}
              >
                <Plus />
                {current.kind === "PLANTILLA"
                  ? "Agregar machote"
                  : "Nuevo formato"}
              </Button>
              <Button variant="secondary" onClick={() => setModal("folder")}>
                <FolderPlus />
                Nueva carpeta
              </Button>
              {explorer?.folder && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setManageName(explorer.folder!.nombre);
                    setModal({ renameFolder: true });
                  }}
                >
                  <Pencil />
                  Renombrar carpeta
                </Button>
              )}
              <Button
                onClick={() => {
                  setError("");
                  setPreview(null);
                  setImportFiles([]);
                  setModal("import");
                }}
              >
                <UploadCloud />
                Importar archivos / ZIP
              </Button>
            </div>
          )}
        </header>
        {notice && (
          <p className={styles.notice} role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        {loading ? (
          <RepositorySkeleton />
        ) : (
          <section className={styles.explorerGrid}>
            {explorer?.folders.map((folder) => (
              <button
                className={styles.folderCard}
                key={folder.id}
                type="button"
                onClick={() =>
                  setSelection({ ...current, folderId: folder.id })
                }
              >
                <Folder />
                <div>
                  <strong>{folder.nombre}</strong>
                  <small>Carpeta</small>
                </div>
                <ChevronRight />
              </button>
            ))}
            {explorer?.artifacts.map((artifact) => (
              <ArtifactCard key={artifact.id} artifact={artifact} />
            ))}
            {!explorer?.folders.length && !explorer?.artifacts.length && (
              <div className={styles.sectionEmpty}>
                <Folder />
                <strong>Carpeta vacía</strong>
                <p>
                  Importa archivos o conserva esta carpeta para una organización
                  futura.
                </p>
              </div>
            )}
          </section>
        )}
        {renderModals(current)}
      </div>
    );
  }

  function ArtifactCard({ artifact }: { artifact: CatalogArtifact }) {
    const projectAssignment = projectAssignments.find((item) => item.artefacto_id === artifact.id);
    return (
      <article className={styles.artifactCard}>
        <header>
          <span>
            {artifact.tipo === "PLANTILLA" ? <FileStack /> : <FileText />}
          </span>
          <div>
            <small>{artifact.codigo_biblioteca || "ARCHIVO PROPIO"}</small>
            <h3>{artifact.nombre}</h3>
            <p>{artifact.descripcion || "Sin descripción"}</p>
          </div>
          <em>{artifact.activo ? "Activo" : "Inactivo"}</em>
        </header>
        <div className={styles.artifactMeta}>
          <span>{artifact.actos.length} acto(s)</span>
          <span>
            {artifact.reglas.filter((rule) => rule.activa !== false).length}{" "}
            regla(s)
          </span>
          <span>
            {artifact.revisionesNormativas?.length || 0} revisión normativa
          </span>
          {artifact.destinosFuncionales?.map((item) => <span key={item.destino}>{destinationCatalog.find((option) => option.value === item.destino)?.label || item.destino}{item.predeterminado ? " · principal" : ""}</span>)}
          {projectAssignment && <span>Machote de {projectAssignment.tipoActo.nombre} · v{projectAssignment.version.version}</span>}
        </div>
        <div className={styles.versionList}>
          {artifact.versiones.map((version) => (
            <div key={version.id}>
              <span>
                <strong>v{version.version}</strong>
                <small>{version.nombre_original}</small>
              </span>
              <button
                type="button"
                aria-label={`Visualizar ${version.nombre_original}`}
                onClick={() => void openVersion(version)}
              >
                <Download />
              </button>
            </div>
          ))}
        </div>
        {canManage && (
          <footer>
            <button
              type="button"
              onClick={() => setModal({ version: artifact })}
            >
              <UploadCloud />
              Nueva versión
            </button>
            <button
              type="button"
              onClick={() => {
                setManageName(artifact.nombre);
                setManageFolderId(artifact.carpeta_id || "");
                setModal({ organize: artifact });
              }}
            >
              <FolderInput />
              Organizar
            </button>
            <button type="button" onClick={() => { setDestinationDraft(artifact.destinosFuncionales || []); setQuoteMappingVersionId(artifact.versiones[0]?.id || ""); setExpedienteMappingVersionId(artifact.versiones[0]?.id || ""); setModal({ destinations: artifact }); }}>
              Conectar a módulos
            </button>
            {projectAssignment && <button type="button" onClick={() => {
              if (!window.confirm(`¿Retirar este machote maestro de ${projectAssignment.tipoActo.nombre}? El archivo y su historial se conservarán.`)) return;
              void run(
                () => settingsService.removeProjectTemplateAssignment(projectAssignment.tipo_acto_id),
                "Asignación retirada; el archivo y su historial permanecen intactos.",
              );
            }}>
              Retirar asignación
            </button>}
            <button
              type="button"
              onClick={() => void run(
                () => settingsService.updateCatalogArtifact(artifact.id, { activo: !artifact.activo }),
                artifact.activo ? "Archivo desactivado; su histórico permanece intacto." : "Archivo activado.",
              )}
            >
              <Power />
              {artifact.activo ? "Desactivar" : "Activar"}
            </button>
          </footer>
        )}
      </article>
    );
  }

  function renderModals(current: Selection) {
    if (modal === "folder")
      return (
        <CatalogModal
          title="Nueva carpeta"
          description="La jerarquía y sus breadcrumbs se conservarán."
          onClose={() => setModal(null)}
        >
          <form className={styles.modalForm} onSubmit={createFolder}>
            <label>
              Nombre
              <input
                required
                value={folderName}
                onChange={(event) => setFolderName(event.target.value)}
              />
            </label>
            <footer>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setModal(null)}
              >
                Cancelar
              </Button>
              <Button type="submit">Crear carpeta</Button>
            </footer>
          </form>
        </CatalogModal>
      );
    if (modal === "quick")
      return (
        <CatalogModal
          title={current.kind === "PLANTILLA" ? "Agregar machote" : "Nuevo formato"}
          description="Carga el archivo en la carpeta actual y conecta su punto de uso mediante un destino controlado."
          onClose={() => setModal(null)}
        >
          <form className={styles.modalForm} onSubmit={createQuickArtifact}>
            <label>Nombre<input required value={quickName} onChange={(event) => setQuickName(event.target.value)} /></label>
            <label className={styles.fileField}>Archivo<input required type="file" accept=".docx,.pdf,.xlsx,.xls,.odt,.txt,.rtf" onChange={(event) => setQuickFile(event.target.files?.[0] || null)} /><span><UploadCloud />{quickFile?.name || "Seleccionar archivo"}</span></label>
            <label>Destino funcional<select required value={quickDestination} onChange={(event) => { const destination = event.target.value as FunctionalDestination; setQuickDestination(destination); if (destination !== "PROYECTO_MACHOTE") { setQuickActId(""); setQuickReplaceProjectTemplate(false); } }}><option value="">Selecciona un punto de uso</option>{destinationCatalog.filter((item) => item.artifactTypes.includes(current.kind!)).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            {quickDestination === "PROYECTO_MACHOTE" && <>
              <label>Acto<select required aria-label="Acto para el machote" value={quickActId} onChange={(event) => setQuickActId(event.target.value)}><option value="">Selecciona el Acto exacto</option>{support?.acts.map((act) => <option key={act.id} value={act.id}>{act.nombre}</option>)}</select></label>
              <p className={styles.definitionNote}>La asignación se guardará por la identidad exacta de esta organización y este Acto; el nombre del archivo no participa en la resolución.</p>
              <label><input type="checkbox" checked={quickReplaceProjectTemplate} onChange={(event) => setQuickReplaceProjectTemplate(event.target.checked)} />Reemplazar el machote maestro actual de este Acto, si existe</label>
            </>}
            <label><input type="checkbox" checked={quickActive} onChange={(event) => setQuickActive(event.target.checked)} />Activo</label>
            {quickDestination !== "PROYECTO_MACHOTE" && <label><input type="checkbox" checked={quickDefault} onChange={(event) => setQuickDefault(event.target.checked)} />Predeterminado para este destino</label>}
            {error && <p className={styles.error} role="alert">{error}</p>}
            <footer><Button type="button" variant="secondary" onClick={() => setModal(null)}>Cancelar</Button><Button type="submit" disabled={busy || !quickFile || !quickName.trim() || !quickDestination || (quickDestination === "PROYECTO_MACHOTE" && !quickActId)}>{busy ? "Guardando…" : "Guardar"}</Button></footer>
          </form>
        </CatalogModal>
      );
    if (modal && typeof modal !== "string" && "renameFolder" in modal)
      return (
        <CatalogModal
          title="Renombrar carpeta"
          description="El nombre organiza la biblioteca; no modifica destinos ni reglas funcionales."
          onClose={() => setModal(null)}
        >
          <form className={styles.modalForm} onSubmit={renameCurrentFolder}>
            <label>Nombre<input required value={manageName} onChange={(event) => setManageName(event.target.value)} /></label>
            <footer><Button type="button" variant="secondary" onClick={() => setModal(null)}>Cancelar</Button><Button type="submit" disabled={busy || !manageName.trim()}>Guardar</Button></footer>
          </form>
        </CatalogModal>
      );
    if (modal && typeof modal !== "string" && "organize" in modal)
      return (
        <CatalogModal
          title={`Organizar · ${modal.organize.nombre}`}
          description="Mover o renombrar no altera los destinos funcionales ni la versión vigente."
          onClose={() => setModal(null)}
        >
          <form className={styles.modalForm} onSubmit={organizeArtifact}>
            <label>Nombre<input required value={manageName} onChange={(event) => setManageName(event.target.value)} /></label>
            <label>Carpeta<select value={manageFolderId} onChange={(event) => setManageFolderId(event.target.value)}><option value="">Raíz de {current.kind === "PLANTILLA" ? "Plantillas" : "Formatos"}</option>{(explorer?.all_folders || []).map((folder) => <option key={folder.id} value={folder.id}>{folder.nombre}</option>)}</select></label>
            <footer><Button type="button" variant="secondary" onClick={() => setModal(null)}>Cancelar</Button><Button type="submit" disabled={busy || !manageName.trim()}>Guardar organización</Button></footer>
          </form>
        </CatalogModal>
      );
    if (modal === "import")
      return (
        <CatalogModal
          title="Importar archivos o ZIP"
          description="Analiza primero. Nada se almacena definitivamente hasta confirmar."
          onClose={() => setModal(null)}
        >
          <div className={styles.modalForm}>
            <label className={styles.fileField}>
              Archivos o ZIP
              <input
                multiple
                type="file"
                accept=".zip,.docx,.pdf,.xlsx,.xls,.odt,.txt,.rtf"
                onChange={(event) => {
                  setImportFiles(Array.from(event.target.files || []));
                  setPreview(null);
                }}
              />
              <span>
                <UploadCloud />
                {importFiles.length
                  ? `${importFiles.length} selección(es)`
                  : "Seleccionar archivos"}
              </span>
            </label>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            {!preview ? (
              <Button
                type="button"
                disabled={!importFiles.length || busy}
                onClick={() => void analyze()}
              >
                {busy && <LoaderCircle />}Analizar
              </Button>
            ) : (
              <ImportPreview />
            )}
          </div>
        </CatalogModal>
      );
    if (modal && typeof modal !== "string" && "destinations" in modal)
      return (
        <CatalogModal title={`Destinos funcionales · ${modal.destinations.nombre}`} description="Las carpetas organizan; estas conexiones determinan dónde se usa el archivo." onClose={() => setModal(null)}>
          <form className={styles.modalForm} onSubmit={saveDestinations}>
            <fieldset className={styles.choiceList}>
              <legend>Puntos de uso</legend>
              {destinationCatalog.filter((item) => item.artifactTypes.includes(modal.destinations.tipo)).map((option) => {
                const currentDestination = destinationDraft.find((item) => item.destino === option.value);
                return <div key={option.value}>
                  <label><input type="checkbox" checked={Boolean(currentDestination)} onChange={(event) => setDestinationDraft((current) => event.target.checked ? [...current, { destino: option.value, activo: true, predeterminado: current.length === 0 }] : current.filter((item) => item.destino !== option.value))} />{option.label}</label>
                  {currentDestination && <label><input type="checkbox" checked={currentDestination.predeterminado} onChange={(event) => setDestinationDraft((current) => current.map((item) => item.destino === option.value ? { ...item, predeterminado: event.target.checked } : item))} />Predeterminado para este destino</label>}
                </div>;
              })}
            </fieldset>
            {destinationDraft.some(item => item.destino === 'EXPEDIENTE_DOCUMENTO_GENERICO') && <fieldset className={styles.choiceList}>
              <legend>Mapeo para el expediente</legend>
              <label>Versión del documento de expediente<select value={expedienteMappingVersionId} onChange={event => setExpedienteMappingVersionId(event.target.value)}>
                {modal.destinations.versiones.map(version => <option key={version.id} value={version.id}>Versión {version.version} · {version.nombre_original}</option>)}
              </select></label>
              {expedienteMappingVersionId && <OperationalMappingEditor key={expedienteMappingVersionId}
                stored={operationalMappings(destinationDraft.find(item => item.destino === 'EXPEDIENTE_DOCUMENTO_GENERICO')?.mapeo_datos_json)[expedienteMappingVersionId]}
                apply={updateExpedienteMapping} />}
            </fieldset>}
            {destinationDraft.some((item) => item.destino === "COTIZACION_SERVICIOS") && <fieldset className={styles.choiceList}>
              <legend>Tabla económica de Cotización</legend>
              <p>El mapeo se guarda por versión del Word. Indica la tabla, la fila modelo de partidas, la fila del total y sus columnas; todos los números comienzan en 1. Si el ADM-001 histórico funciona, puedes conservar su detección automática.</p>
              <label>Versión del formato<select value={quoteMappingVersionId} onChange={(event) => setQuoteMappingVersionId(event.target.value)}>{modal.destinations.versiones.map((version) => <option key={version.id} value={version.id}>Versión {version.version} · {version.nombre_original}</option>)}</select></label>
              {(() => {
                const current = destinationDraft.find((item) => item.destino === "COTIZACION_SERVICIOS");
                const mapping = quoteVersionMappings(current?.mapeo_datos_json)[quoteMappingVersionId];
                if (!mapping) return <Button type="button" variant="secondary" onClick={() => updateQuoteMapping({ table_index: 0, detail_row_index: 1, total_row_index: 2, label_column: 0, amount_column: 1 })}>Configurar correspondencia de esta versión</Button>;
                const numeric = ([field, label]: [keyof QuoteEconomicMappingDraft, string]) => <label key={field}>{label}<input type="number" min="1" step="1" required value={Number(mapping[field]) + 1} onChange={(event) => updateQuoteMapping({ ...mapping, [field]: Number(event.target.value) - 1 })} /></label>;
                return <>
                  {([['table_index', 'Tabla económica'], ['detail_row_index', 'Fila modelo de partidas'], ['total_row_index', 'Fila del total'], ['label_column', 'Columna del concepto'], ['amount_column', 'Columna del importe']] as Array<[keyof QuoteEconomicMappingDraft, string]>).map(numeric)}
                  <label>Columna de base u observación, si existe<input type="number" min="1" step="1" value={mapping.base_column === undefined ? '' : mapping.base_column + 1} onChange={(event) => { const next = { ...mapping }; if (!event.target.value) delete next.base_column; else next.base_column = Number(event.target.value) - 1; updateQuoteMapping(next); }} /></label>
                  <Button type="button" variant="secondary" onClick={() => updateQuoteMapping(null)}>Quitar mapeo de esta versión</Button>
                </>;
              })()}
            </fieldset>}
            <footer><Button type="button" variant="secondary" onClick={() => setModal(null)}>Cancelar</Button><Button type="submit" disabled={busy}>Guardar conexiones</Button></footer>
          </form>
        </CatalogModal>
      );
    if (modal && typeof modal !== "string" && "version" in modal)
      return (
        <CatalogModal
          title={`Nueva versión · ${modal.version.nombre}`}
          description="La versión anterior permanece disponible y no se sobrescribe."
          onClose={() => setModal(null)}
        >
          <form className={styles.modalForm} onSubmit={addVersion}>
            <label className={styles.fileField}>
              Archivo
              <input
                required
                type="file"
                onChange={(event) =>
                  setVersionFile(event.target.files?.[0] || null)
                }
              />
              <span>
                <UploadCloud />
                {versionFile?.name || "Seleccionar archivo"}
              </span>
            </label>
            <footer>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setModal(null)}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={!versionFile || busy}>
                Guardar nueva versión
              </Button>
            </footer>
          </form>
        </CatalogModal>
      );
    return null;

    function ImportPreview() {
      return (
        <>
          <div className={styles.importSummary}>
            <strong>{preview!.total_files} archivos</strong>
            <span>
              {Math.ceil(preview!.total_bytes / 1024)} KB · sin persistir
            </span>
          </div>
          <div className={styles.importTree}>
            {preview!.files.map((file) => (
              <article key={file.path}>
                <header className={styles.importFileHeader}>
                  <div>
                    <strong>{file.name}</strong>
                    <span>
                      {file.folders.join(" / ") ||
                        (current.kind === "PLANTILLA"
                          ? "Plantillas"
                          : "Formatos")}
                    </span>
                    <small>SHA-256 {file.checksum}</small>
                  </div>
                  <label>
                    <input
                      type="checkbox"
                      checked={
                        overrides[file.path]?.obligatoria ?? bulk.obligatoria
                      }
                      onChange={(event) =>
                        patchOverride(file.path, {
                          obligatoria: event.target.checked,
                        })
                      }
                    />
                    Obligatorio
                  </label>
                </header>
                <details className={styles.importException}>
                  <summary>
                    Excepción individual
                    {overrides[file.path] && <em>Configurada</em>}
                  </summary>
                  <div className={styles.importExceptionBody}>
                    <fieldset className={styles.choiceList}>
                      <legend>Actos de este archivo</legend>
                      {support?.acts.map((act) => (
                        <label key={act.id}>
                          <input
                            type="checkbox"
                            checked={(
                              overrides[file.path]?.act_ids ?? bulk.act_ids
                            ).includes(act.id)}
                            onChange={() =>
                              toggleOverrideAct(file.path, act.id)
                            }
                          />
                          <span>{act.nombre}</span>
                        </label>
                      ))}
                    </fieldset>
                    <div className={styles.formColumns}>
                      <label>
                        Multiplicidad
                        <select
                          value={
                            overrides[file.path]?.multiplicidad ??
                            bulk.multiplicidad
                          }
                          onChange={(event) =>
                            patchOverride(file.path, {
                              multiplicidad: event.target.value as Multiplicity,
                            })
                          }
                        >
                          <option value="EXPEDIENTE">Por expediente</option>
                          <option value="COMPARECIENTE">
                            Por compareciente
                          </option>
                          <option value="INMUEBLE">Por inmueble</option>
                          <option value="CANTIDAD_FIJA">
                            Cantidad definida
                          </option>
                        </select>
                      </label>
                      {(overrides[file.path]?.multiplicidad ??
                        bulk.multiplicidad) === "CANTIDAD_FIJA" && (
                        <label>
                          Cantidad
                          <input
                            type="number"
                            min={1}
                            value={
                              overrides[file.path]?.cantidad_fija ??
                              bulk.cantidad_fija
                            }
                            onChange={(event) =>
                              patchOverride(file.path, {
                                cantidad_fija: Math.max(
                                  1,
                                  Number(event.target.value) || 1,
                                ),
                              })
                            }
                          />
                        </label>
                      )}
                      <label>
                        Etapa requerida
                        <select
                          value={
                            overrides[file.path]?.etapa_requerida_id ??
                            bulk.etapa_requerida_id
                          }
                          onChange={(event) =>
                            patchOverride(file.path, {
                              etapa_requerida_id: event.target.value,
                            })
                          }
                        >
                          <option value="">Cualquier etapa</option>
                          {support?.stages.map((stage) => (
                            <option key={stage.id} value={stage.id}>
                              {stage.nombre}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Momento límite
                        <select
                          value={
                            overrides[file.path]?.momento_limite_etapa_id ??
                            bulk.momento_limite_etapa_id
                          }
                          onChange={(event) =>
                            patchOverride(file.path, {
                              momento_limite_etapa_id: event.target.value,
                            })
                          }
                        >
                          <option value="">Sin límite</option>
                          {support?.stages.map((stage) => (
                            <option key={stage.id} value={stage.id}>
                              {stage.nombre}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Tipo de persona
                        <select
                          value={
                            overrides[file.path]?.tipo_persona ??
                            bulk.tipo_persona
                          }
                          onChange={(event) =>
                            patchOverride(file.path, {
                              tipo_persona: event.target.value as
                                "" | "FISICA" | "MORAL",
                            })
                          }
                        >
                          <option value="">Cualquiera</option>
                          <option value="FISICA">Física</option>
                          <option value="MORAL">Moral</option>
                        </select>
                      </label>
                      <label>
                        Rol de compareciente
                        <select
                          value={
                            overrides[file.path]?.caracter_compareciente_id ??
                            bulk.caracter_compareciente_id
                          }
                          onChange={(event) =>
                            patchOverride(file.path, {
                              caracter_compareciente_id: event.target.value,
                            })
                          }
                        >
                          <option value="">Cualquier rol</option>
                          {support?.characters.map((role) => (
                            <option key={role.id} value={role.id}>
                              {role.nombre}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Versión normativa
                        <input
                          value={
                            overrides[file.path]?.version_normativa ??
                            bulk.version_normativa
                          }
                          onChange={(event) =>
                            patchOverride(file.path, {
                              version_normativa: event.target.value,
                            })
                          }
                        />
                      </label>
                      <label>
                        Vigencia desde
                        <input
                          type="date"
                          value={
                            overrides[file.path]?.vigencia_desde ??
                            bulk.vigencia_desde
                          }
                          onChange={(event) =>
                            patchOverride(file.path, {
                              vigencia_desde: event.target.value,
                            })
                          }
                        />
                      </label>
                    </div>
                    <fieldset className={styles.choiceList}>
                      <legend>Condiciones de este archivo</legend>
                      {(
                        [
                          ["actividad_vulnerable", "Actividad vulnerable"],
                          ["regimen_simplificado", "Régimen simplificado"],
                          ["requiere_bc", "Beneficiario controlador"],
                          ["requiere_riesgo", "Riesgo"],
                          ["requiere_pep", "PEP"],
                          ["requiere_perfil", "Perfil transaccional"],
                          ["requiere_alto_riesgo", "Alto riesgo"],
                        ] as const
                      ).map(([key, label]) => (
                        <label key={key}>
                          <input
                            type="checkbox"
                            checked={overrides[file.path]?.[key] ?? bulk[key]}
                            onChange={(event) =>
                              patchOverride(file.path, {
                                [key]: event.target.checked,
                              })
                            }
                          />
                          {label}
                        </label>
                      ))}
                    </fieldset>
                    <label>
                      Fundamento normativo de este archivo
                      <textarea
                        value={
                          overrides[file.path]?.fundamento_normativo ??
                          bulk.fundamento_normativo
                        }
                        onChange={(event) =>
                          patchOverride(file.path, {
                            fundamento_normativo: event.target.value,
                          })
                        }
                      />
                    </label>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        setOverrides((currentOverrides) => {
                          const next = { ...currentOverrides };
                          delete next[file.path];
                          return next;
                        })
                      }
                    >
                      Usar asignación masiva
                    </Button>
                  </div>
                </details>
              </article>
            ))}
          </div>
          <fieldset className={styles.choiceList}>
            <legend>Asignación masiva a actos</legend>
            {support?.acts.map((act) => (
              <label key={act.id}>
                <input
                  type="checkbox"
                  checked={selectedActs.has(act.id)}
                  onChange={() => toggleAct(act.id)}
                />
                <span>{act.nombre}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className={styles.choiceList}>
            <legend>Destinos funcionales</legend>
            {destinationCatalog.filter((item) => item.artifactTypes.includes(current.kind!)).map((option) => <label key={option.value}><input type="checkbox" checked={bulk.destinos_funcionales.includes(option.value)} onChange={(event) => setBulk((value) => ({ ...value, destinos_funcionales: event.target.checked ? [...value.destinos_funcionales, option.value] : value.destinos_funcionales.filter((item) => item !== option.value) }))} />{option.label}</label>)}
          </fieldset>
          <div className={styles.formColumns}>
            <label>
              Multiplicidad
              <select
                value={bulk.multiplicidad}
                onChange={(event) =>
                  setBulk({
                    ...bulk,
                    multiplicidad: event.target.value as Multiplicity,
                  })
                }
              >
                <option value="EXPEDIENTE">Una vez por expediente</option>
                <option value="COMPARECIENTE">Una vez por compareciente</option>
                <option value="INMUEBLE">Una vez por inmueble</option>
                <option value="CANTIDAD_FIJA">Cantidad definida</option>
              </select>
            </label>
            <label>
              Etapa requerida
              <select
                value={bulk.etapa_requerida_id}
                onChange={(event) =>
                  setBulk({ ...bulk, etapa_requerida_id: event.target.value })
                }
              >
                <option value="">Cualquier etapa</option>
                {support?.stages.map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stage.nombre}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Momento límite
              <select
                value={bulk.momento_limite_etapa_id}
                onChange={(event) =>
                  setBulk({
                    ...bulk,
                    momento_limite_etapa_id: event.target.value,
                  })
                }
              >
                <option value="">Sin límite configurado</option>
                {support?.stages.map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stage.nombre}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tipo de persona
              <select
                value={bulk.tipo_persona}
                onChange={(event) =>
                  setBulk({
                    ...bulk,
                    tipo_persona: event.target.value as "" | "FISICA" | "MORAL",
                  })
                }
              >
                <option value="">Cualquiera</option>
                <option value="FISICA">Física</option>
                <option value="MORAL">Moral</option>
              </select>
            </label>
            <label>
              Rol de compareciente
              <select
                value={bulk.caracter_compareciente_id}
                onChange={(event) =>
                  setBulk({
                    ...bulk,
                    caracter_compareciente_id: event.target.value,
                  })
                }
              >
                <option value="">Cualquier rol</option>
                {support?.characters.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.nombre}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Versión normativa
              <input
                required
                value={bulk.version_normativa}
                onChange={(event) =>
                  setBulk({ ...bulk, version_normativa: event.target.value })
                }
              />
            </label>
            <label>
              Vigencia desde
              <input
                required
                type="date"
                value={bulk.vigencia_desde}
                onChange={(event) =>
                  setBulk({ ...bulk, vigencia_desde: event.target.value })
                }
              />
            </label>
          </div>
          <fieldset className={styles.choiceList}>
            <legend>Condiciones jurídicas explícitas</legend>
            <label>
              <input
                type="checkbox"
                checked={bulk.actividad_vulnerable}
                onChange={(event) =>
                  setBulk({
                    ...bulk,
                    actividad_vulnerable: event.target.checked,
                  })
                }
              />
              Actividad vulnerable
            </label>
            <label>
              <input
                type="checkbox"
                checked={bulk.regimen_simplificado}
                onChange={(event) =>
                  setBulk({
                    ...bulk,
                    regimen_simplificado: event.target.checked,
                  })
                }
              />
              Régimen simplificado
            </label>
            <label>
              <input
                type="checkbox"
                checked={bulk.requiere_bc}
                onChange={(event) =>
                  setBulk({ ...bulk, requiere_bc: event.target.checked })
                }
              />
              Beneficiario controlador
            </label>
            <label>
              <input
                type="checkbox"
                checked={bulk.requiere_riesgo}
                onChange={(event) =>
                  setBulk({ ...bulk, requiere_riesgo: event.target.checked })
                }
              />
              Riesgo
            </label>
            <label>
              <input
                type="checkbox"
                checked={bulk.requiere_pep}
                onChange={(event) =>
                  setBulk({ ...bulk, requiere_pep: event.target.checked })
                }
              />
              PEP
            </label>
            <label>
              <input
                type="checkbox"
                checked={bulk.requiere_perfil}
                onChange={(event) =>
                  setBulk({ ...bulk, requiere_perfil: event.target.checked })
                }
              />
              Perfil transaccional
            </label>
            <label>
              <input
                type="checkbox"
                checked={bulk.requiere_alto_riesgo}
                onChange={(event) =>
                  setBulk({
                    ...bulk,
                    requiere_alto_riesgo: event.target.checked,
                  })
                }
              />
              Alto riesgo
            </label>
          </fieldset>
          <label>
            Fundamento normativo
            <textarea
              required
              value={bulk.fundamento_normativo}
              onChange={(event) =>
                setBulk({ ...bulk, fundamento_normativo: event.target.value })
              }
            />
          </label>
          <p className={styles.helper}>
            La aplicación jurídica usa reglas declarativas y hechos confirmados.
            El nombre del archivo no decide por sí solo.
          </p>
          <footer>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setPreview(null)}
            >
              Volver
            </Button>
            <Button
              type="button"
              disabled={
                busy || !bulk.fundamento_normativo || !bulk.version_normativa
              }
              onClick={() => void confirmImport()}
            >
              {busy && <LoaderCircle />}Confirmar importación
            </Button>
          </footer>
        </>
      );
    }
  }
}
