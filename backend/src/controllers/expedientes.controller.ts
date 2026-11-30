import { Request, Response } from 'express';
import { DOCUMENT_UPLOAD_MAX_BYTES } from '../config/uploadLimits';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { ExpedienteEstatus, TipoMovimiento, NaturalezaMovimiento, DocEstatus, DocCategoria, Prisma, TareaExternaEstatus, TipoTareaExterna } from '@prisma/client';
import { ExpedienteWorkflowService, TransicionPayload } from '../services/expedienteWorkflow.service';
import { calculateExpedienteProgress } from '../services/expedienteProgress.service';
import { downloadFile, uploadFile, deleteFile } from '../services/supabase.service';
import prisma from '../config/prisma';
import { CotizacionConversionService } from '../services/cotizacionConversion.service';
import { CotizacionBusinessError, evaluateConversionEligibility } from '../domain/cotizacionWorkflow';
import { QuoteContractError } from '../domain/cotizacionContract';
import { quoteClientName } from '../domain/quoteIdentity';
import {
  EXPEDIENTE_STATUS_LABELS,
  ExpedienteWorkflowError,
  resolveFrozenWorkflowTransitions,
} from '../domain/expedienteWorkflow';
import {
  FinancialLedgerError,
  normalizeFinancialCategory,
  validateMovementSemantics,
} from '../domain/financialLedger';
import { expedienteAccessWhere } from '../middleware/auth.middleware';
import { activeOrganizationMembershipWhere } from '../auth/organizationMembership';
import { canAccessCotizacion, cotizacionObjectWhere } from '../services/objectAccess.service';
import { complianceAttention, complianceLabel, macrophaseForStatus, parseExpedienteQuery } from '../domain/expedienteReadModel';
import { ExpedienteReadService } from '../services/expedienteRead.service';
import { buildExpedienteReadiness } from '../services/expedienteReadiness.service';
import { calculateFinanceAggregates, legacyFinanceAllocations, type EconomicNature } from '../domain/financeCore';
import { ExpedienteDocumentAppendixError } from '../services/expedienteDocumentAppendix.service';
import { ExpedienteArtifactsService } from '../services/expedienteArtifacts.service';
import { ComplianceH6Service } from '../services/complianceH6.service';
import { ExpedienteActoError, ExpedienteActosService, type ExpedienteActoCommand } from '../services/expedienteActos.service';
import { canonicalUploadedDocumentMime } from '../services/documentUploadValidation';
import { expedienteClientName } from '../domain/expedienteClient';

const cotizacionConversionService = new CotizacionConversionService(prisma);
const expedienteReadService = new ExpedienteReadService(prisma);
const expedienteActosService = new ExpedienteActosService(prisma);

async function assertRequestExpedienteScope(req: Request, expedienteId: string) {
  if (!req.user) throw new ExpedienteUpdateError('Inicia sesión para continuar.', 'AUTH_REQUIRED', 401);
  const scoped = await prisma.expediente.findFirst({
    where: { id: expedienteId, archived_at: null, ...expedienteAccessWhere(req.user) },
    select: { id: true, estatus: true, version: true },
  });
  if (!scoped) throw new ExpedienteUpdateError('No tienes acceso a este expediente.', 'EXPEDIENTE_ACCESS_DENIED', 403);
  return scoped;
}

const immutableAppendixStatuses = new Set<ExpedienteEstatus>([
  'FIRMADO',
  'POST_FIRMA',
  'LISTO_ENTREGA',
  'ENTREGADO',
]);

async function assertMutableDocumentAppendix(req: Request, expedienteId: string) {
  const expediente = await assertRequestExpedienteScope(req, expedienteId);
  if (immutableAppendixStatuses.has(expediente.estatus)) {
    throw new ExpedienteUpdateError(
      'El apéndice documental quedó congelado al firmar. No puede modificarse desde este flujo.',
      'EXP004_APPENDIX_FROZEN',
      409,
    );
  }
  return expediente;
}

async function resolveNextFrozenStage(expedienteId: string, target: ExpedienteEstatus) {
  const current = await prisma.expediente.findUnique({
    where: { id: expedienteId },
    select: { flujoVersion: { select: { etapas_json: true } }, etapaActual: { select: { orden_snapshot: true } } },
  });
  const stages = Array.isArray(current?.flujoVersion?.etapas_json)
    ? current.flujoVersion.etapas_json as Array<Record<string, any>>
    : [];
  const stage = stages
    .filter((candidate) => String(candidate.estado || candidate.estado_general_relacionado || '') === target
      && Number(candidate.orden || 0) > (current?.etapaActual?.orden_snapshot || 0))
    .sort((a, b) => Number(a.orden || 0) - Number(b.orden || 0))[0];
  return stage?.clave ? String(stage.clave) : undefined;
}

function parseOperationalDate(value: unknown, label: string, required = false) {
  if (!value && !required) return undefined;
  const parsed = new Date(String(value || ''));
  if (Number.isNaN(parsed.getTime())) throw new ExpedienteUpdateError(`${label} no es válida.`, 'EXPEDIENTE_DATE_INVALID');
  return parsed;
}

class ExpedienteUpdateError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

// 1. Listar Expedientes con Filtros y Paginación
export const getExpedientes = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Inicia sesión para continuar.', code: 'AUTH_REQUIRED' });
    return res.json(await expedienteReadService.list(req.user, parseExpedienteQuery(req.query)));
  } catch (error: any) {
    res.status(500).json({ error: 'No pudimos cargar los expedientes.', code: 'EXPEDIENTE_LIST_FAILED' });
  }
};

export const getEligibleCotizacionesForExpediente = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Inicia sesión para continuar.', code: 'AUTH_REQUIRED' });
    const cotizaciones = await prisma.cotizacion.findMany({
      where: { ...cotizacionObjectWhere(req.user), expediente: null },
      include: {
        prospecto: { select: { id: true, nombre: true, tipo_acto: true, email: true, telefono: true } },
        solicitante_formal: { select: { nombre_busqueda: true } },
        actos: { select: { tipo_acto: { select: { nombre: true } } }, orderBy: { orden: 'asc' } },
        notaria: { select: { id: true, nombre: true, numero_notaria: true, municipio: true } },
        creada_por: { select: { id: true, nombre: true, apellido: true } },
        versiones: { orderBy: { version: 'desc' } },
        pagos: {
          where: { categoria_ingreso: 'ANTICIPO_NOTARIA' },
          select: { id: true, monto: true, estatus: true, categoria_ingreso: true },
        },
        expediente: { select: { id: true, numero_pravia: true } },
        transicion_actual: true,
      },
      orderBy: { updated_at: 'desc' },
      take: 100,
    });
    const eligible = cotizaciones.flatMap((cotizacion) => {
      const conversion = evaluateConversionEligibility(cotizacion);
      if (!conversion.eligible) return [];
      return [{
        id: cotizacion.id,
        numero_solicitud: cotizacion.numero_solicitud,
        numero_cotizacion: cotizacion.numero_cotizacion,
        total_cliente: cotizacion.total_cliente,
        updated_at: cotizacion.updated_at,
        prospecto: cotizacion.prospecto,
        cliente: quoteClientName(cotizacion) || null,
        actos: cotizacion.actos.map((row) => row.tipo_acto.nombre),
        requires_review: Boolean(cotizacion.etapa_contractual),
        notaria: cotizacion.notaria,
        creada_por: cotizacion.creada_por,
        conversion,
        workflow: {
          stage: cotizacion.etapa_contractual,
          version: cotizacion.version_operativa,
          stageEnteredAt: cotizacion.transicion_actual?.effective_at ?? null,
        },
      }];
    });
    return res.json({ data: eligible, total: eligible.length });
  } catch {
    return res.status(500).json({ error: 'No pudimos cargar las cotizaciones elegibles.', code: 'ELIGIBLE_QUOTES_LOAD_FAILED' });
  }
};

