import { Request, Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { DOCUMENT_UPLOAD_MAX_BYTES } from '../config/uploadLimits';
import JSZip from 'jszip';
import { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, BorderStyle, AlignmentType } from 'docx';
import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';
import { Prisma } from '@prisma/client';
import { deleteFile, downloadFile, getStorageInfo, uploadFile } from '../services/supabase.service';
import { analizarProyectoNotarialConOpenAI, DocumentoParaExtraccion } from '../services/openaiDocument.service';
import prisma from '../config/prisma';
import { projectRepository } from '../services/projectRepository.service';
import { ComplianceH6Service } from '../services/complianceH6.service';
import { configurationCatalogV4Service } from '../services/configurationCatalogV4.service';
import { isDefaultProjectSource, ProjectGenerationError, projectGenerationService, resolveProjectInstructions, reviewProjectAgainstTemplate, verifyLiteralProjectTemplateIntegrity } from '../services/projectGeneration.service';
import { projectInstructionService } from '../services/projectInstruction.service';
import { INSUFFICIENT_LEGAL_FOUNDATION } from '../services/knowledge.service';
import { retrieveProjectLegalEvidence } from '../services/projectLegalEvidence.service';
import { PlatformDomainError } from '../platform/platform.errors';
import { buildProjectionReviewReport, normalizeProjectionObservations } from '../services/projectReviewReport.service';

function assertPersistentProjectStorage() {
  if (!['cloud', 'local'].includes(getStorageInfo().primary)) {
    const error: any = new Error('Los proyectos y reportes requieren el storage cloud persistente configurado.');
    error.code = 'PROJECT_PERSISTENT_STORAGE_REQUIRED';
    throw error;
  }
}

async function hasProjectCaseAccess(req: Request, expedienteId: string) {
  if (!req.user) return false;
  const expediente = await prisma.expediente.findFirst({
    where: { id: expedienteId, organization_id: req.user.organizationId, archived_at: null },
    select: { id: true },
  });
  return Boolean(expediente);
}

export const getProyectoWorkspace = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Usuario autenticado requerido.', code: 'AUTH_REQUIRED' });
    return res.json(await projectGenerationService.workspace(req.user, req.params.id));
  } catch (error: any) {
    return res.status(error instanceof ProjectGenerationError ? error.status : 500).json({ error: error?.message || 'No fue posible preparar Proyecto.', code: error?.code || 'PROJECT_WORKSPACE_FAILED' });
  }
};

const generateProject = (draftOnly: boolean) => async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Usuario autenticado requerido.', code: 'AUTH_REQUIRED' });
    const input = {
      ...(req.body || {}),
      idempotency_key: req.get('Idempotency-Key') || req.body?.idempotency_key,
      __trace_id: req.correlationId || req.get('X-Correlation-Id'),
    };
    return res.status(201).json(await projectGenerationService.generate(req.user, req.params.id, input, { draftOnly }));
  } catch (error: any) {
    return res.status(error instanceof ProjectGenerationError ? error.status : Number(error?.status || 500)).json({ error: error?.message || 'No fue posible generar el proyecto.', code: error?.code || 'PROJECT_GENERATION_FAILED' });
  }
};

const generateFromManualTemplate = (draftOnly: boolean) => async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Usuario autenticado requerido.', code: 'AUTH_REQUIRED' });
    if (!req.file) return res.status(400).json({ error: 'Carga el machote DOCX.', code: 'PROJECT_TEMPLATE_DOCX_REQUIRED' });
    const metadata = typeof req.body?.metadata === 'string' ? JSON.parse(req.body.metadata) : (req.body || {});
    const input = {
      ...metadata,
      idempotency_key: req.get('Idempotency-Key') || metadata?.idempotency_key,
      __trace_id: req.correlationId || req.get('X-Correlation-Id'),
    };
    return res.status(201).json(await projectGenerationService.generateFromManualTemplate(req.user, req.params.id, input, req.file, draftOnly));
  } catch (error: any) {
    return res.status(error instanceof ProjectGenerationError ? error.status : Number(error?.status || 500)).json({ error: error?.message || 'No fue posible generar el proyecto.', code: error?.code || 'PROJECT_GENERATION_FAILED' });
  }
};

export const generarProyectoContractual = generateProject(false);
export const generarProyectoDesdeMachoteExcepcional = generateFromManualTemplate(false);
export const generarBorradorProyecto = generateProject(true);
export const generarBorradorDesdeMachote = generateFromManualTemplate(true);

export const aplicarIndicacionesProyecto = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Usuario autenticado requerido.', code: 'AUTH_REQUIRED' });
    const result = await projectInstructionService.apply(req.user, req.params.id, { ...(req.body || {}), idempotency_key: req.get('Idempotency-Key') || req.body?.idempotency_key });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error: any) {
    return res.status(error instanceof ProjectGenerationError ? error.status : Number(error?.status || 500)).json({ error: error?.message || 'No fue posible aplicar las indicaciones.', code: error?.code || 'PROJECT_INSTRUCTIONS_FAILED' });
  }
};

const PROYECTOS_DIR = path.join(__dirname, '../../uploads/proyectos');
const REPORTES_DIR = path.join(__dirname, '../../uploads/reportes_ia');
const DOCS_DIR = path.join(__dirname, '../../uploads/documentos');

if (!fs.existsSync(PROYECTOS_DIR)) fs.mkdirSync(PROYECTOS_DIR, { recursive: true });
if (!fs.existsSync(REPORTES_DIR)) fs.mkdirSync(REPORTES_DIR, { recursive: true });
if (!fs.existsSync(DOCS_DIR)) fs.mkdirSync(DOCS_DIR, { recursive: true });

export const uploadProyectoMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DOCUMENT_UPLOAD_MAX_BYTES, files: 1 }
});

// In-Memory / File-Persisted Store for Proyecto Versions & IA Reports
interface ProyectoVersionRecord {
  id: string;
  expediente_id: string;
  version_numero: number;
  nombre_original: string;
  archivo_file: string;
  mime_type: string;
  size_bytes: number;
  es_vigente: boolean;
  es_version_final: boolean;
  nota_version?: string;
  cargado_por_nombre: string;
  created_at: string;
  storage_backend?: 'SUPABASE' | 'LOCAL_LEGACY';
  pending_count?: number;
  generation_observations?: unknown[];
  docx_structural_fidelity?: Record<string, unknown>;
  template_artifact_id?: string | null;
  template_version_id?: string | null;
  template_version?: number | null;
  template_name?: string | null;
  template_use?: { purpose: 'SAME_ACT' | 'STYLE_REFERENCE'; source_act: string; target_act: string } | null;
  generation_mode?: string;
  review_status?: 'PENDING' | 'COMPLETED';
  generation_origin?: string;
  instructions?: string | null;
  instructions_consumed?: boolean;
  validation_cycle?: number;
  validated_by_id?: string | null;
  validated_at?: string | null;
  reopened_from_document_id?: string | null;
  reopened_by_id?: string | null;
  reopened_at?: string | null;
  fact_snapshot?: { facts: unknown[]; conflicts: unknown[]; created_at: string } | null;
}

interface IAReportRecord {
  expediente_id: string;
  proyecto_version_id: string;
  proyecto_version_numero: number;
  nombre_reporte: string;
  archivo_reporte_file: string;
  documentos_analizados_count: number;
  documentos_totales_count: number;
  documentos_no_leidos: string[];
  observaciones: Array<{
    id: string;
    titulo: string;
    nivel_riesgo: 'ALTO' | 'MEDIO' | 'INFORMATIVO';
    dato_proyecto: string;
    dato_fuente: string;
    documento_fuente: string;
    ubicacion: string;
    tipo_discrepancia: string;
    recomendacion: string;
  }>;
  solicitado_por: string;
  created_at: string;
}

const proyectosDBPath = path.join(__dirname, '../../uploads/proyectos_db.json');

