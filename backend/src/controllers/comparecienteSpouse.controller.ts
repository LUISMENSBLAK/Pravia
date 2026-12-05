import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../config/prisma';
import { comparecienteObjectWhere } from '../services/objectAccess.service';

type Actor = NonNullable<Request['user']>;
type Db = Pick<Prisma.TransactionClient, 'compareciente' | 'relacionConyugal' | 'comparecienteIdentificacion'>;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
class SpouseError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const partyFilter = (actor: Actor): Prisma.ComparecienteWhereInput => ({
  ...comparecienteObjectWhere(actor), organization_id: actor.organizationId,
  tipo_persona: 'FISICA', archived_at: null, estatus: 'ACTIVO',
  personaFisica: { is: { organization_id: actor.organizationId, archived_at: null } },
});

async function findParty(db: Db, actor: Actor, id: string) {
  if (!uuid.test(id)) throw new SpouseError(400, 'Selecciona un compareciente válido.');
  const party = await db.compareciente.findFirst({
    where: { ...partyFilter(actor), id },
    select: { id: true, personaFisica: { select: { id: true } } },
  });
  if (!party?.personaFisica) throw new SpouseError(404, 'La ficha de persona física no está disponible.');
  return { id: party.id, physicalId: party.personaFisica.id };
}

const activeRelations = (actor: Actor, ids: string[]): Prisma.RelacionConyugalWhereInput => ({
  organization_id: actor.organizationId, vigente: true, archived_at: null,
  OR: [{ persona_1_id: { in: ids } }, { persona_2_id: { in: ids } }],
});

export async function readRelationship(db: Db, actor: Actor, physicalId: string) {
  const links = await db.relacionConyugal.findMany({ where: activeRelations(actor, [physicalId]), take: 2 });
  if (links.length > 1) return { state: 'REQUIERE_REVISION', spouse: null, relation_id: null };
  const link = links[0];
  if (!link) return { state: 'SIN_VINCULO', spouse: null, relation_id: null };
  const otherId = link.persona_1_id === physicalId ? link.persona_2_id : link.persona_1_id;
  const mayReadIdentity = actor.permissions.includes('documentos.read');
  const spouse = await db.compareciente.findFirst({
    where: { ...partyFilter(actor), personaFisica: { is: { id: otherId, organization_id: actor.organizationId, archived_at: null } } },
    select: { id: true, nombre_busqueda: true },
  });
  if (!spouse || otherId === physicalId) return { state: 'REQUIERE_REVISION', spouse: null, relation_id: null };
  const identification = mayReadIdentity ? await db.comparecienteIdentificacion.findFirst({
    where: { compareciente_id: spouse.id, organization_id: actor.organizationId, archived_at: null, estatus: { in: ['VIGENTE', 'POR_VENCER', 'VENCIDO'] } },
    orderBy: [{ principal: { sort: 'desc', nulls: 'last' } }, { updated_at: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
    select: { tipo_identificacion: true, numero: true, fecha_vencimiento: true, estatus: true },
  }) : null;
  return {
    state: 'VINCULADO', relation_id: link.id,
    spouse: { id: spouse.id, nombre: spouse.nombre_busqueda, identificacion: identification, can_read_identity: mayReadIdentity },
  };
}

function sendError(res: Response, cause: unknown) {
  return res.status(cause instanceof SpouseError ? cause.status : 500).json({
    success: false,
    error: cause instanceof SpouseError ? cause.message : 'No pudimos consultar o guardar el vínculo de cónyuge. Reintenta.',
  });
}

export class ComparecienteSpouseController {
  static async get(req: Request, res: Response) {
    try {
      const actor = req.user!;
      const party = await findParty(prisma, actor, req.params.id);
      return res.json({ success: true, data: await readRelationship(prisma, actor, party.physicalId) });
    } catch (cause) { return sendError(res, cause); }
  }

  static async update(req: Request, res: Response) {
    try {
      const actor = req.user!;
      const { operation, compareciente_id, relation_id } = req.body || {};
      if (operation === 'LINK' && (typeof compareciente_id !== 'string' || compareciente_id.toLowerCase() === req.params.id.toLowerCase())) {
        throw new SpouseError(400, 'Selecciona otra persona física como cónyuge.');
      }
      if (operation !== 'LINK' && (operation !== 'UNLINK' || typeof relation_id !== 'string' || !uuid.test(relation_id))) {
        throw new SpouseError(400, 'Selecciona una operación válida sobre el vínculo.');
      }
      const data = await prisma.$transaction(async tx => {
        // A link may be entered from either ficha. Serialize both directions,
        // including different proposals that share only one of their subjects.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`compareciente-spouse:${actor.organizationId}`}))`;
        const party = await findParty(tx, actor, req.params.id);
        if (operation === 'LINK') {
          const spouse = await findParty(tx, actor, compareciente_id);
          if (party.physicalId === spouse.physicalId) throw new SpouseError(400, 'Selecciona otra persona física como cónyuge.');
          const ids = [party.physicalId, spouse.physicalId].sort();
          const existing = await tx.relacionConyugal.findMany({ where: activeRelations(actor, ids), take: 2 });
          if (existing.length === 1 && ids.includes(existing[0].persona_1_id) && ids.includes(existing[0].persona_2_id) && existing[0].persona_1_id !== existing[0].persona_2_id) {
            return readRelationship(tx, actor, party.physicalId);
          }
          if (existing.length) throw new SpouseError(409, 'Ya hay un vínculo vigente. Revisa las fichas antes de hacer cambios.');
          const link = await tx.relacionConyugal.create({ data: {
            organization_id: actor.organizationId, persona_1_id: ids[0], persona_2_id: ids[1], vigente: true,
            // The profile records the regime separately. Never default it from a link.
            regimen_matrimonial: null,
          } });
          await tx.auditLog.create({ data: {
            organization_id: actor.organizationId, user_id: actor.id, session_id: actor.sessionId,
            accion: 'LINK_SPOUSE', entidad: 'RelacionConyugal', entidad_id: link.id, valores_nuevos: { compareciente_ids: [party.id, spouse.id] },
          } });
        } else {
          const updated = await tx.relacionConyugal.updateMany({
            where: { id: relation_id, ...activeRelations(actor, [party.physicalId]) },
            data: { vigente: false, archived_at: new Date() },
          });
          if (updated.count !== 1) throw new SpouseError(409, 'El vínculo cambió. Vuelve a abrir la ficha antes de continuar.');
          await tx.auditLog.create({ data: {
            organization_id: actor.organizationId, user_id: actor.id, session_id: actor.sessionId,
            accion: 'UNLINK_SPOUSE', entidad: 'RelacionConyugal', entidad_id: relation_id, valores_nuevos: { vigente: false },
          } });
        }
        return readRelationship(tx, actor, party.physicalId);
      });
      return res.json({ success: true, data });
    } catch (cause) { return sendError(res, cause); }
  }
}