// 2. Obtener Detalle Completo de Expediente
export const getExpedienteById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const canReadCompliance = Boolean(req.user?.permissions.includes('compliance.read'));

    const expediente: any = await prisma.expediente.findUnique({
      where: { id },
      include: {
        cliente_compareciente: { select: { id: true, nombre_busqueda: true, tipo_persona: true } },
        actos: { where: { estatus: 'ACTIVO', removed_at: null }, include: { tipo_acto: true }, orderBy: { created_at: 'asc' } },
        flujoVersion: true,
        abogado: { select: { id: true, nombre: true, apellido: true, email: true } },
        gestor: { select: { id: true, nombre: true, apellido: true } },
        creador: { select: { id: true, nombre: true, apellido: true } },
        collaborators: { where: { active: true }, select: { user_id: true, assigned_at: true } },
        notaria: true,
        cotizacion: {
          include: {
            solicitante_formal: { select: { id: true, nombre_busqueda: true } },
            versiones: true,
            prospecto: true
          }
        },
        etapaActual: true,
        etapas: { orderBy: { orden_snapshot: 'asc' } },
        comparecientes: {
          where: { archived_at: null, estatus: 'ACTIVO' },
          include: {
            compareciente: {
              include: {
                personaFisica: true,
                personaMoral: true
              }
            },
            caracter: true,
            expedienteActo: { include: { tipo_acto: true } },
            representacionesComoRepresentante: {
              where: { archived_at: null },
              include: {
                representado: { include: { personaFisica: true, personaMoral: true } },
                caracterRepresentacion: true,
              },
            },
          },
          orderBy: [{ orden_comparecencia: 'asc' }, { created_at: 'asc' }],
        },
        expedienteRepresentaciones: true,
        requisitos_docs: {
          include: {
            documentoVinculos: {
              include: { documento: true }
            }
          }
        },
        expedienteDocumentos: {
          where: { estatus: 'ACTIVO' },
          include: { documento: { include: { subido_por: { select: { id: true, nombre: true, apellido: true } } } } }
        },
        movimientosFinancieros: {
          where: { estatus: { notIn: ['CANCELADO', 'REVERTIDO'] } },
          orderBy: { fecha_movimiento: 'desc' },
          include: {
            capturado_por: { select: { id: true, nombre: true, apellido: true } },
            validado_por: { select: { id: true, nombre: true, apellido: true } },
            cuenta: { select: { id: true, institucion: true, alias: true, ultimos_cuatro: true, moneda: true } },
            distribuciones: { include: { categoria: true } },
            comprobanteInterno: true,
            movimientoDocumentos: {
              where: { estatus: 'ACTIVO', tipo_vinculo: 'COMPROBANTE_PAGO' },
              include: { documento: true },
              orderBy: { fecha_vinculo: 'desc' },
            },
          }
        },
        honorariosGenerados: {
          where: { estado: { not: 'CANCELADO' } },
          orderBy: { fecha_reconocimiento: 'desc' },
        },
        actividades: {
          take: 20,
          orderBy: { created_at: 'desc' },
          include: { usuario: { select: { id: true, nombre: true, apellido: true } } }
        },
        tareas: {
          where: { estatus: { not: 'CANCELADA' } },
          include: { asignado_a: { select: { id: true, nombre: true, apellido: true } } }
        },
        tareas_externas: { orderBy: { updated_at: 'desc' } },
        entrega: true,
        ...(canReadCompliance ? { complianceReviews: {
          orderBy: { updated_at: 'desc' },
          take: 20,
          include: { ruleSet: { select: { nombre: true, tipo: true, version: true } }, evidencias: true },
        } } : {}),
      }
    });

    if (!expediente) {
      return res.status(404).json({ error: 'Expediente no encontrado' });
    }
    const primaryAct = expediente.actos[0]?.tipo_acto || { id: '', nombre: 'Sin acto activo' };

    const currentStageOrder = expediente.etapaActual?.orden_snapshot || 0;
    const frozenStages = Array.isArray(expediente.flujoVersion?.etapas_json)
      ? expediente.flujoVersion.etapas_json as Array<Record<string, any>>
      : [];
    const workflowStages = frozenStages
      .map((stage) => ({
        clave: String(stage.clave || ''),
        nombre: String(stage.nombre || ''),
        orden: Number(stage.orden || 0),
        obligatoria: stage.obligatoria !== false,
        se_puede_omitir: stage.se_puede_omitir === true,
        duracion_esperada_dias: Number(stage.duracion ?? stage.duracion_esperada_dias ?? 0) || null,
        estado_general_relacionado: String(stage.estado || stage.estado_general_relacionado || ''),
      }))
      .sort((a, b) => a.orden - b.orden);
    const nextStage = workflowStages.find((stage) => stage.orden > currentStageOrder) || null;
    const transitions = resolveFrozenWorkflowTransitions(expediente.estatus, currentStageOrder, workflowStages);

    const canReadFinance = req.user?.permissions.includes('finanzas.read');
    const financialSummary = canReadFinance ? calculateFinanceAggregates({
      generatedFees: expediente.honorariosGenerados.map((item: any) => Number(item.monto)),
      movements: expediente.movimientosFinancieros.map((movement: any) => ({
        nature: movement.naturaleza,
        amount: Number(movement.monto),
        status: movement.estatus,
        allocations: movement.distribuciones.length
          ? movement.distribuciones.map((allocation: any) => ({
            nature: allocation.categoria.naturaleza as EconomicNature,
            amount: Number(allocation.monto),
          }))
          : legacyFinanceAllocations(movement.naturaleza, movement.categoria, Number(movement.monto)),
      })),
    }) : null;
    const [progress, currentProjectCount] = await Promise.all([
      calculateExpedienteProgress(id),
      prisma.expedienteDocumento.count({ where: { expediente_id: id, estatus: 'ACTIVO', tipo_vinculo: 'PROYECTO_ESCRITURA', documento: { tipo: 'PROYECTO_ESCRITURA', estatus: { not: 'RECHAZADO' } } } }),
    ]);
    const readiness = buildExpedienteReadiness(expediente, currentProjectCount > 0);
    const canEditCase = Boolean(req.user?.permissions.includes('expedientes.write') &&
      (['DIRECCION', 'ADMINISTRACION'].includes(req.user.rol) ||
        (req.user.rol === 'ABOGADO' && (expediente.abogado_id === req.user.id ||
          expediente.collaborators.some((item: { user_id: string }) => item.user_id === req.user?.id)))));
    const capabilities = {
      canWrite: canEditCase,
      canDeliver: Boolean(req.user?.permissions.includes('expedientes.deliver')),
      canManagePostfirma: Boolean(req.user?.permissions.includes('expedientes.postfirma.manage')),
      canReadProject: Boolean(req.user?.permissions.includes('expedientes.project.read')),
      canReadFinance: Boolean(req.user?.permissions.includes('finanzas.read')),
      canWriteFinance: Boolean(req.user?.permissions.includes('finanzas.write')),
      canReadCaseFinance: Boolean(req.user?.permissions.includes('expedientes.read')),
      canReportCaseFinance: (canEditCase || req.user?.rol === 'FINANCIERO') && Boolean(req.user?.permissions.includes('documentos.write')),
      canApplyCaseFinance: Boolean(req.user?.permissions.includes('finanzas.write') && req.user?.permissions.includes('finanzas.validate')),
      canUploadDocuments: canEditCase && Boolean(req.user?.permissions.includes('documentos.write')),
      canReadDocuments: Boolean(req.user?.permissions.includes('documentos.read')),
      canDeleteDocuments: canEditCase && Boolean(req.user?.permissions.includes('documentos.unlink')),
    };
    const headerResponsibles = req.user ? await prisma.user.findMany({
      where: { activo: true, organizationMemberships: { some: activeOrganizationMembershipWhere(req.user.organizationId, ['DIRECCION', 'ADMINISTRACION', 'ABOGADO']) } },
      select: { id: true, nombre: true, apellido: true },
      orderBy: [{ nombre: 'asc' }, { apellido: 'asc' }],
    }) : [];
    if (req.user && ['RECEPCION', 'GESTORIA'].includes(req.user.rol)) {
      const isReception = req.user.rol === 'RECEPCION';
      const permittedTransitions = transitions.filter((item: any) => isReception
        ? item.status === 'ENTREGADO'
        : ['POST_FIRMA', 'LISTO_ENTREGA'].includes(item.status));
      return res.json({
        id: expediente.id,
        numero_pravia: expediente.numero_pravia,
        numero_notaria: expediente.numero_notaria,
        cliente_alias: expediente.cliente_alias,
        estatus: expediente.estatus,
        version: expediente.version,
        etapa_actual_nombre: expediente.etapa_actual_nombre,
        proxima_accion: expediente.proxima_accion,
        fecha_limite_accion: expediente.fecha_limite_accion,
        updated_at: expediente.updated_at,
        macrofase: macrophaseForStatus(expediente.estatus),
        cliente_principal: expedienteClientName(expediente),
        cliente_compareciente_id: expediente.cliente_compareciente_id,
        cliente_compareciente: expediente.cliente_compareciente,
        comparecientes_adicionales: Math.max(0, expediente.comparecientes.length - 1),
        riesgo: canReadCompliance ? { label: complianceLabel(expediente.complianceReviews?.[0]?.resultado_json), requires_attention: complianceAttention(expediente.complianceReviews?.[0]?.resultado_json) } : { label: 'Restringido', requires_attention: false },
        tipo_acto: { id: primaryAct.id, nombre: primaryAct.nombre },
        actos: expediente.actos,
        notaria: isReception || !expediente.notaria ? null : {
          id: expediente.notaria.id,
          nombre: expediente.notaria.nombre,
          numero_notaria: expediente.notaria.numero_notaria,
          contacto_principal: expediente.notaria.contacto_principal,
          telefono: expediente.notaria.telefono,
        },
        requisitos_docs: expediente.requisitos_docs.map((item: any) => ({
          id: item.id, nombre: item.nombre, categoria: item.categoria, obligatorio: item.obligatorio, estatus: item.estatus,
        })),
        documentos_autorizados: expediente.expedienteDocumentos.map((link: any) => ({
          id: link.documento.id,
          nombre: link.documento.nombre_original,
          tipo: link.documento.tipo,
          categoria: link.documento.categoria,
          estatus: link.documento.estatus,
          tipo_vinculo: link.tipo_vinculo,
        })),
        tareas_postfirma: isReception ? [] : expediente.tareas_externas,
        entrega: expediente.entrega,
        workflow: {
          current_status_label: EXPEDIENTE_STATUS_LABELS[expediente.estatus as ExpedienteEstatus],
          transitions: permittedTransitions,
          next_stage: nextStage,
        },
        progress: { documental: progress.documental, operativo: progress.operativo, general: progress.general },
        readiness,
        capabilities,
      });
    }
    const serializedExpediente = { ...expediente };
    if (!canReadCompliance) delete serializedExpediente.complianceReviews;
    res.json({
      ...serializedExpediente,
      tipo_acto: primaryAct,
      macrofase: macrophaseForStatus(expediente.estatus),
      cliente_principal: expedienteClientName(expediente),
      comparecientes_adicionales: Math.max(0, expediente.comparecientes.length - 1),
      riesgo: canReadCompliance ? { label: complianceLabel(expediente.complianceReviews?.[0]?.resultado_json), requires_attention: complianceAttention(expediente.complianceReviews?.[0]?.resultado_json) } : { label: 'Restringido', requires_attention: false },
      ...(canReadFinance
        ? { financialSummary }
        : { valor_operacion: null, movimientosFinancieros: [], honorariosGenerados: [], financialSummary: null, financial_access: false }),
      workflow: {
        current_status_label: EXPEDIENTE_STATUS_LABELS[expediente.estatus as ExpedienteEstatus],
        transitions,
        next_stage: nextStage,
        stages: workflowStages,
      },
      progress,
      readiness,
      capabilities,
      header_options: { responsibles: headerResponsibles },
    });
  } catch (error: any) {
    res.status(500).json({ error: 'No fue posible obtener el detalle del expediente.', code: 'EXPEDIENTE_DETAIL_UNAVAILABLE' });
  }
};

// Contrato conservado temporalmente para rechazar consumidores legacy de forma explícita.
export const createExpediente = async (req: Request, res: Response) => {
  if (!req.user) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
  return res.status(409).json({
    error: 'Todo expediente nuevo debe originarse desde una cotización elegible.',
    code: 'EXPEDIENTE_QUOTE_ORIGIN_REQUIRED',
    conversion_endpoint: '/api/cotizaciones/:id/convertir',
  });
};

// 4. Conversión de Cotización Aceptada a Expediente
export const convertCotizacionToExpediente = async (req: Request, res: Response) => {
  try {
    const { cotizacion_id, abogado_id, tipo_acto_id, expectedVersion, idempotencyKey, confirm, effectiveAt, ...extra } = req.body ?? {};
    if (Object.keys(extra).length) return res.status(400).json({ error: 'La solicitud contiene campos no permitidos.', code: 'COT001_FIELDS_DENIED' });
    if (!req.user || !(await canAccessCotizacion(req.user, String(cotizacion_id)))) {
      return res.status(403).json({ error: 'No tienes acceso a esta cotización.', code: 'COTIZACION_ACCESS_DENIED' });
    }
    const result = await cotizacionConversionService.convert({
      cotizacionId: cotizacion_id,
      abogadoId: abogado_id,
      tipoActoId: tipo_acto_id,
      actorUserId: req.user?.id,
      actorOrganizationId: req.user.organizationId,
      actorSessionId: req.user.sessionId,
      correlationId: (req as any).correlationId,
      actor: req.user,
      expectedVersion,
      idempotencyKey,
      confirm,
      effectiveAt,
    });
    res.status(result.alreadyConverted ? 200 : 201).json({
      ...result.expediente,
      idempotent: result.alreadyConverted,
      correlation_id: result.correlationId,
      anticipo_validado: result.validatedAdvanceTotal,
    });
  } catch (error: any) {
    console.error('[CONVERT_COTIZACION_ERROR]', error);
    if (error instanceof CotizacionBusinessError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    if (error instanceof QuoteContractError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: 'No fue posible convertir la cotización a expediente.', code: 'CONVERSION_FAILED' });
  }
};