function loadProyectosState(): { versiones: ProyectoVersionRecord[]; reportes: IAReportRecord[] } {
  if (!fs.existsSync(proyectosDBPath)) {
    return { versiones: [], reportes: [] };
  }
  try {
    const raw = fs.readFileSync(proyectosDBPath, 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    return { versiones: [], reportes: [] };
  }
}

function saveProyectosState(state: { versiones: ProyectoVersionRecord[]; reportes: IAReportRecord[] }) {
  fs.writeFileSync(proyectosDBPath, JSON.stringify(state, null, 2), 'utf8');
}

const projectMeta = (document: any) => {
  const metadata = document?.datos_extraidos;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  const value = (metadata as any).proyecto;
  return value && typeof value === 'object' ? value : {};
};

const projectTemplateLineage = (metadata: Record<string, any>) => Object.fromEntries([
  'template_artifact_id',
  'template_version_id',
  'template_version',
  'template_checksum',
  'template_use',
  'generation_mode',
  'source_document_ids',
  'source_selection_explicit',
  'review_required_for_approval',
].filter((key) => metadata[key] !== undefined).map((key) => [key, metadata[key]]));

async function loadProjectTemplateBaseline(organizationId: string, expedienteId: string, projectVersionId: string) {
  const project = await prisma.documento.findFirst({
    where: { id: projectVersionId, organization_id: organizationId, expediente_id: expedienteId, tipo: 'PROYECTO_ESCRITURA' },
    select: { datos_extraidos: true },
  });
  const metadata = projectMeta(project);
  const templateVersionId = typeof metadata.template_version_id === 'string' ? metadata.template_version_id : null;
  if (!templateVersionId) return null;
  let baseline: { storage_key: string; nombre_original: string | null; checksum_sha256: string | null } | null = null;
  if (String(metadata.generation_mode || '').includes('EXCEPCIONAL')) {
    baseline = await prisma.documento.findFirst({
      where: { id: templateVersionId, organization_id: organizationId },
      select: { storage_key: true, nombre_original: true, checksum_sha256: true },
    });
  } else {
    baseline = await prisma.catalogoArtefactoVersion.findFirst({
      where: { id: templateVersionId, organization_id: organizationId },
      select: { storage_key: true, nombre_original: true, checksum_sha256: true },
    }) as typeof baseline;
  }
  if (!baseline?.storage_key) return null;
  const buffer = await downloadFile(baseline.storage_key);
  const expectedChecksum = typeof metadata.template_checksum === 'string' ? metadata.template_checksum : baseline.checksum_sha256;
  if (expectedChecksum && createHash('sha256').update(buffer).digest('hex') !== expectedChecksum) {
    throw new ProjectGenerationError(409, 'PROJECT_TEMPLATE_BASELINE_CHECKSUM_MISMATCH', 'El machote de origen no coincide con la procedencia registrada del proyecto.');
  }
  const literalProjection = metadata.literal_projection && typeof metadata.literal_projection === 'object' && !Array.isArray(metadata.literal_projection)
    ? metadata.literal_projection as Record<string, unknown>
    : {};
  const authorizedTemplateTargets = Array.isArray(literalProjection.authorized_template_targets)
    ? literalProjection.authorized_template_targets.map(String)
    : [];
  return { buffer, name: baseline.nombre_original || 'Machote CFG-002', authorizedTemplateTargets };
}

const mapDocumentProjectVersion = (document: any): ProyectoVersionRecord => {
  const meta = projectMeta(document);
  const link = document.expedienteVinculos?.[0];
  return {
    id: document.id,
    expediente_id: document.expediente_id,
    version_numero: Number(meta.version_numero || 1),
    nombre_original: document.nombre_original,
    archivo_file: document.storage_key,
    mime_type: document.mime_type,
    size_bytes: document.size_bytes,
    es_vigente: link?.estatus === 'ACTIVO',
    es_version_final: Boolean(meta.es_version_final),
    nota_version: meta.nota_version || document.observaciones || undefined,
    cargado_por_nombre: document.subido_por ? `${document.subido_por.nombre} ${document.subido_por.apellido}` : 'Usuario PRAVIA',
    created_at: new Date(document.fecha_carga).toISOString(),
    storage_backend: 'SUPABASE',
    pending_count: Number(meta.pending_count || 0),
    generation_observations: Array.isArray(meta.generation_observations) ? meta.generation_observations : [],
    docx_structural_fidelity: meta.docx_structural_fidelity && typeof meta.docx_structural_fidelity === 'object' && !Array.isArray(meta.docx_structural_fidelity) ? meta.docx_structural_fidelity : {},
    template_artifact_id: typeof meta.template_artifact_id === 'string' ? meta.template_artifact_id : null,
    template_version_id: typeof meta.template_version_id === 'string' ? meta.template_version_id : null,
    template_version: Number.isFinite(Number(meta.template_version)) ? Number(meta.template_version) : null,
    template_name: typeof meta.template_name === 'string' ? meta.template_name : null,
    template_use: ['SAME_ACT', 'STYLE_REFERENCE'].includes(meta.template_use?.purpose) ? meta.template_use : null,
    generation_mode: typeof meta.generation_mode === 'string' ? meta.generation_mode : undefined,
    generation_origin: typeof meta.generation_origin === 'string' ? meta.generation_origin : undefined,
    instructions: typeof meta.instructions === 'string' ? meta.instructions : null,
    instructions_consumed: Boolean(meta.instructions_consumed),
    review_status: meta.review_required_for_approval === true ? (meta.review_status === 'COMPLETED' ? 'COMPLETED' : 'PENDING') : undefined,
    validation_cycle: Number(meta.validation_cycle || 1),
    validated_by_id: typeof meta.validated_by_id === 'string' ? meta.validated_by_id : null,
    validated_at: typeof meta.validated_at === 'string' ? meta.validated_at : null,
    reopened_from_document_id: typeof meta.reopened_from_document_id === 'string' ? meta.reopened_from_document_id : null,
    reopened_by_id: typeof meta.reopened_by_id === 'string' ? meta.reopened_by_id : null,
    reopened_at: typeof meta.reopened_at === 'string' ? meta.reopened_at : null,
    fact_snapshot: document.fact_snapshot ? {
      facts: Array.isArray(document.fact_snapshot.facts) ? document.fact_snapshot.facts : [],
      conflicts: Array.isArray(document.fact_snapshot.conflicts) ? document.fact_snapshot.conflicts : [],
      created_at: new Date(document.fact_snapshot.created_at).toISOString(),
    } : null,
  };
};

async function loadDatabaseProjectVersions(expedienteId: string) {
  const documents = await prisma.documento.findMany({
    where: { expediente_id: expedienteId, tipo: 'PROYECTO_ESCRITURA' },
    include: {
      subido_por: { select: { nombre: true, apellido: true } },
      expedienteVinculos: {
        where: { expediente_id: expedienteId, tipo_vinculo: 'PROYECTO_ESCRITURA' },
        orderBy: { fecha_vinculo: 'desc' },
      },
    },
    orderBy: { fecha_carga: 'desc' },
  });
  const snapshots = documents.length ? await prisma.projectFactSnapshot.findMany({
    where: { expediente_id: expedienteId, project_document_id: { in: documents.map((document) => document.id) } },
  }) : [];
  const byDocument = new Map(snapshots.map((snapshot) => [snapshot.project_document_id, snapshot]));
  documents.forEach((document: any) => { document.fact_snapshot = byDocument.get(document.id) || null; });
  return documents.map(mapDocumentProjectVersion).sort((a, b) => b.version_numero - a.version_numero);
}

async function loadProjectVersionBuffer(version: ProyectoVersionRecord) {
  if (version.storage_backend === 'SUPABASE') return downloadFile(version.archivo_file);
  const legacyPath = path.join(PROYECTOS_DIR, version.archivo_file);
  if (!fs.existsSync(legacyPath)) throw new Error('El archivo físico del proyecto no existe en almacenamiento');
  return fs.readFileSync(legacyPath);
}

// 1. GET Proyecto State for Expediente
export const getProyectoEscritura = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!await hasProjectCaseAccess(req, id)) return res.status(404).json({ error: 'Expediente no encontrado.' });
    const state = loadProyectosState();
    const databaseVersions = await loadDatabaseProjectVersions(id);
    const legacyVersions = state.versiones
      .filter(v => v.expediente_id === id)
      .map(version => ({ ...version, storage_backend: 'LOCAL_LEGACY' as const }));
    const expVersiones = [...databaseVersions, ...legacyVersions]
      .sort((a, b) => b.version_numero - a.version_numero);
    const vigente = expVersiones.find(v => v.es_vigente) || expVersiones[0] || null;
    const historial = expVersiones
      .filter(v => !vigente || v.id !== vigente.id)
      .sort((a, b) => b.version_numero - a.version_numero);

    const persistentReport = await projectRepository.latestReport(id);
    const reportesExp = state.reportes.filter(r => r.expediente_id === id).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    const ultimoReporte = persistentReport?.record || (reportesExp.length > 0 ? reportesExp[0] : null);

    res.json({
      vigente,
      historial,
      ultimoReporte
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Error al consultar proyecto de escritura', detail: error.message });
  }
};

export const saveProyectoAsNotaryTemplate = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Usuario autenticado requerido.' });
    const result = await configurationCatalogV4Service.saveProjectAsNotaryTemplate(
      req.user,
      req.params.id,
      req.params.versionId,
      req.body?.nombre,
      req.body?.act_id,
      req.body?.replace === true,
    );
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error: any) {
    return res.status(Number(error?.status || 500)).json({ error: error?.message || 'No fue posible guardar el proyecto como plantilla.', code: error?.code || 'CFG002_PROJECT_TEMPLATE_FAILED' });
  }
};

