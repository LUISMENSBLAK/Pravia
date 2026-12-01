import { Request, Response } from 'express';
import { AgendaVisibilidad, EventoAgendaEstatus, Prisma } from '@prisma/client';
import prisma from '../config/prisma';
import { activeOrganizationMembershipWhere, organizationMembershipRoleSelect, usersWithEffectiveMembershipRoles } from '../auth/organizationMembership';
import { AGENDA_TIME_ZONE, DEFAULT_AGENDA_EVENT_DURATION_MS, AgendaError, agendaRangesOverlap, canAssignAgendaResponsibility, canManageAgendaTeam, normalizeAgendaType, normalizeReminders, parseAgendaRange } from '../domain/agenda';
import { expedienteAccessWhere } from '../middleware/auth.middleware';
import { comparecienteObjectWhere } from '../services/objectAccess.service';
import { agendaEditableWhere, agendaReadableWhere } from '../services/agendaVisibility.service';

const EVENT_COLORS: Record<string, string> = {
  PERSONAL: '#64748b',
  DESPACHO: '#1d4ed8',
  FIRMA: '#b45309',
  AUDIENCIA: '#7c3aed',
  VENCIMIENTO: '#be123c',
  CITA: '#0f766e',
  NOTARIA: '#a16207',
  SEGUIMIENTO: '#0369a1',
  OTRO: '#475569',
};

const actorIdFrom = (req: Request) => req.user?.id;

async function requireActiveUser(id: unknown, label: string, organizationId?: string) {
  if (!id) throw new AgendaError(`${label} es obligatorio.`, 'AGENDA_USER_REQUIRED', 401);
  const user = await prisma.user.findFirst({ where: { id: String(id), activo: true, ...(organizationId ? { organizationMemberships: { some: activeOrganizationMembershipWhere(organizationId) } } : {}) }, select: { id: true } });
  if (!user) throw new AgendaError(`${label} no corresponde a un usuario activo.`, 'AGENDA_USER_INVALID', 401);
  return user.id;
}

async function validateAgendaLinks(input: { expedienteId?: unknown; comparecienteId?: unknown }, user: NonNullable<Request['user']>) {
  const [expediente, compareciente] = await Promise.all([
    input.expedienteId
      ? prisma.expediente.findFirst({ where: { id: String(input.expedienteId), archived_at: null, ...expedienteAccessWhere(user) }, select: { id: true } })
      : null,
    input.comparecienteId
      ? prisma.compareciente.findFirst({ where: { id: String(input.comparecienteId), organization_id: user.organizationId, archived_at: null, ...comparecienteObjectWhere(user) }, select: { id: true } })
      : null,
  ]);
  if (input.expedienteId && !expediente) throw new AgendaError('El expediente vinculado no está activo.', 'AGENDA_EXPEDIENTE_INVALID', 404);
  if (input.comparecienteId && !compareciente) throw new AgendaError('El compareciente vinculado no está activo.', 'AGENDA_COMPARECIENTE_INVALID', 404);
  return { expedienteId: expediente?.id || null, comparecienteId: compareciente?.id || null };
}

const eventInclude = {
  usuario: { select: { id: true, nombre: true, apellido: true } },
  participantes: { select: { user_id: true } },
  expediente: {
    select: {
      id: true,
      numero_pravia: true,
      cliente_alias: true,
      estatus: true,
      etapa_actual_nombre: true,
      version: true,
      fecha_estimada_firma: true,
      fecha_real_firma: true,
      actos: { where: { estatus: 'ACTIVO', removed_at: null }, select: { tipo_acto: { select: { id: true, nombre: true } } }, orderBy: { created_at: 'asc' } },
      notaria: { select: { id: true, numero_notaria: true, nombre: true, ciudad: true, municipio: true, entidad_federativa: true } },
    },
  },
  compareciente: {
    select: {
      id: true,
      tipo_persona: true,
      nombre_busqueda: true,
      personaFisica: { select: { nombre_completo_calculado: true } },
      personaMoral: { select: { razon_social: true } },
    },
  },
} satisfies Prisma.EventoAgendaInclude;

const serializeEvent = (event: any) => ({
  ...event,
  expediente: event.expediente ? { ...event.expediente, tipo_acto: event.expediente.actos?.[0]?.tipo_acto || null } : null,
  color: EVENT_COLORS[event.tipo] || EVENT_COLORS.OTRO,
  responsable_nombre: event.usuario ? `${event.usuario.nombre} ${event.usuario.apellido}`.trim() : 'Sin responsable',
  compareciente_nombre: event.compareciente
    ? event.compareciente.personaFisica?.nombre_completo_calculado
      || event.compareciente.personaMoral?.razon_social
      || event.compareciente.nombre_busqueda
    : null,
  notaria: event.expediente?.notaria || null,
  firma: event.tipo === 'FIRMA' ? {
    programada: event.fecha_inicio,
    estimada_expediente: event.expediente?.fecha_estimada_firma || null,
    efectiva: event.expediente?.fecha_real_firma || null,
  } : null,
});