// 5. Transición de Estado con Control de Concurrencia Optimista
export const transitionEstatus = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { expected_version, nuevo_estatus, nueva_etapa_clave, notas, datos_firma, fecha_efectiva, document_revision, mode, preflight_hash, idempotency_key } = req.body;
    const actor_user_id = req.user?.id;

    if (!actor_user_id) {
      return res.status(401).json({ error: 'Usuario no autenticado en la sesión' });
    }

    if (expected_version === undefined || (!nuevo_estatus && !nueva_etapa_clave)) {
      return res.status(400).json({ error: 'Campos requeridos: expected_version y un nuevo estado o etapa' });
    }

    if (nuevo_estatus === 'FIRMADO' && String(mode || 'CONFIRM').toUpperCase() === 'PREVIEW') {
      const preflight = await ComplianceH6Service.firPreflight(req.user!, id);
      return res.json({ success: true, mode: 'PREVIEW', preflight });
    }

    const current = await prisma.expediente.findFirst({
      where: { id, organization_id: req.user!.organizationId, ...expedienteAccessWhere(req.user!) },
      select: {
        estatus: true,
        flujoVersion: { select: { etapas_json: true } },
        etapaActual: { select: { orden_snapshot: true } },
      }
    });
    if (!current) return res.status(404).json({ error: 'Expediente no encontrado' });

    let resolvedStageKey = nueva_etapa_clave || undefined;
    const shouldResolveStage = nuevo_estatus && (
      nuevo_estatus === 'EN_INTEGRACION'
      || (current.estatus === 'EN_INTEGRACION' && nuevo_estatus === 'EN_PROCESO')
      || ['PENDIENTE_NOTARIA', 'FIRMA_PROGRAMADA', 'FIRMADO', 'POST_FIRMA', 'ENTREGADO'].includes(nuevo_estatus)
    );
    if (!resolvedStageKey && shouldResolveStage) {
      const frozenStages = Array.isArray(current.flujoVersion?.etapas_json)
        ? current.flujoVersion.etapas_json as Array<Record<string, any>>
        : [];
      const stage = frozenStages
        .filter((candidate) =>
          String(candidate.estado || candidate.estado_general_relacionado || '') === nuevo_estatus
          && Number(candidate.orden || 0) > (current.etapaActual?.orden_snapshot || 0),
        )
        .sort((a, b) => Number(a.orden || 0) - Number(b.orden || 0))[0];
      resolvedStageKey = stage?.clave ? String(stage.clave) : undefined;
    }

    let signatureData: TransicionPayload['datosFirma'];
    if (datos_firma) {
      const signatureDate = new Date(datos_firma.fecha_firma);
      if (Number.isNaN(signatureDate.getTime())) {
        return res.status(400).json({ error: 'La fecha de firma no es válida.' });
      }
      signatureData = {
        fechaFirma: signatureDate,
        lugar: String(datos_firma.lugar || '').trim(),
        autorizaSaldoPendiente: Boolean(datos_firma.autoriza_saldo_pendiente),
      };
    }
    let effectiveDate: Date | undefined;
    if (fecha_efectiva) {
      effectiveDate = new Date(fecha_efectiva);
      if (Number.isNaN(effectiveDate.getTime())) return res.status(400).json({ error: 'La fecha efectiva no es válida.' });
      if (effectiveDate.getTime() > Date.now() + 5 * 60_000) {
        return res.status(400).json({ error: 'La fecha efectiva de un hecho concluido no puede estar en el futuro.' });
      }
    }

    const workflowService = new ExpedienteWorkflowService(prisma);
    const expedienteActualizado = await workflowService.ejecutarTransicion({
      expedienteId: id,
      versionActual: Number(expected_version),
      nuevoEstatus: nuevo_estatus as ExpedienteEstatus,
      nuevaEtapaClave: resolvedStageKey,
      actorUserId: actor_user_id,
      observaciones: notas,
      datosFirma: signatureData,
      fechaEfectiva: effectiveDate,
      documentRevision: typeof document_revision === 'string' ? document_revision : undefined,
      preflightHash: typeof preflight_hash === 'string' ? preflight_hash : undefined,
      idempotencyKey: typeof idempotency_key === 'string' ? idempotency_key : undefined,
    });

    res.json(expedienteActualizado);
  } catch (error: any) {
    const statusCode = error instanceof ExpedienteWorkflowError || error instanceof ExpedienteDocumentAppendixError
      ? error.status
      : error.message?.includes('[409 CONFLICT]')
        ? 409
        : error.message?.includes('no válido')
          ? 401
          : 400;
    res.status(statusCode).json({ error: error.message, code: error.code || 'EXPEDIENTE_TRANSITION_FAILED', ...(error.detail ? { preflight: error.detail } : {}) });
  }
};

export const registerFinalDelivery = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const scoped = await assertRequestExpedienteScope(req, id);
    if (scoped.estatus !== 'LISTO_ENTREGA') {
      return res.status(409).json({ error: 'El expediente debe estar listo para entrega.', code: 'EXPEDIENTE_DELIVERY_STATE_INVALID' });
    }
    const {
      expected_version, receptor_nombre, receptor_caracter, fecha_efectiva, medio,
      items, evidencia_documento_id, observaciones,
    } = req.body;
    if (expected_version === undefined) return res.status(400).json({ error: 'Indica la versión actual del expediente.', code: 'EXPEDIENTE_VERSION_REQUIRED' });
    const effectiveDate = parseOperationalDate(fecha_efectiva, 'La fecha efectiva', true)!;
    const stageKey = await resolveNextFrozenStage(id, 'ENTREGADO');
    const result = await new ExpedienteWorkflowService(prisma).ejecutarTransicion({
      expedienteId: id,
      versionActual: Number(expected_version),
      nuevoEstatus: 'ENTREGADO',
      nuevaEtapaClave: stageKey,
      actorUserId: req.user!.id,
      fechaEfectiva: effectiveDate,
      observaciones,
      entrega: {
        receptor_nombre: String(receptor_nombre || ''),
        receptor_caracter: String(receptor_caracter || ''),
        fecha_efectiva: effectiveDate,
        medio: String(medio || ''),
        evidencia_documento_id: String(evidencia_documento_id || ''),
        items: Array.isArray(items) ? items.map((item) => ({
          documento_id: String(item?.documento_id || ''),
          tipo: String(item?.tipo || '').toUpperCase(),
          cantidad: Number(item?.cantidad),
        })) as any : [],
        observaciones: typeof observaciones === 'string' ? observaciones : undefined,
      },
    });
    return res.status(201).json(result);
  } catch (error: any) {
    const status = error instanceof ExpedienteWorkflowError || error instanceof ExpedienteUpdateError ? error.status : 400;
    return res.status(status).json({ error: error.message, code: error.code || 'EXPEDIENTE_DELIVERY_FAILED' });
  }
};

export const createPostfirmaTask = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const scoped = await assertRequestExpedienteScope(req, id);
    if (!['FIRMADO', 'POST_FIRMA'].includes(scoped.estatus)) {
      return res.status(409).json({ error: 'Los trámites externos solo se administran durante postfirma.', code: 'EXPEDIENTE_POSTFIRMA_STATE_INVALID' });
    }
    const { tipo, descripcion, institucion, folio, fecha_ingreso, fecha_limite, seguimiento, prevencion, subsanacion, notas, evidencia_documento_id } = req.body;
    if (!Object.values(TipoTareaExterna).includes(tipo) || !String(descripcion || '').trim() || !String(institucion || '').trim()) {
      return res.status(400).json({ error: 'Completa el tipo, la descripción y la institución del trámite.', code: 'EXPEDIENTE_POSTFIRMA_DATA_REQUIRED' });
    }
    if (evidencia_documento_id) {
      const evidence = await prisma.expedienteDocumento.findFirst({ where: { expediente_id: id, documento_id: String(evidencia_documento_id), estatus: 'ACTIVO' }, select: { id: true } });
      if (!evidence) return res.status(400).json({ error: 'La evidencia seleccionada no pertenece al expediente.', code: 'EXPEDIENTE_POSTFIRMA_EVIDENCE_INVALID' });
    }
    const task = await prisma.$transaction(async (tx) => {
      const created = await tx.tareaExterna.create({ data: {
        expediente_id: id, tipo, descripcion: String(descripcion).trim(), institucion: String(institucion).trim(),
        folio: String(folio || '').trim() || null, fecha_ingreso: parseOperationalDate(fecha_ingreso, 'La fecha de ingreso'),
        fecha_inicio: new Date(), fecha_limite: parseOperationalDate(fecha_limite, 'La fecha límite'),
        seguimiento: String(seguimiento || '').trim() || null, prevencion: String(prevencion || '').trim() || null,
        subsanacion: String(subsanacion || '').trim() || null, notas: String(notas || '').trim() || null,
        evidencia_documento_id: evidencia_documento_id ? String(evidencia_documento_id) : null, gestionado_por_id: req.user!.id,
      } });
      const correlationId = req.correlationId || crypto.randomUUID();
      await tx.expedienteActividad.create({ data: { organization_id: req.user!.organizationId, expediente_id: id, usuario_id: req.user!.id, tipo: 'SEGUIMIENTO', categoria: 'OPERACION', titulo: 'Trámite de postfirma iniciado', descripcion: `${created.descripcion} · ${created.institucion}`, metadatos: { source: 'EXP-009', action: 'POSTFIRMA_TASK_CREATED' }, seccion_relacionada: 'seguimiento', entidad_relacionada: 'TareaExterna', entidad_relacionada_id: created.id, correlation_id: correlationId } });
      await tx.auditLog.create({ data: { organization_id: req.user!.organizationId, user_id: req.user!.id, accion: 'EXP009_POSTFIRMA_TASK_CREATED', entidad: 'TareaExterna', entidad_id: created.id, valores_nuevos: { tipo: created.tipo, estatus: created.estatus, institucion: created.institucion }, correlation_id: correlationId, session_id: req.user!.sessionId } });
      return created;
    });
    return res.status(201).json(task);
  } catch (error: any) {
    const status = error instanceof ExpedienteUpdateError ? error.status : 400;
    return res.status(status).json({ error: error.message, code: error.code || 'EXPEDIENTE_POSTFIRMA_CREATE_FAILED' });
  }
};

export const updatePostfirmaTask = async (req: Request, res: Response) => {
  try {
    const { id, taskId } = req.params;
    const scoped = await assertRequestExpedienteScope(req, id);
    if (!['FIRMADO', 'POST_FIRMA'].includes(scoped.estatus)) {
      return res.status(409).json({ error: 'Este expediente ya no admite cambios en sus trámites postfirma.', code: 'EXPEDIENTE_POSTFIRMA_STATE_INVALID' });
    }
    const existing = await prisma.tareaExterna.findFirst({ where: { id: taskId, expediente_id: id } });
    if (!existing) return res.status(404).json({ error: 'Trámite no encontrado.', code: 'EXPEDIENTE_POSTFIRMA_TASK_NOT_FOUND' });
    const status = req.body.estatus ? String(req.body.estatus).toUpperCase() as TareaExternaEstatus : existing.estatus;
    if (!Object.values(TareaExternaEstatus).includes(status)) return res.status(400).json({ error: 'Selecciona un estado de trámite válido.', code: 'EXPEDIENTE_POSTFIRMA_STATUS_INVALID' });
    if (req.body.evidencia_documento_id) {
      const evidence = await prisma.expedienteDocumento.findFirst({ where: { expediente_id: id, documento_id: String(req.body.evidencia_documento_id), estatus: 'ACTIVO' }, select: { id: true } });
      if (!evidence) return res.status(400).json({ error: 'La evidencia seleccionada no pertenece al expediente.', code: 'EXPEDIENTE_POSTFIRMA_EVIDENCE_INVALID' });
    }
    const resultText = String(req.body.resultado ?? existing.resultado ?? '').trim();
    const evidenceId = req.body.evidencia_documento_id ?? existing.evidencia_documento_id;
    if (status === 'COMPLETADA' && (!resultText || !evidenceId)) {
      return res.status(400).json({ error: 'Para concluir el trámite registra el resultado y una evidencia.', code: 'EXPEDIENTE_POSTFIRMA_CLOSE_DATA_REQUIRED' });
    }
    const task = await prisma.$transaction(async (tx) => {
      const updated = await tx.tareaExterna.update({ where: { id: taskId }, data: {
        estatus: status, folio: req.body.folio !== undefined ? String(req.body.folio).trim() || null : undefined,
        fecha_ingreso: req.body.fecha_ingreso !== undefined ? parseOperationalDate(req.body.fecha_ingreso, 'La fecha de ingreso') : undefined,
        fecha_limite: req.body.fecha_limite !== undefined ? parseOperationalDate(req.body.fecha_limite, 'La fecha límite') : undefined,
        seguimiento: req.body.seguimiento !== undefined ? String(req.body.seguimiento).trim() || null : undefined,
        prevencion: req.body.prevencion !== undefined ? String(req.body.prevencion).trim() || null : undefined,
        subsanacion: req.body.subsanacion !== undefined ? String(req.body.subsanacion).trim() || null : undefined,
        resultado: req.body.resultado !== undefined ? resultText || null : undefined,
        notas: req.body.notas !== undefined ? String(req.body.notas).trim() || null : undefined,
        evidencia_documento_id: req.body.evidencia_documento_id !== undefined ? String(req.body.evidencia_documento_id) : undefined,
        fecha_completada: status === 'COMPLETADA' ? existing.fecha_completada || new Date() : null, gestionado_por_id: req.user!.id,
      } });
      const correlationId = req.correlationId || crypto.randomUUID();
      await tx.expedienteActividad.create({ data: { organization_id: req.user!.organizationId, expediente_id: id, usuario_id: req.user!.id, tipo: 'SEGUIMIENTO', categoria: 'OPERACION', titulo: status === 'COMPLETADA' ? 'Trámite de postfirma completado' : 'Trámite de postfirma actualizado', descripcion: `${updated.descripcion} · ${updated.institucion}`, metadatos: { source: 'EXP-009', action: 'POSTFIRMA_TASK_UPDATED', estado_anterior: existing.estatus, estado_nuevo: updated.estatus }, valores_anteriores: { estado: existing.estatus }, valores_nuevos: { estado: updated.estatus }, seccion_relacionada: 'seguimiento', entidad_relacionada: 'TareaExterna', entidad_relacionada_id: updated.id, correlation_id: correlationId } });
      await tx.auditLog.create({ data: { organization_id: req.user!.organizationId, user_id: req.user!.id, accion: 'EXP009_POSTFIRMA_TASK_UPDATED', entidad: 'TareaExterna', entidad_id: updated.id, valores_anteriores: { estatus: existing.estatus }, valores_nuevos: { estatus: updated.estatus }, correlation_id: correlationId, session_id: req.user!.sessionId } });
      return updated;
    });
    return res.json(task);
  } catch (error: any) {
    const status = error instanceof ExpedienteUpdateError ? error.status : 400;
    return res.status(status).json({ error: error.message, code: error.code || 'EXPEDIENTE_POSTFIRMA_UPDATE_FAILED' });
  }
};

