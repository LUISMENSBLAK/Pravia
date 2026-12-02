import { Request, Response } from 'express';
import prisma from '../config/prisma';
import { CotizacionEtapaContractual, CotizacionEstado, Prisma, Role } from '@prisma/client';
import { logAudit } from '../utils/auditLogger';
import {
  CotizacionBusinessError,
  evaluateConversionEligibility,
  getAllowedCotizacionTransitions,
  validateCotizacionTransition,
} from '../domain/cotizacionWorkflow';
import { CotizacionConversionService } from '../services/cotizacionConversion.service';
import { canAccessCotizacion, canAccessDocumento, canAccessProspecto, cotizacionObjectWhere, cotizacionReadWhere } from '../services/objectAccess.service';
import { buildQuoteAnalytics, parseQuoteListQuery, quoteAnalyticsRange } from '../domain/quoteQuery';
import { recognizeAcceptedQuote } from '../services/honorarioRecognition.service';
import { ProspectWorkflowService } from '../services/prospectWorkflow.service';
import { prospectWorkflowError } from './prospectWorkflowError';
import { CotizacionWorkflowService } from '../services/cotizacionWorkflow.service';
import { allowedQuoteActions, QuoteContractError, quoteKnowledge, quoteStageLabel } from '../domain/cotizacionContract';
import { BudgetValidationError, budgetTotals, moneyToCents, normalizeEditableBudgetConcepts, withDerivedHonorariosIva } from '../domain/expedienteBudget';
import { QuoteDocumentError, quoteDocumentService } from '../services/quoteDocument.service';
import { QuoteBudgetError, QuoteBudgetService } from '../services/quoteBudget.service';
import { downloadFile } from '../services/supabase.service';
import { ExpedienteOpeningError } from '../services/expedienteOpening.service';
import { OrganizationFolioError } from '../services/organizationFolio.service';
import { activeOrganizationMembershipWhere } from '../auth/organizationMembership';
import { quoteAIProposalService, QuoteAIError } from '../services/quoteAIProposal.service';
import { quoteEmailAIService, QuoteEmailAIError } from '../services/quoteEmailAI.service';

const cotizacionConversionService = new CotizacionConversionService(prisma);
const cotizacionWorkflowService = new CotizacionWorkflowService(prisma);
const quoteBudgetService = new QuoteBudgetService(prisma);
const quoteFrozenStages = new Set<CotizacionEtapaContractual>([
  CotizacionEtapaContractual.ACEPTADA,
  CotizacionEtapaContractual.ACEPTO_ANTICIPO,
  CotizacionEtapaContractual.CONVERTIDA_EXPEDIENTE,
]);

const normalizeQuoteConcepts = (raw: unknown) => withDerivedHonorariosIva(normalizeEditableBudgetConcepts(
  Array.isArray(raw) ? raw.map((item: any) => ({
    concepto: item?.concepto,
    importe: item?.importe ?? item?.monto,
    categoria: item?.categoria,
    tratamiento_iva: item?.tratamiento_iva,
    iva_tasa: item?.iva_tasa,
    regla_fiscal_fuente: item?.regla_fiscal_fuente,
    regla_fiscal_version: item?.regla_fiscal_version,
  })) : raw,
));

const quoteBudgetResponse = (rows: any[]) => {
  const concepts = rows.map((row, orden) => ({
    id: row.id,
    concepto: row.concepto,
    categoria: row.categoria,
    importe: String(row.importe),
    importeCents: moneyToCents(String(row.importe)),
    orden,
    origen: row.origen,
    tratamiento_iva: row.tratamiento_iva,
    iva_tasa: row.iva_tasa == null ? null : String(row.iva_tasa),
    regla_fiscal_fuente: row.regla_fiscal_fuente,
    regla_fiscal_version: row.regla_fiscal_version,
  }));
  const totals = budgetTotals(concepts);
  return {
    concepts: concepts.map(({ importeCents: _ignored, ...item }) => item),
    totals: {
      honorarios: totals.honorarios,
      iva_honorarios: totals.iva_honorarios,
      subtotal_honorarios: totals.subtotal_honorarios,
      impuestos_derechos: totals.subtotal_impuestos_derechos,
      otros_gastos: totals.otros_gastos,
      iva_otros_gastos: totals.iva_otros_gastos,
      subtotal_otros_gastos: totals.subtotal_otros_gastos,
      requires_review: totals.requiresReview,
      total: totals.total,
    },
  };
};

const quoteWorkflowError = (res: Response, error: unknown) => {
  if (error instanceof QuoteEmailAIError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error instanceof QuoteAIError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error instanceof QuoteContractError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error instanceof QuoteBudgetError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error instanceof BudgetValidationError) return res.status(400).json({ error: error.message, code: error.code });
  if (error instanceof CotizacionBusinessError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error instanceof ExpedienteOpeningError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error instanceof OrganizationFolioError) return res.status(error.status).json({ error: error.message, code: error.code });
  console.error('[QUOTE_WORKFLOW_ERROR]', error);
  return res.status(500).json({ error: 'No fue posible completar la operación.', code: 'COT001_OPERATION_FAILED' });
};

export const draftCotizacionEmailWithAI = async (req: Request, res: Response) => {
  try {
    const idempotencyKey = String(req.get('Idempotency-Key') || req.body?.idempotency_key || '').trim();
    return res.json(await quoteEmailAIService.draft(req.user!, req.params.id, idempotencyKey, req.correlationId));
  }
  catch (error) { return quoteWorkflowError(res, error); }
};

export const generateCotizacionAIProposal = async (req: Request, res: Response) => {
  try {
    const result = await quoteAIProposalService.generate(req.user!, req.params.id, { ...(req.body || {}), idempotency_key: req.get('Idempotency-Key') || req.body?.idempotency_key });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) { return quoteWorkflowError(res, error); }
};

export const decideCotizacionAIProposal = async (req: Request, res: Response) => {
  try { return res.json(await quoteAIProposalService.decide(req.user!, req.params.id, req.params.proposalId, req.body || {})); }
  catch (error) { return quoteWorkflowError(res, error); }
};

const quoteWorkflowSummary = (quote: any, req: Request) => ({
  stage: quote.etapa_contractual,
  stageLabel: quoteStageLabel(quote.etapa_contractual),
  stageEnteredAt: quote.transicion_actual?.effective_at ?? null,
  knowledge: quoteKnowledge(quote.etapa_contractual),
  version: quote.version_operativa,
  actions: req.user?.permissions.includes('cotizaciones.write') &&
    (['DIRECCION', 'ADMINISTRACION', 'RECEPCION'].includes(req.user.rol) || quote.user_id === req.user.id ||
      quote.collaborators?.some((item: { user_id: string }) => item.user_id === req.user?.id))
    ? allowedQuoteActions(quote.etapa_contractual)
      .filter((action) => action !== 'CONVERTIR' || req.user?.permissions.includes('expedientes.write'))
    : [],
});