// 2. POST Upload New Proyecto Version
export const uploadProyectoVersion = async (req: Request, res: Response) => {
  let uploadedStorageKey: string | null = null;
  try {
    const { id } = req.params;
    const file = req.file;

    if (!file) {
      return res.status(400).json({ error: 'No se recibió ningún archivo de proyecto' });
    }

    const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (path.extname(file.originalname).toLowerCase() !== '.docx' || file.mimetype !== docxMime) {
      return res.status(400).json({
        error: 'Formato de proyecto no válido',
        detail: 'La nueva versión debe ser un archivo .docx real.'
      });
    }
    assertPersistentProjectStorage();

    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Usuario autenticado requerido para cargar una versión.' });
    const [user, expediente] = await Promise.all([
      prisma.user.findFirst({ where: { id: userId, activo: true }, select: { id: true, nombre: true, apellido: true } }),
      prisma.expediente.findFirst({ where: { id, organization_id: req.user!.organizationId, archived_at: null }, select: { id: true } }),
    ]);
    if (!user) return res.status(403).json({ error: 'El usuario no existe o está inactivo.' });
    if (!expediente) return res.status(404).json({ error: 'Expediente no encontrado o archivado.' });

    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9_.-]/g, '_');
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    uploadedStorageKey = `organizations/${req.user!.organizationId}/documentos/expedientes/${id}/proyectos/${randomUUID()}_${safeName}`;
    await uploadFile(file.buffer, uploadedStorageKey, file.mimetype);

    const createdDocument = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:proyecto-version:${id}`}))`);
      const previousActive = await tx.expedienteDocumento.findFirst({
        where: { organization_id: req.user!.organizationId, expediente_id: id, tipo_vinculo: 'PROYECTO_ESCRITURA', estatus: 'ACTIVO' },
        include: { documento: { select: { id: true, datos_extraidos: true } } },
        orderBy: { fecha_vinculo: 'desc' },
      });
      if (previousActive?.document_role === 'DEFINITIVE_DEED' || projectMeta(previousActive?.documento).es_version_final === true) {
        throw new ProjectGenerationError(409, 'PROJECT_VALIDATED_REOPEN_REQUIRED', 'El proyecto está validado. Reábrelo explícitamente antes de cargar otra versión.');
      }
      const inheritedLineage = projectTemplateLineage(projectMeta(previousActive?.documento));
      const existing = await tx.documento.findMany({
        where: { expediente_id: id, tipo: 'PROYECTO_ESCRITURA' },
        select: { datos_extraidos: true },
      });
      const legacy = loadProyectosState().versiones.filter(version => version.expediente_id === id);
      const maxVersion = [...existing.map(projectMeta), ...legacy]
        .reduce((max, metadata: any) => Math.max(max, Number(metadata.version_numero || 0)), 0);
      const newVersionNum = maxVersion + 1;

      await tx.expedienteDocumento.updateMany({
        where: { expediente_id: id, tipo_vinculo: 'PROYECTO_ESCRITURA', estatus: 'ACTIVO' },
        data: { estatus: 'SUSTITUIDO', inactivado_at: new Date(), inactivado_por_id: user.id, motivo_inactivacion: `Sustituido por V${newVersionNum}` },
      });

      const document = await tx.documento.create({
        data: {
          organization_id: req.user!.organizationId,
          nombre_original: `V${newVersionNum} — ${file.originalname}`,
          nombre_interno: uploadedStorageKey!,
          storage_key: uploadedStorageKey!,
          tipo: 'PROYECTO_ESCRITURA',
          categoria: 'PROYECTO',
          mime_type: file.mimetype,
          size_bytes: file.size,
          checksum_sha256: checksum,
          subido_por_id: user.id,
          expediente_id: id,
          estatus: 'VIGENTE',
          observaciones: req.body.nota_version?.trim() || `Versión V${newVersionNum}`,
          datos_extraidos: {
            proyecto: {
              ...inheritedLineage,
              ...(inheritedLineage.review_required_for_approval === true ? { review_status: 'PENDING', mandatory_review_completed: false } : {}),
              version_numero: newVersionNum,
              es_version_final: false,
              nota_version: req.body.nota_version?.trim() || `Versión V${newVersionNum}`,
              supersedes_project_version_id: previousActive?.documento.id || null,
            }
          },
        }
      });
      await tx.expedienteDocumento.create({
        data: {
          organization_id: req.user!.organizationId,
          expediente_id: id,
          documento_id: document.id,
          tipo_vinculo: 'PROYECTO_ESCRITURA',
          creado_por_id: user.id,
          estatus: 'ACTIVO',
          observaciones: `Proyecto vigente V${newVersionNum}`,
          origen: 'EXPEDIENTE', source_entity_type: 'EXPEDIENTE', source_entity_id: id,
          source_context: 'PROYECTO_ESCRITURA', source_key: `EXPEDIENTE:EXPEDIENTE:${id}:${document.id}:PROYECTO_ESCRITURA`,
          document_version: `PROYECTO_ESCRITURA:V${newVersionNum}`,
          provenance: { origin: 'EXPEDIENTE', project_version: newVersionNum, ...inheritedLineage, supersedes_project_version_id: previousActive?.documento.id || null },
          document_role: 'PROJECT_DRAFT',
        }
      });
      await ComplianceH6Service.markSourceChangedTx(tx, { organizationId: req.user!.organizationId, expedienteId: id, sourceType: 'PROJECT' });
      await tx.expedienteActividad.create({
        data: {
          organization_id: req.user!.organizationId,
          expediente_id: id,
          tipo: 'DOCUMENTO',
          titulo: `Nueva versión de proyecto cargada (V${newVersionNum})`,
          descripcion: `Archivo: "${file.originalname}" (${(file.size / 1024).toFixed(1)} KB)`,
          usuario_id: user.id,
        }
      });
      await tx.auditLog.create({
        data: {
          organization_id: req.user!.organizationId,
          user_id: user.id,
          accion: 'UPLOAD_PROYECTO_VERSION',
          entidad: 'Expediente',
          entidad_id: id,
          valores_nuevos: { documento_id: document.id, version: newVersionNum, storage_key: uploadedStorageKey, checksum_sha256: checksum },
          correlation_id: (req as any).correlationId,
        }
      });
      return document;
    });

    uploadedStorageKey = null;
    const [newVersion] = await loadDatabaseProjectVersions(id).then(versions => versions.filter(version => version.id === createdDocument.id));
    res.status(201).json(newVersion);
  } catch (error: any) {
    if (uploadedStorageKey) await deleteFile(uploadedStorageKey).catch(() => undefined);
    if (error instanceof ProjectGenerationError) return res.status(error.status).json({ error: error.message, code: error.code });
    return res.status(500).json({ error: 'Error al cargar versión de proyecto' });
  }
};

