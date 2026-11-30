import type { Request } from 'express';
import { CotizacionEtapaContractual as Stage, Prisma, PrismaClient } from '@prisma/client';
import {
  QUOTE_CONTRACT_ACTIONS,
  QUOTE_CONTRACT_STAGES,
  QuoteContractAction,
  allowedQuoteActions,
  assertQuoteFields,
  assertQuoteReplay,
  assertQuoteVersion,
  failQuote,
  quoteActionResult,
  quoteEffectiveAt,
  quoteHash,
  quoteJson,
  quoteKey,
  quoteKnowledge,
  quoteLegacyProjection,
  quoteStageLabel,
} from '../domain/cotizacionContract';
import { cotizacionObjectWhere, cotizacionReadWhere } from './objectAccess.service';
import { createQuoteOperationalSnapshotInTransaction } from './quoteBudget.service';
import { reserveOrganizationFolio } from './organizationFolio.service';

type Actor = NonNullable<Request['user']>;
type Db = PrismaClient | Prisma.TransactionClient;
const actionFields = ['action', 'expectedVersion', 'idempotencyKey', 'confirm', 'effectiveAt', 'channel', 'recipient', 'cc', 'subject', 'messageBody', 'deliveryMode', 'evidence', 'versionId', 'reason', 'confirmedActIds', 'formalApplicantId'] as const;
const trim = (value: unknown, max = 4000) => typeof value === 'string' ? value.trim().slice(0, max) : '';

const permission = (actor: Actor, name: Actor['permissions'][number]) => {
  if (!actor?.id || !actor.organizationId) failQuote(401, 'AUTH_REQUIRED', 'Inicia sesión para continuar.');
  if (!actor.permissions.includes(name)) failQuote(403, 'PERMISSION_DENIED', 'No tienes permiso para realizar esta acción.');
};

export async function recordQuoteTransitionInTransaction(tx: Prisma.TransactionClient, input: {
  actor: Actor;
  quote: { id: string; organization_id: string | null; etapa_contractual: Stage | null; version_operativa: number; transicion_actual_id: string | null };
  action: QuoteContractAction | 'CREAR';
  next: Stage;
  changesStage: boolean;
  effectiveAt: Date;
  recordedAt: Date;
  key: string;
  hash: string;
  evidence: unknown;
  channel?: string | null;
  recipient?: string | null;
  reason?: string | null;
  quoteVersionId?: string | null;
  creationOrigin?: 'ALTA_DIRECTA';
}) {
  const { actor, quote } = input;
  if (quote.organization_id !== actor.organizationId) failQuote(404, 'COT001_NOT_FOUND', 'No se encontró la cotización o no tienes acceso.');
  const event = await tx.cotizacionTransicion.create({ data: {
    organization_id: actor.organizationId,
    cotizacion_id: quote.id,
    actor_id: actor.id,
    etapa_anterior: quote.etapa_contractual,
    etapa_nueva: input.next,
    effective_at: input.effectiveAt,
    recorded_at: input.recordedAt,
    accion: input.action,
    procedencia: input.action === 'CREAR' ? input.creationOrigin ?? 'CONVERSION_PRO001' : 'CONFIRMACION_HUMANA',
    canal: input.channel || null,
    destinatario: input.recipient || null,
    causa: input.reason || null,
    evidencia: quoteJson(input.evidence),
    version: quote.version_operativa + 1,
    idempotency_key: input.key,
    payload_hash: input.hash,
    cambia_etapa: input.changesStage,
    cotizacion_version_id: input.quoteVersionId || null,
  } } as any);
  const quoteData: Prisma.CotizacionUpdateInput = {
    version_operativa: quote.version_operativa + 1,
    ...(input.changesStage ? {
      etapa_contractual: input.next,
      estado: quoteLegacyProjection(input.next),
      transicion_actual: { connect: { id: event.id } },
    } : {}),
  };
  if (input.action === 'ENVIAR_CLIENTE') quoteData.fecha_enviada_cliente = input.effectiveAt;
  if (input.action === 'ACEPTAR') quoteData.fecha_aceptacion_cliente = input.effectiveAt;
  if (input.action === 'CONVERTIR') quoteData.fecha_conversion_expediente = input.effectiveAt;
  await tx.cotizacion.update({ where: { id: quote.id }, data: quoteData });
  await tx.auditLog.create({ data: {
    organization_id: actor.organizationId,
    user_id: actor.id,
    accion: `COT001_${input.action}`,
    entidad: 'Cotizacion',
    entidad_id: quote.id,
    session_id: actor.sessionId ?? null,
    event_id: event.id,
    valores_anteriores: quoteJson({ stage: quote.etapa_contractual, version: quote.version_operativa }),
    valores_nuevos: quoteJson({ stage: input.next, version: quote.version_operativa + 1, effectiveAt: input.effectiveAt }),
    detalles: { source: 'COT-001', changesStage: input.changesStage },
  } });
  return event;
}