export const getCotizaciones = async (req: Request, res: Response) => {
  try {
    const parsed = parseQuoteListQuery(req.query as Record<string, unknown>);
    const scope: any = req.user ? cotizacionReadWhere(req.user) : {};
    const where: any = { ...scope };
    if (parsed.states.length === 1) where.estado = parsed.states[0];
    else if (parsed.states.length > 1) where.estado = { in: parsed.states };
    if (parsed.responsible) where.user_id = parsed.responsible;
    if (parsed.act) where.AND = [{ OR: [{ actos: { some: { tipo_acto: { nombre: { equals: parsed.act, mode: 'insensitive' } } } } }, { etapa_contractual: null, prospecto: { is: { tipo_acto: { equals: parsed.act, mode: 'insensitive' } } } }] }];
    if (parsed.dateFrom || parsed.dateTo) where.created_at = { ...(parsed.dateFrom ? { gte: parsed.dateFrom } : {}), ...(parsed.dateTo ? { lte: parsed.dateTo } : {}) };
    if (parsed.search) {
      where.OR = [
        ...(parsed.exactId ? [{ id: parsed.exactId }] : []),
        { numero_solicitud: { contains: parsed.search, mode: 'insensitive' } },
        { numero_cotizacion: { contains: parsed.search, mode: 'insensitive' } },
        { prospecto: { is: { nombre: { contains: parsed.search, mode: 'insensitive' } } } },
        { etapa_contractual: null, prospecto: { is: { tipo_acto: { contains: parsed.search, mode: 'insensitive' } } } },
        { solicitante_formal: { is: { nombre_busqueda: { contains: parsed.search, mode: 'insensitive' } } } },
        { cliente_provisional_nombre: { contains: parsed.search, mode: 'insensitive' } },
        { actos: { some: { tipo_acto: { nombre: { contains: parsed.search, mode: 'insensitive' } } } } },
      ];
    }

    const cotizaciones = await prisma.cotizacion.findMany({
      where,
      ...(parsed.paginated ? { skip: parsed.skip, take: parsed.pageSize } : {}),
      include: {
        prospecto: { select: { nombre: true, tipo_acto: true } },
        solicitante_formal: { select: { id: true, nombre_busqueda: true, tipo_persona: true, estatus: true, archived_at: true } },
        actos: { include: { tipo_acto: { select: { id: true, nombre: true } } }, orderBy: { orden: 'asc' } },
        notaria: { select: { nombre: true } },
        creada_por: { select: { nombre: true } },
        collaborators: { where: { active: true }, select: { user_id: true } },
        versiones: { orderBy: { version: 'desc' }, ...(parsed.paginated ? { take: 1 } : {}) },
        pagos: {
          where: { categoria_ingreso: 'ANTICIPO_NOTARIA' },
          select: { id: true, monto: true, estatus: true, categoria_ingreso: true, fecha_pago: true },
        },
        expediente: parsed.paginated ? { select: { id: true, numero_pravia: true } } : true,
        transicion_actual: true,
        ...(parsed.paginated ? { seguimientos: { orderBy: { created_at: 'desc' as const }, take: 1 } } : {}),
      },
      orderBy: { [parsed.sortBy]: parsed.sortOrder },
    });
    const rows = cotizaciones.map((quote) => ({ ...quote, workflow: quoteWorkflowSummary(quote, req) }));
    if (!parsed.paginated) return res.json(rows);

    const analyticsRange = quoteAnalyticsRange(parsed.period);
    const [total, sent, accepted, amount, stateCounts, facetRows, analyticsRows] = await Promise.all([
      prisma.cotizacion.count({ where }),
      prisma.cotizacion.count({ where: { ...where, fecha_enviada_cliente: { not: null } } }),
      prisma.cotizacion.count({ where: { ...where, fecha_aceptacion_cliente: { not: null } } }),
      prisma.cotizacion.aggregate({ where, _sum: { total_cliente: true } }),
      prisma.cotizacion.groupBy({ by: ['estado'], where, _count: { _all: true } }),
      prisma.cotizacion.findMany({ where: scope, select: { etapa_contractual: true, actos: { select: { tipo_acto: { select: { nombre: true } } } }, prospecto: { select: { tipo_acto: true } }, creada_por: { select: { id: true, nombre: true, apellido: true } } } }),
      prisma.cotizacion.findMany({
        where: { ...where, fecha_enviada_cliente: { gte: analyticsRange.start, lt: analyticsRange.end } },
        select: { fecha_enviada_cliente: true, fecha_aceptacion_cliente: true, total_cliente: true },
      }),
    ]);
    const totalPages = Math.max(1, Math.ceil(total / parsed.pageSize));
    const responsibles = Array.from(new Map(facetRows.map((item) => [item.creada_por.id, { id: item.creada_por.id, name: `${item.creada_por.nombre}${item.creada_por.apellido ? ` ${item.creada_por.apellido}` : ''}` }])).values()).sort((a, b) => a.name.localeCompare(b.name, 'es'));
    const acts = Array.from(new Set(facetRows.flatMap((item) => item.actos?.length ? item.actos.map((act) => act.tipo_acto.nombre) : !item.etapa_contractual && item.prospecto?.tipo_acto ? [item.prospecto.tipo_acto] : []))).sort((a, b) => a.localeCompare(b, 'es'));
    return res.json({
      data: rows,
      meta: {
        page: parsed.page,
        pageSize: parsed.pageSize,
        total,
        totalPages,
        hasNextPage: parsed.page < totalPages,
        hasPreviousPage: parsed.page > 1,
        countsByState: Object.fromEntries(stateCounts.map((item) => [item.estado, item._count._all])),
        metrics: {
          sent,
          accepted,
          totalAmount: Number(amount._sum.total_cliente ?? 0),
          conversionRate: sent ? Number(((accepted / sent) * 100).toFixed(1)) : null,
        },
      },
      facets: { acts, responsibles },
      analytics: buildQuoteAnalytics(analyticsRows, parsed.period),
    });
  } catch (error: any) {
    res.status(500).json({ error: 'No fue posible obtener las cotizaciones.', code: 'QUOTE_LIST_FAILED' });
  }
};

export const getCotizacionById = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const cotizacion = await prisma.cotizacion.findUnique({
      where: { id },
      include: {
        prospecto: {
          include: {
            documentos: true
          }
        },
        notaria: true,
        fuente_notarial: { include: { documento: { select: { id: true, nombre_original: true, mime_type: true } } } },
        versiones: { orderBy: { version: 'desc' }, include: { conceptos: { orderBy: { orden: 'asc' } } } },
        conceptos: { orderBy: { orden: 'asc' } },
        actos: { include: { tipo_acto: { select: { id: true, nombre: true, codigo_catalogo: true } } }, orderBy: { orden: 'asc' } },
        solicitante_formal: { select: { id: true, nombre_busqueda: true, tipo_persona: true, estatus: true, archived_at: true } },
        propuestasIA: { where: { status: 'PENDIENTE' }, orderBy: { created_at: 'desc' }, take: 1 },
        documentos: true,
        pagos: true,
        expediente: true,
        creada_por: { select: { nombre: true } },
        collaborators: { where: { active: true }, select: { user_id: true, assigned_at: true } },
      }
    });

    if (!cotizacion) return res.status(404).json({ error: 'Cotización no encontrada' });
    const workflow = await cotizacionWorkflowService.read(req.user!, id);
    const conversion = evaluateConversionEligibility(cotizacion);
    if (workflow.stage && cotizacion.actos.length) {
      const actIds = cotizacion.actos.map((item) => item.tipo_acto_id);
      const [activeActs, configuredCharacters] = await Promise.all([
        prisma.tipoActo.findMany({
          where: { id: { in: actIds }, activo: true, archived_at: null, OR: [{ organization_id: null }, { organization_id: req.user!.organizationId }] },
          select: { id: true },
        }),
        prisma.tipoActoCaracterCompareciente.findMany({
          where: {
            tipo_acto_id: { in: actIds },
            caracter: { activo: true, OR: [{ organization_id: null }, { organization_id: req.user!.organizationId }] },
          },
          select: { tipo_acto_id: true },
        }),
      ]);
      const activeActIds = new Set(activeActs.map((item) => item.id));
      const configuredActIds = new Set(configuredCharacters.map((item) => item.tipo_acto_id));
      for (const item of cotizacion.actos) {
        if (!activeActIds.has(item.tipo_acto_id)) {
          conversion.failures.push(`El acto ${item.tipo_acto.nombre} está inactivo o no disponible para esta Notaría.`);
          conversion.eligible = false;
          continue;
        }
        if (!configuredActIds.has(item.tipo_acto_id)) {
          conversion.failures.push(`Configura los caracteres de comparecientes del acto ${item.tipo_acto.nombre} antes de convertir.`);
          conversion.eligible = false;
        }
      }
    }
    const safeCotizacion = {
      ...cotizacion,
      versiones: cotizacion.versiones || [],
      documentos: cotizacion.documentos || [],
      pagos: cotizacion.pagos || [],
      fuente_notarial: req.user?.permissions.includes('documentos.read') ? cotizacion.fuente_notarial : null,
      transiciones_permitidas: getAllowedCotizacionTransitions(cotizacion.estado, Boolean(cotizacion.fuente_notarial_id)),
      conversion,
      presupuesto: quoteBudgetResponse(cotizacion.conceptos),
      workflow,
    };
    res.json(safeCotizacion);
  } catch (error: any) {
    return quoteWorkflowError(res, error);
  }
};

