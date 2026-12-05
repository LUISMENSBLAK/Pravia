import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  LoaderCircle,
  Save,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCanonicalRefresh } from '../../services/api/useCanonicalRefresh';
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { PageContainer } from "../../components/layout/PageContainer";
import { useAuth } from "../auth/AuthProvider";
import { comparecientesService } from "./comparecientes.service";
import { categoryLabel, classificationKey } from './documentClassification';
import type {
  ComparecienteDetail,
  NewComparecienteDraft,
} from "./comparecientes.types";
import {
  ComparecienteDocuments,
  type WorkspaceDocument,
} from "./components/ComparecienteDocuments";
import { ComparecienteForm, historicalCompanyFields, type FieldEvidence } from "./components/ComparecienteForm";
import { SpousePanel } from "./components/SpousePanel";
import { PartyForms } from "./components/PartyForms";
import { PartyCompanies } from "./components/PartyCompanies";
import { ScreeningPanel } from "./components/ScreeningPanel";
import { OwnershipStructureEditor, type MoralStructureSuggestion } from "./components/OwnershipStructureEditor";
import styles from "./Comparecientes.module.css";
import {
  resolveExpedienteCreationContext,
  resolveExpedienteReturn,
} from "../cases/expedienteNavigation";

const initialDraft: NewComparecienteDraft = {
  tipo_persona: "FISICA",
  nombre: "",
  apellido_paterno: "",
  apellido_materno: "",
  razon_social: "",
  nombre_comercial: "",
  tipo_societario: "",
  rfc: "",
  curp: "",
  nacionalidad: "Mexicana",
  pais_nacimiento: "México",
  pep_estado: "PENDIENTE",
  telefono: "",
  correo: "",
  aliases: "",
  dom_particular_pais: "México",
  dom_fiscal_pais: "México",
  tipo_identificacion: "INE",
  pais_emisor: "México",
  observaciones: "",
};
const dateValue = (value?: unknown) =>
  value ? new Date(String(value)).toISOString().slice(0, 10) : "";
const text = (value: unknown) =>
  value === null || value === undefined ? "" : String(value);

function detailToDraft(item: ComparecienteDetail): NewComparecienteDraft {
  const profile =
    (item.tipo_persona === "FISICA" ? item.personaFisica : item.personaMoral) ||
    {};
  const particular =
    item.domicilios.find((entry: any) => entry.tipo === "PARTICULAR") || {};
  const fiscal =
    item.domicilios.find((entry: any) => entry.tipo === "FISCAL") || {};
  const social =
    item.domicilios.find((entry: any) => entry.tipo === "SOCIAL") || {};
  const identification =
    item.identificaciones.find((entry: any) => entry.principal) ||
    item.identificaciones[0] ||
    {};
  const phone =
    item.contactos.find((entry: any) => entry.tipo === "TELEFONO")?.valor || "";
  const email =
    item.contactos.find((entry: any) => entry.tipo === "CORREO")?.valor || "";
  const address = (prefix: string, value: any) => ({
    [`${prefix}_calle`]: text(value.calle),
    [`${prefix}_exterior`]: text(value.exterior),
    [`${prefix}_interior`]: text(value.interior),
    [`${prefix}_colonia`]: text(value.colonia),
    [`${prefix}_codigo_postal`]: text(value.codigo_postal),
    [`${prefix}_municipio`]: text(value.municipio),
    [`${prefix}_localidad`]: text(value.localidad),
    [`${prefix}_estado`]: text(value.estado),
    [`${prefix}_pais`]: text(value.pais || "México"),
  });
  return {
    ...initialDraft,
    tipo_persona: item.tipo_persona,
    nombre: text(profile.nombre),
    apellido_paterno: text(profile.apellido_paterno),
    apellido_materno: text(profile.apellido_materno),
    razon_social: text(profile.razon_social),
    nombre_comercial: text(profile.nombre_comercial),
    tipo_societario: text(profile.tipo_societario),
    admision_extranjeros: text(profile.admision_extranjeros),
    rfc: text(profile.rfc),
    curp: text(profile.curp),
    sexo: text(profile.sexo),
    fecha_nacimiento: dateValue(profile.fecha_nacimiento),
    lugar_nacimiento: text(profile.lugar_nacimiento),
    pais_nacimiento: text(profile.pais_nacimiento || "México"),
    nacionalidad: text(profile.nacionalidad || "Mexicana"),
    estado_civil: text(profile.estado_civil),
    regimen_matrimonial: text(profile.regimen_matrimonial),
    escolaridad: text(profile.escolaridad),
    ocupacion: text(profile.ocupacion),
    actividad_economica: text(profile.actividad_economica),
    giro: text(profile.giro),
    pep_estado: text(profile.pep_estado || "PENDIENTE"),
    relacion_pep: text(profile.relacion_pep),
    duracion: text(profile.duracion),
    fecha_constitucion: dateValue(profile.fecha_constitucion),
    folio_mercantil: text(profile.folio_mercantil),
    fecha_inscripcion_mercantil: dateValue(profile.fecha_inscripcion_mercantil),
    estatus_societario: text(profile.estatus_societario),
    objeto_social_resumido: text(profile.objeto_social_resumido),
    aliases:
      (item as any).aliases?.map((entry: any) => entry.alias).join(", ") || "",
    telefono: phone,
    correo: email,
    ...address("dom_particular", particular),
    ...address("dom_fiscal", fiscal),
    ...address("dom_social", social),
    tipo_identificacion: text(identification.tipo_identificacion || "INE"),
    folio_identificacion: text(identification.numero),
    autoridad_emisora: text(identification.autoridad_emisora),
    pais_emisor: text(identification.pais_emisor || "México"),
    fecha_expedicion_identificacion: dateValue(identification.fecha_expedicion),
    fecha_vencimiento_identificacion: dateValue(
      identification.fecha_vencimiento,
    ),
    observaciones: text(item.observaciones),
  };
}