// 3. PATCH Restore version to Vigente / Rename / Mark Final
export const updateProyectoVersion = async (req: Request, res: Response) => {
  try {
    const { id, versionId } = req.params;
    if (!await hasProjectCaseAccess(req, id)) return res.status(404).json({ error: 'Expediente no encontrado.' });
    const { accion, nuevo_nombre, nota_version } = req.body;

    const databaseDocument = await prisma.documento.findFirst({
      where: { id: versionId, expediente_id: id, tipo: 'PROYECTO_ESCRITURA' },
      include: {
        subido_por: { select: { nombre: true, apellido: true } },
        expedienteVinculos: { where: { expediente_id: id, tipo_vinculo: 'PROYECTO_ESCRITURA' } },
      }
    });
    if (databaseDocument) {
      const actorId = req.user?.id;
      if (!actorId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
      const actor = await prisma.user.findFirst({ where: { id: actorId, activo: true }, select: { id: true } });
      if (!actor) return res.status(403).json({ error: 'Usuario activo requerido para actualizar el proyecto.' });
      let currentMeta = projectMeta(databaseDocument);

      if (accion === 'REABRIR') {
        const activeLink = databaseDocument.expedienteVinculos.find((link) => link.estatus === 'ACTIVO');
        if (!activeLink || !currentMeta.es_version_final) return res.status(409).json({ error: 'Sólo el proyecto vigente y validado puede reabrirse.', code: 'PROJECT_VALIDATED_VERSION_REQUIRED' });
        const source = await downloadFile(databaseDocument.storage_key);
        const storageKey = `organizations/${req.user!.organizationId}/documentos/expedientes/${id}/proyectos/${crypto.randomUUID()}_reapertura_${path.basename(databaseDocument.nombre_original)}`;
        await uploadFile(source, storageKey, databaseDocument.mime_type);
        try {
          const reopened = await prisma.$transaction(async (tx) => {
            await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:proyecto-version:${id}`}))`);
            const locked = await tx.expedienteDocumento.findFirst({ where: { organization_id: req.user!.organizationId, expediente_id: id, documento_id: versionId, tipo_vinculo: 'PROYECTO_ESCRITURA', estatus: 'ACTIVO', document_role: 'DEFINITIVE_DEED' } });
            if (!locked) throw Object.assign(new Error('La versión vigente cambió; recarga antes de reabrir.'), { code: 'PROJECT_CURRENT_VERSION_CHANGED' });
            const count = await tx.documento.count({ where: { organization_id: req.user!.organizationId, expediente_id: id, tipo: 'PROYECTO_ESCRITURA' } });
            const versionNumber = Math.max(Number(currentMeta.version_numero || 1) + 1, count + 1);
            await tx.expedienteDocumento.update({ where: { id: locked.id }, data: { estatus: 'SUSTITUIDO', inactivado_at: new Date(), inactivado_por_id: actor.id, motivo_inactivacion: `Reabierto en ciclo V${versionNumber}`, document_role: 'DEFINITIVE_DEED' } });
            const metadata = {
              ...currentMeta,
              ...(currentMeta.review_required_for_approval === true ? { review_status: 'PENDING', mandatory_review_completed: false, reviewed_checksum: null, review_report_document_id: null } : {}),
              version_numero: versionNumber,
              es_version_final: false,
              validation_cycle: Number(currentMeta.validation_cycle || 1) + 1,
              reopened_from_document_id: versionId,
              reopened_by_id: actor.id,
              reopened_at: new Date().toISOString(),
              validated_by_id: null,
              validated_at: null,
              nota_version: `V${versionNumber} · ciclo reabierto explícitamente`,
            };
            const document = await tx.documento.create({ data: {
              organization_id: req.user!.organizationId, expediente_id: id,
              nombre_original: `V${versionNumber} — ${databaseDocument.nombre_original.replace(/^V\d+\s+—\s+/, '')}`,
              nombre_interno: storageKey, storage_key: storageKey, tipo: 'PROYECTO_ESCRITURA', categoria: 'PROYECTO',
              mime_type: databaseDocument.mime_type, size_bytes: source.length, checksum_sha256: createHash('sha256').update(source).digest('hex'),
              subido_por_id: actor.id, estatus: 'VIGENTE', observaciones: metadata.nota_version, datos_extraidos: { proyecto: metadata },
            } });
            await tx.expedienteDocumento.create({ data: {
              organization_id: req.user!.organizationId, expediente_id: id, documento_id: document.id, tipo_vinculo: 'PROYECTO_ESCRITURA', creado_por_id: actor.id,
              estatus: 'ACTIVO', origen: 'EXPEDIENTE', source_entity_type: 'Documento', source_entity_id: versionId,
              source_context: 'PROYECTO_REAPERTURA', source_key: `EXPEDIENTE:Documento:${versionId}:${document.id}:PROYECTO_REAPERTURA`,
              document_version: document.checksum_sha256, provenance: { reopened_from_document_id: versionId, explicit: true }, document_role: 'PROJECT_DRAFT',
            } });
            await tx.expedienteActividad.create({ data: { organization_id: req.user!.organizationId, expediente_id: id, usuario_id: actor.id, tipo: 'AUDITORIA', titulo: `Proyecto reabierto en V${versionNumber}`, descripcion: 'Se inició un nuevo ciclo editable; la versión validada permanece histórica e inmutable.', seccion_relacionada: 'proyecto', entidad_relacionada: 'Documento', entidad_relacionada_id: document.id } });
            await tx.auditLog.create({ data: { organization_id: req.user!.organizationId, user_id: actor.id, accion: 'PROJECT_REOPENED', entidad: 'Documento', entidad_id: document.id, valores_anteriores: { document_id: versionId, validated_at: currentMeta.validated_at || null }, valores_nuevos: { version: versionNumber, validation_cycle: metadata.validation_cycle }, session_id: req.user!.sessionId } });
            return document;
          });
          const [mapped] = (await loadDatabaseProjectVersions(id)).filter((version) => version.id === reopened.id);
          return res.status(201).json(mapped);
        } catch (error) {
          await deleteFile(storageKey).catch(() => undefined);
          throw error;
        }
      }

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:proyecto-version:${id}`}))`);
        const latest = await tx.documento.findFirst({ where: { id: versionId, organization_id: req.user!.organizationId, expediente_id: id, tipo: 'PROYECTO_ESCRITURA' } });
        if (!latest) throw new ProjectGenerationError(404, 'PROJECT_VERSION_NOT_FOUND', 'No se encontró la versión del proyecto.');
        currentMeta = projectMeta(latest);
        if (accion === 'RESTAURAR_VIGENTE') {
          await tx.expedienteDocumento.updateMany({
            where: { expediente_id: id, tipo_vinculo: 'PROYECTO_ESCRITURA', estatus: 'ACTIVO' },
            data: { estatus: 'SUSTITUIDO', inactivado_at: new Date(), inactivado_por_id: actor.id, motivo_inactivacion: `Restaurada versión ${currentMeta.version_numero || ''}` },
          });
          await tx.expedienteDocumento.updateMany({
            where: { expediente_id: id, documento_id: versionId, tipo_vinculo: 'PROYECTO_ESCRITURA' },
            data: { estatus: 'ACTIVO', inactivado_at: null, inactivado_por_id: null, motivo_inactivacion: null, document_role: currentMeta.es_version_final ? 'DEFINITIVE_DEED' : 'PROJECT_DRAFT' },
          });
        }

        if (accion === 'MARCAR_FINAL') {
          if (currentMeta.review_required_for_approval === true && (currentMeta.review_status !== 'COMPLETED' || !currentMeta.review_report_document_id || !latest.checksum_sha256 || currentMeta.reviewed_checksum !== latest.checksum_sha256)) {
            throw new ProjectGenerationError(409, 'PROJECT_REVIEW_REQUIRED_FOR_APPROVAL', 'La revisión IA de esta versión sigue pendiente. Completa la revisión antes de validar el borrador.');
          }
          await tx.expedienteDocumento.updateMany({
            where: { organization_id: req.user!.organizationId, expediente_id: id, tipo_vinculo: 'PROYECTO_ESCRITURA', estatus: 'ACTIVO' },
            data: { document_role: 'PROJECT_DRAFT' },
          });
          const selected = await tx.expedienteDocumento.updateMany({
            where: { organization_id: req.user!.organizationId, expediente_id: id, documento_id: versionId, tipo_vinculo: 'PROYECTO_ESCRITURA', estatus: 'ACTIVO' },
            data: { document_role: 'DEFINITIVE_DEED' },
          });
          if (!selected.count) throw Object.assign(new Error('Sólo una versión activa puede marcarse como escritura definitiva.'), { code: 'H6_DEFINITIVE_DEED_ACTIVE_REQUIRED' });
        }

        const nextMeta = {
          ...currentMeta,
          es_version_final: accion === 'MARCAR_FINAL' ? true : Boolean(currentMeta.es_version_final),
          validation_cycle: accion === 'MARCAR_FINAL' ? Number(currentMeta.validation_cycle || 1) : currentMeta.validation_cycle,
          validated_by_id: accion === 'MARCAR_FINAL' ? actor.id : currentMeta.validated_by_id,
          validated_at: accion === 'MARCAR_FINAL' ? new Date().toISOString() : currentMeta.validated_at,
          nota_version: nota_version?.trim() || currentMeta.nota_version,
        };
        await tx.documento.update({
          where: { id: versionId },
          data: {
            nombre_original: accion === 'RENOMBRAR' && nuevo_nombre?.trim() ? nuevo_nombre.trim() : databaseDocument.nombre_original,
            observaciones: nota_version?.trim() || databaseDocument.observaciones,
            datos_extraidos: { proyecto: nextMeta },
          }
        });
        await tx.expedienteActividad.create({
          data: {
            organization_id: req.user!.organizationId,
            expediente_id: id,
            usuario_id: actor.id,
            tipo: 'DOCUMENTO',
            titulo: accion === 'RESTAURAR_VIGENTE' ? `Proyecto V${currentMeta.version_numero || ''} restaurado` : accion === 'MARCAR_FINAL' ? `Proyecto V${currentMeta.version_numero || ''} validado` : 'Metadatos del proyecto actualizados',
            descripcion: nota_version?.trim() || accion,
          }
        });
        if (accion === 'RESTAURAR_VIGENTE' || accion === 'MARCAR_FINAL') {
          await ComplianceH6Service.markSourceChangedTx(tx, { organizationId: req.user!.organizationId, expedienteId: id, sourceType: 'PROJECT' });
        }
      });

      const [updated] = (await loadDatabaseProjectVersions(id)).filter(version => version.id === versionId);
      return res.json(updated);
    }

    const state = loadProyectosState();
    const version = state.versiones.find(v => v.id === versionId && v.expediente_id === id);

    if (!version) return res.status(404).json({ error: 'Versión no encontrada' });

    if (accion === 'RESTAURAR_VIGENTE') {
      state.versiones.forEach(v => {
        if (v.expediente_id === id) v.es_vigente = (v.id === versionId);
      });
    } else if (accion === 'MARCAR_FINAL') {
      version.es_version_final = true;
    } else if (accion === 'RENOMBRAR' && nuevo_nombre) {
      version.nombre_original = nuevo_nombre;
    }

    if (nota_version) version.nota_version = nota_version;

    saveProyectosState(state);
    res.json(version);
  } catch (error: any) {
    if (error instanceof ProjectGenerationError) return res.status(error.status).json({ error: error.message, code: error.code });
    res.status(500).json({ error: 'Error al actualizar versión', detail: error.message });
  }
};

// 4 & 5. Stream and Download Proyecto Version
export const streamProyectoVersion = async (req: Request, res: Response) => {
  try {
    const { id, versionId } = req.params;
    if (!await hasProjectCaseAccess(req, id)) return res.status(404).json({ error: 'Expediente no encontrado.' });
    const databaseVersion = (await loadDatabaseProjectVersions(id)).find(version => version.id === versionId);
    if (databaseVersion) {
      const buffer = await loadProjectVersionBuffer(databaseVersion);
      res.setHeader('Content-Type', databaseVersion.mime_type);
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(databaseVersion.nombre_original)}"`);
      return res.send(buffer);
    }
    const state = loadProyectosState();
    const version = state.versiones.find(v => v.id === versionId && v.expediente_id === id);

    if (!version) return res.status(404).json({ error: 'Versión del proyecto no encontrada' });

    const filePath = path.join(PROYECTOS_DIR, version.archivo_file);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'El archivo físico del proyecto no existe en almacenamiento' });
    }

    res.setHeader('Content-Type', version.mime_type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(version.nombre_original)}"`);
    fs.createReadStream(filePath).pipe(res);
  } catch (error: any) {
    res.status(500).json({ error: 'Error al visualizar proyecto', detail: error.message });
  }
};