export async function initializeQuoteContractInTransaction(tx: Prisma.TransactionClient, actor: Actor, quote: {
  id: string; organization_id: string | null; etapa_contractual: Stage | null; version_operativa: number; transicion_actual_id: string | null;
}, input: { effectiveAt: Date; idempotencyKey: string; sourceId?: string | null; prospectId?: string | null; direct?: { payloadHash: string } }) {
  if (quote.etapa_contractual || quote.transicion_actual_id || quote.version_operativa !== 0) failQuote(409, 'COT001_ALREADY_INITIALIZED', 'La cotización ya tiene una historia contractual.');
  return recordQuoteTransitionInTransaction(tx, {
    actor, quote, action: 'CREAR', next: Stage.BORRADOR, changesStage: true,
    effectiveAt: input.effectiveAt, recordedAt: input.effectiveAt,
    key: input.idempotencyKey,
    hash: input.direct?.payloadHash ?? quoteHash({ quoteId: quote.id, sourceId: input.sourceId ?? null, prospectId: input.prospectId, actor: actor.id }),
    ...(input.direct ? { creationOrigin: 'ALTA_DIRECTA' as const } : {}),
    evidence: { sourceId: input.sourceId ?? null, prospectId: input.prospectId ?? null, origin: input.direct ? 'DIRECT' : input.sourceId ? 'LEGACY_NOTARY_SOURCE' : 'PROSPECT_DIRECT' },
  });
}

const readInclude = {
  transicion_actual: true,
  collaborators: { where: { active: true }, select: { user_id: true } },
  prospecto: { select: { id: true, nombre: true } },
  expediente: { select: { id: true, numero_pravia: true } },
  creada_por: { select: { id: true, nombre: true, apellido: true } },
  actos: { include: { tipo_acto: { select: { id: true, nombre: true, codigo_catalogo: true } } }, orderBy: { orden: 'asc' as const } },
  solicitante_formal: { select: { id: true, nombre_busqueda: true, tipo_persona: true } },
} as const;

export class CotizacionWorkflowService {
  constructor(private readonly prisma: PrismaClient) {}