const addressPayload = (draft: NewComparecienteDraft, prefix: string) => ({
  calle: draft[`${prefix}_calle`],
  exterior: draft[`${prefix}_exterior`],
  interior: draft[`${prefix}_interior`],
  colonia: draft[`${prefix}_colonia`],
  codigo_postal: draft[`${prefix}_codigo_postal`],
  municipio: draft[`${prefix}_municipio`],
  localidad: draft[`${prefix}_localidad`],
  estado: draft[`${prefix}_estado`],
  pais: draft[`${prefix}_pais`] || "México",
});
const updatePayload = (draft: NewComparecienteDraft) => ({
  ...draft,
  aliases: (draft.aliases || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
  ...(draft.tipo_persona === "FISICA"
    ? { domicilio_particular: addressPayload(draft, "dom_particular") }
    : { domicilio_social: addressPayload(draft, "dom_social") }),
  domicilio_fiscal: addressPayload(draft, "dom_fiscal"),
  ...(draft.tipo_persona === "FISICA" ? { identificacion: {
    tipo_identificacion: draft.tipo_identificacion,
    numero: draft.folio_identificacion,
    autoridad_emisora: draft.autoridad_emisora,
    pais_emisor: draft.pais_emisor,
    fecha_expedicion: draft.fecha_expedicion_identificacion,
    fecha_vencimiento: draft.fecha_vencimiento_identificacion,
  } } : {}),
});
const safeContextId = /^[A-Za-z0-9_-]{1,128}$/;
const ownershipReturnContext = (search: string) => {
  const params = new URLSearchParams(search);
  const ownerId = params.get("fromOwnership");
  const nodeId = params.get("ownershipNode");
  return ownerId &&
    nodeId &&
    safeContextId.test(ownerId) &&
    safeContextId.test(nodeId)
    ? {
        ownerId,
        nodeId,
        returnPath: `/comparecientes/${encodeURIComponent(ownerId)}#ownership`,
      }
    : null;
};
const quoteReturnContext = (search: string) => {
  const quoteId = new URLSearchParams(search).get("fromQuote");
  return quoteId && safeContextId.test(quoteId)
    ? { returnPath: `/cotizaciones/${encodeURIComponent(quoteId)}` }
    : null;
};

export function ComparecienteWorkspace() {
  const { id = "" } = useParams();
  const createMode = id === "nuevo";
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const resumeKey = createMode && user?.id && user.organization?.id
    ? `pravia:alta:${user.organization.id}:${user.id}:${location.search}` : "";
  const creationContext = useMemo(
    () =>
      createMode ? resolveExpedienteCreationContext(location.search) : null,
    [createMode, location.search],
  );
  const ownershipContext = useMemo(
    () => (createMode ? ownershipReturnContext(location.search) : null),
    [createMode, location.search],
  );
  const quoteContext = useMemo(
    () => (createMode ? quoteReturnContext(location.search) : null),
    [createMode, location.search],
  );
  const safeReturn = useMemo(
    () =>
      createMode
        ? ownershipContext?.returnPath ||
          quoteContext?.returnPath ||
          resolveExpedienteReturn(location.search)
        : resolveExpedienteReturn(location.search),
    [createMode, location.search, ownershipContext, quoteContext],
  );
  const [item, setItem] = useState<ComparecienteDetail | null>(null);
  const [draft, setDraft] = useState<NewComparecienteDraft>(initialDraft);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    createMode ? "ready" : "loading",
  );
  const [sessionId, setSessionId] = useState("");
  const [handoff,setHandoff]=useState<{partyId:string;userId:string;orgId:string;suggestion:MoralStructureSuggestion}|null>(null);
  const [suggestions, setSuggestions] = useState<{ owner: string; categories: Record<string,string> }>({ owner: '', categories: {} });
  const [temporaryDocuments, setTemporaryDocuments] = useState<
    WorkspaceDocument[]
  >([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [sources, setSources] = useState<Record<string, FieldEvidence>>({});
  const [previewSource, setPreviewSource] = useState<{ documentId: string; page?: number }>();
  const [ineIdentifiers, setIneIdentifiers] = useState<{
    cic?: string;
    ocr?: string;
  }>({});
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(dirty);
  const manuallyEditedFields = useRef(new Set<string>());
  dirtyRef.current = dirty;
  const [extractionState, setExtractionState] = useState("");
  const [extractionReview, setExtractionReview] = useState<{
    filled: string[];
    missing: string[];
    errors: string[];
    unavailable: boolean;
    alerts: string[];
    curpDocuments: Array<{ document_id: string; status: string; fields: Record<string, { literal: string; normalized: string; page: number } | null>; warnings: string[] }>;
    csfDocuments: Array<{ document_id: string; sha256: string; source: string; status: string;
      regimenes_fiscales: Array<{ clave: string; descripcion: string }> }>;
    structure?: Record<string, any> | null;
  } | null>(null);
  const [extractionConflicts, setExtractionConflicts] = useState<
    Array<{ field: string; current: string; proposed: string }>
  >([]);
  const canWrite = createMode
    ? Boolean(user?.permissions?.includes("comparecientes.write"))
    : Boolean(item?.capabilities.canEdit);
  const canUpload = createMode
    ? canWrite && Boolean(user?.permissions?.includes("documentos.write"))
    : Boolean(item?.capabilities.canUploadDocuments);
  const canDelete = createMode
    ? canWrite && Boolean(user?.permissions?.includes("documentos.unlink"))
    : Boolean(item?.capabilities.canDeleteDocuments);
  const canExtract = createMode
    ? canWrite &&
      Boolean(user?.permissions?.includes("documentos.read")) &&
      Boolean(user?.permissions?.includes("ia.execute"))
    : Boolean(item?.capabilities.canExtractWithAI);
  const canReadScreening = Boolean(
    user?.permissions?.includes("comparecientes.read") &&
    user?.permissions?.includes("compliance.read") &&
    user?.permissions?.includes("compliance.sensitive.read"),
  );
  const canRerunScreening =
    canReadScreening &&
    Boolean(
      user?.permissions?.includes("comparecientes.write") &&
      user?.permissions?.includes("compliance.write"),
    );
  const canResolveScreening = Boolean(
    user?.permissions?.includes("compliance.review") &&
    user?.permissions?.includes("compliance.sensitive.read"),
  );
  const canReportScreening =
    canReadScreening &&
    Boolean(user?.permissions?.includes("documentos.write"));
  const documents = useMemo<WorkspaceDocument[]>(
    () =>
      createMode
        ? temporaryDocuments
        : (item?.documentos || []).map((link: any) => ({
            id: link.documento.id,
            name: link.documento.nombre_original,
            mimeType: link.documento.mime_type,
            size: link.documento.size_bytes,
            category: classificationKey(link),
            automatic: link.clasificacion_automatica === true,
            suggestedCategory: suggestions.owner === id ? suggestions.categories[link.documento.id] : undefined,
            vigencia: link.vigencia || "VIGENTE",
          })),
    [createMode, temporaryDocuments, item, suggestions, id],
  );
  const canReadSources = createMode
    ? Boolean(user?.permissions?.includes("documentos.read"))
    : Boolean(item?.capabilities.canReadDocuments);
  const displaySources = useMemo(() => {
    const result: Record<string, FieldEvidence> = {};
    const byId = new Map(documents.map(document => [document.id, document]));
    const comparable = (value: string) => value.trim().normalize('NFC').replace(/\s+/g, ' ').toLocaleUpperCase('es-MX');
    if (canReadSources) {
      for (const entry of item?.datosFuente || []) {
        const { campo, estado, documento_id, pagina, confianza, fragmento_fuente, valor_confirmado } = entry;
        const document = byId.get(documento_id);
        if (result[campo] || estado !== 'CONFIRMADO' || !document || !draft[campo] ||
          typeof valor_confirmado !== 'string' || comparable(draft[campo]) !== comparable(valor_confirmado)) continue;
        const fiscalSuggestion = campo.startsWith('dom_particular_') && typeof fragmento_fuente === 'string' &&
          fragmento_fuente.startsWith('Sugerencia PRAVIA: domicilio fiscal de la CSF propuesto como particular;');
        result[campo] = { fuente: fiscalSuggestion ? 'CSF (domicilio fiscal)' : document.name, documento_id, estado, pagina, confianza, fragmento: fragmento_fuente };
      }
    }
    for (const [field, source] of Object.entries(sources)) {
      if (source.estado === 'CONSERVAR_ACTUAL') continue;
      if (source.estado !== 'EN_CONFLICTO' && source.valor != null && comparable(draft[field] || '') !== comparable(String(source.valor))) continue;
      result[field] = source;
    }
    if (!canReadSources) return result;
    for (const [field, source] of Object.entries(result)) {
      if (source.estado === 'EN_CONFLICTO' || typeof source.documento_id !== 'string') continue;
      // An archive member's page cannot be opened in the parent ZIP.
      const document = byId.get(source.documento_id);
      if (!document || /\.zip$/i.test(document.name)) continue;
      const pdf = document.mimeType === 'application/pdf' || /\.pdf$/i.test(document.name);
      const page = pdf && typeof source.pagina === 'number' && Number.isSafeInteger(source.pagina) && source.pagina > 0 ? source.pagina : undefined;
      result[field] = { ...source, categoria: categoryLabel(document.category), preview: { documentId: document.id, name: document.name, page } };
    }
    return result;
  }, [canReadSources, documents, draft, item?.datosFuente, sources]);
  const load = async (signal?: AbortSignal, protectDraft = false) => {
    if (createMode) return;
    try {
      const result = await comparecientesService.detail(id, signal);
      if (signal?.aborted) return;
      if (protectDraft && dirtyRef.current) {
        setMessage('La ficha cambió en el sistema. Conservamos tus cambios sin guardar; recarga antes de volver a guardar para revisar la versión actual.');
        return;
      }
      setItem(result);
      setDraft(detailToDraft(result));
      setSources({});
      setIneIdentifiers({
        cic:
          String(
            result.datosFuente.find((entry: any) => entry.campo === "ine_cic")
              ?.valor_detectado || "",
          ) || undefined,
        ocr:
          String(
            result.datosFuente.find((entry: any) => entry.campo === "ine_ocr")
              ?.valor_detectado || "",
          ) || undefined,
      });
      setStatus("ready");
      setDirty(false);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError"))
        setStatus("error");
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    setHandoff(current=>current?.partyId===id && current.userId===user?.id && current.orgId===user?.organization?.id?current:null);
    setExtractionReview(null);
    setExtractionConflicts([]);
    setExtractionState('');
    void load(controller.signal);
    return () => controller.abort();
  }, [id,user?.id,user?.organization?.id]);
  useCanonicalRefresh('comparecientes', signal => {
    if (createMode) return;
    if (dirty || busy) {
      setMessage('La ficha cambió en el sistema. Conservamos tus cambios sin guardar; recarga antes de volver a guardar para revisar la versión actual.');
    } else void load(signal, true);
  });
  useEffect(() => {
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, [id]);
  const change = (name: string, value: string) => {
    manuallyEditedFields.current.add(name);
    setDraft((current) => ({ ...current, [name]: value }));
    setDirty(true);
    setMessage("");
  };
  const ensureSession = async () => {
    if (sessionId) return sessionId;
    const response = await comparecientesService.startAssisted(
      draft.tipo_persona,
      creationContext?.expedienteId,
    );
    setSessionId(response.session.id);
    if (resumeKey) try { sessionStorage.setItem(resumeKey, response.session.id); } catch { /* Storage may be disabled. */ }
    return response.session.id;
  };
  const refreshDocuments = async () => {
    if (!dirtyRef.current) return load();
    const refreshed = await comparecientesService.detail(id);
    setItem((current) => current ? { ...current, documentos: refreshed.documentos } : current);
  };
  const upload = async (
    files: File[],
    options: {
      categoria: string;
      vigencia: "VIGENTE" | "HISTORICO";
      priorDocumentId?: string;
      replacement: "KEEP_BOTH" | "ARCHIVE_PRIOR";
    },
  ) => {
    setBusy(true);
    setError("");
    const failed: Array<{ file: File; reason: string }> = [];
    const replacing = options.replacement === "ARCHIVE_PRIOR" ? options.priorDocumentId : undefined;
    try {
      if (replacing && files.length !== 1) throw new Error("Sustituye documentos de uno en uno; el resto puede cargarse como lote sin reemplazo.");
      if (createMode) {
        const session = await ensureSession();
        const uploaded: WorkspaceDocument[] = [];
        for (const file of files) {
          try {
          const response = await comparecientesService.uploadAssisted(
            session,
            file,
            options.categoria,
          );
          uploaded.push({
            id: response.documento.id,
            name: response.documento.nombre_original,
            mimeType: file.type,
            size: file.size,
            category: response.documento.tipo_documento || options.categoria,
            automatic: response.documento.clasificacion_automatica === true,
            temporary: true,
            vigencia: "VIGENTE",
          });
          } catch (err) {
            failed.push({ file, reason: err instanceof Error ? err.message : "No pudimos cargar el documento." });
          }
        }
        setTemporaryDocuments((current) => [...current, ...uploaded]);
      } else {
        for (const file of files) {
          try { await comparecientesService.uploadDocument(id, file, options.categoria, { vigencia: options.vigencia, replaceDocumentId: replacing }); }
          catch (err) { failed.push({ file, reason: err instanceof Error ? err.message : "No pudimos cargar el documento." }); }
        }
        if (failed.length < files.length) {
          try { await refreshDocuments(); }
          catch { setError("La carga quedó guardada, pero no pudimos actualizar la lista. Recarga la ficha para verificarla."); }
        }
      }
      setExtractionState("");
      return failed;
    } finally {
      setBusy(false);
    }
  };
  const classify = async (
    document: WorkspaceDocument,
    vigencia: "VIGENTE" | "HISTORICO",
    options: { categoria?: string; replaceDocumentId?: string } = {},
  ) => {
    setBusy(true);
    setError("");
    try {
      if (document.temporary) {
        await comparecientesService.classifyAssistedDocument(sessionId, document.id, options.categoria || document.category || 'OTROS', vigencia, options.replaceDocumentId);
        setTemporaryDocuments(current => current.map(item => item.id === document.id
          ? { ...item, category: options.categoria || item.category, vigencia, suggestedCategory: undefined, automatic: false }
          : item.id === options.replaceDocumentId ? { ...item, vigencia: 'HISTORICO' } : item));
      } else {
        await comparecientesService.classifyDocument(id, document.id, vigencia, options);
        setSuggestions(current => ({ ...current, categories: Object.fromEntries(Object.entries(current.categories).filter(([key]) => key !== document.id)) }));
        await refreshDocuments();
      }
      setExtractionState("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No pudimos reclasificar el documento.",
      );
      throw err;
    } finally {
      setBusy(false);
    }
  };
  const remove = async (document: WorkspaceDocument) => {
    setBusy(true);
    try {
      if (document.temporary) {
        await comparecientesService.deleteAssistedDocument(
          sessionId,
          document.id,
        );
        setTemporaryDocuments((current) =>
          current.filter((entry) => entry.id !== document.id),
        );
      } else {
        await comparecientesService.deleteDocument(id, document.id);
        await load();
      }
      setExtractionState("");
    } finally {
      setBusy(false);
    }
  };
  const applyExtraction = (response: any) => {
    const proposal =
      response.proposals ||
      response.propuesta ||
      response._ia_propuesta ||
      response.borrador_actualizado?._ia_propuesta ||
      {};
    const values = {
      ...(response.values || response.borrador_actualizado || {}),
    };
    const addressAliases: Record<string, string> = {
      dom_particular_cp: "dom_particular_codigo_postal",
      dom_particular_ciudad: "dom_particular_localidad",
      dom_fiscal_cp: "dom_fiscal_codigo_postal",
      dom_fiscal_ciudad: "dom_fiscal_localidad",
    };
    for (const [source, target] of Object.entries(addressAliases)) {
      if (values[source] && !values[target]) values[target] = values[source];
    }
    const mappedSources = { ...proposal };
    for (const [source, target] of Object.entries({ correo_electronico: 'correo', email: 'correo', celular: 'telefono' })) {
      if (values[source] && !values[target]) values[target] = values[source];
      if (proposal[source] && !mappedSources[target]) mappedSources[target] = proposal[source];
    }
    for (const [source, target] of Object.entries(addressAliases)) {
      if (proposal[source] && !mappedSources[target])
        mappedSources[target] = proposal[source];
    }
    // Only the server's holder- and hierarchy-checked address proposals can populate the form.
    const safeValues = Object.fromEntries(
      Object.entries(values).filter(
        ([key, value]) =>
          key !== "tipo_persona" &&
          key !== "pep_estado" &&
          !key.startsWith("_") &&
          typeof value === "string" &&
          value.trim().length > 0 &&
          !proposal[key]?.estado?.includes("CONFLICTO"),
      ),
    );
    const conflicts: Array<{ field: string; current: string; proposed: string }> = [];
    const valuesToApply: Record<string, string> = {};
    const aliasKey = (value: string) => value.trim().normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').toLocaleUpperCase('es-MX');
    for (const [key, rawValue] of Object.entries(safeValues)) {
      let proposed = String(rawValue || "");
      const current = String(draft[key] || "");
      if (key === 'aliases' && current.trim()) {
        const variants = [...current.split(','), ...proposed.split(',')].map(value => value.trim()).filter(Boolean);
        const unique = new Map<string, string>();
        for (const variant of variants) if (!unique.has(aliasKey(variant))) unique.set(aliasKey(variant), variant);
        proposed = [...unique.values()].join(', ');
      }
      if (current.trim() && (!createMode || manuallyEditedFields.current.has(key)) && current.trim().toLocaleUpperCase("es-MX") !== proposed.trim().toLocaleUpperCase("es-MX")) {
        conflicts.push({ field: key, current, proposed });
        mappedSources[key] = { ...(mappedSources[key] || {}), valor: proposed, estado: "EN_CONFLICTO" };
      } else valuesToApply[key] = proposed;
    }
    setIneIdentifiers(response.identificadores_ine || response.borrador_actualizado?._ia_identificadores_ine || {});
    setDraft((current) => ({
      ...current,
      ...valuesToApply,
      tipo_persona: current.tipo_persona,
    }));
    setSources(mappedSources);
    setExtractionConflicts(conflicts);
    const nested = response.borrador_actualizado || {};
    const missing = response.faltantes || nested._ia_faltantes || response.resultado?.faltantes || [];
    const documentErrors = response.errores || nested._ia_errores || [];
    const errors = [
      ...(response.documentos_omitidos || []),
      ...documentErrors.map((entry: any) => [entry?.nombre, entry?.error].filter(Boolean).join(': ')).filter(Boolean),
    ];
    setExtractionReview({
      filled: Object.keys(valuesToApply),
      missing,
      errors,
      unavailable: documentErrors.some((entry: any) => String(entry?.code || '').startsWith('AI_')),
      alerts: Array.from(new Set<string>([...(response.alertas || nested._ia_alertas || response.resultado?.alertas || []),
        ...(response.conflicts || response.conflictos || nested._ia_conflictos || []).map((item: { motivo?: string }) => item.motivo).filter(Boolean)])),
      curpDocuments: response.documentos_curp || response.resultado?.documentos_curp || nested._ia_documentos_curp || [],
      csfDocuments: response.documentos_csf || response.resultado?.documentos_csf || nested._ia_documentos_csf || [],
      structure: response.estructura_persona_moral || nested._ia_estructura_persona_moral || response.resultado?.estructura_persona_moral || null,
    });
    setDirty(true);
  };
  const clearRememberedDraft = () => {
    if (resumeKey) try { sessionStorage.removeItem(resumeKey); } catch { /* Storage may be disabled. */ }
  };
  useEffect(() => {
    if (!resumeKey) return;
    let remembered = '';
    try { remembered = sessionStorage.getItem(resumeKey) || ''; } catch { return; }
    if (!remembered) return;
    const request = new AbortController();
    setStatus("loading");
    void comparecientesService.assistedDraft(remembered, request.signal).then(({ session }) => {
      if (request.signal.aborted) return;
      if (!["BORRADOR","PENDIENTE_CONFIRMACION","FALLIDO","EN_EXTRACCION"].includes(session.estatus)) {
        clearRememberedDraft();
        return;
      }
      setSessionId(session.id);
      setDraft(current => ({ ...current, tipo_persona: session.tipo_persona === "MORAL" ? "MORAL" : "FISICA" }));
      const restored = session.cargasTemporales.filter(doc => ['TEMPORAL','PROCESADO'].includes(doc.estado));
      setTemporaryDocuments(restored.map(doc => ({
        id: doc.id, name: doc.nombre_original, mimeType: doc.mime_type, size: doc.tamano_bytes,
        category: doc.tipo_documento, automatic: doc.clasificacion_automatica, vigencia: doc.vigencia, temporary: true,
      })));
      const activeIds = new Set(restored.filter(doc => doc.vigencia !== 'HISTORICO').map(doc => doc.id));
      const saved = { ...session.borrador_json };
      const evidence = { ...(saved._ia_propuesta as Record<string,FieldEvidence> || {}) };
      for (const [field, source] of Object.entries(evidence)) {
        if (source.documento_id && !activeIds.has(source.documento_id.split(':')[0])) {
          if (saved[field] === source.valor) delete saved[field];
          delete evidence[field];
        }
      }
      if (saved._ia_propuesta) applyExtraction({ borrador_actualizado: { ...saved, _ia_propuesta:evidence } });
    }).catch(err => {
      if (request.signal.aborted) return;
      if ([403,404].includes(Number(err?.status))) clearRememberedDraft();
      else setError("No pudimos recuperar el borrador. Recarga para volver a intentar.");
    }).finally(() => { if (!request.signal.aborted) setStatus("ready"); });
    return () => request.abort();
    // The authenticated draft is rehydrated once for each account/context.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeKey]);
  const decideExtractionConflict = (field: string, decision: "UPDATE" | "KEEP") => {
    const conflict = extractionConflicts.find((entry) => entry.field === field);
    if (!conflict) return;
    if (decision === "UPDATE") change(field, conflict.proposed);
    setSources((current) => ({
      ...current,
      [field]: { ...(current[field] || {}), estado: decision === "UPDATE" ? "PENDIENTE_CONFIRMACION" : "CONSERVAR_ACTUAL" },
    }));
    setExtractionConflicts((current) => current.filter((entry) => entry.field !== field));
  };
  const extract = async () => {
    setBusy(true);
    setError("");
    setExtractionState("Preparando documentos");
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 120));
      setExtractionState("Analizando");
      const response = createMode
        ? await comparecientesService.extractAssisted(
            sessionId,
            documents.filter(document => document.vigencia !== 'HISTORICO').map(document => document.id),
            draft.tipo_persona,
          )
        : await comparecientesService.extractExisting(id);
      setExtractionState("Completando información");
      const detected: Array<{id:string;category:string;occupied:boolean}> = response.clasificaciones || [];
      if (createMode) {
        setTemporaryDocuments(current => current.map(doc => {
          const suggestion = detected.find(row => row.id === doc.id);
          if (!suggestion) return { ...doc, suggestedCategory: undefined };
          return suggestion.occupied ? { ...doc, suggestedCategory: suggestion.category } : { ...doc, category: suggestion.category, automatic: true, suggestedCategory: undefined };
        }));
      } else setSuggestions({ owner: id, categories: Object.fromEntries(detected.map(row => [row.id, row.category])) });
      applyExtraction(response);
      setExtractionState(response.errores?.length ? "" : "Listo · revisa los datos propuestos");
    } catch (err) {
      setExtractionState("");
      setError(
        err instanceof Error
          ? err.message
          : "La extracción no pudo completarse. Tus datos permanecen sin cambios.",
      );
    } finally {
      setBusy(false);
    }
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setMessage("");
    setBusy(true);
    try {
      const reviewedEnums: Record<string, string[]> = {
        sexo: ['MASCULINO', 'FEMENINO', 'OTRO'],
        estado_civil: ['SOLTERO', 'CASADO', 'DIVORCIADO', 'VIUDO', 'UNION_LIBRE'],
        regimen_matrimonial: ['SOCIEDAD_CONYUGAL', 'SEPARACION_DE_BIENES', 'SOCIEDAD_LEGAL', 'OTRO'],
        tipo_identificacion: ['INE', 'PASAPORTE', 'CEDULA_PROFESIONAL', 'DOCUMENTO_MIGRATORIO', 'OTRA'],
      };
      for (const [field, allowed] of Object.entries(reviewedEnums)) {
        if (sources[field] && draft[field] && !allowed.includes(draft[field])) {
          throw new Error('Revisa la lectura literal marcada «por revisar» y selecciona su valor correcto antes de guardar.');
        }
      }
      if (createMode) {
        const name =
          draft.tipo_persona === "FISICA" ? draft.nombre : draft.razon_social;
        if (!name?.trim())
          throw new Error(
            draft.tipo_persona === "FISICA"
              ? "Escribe el nombre del compareciente."
              : "Escribe la razón social.",
          );
        const duplicates = await comparecientesService.duplicates(draft);
        if (duplicates.some((candidate) => candidate.bloqueo_alta))
          throw new Error(
            "Ya existe un compareciente con el mismo RFC o CURP. Abre el registro existente.",
          );
        const session = await ensureSession();
        const response = await comparecientesService.confirmAssisted(
          session,
          draft,
          documents.map((document) => document.id),
        );
        clearRememberedDraft();
        if (ownershipContext) {
          navigate(ownershipContext.returnPath, {
            replace: true,
            state: {
              ownershipNewComparecienteId: response.compareciente.id,
              ownershipNodeId: ownershipContext.nodeId,
            },
          });
          return;
        }
        if (quoteContext) {
          const quoteAcceptanceDraft = (location.state as { quoteAcceptanceDraft?: unknown } | null)?.quoteAcceptanceDraft;
          const applicantName = draft.tipo_persona === "FISICA"
            ? [draft.nombre, draft.apellido_paterno, draft.apellido_materno].filter(Boolean).join(" ").trim()
            : draft.razon_social.trim();
          navigate(quoteContext.returnPath, {
            replace: true,
            state: {
              quoteNewComparecienteId: response.compareciente.id,
              quoteNewComparecienteName: applicantName,
              quoteAcceptanceDraft,
            },
          });
          return;
        }
        if (safeReturn) {
          navigate(safeReturn, {
            replace: true,
            state: {
              exp003NewComparecienteId: response.compareciente.id,
              exp003ActId: creationContext?.expedienteActoId || null,
            },
          });
          return;
        }
        const proposal=draft.tipo_persona==='MORAL'?extractionReview?.structure:null;
        const mapping=response.documentos_integrados || {};
        const remapped=proposal?Object.fromEntries(['accionistas','administracion','beneficiarios_controladores','cortes'].map(key=>[
          key,(proposal[key]||[]).flatMap((row:{documento_id?:string})=>row.documento_id && mapping[row.documento_id]?[{...row,documento_id:mapping[row.documento_id]}]:[]),
        ])):null;
        const hasFacts=remapped && Object.values(remapped).some(list=>list.length>0);
        if(hasFacts && user?.id && user.organization?.id)setHandoff({partyId:response.compareciente.id,userId:user.id,orgId:user.organization.id,
          suggestion:{...remapped,cadena_incompleta:true,faltantes:proposal?.faltantes}});
        navigate(`/comparecientes/${response.compareciente.id}`+(hasFacts?'#ownership':''),{replace:true});
        return;
      }
      const editable = { ...draft };
      if (draft.tipo_persona === 'MORAL') for (const [field] of historicalCompanyFields) delete editable[field];
      await comparecientesService.update(id, { ...updatePayload(editable), expectedVersion: item?.version });
      setMessage("Cambios guardados correctamente.");
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No pudimos guardar los cambios. Tus datos permanecen en pantalla.",
      );
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (createMode && sessionId) {
      try {
        await comparecientesService.cancelAssisted(sessionId);
      } catch {
        /* TTL y compensación garantizan limpieza diferida */
      }
    }
    clearRememberedDraft();
    navigate(safeReturn || "/comparecientes");
  };
  if (status === "loading")
    return (
      <PageContainer title="Compareciente">
        <div className={styles.workspaceLoading}>
          <LoaderCircle className={styles.spin} />
          Cargando ficha…
        </div>
      </PageContainer>
    );
  if (status === "error")
    return (
      <PageContainer title="Compareciente">
        <section className={styles.pageState} role="alert">
          <span>
            <AlertTriangle />
          </span>
          <h2>No pudimos cargar este compareciente.</h2>
          <p>Revisa tus permisos o intenta nuevamente.</p>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => navigate(safeReturn || "/comparecientes")}
          >
            {safeReturn ? "Volver al expediente" : "Volver al listado"}
          </button>
        </section>
      </PageContainer>
    );
  const title = createMode
    ? "Nuevo compareciente"
    : item?.nombre || "Compareciente";
  return (
    <PageContainer title="">
      <form className={styles.unifiedWorkspace} onSubmit={save}>
        <header className={styles.unifiedHeader}>
          <div>
            <Link
              to={safeReturn || "/comparecientes"}
              onClick={(event) => {
                if (createMode && sessionId) {
                  event.preventDefault();
                  void cancel();
                }
              }}
            >
              <ArrowLeft />
              {ownershipContext
                ? "Volver a la persona moral"
                : safeReturn
                  ? "Volver al expediente"
                  : "Comparecientes"}
            </Link>
            <span>{createMode ? "Nuevo registro" : "Ficha maestra"}</span>
            <h1>{title}</h1>
            {!createMode && item && (
              <p>
                Actualizado{" "}
                {new Intl.DateTimeFormat("es-MX", {
                  dateStyle: "medium",
                }).format(new Date(item.updated_at_material))}{" "}
                · {item.expedientes.length} expediente
                {item.expedientes.length === 1 ? "" : "s"} vinculado
                {item.expedientes.length === 1 ? "" : "s"}
              </p>
            )}
          </div>
          <div>
            {!canWrite && (
              <span className={styles.readOnlyBadge}>
                <ShieldCheck />
                Solo lectura
              </span>
            )}
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => void cancel()}
            >
              Cancelar
            </button>
            {canWrite && (
              <button
                type="submit"
                className={styles.primaryButton}
                disabled={busy || (!createMode && !dirty)}
              >
                {busy ? (
                  <LoaderCircle className={styles.spin} />
                ) : createMode ? (
                  <Check />
                ) : (
                  <Save />
                )}
                {createMode ? "Registrar compareciente" : "Guardar cambios"}
              </button>
            )}
          </div>
        </header>
        {error && (
          <div className={styles.workspaceError} role="alert">
            <AlertTriangle />
            {error}
          </div>
        )}
        {message && (
          <div className={styles.workspaceSuccess} role="status">
            <Check />
            {message}
          </div>
        )}
        {extractionReview && (
          <section className={styles.extractionReview} aria-label="Resultado de extracción documental">
            <header>
              <div role="status"><strong>{extractionReview.unavailable ? "Extracción parcial: IA no disponible para algunos documentos" : extractionReview.errors.length ? "Extracción parcial: hay documentos sin analizar" : extractionReview.missing.length ? "Extracción completada con faltantes" : "Extracción completada"}</strong><span>{extractionReview.filled.length} campo{extractionReview.filled.length === 1 ? "" : "s"} propuesto{extractionReview.filled.length === 1 ? "" : "s"} para revisión humana.</span></div>
              <button type="button" onClick={() => setExtractionReview(null)}>Cerrar</button>
            </header>
            {extractionReview.errors.length > 0 && <div><b>Documentos sin analizar</b><ul>{extractionReview.errors.map((entry) => <li key={entry}>{entry}</li>)}</ul><p>No se puede concluir que estos datos falten en los documentos que no se analizaron. Conservamos las propuestas obtenidas y los archivos para reintentar.</p></div>}
            {extractionReview.missing.length > 0 && <details><summary>{extractionReview.errors.length ? "Campos aún sin propuesta" : "Datos no encontrados"} ({extractionReview.missing.length})</summary><ul>{extractionReview.missing.map((field) => <li key={field}>{field.replaceAll("_", " ")}: {extractionReview.errors.length ? "SIN PROPUESTA" : "DATO NO ENCONTRADO"}</li>)}</ul></details>}
            {extractionReview.alerts.length > 0 && <div><b>Observaciones</b><ul>{extractionReview.alerts.map((entry) => <li key={entry}>{entry}</li>)}</ul></div>}
            {extractionReview.curpDocuments.length > 0 && <div><b>Constancia CURP · datos sin confirmar</b><p>Se leyó el documento localmente. La identidad y la certificación requieren revisión humana; no se consultó RENAPO.</p><ul>{extractionReview.curpDocuments.flatMap((document) => ([
              ["nombre_literal", "Nombre literal"], ["folio_documental", "Folio documental"],
              ["entidad_registro", "Entidad de registro"], ["fecha_inscripcion", "Fecha de inscripción"],
              ["certificacion_literal", "Leyenda de certificación"],
            ] as const).map(([key, label]) => ({ document, key, label }))).filter(({ document, key }) => Boolean(document.fields[key])).map(({ document, key, label }) => (
              <li key={`${document.document_id}-${key}`}>{label}: {document.fields[key]?.normalized} · página {document.fields[key]?.page}</li>
            ))}</ul><p>Los apellidos no se separan ni se crea una fecha de emisión si el documento no los etiqueta expresamente.</p></div>}
            {extractionReview.csfDocuments.length > 0 && <div><b>Constancia fiscal · lectura local</b><p>Datos detectados, no confirmados. No se consultó el SAT ni se cobró IA externa.</p><ul>{extractionReview.csfDocuments.flatMap((document) => document.regimenes_fiscales.map((regime) => (
              <li key={`${document.document_id}-${regime.clave}`}>Régimen {regime.clave} — {regime.descripcion}</li>
            )))}</ul></div>}
            {draft.tipo_persona === "MORAL" && extractionReview.structure && <div><b>Estructura societaria propuesta</b><p>{extractionReview.structure.accionistas?.length || 0} accionista(s) · {extractionReview.structure.administracion?.length || 0} integrante(s) de administración · {extractionReview.structure.beneficiarios_controladores?.length || 0} beneficiario(s) propuesto(s){extractionReview.structure.cadena_incompleta ? " · cadena incompleta" : ""}. Revisa y confirma en los bloques societarios de esta ficha.</p></div>}
            {extractionConflicts.length > 0 && <div><b>Diferencias con datos guardados</b>{extractionConflicts.map((conflict) => <article key={conflict.field}><span><strong>{conflict.field.replaceAll("_", " ")}</strong><small>Actual: {conflict.current}</small><small>Documento: {conflict.proposed}</small></span><button type="button" onClick={() => decideExtractionConflict(conflict.field, "KEEP")}>Conservar actual</button><button type="button" onClick={() => decideExtractionConflict(conflict.field, "UPDATE")}>Actualizar</button></article>)}</div>}
          </section>
        )}
        <div className={styles.unifiedColumns}>
          <main className={styles.unifiedInformation}>
            <header>
              <span>Información del compareciente</span>
              <h2>Datos notariales</h2>
              <p>
                {canWrite
                  ? "Edita directamente y guarda cuando hayas terminado."
                  : "Consulta la información disponible dentro de tus permisos."}
              </p>
            </header>
            <ComparecienteForm
              draft={draft}
              readOnly={!canWrite}
              lockType={!createMode || busy}
              sources={displaySources}
              onOpenSource={({ documentId, page }) => setPreviewSource({ documentId, page })}
              ineIdentifiers={ineIdentifiers}
              onChange={change}
            />
            {draft.tipo_persona === 'FISICA' && (createMode || item?.estatus === 'ACTIVO') && <SpousePanel key={item?.id || 'new'} id={createMode ? undefined : item?.id} canWrite={canWrite} regime={item?.personaFisica?.regimen_matrimonial} />}
            {!createMode && item?.estatus==='ACTIVO' && item.capabilities.canReadDocuments && <PartyForms key={item.id} id={item.id} physical={draft.tipo_persona==='FISICA'} chain={!!user?.permissions?.includes('compliance.read')} />}
            {!createMode && item?.estatus==='ACTIVO' && user?.permissions?.includes('compliance.read') && <PartyCompanies key={'companies-'+item.id} id={item.id}/>}
          </main>
          <aside>
            <ComparecienteDocuments
              key={createMode ? "alta" : id}
              comparecienteId={createMode ? undefined : id}
              sessionId={sessionId}
              documents={documents}
              canUpload={canUpload}
              canDelete={canDelete}
              canExtract={canExtract}
              busy={busy}
              extractionState={extractionState}
              retryExtraction={createMode && Boolean(extractionReview?.errors.length)}
              previewSource={canReadSources ? previewSource : undefined}
              onUpload={upload}
              onDelete={remove}
              onClassify={classify}
              onExtract={extract}
            />
            {!createMode && (item?.datosFuente || []).some((source: any) => source.campo === 'regimen_fiscal') && (
              <section className={styles.extractionReview} aria-label="Regímenes fiscales detectados">
                <strong>Regímenes fiscales documentales</strong>
                <p>Lecturas conservadas por documento; confirma los datos fiscales antes de facturar.</p>
                <ul>{(item?.datosFuente || []).filter((source: any) => source.campo === 'regimen_fiscal').map((source: any) => (
                  <li key={source.id}>{source.valor_detectado} — {source.fragmento_fuente || 'Sin descripción'} · {source.estado === 'CONFIRMADO' ? 'Confirmado' : 'Pendiente de confirmación'} · {source.documento?.nombre_original || 'Documento fuente'}</li>
                ))}</ul>
              </section>
            )}
          </aside>
        </div>
        {!createMode &&
          item?.tipo_persona === "MORAL" &&
          user?.permissions?.includes("compliance.read") && (
            <OwnershipStructureEditor
              comparecienteId={item.id}
              name={item.nombre}
              canWrite={Boolean(
                canWrite && user.permissions.includes("compliance.write"),
              )}
              canUseAi={Boolean(user.permissions.includes("ia.execute"))}
              documents={documents.map((document) => ({
                id: document.id,
                name: document.name,
              }))}
              ownershipReturn={
                location.state as {
                  ownershipNewComparecienteId?: string;
                  ownershipNodeId?: string;
                } | null
              }
              onOwnershipReturnConsumed={() =>
                navigate(
                  { pathname: location.pathname, hash: "#ownership" },
                  { replace: true, state: null },
                )
              }
              onSuggestionConsumed={()=>{setHandoff(null);setExtractionReview(r=>r?{...r,structure:null}:r);}}
              extractedSuggestion={(extractionReview?.structure as MoralStructureSuggestion | null | undefined) ||
                (handoff?.partyId===item.id && handoff.userId===user.id && handoff.orgId===user.organization?.id ? handoff.suggestion : null)}
            />
          )}
        {!createMode && item && canReadScreening && (
          <ScreeningPanel
            comparecienteId={item.id}
            canRerun={canRerunScreening}
            canResolve={canResolveScreening}
            canReport={canReportScreening}
          />
        )}
        {!createMode && item && item.complianceSnapshots.length > 0 && (
          <section
            className={styles.complianceBridge}
            aria-label="Evaluaciones Riesgos / UIF"
          >
            <header>
              <div>
                <span>Riesgos / UIF</span>
                <h2>Evaluaciones relacionadas</h2>
                <p>
                  Snapshots históricos vinculados mediante los expedientes de
                  este compareciente.
                </p>
              </div>
            </header>
            <div>
              {item.complianceSnapshots.map((review: any) => (
                <Link key={review.id} to={`/riesgos/revisiones/${review.id}`}>
                  <ShieldCheck />
                  <span>
                    <strong>
                      {review.expediente?.numero_pravia ||
                        "Expediente relacionado"}
                    </strong>
                    <small>
                      {String(review.estatus || "SIN_EVALUAR")
                        .replaceAll("_", " ")
                        .toLocaleLowerCase("es-MX")}{" "}
                      · solo lectura desde esta ficha
                    </small>
                  </span>
                  <ChevronRight />
                </Link>
              ))}
            </div>
          </section>
        )}
      </form>
    </PageContainer>
  );
}