export const downloadProyectoVersion = async (req: Request, res: Response) => {
  try {
    const { id, versionId } = req.params;
    if (!await hasProjectCaseAccess(req, id)) return res.status(404).json({ error: 'Expediente no encontrado.' });
    const databaseVersion = (await loadDatabaseProjectVersions(id)).find(version => version.id === versionId);
    if (databaseVersion) {
      const buffer = await loadProjectVersionBuffer(databaseVersion);
      res.setHeader('Content-Type', databaseVersion.mime_type);
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(databaseVersion.nombre_original)}"`);
      return res.send(buffer);
    }
    const state = loadProyectosState();
    const version = state.versiones.find(v => v.id === versionId && v.expediente_id === id);

    if (!version) return res.status(404).json({ error: 'Versión del proyecto no encontrada' });

    const filePath = path.join(PROYECTOS_DIR, version.archivo_file);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'El archivo físico del proyecto no existe en almacenamiento' });
    }

    res.download(filePath, version.nombre_original, (err) => {
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Error al descargar archivo del proyecto' });
      }
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Error al descargar proyecto', detail: error.message });
  }
};

// 6. ANALIZAR CON IA & GENERAR REPORTE WORD (.docx)
export const analizarProyectoConIA = async (req: Request, res: Response) => {
  let uploadedReportKey: string | null = null;
  try {
    const { id } = req.params;

    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    if (!await hasProjectCaseAccess(req, id)) return res.status(404).json({ error: 'Expediente no encontrado.' });
    const idempotencyKey = String(req.body?.idempotency_key || req.get('Idempotency-Key') || '').trim();
    if (!idempotencyKey || idempotencyKey.length > 140) return res.status(400).json({ error: 'La revisión con IA requiere una clave de idempotencia válida.', code: 'PROJECT_REVIEW_IDEMPOTENCY_INVALID' });
    const requestedVersion = typeof req.body?.project_version_id === 'string' ? req.body.project_version_id : undefined;
    const reviewInstructions = resolveProjectInstructions(req.body?.instructions).text;
    if (idempotencyKey) {
      const existing = await prisma.expedienteDocumento.findFirst({
        where: { organization_id: req.user!.organizationId, expediente_id: id, tipo_vinculo: 'REPORTE_IA_PROYECTO', idempotency_key: idempotencyKey },
        select: { documento_id: true },
      });
      if (existing) {
        const report = await projectRepository.getReport(id, existing.documento_id);
        if (report) {
          if (requestedVersion && report.record.proyecto_version_id !== requestedVersion) throw new ProjectGenerationError(409, 'PROJECT_CURRENT_VERSION_CHANGED', 'La clave de revisión corresponde a una versión diferente.');
          return res.status(200).json({ ...report.record, idempotent: true });
        }
      }
    }
    let userName = 'Usuario no identificado';

    if (userId) {
      const u = await prisma.user.findUnique({ where: { id: userId } });
      if (u) userName = `${u.nombre} ${u.apellido}`;
    }

    const exp = await prisma.expediente.findUnique({
      where: { id },
      include: {
        actos: { where: { estatus: 'ACTIVO', removed_at: null }, include: { tipo_acto: true }, orderBy: { created_at: 'asc' } },
        comparecientes: { where: { estatus: 'ACTIVO' }, include: { caracter: true, compareciente: { include: { personaFisica: true, personaMoral: true } } }, orderBy: { orden_comparecencia: 'asc' } },
        predios: { where: { estatus: 'ACTIVO' }, include: { predio: { include: { colindancias: true } } }, orderBy: { created_at: 'asc' } },
        requisitos_docs: true,
        movimientosFinancieros: true,
        expedienteDocumentos: {
          where: { estatus: 'ACTIVO' },
          include: { documento: true }
        }
      }
    });

    if (!exp) return res.status(404).json({ error: 'Expediente no encontrado' });

    const state = loadProyectosState();
    const databaseVersions = await loadDatabaseProjectVersions(id);
    const expVersiones = [
      ...databaseVersions,
      ...state.versiones.filter(v => v.expediente_id === id).map(version => ({ ...version, storage_backend: 'LOCAL_LEGACY' as const })),
    ].sort((a, b) => b.version_numero - a.version_numero);
    const vigente = expVersiones.find(v => v.es_vigente) || expVersiones[0];

    if (!vigente) {
      return res.status(400).json({ error: 'Debe existir un proyecto vigente para ejecutar el análisis con IA' });
    }
    if (requestedVersion && vigente.id !== requestedVersion) throw new ProjectGenerationError(409, 'PROJECT_CURRENT_VERSION_CHANGED', 'La versión vigente cambió. Recarga antes de revisar.');
    const currentProjectLink = exp.expedienteDocumentos.find((link) => link.tipo_vinculo === 'PROYECTO_ESCRITURA' && link.documento_id === vigente.id);
    const currentProjectMeta = projectMeta(currentProjectLink?.documento);
    const draftReview = currentProjectMeta.review_required_for_approval === true;
    if (draftReview && vigente.es_version_final) throw new ProjectGenerationError(409, 'PROJECT_VALIDATED_REOPEN_REQUIRED', 'El proyecto ya está aprobado. Reabre un ciclo antes de iniciar otra revisión.');
    const requestedSources: unknown = req.body?.source_document_ids;
    if (draftReview && requestedSources !== undefined && (!Array.isArray(requestedSources) || requestedSources.length > 50 || requestedSources.some((value) => typeof value !== 'string'))) {
      throw new ProjectGenerationError(400, 'PROJECT_SOURCES_INVALID', 'Elige hasta 50 documentos fuente vigentes del expediente.');
    }
    const sourceIds = draftReview && Array.isArray(requestedSources) ? new Set<string>(requestedSources) : null;
    const reviewableSource = (link: typeof exp.expedienteDocumentos[number]) =>
      link.documento.estatus !== 'RECHAZADO' && !['PROYECTO_ESCRITURA', 'REPORTE_IA_PROYECTO', 'MACHOTE_PROYECTO_EXCEPCIONAL'].includes(link.documento.tipo);
    if (sourceIds && [...sourceIds].some((sourceId) => !exp.expedienteDocumentos.some((link) => link.documento_id === sourceId && reviewableSource(link)))) {
      throw new ProjectGenerationError(403, 'PROJECT_SOURCE_ACCESS_DENIED', 'La revisión sólo admite documentos fuente vigentes de este expediente.');
    }

    const reviewLinks = sourceIds
      ? exp.expedienteDocumentos.filter((link) => sourceIds.has(link.documento_id) && reviewableSource(link))
      : exp.expedienteDocumentos.filter(isDefaultProjectSource);
    const docsActivos = reviewLinks
      .map(vinculo => vinculo.documento)
      .filter(documento => documento.estatus !== 'RECHAZADO');
    if (docsActivos.length === 0) {
      return res.status(400).json({ error: 'La revisión requiere al menos un documento fuente vigente. Vincula una fuente de respaldo antes de intentar nuevamente.', code: 'PROJECT_REVIEW_SOURCE_REQUIRED' });
    }

    const [projectBuffer, templateBaseline] = await Promise.all([
      loadProjectVersionBuffer(vigente),
      vigente.storage_backend === 'SUPABASE'
        ? loadProjectTemplateBaseline(req.user!.organizationId, id, vigente.id)
        : Promise.resolve(null),
    ]);
    const projectChecksum = createHash('sha256').update(projectBuffer).digest('hex');
    if (draftReview && (!currentProjectLink?.documento.checksum_sha256 || currentProjectLink.documento.checksum_sha256 !== projectChecksum)) {
      throw new ProjectGenerationError(409, 'PROJECT_REVIEW_CHECKSUM_MISMATCH', 'No se pudo verificar la integridad del borrador; no se inició la revisión.');
    }

    const documentosParaIA: DocumentoParaExtraccion[] = [];
    const documentosNoDescargados: string[] = [];
    for (const documento of docsActivos) {
      try {
        const localPath = path.join(DOCS_DIR, documento.storage_key);
        const buffer = fs.existsSync(localPath)
          ? fs.readFileSync(localPath)
          : await downloadFile(documento.storage_key);
        documentosParaIA.push({
          buffer,
          mimeType: documento.mime_type,
          tipoDocumento: documento.tipo,
          documentoId: documento.id,
          nombreOriginal: documento.nombre_original
        });
      } catch {
        documentosNoDescargados.push(documento.nombre_original);
      }
    }

    if (documentosParaIA.length === 0) {
      return res.status(400).json({
        error: 'No fue posible descargar ningún documento fuente para ejecutar la revisión con IA'
      });
    }

    const legalEvidence = await retrieveProjectLegalEvidence(
      { id: userId, organizationId: req.user!.organizationId },
      exp.actos, exp.descripcion, new Date().toISOString().slice(0, 10),
    ).catch(() => ({ status: 'INSUFFICIENT_FOUNDATION', message: INSUFFICIENT_LEGAL_FOUNDATION, evidence: [], internal_reasoning: null }));
    const resultadoIA = await analizarProyectoNotarialConOpenAI(
      {
        buffer: projectBuffer,
        mimeType: vigente.mime_type,
        tipoDocumento: 'PROYECTO_ESCRITURA',
        documentoId: vigente.id,
        nombreOriginal: vigente.nombre_original
      },
      documentosParaIA,
      {
        expediente: { folio: exp.numero_pravia, descripcion: exp.descripcion, cliente: exp.cliente_alias, valor_operacion: exp.valor_operacion?.toString() || null },
        actos: exp.actos.map((acto) => ({ id: acto.id, nombre: acto.tipo_acto.nombre, estatus: acto.estatus })),
        uso_del_machote: vigente.template_use || null,
        comparecientes: exp.comparecientes.map((link) => ({
          id: link.compareciente.id,
          nombre: link.compareciente.nombre_busqueda,
          tipo_persona: link.compareciente.tipo_persona,
          caracter: link.caracter.nombre,
          rfc: link.compareciente.personaFisica?.rfc || link.compareciente.personaMoral?.rfc || null,
          curp: link.compareciente.personaFisica?.curp || null,
        })),
        predios: exp.predios.map((link) => ({
          id: link.predio.id,
          apodo: link.predio.apodo,
          direccion: link.predio.ubicacion_texto,
          clave_catastral: link.predio.clave_catastral,
          cuenta_predial: link.predio.cuenta_predial,
          folio_real: link.predio.folio_real,
          superficie_terreno_m2: link.predio.superficie_terreno_m2?.toString() || null,
          superficie_construccion_m2: link.predio.superficie_construccion_m2?.toString() || null,
          colindancias: link.predio.colindancias,
        })),
        biblioteca_juridica: legalEvidence,
        indicaciones: reviewInstructions,
      },
      templateBaseline ? {
        buffer: templateBaseline.buffer,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        tipoDocumento: 'MACHOTE_ORIGEN',
        documentoId: vigente.template_version_id || 'MACHOTE_ORIGEN',
        nombreOriginal: templateBaseline.name,
      } : undefined,
      {
        actor: { userId: req.user!.id, organizationId: req.user!.organizationId, membershipId: req.user!.membershipId,
          role: req.user!.rol, permissions: req.user!.permissions, scope: req.user!.scope, sessionId: req.user!.sessionId },
        idempotencyKey: `project-review:${createHash('sha256').update(JSON.stringify([id, vigente.id, idempotencyKey])).digest('hex')}`,
        traceId: req.correlationId || idempotencyKey,
      },
    );

    const deterministicObservations = templateBaseline
      ? await reviewProjectAgainstTemplate(projectBuffer, templateBaseline.buffer, exp.valor_operacion?.toString(), templateBaseline.name, templateBaseline.authorizedTemplateTargets)
      : [];
    const deterministicTemplateIntegrity = templateBaseline && templateBaseline.authorizedTemplateTargets.length
      ? await verifyLiteralProjectTemplateIntegrity(projectBuffer, templateBaseline.buffer, templateBaseline.authorizedTemplateTargets)
      : null;
    if (deterministicTemplateIntegrity?.status === 'PASS') {
      resultadoIA.areas_revision = resultadoIA.areas_revision.map((area) => (
        (area.area === 'CLAUSULAS_ELIMINADAS' || area.area === 'TEXTO_FIJO') && area.estado === 'NO_VERIFICABLE'
          ? {
              ...area,
              estado: 'REVISADO_SIN_HALLAZGOS',
              resumen: `Comprobación determinista aprobada: ${deterministicTemplateIntegrity.checkedParagraphs} párrafos fijos conservaron posición, texto y estilo; ${deterministicTemplateIntegrity.authorizedParagraphs} párrafos sólo contienen sustituciones autorizadas.`,
              hallazgos: 0,
            }
          : area
      ));
    }
    const deterministicCategories = new Set(deterministicObservations.map((observation) => observation.tipo_discrepancia));
    const mergedObservations = [
      ...deterministicObservations,
      ...resultadoIA.observaciones.filter((observation) => !deterministicCategories.has(observation.tipo_discrepancia as any)),
    ];
    const observaciones = normalizeProjectionObservations(mergedObservations);
    const documentosNoLeidos = Array.from(new Set([
      ...documentosNoDescargados,
      ...resultadoIA.documentos_no_leidos
    ]));

    const reportFileName = `Observaciones_IA_Expediente_${exp.numero_pravia.replace(/[^a-zA-Z0-9]/g, '_')}_V${vigente.version_numero}.docx`;
    const reportBuffer = await buildProjectionReviewReport({
      folio: exp.numero_pravia, projectName: `V${vigente.version_numero} — ${vigente.nombre_original}`, requestedBy: userName,
      summary: resultadoIA.resumen_ejecutivo, observations: observaciones, areas: resultadoIA.areas_revision,
      unread: documentosNoLeidos, sourceCount: documentosParaIA.length - resultadoIA.documentos_no_leidos.length,
      totalSourceCount: docsActivos.length, legalFoundation: legalEvidence.evidence.length
        ? legalEvidence.evidence.map((item: any) => `${item.inventory_code} · ${item.title} · ${item.label}`).join('; ')
        : INSUFFICIENT_LEGAL_FOUNDATION,
    });
    assertPersistentProjectStorage();
    uploadedReportKey = `organizations/${req.user!.organizationId}/documentos/expedientes/${id}/reportes-ia/${crypto.randomUUID()}_${reportFileName}`;
    await uploadFile(reportBuffer, uploadedReportKey, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const reportName = `Observaciones IA - Expediente ${exp.numero_pravia.replace('EXP-', '')} - Proyecto V${vigente.version_numero}.docx`;
    const persistedResult = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:proyecto-version:${id}`}))`);
      if (idempotencyKey) {
        const existing = await tx.expedienteDocumento.findFirst({
          where: { organization_id: req.user!.organizationId, expediente_id: id, tipo_vinculo: 'REPORTE_IA_PROYECTO', idempotency_key: idempotencyKey },
          include: { documento: true },
        });
        if (existing) {
          if ((existing.documento.datos_extraidos as any)?.reporte_ia_proyecto?.proyecto_version_id !== vigente.id) throw new ProjectGenerationError(409, 'PROJECT_CURRENT_VERSION_CHANGED', 'La clave de revisión corresponde a otra versión.');
          return { document: existing.documento, idempotent: true };
        }
      }
      const activeProject = vigente.storage_backend === 'SUPABASE' ? await tx.expedienteDocumento.findFirst({
        where: { organization_id: req.user!.organizationId, expediente_id: id, documento_id: vigente.id, tipo_vinculo: 'PROYECTO_ESCRITURA', estatus: 'ACTIVO' },
        include: { documento: true },
      }) : null;
      if (vigente.storage_backend === 'SUPABASE' && (!activeProject || (draftReview && activeProject.documento.checksum_sha256 !== projectChecksum))) {
        throw new ProjectGenerationError(409, 'PROJECT_CURRENT_VERSION_CHANGED', 'La versión vigente cambió durante la revisión. No se aplicó el reporte a otra versión.');
      }
      if (draftReview && activeProject?.document_role === 'DEFINITIVE_DEED') {
        throw new ProjectGenerationError(409, 'PROJECT_VALIDATED_REOPEN_REQUIRED', 'La versión ya se aprobó; el reporte no se sustituyó.');
      }
      await tx.expedienteDocumento.updateMany({
        where: { organization_id: req.user!.organizationId, expediente_id: id, tipo_vinculo: 'REPORTE_IA_PROYECTO', estatus: 'ACTIVO' },
        data: { estatus: 'SUSTITUIDO', inactivado_at: new Date(), inactivado_por_id: userId, motivo_inactivacion: 'Sustituido por un reporte de revisión más reciente' },
      });
      const document = await tx.documento.create({ data: {
        organization_id: req.user!.organizationId,
        nombre_original: reportName,
        nombre_interno: uploadedReportKey!,
        storage_key: uploadedReportKey!,
        tipo: 'REPORTE_IA_PROYECTO',
        categoria: 'PROYECTO',
        mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size_bytes: reportBuffer.length,
        checksum_sha256: createHash('sha256').update(reportBuffer).digest('hex'),
        subido_por_id: userId,
        expediente_id: id,
        estatus: 'VIGENTE',
        observaciones: `Revisión IA del proyecto V${vigente.version_numero}; requiere revisión humana.`,
        datos_extraidos: { reporte_ia_proyecto: {
          proyecto_version_id: vigente.id,
          proyecto_version_numero: vigente.version_numero,
          project_checksum: projectChecksum,
          documentos_analizados_count: Math.max(0, documentosParaIA.length - resultadoIA.documentos_no_leidos.length),
          documentos_totales_count: docsActivos.length,
          documentos_no_leidos: documentosNoLeidos,
          areas_revision: JSON.parse(JSON.stringify(resultadoIA.areas_revision)) as Prisma.InputJsonValue,
          template_integrity: deterministicTemplateIntegrity ? JSON.parse(JSON.stringify(deterministicTemplateIntegrity)) as Prisma.InputJsonValue : null,
          legal_evidence: JSON.parse(JSON.stringify(legalEvidence)) as Prisma.InputJsonValue,
          observaciones: JSON.parse(JSON.stringify(observaciones)) as Prisma.InputJsonValue,
          solicitado_por: userName,
        } },
      } });
      await tx.expedienteDocumento.create({ data: {
        organization_id: req.user!.organizationId, expediente_id: id, documento_id: document.id, tipo_vinculo: 'REPORTE_IA_PROYECTO',
        creado_por_id: userId, estatus: 'ACTIVO', observaciones: `Reporte IA sobre proyecto V${vigente.version_numero}`,
        origen: 'EXPEDIENTE', source_entity_type: 'EXPEDIENTE', source_entity_id: id,
        source_context: 'REPORTE_IA_PROYECTO', source_key: `EXPEDIENTE:EXPEDIENTE:${id}:${document.id}:REPORTE_IA_PROYECTO`,
        document_version: `REPORTE_IA_PROYECTO:V${vigente.version_numero}`,
        provenance: { origin: 'EXPEDIENTE', project_version: vigente.version_numero, project_document_id: vigente.id, project_checksum: projectChecksum, ai_report: true },
        idempotency_key: idempotencyKey || null,
      } });
      if (draftReview && activeProject) {
        const existingMetadata = activeProject.documento.datos_extraidos as Prisma.JsonObject;
        const nextMetadata = {
          ...projectMeta(activeProject.documento),
          nota_version: `V${vigente.version_numero} · revisión IA completada; requiere confirmación humana`,
          review_status: 'COMPLETED', mandatory_review_completed: true,
          reviewed_checksum: projectChecksum, review_report_document_id: document.id,
          critical_count: observaciones.filter((item) => item.categoria === 'CRÍTICAS').length,
        };
        await tx.documento.update({
          where: { id: vigente.id },
          data: { datos_extraidos: { ...existingMetadata, proyecto: nextMetadata } },
        });
      }
      return { document, idempotent: false };
    }, { maxWait: 10_000, timeout: 30_000 });
    const reportDocument = persistedResult.document;
    if (persistedResult.idempotent && uploadedReportKey) await deleteFile(uploadedReportKey).catch(() => undefined);
    uploadedReportKey = null;
    const persistentReport = await projectRepository.getReport(id, reportDocument.id);
    const reportRecord = persistentReport?.record;
    if (!reportRecord || reportRecord.id !== reportDocument.id) throw new Error('No fue posible verificar el reporte persistido.');

    // Audit activity
    if (userId && !persistedResult.idempotent) {
      await prisma.expedienteActividad.create({
        data: {
          organization_id: req.user!.organizationId,
          expediente_id: id,
          tipo: 'DOCUMENTO',
          titulo: `Análisis de Inteligencia Artificial Ejecutado`,
          descripcion: `Proyecto V${vigente.version_numero} comparado con OpenAI contra ${documentosParaIA.length} documentos. ${observaciones.length} observaciones generadas.`,
          usuario_id: userId
        }
      });
    }

    res.status(persistedResult.idempotent ? 200 : 201).json({ ...reportRecord, idempotent: persistedResult.idempotent });
  } catch (error: any) {
    if (uploadedReportKey) await deleteFile(uploadedReportKey).catch(() => undefined);
    console.error(JSON.stringify({
      type: 'project_ai_review_failed',
      level: 'error',
      expediente_id: req.params.id,
      correlation_id: req.correlationId,
      error_name: error instanceof Error ? error.name : 'UnknownError',
      error_code: error?.code || 'AI_PROJECT_REVIEW_FAILED',
      error_message: error instanceof Error ? error.message : 'Fallo desconocido en revisión de proyecto',
    }));
    const status = error instanceof PlatformDomainError || error instanceof ProjectGenerationError ? error.status : 500;
    res.status(status).json({ error: status >= 500 ? 'Error al ejecutar análisis de IA' : error.message, detail: error.message, code: error.code || 'AI_PROJECT_REVIEW_FAILED' });
  }
};