/**
 * Vincula un acto del catálogo canónico mientras la cotización todavía se está
 * preparando. La restricción única de CotizacionActo convierte reintentos y
 * doble clic en una sola relación persistida.
 */
const actTypeDetails = { tipo_acto: { select: { id: true, nombre: true, codigo_catalogo: true } } } as const;
const editableActStages: readonly CotizacionEtapaContractual[] = ['BORRADOR', 'EN_ELABORACION'];
const actUuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

async function lockQuoteActEditing(tx: Prisma.TransactionClient, actor: NonNullable<Request['user']>, quoteId: string) {
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:cot001:${actor.organizationId}:${quoteId}`}))`);
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:quote-budget:${actor.organizationId}:${quoteId}`}))`);
  const quote = await tx.cotizacion.findFirst({ where: { id: quoteId, ...cotizacionObjectWhere(actor) }, select: { etapa_contractual: true, expediente: { select: { id: true } } } });
  if (!quote) throw new QuoteContractError(404, 'COT001_NOT_FOUND', 'No se encontró la cotización o no tienes acceso.');
  if (quote.expediente || !quote.etapa_contractual || !editableActStages.includes(quote.etapa_contractual)) {
    throw new QuoteContractError(409, 'COT_ACTS_FROZEN', 'Los actos sólo pueden ajustarse durante la preparación de la cotización.');
  }
}

async function findQuoteActType(tx: Prisma.TransactionClient, organizationId: string, actId: string) {
  const act = await tx.tipoActo.findFirst({ where: { id: actId, activo: true, archived_at: null, OR: [{ organization_id: organizationId }, { organization_id: null }] }, select: { id: true, nombre: true } });
  if (!act) throw new QuoteContractError(404, 'COT_ACT_NOT_FOUND', 'El acto no existe en el catálogo disponible para esta Notaría.');
  return act;
}

export const attachCotizacionAct = async (req: Request, res: Response) => {
  const actor = req.user!;
  const quoteId = req.params.id;
  const actId = String(req.body?.tipo_acto_id || '');
  if (!actUuid.test(actId)) return res.status(400).json({ error: 'Selecciona un acto del catálogo.', code: 'COT_ACT_REQUIRED' });
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockQuoteActEditing(tx, actor, quoteId);
      const act = await findQuoteActType(tx, actor.organizationId, actId);
      const existing = await tx.cotizacionActo.findFirst({ where: { organization_id: actor.organizationId, cotizacion_id: quoteId, tipo_acto_id: actId }, include: actTypeDetails });
      if (existing) return { relation: existing, idempotent: true };
      const aggregate = await tx.cotizacionActo.aggregate({ where: { organization_id: actor.organizationId, cotizacion_id: quoteId }, _max: { orden: true } });
      const relation = await tx.cotizacionActo.create({
        data: { organization_id: actor.organizationId, cotizacion_id: quoteId, tipo_acto_id: act.id, orden: (aggregate._max.orden ?? -1) + 1 },
        include: actTypeDetails,
      });
      await tx.cotizacion.update({ where: { id: quoteId }, data: { updated_at: new Date() } });
      await tx.auditLog.create({ data: {
        organization_id: actor.organizationId,
        user_id: actor.id,
        accion: 'COTIZACION_ACTO_VINCULADO',
        entidad: 'CotizacionActo',
        entidad_id: relation.id,
        valores_nuevos: { cotizacion_id: quoteId, tipo_acto_id: act.id, acto: act.nombre },
        session_id: actor.sessionId,
      } });
      return { relation, idempotent: false };
    });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) { return quoteWorkflowError(res, error); }
};

export const reviseCotizacionAct = async (req: Request, res: Response) => {
  const actor = req.user!;
  const { id: quoteId, relationId } = req.params;
  const { action, tipo_acto_id: replacement } = req.body ?? {};
  if (!actUuid.test(relationId) || !['QUITAR', 'REEMPLAZAR'].includes(action) ||
    (action === 'REEMPLAZAR' && (typeof replacement !== 'string' || !actUuid.test(replacement)))) {
    return res.status(400).json({ code: 'COT_ACT_CHANGE_INVALID', error: 'Selecciona el acto y confirma el cambio.' });
  }
  try {
    const data = await prisma.$transaction(async (tx) => {
      await lockQuoteActEditing(tx, actor, quoteId);
      const scope = { organization_id: actor.organizationId, cotizacion_id: quoteId };
      const current = await tx.cotizacionActo.findFirst({ where: { ...scope, id: relationId }, include: actTypeDetails });
      if (!current) throw new QuoteContractError(409, 'COT_ACT_CHANGED', 'El acto ya no está en esta cotización. Recarga y revisa sus actos actuales.');
      if (current.confirmed_at) throw new QuoteContractError(409, 'COT_ACTS_FROZEN', 'No se puede modificar un acto que ya fue confirmado.');
      const next = action === 'REEMPLAZAR' ? await findQuoteActType(tx, actor.organizationId, replacement) : null;
      if (next && await tx.cotizacionActo.findFirst({ where: { ...scope, tipo_acto_id: next.id }, select: { id: true } })) {
        throw new QuoteContractError(409, 'COT_ACT_DUPLICATE', 'Ese acto ya está en la cotización.');
      }
      await tx.cotizacionActo.delete({ where: { id: current.id } });
      const relation = next && await tx.cotizacionActo.create({ data: { ...scope, tipo_acto_id: next.id, orden: current.orden }, include: actTypeDetails });
      // Changing the scope invalidates older AI proposals by their quote timestamp.
      await tx.cotizacion.update({ where: { id: quoteId }, data: { updated_at: new Date() } });
      await tx.auditLog.create({ data: {
        organization_id: actor.organizationId, user_id: actor.id, entidad: 'CotizacionActo', entidad_id: current.id,
        accion: relation ? 'COTIZACION_ACTO_REEMPLAZADO' : 'COTIZACION_ACTO_RETIRADO', session_id: actor.sessionId,
        valores_anteriores: { cotizacion_id: quoteId, tipo_acto_id: current.tipo_acto_id, acto: current.tipo_acto.nombre, orden: current.orden, prospecto_acto_origen_id: current.prospecto_acto_origen_id },
        valores_nuevos: relation ? { cotizacion_id: quoteId, relation_id: relation.id, tipo_acto_id: relation.tipo_acto_id, acto: relation.tipo_acto.nombre, orden: relation.orden } : { cotizacion_id: quoteId, retirado: true },
      } });
      return { relation };
    });
    return res.json(data);
  } catch (error) { return quoteWorkflowError(res, error); }
};

/** Explicit Prospect conversions retain PRO-001 authority; direct entry uses COT-001. */
export const createCotizacion = async (req: Request, res: Response) => {
  try {
    if (req.body?.prospecto_id === undefined) {
      const quote = await cotizacionWorkflowService.createDirect(req.user!, req.body ?? {});
      return res.status(quote.idempotent ? 200 : 201).json(quote);
    }
    const { prospecto_id, expectedVersion, idempotencyKey, confirm, ...extra } = req.body ?? {};
    if (Object.keys(extra).length) return res.status(400).json({ error: 'La creación se confirma desde el prospecto, con su fuente notarial.', code: 'PRO001_CREATION_REQUIRED' });
    if (typeof prospecto_id !== 'string') return res.status(400).json({ error: 'Selecciona el prospecto de origen.' });
    const result = await new ProspectWorkflowService(prisma).act(req.user!, prospecto_id, {
      action: 'CONVERTIR', expectedVersion, idempotencyKey, confirm,
    });
    return res.status(result.idempotent ? 200 : 201).json({ id: result.quoteId, ...result });
  } catch (error) { return req.body?.prospecto_id === undefined ? quoteWorkflowError(res, error) : prospectWorkflowError(res, error); }
};

