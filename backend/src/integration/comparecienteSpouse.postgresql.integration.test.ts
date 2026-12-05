import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { Request, Response } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runWithActorContext } from '../auth/actorContext';
import prisma from '../config/prisma';
import { ComparecienteSpouseController } from '../controllers/comparecienteSpouse.controller';
import { ComparecienteAltaSessionService } from '../services/comparecienteAltaSession.service';
import { ComparecienteService } from '../services/compareciente.service';
import {generatePartyForm} from '../services/partyForm.service';
import PizZip from 'pizzip';
import {BeneficialControllerService} from '../services/beneficialController.service';
import {independentPartyEvidence} from '../services/partyDocumentIndependence';

const enabled = process.env.PRAVIA_SPOUSE_QA === '1';
const isolatedUrl = 'postgresql://spouse_qa@127.0.0.1:55642/pravia_spouse_qa?schema=pravia_os';
if (enabled && process.env.DATABASE_URL !== isolatedUrl) throw new Error('Spouse QA requires the dedicated localhost test database.');
const db = new PrismaClient({ datasourceUrl: isolatedUrl });
type Actor = NonNullable<Request['user']>;
const makeActor = (): Actor => ({
  id: randomUUID(), nombre: 'Fixture', apellido: 'Sintética', email: `${randomUUID()}@example.test`, rol: 'ADMINISTRACION',
  organizationId: randomUUID(), membershipId: randomUUID(), sessionId: randomUUID(), scope: 'GLOBAL', requiresPasswordChange: false,
  permissions: ['comparecientes.read', 'comparecientes.write', 'documentos.read'],
});
const owner = makeActor();
const otherTenant = makeActor();
async function call(actor: Actor, id: string, body?: unknown) {
  const req = { user: actor, params: { id }, body } as Request;
  const response = { statusCode: 200, payload: undefined as any };
  const res = {
    status(code: number) { response.statusCode = code; return this; },
    json(payload: unknown) { response.payload = payload; return this; },
  } as unknown as Response;
  await runWithActorContext({ userId: actor.id, organizationId: actor.organizationId, sessionId: actor.sessionId, membershipId: actor.membershipId, scope: actor.scope, role: actor.rol, permissions: actor.permissions },
    () => body ? ComparecienteSpouseController.update(req, res) : ComparecienteSpouseController.get(req, res));
  return response;
}
const createParty = (actor: Actor, nombre: string) => db.compareciente.create({
  data: { organization_id: actor.organizationId, creado_por_id: actor.id, nombre_busqueda: nombre, personaFisica: { create: { organization_id: actor.organizationId, nombre, nombre_completo_calculado: nombre } } },
});