  /** Direct entry shares folio, event history and workflow with Prospect conversion.
   * No synthetic Prospect is created. The active creator is the initial responsible. */
  async createDirect(actor: Actor, raw: Record<string, unknown>) {
    permission(actor, 'cotizaciones.write');
    assertQuoteFields(raw, ['formalApplicantId', 'provisionalApplicantName', 'operationContext', 'idempotencyKey', 'confirm']);
    if (raw.confirm !== true) failQuote(400, 'COT001_CONFIRM_REQUIRED', 'Confirma la creación de la cotización.');
    const key = quoteKey(raw.idempotencyKey);
    const applicantId = raw.formalApplicantId == null || raw.formalApplicantId === '' ? null : raw.formalApplicantId;
    if (applicantId !== null && (typeof applicantId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(applicantId))) failQuote(400, 'COT001_APPLICANT_INVALID', 'Selecciona un compareciente válido.');
    const rawName = raw.provisionalApplicantName;
    if (rawName != null && (typeof rawName !== 'string' || rawName.length > 200 || /[\u0000-\u001f\u007f]/.test(rawName))) failQuote(400, 'COT001_PROVISIONAL_NAME_INVALID', 'El nombre provisional debe ser texto de hasta 200 caracteres.');
    const provisionalApplicantName = trim(rawName, 200);
    if (applicantId && provisionalApplicantName) failQuote(400, 'COT001_APPLICANT_AMBIGUOUS', 'Selecciona un compareciente o escribe un nombre provisional, no ambos.');
    if (raw.operationContext !== undefined && (typeof raw.operationContext !== 'string' || raw.operationContext.length > 4000)) failQuote(400, 'COT001_CONTEXT_INVALID', 'El contexto debe ser texto de máximo 4000 caracteres.');
    const context = trim(raw.operationContext);
    const hash = quoteHash({ actor: actor.id, formalApplicantId: applicantId, operationContext: context, origin: 'DIRECT', ...(provisionalApplicantName ? { provisionalApplicantName } : {}) });
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, actor.organizationId, `create:${actor.id}:${key}`);
      const membership = await tx.organizationMembership.findFirst({ where: {
        organization_id: actor.organizationId, user_id: actor.id, status: 'ACTIVE', user: { activo: true },
      }, select: { id: true } });
      if (!membership) failQuote(403, 'COT001_RESPONSIBLE_REQUIRED', 'La cotización requiere una persona responsable activa en esta Notaría.');
      const previous = await tx.cotizacionTransicion.findFirst({ where: {
        organization_id: actor.organizationId, actor_id: actor.id, accion: 'CREAR', procedencia: 'ALTA_DIRECTA', idempotency_key: key,
      } });
      if (previous) {
        assertQuoteReplay(previous, hash, actor.id);
        const quote = await this.quote(tx, actor, previous.cotizacion_id);
        return { ...quote, idempotent: true };
      }
      if (applicantId) {
        permission(actor, 'comparecientes.read');
        const applicant = await tx.compareciente.findFirst({ where: { id: applicantId as string, organization_id: actor.organizationId, archived_at: null }, select: { id: true } });
        if (!applicant) failQuote(404, 'COT001_APPLICANT_NOT_FOUND', 'No se encontró el compareciente en esta Notaría.');
      }
      const now = new Date();
      const folio = await reserveOrganizationFolio(tx, actor.organizationId, 'COT', now);
      const quote = await tx.cotizacion.create({ data: {
        organization_id: actor.organizationId, user_id: actor.id, prospecto_id: null,
        numero_cotizacion: folio, estado: 'BORRADOR', contexto_operacion: context || null,
        solicitante_formal_id: applicantId as string | null,
        cliente_provisional_nombre: provisionalApplicantName || null,
      } });
      await initializeQuoteContractInTransaction(tx, actor, quote, { effectiveAt: now, idempotencyKey: key, direct: { payloadHash: hash } });
      return { ...(await this.quote(tx, actor, quote.id)), idempotent: false };
    }, { timeout: 15000, maxWait: 10000 });
  }

  private async lock(tx: Prisma.TransactionClient, organizationId: string, id: string) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:cot001:${organizationId}:${id}`}))`);
  }

  private async quote(db: Db, actor: Actor, id: string, access: 'read' | 'write' = 'read') {
    permission(actor, 'cotizaciones.read');
    const quote = await db.cotizacion.findFirst({ where: { id,
      ...(access === 'write' ? cotizacionObjectWhere(actor) : cotizacionReadWhere(actor)) }, include: readInclude });
    if (!quote) return failQuote(404, 'COT001_NOT_FOUND', 'No se encontró la cotización o no tienes acceso.');
    return quote;
  }

  async read(actor: Actor, id: string) {
    const quote = await this.quote(this.prisma, actor, id);
    const events = await this.prisma.cotizacionTransicion.findMany({
      where: { organization_id: actor.organizationId, cotizacion_id: id },
      orderBy: { version: 'asc' },
      include: { actor: { select: { user: { select: { nombre: true, apellido: true } } } }, cotizacion_version: { select: { id: true, version: true, pdf_url: true } } },
    });
    const firstSend = events.find((event) => event.accion === 'ENVIAR_CLIENTE');
    const lastSend = [...events].reverse().find((event) => ['ENVIAR_CLIENTE', 'REENVIAR_CLIENTE'].includes(event.accion));
    const accepted = events.find((event) => ['ACEPTAR', 'REGISTRAR_ACEPTACION_ANTICIPO'].includes(event.accion));
    const suspended = events.find((event) => event.accion === 'SUSPENDER');
    const cancelled = events.find((event) => event.accion === 'CANCELAR');
    const converted = events.find((event) => event.accion === 'CONVERTIR');
    const writable = actor.permissions.includes('cotizaciones.write') &&
      (['DIRECCION', 'ADMINISTRACION'].includes(actor.rol) || quote.user_id === actor.id || quote.collaborators.some((item) => item.user_id === actor.id));
    const actions = writable ? allowedQuoteActions(quote.etapa_contractual).filter((action) => action !== 'CONVERTIR' || actor.permissions.includes('expedientes.write')) : [];
    return {
      stage: quote.etapa_contractual,
      stageLabel: quoteStageLabel(quote.etapa_contractual),
      stageEnteredAt: quote.transicion_actual?.effective_at ?? null,
      knowledge: quoteKnowledge(quote.etapa_contractual),
      version: quote.version_operativa,
      stages: QUOTE_CONTRACT_STAGES,
      actions: actions.map((code) => ({ code, label: QUOTE_CONTRACT_ACTIONS[code] })),
      firstSentAt: firstSend?.effective_at ?? null,
      lastSentAt: lastSend?.effective_at ?? null,
      daysWithoutResponse: firstSend && !accepted
        ? Math.max(0, Math.floor((Date.now() - firstSend.effective_at.getTime()) / 86_400_000))
        : null,
      acceptedAdvanceAt: accepted?.effective_at ?? null,
      suspendedAt: suspended?.effective_at ?? null,
      cancelledAt: cancelled?.effective_at ?? null,
      convertedAt: converted?.effective_at ?? null,
      originProspect: quote.prospecto,
      linkedCase: quote.expediente,
      responsible: quote.creada_por,
      acts: quote.actos,
      formalApplicant: quote.solicitante_formal,
      provenance: quote.transicion_actual?.procedencia ?? null,
      events: events.map((event) => ({
        id: event.id,
        previous: event.etapa_anterior,
        next: event.etapa_nueva,
        previousLabel: event.etapa_anterior ? quoteStageLabel(event.etapa_anterior) : null,
        nextLabel: quoteStageLabel(event.etapa_nueva),
        action: event.accion,
        actionLabel: event.accion === 'CREAR' ? event.procedencia === 'ALTA_DIRECTA' ? 'Cotización creada directamente' : 'Cotización creada desde Prospecto' : QUOTE_CONTRACT_ACTIONS[event.accion as QuoteContractAction],
        effectiveAt: event.effective_at,
        recordedAt: event.recorded_at,
        channel: event.canal,
        recipient: event.destinatario,
        reason: event.causa,
        changesStage: event.cambia_etapa,
        actor: [event.actor.user.nombre, event.actor.user.apellido].filter(Boolean).join(' '),
        quoteVersion: event.cotizacion_version,
      })),
      legacy: { state: quote.estado, sentAt: quote.fecha_enviada_cliente, acceptedAt: quote.fecha_aceptacion_cliente, convertedAt: quote.fecha_conversion_expediente },
    };
  }

  async act(actor: Actor, id: string, raw: Record<string, unknown>) {
    permission(actor, 'cotizaciones.write');
    assertQuoteFields(raw, actionFields);
    const action = raw.action as QuoteContractAction;
    if (!Object.prototype.hasOwnProperty.call(QUOTE_CONTRACT_ACTIONS, action) || action === 'CONVERTIR') {
      failQuote(400, 'COT001_ACTION_INVALID', 'Selecciona una acción comercial válida.');
    }
    if (raw.confirm !== true) failQuote(400, 'COT001_CONFIRM_REQUIRED', 'Revisa y confirma la acción antes de continuar.');
    const key = quoteKey(raw.idempotencyKey);
    const hash = quoteHash({ ...raw, actor: actor.id });
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, actor.organizationId, id);
      const quote = await this.quote(tx, actor, id, 'write');
      if (!quote.etapa_contractual) failQuote(409, 'COT001_LEGACY_COMPATIBILITY_ONLY', 'Esta cotización histórica conserva su flujo original y no puede adoptar hitos contractuales sin revisión.');
      const existing = await tx.cotizacionTransicion.findFirst({ where: { organization_id: actor.organizationId, cotizacion_id: id, idempotency_key: key } });
      if (existing) { assertQuoteReplay(existing, hash, actor.id); return { idempotent: true, eventId: existing.id }; }
      assertQuoteVersion(raw.expectedVersion, quote.version_operativa);
      const { next, changesStage } = quoteActionResult(quote.etapa_contractual, action);
      const recordedAt = new Date();
      const effectiveAt = quoteEffectiveAt(raw.effectiveAt, recordedAt, quote.transicion_actual?.effective_at ?? null, true);
      let quoteVersionId: string | null = null;
      let channel: string | null = null;
      let recipient: string | null = null;
      let evidence: Record<string, unknown> = { confirmation: 'Confirmación explícita del actor' };
      if (action === 'ENVIAR_CLIENTE' || action === 'REENVIAR_CLIENTE') {
        channel = trim(raw.channel, 100); recipient = trim(raw.recipient, 320); const deliveryEvidence = trim(raw.evidence);
        if (!channel || !recipient || !deliveryEvidence) failQuote(400, 'COT001_SEND_EVIDENCE_REQUIRED', 'Indica canal, destinatario y evidencia del envío realizado.');
        const cc = trim(raw.cc, 1000);
        const subject = trim(raw.subject, 500);
        const messageBody = trim(raw.messageBody, 12000);
        if (channel === 'correo' && (!subject || !messageBody)) failQuote(400, 'COT001_EMAIL_DRAFT_REQUIRED', 'Completa asunto y mensaje antes de confirmar el envío manual.');
        if (raw.deliveryMode !== 'MANUAL_CONFIRMED') failQuote(400, 'COT001_DELIVERY_MODE_REQUIRED', 'Confirma expresamente que el envío se realizó fuera de PRAVIA.');
        const snapshot = await createQuoteOperationalSnapshotInTransaction(tx, {
          organizationId: actor.organizationId, quoteId: id, actorId: actor.id,
          reason: action === 'REENVIAR_CLIENTE' ? 'reenvío al cliente' : 'envío al cliente',
        });
        quoteVersionId = snapshot.id;
        await tx.cotizacion.update({ where: { id, organization_id: actor.organizationId }, data: {
          correo_cc: cc || null,
          correo_asunto: subject || null,
          cuerpo_correo_cliente: messageBody || null,
        } });
        evidence = { deliveryEvidence, deliveryMode: 'MANUAL_CONFIRMED', deliveryConfirmedByProvider: false,
          cc: cc || null, subject: subject || null, messageBody, immutableOperationalSnapshot: snapshot.id,
          pdfAvailable: Boolean(snapshot.pdf_url) };
      }
      if (action === 'ACEPTAR') {
        if (!Array.isArray(raw.confirmedActIds)) failQuote(400, 'COT001_ACT_CONFIRMATION_REQUIRED', 'Confirma los actos de la cotización antes de registrar la aceptación.');
        const confirmedActIds = Array.from(new Set((raw.confirmedActIds as unknown[]).map((value) => String(value ?? '').trim()).filter(Boolean)));
        const existingActIds = quote.actos.map((item) => item.id);
        if (!existingActIds.length || confirmedActIds.length !== existingActIds.length || confirmedActIds.some((id) => !existingActIds.includes(id))) {
          failQuote(400, 'COT001_ACT_CONFIRMATION_MISMATCH', 'Confirma exactamente los actos vigentes de esta cotización.');
        }
        const formalApplicantId = trim(raw.formalApplicantId, 64);
        if (formalApplicantId && formalApplicantId !== quote.solicitante_formal_id) permission(actor, 'comparecientes.read');
        if (formalApplicantId && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(formalApplicantId)) failQuote(400, 'COT001_FORMAL_APPLICANT_INVALID', 'Selecciona un compareciente válido.');
        const applicant = formalApplicantId ? await tx.compareciente.findFirst({ where: { id: formalApplicantId, organization_id: actor.organizationId, archived_at: null, estatus: 'ACTIVO' }, select: { id: true, nombre_busqueda: true } }) : quote.solicitante_formal;
        if (formalApplicantId && !applicant) failQuote(400, 'COT001_FORMAL_APPLICANT_INVALID', 'El solicitante formal no existe o no pertenece a tu organización.');
        const snapshot = await createQuoteOperationalSnapshotInTransaction(tx, {
          organizationId: actor.organizationId, quoteId: id, actorId: actor.id,
          reason: 'aceptación del cliente',
        });
        quoteVersionId = snapshot.id;
        await tx.cotizacionActo.updateMany({ where: { organization_id: actor.organizationId, cotizacion_id: id, id: { in: confirmedActIds } }, data: { confirmed_at: effectiveAt, confirmed_by_id: actor.id } });
        if (applicant && applicant.id !== quote.solicitante_formal_id) await tx.cotizacion.update({ where: { id, organization_id: actor.organizationId }, data: { solicitante_formal_id: applicant.id } });
        evidence = { confirmation: 'Aceptación confirmada por el actor', immutableOperationalSnapshot: snapshot.id,
          confirmedActIds, formalApplicantId: applicant?.id ?? null, formalApplicantName: applicant?.nombre_busqueda ?? null };
      }
      const event = await recordQuoteTransitionInTransaction(tx, {
        actor, quote, action, next, changesStage, effectiveAt, recordedAt, key, hash, evidence,
        channel, recipient, reason: trim(raw.reason) || null, quoteVersionId,
      });
      return { idempotent: false, eventId: event.id };
    }, { timeout: 15000, maxWait: 10000 });
  }
}