export const updateCotizacionEstado = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { estado } = req.body;
    const actorUserId = req.user?.id;
    if (!actorUserId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });

    if (!Object.values(CotizacionEstado).includes(estado as CotizacionEstado)) {
      return res.status(400).json({ error: 'Estado de cotización inválido.', code: 'INVALID_COTIZACION_STATE' });
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:cotizacion-state:${id}`}))`);
      const current = await tx.cotizacion.findUnique({
        where: { id },
        include: { versiones: { select: { aprobada: true } } },
      });
      if (!current) {
        throw new CotizacionBusinessError('Cotización no encontrada.', 'COTIZACION_NOT_FOUND', 404);
      }
      if (current.etapa_contractual) {
        throw new CotizacionBusinessError(
          'Usa las acciones comerciales de la ficha para registrar el siguiente hito.',
          'COT001_CANONICAL_ACTION_REQUIRED',
          409,
        );
      }

      validateCotizacionTransition({
        current: current.estado,
        hasCanonicalNotarySource: Boolean(current.fuente_notarial_id),
        next: estado as CotizacionEstado,
        hasNotaria: Boolean(current.notaria_id),
        hasApprovedVersion: current.versiones.some((version) => version.aprobada),
      });

      if (current.estado === estado) return { cotizacion: current, changed: false };

      const dataToUpdate: any = { estado };
      if (estado === CotizacionEstado.ENVIADA_NOTARIA) {
        dataToUpdate.fecha_solicitud_notaria = new Date();
        const limit = new Date();
        limit.setDate(limit.getDate() + 5);
        dataToUpdate.fecha_limite_respuesta_notaria = limit;
      } else if (estado === CotizacionEstado.PRESUPUESTO_RECIBIDO || estado === CotizacionEstado.EN_REVISION_ABOGADO) {
        if (!current.fuente_notarial_id) dataToUpdate.fecha_presupuesto_recibido = new Date();
      } else if (estado === CotizacionEstado.ENVIADA_CLIENTE || estado === CotizacionEstado.EN_NEGOCIACION) {
        dataToUpdate.fecha_enviada_cliente = new Date();
      } else if (estado === CotizacionEstado.ACEPTADA) {
        dataToUpdate.fecha_aceptacion_cliente = new Date();
      }

      const cotizacion = await tx.cotizacion.update({ where: { id }, data: dataToUpdate });
      if (estado === CotizacionEstado.ACEPTADA) {
        await recognizeAcceptedQuote(tx, { cotizacionId: id, actorUserId, recognizedAt: dataToUpdate.fecha_aceptacion_cliente });
      }
      return { cotizacion, changed: true };
    });

    if (result.changed) {
      await logAudit(actorUserId, 'UPDATE_ESTADO', 'Cotizacion', id, { nuevo_estado: estado });
    }

    res.json({
      ...result.cotizacion,
      transiciones_permitidas: getAllowedCotizacionTransitions(result.cotizacion.estado, Boolean(result.cotizacion.fuente_notarial_id)),
    });
  } catch (error: any) {
    if (error instanceof CotizacionBusinessError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: 'Error al actualizar estado', detail: error.message });
  }
};

export const createCotizacionVersion = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const {
      desglose_notaria,
      conceptos,
      origen,
      desglose_pravia,
      total_notaria,
      honorarios_pravia,
      notas,
      aprobada
    } = req.body;
    const actorUserId = req.user?.id;
    if (!actorUserId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });

    const normalizedConcepts = normalizeQuoteConcepts(conceptos ?? (desglose_notaria as any)?.rubros);
    const calculated = budgetTotals(normalizedConcepts);
    // The normalized rows are authoritative; supplied totals are accepted only
    // when they agree exactly, preventing a document/JSON total from drifting.
    const totalNotariaVal = Number(calculated.total);
    if (total_notaria !== undefined && moneyToCents(total_notaria) !== moneyToCents(calculated.total)) {
      return res.status(400).json({ error: 'El total no coincide con los conceptos estructurados.', code: 'QUOTE_TOTAL_MISMATCH' });
    }
    const totalClienteVal = totalNotariaVal;
    const honorariosPraviaVal = Number(honorarios_pravia || 0);
    if (!Number.isFinite(totalNotariaVal) || totalNotariaVal <= 0) {
      return res.status(400).json({ error: 'El total notarial debe ser mayor que cero.', code: 'INVALID_QUOTE_TOTAL' });
    }
    if (!Number.isFinite(honorariosPraviaVal) || honorariosPraviaVal < 0 || honorariosPraviaVal > totalNotariaVal) {
      return res.status(400).json({
        error: 'Los honorarios PRAVIA deben estar entre cero y el total notarial.',
        code: 'INVALID_PRAVIA_FEE',
      });
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:cotizacion-version:${id}`}))`);
      const cotizacion = await tx.cotizacion.findUnique({ where: { id } });
      if (!cotizacion) {
        throw new CotizacionBusinessError('Cotización no encontrada.', 'COTIZACION_NOT_FOUND', 404);
      }
      if (cotizacion.etapa_contractual && quoteFrozenStages.has(cotizacion.etapa_contractual)) {
        throw new CotizacionBusinessError('La cotización aceptada conserva su versión histórica y ya no puede modificarse.', 'QUOTE_ACCEPTED_IMMUTABLE', 409);
      }

      const latestVersion = await tx.cotizacionVersion.findFirst({
        where: { cotizacion_id: id },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const newVersionNum = latestVersion ? latestVersion.version + 1 : 1;
      const userId = actorUserId;

      if (aprobada) {
        await tx.cotizacionVersion.updateMany({
          where: { cotizacion_id: id, aprobada: true },
          data: { aprobada: false },
        });
      }

      const version = await tx.cotizacionVersion.create({
        data: {
          organization_id: cotizacion.organization_id,
          cotizacion_id: id,
          version: newVersionNum,
          desglose_notaria: { rubros: normalizedConcepts.map((item) => ({ concepto: item.concepto, categoria: item.categoria, monto: item.importe,
            tratamiento_iva: item.tratamiento_iva, iva_tasa: item.iva_tasa, regla_fiscal_fuente: item.regla_fiscal_fuente, regla_fiscal_version: item.regla_fiscal_version })) },
          desglose_pravia,
          total_notaria: totalNotariaVal,
          honorarios_pravia: honorariosPraviaVal,
          total_cliente: totalClienteVal,
          creada_por_id: userId,
          aprobada: aprobada ?? false,
          notas,
        }
      });
      await tx.cotizacionVersionConcepto.createMany({ data: normalizedConcepts.map((item) => ({
        organization_id: cotizacion.organization_id!, cotizacion_version_id: version.id,
        concepto: item.concepto, categoria: item.categoria, importe: item.importe, orden: item.orden,
        tratamiento_iva: item.tratamiento_iva, iva_tasa: item.iva_tasa,
        regla_fiscal_fuente: item.regla_fiscal_fuente, regla_fiscal_version: item.regla_fiscal_version,
        origen: item.categoria === 'IVA_HONORARIOS' ? 'DERIVADO' : origen === 'IMPORTADO' ? 'IMPORTADO' : 'MANUAL',
      })) });
      await tx.cotizacionConcepto.deleteMany({ where: { cotizacion_id: id, organization_id: cotizacion.organization_id! } });
      await tx.cotizacionConcepto.createMany({ data: normalizedConcepts.map((item) => ({
        organization_id: cotizacion.organization_id!, cotizacion_id: id, concepto: item.concepto,
        categoria: item.categoria, importe: item.importe, orden: item.orden,
        tratamiento_iva: item.tratamiento_iva, iva_tasa: item.iva_tasa,
        regla_fiscal_fuente: item.regla_fiscal_fuente, regla_fiscal_version: item.regla_fiscal_version,
        origen: item.categoria === 'IVA_HONORARIOS' ? 'DERIVADO' : origen === 'IMPORTADO' ? 'IMPORTADO' : 'MANUAL',
      })) });
      const updatedCotizacion = await tx.cotizacion.update({
        where: { id },
        data: {
          version_actual: newVersionNum,
          total_notaria: totalNotariaVal,
          honorarios_pravia: honorariosPraviaVal,
          total_cliente: totalClienteVal,
          cuerpo_correo_cliente: `Estimado(a) cliente,

Adjunto encontrará la propuesta económica de honorarios y gastos notariales para su trámite de ${cotizacion.numero_cotizacion}.

Total Presupuesto Notarial y Gastos: $${totalClienteVal.toLocaleString('es-MX', { minimumFractionDigits: 2 })}

Quedamos a su entera disposición para cualquier duda.
Saludos cordiales,
Equipo PRAVIA OS`,
          ...(aprobada ? { fecha_aprobacion_version: new Date() } : {})
        }
      });
      return { version, updatedCotizacion, userId, newVersionNum };
    });

    await logAudit(result.userId, 'CREATE_VERSION', 'Cotizacion', id, {
      version: result.newVersionNum,
      aprobada: Boolean(aprobada),
    });

    const version = await prisma.cotizacionVersion.findUnique({ where: { id: result.version.id }, include: { conceptos: { orderBy: { orden: 'asc' } } } });
    res.status(201).json({ version, cotizacion: result.updatedCotizacion });
  } catch (error: any) {
    if (error instanceof BudgetValidationError) {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    if (error instanceof CotizacionBusinessError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return res.status(409).json({
        error: 'Otra operación creó esta versión al mismo tiempo. Recarga la cotización para continuar.',
        code: 'QUOTE_VERSION_CONFLICT',
      });
    }
    res.status(500).json({ error: 'Error al crear versión', detail: error.message });
  }
};

