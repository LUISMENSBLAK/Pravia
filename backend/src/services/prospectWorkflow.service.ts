import { randomUUID } from 'crypto';
import type { Request } from 'express';
import { Prisma, PrismaClient, ProspectoEtapaContractual as Stage } from '@prisma/client';
import { prospectoObjectWhere, prospectoReadWhere } from './objectAccess.service';
import { normalizeProspectName, prospectServiceByCode, prospectStageByCode } from '../domain/prospectCatalog';
import { allowedProspectActions, assertProspectFields, assertProspectReplay, assertProspectVersion, failProspect,
  nextProspectStage, PROSPECT_ACTIONS, PROSPECT_CONTRACT_STAGES, ProspectAction, prospectEffectiveAt,
  prospectHash, prospectJson, prospectKey, prospectWait, stageLabel } from '../domain/prospectWorkflow';
import { initializeQuoteContractInTransaction } from './cotizacionWorkflow.service';
import { applyProspectTimingTransition } from './timingPolicy.service';
import { getQuotationTemplate } from './quotationTemplate.service';
import { optionalOperationalText, preserveFormatText } from '../utils/operationalText';
import { roleHasPermission } from '../auth/permissions';
import { budgetTotals, normalizeEditableBudgetConcepts, withDerivedHonorariosIva } from '../domain/expedienteBudget';
import { reserveOrganizationFolio } from './organizationFolio.service';

type Actor = NonNullable<Request['user']>;
type Db = PrismaClient | Prisma.TransactionClient;
const docSelect = { id: true, nombre_original: true, tipo: true, mime_type: true, fecha_carga: true, size_bytes: true } as const;
const detailInclude = {
  atendido_por: { select: { id: true, nombre: true } }, etapa_operativa: true, servicio_catalogo: true,
  collaborators: { where: { active: true }, select: { user_id: true } },
  actos: { include: { tipo_acto: { select: { id: true, nombre: true, codigo_catalogo: true, organization_id: true } } }, orderBy: { orden: 'asc' as const } },
  notaria: { select: { id: true, nombre: true, correo_general: true } },
  cotizacion: { select: { id: true, estado: true, numero_cotizacion: true } },
  cotizacion_responsable: { select: { user: { select: { id: true, nombre: true, apellido: true } } } },
  transicion_actual: true,
} as const;
const trim = (value: unknown, max = 2000) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const permission = (actor: Actor, name: string) => {
  if (!actor?.id || !actor.organizationId) failProspect(401, 'AUTH_REQUIRED', 'Inicia sesión para continuar.');
  if (!(actor.permissions as string[]).includes(name)) failProspect(403, 'PERMISSION_DENIED', 'No tienes permiso para realizar esta acción.');
};
const newDataFields = ['nombre', 'telefono', 'email', 'necesidad', 'contexto_operacion', 'prioridad', 'servicio_catalogo_codigo', 'tipo_acto_ids', 'tiene_predial', 'tiene_antecedente'];
const updateDataFields = [...newDataFields, 'honorarios_estimados', 'impuestos_derechos_estimados', 'total_estimado'];
const actionFields = ['action', 'expectedVersion', 'idempotencyKey', 'confirm', 'reason', 'quoteAssigneeId'];

/** Single PRO-001 authority. Notes, uploads and technical audit never implicitly advance stages. */
export class ProspectWorkflowService {
  constructor(private readonly prisma: PrismaClient) {}