const agendaObjectWhere = (req: Request): Prisma.EventoAgendaWhereInput => {
  if (!req.user) return { id: '00000000-0000-0000-0000-000000000000' };
  return {
    ...agendaReadableWhere(req.user),
    ...(req.query.user_id && req.query.user_id !== 'TODOS' ? { user_id: String(req.query.user_id) } : {}),
  };
};

const normalizeVisibility = (value: unknown): AgendaVisibilidad => {
  const normalized = String(value || 'PRIVATE').trim().toUpperCase();
  if (normalized !== 'PRIVATE' && normalized !== 'ORGANIZATION') {
    throw new AgendaError('Selecciona si el evento es solo para ti o para toda la Notaría.', 'AGENDA_VISIBILITY_INVALID');
  }
  return normalized;
};

async function normalizeParticipants(value: unknown, organizationId: string, responsibleId: string, actorId: string) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 50) throw new AgendaError('Selecciona hasta 50 participantes válidos.', 'AGENDA_PARTICIPANTS_INVALID');
  const ids = [...new Set(value.map((item) => String(item).trim()).filter(Boolean))].filter((id) => id !== actorId && id !== responsibleId);
  const memberships = await prisma.organizationMembership.findMany({
    where: { organization_id: organizationId, user_id: { in: ids }, status: 'ACTIVE', user: { activo: true } },
    select: { user_id: true },
  });
  if (memberships.length !== ids.length) throw new AgendaError('Un participante no pertenece a esta Notaría.', 'AGENDA_PARTICIPANT_TENANT_DENIED', 403);
  return ids;
}

async function findConflicts(input: { actor: NonNullable<Request['user']>; responsableId: string; start: Date; end: Date | null; excludeId?: string }) {
  const proposedEnd = input.end || new Date(input.start.getTime() + 30 * 60 * 1000);
  const candidates = await prisma.eventoAgenda.findMany({
    where: {
      organization_id: input.actor.organizationId,
      user_id: input.responsableId,
      estatus: 'ACTIVO',
      ...(input.excludeId ? { id: { not: input.excludeId } } : {}),
      fecha_inicio: { lt: proposedEnd },
      OR: [{ fecha_fin: { gt: input.start } }, { fecha_fin: null }],
    },
    include: eventInclude,
    orderBy: { fecha_inicio: 'asc' },
    take: 25,
  });
  const overlapping = candidates.filter((event) => agendaRangesOverlap({ start: event.fecha_inicio, end: event.fecha_fin }, { start: input.start, end: input.end }));
  if (!overlapping.length) return { visible: [], hiddenCount: 0 };
  const readable = await prisma.eventoAgenda.findMany({
    where: { id: { in: overlapping.map((event) => event.id) }, ...agendaReadableWhere(input.actor) },
    select: { id: true },
  });
  const ids = new Set(readable.map((event) => event.id));
  return { visible: overlapping.filter((event) => ids.has(event.id)).map(serializeEvent), hiddenCount: overlapping.length - ids.size };
}