export const aprobarVersion = async (req: Request, res: Response) => {
  try {
    const { versionId } = req.params;
    const actorUserId = req.user?.id;
    if (!actorUserId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });

    const target = await prisma.cotizacionVersion.findUnique({ where: { id: versionId } });
    if (!target) return res.status(404).json({ error: 'Versión de cotización no encontrada.' });
    if (!(await canAccessCotizacion(req.user!, target.cotizacion_id))) {
      return res.status(403).json({ error: 'No tienes acceso a esta cotización.', code: 'COTIZACION_ACCESS_DENIED' });
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:cotizacion-version:${target.cotizacion_id}`}))`);
      const version = await tx.cotizacionVersion.findUnique({ where: { id: versionId }, include: { conceptos: true, cotizacion: { select: { etapa_contractual: true } } } });
      if (!version) {
        throw new CotizacionBusinessError('Versión de cotización no encontrada.', 'QUOTE_VERSION_NOT_FOUND', 404);
      }
      if (version.cotizacion.etapa_contractual && quoteFrozenStages.has(version.cotizacion.etapa_contractual)) {
        throw new CotizacionBusinessError('La versión aceptada es inmutable.', 'QUOTE_ACCEPTED_IMMUTABLE', 409);
      }
      if (version.conceptos.length === 0) {
        throw new CotizacionBusinessError('La versión debe contener conceptos estructurados.', 'QUOTE_STRUCTURED_BUDGET_REQUIRED', 409);
      }

      await tx.cotizacionVersion.updateMany({
        where: { cotizacion_id: version.cotizacion_id, aprobada: true, NOT: { id: version.id } },
        data: { aprobada: false },
      });
      const approvedVersion = await tx.cotizacionVersion.update({
        where: { id: version.id },
        data: { aprobada: true },
      });
      const cotizacion = await tx.cotizacion.update({
        where: { id: version.cotizacion_id },
        data: {
          version_actual: version.version,
          total_notaria: version.total_notaria,
          honorarios_pravia: version.honorarios_pravia,
          total_cliente: version.total_cliente,
          fecha_aprobacion_version: new Date(),
        },
      });
      return { version: approvedVersion, cotizacion };
    });

    await logAudit(actorUserId, 'APPROVE_VERSION', 'CotizacionVersion', versionId, { version: result.version.version });

    res.json(result.version);
  } catch (error: any) {
    if (error instanceof CotizacionBusinessError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    res.status(500).json({ error: 'Error al aprobar versión', detail: error.message });
  }
};

export const extractPresupuesto = async (req: Request, res: Response) => {
  try {
    let pdfBuffer: Buffer | null = null;

    if (req.file) {
      pdfBuffer = req.file.buffer;
    } else {
      const documentoId = req.body?.documentoId || req.body?.documento_id;
      const cotizacionId = req.params?.id || req.body?.cotizacionId || req.body?.cotizacion_id;

      let doc = null;
      if (documentoId) {
        if (!req.user || !(await canAccessDocumento(req.user, String(documentoId)))) {
          return res.status(403).json({ error: 'No tienes acceso al documento solicitado.', code: 'DOCUMENTO_ACCESS_DENIED' });
        }
        doc = await prisma.documento.findUnique({ where: { id: documentoId } });
      } else if (cotizacionId) {
        if (!req.user || !(await canAccessCotizacion(req.user, String(cotizacionId)))) {
          return res.status(403).json({ error: 'No tienes acceso a esta cotización.', code: 'COTIZACION_ACCESS_DENIED' });
        }
        doc = await prisma.documento.findFirst({
          where: {
            cotizacion_id: cotizacionId,
            OR: [
              { tipo: 'PRESUPUESTO_NOTARIA' },
              { categoria: 'PROYECTO' }
            ]
          },
          orderBy: { fecha_carga: 'desc' }
        });
      }

      if (!doc) {
        return res.status(400).json({ error: 'No se encontró el documento PDF de presupuesto cargado para esta cotización.' });
      }

      const { downloadFile } = await import('../services/supabase.service');
      pdfBuffer = await downloadFile(doc.storage_key);
    }

    if (!pdfBuffer) {
      return res.status(400).json({ error: 'No se pudo obtener el contenido del archivo PDF' });
    }

    const { extractPresupuestoData } = await import('../services/claude.service');
    const filename = req.file?.originalname || 'Documento_Cotizacion.pdf';
    const extraction = await extractPresupuestoData(pdfBuffer, filename);
    res.json(extraction);
  } catch (error: any) {
    console.error('Error en extractPresupuesto:', error);
    res.status(500).json({ error: 'Error al extraer montos del PDF', detail: error.message });
  }
};

export const generateCotizacionDocument = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    const document = await quoteDocumentService.generate(req.user, req.params.id);
    return res.status(201).json(document);
  } catch (error) {
    if (error instanceof QuoteDocumentError) return res.status(error.status).json({ error: error.message, code: error.code });
    console.error('Quote document generation failed', error);
    return res.status(500).json({ error: 'No fue posible generar la cotización.', code: 'QUOTE_DOCUMENT_GENERATION_FAILED' });
  }
};

export const generateCotizacionDocumentPdf = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    const document = await quoteDocumentService.generatePdf(req.user, req.params.id, req.params.documentoId);
    return res.status(201).json(document);
  } catch (error) {
    if (error instanceof QuoteDocumentError) return res.status(error.status).json({ error: error.message, code: error.code });
    console.error('Quote PDF generation failed', error);
    return res.status(500).json({ error: 'No fue posible generar el PDF. El Word permanece disponible.', code: 'QUOTE_PDF_GENERATION_FAILED' });
  }
};