  private async lock(tx: Prisma.TransactionClient, key: string) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:pro001:${key}`}))`);
  }
  private async prospect(db: Db, actor: Actor, id: string, access: 'read' | 'write' = 'read') {
    permission(actor, 'prospectos.read');
    const row = await db.prospecto.findFirst({ where: { id, archived_at: null,
      ...(access === 'write' ? prospectoObjectWhere(actor) : prospectoReadWhere(actor)) }, include: detailInclude });
    if (!row) return failProspect(404, 'PRO001_NOT_FOUND', 'No se encontró el prospecto o no tienes acceso.');
    return row;
  }
  private async audit(tx: Prisma.TransactionClient, actor: Actor, id: string, action: string, before: unknown, after: unknown, eventId?: string) {
    await tx.auditLog.create({ data: { organization_id: actor.organizationId, user_id: actor.id, accion: `PRO001_${action}`,
      entidad: 'Prospecto', entidad_id: id, session_id: actor.sessionId ?? null, event_id: eventId ?? null,
      valores_anteriores: prospectJson(before), valores_nuevos: prospectJson(after), detalles: { source: 'PRO-001' } } });
  }
  private async event(tx: Prisma.TransactionClient, actor: Actor, p: { id: string; etapa_contractual: Stage | null; version_operativa: number }, input: {
    action: string; next: Stage; effectiveAt: Date; recordedAt: Date; key: string; hash: string; evidence: unknown;
  }) {
    const event = await tx.prospectoTransicion.create({ data: {
      organization_id: actor.organizationId, prospecto_id: p.id, actor_id: actor.id,
      etapa_anterior: p.etapa_contractual, etapa_nueva: input.next,
      hito_intermedio: null,
      effective_at: input.effectiveAt, recorded_at: input.recordedAt, accion: input.action,
      procedencia: input.action === 'CREAR' ? 'CREACION_CANONICA' : 'CONFIRMACION_HUMANA',
      evidencia: prospectJson(input.evidence), version: p.version_operativa + 1, idempotency_key: input.key, payload_hash: input.hash,
    } });
    await tx.prospecto.update({ where: { id: p.id, organization_id: actor.organizationId }, data: {
      etapa_contractual: input.next, transicion_actual_id: event.id, version_operativa: p.version_operativa + 1,
    } });
    await this.audit(tx, actor, p.id, input.action, { stage: p.etapa_contractual, version: p.version_operativa },
      { stage: input.next, version: p.version_operativa + 1, effectiveAt: input.effectiveAt }, event.id);
    await applyProspectTimingTransition(tx, actor.organizationId, p.etapa_contractual, input.next, {
      prospectoId: p.id,
      transitionId: event.id,
      effectiveAt: input.effectiveAt,
      action: input.action,
    });
    return event;
  }
  private cleanData(raw: Record<string, any>) {
    const data: any = {};
    if (raw.nombre !== undefined) {
      data.nombre = normalizeProspectName(raw.nombre);
      if (!data.nombre || data.nombre.length > 300) failProspect(400, 'PROSPECT_NAME_REQUIRED', 'Indica un nombre válido para abrir la ficha.');
    }
    if (raw.telefono !== undefined) data.telefono = preserveFormatText(raw.telefono, 100) || null;
    if (raw.email !== undefined) data.email = preserveFormatText(raw.email, 320) || null;
    for (const key of ['necesidad', 'contexto_operacion']) if (raw[key] !== undefined) data[key] = optionalOperationalText(raw[key], 2_000);
    if (raw.prioridad !== undefined) {
      if (!['BAJA','MEDIA','ALTA'].includes(raw.prioridad)) failProspect(400, 'INVALID_PROSPECT_PRIORITY', 'Selecciona una prioridad válida.');
      data.prioridad = raw.prioridad;
    }
    for (const key of ['tiene_predial', 'tiene_antecedente']) if (raw[key] !== undefined) {
      if (typeof raw[key] !== 'boolean') failProspect(400, 'INVALID_PROSPECT_DOCUMENT_FLAGS', 'Revisa los indicadores de documentación.');
      data[key] = raw[key];
    }
    if (raw.servicio_catalogo_codigo) {
      const service = prospectServiceByCode(raw.servicio_catalogo_codigo);
      if (!service) failProspect(400, 'INVALID_PROSPECT_SERVICE', 'Selecciona un servicio válido.');
      data.servicio_catalogo_codigo = service!.code; data.tipo_acto = service!.label;
    }
    const economicKeys = ['honorarios_estimados', 'impuestos_derechos_estimados', 'total_estimado'] as const;
    if (economicKeys.some((key) => raw[key] !== undefined)) {
      const values = economicKeys.map((key) => raw[key]);
      const blank = values.every((value) => value === null || value === '');
      if (blank) economicKeys.forEach((key) => { data[key] = null; });
      else {
        if (values.some((value) => value === null || value === '' || !Number.isFinite(Number(value)) || Number(value) < 0)) {
          failProspect(400, 'PROSPECT_ECONOMIC_VALUES_INVALID', 'Completa honorarios, impuestos y total con importes válidos.');
        }
        const [fees, taxes, total] = values.map((value) => new Prisma.Decimal(String(value)));
        if (!fees.plus(taxes).equals(total)) failProspect(400, 'PROSPECT_ECONOMIC_TOTAL_INVALID', 'El total debe coincidir con honorarios más impuestos y derechos.');
        data.honorarios_estimados = fees;
        data.impuestos_derechos_estimados = taxes;
        data.total_estimado = total;
      }
    }
    return data;
  }
  private actIds(raw: Record<string, any>): string[] | undefined {
    if (raw.tipo_acto_ids === undefined) return undefined;
    if (!Array.isArray(raw.tipo_acto_ids)) failProspect(400, 'PRO001_ACTS_INVALID', 'Selecciona uno o más actos válidos del catálogo canónico.');
    const ids = Array.from(new Set<string>((raw.tipo_acto_ids as unknown[]).map((value) => String(value ?? '').trim()).filter((value): value is string => Boolean(value))));
    if (ids.length > 20 || ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
      failProspect(400, 'PRO001_ACTS_INVALID', 'Selecciona actos válidos del catálogo canónico.');
    }
    return ids;
  }
  private async resolveActIds(tx: Prisma.TransactionClient, actor: Actor, raw: Record<string, any>) {
    const ids = this.actIds(raw);
    if (ids === undefined) return undefined;
    if (!ids.length) return [];
    const visible = await tx.tipoActo.findMany({ where: {
      id: { in: ids }, activo: true, archived_at: null,
      OR: [{ organization_id: null }, { organization_id: actor.organizationId }],
    }, select: { id: true } });
    if (visible.length !== ids.length) failProspect(400, 'PRO001_ACTS_NOT_VISIBLE', 'Uno o más actos no existen o no pertenecen a tu organización.');
    return ids;
  }
  private async syncActs(tx: Prisma.TransactionClient, actor: Actor, prospectId: string, ids: string[]) {
    await tx.prospectoActo.deleteMany({ where: { organization_id: actor.organizationId, prospecto_id: prospectId, tipo_acto_id: { notIn: ids } } });
    if (ids.length) await tx.prospectoActo.createMany({ data: ids.map((tipoActoId, orden) => ({
      organization_id: actor.organizationId, prospecto_id: prospectId, tipo_acto_id: tipoActoId, orden, created_by_id: actor.id,
    })), skipDuplicates: true });
    await Promise.all(ids.map((tipoActoId, orden) => tx.prospectoActo.updateMany({
      where: { organization_id: actor.organizationId, prospecto_id: prospectId, tipo_acto_id: tipoActoId }, data: { orden },
    })));
    const labels = ids.length ? await tx.tipoActo.findMany({ where: { id: { in: ids } }, select: { id: true, nombre: true } }) : [];
    const byId = new Map(labels.map((item) => [item.id, item.nombre]));
    await tx.prospecto.update({ where: { id: prospectId, organization_id: actor.organizationId }, data: {
      tipo_acto: ids.map((item) => byId.get(item)).filter(Boolean).join(', ') || null,
    } });
  }
  async create(actor: Actor, raw: Record<string, unknown>, idempotencyKey: unknown) {
    permission(actor, 'prospectos.write');
    assertProspectFields(raw, [...newDataFields, 'sinAsignar']);
    if (raw.sinAsignar !== undefined && typeof raw.sinAsignar !== 'boolean') failProspect(400, 'PRO001_ASSIGNMENT_INVALID', 'Indica si el prospecto quedará sin asignar.');
    if (raw.sinAsignar === true && !['DIRECCION', 'ADMINISTRACION', 'RECEPCION'].includes(actor.rol)) {
      failProspect(403, 'PRO001_UNASSIGNED_CREATE_DENIED', 'No tienes permiso para crear prospectos sin responsable.');
    }
    const data = this.cleanData(raw);
    if (raw.tipo_acto_ids !== undefined && raw.servicio_catalogo_codigo === undefined) data.servicio_catalogo_codigo = null;
    if (!data.nombre) failProspect(400, 'PROSPECT_NAME_REQUIRED', 'Indica el nombre para abrir la ficha.');
    const key = prospectKey(idempotencyKey), hash = prospectHash({ data, tipoActoIds: this.actIds(raw), actor: actor.id, sinAsignar: raw.sinAsignar === true });
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `create:${actor.organizationId}:${key}`);
      const previous = await tx.prospecto.findFirst({ where: { organization_id: actor.organizationId, creation_key: key } });
      if (previous) {
        if (previous.creation_hash !== hash) failProspect(409, 'PRO001_KEY_REUSED', 'Ese intento de creación ya se utilizó con otros datos.');
        return { prospecto: await this.prospect(tx, actor, previous.id), idempotent: true };
      }
      const now = new Date();
      const actIds = await this.resolveActIds(tx, actor, raw);
      const p = await tx.prospecto.create({ data: { ...data, id: randomUUID(), organization_id: actor.organizationId,
        user_id: raw.sinAsignar === true ? null : actor.id, estado: 'NUEVO', folio: await reserveOrganizationFolio(tx, actor.organizationId, 'PRO', now), creation_key: key, creation_hash: hash } });
      if (actIds) await this.syncActs(tx, actor, p.id, actIds);
      await this.event(tx, actor, p, { action: 'CREAR', next: Stage.NUEVO, effectiveAt: now, recordedAt: now, key, hash, evidence: { createdByActor: true, assignment: p.user_id ? 'ASSIGNED' : 'SIN_ASIGNAR' } });
      return { prospecto: await this.prospect(tx, actor, p.id), idempotent: false };
    });
  }
  async update(actor: Actor, id: string, raw: Record<string, unknown>) {
    permission(actor, 'prospectos.write');
    assertProspectFields(raw, [...updateDataFields, 'expectedVersion', 'responsable_id', 'etapa_operativa_codigo']);
    const data = this.cleanData(raw);
    if (raw.etapa_operativa_codigo) {
      const stage = prospectStageByCode(raw.etapa_operativa_codigo);
      if (!stage) failProspect(400, 'INVALID_PROSPECT_STAGE', 'Selecciona una etapa documental válida.');
      data.etapa_operativa_codigo = stage!.code;
    }
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `${actor.organizationId}:${id}`);
      const p = await this.prospect(tx, actor, id, 'write');
      assertProspectVersion(raw.expectedVersion, p.version_operativa);
      const actIds = await this.resolveActIds(tx, actor, raw);
      if (raw.responsable_id !== undefined && raw.responsable_id !== p.user_id) {
        if (!['DIRECCION', 'ADMINISTRACION'].includes(actor.rol)) failProspect(403, 'PRO001_ASSIGNMENT_DENIED', 'No tienes permiso para reasignar este prospecto.');
        const member = await tx.organizationMembership.findFirst({ where: { organization_id: actor.organizationId,
          user_id: String(raw.responsable_id), status: 'ACTIVE', user: { activo: true } } });
        if (!member) failProspect(400, 'PRO001_ASSIGNEE_INVALID', 'Selecciona un responsable activo de la organización.');
        data.user_id = member!.user_id;
      }
      const result = await tx.prospecto.update({ where: { id, organization_id: actor.organizationId }, data: { ...data, version_operativa: { increment: 1 } }, include: detailInclude });
      if (actIds !== undefined) await this.syncActs(tx, actor, id, actIds);
      await this.audit(tx, actor, id, 'EDITAR_FICHA', Object.fromEntries(Object.keys(data).map((key) => [key, (p as any)[key]])), data);
      return this.prospect(tx, actor, result.id);
    });
  }
  async read(actor: Actor, id: string) {
    const p = await this.prospect(this.prisma, actor, id);
    const canDocs = actor.permissions.includes('documentos.read');
    const [events, sources, notaries, responsibles] = await Promise.all([
      this.prisma.prospectoTransicion.findMany({ where: { organization_id: actor.organizationId, prospecto_id: id }, orderBy: { version: 'asc' }, include: { actor: { select: { user: { select: { nombre: true, apellido: true } } } } } }),
      canDocs ? this.prisma.prospectoFuenteNotarial.findMany({ where: { organization_id: actor.organizationId, prospecto_id: id }, orderBy: { version: 'desc' }, include: { documento: { select: docSelect }, notaria: { select: { id: true, nombre: true } } } }) : [],
      Promise.resolve([]),
      actor.permissions.includes('prospectos.write') ? this.prisma.organizationMembership.findMany({ where: { organization_id: actor.organizationId, status: 'ACTIVE', user: { activo: true } }, select: { rol: true, user: { select: { id: true, nombre: true, apellido: true } } } }) : [],
    ]);
    const canWrite = actor.permissions.includes('prospectos.write') &&
      (['DIRECCION', 'ADMINISTRACION'].includes(actor.rol) || p.user_id === actor.id || p.collaborators.some((item) => item.user_id === actor.id));
    const actions = canWrite ? allowedProspectActions(p.etapa_contractual, Boolean(p.cotizacion)).filter((a) => a !== 'CONVERTIR' || actor.permissions.includes('cotizaciones.write')) : [];
    return { stage: p.etapa_contractual, stageLabel: stageLabel(p.etapa_contractual), stageEnteredAt: p.transicion_actual?.effective_at ?? null,
      knowledge: p.transicion_actual ? 'KNOWN' : 'UNKNOWN_LEGACY', version: p.version_operativa, folio: p.folio,
      wait: prospectWait(p.etapa_contractual), stages: PROSPECT_CONTRACT_STAGES,
      actions: actions.map((code) => ({ code, label: PROSPECT_ACTIONS[code] })),
      notaria: p.etapa_contractual && !PROSPECT_CONTRACT_STAGES.some((stage) => stage.code === p.etapa_contractual) ? p.notaria : null,
      notaries, responsibles: responsibles.map((m) => m.user),
      quoteAssignees: responsibles.filter((m) => roleHasPermission(m.rol, 'cotizaciones.write')).map((m) => m.user),
      quoteAssignee: p.cotizacion_responsable?.user ?? null,
      source: sources[0] ?? null, sourceHistory: sources, canReadSource: canDocs, quote: p.cotizacion,
      events: events.map((e) => ({ id: e.id, previous: e.etapa_anterior, next: e.etapa_nueva, via: e.hito_intermedio,
        previousLabel: stageLabel(e.etapa_anterior), nextLabel: stageLabel(e.etapa_nueva), viaLabel: e.hito_intermedio ? stageLabel(e.hito_intermedio) : null,
        effectiveAt: e.effective_at, recordedAt: e.recorded_at, actor: [e.actor.user.nombre,e.actor.user.apellido].filter(Boolean).join(' '),
        actionLabel: e.accion === 'CREAR' ? 'Prospecto creado' : PROSPECT_ACTIONS[e.accion as ProspectAction] ?? 'Hito histórico',
        provenanceLabel: e.procedencia === 'CREACION_CANONICA' ? 'Creación registrada' : 'Confirmado por una persona' })),
      legacy: { substate: p.estado, documentaryStage: p.etapa_operativa_codigo },
    };
  }
  async prepare(actor: Actor, id: string, _raw: Record<string, unknown>): Promise<{ subject: string; content: string }> {
    permission(actor, 'prospectos.write');
    await this.prospect(this.prisma, actor, id, 'write');
    return failProspect(409, 'LEGACY_NOTARY_FLOW_RETIRED', 'La solicitud a una notaría externa ya no forma parte del flujo operativo de Prospectos.');
  }
  async act(actor: Actor, id: string, raw: Record<string, unknown>) {
    permission(actor, 'prospectos.write');
    assertProspectFields(raw, actionFields);
    const action = raw.action as ProspectAction;
    if (!Object.prototype.hasOwnProperty.call(PROSPECT_ACTIONS, action)) failProspect(400, 'PRO001_ACTION_INVALID', 'Selecciona una acción válida.');
    if (raw.confirm !== true) failProspect(400, 'PRO001_CONFIRM_REQUIRED', 'Revisa y confirma la acción antes de continuar.');
    if (action === 'CONVERTIR') permission(actor, 'cotizaciones.write');
    const key = prospectKey(raw.idempotencyKey), hash = prospectHash({ ...raw, actor: actor.id });
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `${actor.organizationId}:${id}`);
      const p = await this.prospect(tx, actor, id, 'write');
      const replayWhere = { organization_id: actor.organizationId, prospecto_id: id, idempotency_key: key };
      const existingEvent = await tx.prospectoTransicion.findFirst({ where: replayWhere });
      if (existingEvent) {
        assertProspectReplay(existingEvent, hash, actor.id);
        return { idempotent: true, eventId: existingEvent?.id ?? null, quoteId: p.cotizacion?.id ?? null };
      }
      assertProspectVersion(raw.expectedVersion, p.version_operativa);
      const reason = optionalOperationalText(raw.reason, 500) || '';
      if (['SUSPENDER', 'CANCELAR'].includes(action) && !reason) {
        return failProspect(400, 'PRO001_REASON_REQUIRED', 'Indica el motivo de esta acción excepcional.');
      }
      const resumeStage = action === 'REACTIVAR'
        ? p.transicion_actual?.etapa_anterior ?? null
        : null;
      const next = nextProspectStage(p.etapa_contractual, action, Boolean(p.cotizacion), resumeStage);
      if (action === 'CONVERTIR' && p.cotizacion_responsable_id && raw.quoteAssigneeId
        && raw.quoteAssigneeId !== p.cotizacion_responsable_id) {
        return failProspect(409, 'PRO001_QUOTE_ASSIGNEE_MISMATCH', 'La cotización conservará a la persona ya asignada. Revisa el prospecto antes de convertirlo.');
      }
      let quoteAssignee: { user_id: string; rol: Parameters<typeof roleHasPermission>[0]; user: { nombre: string } } | null = null;
      if (action === 'MARCAR_LISTO_PARA_COTIZAR' || (action === 'CONVERTIR' && !p.cotizacion_responsable_id)) {
        const requestedId = typeof raw.quoteAssigneeId === 'string' ? raw.quoteAssigneeId.trim() : '';
        if (!requestedId) return failProspect(400, 'PRO001_QUOTE_ASSIGNEE_REQUIRED', 'Selecciona quién continuará con la cotización.');
        quoteAssignee = await tx.organizationMembership.findFirst({
          where: { organization_id: actor.organizationId, user_id: requestedId, status: 'ACTIVE', user: { activo: true } },
          select: { user_id: true, rol: true, user: { select: { nombre: true } } },
        });
        if (!quoteAssignee || !roleHasPermission(quoteAssignee.rol, 'cotizaciones.write')) {
          return failProspect(400, 'PRO001_QUOTE_ASSIGNEE_INVALID', 'Selecciona una persona activa y autorizada para cotizar en esta organización.');
        }
        await tx.prospecto.update({ where: { id, organization_id: actor.organizationId }, data: { cotizacion_responsable_id: requestedId } });
      }
      const recordedAt = new Date();
      const effectiveAt = prospectEffectiveAt(undefined, recordedAt, p.transicion_actual?.effective_at ?? null);
      let evidence: Record<string, unknown> = {
        reason: reason || (action === 'REACTIVAR' ? null : 'Confirmación explícita del actor'),
        ...(action === 'REACTIVAR' ? { restoredStage: resumeStage } : {}),
        ...(quoteAssignee ? { quoteAssigneeId: quoteAssignee.user_id } : {}),
      };
      let quoteId: string | null = null;
      if (action === 'CONVERTIR') {
        if (p.etapa_contractual !== Stage.LISTO_PARA_COTIZAR) return failProspect(409, 'PRO001_NOT_READY_TO_QUOTE', 'Marca el prospecto como listo para cotizar antes de convertirlo.');
        if (p.predio_principal_id) {
          await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:predio-master:${actor.organizationId}:${p.predio_principal_id}`}))`);
          const property = await tx.predio.findFirst({ where: { id: p.predio_principal_id, organization_id: actor.organizationId, archived_at: null, es_borrador: false }, select: { id: true } });
          if (!property) return failProspect(409, 'PRO001_PROPERTY_UNAVAILABLE', 'Revisa el inmueble vinculado: no está disponible para crear una cotización.');
        }
        const assignedId = p.cotizacion_responsable_id || quoteAssignee?.user_id;
        if (!assignedId) return failProspect(409, 'PRO001_QUOTE_ASSIGNEE_REQUIRED', 'Selecciona quién continuará con la cotización.');
        const currentAssignee = await tx.organizationMembership.findFirst({ where: {
          organization_id: actor.organizationId, user_id: assignedId, status: 'ACTIVE', user: { activo: true },
        }, select: { rol: true } });
        if (!currentAssignee || !roleHasPermission(currentAssignee.rol, 'cotizaciones.write')) {
          return failProspect(409, 'PRO001_QUOTE_ASSIGNEE_INACTIVE', 'La persona asignada ya no puede cotizar. Revisa la asignación antes de convertir.');
        }
        const quoteFolio = await reserveOrganizationFolio(tx, actor.organizationId, 'COT', recordedAt);
        const actLabel = p.actos.map((item) => item.tipo_acto.nombre).join(', ');
        const inheritedConcepts = p.honorarios_estimados != null && p.impuestos_derechos_estimados != null
          ? withDerivedHonorariosIva(normalizeEditableBudgetConcepts([
            { concepto: 'Honorarios', categoria: 'HONORARIOS', importe: String(p.honorarios_estimados) },
            { concepto: 'Impuestos y derechos', categoria: 'IMPUESTOS_DERECHOS', importe: String(p.impuestos_derechos_estimados) },
          ]))
          : [];
        const inheritedTotals = inheritedConcepts.length ? budgetTotals(inheritedConcepts) : null;
        const template = getQuotationTemplate({
          folio: quoteFolio, cliente: p.nombre, acto: actLabel,
          descripcion: p.necesidad || 'Sin descripción adicional', responsable: quoteAssignee?.user.nombre || p.cotizacion_responsable?.user.nombre || p.atendido_por?.nombre || 'Sin asignar',
          fecha: recordedAt, honorarios: inheritedTotals?.subtotal_honorarios ?? null,
          impuestos_derechos: inheritedTotals?.subtotal_impuestos_derechos ?? null,
          total: inheritedTotals?.total ?? null,
        });
        const quote = await tx.cotizacion.create({ data: { organization_id: actor.organizationId, prospecto_id: id, user_id: assignedId,
          predio_principal_id: p.predio_principal_id,
          numero_cotizacion: quoteFolio, estado: 'BORRADOR', cuerpo_correo_cliente: template.body,
          contexto_operacion: p.contexto_operacion || p.necesidad,
          honorarios_pravia: null, total_notaria: inheritedTotals?.total ?? p.total_estimado, total_cliente: inheritedTotals?.total ?? p.total_estimado,
        } });
        await tx.cotizacionActo.createMany({ data: p.actos.map((item, orden) => ({
          organization_id: actor.organizationId, cotizacion_id: quote.id, tipo_acto_id: item.tipo_acto_id,
          prospecto_acto_origen_id: item.id, orden,
        })) });
        if (inheritedConcepts.length) {
          await tx.cotizacionConcepto.createMany({ data: inheritedConcepts.map((concept) => ({
            organization_id: actor.organizationId,
            cotizacion_id: quote.id,
            concepto: concept.concepto,
            categoria: concept.categoria,
            importe: concept.importe,
            orden: concept.orden,
            origen: concept.categoria === 'IVA_HONORARIOS' ? 'DERIVADO' : 'MANUAL',
          })) });
        }
        await initializeQuoteContractInTransaction(tx, actor, quote, {
          effectiveAt: recordedAt,
          idempotencyKey: `cot001:${key}`,
          prospectId: id,
        });
        await tx.notification.create({ data: {
          organization_id: actor.organizationId, recipient_id: assignedId, created_by_id: actor.id,
          type: 'COTIZACION_SOLICITADA', title: `Cotización ${quoteFolio} asignada`,
          body: `${p.folio || 'Prospecto'} · ${p.nombre} · ${actLabel}`, href: `/cotizaciones/${quote.id}`,
        } });
        await tx.tarea.create({ data: {
          organization_id: actor.organizationId, asignado_a_id: assignedId, creador_id: actor.id,
          titulo: `ELABORAR COTIZACIÓN ${quoteFolio}`,
          descripcion: `${p.folio || 'Prospecto'} · ${p.nombre} · ${actLabel}`,
          prioridad: 'ALTA', etapa_relacionada: 'COTIZACION', idempotency_key: `PRO001:COTIZACION:${id}`,
        } });
        quoteId = quote.id; evidence = { quoteId, quoteAssigneeId: assignedId, origin: 'PROSPECT_DIRECT', template: template.id };
      }
      const event = await this.event(tx, actor, p, { action, next, effectiveAt, recordedAt, key, hash, evidence });
      return { idempotent: false, eventId: event.id, quoteId };
    }, { timeout: 15000, maxWait: 10000 });
  }
}