describe.runIf(enabled)('Ficha de comparecientes con PostgreSQL aislado', () => {
  beforeAll(async () => {
    const [where] = await db.$queryRaw<{ database: string; schema: string }[]>`SELECT current_database() AS database, current_schema() AS schema`;
    expect(where).toEqual({ database: 'pravia_spouse_qa', schema: 'pravia_os' });
    for (const actor of [owner, otherTenant]) {
      await db.organization.create({ data: { id: actor.organizationId, name: `Organización QA ${actor.organizationId}` } });
      await db.user.create({ data: { id: actor.id, nombre: actor.nombre, apellido: actor.apellido, rol: actor.rol, email: actor.email, password_hash: 'not-a-login', activo: true } });
      await db.organizationMembership.create({ data: { id: actor.membershipId, user_id: actor.id, organization_id: actor.organizationId, rol: actor.rol } });
    }
  });
  afterAll(async () => { await Promise.all([db.$disconnect(), prisma.$disconnect()]); });

  it('genera generales desde fichas sin expediente, con la identidad correcta y sin acceso entre notarías',async()=>{
    const pf=await createParty(owner,'TITULAR SINTÉTICA'), spouse=await createParty(owner,'CÓNYUGE SINTÉTICO');
    const pm=await db.compareciente.create({data:{organization_id:owner.organizationId,creado_por_id:owner.id,nombre_busqueda:'SOCIEDAD QA',tipo_persona:'MORAL',personaMoral:{create:{organization_id:owner.organizationId,razon_social:'SOCIEDAD QA'}}},include:{personaMoral:true}});
    await call(owner,pf.id,{operation:'LINK',compareciente_id:spouse.id});
    const render=(actor:Actor,id:string,kind:string)=>runWithActorContext({userId:actor.id,organizationId:actor.organizationId,sessionId:actor.sessionId,membershipId:actor.membershipId,scope:actor.scope,role:actor.rol,permissions:actor.permissions},()=>generatePartyForm(actor,id,kind));
    const xml=(buf:Buffer)=>new PizZip(buf).file('word/document.xml')!.asText();
    const generated=await render(owner,pf.id,'PF');
    const individual=xml(generated);expect(individual).toContain('TITULAR SINTÉTICA');expect(individual).toContain('CÓNYUGE SINTÉTICO');
    const renamed={buffer:generated,nombreOriginal:'renombrado.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
    expect((await independentPartyEvidence(db,owner.organizationId,[renamed])).accepted).toEqual([]);
    expect(xml(await render(owner,pf.id,'VISITANTE'))).toContain('TITULAR SINTÉTICA');
    const holder=await db.personaFisica.findUniqueOrThrow({where:{compareciente_id:pf.id}});
    for(const [role,dateEnd] of [['CARGO VIGENTE QA',null],['CARGO TERMINADO QA',new Date('2010-01-01')]] as const){
      await db.personaMoralRepresentante.create({data:{organization_id:owner.organizationId,persona_moral_id:pm.personaMoral!.id,
        representante_persona_fisica_id:holder.id,cargo_descripcion:role,fecha_fin:dateEnd,creado_por_id:owner.id}});
    }
    const company=xml(await render(owner,pm.id,'PM'));expect(company).toContain('SOCIEDAD QA');expect(company).toContain('CARGO VIGENTE QA');expect(company).not.toContain('CARGO TERMINADO QA');
    await expect(render(owner,pm.id,'PF')).rejects.toMatchObject({status:422});
    await expect(render(otherTenant,pf.id,'PF')).rejects.toMatchObject({status:404});
    await expect(render(owner,pm.id,'CADENA')).rejects.toMatchObject({status:403});
    const root=randomUUID(),member=randomUUID(),org=owner.organizationId;
    await db.comparecienteIdentificacion.create({data:{organization_id:org,compareciente_id:spouse.id,creado_por_id:owner.id,tipo_identificacion:'PASAPORTE',numero:'SOLO-QA'}});
    const s=await db.personaMoralOwnershipStructure.create({data:{organization_id:org,persona_moral_id:pm.personaMoral!.id,root_node_id:root,fingerprint:'0'.repeat(64),incomplete_markers:[],created_by_id:owner.id,updated_by_id:owner.id}});
    for(const [k,id,kind] of [[root,pm.id,'PM'],[member,pf.id,'PF']] as const) await db.personaMoralOwnershipNode.create({data:{id:k,structure_id:s.id,organization_id:org,party_kind:kind,linked_compareciente_id:id,identity_mode:'LINKED',metadata:kind==='PF'?{administration_role:'Comisaria'}:{}}});
    await db.personaMoralOwnershipEdge.create({data:{organization_id:org,structure_id:s.id,owner_node_id:member,owned_node_id:root,percentage:'100'}});
    const reviewer:Actor={...owner,permissions:[...owner.permissions,'compliance.read']};
    const chain=xml(await render(reviewer,pm.id,'CADENA'));
    for(const v of ['TITULAR SINTÉTICA','100%','CÓNYUGE SINTÉTICO','SOLO-QA'])expect(chain).toContain(v);
    expect(await new BeneficialControllerService(db).companies(reviewer,pf.id)).toEqual([{id:pm.id,nombre:'SOCIEDAD QA',cargo:'Accionista y Comisaria',participacion:'100'}]);
  });

  it('conserva un solo vínculo bidireccional, limita identificación y archiva con auditoría', async () => {
    const [left, right, third, outsider] = await Promise.all([
      createParty(owner, 'Persona QA 1'), createParty(owner, 'Persona QA 2'), createParty(owner, 'Persona QA 3'), createParty(otherTenant, 'Persona QA externa'),
    ]);
    await db.comparecienteIdentificacion.create({ data: { compareciente_id: right.id, organization_id: owner.organizationId, creado_por_id: owner.id, tipo_identificacion: 'INE', numero: 'QA-NO-REAL' } });
    expect((await call(owner, left.id, { operation: 'LINK', compareciente_id: outsider.id })).statusCode).toBe(404);
    expect((await call(owner, left.id, { operation: 'LINK', compareciente_id: left.id })).statusCode).toBe(400);
    const [forward, reverse] = await Promise.all([
      call(owner, left.id, { operation: 'LINK', compareciente_id: right.id }),
      call(owner, right.id, { operation: 'LINK', compareciente_id: left.id }),
    ]);
    expect(forward.statusCode).toBe(200);
    expect(reverse.statusCode).toBe(200);
    const relationId = forward.payload.data.relation_id;
    expect(forward.payload.data.spouse).toMatchObject({ id: right.id, identificacion: { numero: 'QA-NO-REAL' } });
    expect(reverse.payload.data).toMatchObject({ relation_id: relationId, spouse: { id: left.id } });
    expect(await db.relacionConyugal.findUniqueOrThrow({ where: { id: relationId } })).toMatchObject({ regimen_matrimonial: null });
    expect((await call(owner, third.id, { operation: 'LINK', compareciente_id: right.id })).statusCode).toBe(409);
    const reader = { ...owner, permissions: ['comparecientes.read'] as Actor['permissions'] };
    expect((await call(reader, left.id)).payload.data.spouse).toMatchObject({ can_read_identity: false, identificacion: null });
    expect((await call(otherTenant, left.id)).statusCode).toBe(404);
    expect((await call(owner, third.id, { operation: 'UNLINK', relation_id: relationId })).statusCode).toBe(409);
    const removed = await call(owner, right.id, { operation: 'UNLINK', relation_id: relationId });
    expect(removed.payload.data.state).toBe('SIN_VINCULO');
    expect((await call(owner, left.id)).payload.data.state).toBe('SIN_VINCULO');
    expect(await db.relacionConyugal.findUniqueOrThrow({ where: { id: relationId } })).toMatchObject({ vigente: false, archived_at: expect.any(Date) });
    expect(await db.auditLog.findMany({ where: { organization_id: owner.organizationId, entidad_id: relationId }, select: { accion: true }, orderBy: { created_at: 'asc' } })).toEqual([{ accion: 'LINK_SPOUSE' }, { accion: 'UNLINK_SPOUSE' }]);
    expect(await db.comparecienteIdentificacion.count({ where: { compareciente_id: right.id } })).toBe(1);
  });

  it('conserva las direcciones fiscal y social separadas en el alta, edición y recarga', async () => {
    const as = <T>(actor: Actor, task: () => T) => runWithActorContext({ userId: actor.id, organizationId: actor.organizationId,
      sessionId: actor.sessionId, membershipId: actor.membershipId, scope: actor.scope, role: actor.rol, permissions: actor.permissions }, task);
    const created = await as(owner, async () => {
      const session = await ComparecienteAltaSessionService.iniciarOSentarseSesion({ usuario_id: owner.id, tipo_persona: 'MORAL', idempotency_key: randomUUID() });
      return ComparecienteAltaSessionService.confirmarAltaDefinitiva({ sessionId: session.id, usuarioId: owner.id, documentosIntegrarIds: [], datosFormulario: {
        tipo_persona: 'MORAL', razon_social: 'SOCIEDAD SINTÉTICA QA', nombre_comercial: 'Histórico QA',
        dom_social_calle: 'SOCIAL QA', dom_social_codigo_postal: '63001', dom_fiscal_calle: 'FISCAL QA', dom_fiscal_cp: '63002',
      } });
    });
    const id = created.compareciente.id;
    const read = () => db.compareciente.findUniqueOrThrow({ where: { id }, include: { personaMoral: true, domicilios: true } });
    const original = await read();
    expect(original.domicilios).toHaveLength(2);
    expect(original.domicilios).toEqual(expect.arrayContaining([
      expect.objectContaining({ tipo: 'SOCIAL', calle: 'SOCIAL QA', codigo_postal: '63001' }),
      expect.objectContaining({ tipo: 'FISCAL', calle: 'FISCAL QA', codigo_postal: '63002' }),
    ]));
    const service = new ComparecienteService(prisma);
    const edit = { expectedVersion: original.version, domicilio_social: { calle: 'NUEVA QA', codigo_postal: '63003' } };
    await expect(as(otherTenant, () => service.actualizarMaster(id, edit, otherTenant.id))).rejects.toThrow('Compareciente no encontrado');
    await as(owner, () => service.actualizarMaster(id, edit, owner.id));
    const current = await read();
    expect(current.domicilios).toHaveLength(2);
    expect(current.domicilios.find(row => row.tipo === 'FISCAL')).toEqual(original.domicilios.find(row => row.tipo === 'FISCAL'));
    expect(current.domicilios.find(row => row.tipo === 'SOCIAL')).toMatchObject({ calle: 'NUEVA QA', codigo_postal: '63003' });
    expect(current.personaMoral?.nombre_comercial).toBe(original.personaMoral?.nombre_comercial);
  });
});