// 7 & 8. Stream and Download IA Report
export const streamIAReport = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!await hasProjectCaseAccess(req, id)) return res.status(404).json({ error: 'Expediente no encontrado.' });
    const persistent = await projectRepository.loadLatestReportBuffer(id);
    if (persistent) {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(persistent.record.nombre_reporte)}"`);
      return res.send(persistent.buffer);
    }
    const state = loadProyectosState();
    const reportesExp = state.reportes.filter(r => r.expediente_id === id);
    const reporte = reportesExp.length > 0 ? reportesExp[reportesExp.length - 1] : null;

    if (!reporte) return res.status(404).json({ error: 'No existe un reporte de IA para este expediente' });

    const filePath = path.join(REPORTES_DIR, reporte.archivo_reporte_file);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'El archivo físico del reporte IA no existe' });
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(reporte.nombre_reporte)}"`);
    fs.createReadStream(filePath).pipe(res);
  } catch (error: any) {
    res.status(500).json({ error: 'Error al visualizar reporte IA', detail: error.message });
  }
};

export const downloadIAReport = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!await hasProjectCaseAccess(req, id)) return res.status(404).json({ error: 'Expediente no encontrado.' });
    const persistent = await projectRepository.loadLatestReportBuffer(id);
    if (persistent) {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(persistent.record.nombre_reporte)}"`);
      return res.send(persistent.buffer);
    }
    const state = loadProyectosState();
    const reportesExp = state.reportes.filter(r => r.expediente_id === id);
    const reporte = reportesExp.length > 0 ? reportesExp[reportesExp.length - 1] : null;

    if (!reporte) return res.status(404).json({ error: 'No existe un reporte de IA para este expediente' });

    const filePath = path.join(REPORTES_DIR, reporte.archivo_reporte_file);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'El archivo físico del reporte IA no existe' });
    }

    res.download(filePath, reporte.nombre_reporte, (err) => {
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Error al descargar reporte de IA' });
      }
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Error al descargar reporte de IA', detail: error.message });
  }
};