export const transitionPostfirma = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await assertRequestExpedienteScope(req, id);
    const target = String(req.body.nuevo_estatus || '').toUpperCase() as ExpedienteEstatus;
    if (!['POST_FIRMA', 'LISTO_ENTREGA'].includes(target)) return res.status(400).json({ error: 'Selecciona un avance válido de postfirma.', code: 'EXPEDIENTE_POSTFIRMA_TARGET_INVALID' });
    if (req.body.expected_version === undefined) return res.status(400).json({ error: 'Indica la versión actual del expediente.', code: 'EXPEDIENTE_VERSION_REQUIRED' });
    const stageKey = await resolveNextFrozenStage(id, target);
    const result = await new ExpedienteWorkflowService(prisma).ejecutarTransicion({
      expedienteId: id,
      versionActual: Number(req.body.expected_version),
      nuevoEstatus: target,
      nuevaEtapaClave: stageKey,
      actorUserId: req.user!.id,
      observaciones: typeof req.body.observaciones === 'string' ? req.body.observaciones : undefined,
    });
    return res.json(result);
  } catch (error: any) {
    const status = error instanceof ExpedienteWorkflowError || error instanceof ExpedienteUpdateError ? error.status : 400;
    return res.status(status).json({ error: error.message, code: error.code || 'EXPEDIENTE_POSTFIRMA_TRANSITION_FAILED' });
  }
};

// Helper de normalización de TipoMovimiento Prisma Enum
function normalizarTipoMovimiento(tipo?: string): TipoMovimiento {
  const t = (tipo || '').toUpperCase().trim();
  if (['ANTICIPO', 'ADVANCE'].includes(t)) return 'ANTICIPO';
  if (['ABONO', 'PAGO_PARCIAL', 'PARCIAL'].includes(t)) return 'ABONO';
  if (['PAGO_UNICO', 'UNICO'].includes(t)) return 'PAGO_UNICO';
  if (['PAGO_CONTRA_FIRMA', 'CONTRA_FIRMA', 'FIRMA', 'LIQUIDACION', 'LIQUIDACION_FINAL'].includes(t)) return 'PAGO_CONTRA_FIRMA';
  if (['PAGO_CONTRA_ENTREGA', 'CONTRA_ENTREGA', 'ENTREGA'].includes(t)) return 'PAGO_CONTRA_ENTREGA';
  if (['DEVOLUCION', 'REFUND'].includes(t)) return 'DEVOLUCION';
  if (['EGRESO_NOTARIA', 'NOTARIA', 'PAGO_NOTARIA'].includes(t)) return 'EGRESO_NOTARIA';
  if (['EGRESO_TERCEROS', 'TERCEROS', 'DERECHOS'].includes(t)) return 'EGRESO_TERCEROS';
  if (['AJUSTE'].includes(t)) return 'AJUSTE';
  throw new FinancialLedgerError('Selecciona un tipo de movimiento financiero válido.', 'FINANCIAL_TYPE_INVALID');
}

function normalizarNaturaleza(nat?: string): NaturalezaMovimiento {
  const n = (nat || '').toUpperCase().trim();
  if (n === 'EGRESO') return 'EGRESO';
  if (n === 'INGRESO') return 'INGRESO';
  throw new FinancialLedgerError('Selecciona si el movimiento es ingreso o egreso.', 'FINANCIAL_NATURE_INVALID');
}

async function resolveActiveFinancialActor(req: Request) {
  const actorId = req.user?.id;
  if (!actorId) return null;
  return prisma.user.findFirst({ where: { id: actorId, activo: true }, select: { id: true } });
}

// 6. Registrar Movimiento Financiero
export const addMovimientoFinanciero = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { tipo_movimiento, naturaleza, categoria, concepto, monto, forma_pago, referencia, fecha_movimiento } = req.body;
    const actor = await resolveActiveFinancialActor(req);
    if (!actor) return res.status(401).json({ error: 'Se requiere un usuario activo para registrar el movimiento.' });

    if (!tipo_movimiento || !naturaleza || !concepto || !monto) {
      return res.status(400).json({ error: 'Campos requeridos: tipo_movimiento, naturaleza, concepto, monto' });
    }

    const normTipo = normalizarTipoMovimiento(tipo_movimiento);
    const normNat = normalizarNaturaleza(naturaleza);
    const normalizedCategory = normalizeFinancialCategory(categoria);
    const numericAmount = Number(monto);
    const movementDate = fecha_movimiento ? new Date(`${fecha_movimiento}T12:00:00`) : new Date();
    if (Number.isNaN(movementDate.getTime())) {
      return res.status(400).json({ error: 'La fecha del movimiento no es válida.' });
    }
    validateMovementSemantics({
      tipo: normTipo,
      naturaleza: normNat,
      categoria: normalizedCategory,
      monto: numericAmount,
    });
    const cleanConcept = String(concepto).trim();
    const cleanReference = typeof referencia === 'object' ? JSON.stringify(referencia) : String(referencia || '').trim() || null;

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:movimiento:${id}`}))`);
      const expediente = await tx.expediente.findFirst({ where: { id, archived_at: null }, select: { id: true } });
      if (!expediente) throw new FinancialLedgerError('Expediente activo no encontrado.', 'EXPEDIENTE_NOT_FOUND', 404);

      const recentDuplicate = await tx.movimientoFinanciero.findFirst({
        where: {
          expediente_id: id,
          naturaleza: normNat,
          categoria: normalizedCategory,
          concepto: cleanConcept,
          monto: numericAmount,
          referencia: cleanReference,
          fecha_validacion: { gte: new Date(Date.now() - 10_000) },
        },
      });
      if (recentDuplicate) return { movimiento: recentDuplicate, idempotent: true };

      // Compatibilidad: la ruta histórica ya no puede autoaplicar efectivo.
      // El movimiento queda pendiente hasta distribuirse y generar comprobante
      // mediante el servicio financiero canónico.
      const estatus = 'PENDIENTE_COMPROBANTE';
      const movimiento = await tx.movimientoFinanciero.create({
        data: {
          expediente_id: id,
          tipo_movimiento: normTipo,
          naturaleza: normNat,
          categoria: normalizedCategory,
          concepto: cleanConcept,
          monto: numericAmount,
          fecha_movimiento: movementDate,
          forma_pago: String(forma_pago || 'TRANSFERENCIA').trim(),
          referencia: cleanReference,
          capturado_por_id: actor.id,
          estatus,
        },
      });
      await tx.expedienteActividad.create({
        data: {
          organization_id: req.user!.organizationId,
          expediente_id: id,
          tipo: 'PAGO',
          titulo: `${normNat === 'INGRESO' ? 'Ingreso registrado' : 'Egreso registrado'} (${normalizedCategory})`,
          descripcion: `${cleanConcept}: $${numericAmount.toFixed(2)} MXN`,
          usuario_id: actor.id,
        },
      });
      await tx.auditLog.create({
        data: {
          user_id: actor.id,
          accion: 'CREATE_FINANCIAL_MOVEMENT',
          entidad: 'MovimientoFinanciero',
          entidad_id: movimiento.id,
          valores_nuevos: { expediente_id: id, tipo_movimiento: normTipo, naturaleza: normNat, categoria: normalizedCategory, monto: numericAmount, estatus },
          correlation_id: (req as any).correlationId,
        },
      });
      return { movimiento, idempotent: false };
    });

    await calculateExpedienteProgress(id);
    res.status(result.idempotent ? 200 : 201).json({ ...result.movimiento, idempotent: result.idempotent });
  } catch (error: any) {
    console.error('[addMovimientoFinanciero] Error:', error);
    const status = error instanceof FinancialLedgerError ? error.status : 500;
    res.status(status).json({
      error: 'Error al registrar movimiento financiero',
      detail: error.message,
      code: error.code || 'PRISMA_ERROR'
    });
  }
};

// 7. Reverso de Movimiento Financiero
export const reverseMovimientoFinanciero = async (req: Request, res: Response) => {
  try {
    const { id, movimientoId } = req.params;
    const { motivo_reversion } = req.body;

    if (!motivo_reversion || typeof motivo_reversion !== 'string' || !motivo_reversion.trim()) {
      return res.status(400).json({ error: 'El motivo de reverso es obligatorio' });
    }

    const actor = await resolveActiveFinancialActor(req);
    if (!actor) return res.status(401).json({ error: 'Se requiere un usuario activo para revertir el movimiento.' });

    const reverso = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:movimiento-reverso:${movimientoId}`}))`);
      const original = await tx.movimientoFinanciero.findFirst({ where: { id: movimientoId, expediente_id: id } });
      if (!original) throw new FinancialLedgerError('Movimiento original no encontrado.', 'MOVEMENT_NOT_FOUND', 404);
      if (!['APLICADO', 'VALIDADO', 'RECIBIDO'].includes(original.estatus)) {
        throw new FinancialLedgerError('Solo se pueden revertir movimientos activos y validados.', 'MOVEMENT_NOT_REVERSIBLE');
      }
      if (original.categoria === 'REVERSO' || original.movimiento_origen_id) {
        throw new FinancialLedgerError('Un contramovimiento técnico no puede volver a revertirse.', 'TECHNICAL_REVERSE_NOT_REVERSIBLE');
      }
      const priorReverse = await tx.movimientoFinanciero.findFirst({ where: { movimiento_origen_id: original.id } });
      if (priorReverse) throw new FinancialLedgerError('Este movimiento ya tiene un reverso registrado.', 'MOVEMENT_ALREADY_REVERSED', 409);

      const rev = await tx.movimientoFinanciero.create({
        data: {
          expediente_id: id,
          tipo_movimiento: 'DEVOLUCION',
          naturaleza: original.naturaleza === 'INGRESO' ? 'EGRESO' : 'INGRESO',
          categoria: 'REVERSO',
          concepto: `Reverso de: ${original.concepto}`,
          monto: original.monto,
          capturado_por_id: actor.id,
          validado_por_id: actor.id,
          fecha_validacion: new Date(),
          estatus: 'VALIDADO',
          movimiento_origen_id: original.id,
          motivo_reversion,
          revertido_por_id: actor.id,
          fecha_reversion: new Date()
        }
      });

      // Marcar original como REVERTIDO
      await tx.movimientoFinanciero.update({
        where: { id: original.id },
        data: { estatus: 'REVERTIDO', motivo_reversion: motivo_reversion.trim(), revertido_por_id: actor.id, fecha_reversion: new Date() }
      });

      // Bitácora de actividad
      await tx.expedienteActividad.create({
        data: {
          organization_id: req.user!.organizationId,
          expediente_id: id,
          tipo: 'AUDITORIA',
          titulo: `Movimiento Financiero Revertido ($${original.monto})`,
          descripcion: `Motivo: ${motivo_reversion}`,
          usuario_id: actor.id
        }
      });
      await tx.auditLog.create({
        data: {
          user_id: actor.id,
          accion: 'REVERSE_FINANCIAL_MOVEMENT',
          entidad: 'MovimientoFinanciero',
          entidad_id: original.id,
          valores_anteriores: { estatus: original.estatus, monto: Number(original.monto), naturaleza: original.naturaleza },
          valores_nuevos: { estatus: 'REVERTIDO', reverso_id: rev.id, motivo: motivo_reversion.trim() },
          correlation_id: (req as any).correlationId,
        },
      });

      return rev;
    });

    await calculateExpedienteProgress(id);

    res.json(reverso);
  } catch (error: any) {
    const status = error instanceof FinancialLedgerError ? error.status : 500;
    res.status(status).json({ error: 'Error al revertir movimiento financiero', detail: error.message, code: error.code });
  }
};