export const updateCotizacionPresupuesto = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    const result = await quoteBudgetService.save(req.user, req.params.id, req.body ?? {});
    return res.json(result);
  } catch (error) {
    if (error instanceof QuoteBudgetError) return res.status(error.status).json({ error: error.message, code: error.code });
    if (error instanceof BudgetValidationError) return res.status(400).json({ error: error.message, code: error.code });
    console.error('Quote budget update failed', error);
    return res.status(500).json({ error: 'No fue posible guardar el presupuesto.', code: 'QUOTE_BUDGET_UPDATE_FAILED' });
  }
};

export const previewCotizacionPresupuesto = async (req: Request, res: Response) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    return res.json(await quoteBudgetService.preview(req.user, req.params.id, req.body?.concepts));
  } catch (error) {
    if (error instanceof QuoteBudgetError) return res.status(error.status).json({ error: error.message, code: error.code });
    if (error instanceof BudgetValidationError) return res.status(400).json({ error: error.message, code: error.code });
    return res.status(500).json({ error: 'No fue posible calcular el presupuesto.', code: 'QUOTE_BUDGET_PREVIEW_FAILED' });
  }
};

export const registrarAnticipo = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { monto, fecha, comprobante_url, notas } = req.body;
    const actorUserId = req.user?.id;
    if (!actorUserId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });

    if (!monto || Number(monto) <= 0) {
      return res.status(400).json({ error: 'El monto del anticipo debe ser mayor a 0.' });
    }

    const cotizacion = await prisma.cotizacion.findUnique({ where: { id }, include: { expediente: true } });
    if (!cotizacion) return res.status(404).json({ error: 'Cotización no encontrada.' });
    if (cotizacion.expediente || cotizacion.estado === CotizacionEstado.CONVERTIDA_EXPEDIENTE) {
      return res.status(409).json({ error: 'La cotización ya fue convertida; registra nuevos pagos desde el expediente.' });
    }
    if (cotizacion.estado !== CotizacionEstado.ACEPTADA) {
      return res.status(400).json({
        error: 'El anticipo sólo puede registrarse después de que el cliente acepte la cotización.',
        code: 'QUOTE_MUST_BE_ACCEPTED',
      });
    }

    const pago = await prisma.pago.create({
      data: {
        cotizacion_id: id,
        categoria_ingreso: 'ANTICIPO_NOTARIA',
        concepto: 'Anticipo de cliente para trámite notarial',
        monto: Number(monto),
        fecha_pago: fecha ? new Date(fecha) : new Date(),
        estatus: 'RECIBIDO',
        comprobante_url,
        notas
      }
    });

    await logAudit(actorUserId, 'REGISTRAR_ANTICIPO', 'Pago', pago.id, { monto });

    res.status(201).json(pago);
  } catch (error: any) {
    res.status(500).json({ error: 'Error al registrar anticipo', detail: error.message });
  }
};

export const validarAnticipo = async (req: Request, res: Response) => {
  try {
    const { pagoId } = req.params;
    const actor = req.user;
    if (!actor) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });

    const pagoActual = await prisma.pago.findUnique({ where: { id: pagoId } });
    if (!pagoActual || !pagoActual.cotizacion_id || pagoActual.categoria_ingreso !== 'ANTICIPO_NOTARIA') {
      return res.status(404).json({ error: 'Anticipo de cotización no encontrado.' });
    }
    if (!(await canAccessCotizacion(actor, pagoActual.cotizacion_id))) {
      return res.status(403).json({ error: 'No tienes acceso a esta cotización.', code: 'COTIZACION_ACCESS_DENIED' });
    }
    if (pagoActual.estatus === 'VALIDADO') return res.json(pagoActual);
    if (!['PENDIENTE', 'RECIBIDO'].includes(pagoActual.estatus)) {
      return res.status(409).json({ error: `No se puede validar un anticipo en estado ${pagoActual.estatus}.` });
    }

    if (!['DIRECCION', 'ADMINISTRACION'].includes(actor.rol)) {
      return res.status(403).json({
        error: 'La validación del anticipo requiere un usuario activo de Dirección o Administración.',
        code: 'ADVANCE_VALIDATION_FORBIDDEN',
      });
    }
    const userId = actor.id;

    const pago = await prisma.pago.update({
      where: { id: pagoId },
      data: {
        estatus: 'VALIDADO',
        validado_por_id: userId,
        fecha_validacion: new Date()
      }
    });

    if (userId) {
      await logAudit(userId, 'VALIDAR_ANTICIPO', 'Pago', pagoId, { monto: pago.monto });
    }

    res.json(pago);
  } catch (error: any) {
    res.status(500).json({ error: 'Error al validar anticipo por administración', detail: error.message });
  }
};

export const convertToExpediente = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { tipo_acto_id, abogado_id, folio_serie, expectedVersion, idempotencyKey, confirm, effectiveAt, solicitante_caracter_por_acto, solicitante_formal_id, ...extra } = req.body ?? {};
    if (Object.keys(extra).length) {
      return res.status(400).json({ error: 'La solicitud contiene campos no permitidos.', code: 'COT001_FIELDS_DENIED' });
    }
    if (folio_serie !== undefined && folio_serie !== null && (typeof folio_serie !== 'string' || !/^[A-Z][A-Z0-9]{1,15}$/.test(folio_serie) || folio_serie === 'EXP')) {
      return res.status(400).json({ error: 'Selecciona una serie de expediente válida.', code: 'EXPEDIENTE_SERIES_INVALID' });
    }
    if (!req.user || !(await canAccessCotizacion(req.user, id))) {
      return res.status(403).json({ error: 'No tienes acceso a esta cotización.', code: 'COTIZACION_ACCESS_DENIED' });
    }
    const result = await cotizacionConversionService.convert({
      cotizacionId: id,
      actorUserId: req.user?.id,
      actorOrganizationId: req.user.organizationId,
      actorSessionId: req.user.sessionId,
      tipoActoId: tipo_acto_id,
      abogadoId: abogado_id,
      folioSeries: folio_serie,
      correlationId: (req as any).correlationId,
      actor: req.user,
      expectedVersion,
      idempotencyKey,
      confirm,
      effectiveAt,
      solicitanteCaracterPorActo: solicitante_caracter_por_acto,
      formalApplicantId: solicitante_formal_id,
    });
    res.status(result.alreadyConverted ? 200 : 201).json({
      ...result.expediente,
      idempotent: result.alreadyConverted,
      correlation_id: result.correlationId,
      anticipo_validado: result.validatedAdvanceTotal,
      ficha_expediente: result.ficha_expediente,
    });
  } catch (error: any) {
    return quoteWorkflowError(res, error);
  }
};

export const getExpedienteResponsiblesForCotizacion = async (req: Request, res: Response) => {
  if (!req.user?.permissions.includes('expedientes.write')) return res.status(403).json({ code: 'PERMISSION_DENIED' });
  if (!(await canAccessCotizacion(req.user, req.params.id))) {
    return res.status(403).json({ code: 'COTIZACION_ACCESS_DENIED', error: 'No tienes acceso a esta cotización.' });
  }
  const members = await prisma.organizationMembership.findMany({
    where: { ...activeOrganizationMembershipWhere(req.user.organizationId,
      [Role.DIRECCION, Role.ADMINISTRACION, Role.ABOGADO]), user: { activo: true } },
    select: { user: { select: { id: true, nombre: true, apellido: true } } },
  });
  return res.json(members.map((membership) => membership.user)
    .sort((left, right) => `${left.nombre} ${left.apellido || ''}`.localeCompare(`${right.nombre} ${right.apellido || ''}`, 'es-MX')));
};