// 9. GENERAR Y DESCARGAR ARCHIVO ZIP POR CARPETA O VISTA GENERAL TODAS (PULL REAL BINARIES)
export const downloadCarpetaZip = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const carpetaQuery = (req.query.carpeta as string) || 'Todas';

    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });

    const exp = await prisma.expediente.findUnique({
      where: { id },
      include: {
        expedienteDocumentos: {
          where: { estatus: 'ACTIVO' },
          include: { documento: true }
        },
        requisitos_docs: true
      }
    });

    if (!exp) return res.status(404).json({ error: 'Expediente no encontrado' });

    // Map active documents from expedienteDocumentos or fallback to requisitos_docs
    const allDocs = (exp.expedienteDocumentos && exp.expedienteDocumentos.length > 0)
      ? exp.expedienteDocumentos.map((ed: any) => ({
          id: ed.documento?.id || ed.id,
          nombre: ed.documento?.nombre_original || ed.nombre,
          storage_key: ed.documento?.storage_key || ed.documento?.nombre_interno,
          carpeta: ed.tipo_vinculo || 'Administrativo'
        }))
      : (exp.requisitos_docs || []).map((rd: any) => {
          const match = rd.observaciones?.match(/\[Carpeta: (.*?)\]/);
          return {
            id: rd.id,
            nombre: rd.nombre,
            storage_key: null,
            carpeta: (match && match[1]) ? match[1] : (rd.carpeta || 'Administrativo')
          };
        });

    const getDocContent = async (storageKey: string | null, documentName: string): Promise<Buffer> => {
      if (!storageKey) {
        const missingError: any = new Error(`El documento "${documentName}" no tiene un archivo vinculado.`);
        missingError.code = 'DOCUMENTO_NO_DISPONIBLE';
        throw missingError;
      }

      const docsDir = path.join(__dirname, '../../uploads/documentos');
      const localPath = path.join(docsDir, storageKey);
      if (fs.existsSync(localPath)) return fs.readFileSync(localPath);

      try {
        return await downloadFile(storageKey);
      } catch (storageError: any) {
        const missingError: any = new Error(`No se encontró el archivo físico de "${documentName}" en el almacenamiento.`);
        missingError.code = 'DOCUMENTO_NO_DISPONIBLE';
        missingError.cause = storageError;
        throw missingError;
      }
    };

    const zip = new JSZip();
    const usedNamesInFolder: Record<string, number> = {};

    if (carpetaQuery === 'Todas') {
      const rootFolderName = `Expediente_${exp.numero_pravia.replace('EXP-', '')}`;
      const rootFolder = zip.folder(rootFolderName)!;

      for (const doc of allDocs) {
        const folderName = doc.carpeta || 'Administrativo';
        const folderZip = rootFolder.folder(folderName)!;

        let filename = path.basename(doc.nombre || `documento_${doc.id}`);
        if (!path.extname(filename)) filename = `${filename}.bin`;
        const keyName = `${folderName}_${filename}`;
        if (usedNamesInFolder[keyName]) {
          usedNamesInFolder[keyName]++;
          const ext = path.extname(filename);
          const base = path.basename(filename, ext);
          filename = `${base} (${usedNamesInFolder[keyName]})${ext || '.pdf'}`;
        } else {
          usedNamesInFolder[keyName] = 1;
        }

        const fileBuffer = await getDocContent(doc.storage_key, doc.nombre);
        folderZip.file(filename, fileBuffer);
      }

      const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });

      if (userId) {
        await prisma.expedienteActividad.create({
          data: {
            organization_id: req.user!.organizationId,
            expediente_id: id,
            tipo: 'DOCUMENTO',
            titulo: `Descarga de Expediente Completo en ZIP`,
            descripcion: `Archivo: "${rootFolderName}.zip"`,
            usuario_id: userId
          }
        });
      }

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${rootFolderName}.zip"`);
      return res.send(zipBuffer);
    } else {
      const docsInFolder = allDocs.filter(d => (d.carpeta || 'Administrativo') === carpetaQuery);
      if (docsInFolder.length === 0) {
        return res.status(400).json({ error: `La carpeta "${carpetaQuery}" no contiene documentos activos` });
      }

      const folderZip = zip.folder(carpetaQuery)!;

      for (const doc of docsInFolder) {
        let filename = path.basename(doc.nombre || `documento_${doc.id}`);
        if (!path.extname(filename)) filename = `${filename}.bin`;
        if (usedNamesInFolder[filename]) {
          usedNamesInFolder[filename]++;
          const ext = path.extname(filename);
          const base = path.basename(filename, ext);
          filename = `${base} (${usedNamesInFolder[filename]})${ext || '.pdf'}`;
        } else {
          usedNamesInFolder[filename] = 1;
        }

        const fileBuffer = await getDocContent(doc.storage_key, doc.nombre);
        folderZip.file(filename, fileBuffer);
      }

      const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });

      if (userId) {
        await prisma.expedienteActividad.create({
          data: {
            organization_id: req.user!.organizationId,
            expediente_id: id,
            tipo: 'DOCUMENTO',
            titulo: `Descarga de Carpeta "${carpetaQuery}" en ZIP`,
            descripcion: `Contiene ${docsInFolder.length} documento(s)`,
            usuario_id: userId
          }
        });
      }

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(carpetaQuery)}.zip"`);
      return res.send(zipBuffer);
    }
  } catch (error: any) {
    const status = error.code === 'DOCUMENTO_NO_DISPONIBLE' ? 409 : 500;
    res.status(status).json({ error: 'Error al generar archivo ZIP de la carpeta', detail: error.message });
  }
};