// 8. Archivar / Borrado Lógico de Expediente
export const archiveExpediente = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { motivo_archivo } = req.body;
    const archived_by = (req as any).user?.id;

    const expediente = await prisma.expediente.update({
      where: { id },
      data: {
        archived_at: new Date(),
        archived_by,
        motivo_archivo
      }
    });

    res.json({ message: 'Expediente archivado exitosamente', expediente });
  } catch (error: any) {
    res.status(500).json({ error: 'Error al archivar expediente', detail: error.message });
  }
};

// 9. Actualización de Campos de Ficha General y Presupuesto Operativo
export const updateExpedienteHeader = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const {
      cliente_alias,
      cliente_compareciente_id,
      tipo_acto_id,
      tipo_acto_nombre,
      abogado_id,
      notaria_id,
      numero_escritura,
      fecha_firma,
      fecha_estimada_firma,
      fecha_estimada_entrega,
      fecha_escritura,
      folio_desde,
      folio_hasta,
      valor_operacion,
      act_change,
      budget_items,
      honorarios_pravia,
      version: expectedVersion,
    } = req.body;
    if ([numero_escritura, fecha_firma, fecha_escritura, folio_desde, folio_hasta].some((value) => value !== undefined)) {
      throw new ExpedienteUpdateError('La escritura, fecha de firma y folios se modifican exclusivamente desde Archivo.', 'ARCHIVO_SUMMARY_READ_ONLY', 409);
    }
    if (cliente_alias !== undefined) throw new ExpedienteUpdateError('Selecciona un compareciente existente como cliente; no se admite un nombre libre.', 'EXPEDIENTE_CLIENT_SELECTION_REQUIRED', 409);
    const clientId = cliente_compareciente_id;
    if (clientId !== undefined && !req.user!.permissions.includes('comparecientes.read')) throw new ExpedienteUpdateError('No tienes permiso para seleccionar comparecientes.', 'EXPEDIENTE_CLIENT_DENIED', 403);
    if (clientId !== undefined && (typeof clientId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(clientId))) throw new ExpedienteUpdateError('Selecciona un cliente válido del catálogo.', 'EXPEDIENTE_CLIENT_INVALID');
    if (clientId !== undefined && !Number.isInteger(expectedVersion)) throw new ExpedienteUpdateError('Recarga el expediente antes de cambiar el cliente.', 'EXPEDIENTE_VERSION_REQUIRED');
    const cleanAbogadoId = abogado_id === undefined ? undefined : String(abogado_id).trim();
    if (notaria_id !== undefined) {
      throw new ExpedienteUpdateError('La notaría activa se obtiene de la organización de tu sesión; no se selecciona en el expediente.', 'EXPEDIENTE_NOTARY_SELECTOR_RETIRED', 409);
    }
    const cleanNumeroEscritura = numero_escritura === undefined ? undefined : String(numero_escritura).trim();
    const cleanFolioDesde = folio_desde === undefined ? undefined : String(folio_desde).trim();
    const cleanFolioHasta = folio_hasta === undefined ? undefined : String(folio_hasta).trim();
    const optionalDate = (value: unknown, label: string) => {
      if (value === undefined) return undefined;
      if (value === null || value === '') return null;
      const parsed = new Date(String(value));
      if (Number.isNaN(parsed.getTime())) throw new ExpedienteUpdateError(`${label} no es válida.`, 'EXPEDIENTE_DATE_INVALID');
      return parsed;
    };
    const cleanFechaFirma = optionalDate(fecha_firma, 'La fecha de firma');
    const cleanFechaEstimadaFirma = optionalDate(fecha_estimada_firma, 'La fecha estimada de firma');
    const cleanFechaEstimadaEntrega = optionalDate(fecha_estimada_entrega, 'La fecha estimada de entrega');
    const cleanFechaEscritura = optionalDate(fecha_escritura, 'La fecha de escritura');
    let cleanValorOperacion: Prisma.Decimal | null | undefined;
    try {
      cleanValorOperacion = valor_operacion === undefined || valor_operacion === null || valor_operacion === ''
        ? (valor_operacion === undefined ? undefined : null)
        : new Prisma.Decimal(String(valor_operacion));
    } catch {
      throw new ExpedienteUpdateError('El valor de la operación no es válido.', 'EXPEDIENTE_VALUE_INVALID');
    }
    const actCommand = act_change === undefined ? undefined : act_change as ExpedienteActoCommand;
    if (actCommand && !['ADD', 'CHANGE'].includes(String(actCommand.operation))) {
      throw new ExpedienteUpdateError('La operación del acto principal no es válida.', 'EXPEDIENTE_ACT_OPERATION_INVALID');
    }

    if (tipo_acto_id !== undefined || tipo_acto_nombre !== undefined) {
      throw new ExpedienteUpdateError(
        'Los actos se administran desde la sección Actos con revisión de impacto.',
        'LEGACY_ACT_FIELD_READ_ONLY',
        409,
      );
    }
    if (budget_items !== undefined || honorarios_pravia !== undefined) {
      throw new ExpedienteUpdateError(
        'El presupuesto se guarda únicamente desde su apartado interno.',
        'EXP007_LEGACY_BUDGET_ROUTE_RETIRED',
        409,
      );
    }

    if (cleanAbogadoId !== undefined && cleanAbogadoId.length === 0) {
      throw new ExpedienteUpdateError('Selecciona un abogado activo para el expediente.', 'EXPEDIENTE_LAWYER_REQUIRED');
    }
    if (cleanValorOperacion instanceof Prisma.Decimal && cleanValorOperacion.isNegative()) {
      throw new ExpedienteUpdateError('El valor de la operación no puede ser negativo.', 'EXPEDIENTE_VALUE_INVALID');
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:expediente-update:${id}`}))`);
      const currentExp = await tx.expediente.findFirst({ where: { id, organization_id: req.user!.organizationId, archived_at: null, ...expedienteAccessWhere(req.user!) } });
      if (!currentExp) throw new ExpedienteUpdateError('Expediente no encontrado.', 'EXPEDIENTE_NOT_FOUND', 404);
      if (expectedVersion !== undefined && Number(expectedVersion) !== currentExp.version) {
        throw new ExpedienteUpdateError(
          'El expediente cambió en otra sesión. Recarga la información antes de volver a guardar.',
          'EXPEDIENTE_VERSION_CONFLICT',
          409,
        );
      }

      if (cleanAbogadoId !== undefined) {
        if (cleanAbogadoId !== currentExp.abogado_id && !['DIRECCION', 'ADMINISTRACION'].includes(req.user!.rol)) {
          throw new ExpedienteUpdateError('Sólo Dirección o Administración puede cambiar al responsable.', 'EXPEDIENTE_ASSIGNMENT_DENIED', 403);
        }
        const lawyer = await tx.user.findFirst({ where: { id: cleanAbogadoId, activo: true, organizationMemberships: { some: { organization_id: req.user!.organizationId, status: 'ACTIVE' } } }, select: { id: true } });
        if (!lawyer) throw new ExpedienteUpdateError('El abogado seleccionado no existe o está inactivo.', 'EXPEDIENTE_LAWYER_INVALID');
      }
      const actorId = req.user?.id;
      if (!actorId) throw new ExpedienteUpdateError('Tu sesión no es válida.', 'AUTH_REQUIRED', 401);
      const actor = await tx.user.findFirst({ where: { id: actorId, activo: true }, select: { id: true } });
      if (!actor) throw new ExpedienteUpdateError('No existe un usuario activo para registrar el cambio.', 'EXPEDIENTE_ACTOR_INVALID', 403);

      const changes: string[] = [];
      const client = clientId === undefined ? null : await tx.compareciente.findFirst({ where: {
        id: clientId, organization_id: req.user!.organizationId, archived_at: null, estatus: 'ACTIVO',
      }, select: { id: true, nombre_busqueda: true } });
      if (clientId !== undefined && !client) throw new ExpedienteUpdateError('El cliente no existe o no está activo en esta Notaría.', 'EXPEDIENTE_CLIENT_INVALID');
      if (client && client.id !== currentExp.cliente_compareciente_id) changes.push('Cliente del expediente');
      if (cleanAbogadoId !== undefined && cleanAbogadoId !== currentExp.abogado_id) changes.push('Abogado encargado');
      if (cleanNumeroEscritura !== undefined && cleanNumeroEscritura !== (currentExp.numero_escritura || '')) changes.push('Número de escritura');
      if (cleanFechaFirma !== undefined && cleanFechaFirma?.getTime() !== currentExp.fecha_real_firma?.getTime()) changes.push('Fecha de firma');
      if (cleanFechaEstimadaFirma !== undefined && cleanFechaEstimadaFirma?.getTime() !== currentExp.fecha_estimada_firma?.getTime()) changes.push('Fecha estimada de firma');
      if (cleanFechaEstimadaEntrega !== undefined && cleanFechaEstimadaEntrega?.getTime() !== currentExp.fecha_estimada_entrega?.getTime()) changes.push('Fecha estimada de entrega');
      if (cleanFechaEscritura !== undefined && cleanFechaEscritura?.getTime() !== currentExp.fecha_escritura?.getTime()) changes.push('Fecha de escritura');
      if (cleanFolioDesde !== undefined && cleanFolioDesde !== (currentExp.folio_desde || '')) changes.push('Folio desde');
      if (cleanFolioHasta !== undefined && cleanFolioHasta !== (currentExp.folio_hasta || '')) changes.push('Folio hasta');
      if (cleanValorOperacion !== undefined && String(cleanValorOperacion ?? '') !== String(currentExp.valor_operacion ?? '')) changes.push('Valor de la operación');
      if (actCommand) {
        await expedienteActosService.applyInTransaction(tx, req.user!, id, actCommand, { incrementExpedienteVersion: false });
        changes.push('Acto principal');
      }

      const expediente = await tx.expediente.update({
        where: { id },
        data: {
          ...(client ? { cliente_compareciente_id: client.id, cliente_alias: client.nombre_busqueda } : {}),
          abogado_id: cleanAbogadoId,
          numero_escritura: cleanNumeroEscritura === undefined ? undefined : (cleanNumeroEscritura || null),
          fecha_real_firma: cleanFechaFirma,
          fecha_estimada_firma: cleanFechaEstimadaFirma,
          fecha_estimada_entrega: cleanFechaEstimadaEntrega,
          fecha_escritura: cleanFechaEscritura,
          folio_desde: cleanFolioDesde === undefined ? undefined : (cleanFolioDesde || null),
          folio_hasta: cleanFolioHasta === undefined ? undefined : (cleanFolioHasta || null),
          valor_operacion: cleanValorOperacion,
          version: { increment: 1 },
        },
      });

      if (changes.length > 0) {
        const correlationId = (req as any).correlationId || crypto.randomUUID();
        await tx.expedienteActividad.create({
          data: {
            organization_id: req.user!.organizationId,
            expediente_id: id,
            tipo: 'AUDITORIA',
            titulo: 'Ficha general actualizada',
            descripcion: changes.join(', '),
            usuario_id: actor.id,
          },
        });
        await tx.auditLog.create({
          data: {
            organization_id: req.user!.organizationId,
            user_id: actor.id,
            accion: 'UPDATE_EXPEDIENTE_HEADER',
            entidad: 'Expediente',
            entidad_id: id,
            valores_anteriores: { version: currentExp.version, ...(client ? { cliente_compareciente_id: currentExp.cliente_compareciente_id, cliente_alias: currentExp.cliente_alias } : {}) },
            valores_nuevos: { version: expediente.version, campos: changes, ...(client ? { cliente_compareciente_id: client.id, cliente_alias: client.nombre_busqueda } : {}) },
            correlation_id: correlationId,
            session_id: req.user!.sessionId,
          },
        });
      }
      return expediente;
    });

    res.json(updated);
  } catch (error: any) {
    if (error instanceof ExpedienteActoError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    if (error instanceof ExpedienteUpdateError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: 'Error al actualizar expediente', detail: error.message });
  }
};