export class AgendaController {
  static async listTasks(req: Request, res: Response) {
    try {
      const canManageTeam = canManageAgendaTeam(req.user);
      const tasks = await prisma.tarea.findMany({
        where: {
          ...(req.user ? { organization_id: req.user.organizationId } : { id: '00000000-0000-0000-0000-000000000000' }),
          ...(!canManageTeam && req.user ? { asignado_a_id: req.user.id } : req.query.user_id && req.query.user_id !== 'TODOS' ? { asignado_a_id: String(req.query.user_id) } : {}),
          ...(req.query.estatus && req.query.estatus !== 'TODOS' ? { estatus: String(req.query.estatus) as any } : { estatus: { not: 'CANCELADA' } }),
          ...(req.query.expediente_id ? { expediente_id: String(req.query.expediente_id) } : {}),
        },
        include: {
          asignado_a: { select: { id: true, nombre: true, apellido: true } },
          expediente: { select: { id: true, numero_pravia: true, cliente_alias: true, estatus: true } },
        },
        orderBy: [{ estatus: 'asc' }, { fecha_limite: 'asc' }, { prioridad: 'desc' }, { created_at: 'desc' }],
        take: 500,
      });
      return res.json({ success: true, tareas: tasks, meta: { total: tasks.length } });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: 'No fue posible cargar las tareas.', code: 'TASK_LIST_FAILED' });
    }
  }

  static async createTask(req: Request, res: Response) {
    try {
      if (!req.user) throw new AgendaError('Inicia sesión para continuar.', 'AUTH_REQUIRED', 401);
      const organizationId = req.user.organizationId;
      const actorId = await requireActiveUser(actorIdFrom(req), 'El usuario que registra', req.user.organizationId);
      const requestedResponsible = req.body.responsable_id || actorId;
      if (!canAssignAgendaResponsibility(req.user, requestedResponsible)) throw new AgendaError('Solo puedes asignarte tareas a ti mismo.', 'TASK_ASSIGNMENT_DENIED', 403);
      const responsableId = await requireActiveUser(requestedResponsible, 'El responsable', req.user.organizationId);
      const title = String(req.body.titulo || '').trim();
      if (title.length < 3 || title.length > 180) throw new AgendaError('El título debe tener entre 3 y 180 caracteres.', 'TASK_TITLE_INVALID');
      const priority = String(req.body.prioridad || 'MEDIA').toUpperCase();
      if (!['BAJA', 'MEDIA', 'ALTA', 'URGENTE'].includes(priority)) throw new AgendaError('La prioridad de la tarea no es válida.', 'TASK_PRIORITY_INVALID');
      const links = await validateAgendaLinks({ expedienteId: req.body.expediente_id }, req.user);
      const deadline = req.body.fecha_limite ? new Date(req.body.fecha_limite) : null;
      if (deadline && Number.isNaN(deadline.getTime())) throw new AgendaError('La fecha límite no es válida.', 'TASK_DEADLINE_INVALID');
      const task = await prisma.$transaction(async (tx) => {
        const created = await tx.tarea.create({
          data: {
            organization_id: organizationId,
            titulo: title,
            descripcion: String(req.body.descripcion || '').trim() || null,
            prioridad: priority as any,
            fecha_limite: deadline,
            expediente_id: links.expedienteId,
            asignado_a_id: responsableId,
            creador_id: actorId,
            etapa_relacionada: String(req.body.etapa_relacionada || '').trim() || null,
            idempotency_key: String(req.body.idempotency_key || '').trim() || null,
          },
          include: { asignado_a: { select: { id: true, nombre: true, apellido: true } }, expediente: { select: { id: true, numero_pravia: true, cliente_alias: true } } },
        });
        await tx.auditLog.create({
          data: { organization_id: organizationId, user_id: actorId, session_id: req.user!.sessionId,
            accion: 'CREATE_TASK', entidad: 'Tarea', entidad_id: created.id,
            valores_nuevos: { titulo: title, prioridad: priority, responsable_id: responsableId, expediente_id: links.expedienteId },
            correlation_id: (req as any).correlationId },
        });
        if (links.expedienteId) {
          await tx.expedienteActividad.create({ data: { organization_id: req.user!.organizationId, expediente_id: links.expedienteId, usuario_id: actorId, tipo: 'TAREA', titulo: `Tarea creada: ${title}`, descripcion: `Prioridad ${priority}` } });
        }
        return created;
      });
      return res.status(201).json({ success: true, tarea: task });
    } catch (error: any) {
      const status = error instanceof AgendaError ? error.status : error.code === 'P2002' ? 409 : 500;
      return res.status(status).json({ success: false, error: error.code === 'P2002' ? 'La tarea ya fue registrada.' : error instanceof AgendaError ? error.message : 'No fue posible crear la tarea.', code: error.code || 'TASK_CREATE_FAILED' });
    }
  }

  static async updateTask(req: Request, res: Response) {
    try {
      if (!req.user) throw new AgendaError('Inicia sesión para continuar.', 'AUTH_REQUIRED', 401);
      const actorId = await requireActiveUser(actorIdFrom(req), 'El usuario que modifica', req.user.organizationId);
      const current = await prisma.tarea.findFirst({ where: { id: req.params.id, organization_id: req.user.organizationId } });
      if (!current) throw new AgendaError('Tarea no encontrada.', 'TASK_NOT_FOUND', 404);
      const canManageTeam = canManageAgendaTeam(req.user);
      if (!canManageTeam && current.asignado_a_id !== actorId) throw new AgendaError('Solo puedes modificar tus tareas asignadas.', 'TASK_ACCESS_DENIED', 403);
      const status = String(req.body.estatus || current.estatus).toUpperCase();
      if (!['PENDIENTE', 'EN_PROCESO', 'COMPLETADA', 'CANCELADA'].includes(status)) throw new AgendaError('El estado de la tarea no es válido.', 'TASK_STATUS_INVALID');
      const priority = String(req.body.prioridad || current.prioridad).toUpperCase();
      if (!['BAJA', 'MEDIA', 'ALTA', 'URGENTE'].includes(priority)) throw new AgendaError('La prioridad de la tarea no es válida.', 'TASK_PRIORITY_INVALID');
      const title = req.body.titulo === undefined ? current.titulo : String(req.body.titulo).trim();
      if (title.length < 3 || title.length > 180) throw new AgendaError('El título debe tener entre 3 y 180 caracteres.', 'TASK_TITLE_INVALID');
      const deadline = req.body.fecha_limite === undefined ? current.fecha_limite : req.body.fecha_limite ? new Date(req.body.fecha_limite) : null;
      if (deadline && Number.isNaN(deadline.getTime())) throw new AgendaError('La fecha límite no es válida.', 'TASK_DEADLINE_INVALID');
      if (req.body.responsable_id && !canAssignAgendaResponsibility(req.user, req.body.responsable_id)) throw new AgendaError('No puedes reasignar la tarea.', 'TASK_ASSIGNMENT_DENIED', 403);
      const responsible = req.body.responsable_id ? await requireActiveUser(req.body.responsable_id, 'El responsable', req.user.organizationId) : current.asignado_a_id;
      const updated = await prisma.$transaction(async (tx) => {
        const task = await tx.tarea.update({
          where: { id: current.id },
          data: {
            titulo: title,
            descripcion: req.body.descripcion === undefined ? current.descripcion : String(req.body.descripcion || '').trim() || null,
            prioridad: priority as any,
            estatus: status as any,
            fecha_limite: deadline,
            fecha_completada: status === 'COMPLETADA' ? current.fecha_completada || new Date() : null,
            asignado_a_id: responsible,
          },
          include: { asignado_a: { select: { id: true, nombre: true, apellido: true } }, expediente: { select: { id: true, numero_pravia: true, cliente_alias: true } } },
        });
        await tx.auditLog.create({
          data: { organization_id: req.user!.organizationId, user_id: actorId, session_id: req.user!.sessionId,
            accion: 'UPDATE_TASK', entidad: 'Tarea', entidad_id: task.id,
            valores_anteriores: { estatus: current.estatus, prioridad: current.prioridad },
            valores_nuevos: { estatus: task.estatus, prioridad: task.prioridad }, correlation_id: (req as any).correlationId },
        });
        if (current.expediente_id && current.estatus !== status) {
          await tx.expedienteActividad.create({ data: { organization_id: req.user!.organizationId, expediente_id: current.expediente_id, usuario_id: actorId, tipo: 'TAREA', titulo: `Tarea ${status.toLowerCase()}: ${current.titulo}`, descripcion: `Estado anterior: ${current.estatus}` } });
        }
        return task;
      });
      return res.json({ success: true, tarea: updated });
    } catch (error: any) {
      const status = error instanceof AgendaError ? error.status : 500;
      return res.status(status).json({ success: false, error: error instanceof AgendaError ? error.message : 'No fue posible actualizar la tarea.', code: error.code || 'TASK_UPDATE_FAILED' });
    }
  }

  static async list(req: Request, res: Response) {
    try {
      const now = new Date();
      const defaultFrom = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const defaultTo = new Date(now.getFullYear(), now.getMonth() + 2, 0, 23, 59, 59, 999);
      const queryRange = parseAgendaRange({ fechaInicio: req.query.desde || defaultFrom, fechaFin: req.query.hasta || defaultTo });
      const from = queryRange.start;
      const to = queryRange.end as Date;
      if (to.getTime() - from.getTime() > 370 * 24 * 60 * 60 * 1000) {
        throw new AgendaError('Consulta como máximo un año de agenda.', 'AGENDA_QUERY_RANGE_TOO_LONG');
      }
      const status = String(req.query.estatus || 'ACTIVO').toUpperCase();
      if (!['TODOS', 'ACTIVO', 'COMPLETADO', 'CANCELADO'].includes(status)) {
        throw new AgendaError('El estado solicitado no es válido.', 'AGENDA_STATUS_INVALID');
      }
      const overlap: Prisma.EventoAgendaWhereInput = {
        fecha_inicio: { lte: to },
        OR: [{ fecha_fin: { gte: from } }, { fecha_fin: null, fecha_inicio: { gt: new Date(+from - DEFAULT_AGENDA_EVENT_DURATION_MS) } }],
      };
      if (req.query.mode === 'markers') {
        if (+to - +from > 43 * 24 * 60 * 60 * 1000) throw new AgendaError('Consulta como máximo 42 días de indicadores.', 'AGENDA_QUERY_RANGE_TOO_LONG');
        const events = await prisma.eventoAgenda.findMany({
          where: { AND: [agendaObjectWhere(req), { ...overlap, estatus: 'ACTIVO' }] },
          // No 750-row UI limit: indicators cover every visible event. Only
          // dates/status/owner are returned; no hidden titles or private counts.
          select: { fecha_inicio: true, fecha_fin: true, estatus: true, user_id: true },
        });
        return res.json({ success: true, eventos: events, meta: { total: events.length, desde: from, hasta: to, timezone: AGENDA_TIME_ZONE } });
      }
      const events = await prisma.eventoAgenda.findMany({
        where: {
          ...overlap,
          ...(status !== 'TODOS' ? { estatus: status as EventoAgendaEstatus } : {}),
          ...(req.query.tipo && req.query.tipo !== 'TODOS' ? { tipo: normalizeAgendaType(req.query.tipo) } : {}),
          ...agendaObjectWhere(req),
          ...(req.query.expediente_id ? { expediente_id: String(req.query.expediente_id) } : {}),
        },
        include: eventInclude,
        orderBy: [{ fecha_inicio: 'asc' }, { created_at: 'asc' }],
        take: 750,
      });
      return res.json({ success: true, eventos: events.map(serializeEvent), meta: { total: events.length, desde: from, hasta: to, timezone: AGENDA_TIME_ZONE } });
    } catch (error: any) {
      const status = error instanceof AgendaError ? error.status : 500;
      return res.status(status).json({ success: false, error: error instanceof AgendaError ? error.message : 'No fue posible cargar la agenda.', code: error.code || 'AGENDA_LIST_FAILED' });
    }
  }

  static async detail(req: Request, res: Response) {
    try {
      const event = await prisma.eventoAgenda.findFirst({
        where: { id: req.params.id, ...agendaObjectWhere(req) },
        include: eventInclude,
      });
      if (!event) throw new AgendaError('Evento no encontrado.', 'AGENDA_EVENT_NOT_FOUND', 404);
      const activity = await prisma.auditLog.findMany({
        where: { entidad: 'EventoAgenda', entidad_id: event.id },
        include: { usuario: { select: { id: true, nombre: true, apellido: true } } },
        orderBy: { created_at: 'desc' },
        take: 20,
      });
      const canEdit = Boolean(req.user && (
        event.created_by_id === req.user.id || event.user_id === req.user.id ||
        (event.visibilidad === 'ORGANIZATION' && canManageAgendaTeam(req.user))
      ));
      return res.json({ success: true, evento: { ...serializeEvent(event), can_edit: canEdit, actividad: activity }, meta: { timezone: AGENDA_TIME_ZONE } });
    } catch (error: any) {
      const status = error instanceof AgendaError ? error.status : 500;
      return res.status(status).json({ success: false, error: error instanceof AgendaError ? error.message : 'No fue posible cargar el evento.', code: error.code || 'AGENDA_DETAIL_FAILED' });
    }
  }

  static async conflicts(req: Request, res: Response) {
    try {
      if (!req.user) throw new AgendaError('Inicia sesión para continuar.', 'AUTH_REQUIRED', 401);
      const responsableId = String(req.query.responsable_id || req.user.id);
      if (!canAssignAgendaResponsibility(req.user, responsableId)) throw new AgendaError('No puedes consultar la disponibilidad de ese responsable.', 'AGENDA_ASSIGNMENT_DENIED', 403);
      await requireActiveUser(responsableId, 'El responsable', req.user.organizationId);
      const range = parseAgendaRange({ fechaInicio: req.query.desde, fechaFin: req.query.hasta });
      const conflicts = await findConflicts({ actor: req.user, responsableId, start: range.start, end: range.end, excludeId: req.query.excluir_id ? String(req.query.excluir_id) : undefined });
      return res.json({ success: true, conflictos: conflicts.visible, meta: { total: conflicts.visible.length + conflicts.hiddenCount, hidden: conflicts.hiddenCount, timezone: AGENDA_TIME_ZONE, blocking: false } });
    } catch (error: any) {
      const status = error instanceof AgendaError ? error.status : 500;
      return res.status(status).json({ success: false, error: error instanceof AgendaError ? error.message : 'No fue posible revisar el horario.', code: error.code || 'AGENDA_CONFLICT_FAILED' });
    }
  }

  static async catalogs(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const expedienteScope = req.user.permissions.includes('expedientes.read') ? expedienteAccessWhere(req.user) : { id: '00000000-0000-0000-0000-000000000000' };
      const canReadComparecientes = req.user.permissions.includes('comparecientes.read');
      const canManageTeam = canManageAgendaTeam(req.user);
      const [usuarios, expedientes, comparecientes] = await Promise.all([
        prisma.user.findMany({
          where: { activo: true, organizationMemberships: { some: activeOrganizationMembershipWhere(req.user.organizationId) } },
          select: { id: true, nombre: true, apellido: true, ...organizationMembershipRoleSelect(req.user.organizationId) },
          orderBy: [{ nombre: 'asc' }, { apellido: 'asc' }],
        }),
        prisma.expediente.findMany({ where: { archived_at: null, ...expedienteScope }, select: { id: true, numero_pravia: true, cliente_alias: true, estatus: true, version: true, fecha_estimada_firma: true, fecha_real_firma: true, abogado_id: true, actos: { where: { estatus: 'ACTIVO', removed_at: null }, select: { tipo_acto: { select: { id: true, nombre: true } } }, orderBy: { created_at: 'asc' } }, notaria: { select: { id: true, numero_notaria: true, nombre: true, ciudad: true, municipio: true, entidad_federativa: true } } }, orderBy: { updated_at: 'desc' }, take: 300 }),
        prisma.compareciente.findMany({
          where: { organization_id: req.user.organizationId, archived_at: null, ...(!canReadComparecientes ? { id: '00000000-0000-0000-0000-000000000000' } : comparecienteObjectWhere(req.user)) },
          select: {
            id: true,
            tipo_persona: true,
            nombre_busqueda: true,
            personaFisica: { select: { nombre_completo_calculado: true } },
            personaMoral: { select: { razon_social: true } },
          },
          orderBy: { updated_at: 'desc' },
          take: 300,
        }),
      ]);
      return res.json({
        success: true,
        catalogos: {
          usuarios: usersWithEffectiveMembershipRoles(usuarios),
          expedientes: expedientes.map((item) => ({ ...item, tipo_acto: item.actos[0]?.tipo_acto || null })),
          comparecientes: comparecientes.map((item) => ({
            id: item.id,
            tipo_persona: item.tipo_persona,
            nombre: item.personaFisica?.nombre_completo_calculado || item.personaMoral?.razon_social || item.nombre_busqueda,
          })),
          tipos: Object.keys(EVENT_COLORS).map((tipo) => ({ tipo, color: EVENT_COLORS[tipo] })),
          timezone: AGENDA_TIME_ZONE,
          permisos: { gestionar_equipo: canManageTeam, escribir: req.user.permissions.includes('agenda.write') },
        },
      });
    } catch {
      return res.status(500).json({ success: false, error: 'No fue posible cargar los catálogos de agenda.', code: 'AGENDA_CATALOGS_FAILED' });
    }
  }

  static async create(req: Request, res: Response) {
    try {
      if (!req.user) throw new AgendaError('Inicia sesión para continuar.', 'AUTH_REQUIRED', 401);
      const organizationId = req.user.organizationId;
      const actorId = await requireActiveUser(actorIdFrom(req), 'El usuario que registra', req.user.organizationId);
      const requestedResponsible = req.body.responsable_id || actorId;
      if (!canAssignAgendaResponsibility(req.user, requestedResponsible)) throw new AgendaError('Solo puedes registrar eventos para ti mismo.', 'AGENDA_ASSIGNMENT_DENIED', 403);
      const responsableId = await requireActiveUser(requestedResponsible, 'El responsable', req.user.organizationId);
      const titulo = String(req.body.titulo || '').trim();
      if (titulo.length < 3 || titulo.length > 180) throw new AgendaError('El título debe tener entre 3 y 180 caracteres.', 'AGENDA_TITLE_INVALID');
      const tipo = normalizeAgendaType(req.body.tipo);
      const range = parseAgendaRange({ fechaInicio: req.body.fecha_inicio, fechaFin: req.body.fecha_fin, todoElDia: req.body.todo_el_dia });
      const reminders = normalizeReminders(req.body.recordatorios);
      const visibilidad = normalizeVisibility(req.body.visibilidad);
      const participantIds = await normalizeParticipants(req.body.participante_ids, organizationId, responsableId, actorId);
      const links = await validateAgendaLinks({ expedienteId: req.body.expediente_id, comparecienteId: req.body.compareciente_id }, req.user);
      if (tipo === 'FIRMA' && !links.expedienteId) throw new AgendaError('Una firma programada debe vincularse con un expediente.', 'AGENDA_SIGNATURE_CASE_REQUIRED');
      const conflicts = await findConflicts({ actor: req.user, responsableId, start: range.start, end: range.end });
      const idempotencyKey = String(req.body.idempotency_key || '').trim() || null;

      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:agenda:${idempotencyKey || `${responsableId}:${titulo}:${range.start.toISOString()}`}`}))`);
        if (idempotencyKey) {
          const existing = await tx.eventoAgenda.findUnique({ where: { idempotency_key: idempotencyKey }, include: eventInclude });
          if (existing) return { event: existing, idempotent: true };
        }
        const event = await tx.eventoAgenda.create({
          data: {
            organization_id: organizationId,
            titulo,
            descripcion: String(req.body.descripcion || '').trim() || null,
            tipo,
            fecha_inicio: range.start,
            fecha_fin: range.end,
            todo_el_dia: range.allDay,
            user_id: responsableId,
            created_by_id: actorId,
            visibilidad,
            participantes: participantIds.length ? { create: participantIds.map((userId) => ({ organization_id: organizationId, user_id: userId })) } : undefined,
            expediente_id: links.expedienteId,
            compareciente_id: links.comparecienteId,
            recordatorios: reminders,
            idempotency_key: idempotencyKey,
          },
          include: eventInclude,
        });
        await tx.auditLog.create({
          data: {
            user_id: actorId,
            accion: 'CREATE_AGENDA_EVENT',
            entidad: 'EventoAgenda',
            entidad_id: event.id,
            valores_nuevos: { titulo, tipo, fecha_inicio: range.start, responsable_id: responsableId, expediente_id: links.expedienteId, visibilidad, participante_ids: participantIds },
            correlation_id: (req as any).correlationId,
          },
        });
        if (links.expedienteId) {
          await tx.expedienteActividad.create({
            data: {
              organization_id: req.user!.organizationId,
              expediente_id: links.expedienteId,
              usuario_id: actorId,
              tipo: 'TAREA',
              titulo: `Agenda: ${titulo}`,
              descripcion: `${tipo} programado para ${range.start.toISOString()}`,
            },
          });
        }
        return { event, idempotent: false };
      });
      return res.status(result.idempotent ? 200 : 201).json({
        success: true,
        evento: serializeEvent(result.event),
        idempotent: result.idempotent,
        conflictos: conflicts.visible,
        warnings: conflicts.visible.length + conflicts.hiddenCount ? [{ code: 'SCHEDULE_CONFLICT', message: 'El responsable tiene otro evento en ese horario.' }] : [],
      });
    } catch (error: any) {
      const status = error instanceof AgendaError ? error.status : 500;
      return res.status(status).json({ success: false, error: error instanceof AgendaError ? error.message : 'No fue posible guardar el evento.', code: error.code || 'AGENDA_CREATE_FAILED' });
    }
  }

  static async update(req: Request, res: Response) {
    try {
      if (!req.user) throw new AgendaError('Inicia sesión para continuar.', 'AUTH_REQUIRED', 401);
      const actorId = await requireActiveUser(actorIdFrom(req), 'El usuario que modifica', req.user.organizationId);
      const current = await prisma.eventoAgenda.findFirst({ where: { id: req.params.id, ...agendaEditableWhere(req.user) } });
      if (!current) throw new AgendaError('Evento no encontrado.', 'AGENDA_EVENT_NOT_FOUND', 404);
      if (current.estatus === 'CANCELADO') throw new AgendaError('Un evento cancelado ya no puede modificarse.', 'AGENDA_EVENT_CANCELLED', 409);
      if (req.body.responsable_id && !canAssignAgendaResponsibility(req.user, req.body.responsable_id)) throw new AgendaError('No puedes reasignar el evento.', 'AGENDA_ASSIGNMENT_DENIED', 403);
      const responsableId = req.body.responsable_id
        ? await requireActiveUser(req.body.responsable_id, 'El responsable', req.user.organizationId)
        : current.user_id;
      const visibilidad = req.body.visibilidad === undefined ? current.visibilidad : normalizeVisibility(req.body.visibilidad);
      const participantIds = req.body.participante_ids === undefined ? null : await normalizeParticipants(req.body.participante_ids, req.user.organizationId, responsableId || actorId, actorId);
      if (!req.user) throw new AgendaError('Inicia sesión para continuar.', 'AUTH_REQUIRED', 401);
      const links = await validateAgendaLinks({
        expedienteId: req.body.expediente_id === undefined ? current.expediente_id : req.body.expediente_id,
        comparecienteId: req.body.compareciente_id === undefined ? current.compareciente_id : req.body.compareciente_id,
      }, req.user);
      const range = parseAgendaRange({
        fechaInicio: req.body.fecha_inicio || current.fecha_inicio,
        fechaFin: req.body.fecha_fin === undefined ? current.fecha_fin : req.body.fecha_fin,
        todoElDia: req.body.todo_el_dia ?? current.todo_el_dia,
      });
      const titulo = req.body.titulo === undefined ? current.titulo : String(req.body.titulo).trim();
      if (titulo.length < 3 || titulo.length > 180) throw new AgendaError('El título debe tener entre 3 y 180 caracteres.', 'AGENDA_TITLE_INVALID');
      const estatus = req.body.estatus ? String(req.body.estatus).toUpperCase() as EventoAgendaEstatus : current.estatus;
      if (!['ACTIVO', 'COMPLETADO'].includes(estatus)) throw new AgendaError('El estado solicitado no es válido.', 'AGENDA_STATUS_INVALID');
      const tipo = req.body.tipo ? normalizeAgendaType(req.body.tipo) : current.tipo;
      if (tipo === 'FIRMA' && !links.expedienteId) throw new AgendaError('Una firma programada debe vincularse con un expediente.', 'AGENDA_SIGNATURE_CASE_REQUIRED');
      const conflicts = await findConflicts({ actor: req.user, responsableId: responsableId || actorId, start: range.start, end: range.end, excludeId: current.id });

      const updated = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:agenda-event:${current.id}`}))`);
        const event = await tx.eventoAgenda.update({
          where: { id: current.id },
          data: {
            titulo,
            descripcion: req.body.descripcion === undefined ? current.descripcion : String(req.body.descripcion || '').trim() || null,
            tipo,
            fecha_inicio: range.start,
            fecha_fin: range.end,
            todo_el_dia: range.allDay,
            user_id: responsableId,
            visibilidad,
            ...(participantIds === null ? {} : { participantes: { deleteMany: {}, create: participantIds.map((userId) => ({ organization_id: req.user!.organizationId, user_id: userId })) } }),
            expediente_id: links.expedienteId,
            compareciente_id: links.comparecienteId,
            ...(req.body.recordatorios === undefined ? {} : { recordatorios: normalizeReminders(req.body.recordatorios) }),
            estatus,
          },
          include: eventInclude,
        });
        await tx.auditLog.create({
          data: {
            user_id: actorId,
            accion: 'UPDATE_AGENDA_EVENT',
            entidad: 'EventoAgenda',
            entidad_id: event.id,
            valores_anteriores: { titulo: current.titulo, tipo: current.tipo, fecha_inicio: current.fecha_inicio, estatus: current.estatus, visibilidad: current.visibilidad },
            valores_nuevos: { titulo: event.titulo, tipo: event.tipo, fecha_inicio: event.fecha_inicio, estatus: event.estatus, visibilidad: event.visibilidad, participante_ids: participantIds },
            correlation_id: (req as any).correlationId,
          },
        });
        return event;
      });
      return res.json({
        success: true,
        evento: serializeEvent(updated),
        conflictos: conflicts.visible,
        warnings: conflicts.visible.length + conflicts.hiddenCount ? [{ code: 'SCHEDULE_CONFLICT', message: 'El responsable tiene otro evento en ese horario.' }] : [],
      });
    } catch (error: any) {
      const status = error instanceof AgendaError ? error.status : 500;
      return res.status(status).json({ success: false, error: error instanceof AgendaError ? error.message : 'No fue posible actualizar el evento.', code: error.code || 'AGENDA_UPDATE_FAILED' });
    }
  }

  static async cancel(req: Request, res: Response) {
    try {
      if (!req.user) throw new AgendaError('Inicia sesión para continuar.', 'AUTH_REQUIRED', 401);
      const actorId = await requireActiveUser(actorIdFrom(req), 'El usuario que cancela', req.user.organizationId);
      const reason = String(req.body.motivo_cancelacion || '').trim();
      if (reason.length < 5) throw new AgendaError('El motivo de cancelación debe tener al menos 5 caracteres.', 'AGENDA_CANCEL_REASON_REQUIRED');
      const event = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:agenda-event:${req.params.id}`}))`);
        const current = await tx.eventoAgenda.findFirst({ where: { id: req.params.id, ...agendaEditableWhere(req.user!) } });
        if (!current) throw new AgendaError('Evento no encontrado.', 'AGENDA_EVENT_NOT_FOUND', 404);
        if (current.estatus === 'CANCELADO') return current;
        const cancelled = await tx.eventoAgenda.update({
          where: { id: current.id },
          data: { estatus: 'CANCELADO', cancelado_at: new Date(), cancelado_por_id: actorId, motivo_cancelacion: reason },
        });
        await tx.auditLog.create({
          data: {
            user_id: actorId,
            accion: 'CANCEL_AGENDA_EVENT',
            entidad: 'EventoAgenda',
            entidad_id: current.id,
            valores_anteriores: { estatus: current.estatus },
            valores_nuevos: { estatus: 'CANCELADO', motivo: reason },
            correlation_id: (req as any).correlationId,
          },
        });
        if (current.expediente_id) {
          await tx.expedienteActividad.create({
            data: { organization_id: req.user!.organizationId, expediente_id: current.expediente_id, usuario_id: actorId, tipo: 'TAREA', titulo: `Evento cancelado: ${current.titulo}`, descripcion: reason },
          });
        }
        return cancelled;
      });
      return res.json({ success: true, evento: serializeEvent(event) });
    } catch (error: any) {
      const status = error instanceof AgendaError ? error.status : 500;
      return res.status(status).json({ success: false, error: error instanceof AgendaError ? error.message : 'No fue posible cancelar el evento.', code: error.code || 'AGENDA_CANCEL_FAILED' });
    }
  }
}