// 10. MATRIZ DE DATOS DETECTADOS PARA EL PROYECTO
export const getDatosDetectadosMatrix = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const exp = await prisma.expediente.findUnique({
      where: { id },
      include: {
        actos: { where: { estatus: 'ACTIVO', removed_at: null }, include: { tipo_acto: true }, orderBy: { created_at: 'asc' } },
        notaria: true,
        cotizacion: {
          include: { prospecto: true }
        },
        comparecientes: {
          include: {
            caracter: true,
            compareciente: {
              include: {
                personaFisica: true,
                personaMoral: true
              }
            }
          }
        },
        expedienteDocumentos: {
          include: { documento: true }
        }
      }
    });

    if (!exp) return res.status(404).json({ error: 'Expediente no encontrado' });

    // Helper para obtener nombre legible de compareciente
    const getNombreCompareciente = (compObj: any) => {
      if (!compObj || !compObj.compareciente) return '';
      const { personaMoral, personaFisica, nombre_busqueda } = compObj.compareciente;
      if (personaMoral?.razon_social) return personaMoral.razon_social;
      if (personaFisica?.nombre_completo_calculado) return personaFisica.nombre_completo_calculado;
      return nombre_busqueda || '';
    };

    // 1. Extraer comprador real
    const compradorComp = exp.comparecientes.find(c =>
      c.caracter?.clave === 'PARTE_COMPRADORA' ||
      c.caracter?.nombre?.toUpperCase().includes('COMPRADOR')
    );
    const compradorNombre = compradorComp
      ? getNombreCompareciente(compradorComp)
      : (exp.cotizacion?.prospecto?.nombre || exp.cliente_alias || '[PENDIENTE DE CONFIRMAR]');

    const compradorFuente = compradorComp
      ? 'Compareciente Registrado en Expediente'
      : (exp.cotizacion?.prospecto ? 'Prospecto vinculado a la cotización' : 'Expediente Maestro');

    // 2. Extraer vendedor real
    const vendedorComp = exp.comparecientes.find(c =>
      c.caracter?.clave === 'PARTE_VENDEDORA' ||
      c.caracter?.nombre?.toUpperCase().includes('VENDEDOR')
    );
    const vendedorNombre = vendedorComp
      ? getNombreCompareciente(vendedorComp)
      : '[PENDIENTE DE CONFIRMAR]';

    const vendedorFuente = vendedorComp
      ? 'Compareciente Registrado en Expediente'
      : 'Falta Registrar Compareciente Vendedor';

    // 3. Documentos reales del expediente
    const predialDoc = exp.expedienteDocumentos.find(d => d.documento.nombre_original.toLowerCase().includes('predial'));
    const escDoc = exp.expedienteDocumentos.find(d => d.documento.nombre_original.toLowerCase().includes('esc'));
    const cotDoc = exp.expedienteDocumentos.find(d => d.documento.nombre_original.toLowerCase().includes('cotizacion'));

    const getDatoExtraido = (vinculo: any, claves: string[]) => {
      const datos = vinculo?.documento?.datos_extraidos;
      if (!datos || typeof datos !== 'object') return null;
      for (const clave of claves) {
        const valor = (datos as any)[clave];
        if (valor !== undefined && valor !== null && String(valor).trim()) return String(valor).trim();
      }
      return null;
    };

    const cuentaPredial = getDatoExtraido(predialDoc, ['cuenta_predial', 'cuentaPredial', 'clave_catastral']);
    const superficie = getDatoExtraido(escDoc, ['superficie_privativa', 'superficie', 'metros_cuadrados']);
    const notariaNombre = exp.notaria?.nombre || '[PENDIENTE DE ASIGNAR]';
    const tipoActoNombre = exp.actos[0]?.tipo_acto.nombre || exp.cotizacion?.prospecto?.tipo_acto || '[PENDIENTE DE CONFIRMAR]';
    
    const totalPrecioNum = exp.valor_operacion || exp.cotizacion?.total_cliente;
    const totalPrecioStr = totalPrecioNum
      ? `$${Number(totalPrecioNum).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`
      : '[PENDIENTE DE CONFIRMAR]';

    const matrix = [
      {
        campo: 'tipo_acto',
        etiqueta: 'Tipo de Acto',
        valor_detectado: tipoActoNombre,
        fuente: 'Expediente Maestro / Prospecto',
        confianza: 'Alta',
        estatus: 'CONFIRMADO',
        obligatorio: true
      },
      {
        campo: 'notaria',
        etiqueta: 'Notaría Pública',
        valor_detectado: notariaNombre,
        fuente: exp.notaria ? 'Notaría asignada al expediente' : 'Falta asignar notaría',
        confianza: exp.notaria ? 'Alta' : 'Pendiente',
        estatus: exp.notaria ? 'CONFIRMADO' : 'PENDIENTE',
        obligatorio: true
      },
      {
        campo: 'vendedor',
        etiqueta: 'Vendedor / Transmitente',
        valor_detectado: vendedorNombre,
        fuente: vendedorFuente,
        confianza: vendedorComp ? 'Alta' : 'Pendiente',
        estatus: vendedorComp ? 'CONFIRMADO' : 'PENDIENTE',
        obligatorio: true
      },
      {
        campo: 'comprador',
        etiqueta: 'Comprador / Adquirente',
        valor_detectado: compradorNombre,
        fuente: compradorFuente,
        confianza: compradorComp ? 'Alta' : 'Pendiente',
        estatus: compradorComp ? 'CONFIRMADO' : 'PENDIENTE',
        obligatorio: true
      },
      {
        campo: 'cuenta_predial',
        etiqueta: 'Cuenta Predial',
        valor_detectado: cuentaPredial || '[PENDIENTE DE EXTRAER]',
        fuente: predialDoc ? `Documento disponible: ${predialDoc.documento.nombre_original}` : 'Falta documento predial',
        confianza: cuentaPredial ? 'Alta' : 'Pendiente',
        estatus: cuentaPredial ? 'CONFIRMADO' : 'PENDIENTE',
        obligatorio: true
      },
      {
        campo: 'superficie',
        etiqueta: 'Superficie Privativa',
        valor_detectado: superficie || '[PENDIENTE DE EXTRAER]',
        fuente: escDoc ? `Documento disponible: ${escDoc.documento.nombre_original}` : 'Falta escritura o antecedente',
        confianza: superficie ? 'Alta' : 'Pendiente',
        estatus: superficie ? 'CONFIRMADO' : 'PENDIENTE',
        obligatorio: true
      },
      {
        campo: 'precio',
        etiqueta: 'Precio de Operación',
        valor_detectado: totalPrecioStr,
        fuente: cotDoc ? `Documento: ${cotDoc.documento.nombre_original}` : 'Expediente / cotización vinculada',
        confianza: totalPrecioNum ? 'Alta' : 'Pendiente',
        estatus: totalPrecioNum ? 'CONFIRMADO' : 'PENDIENTE',
        obligatorio: true
      },
      {
        campo: 'folio_real',
        etiqueta: 'Folio Real / Registro',
        valor_detectado: '[PENDIENTE DE CONFIRMAR]',
        fuente: 'Falta Certificado de Gravamen',
        confianza: 'Pendiente',
        estatus: 'PENDIENTE',
        obligatorio: false
      },
      {
        campo: 'estado_civil',
        etiqueta: 'Estado Civil Comprador',
        valor_detectado: '[PENDIENTE DE CONFIRMAR]',
        fuente: 'Falta Identificación / Acta de Nacimiento',
        confianza: 'Pendiente',
        estatus: 'PENDIENTE',
        obligatorio: false
      }
    ];

    res.json({ expediente_id: id, numero_pravia: exp.numero_pravia, matriz: matrix });
  } catch (error: any) {
    res.status(500).json({ error: 'Error al obtener matriz de datos detectados', detail: error.message });
  }
};