// 10. Agregar/Vincular Documento al Archivo del Expediente (Subida Transaccional con Rollback de Storage)
export const addExpedienteDocumento = async (req: Request, res: Response) => {
  let uploadedStorageKey: string | null = null;
  try {
    const { id } = req.params;
    const file = req.file;
    const { nombre, categoria, carpeta, observaciones } = req.body;
    const folderId = String(req.body.folder_id || '').trim() || null;
    const requisitoId = String(req.body.requisito_id || '').trim() || null;
    
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    }

    await assertMutableDocumentAppendix(req, id);

    if (!file) {
      return res.status(400).json({
        error: 'Se requiere seleccionar un archivo real.',
        detail: 'No se crearán registros documentales sin contenido binario porque después no pueden visualizarse ni descargarse.'
      });
    }

    const requisito = requisitoId
      ? await prisma.expedienteRequisitoDoc.findFirst({ where: { id: requisitoId, expediente_id: id } })
      : null;
    if (requisitoId && !requisito) {
      return res.status(404).json({ code: 'EXPEDIENTE_REQUIREMENT_NOT_FOUND', error: 'El requisito documental no pertenece al expediente.' });
    }

    const originalName = file.originalname;
    const carpetaTarget = carpeta || 'Administrativo';
    const categoriaTarget = String(categoria || 'PROYECTO').toUpperCase();
    if (!Object.values(DocCategoria).includes(categoriaTarget as DocCategoria)) {
      return res.status(400).json({
        code: 'INVALID_DOCUMENT_CATEGORY',
        error: 'La categoría documental no es válida.',
        allowed_categories: Object.values(DocCategoria),
      });
    }

    // 1. Supabase es el almacenamiento canónico; no duplicar cada carga en disco local.
    const fileBuffer = file.buffer || (file.path && fs.existsSync(file.path) ? fs.readFileSync(file.path) : null);
    if (!fileBuffer) {
      return res.status(400).json({ error: 'No se pudo procesar el contenido del archivo subido.' });
    }
    const canonicalMime = canonicalUploadedDocumentMime({ ...file, buffer: fileBuffer });

    const uniqueSuffix = Date.now() + '_' + Math.random().toString(36).substring(2, 9);
    uploadedStorageKey = `organizations/${req.user!.organizationId}/documentos/expedientes/${id}/${uniqueSuffix}_${file.originalname.replace(/[^a-zA-Z0-9_.-]/g, '_')}`;

    try {
      await uploadFile(fileBuffer, uploadedStorageKey, canonicalMime);
    } catch (storageErr: any) {
      return res.status(400).json({
        error: 'Error al subir archivo al almacenamiento.',
        detail: storageErr.message || 'Falla en servicio de almacenamiento Supabase Storage'
      });
    }

    // 2. Ejecutar transacción de Base de Datos
    try {
      const result = await prisma.$transaction(async (tx) => {
        const storageKeyFinal = uploadedStorageKey as string;
        const folder = folderId ? await tx.expedienteDocumentoCarpeta.findFirst({ where: {
          id: folderId, organization_id: req.user!.organizationId, expediente_id: id, archived_at: null,
        } }) : null;
        if (folderId && !folder) throw new ExpedienteUpdateError('La carpeta no pertenece al expediente activo.', 'EXP004_FOLDER_ACCESS_DENIED', 403);

        const doc = await tx.documento.create({
          data: {
            nombre_original: originalName,
            nombre_interno: storageKeyFinal,
            storage_key: storageKeyFinal,
            tipo: categoriaTarget,
            categoria: categoriaTarget as DocCategoria,
            mime_type: canonicalMime,
            size_bytes: file.size,
            checksum_sha256: createHash('sha256').update(fileBuffer).digest('hex'),
            subido_por_id: userId,
            expediente_id: id,
            estatus: DocEstatus.VIGENTE,
            observaciones: observaciones || `Cargado a carpeta ${carpetaTarget}`
          }
        });

        const expDoc = await tx.expedienteDocumento.create({
          data: {
            expediente_id: id,
            documento_id: doc.id,
            tipo_vinculo: carpetaTarget,
            creado_por_id: userId,
            estatus: 'ACTIVO',
            observaciones: `Categoría: ${categoriaTarget}`,
            origen: 'EXPEDIENTE',
            source_entity_type: 'EXPEDIENTE',
            source_entity_id: id,
            source_context: 'CARGA_DIRECTA',
            source_key: `EXPEDIENTE:EXPEDIENTE:${id}:${doc.id}:CARGA_DIRECTA`,
            document_version: createHash('sha256').update(fileBuffer).digest('hex'),
            provenance: { origin: 'EXPEDIENTE', direct_upload: true },
            carpeta_id: folder?.id || null,
            nombre_visual: nombre ? String(nombre).trim().slice(0, 500) : null,
          }
        });

        if (requisito) {
          await tx.requisitoDocumentoVinculo.create({
            data: {
              requisito_id: requisito.id,
              documento_id: doc.id,
              creado_por_id: userId,
              observaciones: 'Evidencia documental vinculada desde el expediente.',
            },
          });
          if (requisito.estatus !== 'VALIDADO') {
            await tx.expedienteRequisitoDoc.update({ where: { id: requisito.id }, data: { estatus: 'RECIBIDO' } });
          }
        }

        // Registrar Actividad Documental Auditoría
        await tx.expedienteActividad.create({
          data: {
            organization_id: req.user!.organizationId,
            expediente_id: id,
            tipo: 'DOCUMENTO',
            titulo: `Documento "${originalName}" Cargado al Archivo`,
            descripcion: `Carpeta: ${carpetaTarget} | Categoría: ${categoriaTarget} | Tamaño: ${(file.size / 1024).toFixed(1)} KB`,
            usuario_id: userId
          }
        });

        await tx.auditLog.create({
          data: {
            user_id: userId,
            accion: 'UPLOAD_EXPEDIENT_DOCUMENT',
            entidad: 'Documento',
            entidad_id: doc.id,
            valores_nuevos: {
              expediente_id: id,
              expediente_documento_id: expDoc.id,
              categoria: categoriaTarget,
              carpeta: carpetaTarget,
              carpeta_id: folder?.id || null,
              size_bytes: file.size,
              blob_copies: 0,
            },
            correlation_id: req.correlationId,
          },
        });

        return { doc, expDoc };
      });

      return res.status(201).json({
        success: true,
        documento: {
          id: result.doc.id,
          nombre_original: result.doc.nombre_original,
          storage_key: result.doc.storage_key,
          carpeta: result.expDoc.tipo_vinculo,
          estatus: result.doc.estatus,
          expediente_documento_id: result.expDoc.id,
          requisito_id: requisito?.id || null,
        }
      });
    } catch (txError: any) {
      if (uploadedStorageKey) {
        await deleteFile(uploadedStorageKey).catch(() => {});
      }
      return res.status(500).json({
        error: 'No se pudo crear el registro documental.',
        detail: txError.message
      });
    }
  } catch (error: any) {
    if (uploadedStorageKey) {
      await deleteFile(uploadedStorageKey).catch(() => {});
    }
    if (error instanceof ExpedienteUpdateError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: 'No se pudo vincular el documento al expediente.', detail: error.message });
  }
};

export const updateExpedienteRequisito = async (req: Request, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Tu sesión no es válida.' });
  const estatus = String(req.body.estatus || '').toUpperCase();
  const allowed = ['PENDIENTE', 'RECIBIDO', 'EN_REVISION', 'VALIDADO', 'RECHAZADO', 'VENCIDO', 'OMITIDO_JUSTIFICADO'];
  if (!allowed.includes(estatus)) return res.status(400).json({ code: 'REQUIREMENT_STATUS_INVALID', error: 'El estado documental no es válido.' });
  const observaciones = String(req.body.observaciones || '').trim();
  if (['RECHAZADO', 'OMITIDO_JUSTIFICADO'].includes(estatus) && observaciones.length < 5) {
    return res.status(400).json({ code: 'REQUIREMENT_REASON_REQUIRED', error: 'Explica el rechazo o la omisión justificada.' });
  }
  const current = await prisma.expedienteRequisitoDoc.findFirst({ where: { id: req.params.requisitoId, expediente_id: req.params.id } });
  if (!current) return res.status(404).json({ code: 'EXPEDIENTE_REQUIREMENT_NOT_FOUND', error: 'Requisito documental no encontrado.' });
  const updated = await prisma.$transaction(async (tx) => {
    const requirement = await tx.expedienteRequisitoDoc.update({
      where: { id: current.id },
      data: { estatus: estatus as any, observaciones: observaciones || current.observaciones },
    });
    await tx.auditLog.create({ data: {
      user_id: userId,
      accion: 'UPDATE_EXPEDIENTE_REQUIREMENT',
      entidad: 'ExpedienteRequisitoDoc',
      entidad_id: current.id,
      valores_anteriores: { estatus: current.estatus, observaciones: current.observaciones },
      valores_nuevos: { estatus, observaciones: observaciones || current.observaciones },
      correlation_id: req.correlationId,
    } });
    return requirement;
  });
  return res.json({ success: true, requisito: updated });
};

// 11. Eliminar Documento del Archivo (Soft Delete / Inactivar con Bitácora y Transacción Segura)
export const deleteExpedienteDocumento = async (req: Request, res: Response) => {
  try {
    const { id, documentoId } = req.params;
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    await assertMutableDocumentAppendix(req, id);

    const expDoc = await prisma.expedienteDocumento.findFirst({
      where: {
        expediente_id: id,
        OR: [{ documento_id: documentoId }, { id: documentoId }],
        estatus: 'ACTIVO'
      },
      include: { documento: true }
    });

    if (expDoc) {
      await prisma.$transaction(async (tx) => {
        await tx.expedienteDocumento.update({
          where: { id: expDoc.id },
          data: {
            estatus: 'INACTIVO',
            inactivado_at: new Date(),
            inactivado_por_id: userId
          }
        });

        await tx.expedienteActividad.create({
          data: {
            organization_id: req.user!.organizationId,
            expediente_id: id,
            tipo: 'DOCUMENTO',
            titulo: `Documento "${expDoc.documento.nombre_original}" Eliminado del Archivo`,
            descripcion: 'Documento retirado de la vista del expediente; el archivo se conserva internamente para auditoría.',
            usuario_id: userId
          }
        });
      });

      return res.json({ success: true, message: 'Documento eliminado exitosamente' });
    }

    // Compatibilidad con requisitos documentales antiguos que se mostraban como archivos.
    const legacyDoc = await prisma.expedienteRequisitoDoc.findFirst({
      where: { id: documentoId, expediente_id: id }
    });
    if (!legacyDoc) return res.status(404).json({ error: 'Documento no encontrado' });

    await prisma.$transaction(async (tx) => {
      await tx.expedienteRequisitoDoc.delete({ where: { id: documentoId } });

      await tx.expedienteActividad.create({
        data: {
          organization_id: req.user!.organizationId,
          expediente_id: id,
          tipo: 'DOCUMENTO',
          titulo: `Documento "${legacyDoc.nombre}" Eliminado del Archivo`,
          descripcion: 'Registro documental heredado eliminado del expediente',
          usuario_id: userId
        }
      });
    });

    res.json({ success: true, message: 'Documento eliminado exitosamente' });
  } catch (error: any) {
    if (error instanceof ExpedienteUpdateError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: 'Error al eliminar documento', detail: error.message });
  }
};