export const getExpedienteFolioSeries = async (req: Request, res: Response) => {
  if (!req.user?.permissions.includes('expedientes.write')) return res.status(403).json({ code: 'PERMISSION_DENIED' });
  const rows = await prisma.expedienteFolioSerie.findMany({ where: { organization_id: req.user.organizationId, active: true }, select: { code: true }, orderBy: { code: 'asc' } });
  return res.json([{ code: '', label: 'Ordinaria' }, ...rows.map((row) => ({ code: row.code, label: row.code }))]);
};

export const createExpedienteFolioSeries = async (req: Request, res: Response) => {
  if (!req.user?.permissions.includes('expedientes.write') || !['DIRECCION', 'ADMINISTRACION'].includes(req.user.rol)) {
    return res.status(403).json({ code: 'PERMISSION_DENIED' });
  }
  const code = req.body?.code;
  if (typeof code !== 'string' || !/^[A-Z][A-Z0-9]{1,15}$/.test(code) || code === 'EXP') {
    return res.status(400).json({ code: 'EXPEDIENTE_SERIES_INVALID', error: 'La serie debe ser un código de 2 a 16 letras o números, iniciado por letra.' });
  }
  try {
    const row = await prisma.$transaction(async (tx) => {
      const created = await tx.expedienteFolioSerie.create({ data: { organization_id: req.user!.organizationId, code, created_by_id: req.user!.id } });
      await tx.auditLog.create({ data: { organization_id: req.user!.organizationId, user_id: req.user!.id, session_id: req.user!.sessionId,
        accion: 'EXPEDIENTE_FOLIO_SERIES_CREATED', entidad: 'ExpedienteFolioSerie', entidad_id: req.user!.organizationId,
        valores_nuevos: { code } } });
      return created;
    });
    return res.status(201).json({ code: row.code });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return res.status(409).json({ code: 'EXPEDIENTE_SERIES_EXISTS', error: 'Esta serie ya existe en la organización.' });
    }
    return quoteWorkflowError(res, error);
  }
};

export const actCotizacionContract = async (req: Request, res: Response) => {
  try {
    const result = await cotizacionWorkflowService.act(req.user!, req.params.id, req.body ?? {});
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) {
    return quoteWorkflowError(res, error);
  }
};

export const getCotizacionSeguimientos = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const seguimientos = await prisma.cotizacionSeguimiento.findMany({
      where: { cotizacion_id: id },
      include: { usuario: { select: { nombre: true, apellido: true } } },
      orderBy: { created_at: 'desc' }
    });
    res.json(seguimientos);
  } catch (error: any) {
    res.status(500).json({ error: 'Error al obtener seguimientos', detail: error.message });
  }
};

export const createCotizacionSeguimiento = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { tipo, destinatario, resumen, resultado, proxima_accion, responsable, fecha_proximo_seguimiento } = req.body;
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });

    if (!resumen) {
      return res.status(400).json({ error: 'El resumen del seguimiento es obligatorio.' });
    }

    const seguimiento = await prisma.cotizacionSeguimiento.create({
      data: {
        cotizacion_id: id,
        usuario_id: userId,
        tipo: tipo || 'llamada',
        destinatario: destinatario || 'cliente',
        resumen,
        resultado: resultado || null,
        proxima_accion: proxima_accion || null,
        responsable: responsable || null,
        fecha_proximo_seguimiento: fecha_proximo_seguimiento ? new Date(fecha_proximo_seguimiento) : null
      },
      include: {
        usuario: { select: { nombre: true, apellido: true } }
      }
    });

    if (userId) {
      await logAudit(userId, 'CREATE_SEGUIMIENTO', 'CotizacionSeguimiento', seguimiento.id, { tipo, resumen });
    }

    res.status(201).json(seguimiento);
  } catch (error: any) {
    res.status(500).json({ error: 'Error al registrar seguimiento', detail: error.message });
  }
};

export const registerCotizacionDelivery = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { destino, canal, destinatario, resumen } = req.body;
    const actorUserId = req.user?.id;
    if (!actorUserId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });
    if (!['NOTARIA', 'CLIENTE'].includes(String(destino))) {
      return res.status(400).json({ error: 'El destino debe ser NOTARIA o CLIENTE.', code: 'DELIVERY_TARGET_INVALID' });
    }
    if (!String(canal || '').trim() || !String(destinatario || '').trim() || !String(resumen || '').trim()) {
      return res.status(400).json({ error: 'Canal, destinatario y evidencia/resumen son obligatorios.', code: 'DELIVERY_EVIDENCE_REQUIRED' });
    }
    const nextState = destino === 'NOTARIA' ? CotizacionEstado.ENVIADA_NOTARIA : CotizacionEstado.ENVIADA_CLIENTE;
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:cotizacion-state:${id}`}))`);
      const current = await tx.cotizacion.findUnique({ where: { id }, include: { versiones: { select: { aprobada: true } } } });
      if (!current) throw new CotizacionBusinessError('Cotización no encontrada.', 'COTIZACION_NOT_FOUND', 404);
      if (current.etapa_contractual) {
        throw new CotizacionBusinessError(
          'Usa la acción “Registrar envío al cliente” de la ficha.',
          'COT001_CANONICAL_ACTION_REQUIRED',
          409,
        );
      }
      validateCotizacionTransition({
        current: current.estado,
        next: nextState,
        hasCanonicalNotarySource: Boolean(current.fuente_notarial_id),
        hasNotaria: Boolean(current.notaria_id),
        hasApprovedVersion: current.versiones.some((version) => version.aprobada),
      });
      const now = new Date();
      const followUp = await tx.cotizacionSeguimiento.create({
        data: {
          cotizacion_id: id,
          usuario_id: actorUserId,
          tipo: `envio_manual_${String(canal).trim().toLowerCase()}`,
          destinatario: String(destinatario).trim(),
          resumen: String(resumen).trim(),
          resultado: 'ENVIO_REGISTRADO_POR_USUARIO',
        },
        include: { usuario: { select: { nombre: true, apellido: true } } },
      });
      const data: Prisma.CotizacionUpdateInput = { estado: nextState };
      if (nextState === CotizacionEstado.ENVIADA_NOTARIA) {
        const limit = new Date(now);
        limit.setDate(limit.getDate() + 5);
        data.fecha_solicitud_notaria = now;
        data.fecha_limite_respuesta_notaria = limit;
      } else {
        data.fecha_enviada_cliente = now;
      }
      const cotizacion = await tx.cotizacion.update({ where: { id }, data });
      return { cotizacion, followUp };
    });
    await logAudit(actorUserId, 'REGISTER_DELIVERY', 'Cotizacion', id, { destino, canal, destinatario, nuevo_estado: nextState });
    return res.status(201).json({
      ...result,
      transiciones_permitidas: getAllowedCotizacionTransitions(result.cotizacion.estado, Boolean(result.cotizacion.fuente_notarial_id)),
      deliveryConfirmedByProvider: false,
    });
  } catch (error: any) {
    if (error instanceof CotizacionBusinessError) return res.status(error.status).json({ error: error.message, code: error.code });
    return res.status(500).json({ error: 'No fue posible registrar el envío.', code: 'DELIVERY_REGISTRATION_FAILED' });
  }
};

export const updateParticipacionPravia = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { monto } = req.body;
    const actorUserId = req.user?.id;
    if (!actorUserId) return res.status(401).json({ error: 'Tu sesión no es válida.', code: 'AUTH_REQUIRED' });

    const cotizacion = await prisma.cotizacion.findUnique({
      where: { id },
      include: { versiones: { orderBy: { version: 'desc' }, take: 1 } }
    });

    if (!cotizacion) return res.status(404).json({ error: 'Cotización no encontrada' });

    const praviaMontoVal = Number(monto || 0);

    // Update Cotizacion
    const updatedCotizacion = await prisma.cotizacion.update({
      where: { id },
      data: {
        honorarios_pravia: praviaMontoVal
      }
    });

    // Update latest version if exists
    if (cotizacion.versiones.length > 0) {
      await prisma.cotizacionVersion.update({
        where: { id: cotizacion.versiones[0].id },
        data: {
          honorarios_pravia: praviaMontoVal
        }
      });
    }

    await logAudit(actorUserId, 'UPDATE_PRAVIA_PARTICIPATION', 'Cotizacion', id, { monto: praviaMontoVal });

    res.json(updatedCotizacion);
  } catch (error: any) {
    res.status(500).json({ error: 'Error al actualizar participación PRAVIA', detail: error.message });
  }
};

// GET DOCUMENTOS DE COTIZACIÓN (HEREDA PROSPECTO SIN DUPLICAR)
export const getCotizacionDocumentos = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const cotizacion = await prisma.cotizacion.findUnique({
      where: { id },
      select: { id: true, prospecto_id: true, fuente_notarial_id: true }
    });

    if (!cotizacion) {
      return res.status(404).json({ error: 'Cotización no encontrada' });
    }

    const [cDocs, cVinculos, pDocs, pVinculos] = await Promise.all([
      prisma.documento.findMany({ where: { cotizacion_id: id }, include: { subido_por: { select: { nombre: true } } } }),
      prisma.cotizacionDocumento.findMany({ where: { cotizacion_id: id, estatus: 'ACTIVO' }, include: { documento: { include: { subido_por: { select: { nombre: true } } } } } }),
      cotizacion.prospecto_id ? prisma.documento.findMany({ where: { prospecto_id: cotizacion.prospecto_id }, include: { subido_por: { select: { nombre: true } } } }) : [],
      cotizacion.prospecto_id ? prisma.prospectoDocumento.findMany({ where: { prospecto_id: cotizacion.prospecto_id, estatus: 'ACTIVO' }, include: { documento: { include: { subido_por: { select: { nombre: true } } } } } }) : []
    ]);

    const resultDocsMap = new Map<string, any>();

    // 1. Add Prospecto documents tagged as 'PROSPECTO'
    pDocs.forEach(d => {
      resultDocsMap.set(d.id, {
        ...d,
        origen_modulo: 'PROSPECTO',
        origen_etiqueta: 'Prospecto'
      });
    });

    pVinculos.forEach(v => {
      if (v.documento && !resultDocsMap.has(v.documento.id)) {
        resultDocsMap.set(v.documento.id, {
          ...v.documento,
          origen_modulo: 'PROSPECTO',
          origen_etiqueta: 'Prospecto'
        });
      }
    });

    // 2. Add Cotización documents tagged as 'COTIZACION' (overriding or appending)
    cDocs.forEach(d => {
      const inherited = resultDocsMap.get(d.id)?.origen_modulo === 'PROSPECTO';
      resultDocsMap.set(d.id, {
        ...d,
        origen_modulo: inherited ? 'PROSPECTO' : 'COTIZACION',
        origen_etiqueta: inherited ? 'Prospecto' : 'Cotización',
        can_delete: true,
      });
    });

    cVinculos.forEach(v => {
      if (v.documento) {
        const current = resultDocsMap.get(v.documento.id);
        resultDocsMap.set(v.documento.id, {
          ...v.documento,
          origen_modulo: current?.origen_modulo ?? 'COTIZACION',
          origen_etiqueta: current?.origen_etiqueta ?? 'Cotización',
          can_delete: true,
        });
      }
    });

    // The notarial source is exposed in its own provenance panel, not as general documentation.
    const sourceIds = cotizacion.fuente_notarial_id && cotizacion.prospecto_id
      ? new Set((await prisma.prospectoFuenteNotarial.findMany({ where: { prospecto_id: cotizacion.prospecto_id, organization_id: req.user!.organizationId }, select: { documento_id: true } })).map((source) => source.documento_id))
      : new Set<string>();
    const docs = Array.from(resultDocsMap.values()).filter((document) => !sourceIds.has(document.id));
    res.json(docs);
  } catch (error: any) {
    res.status(500).json({ error: 'Error al consultar documentos de cotización', detail: error.message });
  }
};

const cotizacionDocumento = async (req: Request, cotizacionId: string, documentoId: string) => {
  const quote = await prisma.cotizacion.findFirst({
    where: { id: cotizacionId, ...cotizacionReadWhere(req.user!) },
    select: { id: true, prospecto_id: true },
  });
  if (!quote) return null;
  return prisma.documento.findFirst({ where: {
    id: documentoId,
    organization_id: req.user!.organizationId,
    OR: [
      { cotizacion_id: quote.id },
      { cotizacionVinculos: { some: { cotizacion_id: quote.id, estatus: 'ACTIVO' as const } } },
      ...(quote.prospecto_id ? [
        { prospecto_id: quote.prospecto_id },
        { prospectoVinculos: { some: { prospecto_id: quote.prospecto_id, estatus: 'ACTIVO' as const } } },
      ] : []),
    ],
  } });
};

const streamCotizacionDocumento = async (req: Request, res: Response, disposition: 'inline' | 'attachment') => {
  try {
    const document = await cotizacionDocumento(req, req.params.id, req.params.documentoId);
    if (!document) return res.status(404).json({ error: 'Documento no encontrado en esta cotización.', code: 'QUOTE_DOCUMENT_NOT_FOUND' });
    const buffer = await downloadFile(document.storage_key);
    res.setHeader('Content-Type', document.mime_type || 'application/octet-stream');
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(document.nombre_original)}`);
    return res.send(buffer);
  } catch (error) {
    console.error('Quote document stream failed', error);
    return res.status(500).json({ error: 'No fue posible obtener el documento.', code: 'QUOTE_DOCUMENT_STREAM_FAILED' });
  }
};

export const viewCotizacionDocumento = (req: Request, res: Response) => streamCotizacionDocumento(req, res, 'inline');
export const downloadCotizacionDocumento = (req: Request, res: Response) => streamCotizacionDocumento(req, res, 'attachment');

// DESVINCULAR DOCUMENTO DE COTIZACIÓN (SIN BORRAR DEL PROSPECTO NI STORAGE)
export const unlinkCotizacionDocumento = async (req: Request, res: Response) => {
  try {
    const { id, documentoId } = req.params;

    const document = await prisma.documento.findFirst({ where: { id: documentoId, organization_id: req.user!.organizationId } });
    if (!document) return res.status(404).json({ error: 'Documento no encontrado.', code: 'QUOTE_DOCUMENT_NOT_FOUND' });
    const direct = document.cotizacion_id === id;
    const linked = await prisma.cotizacionDocumento.count({ where: { cotizacion_id: id, documento_id: documentoId, estatus: 'ACTIVO' } });
    if (!direct && !linked) return res.status(409).json({ error: 'El documento pertenece al Prospecto de origen y se conserva allí.', code: 'INHERITED_DOCUMENT_READ_ONLY' });
    await prisma.$transaction(async (tx) => {
      await tx.cotizacionDocumento.updateMany({
        where: { cotizacion_id: id, documento_id: documentoId, estatus: 'ACTIVO' },
        data: { estatus: 'INACTIVO', inactivado_at: new Date(), inactivado_por_id: req.user!.id, motivo_inactivacion: 'Retirado desde Cotizaciones.' },
      });
      await tx.documento.updateMany({ where: { id: documentoId, cotizacion_id: id }, data: { cotizacion_id: null } });
      await tx.auditLog.create({ data: {
        organization_id: req.user!.organizationId, user_id: req.user!.id, session_id: req.user!.sessionId,
        accion: 'QUOTE_DOCUMENT_UNLINKED', entidad: 'Documento', entidad_id: documentoId,
        valores_anteriores: { cotizacion_id: id, visible: true }, valores_nuevos: { cotizacion_id: null, visible: false },
        detalles: { source: 'CORRECCION_002_V2', storage_deleted: false },
      } });
    });
    res.json({ message: 'Documento retirado de la cotización.', storage_deleted: false });
  } catch (error: any) {
    res.status(500).json({ error: 'Error al desvincular documento de cotización', detail: error.message });
  }
};