// 15. Actualizar Documento (Renombrar o Mover a Carpeta)
export const updateExpedienteDocumento = async (req: Request, res: Response) => {
  try {
    const { id, documentoId } = req.params;
    const { nombre, carpeta } = req.body;

    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    await assertMutableDocumentAppendix(req, id);

    const expDoc = await prisma.expedienteDocumento.findFirst({
      where: {
        expediente_id: id,
        OR: [{ documento_id: documentoId }, { id: documentoId }],
        estatus: 'ACTIVO'
      },
      include: { documento: true }
    });

    if (expDoc) {
      const result = await prisma.$transaction(async (tx) => {
        const cleanName = nombre ? String(nombre).trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 500) : '';
        const updatedDocument = expDoc.documento;

        const updatedLink = carpeta || cleanName
          ? await tx.expedienteDocumento.update({
              where: { id: expDoc.id },
              data: { ...(carpeta ? { tipo_vinculo: carpeta } : {}), ...(cleanName ? { nombre_visual: cleanName } : {}) }
            })
          : expDoc;

        if (userId) {
          await tx.expedienteActividad.create({
            data: {
              organization_id: req.user!.organizationId,
              expediente_id: id,
              tipo: 'DOCUMENTO',
              titulo: `Documento "${expDoc.documento.nombre_original}" Modificado`,
              descripcion: `Nuevo Nombre: "${nombre || expDoc.documento.nombre_original}" | Carpeta: ${carpeta || expDoc.tipo_vinculo}`,
              usuario_id: userId
            }
          });
        }

        return {
          id: updatedDocument.id,
          nombre: updatedLink.nombre_visual || updatedDocument.nombre_original,
          carpeta: updatedLink.tipo_vinculo
        };
      });

      return res.json({ success: true, documento: result });
    }

    const doc = await prisma.expedienteRequisitoDoc.findFirst({
      where: { id: documentoId, expediente_id: id }
    });
    if (!doc) return res.status(404).json({ error: 'Documento no encontrado' });

    let newObs = doc.observaciones || '';
    if (carpeta) {
      newObs = newObs.replace(/\[Carpeta: .*?\]/, `[Carpeta: ${carpeta}]`);
      if (!newObs.includes('[Carpeta:')) newObs = `[Carpeta: ${carpeta}] ${newObs}`;
    }

    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.expedienteRequisitoDoc.update({
        where: { id: documentoId },
        data: {
          nombre: nombre || doc.nombre,
          observaciones: newObs
        }
      });

      if (userId) {
        await tx.expedienteActividad.create({
          data: {
            organization_id: req.user!.organizationId,
            expediente_id: id,
            tipo: 'DOCUMENTO',
            titulo: `Documento "${doc.nombre}" Modificado`,
            descripcion: `Nuevo Nombre: "${nombre || doc.nombre}" | Carpeta: ${carpeta || 'Sin cambios'}`,
            usuario_id: userId
          }
        });
      }

      return updated;
    });

    res.json(result);
  } catch (error: any) {
    if (error instanceof ExpedienteUpdateError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: 'Error al actualizar documento', detail: error.message });
  }
};

// 16. Stream & Download para Documentos del Archivo mediante documentoId único
export const streamExpedienteDocumento = async (req: Request, res: Response) => {
  try {
    const { id, documentoId } = req.params;

    // 1. Validar el vínculo activo en ExpedienteDocumento o consultar Documento maestro
    const expDoc = await prisma.expedienteDocumento.findFirst({
      where: {
        expediente_id: id,
        OR: [{ documento_id: documentoId }, { id: documentoId }],
        estatus: 'ACTIVO'
      },
      include: { documento: true }
    });

    let doc: any = expDoc?.documento;
    if (!doc) {
      doc = await prisma.documento.findFirst({
        where: {
          id: documentoId,
          expediente_id: id,
          expedienteVinculos: { none: { expediente_id: id } }
        }
      });
    }

    if (!doc) {
      return res.status(404).json({ error: 'Documento no encontrado en el archivo del expediente' });
    }

    // 2. Buscar en almacenamiento local (uploads/)
    const docsDir = path.join(__dirname, '../../uploads/documentos');
    
    let filePath = '';
    const candidates = [
      doc.nombre_interno ? path.join(docsDir, path.basename(doc.nombre_interno)) : '',
      doc.storage_key ? path.join(docsDir, path.basename(doc.storage_key)) : ''
    ];

    for (const cand of candidates) {
      if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        filePath = cand;
        break;
      }
    }

    const mimeType = doc.mime_type || (doc.nombre_original.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(doc.nombre_original)}"`);

    if (filePath) {
      return fs.createReadStream(filePath).pipe(res);
    }

    // 3. Descargar desde Supabase Storage si no está en disco local
    try {
      const fileBuffer = await downloadFile(doc.storage_key || doc.nombre_interno);
      return res.send(fileBuffer);
    } catch (supaErr) {
      return res.status(404).json({ error: 'El archivo físico no se encuentra en el almacenamiento.' });
    }
  } catch (error: any) {
    res.status(500).json({ error: 'Error al visualizar documento', detail: error.message });
  }
};

export const downloadExpedienteDocumento = async (req: Request, res: Response) => {
  try {
    const { id, documentoId } = req.params;

    const expDoc = await prisma.expedienteDocumento.findFirst({
      where: {
        expediente_id: id,
        OR: [{ documento_id: documentoId }, { id: documentoId }],
        estatus: 'ACTIVO'
      },
      include: { documento: true }
    });

    let doc: any = expDoc?.documento;
    if (!doc) {
      doc = await prisma.documento.findFirst({
        where: {
          id: documentoId,
          expediente_id: id,
          expedienteVinculos: { none: { expediente_id: id } }
        }
      });
    }

    if (!doc) {
      return res.status(404).json({ error: 'Documento no encontrado en el archivo del expediente' });
    }

    const docsDir = path.join(__dirname, '../../uploads/documentos');

    let filePath = '';
    const candidates = [
      doc.nombre_interno ? path.join(docsDir, path.basename(doc.nombre_interno)) : '',
      doc.storage_key ? path.join(docsDir, path.basename(doc.storage_key)) : ''
    ];

    for (const cand of candidates) {
      if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        filePath = cand;
        break;
      }
    }

    if (filePath) {
      return res.download(filePath, doc.nombre_original);
    }

    try {
      const fileBuffer = await downloadFile(doc.storage_key || doc.nombre_interno);
      res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.nombre_original)}"`);
      return res.send(fileBuffer);
    } catch (supaErr) {
      return res.status(404).json({ error: 'No fue posible descargar el archivo del almacenamiento.' });
    }
  } catch (error: any) {
    res.status(500).json({ error: 'No fue posible descargar el archivo', detail: error.message });
  }
};

// 12. Administrar Adjuntos Específicos por Movimiento (Comprobante, Factura PDF, Factura XML)
export const updateMovimientoAdjunto = async (req: Request, res: Response) => {
  try {
    const { id, movimientoId } = req.params;
    const { tipo_adjunto, accion } = req.body;

    if (accion !== 'ARCHIVAR') {
      return res.status(400).json({
        error: 'Acción no válida',
        detail: 'Los adjuntos solo pueden archivarse o sustituirse; nunca se eliminan físicamente.'
      });
    }
    if (!['COMPROBANTE', 'FACTURA_PDF', 'FACTURA_XML'].includes(tipo_adjunto)) {
      return res.status(400).json({ error: 'Tipo de adjunto no válido' });
    }
    const actor = await resolveActiveFinancialActor(req);
    if (!actor) return res.status(401).json({ error: 'Se requiere un usuario activo para archivar el adjunto.' });

    const mov = await prisma.movimientoFinanciero.findFirst({
      where: { id: movimientoId, expediente_id: id }
    });

    if (!mov) return res.status(404).json({ error: 'Movimiento no encontrado' });

    let currentRefData: any = {};
    try {
      if (mov.referencia && mov.referencia.startsWith('{')) {
        currentRefData = JSON.parse(mov.referencia);
      } else if (mov.referencia) {
        currentRefData = { nota: mov.referencia };
      }
    } catch (e) {
      currentRefData = { nota: mov.referencia };
    }

    const updateData: Prisma.MovimientoFinancieroUpdateInput = {};

    if (tipo_adjunto === 'COMPROBANTE') {
      updateData.comprobante_url = null;
      currentRefData.comprobante_nombre = null;
      currentRefData.comprobante_file = null;
      currentRefData.comprobante_mime = null;
      currentRefData.comprobante_size = null;
    } else if (tipo_adjunto === 'FACTURA_PDF') {
      updateData.factura_url = null;
      currentRefData.factura_pdf_nombre = null;
      currentRefData.factura_pdf_file = null;
      currentRefData.factura_pdf_mime = null;
      currentRefData.factura_pdf_size = null;
    } else if (tipo_adjunto === 'FACTURA_XML') {
      currentRefData.factura_xml_url = null;
      currentRefData.factura_xml_nombre = null;
      currentRefData.factura_xml_file = null;
      currentRefData.factura_xml_mime = null;
      currentRefData.factura_xml_size = null;
    }

    updateData.referencia = JSON.stringify(currentRefData);

    const updatedMov = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:movimiento-adjunto:${movimientoId}:${tipo_adjunto}`}))`);
      await tx.movimientoDocumento.updateMany({
        where: { movimiento_id: movimientoId, tipo_vinculo: tipo_adjunto, estatus: 'ACTIVO' },
        data: {
          estatus: 'INACTIVO',
          inactivado_at: new Date(),
          inactivado_por_id: actor.id,
          motivo_inactivacion: 'Archivado desde el expediente',
        },
      });
      const result = await tx.movimientoFinanciero.update({
        where: { id: movimientoId },
        data: updateData
      });

      await tx.expedienteActividad.create({
        data: {
          organization_id: req.user!.organizationId,
          expediente_id: id,
          tipo: 'DOCUMENTO',
          titulo: `Adjunto financiero archivado (${tipo_adjunto})`,
          descripcion: `El archivo dejó de ser vigente en "${mov.concepto}"; su historial fue conservado.`,
          usuario_id: actor.id,
        },
      });
      await tx.auditLog.create({
        data: {
          user_id: actor.id,
          accion: 'ARCHIVE_FINANCIAL_ATTACHMENT',
          entidad: 'MovimientoFinanciero',
          entidad_id: movimientoId,
          valores_nuevos: { expediente_id: id, tipo_adjunto, almacenamiento_conservado: true },
          correlation_id: (req as any).correlationId,
        },
      });

      return result;
    });

    res.json({ success: true, movimiento: updatedMov });
  } catch (error: any) {
    res.status(500).json({ error: 'Error al actualizar adjunto financiero', detail: error.message });
  }
};





import multer from 'multer';

// Las cargas del archivo documental se envían directamente a Supabase sin
// crear una segunda copia temporal en uploads/finanzas.
export const uploadDocumentoMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DOCUMENT_UPLOAD_MAX_BYTES, files: 1 }
});

const FINANZAS_DIR = path.join(__dirname, '../../uploads/finanzas');
if (!fs.existsSync(FINANZAS_DIR)) {
  fs.mkdirSync(FINANZAS_DIR, { recursive: true });
}

export const uploadMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DOCUMENT_UPLOAD_MAX_BYTES, files: 1 }
});

export const uploadMovimientoAdjuntoFile = async (req: Request, res: Response) => {
  let uploadedStorageKey: string | null = null;
  try {
    const { id, movimientoId } = req.params;
    const { tipo_adjunto } = req.body;
    const file = req.file;

    if (!file) {
      return res.status(400).json({ error: 'No se recibió ningún archivo' });
    }

    const actor = await resolveActiveFinancialActor(req);
    if (!actor) return res.status(401).json({ error: 'Se requiere un usuario activo para cargar el adjunto.' });

    const acceptedFiles: Record<string, { mime: string[]; extensions: string[]; documentType: string }> = {
      COMPROBANTE: {
        mime: ['application/pdf', 'image/jpeg', 'image/png'],
        extensions: ['.pdf', '.jpg', '.jpeg', '.png'],
        documentType: 'COMPROBANTE_PAGO',
      },
      FACTURA_PDF: { mime: ['application/pdf'], extensions: ['.pdf'], documentType: 'FACTURA_PDF' },
      FACTURA_XML: {
        mime: ['application/xml', 'text/xml', 'application/octet-stream'],
        extensions: ['.xml'],
        documentType: 'FACTURA_XML',
      },
    };
    const attachmentRule = acceptedFiles[tipo_adjunto];
    const extension = path.extname(file.originalname).toLowerCase();
    if (!attachmentRule || !attachmentRule.extensions.includes(extension) || !attachmentRule.mime.includes(file.mimetype)) {
      return res.status(400).json({ error: 'El tipo o formato del archivo no es válido para este adjunto.' });
    }

    const mov = await prisma.movimientoFinanciero.findFirst({
      where: { id: movimientoId, expediente_id: id }
    });
    if (!mov) return res.status(404).json({ error: 'Movimiento no encontrado' });

    let currentRefData: any = {};
    try {
      if (mov.referencia && mov.referencia.startsWith('{')) {
        currentRefData = JSON.parse(mov.referencia);
      } else if (mov.referencia) {
        currentRefData = { nota: mov.referencia };
      }
    } catch (e) {
      currentRefData = { nota: mov.referencia };
    }

    const cleanName = file.originalname.replace(/[^a-zA-Z0-9_.-]/g, '_');
    uploadedStorageKey = `organizations/${req.user!.organizationId}/finanzas/${id}/${movimientoId}/${Date.now()}_${cleanName}`;
    await uploadFile(file.buffer, uploadedStorageKey, file.mimetype);

    const updateData: Prisma.MovimientoFinancieroUpdateInput = {};
    let accionDesc = '';

    if (tipo_adjunto === 'COMPROBANTE') {
      updateData.comprobante_url = uploadedStorageKey;
      currentRefData.comprobante_nombre = file.originalname;
      currentRefData.comprobante_file = uploadedStorageKey;
      currentRefData.comprobante_mime = file.mimetype;
      currentRefData.comprobante_size = file.size;
      accionDesc = `Cargado/Sustituido Comprobante de Pago (${file.originalname})`;
    } else if (tipo_adjunto === 'FACTURA_PDF') {
      updateData.factura_url = uploadedStorageKey;
      currentRefData.factura_pdf_nombre = file.originalname;
      currentRefData.factura_pdf_file = uploadedStorageKey;
      currentRefData.factura_pdf_mime = file.mimetype;
      currentRefData.factura_pdf_size = file.size;
      accionDesc = `Cargada/Sustituida Factura PDF (${file.originalname})`;
    } else if (tipo_adjunto === 'FACTURA_XML') {
      currentRefData.factura_xml_nombre = file.originalname;
      currentRefData.factura_xml_file = uploadedStorageKey;
      currentRefData.factura_xml_url = uploadedStorageKey;
      currentRefData.factura_xml_mime = file.mimetype || 'application/xml';
      currentRefData.factura_xml_size = file.size;
      accionDesc = `Cargada/Sustituida Factura XML (${file.originalname})`;
    } else {
      await deleteFile(uploadedStorageKey).catch(() => {});
      return res.status(400).json({ error: 'Tipo de adjunto no válido' });
    }

    updateData.referencia = JSON.stringify(currentRefData);

    const updatedMov = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:movimiento-adjunto:${movimientoId}:${tipo_adjunto}`}))`);
      await tx.movimientoDocumento.updateMany({
        where: { movimiento_id: movimientoId, tipo_vinculo: tipo_adjunto, estatus: 'ACTIVO' },
        data: {
          estatus: 'SUSTITUIDO',
          inactivado_at: new Date(),
          inactivado_por_id: actor.id,
          motivo_inactivacion: `Sustituido por ${file.originalname}`,
        },
      });
      const document = await tx.documento.create({
        data: {
          nombre_original: file.originalname,
          nombre_interno: uploadedStorageKey!,
          tipo: attachmentRule.documentType,
          categoria: 'OTROS',
          storage_key: uploadedStorageKey!,
          mime_type: file.mimetype,
          size_bytes: file.size,
          estatus: 'VIGENTE',
          subido_por_id: actor.id,
          expediente_id: id,
          observaciones: `Adjunto ${tipo_adjunto} del movimiento ${movimientoId}`,
        },
      });
      await tx.movimientoDocumento.create({
        data: {
          movimiento_id: movimientoId,
          documento_id: document.id,
          tipo_vinculo: tipo_adjunto,
          creado_por_id: actor.id,
          estatus: 'ACTIVO',
          observaciones: accionDesc,
        },
      });
      const result = await tx.movimientoFinanciero.update({
        where: { id: movimientoId },
        data: updateData
      });

      await tx.expedienteActividad.create({
        data: {
          organization_id: req.user!.organizationId,
          expediente_id: id,
          tipo: 'DOCUMENTO',
          titulo: `Adjunto financiero vigente (${tipo_adjunto})`,
          descripcion: `${accionDesc} en movimiento "${mov.concepto}" ($${mov.monto})`,
          usuario_id: actor.id,
        },
      });
      await tx.auditLog.create({
        data: {
          user_id: actor.id,
          accion: 'UPLOAD_FINANCIAL_ATTACHMENT',
          entidad: 'Documento',
          entidad_id: document.id,
          valores_nuevos: { movimiento_id: movimientoId, expediente_id: id, tipo_adjunto, storage_key: uploadedStorageKey },
          correlation_id: (req as any).correlationId,
        },
      });

      return result;
    });

    uploadedStorageKey = null;
    res.json(updatedMov);
  } catch (error: any) {
    if (uploadedStorageKey) await deleteFile(uploadedStorageKey).catch(() => {});
    res.status(500).json({ error: 'Error al procesar carga de archivo adjunto', detail: error.message });
  }
};

export const streamMovimientoAdjunto = async (req: Request, res: Response) => {
  try {
    const { id, movimientoId, tipo } = req.params;

    const mov = await prisma.movimientoFinanciero.findFirst({
      where: { id: movimientoId, expediente_id: id }
    });
    if (!mov) return res.status(404).json({ error: 'Movimiento no encontrado' });

    let refObj: any = {};
    try {
      if (mov.referencia && mov.referencia.startsWith('{')) refObj = JSON.parse(mov.referencia);
    } catch (e) {}

    let targetFilename = '';
    let originalName = '';
    let mimeType = 'application/octet-stream';

    if (tipo === 'COMPROBANTE') {
      targetFilename = refObj.comprobante_file || mov.comprobante_url || '';
      originalName = refObj.comprobante_nombre || 'comprobante_pago.pdf';
      mimeType = refObj.comprobante_mime || (originalName.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
    } else if (tipo === 'FACTURA_PDF') {
      targetFilename = refObj.factura_pdf_file || mov.factura_url || '';
      originalName = refObj.factura_pdf_nombre || 'factura.pdf';
      mimeType = 'application/pdf';
    } else if (tipo === 'FACTURA_XML') {
      targetFilename = refObj.factura_xml_file || '';
      originalName = refObj.factura_xml_nombre || 'factura.xml';
      mimeType = 'application/xml; charset=utf-8';
    }

    if (!targetFilename) {
      return res.status(404).json({ error: 'El archivo no se encuentra en el almacenamiento' });
    }

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(originalName)}"`);

    const filePath = path.join(FINANZAS_DIR, path.basename(targetFilename));
    if (fs.existsSync(filePath)) return fs.createReadStream(filePath).pipe(res);

    try {
      const fileBuffer = await downloadFile(targetFilename);
      return res.send(fileBuffer);
    } catch (storageError) {
      return res.status(404).json({ error: 'El archivo no se encuentra en el almacenamiento' });
    }
  } catch (error: any) {
    res.status(500).json({ error: 'Error al visualizar archivo adjunto', detail: error.message });
  }
};

export const downloadMovimientoAdjunto = async (req: Request, res: Response) => {
  try {
    const { id, movimientoId, tipo } = req.params;

    const mov = await prisma.movimientoFinanciero.findFirst({
      where: { id: movimientoId, expediente_id: id }
    });
    if (!mov) return res.status(404).json({ error: 'Movimiento no encontrado' });

    let refObj: any = {};
    try {
      if (mov.referencia && mov.referencia.startsWith('{')) refObj = JSON.parse(mov.referencia);
    } catch (e) {}

    let targetFilename = '';
    let originalName = '';

    if (tipo === 'COMPROBANTE') {
      targetFilename = refObj.comprobante_file || mov.comprobante_url || '';
      originalName = refObj.comprobante_nombre || 'comprobante_pago.pdf';
    } else if (tipo === 'FACTURA_PDF') {
      targetFilename = refObj.factura_pdf_file || mov.factura_url || '';
      originalName = refObj.factura_pdf_nombre || 'factura.pdf';
    } else if (tipo === 'FACTURA_XML') {
      targetFilename = refObj.factura_xml_file || '';
      originalName = refObj.factura_xml_nombre || 'factura.xml';
    }

    if (!targetFilename) {
      return res.status(404).json({ error: 'No fue posible descargar el archivo' });
    }

    const filePath = path.join(FINANZAS_DIR, path.basename(targetFilename));
    if (fs.existsSync(filePath)) {
      return res.download(filePath, originalName, (err) => {
        if (err && !res.headersSent) res.status(500).json({ error: 'No fue posible descargar el archivo' });
      });
    }

    try {
      const fileBuffer = await downloadFile(targetFilename);
      res.setHeader('Content-Type', refObj[`${tipo.toLowerCase()}_mime`] || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(originalName)}"`);
      return res.send(fileBuffer);
    } catch (storageError) {
      return res.status(404).json({ error: 'El archivo no se encuentra en el almacenamiento' });
    }
  } catch (error: any) {
    res.status(500).json({ error: 'No fue posible descargar el archivo', detail: error.message });
  }
};

export const getTiposActo = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    const tipos = await prisma.tipoActo.findMany({
      where: {
        activo: true,
        archived_at: null,
        OR: [{ organization_id: null }, { organization_id: req.user.organizationId }],
        configuracionesOperativas: { some: { organization_id: req.user.organizationId, activa: true } },
      },
      orderBy: { nombre: 'asc' },
      include: {
        configuracionesOperativas: {
          where: { organization_id: req.user.organizationId, activa: true },
          select: { id: true, clasificacion: true, familia: true, nombre_personalizado: true, descripcion_personalizada: true, revision: true },
          take: 1,
        },
        tipoActoCaracteresCompareciente: {
          where: { caracter: { activo: true, OR: [{ organization_id: null }, { organization_id: req.user.organizationId }] } },
          include: { caracter: true },
          orderBy: [{ sugerido: 'desc' }, { orden: 'asc' }],
        },
      },
    });
    res.json(tipos);
  } catch (error: any) {
    res.status(500).json({ error: 'Error al obtener tipos de acto', detail: error.message });
  }
};
