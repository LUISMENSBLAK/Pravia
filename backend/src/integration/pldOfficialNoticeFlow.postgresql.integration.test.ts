import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import type { Request } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runWithActorContext } from '../auth/actorContext';
import { PLD_FEP_ADDITIONAL, PLD_FEP_CONSTITUCION, PLD_FEP_MODIFICACION_PATRIMONIAL, PLD_FEP_PODER, validatePldFepXml } from '../domain/pldFepPoder';
import { ComplianceH6Service } from '../services/complianceH6.service';

const url = 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os';
const enabled = process.env.PRAVIA_PLD_FLOW_QA === '1';
const browser = enabled && process.env.PRAVIA_PLD_BROWSER_QA === '1';
const browserCases: Array<{ expedienteId: string; obligationId: string; layout: string }> = [];
const browserPassword = browser ? `QA!${randomBytes(24).toString('hex')}` : null;
let browserEmail = '';
if (enabled && (process.env.DATABASE_URL !== url || process.env.DIRECT_URL !== url || process.env.LOCAL_DATABASE_URL !== url ||
  process.env.PRAVIA_DATABASE_MODE !== 'local' || process.env.STORAGE_MODE !== 'local' || process.env.AI_EXTERNAL_ENABLED !== 'false')) {
  throw new Error('PLD QA requires isolated PostgreSQL, local Storage and no external AI.');
}
const db = enabled ? new PrismaClient({ datasourceUrl: url }) : null;
type Actor = NonNullable<Request['user']>;
const orgs: Actor[] = [];
const operationDate = '2026-11-15';
const catalogs = { tipo_alerta: ['100', '9999'], clave_otra_alerta: '9999', pais_nacionalidad: ['MX'], actividad_economica: ['1111100'], giro_mercantil: ['5313110'],
  tipo_fusion: ['1'], tipo_operacion_acciones: ['1'], forma_pago_acciones: ['1'], instrumento_monetario: ['1'], moneda: ['1'],
  tipo_movimiento: ['1'], tipo_fideicomiso: ['1'], tipo_movimiento_participante: ['1'], tipo_cesion: ['1'], tipo_otorgamiento: ['1'], tipo_bien: ['1'],
  tipo_poder: ['1'], tipo_persona_moral: ['2'], entidad_federativa: ['18'], motivo_constitucion: ['3'], cargo_accionista: ['5'],
  motivo_modificacion: ['3'], tipo_modificacion_capital: ['1', '3'] };
const person = { tipo_persona: 'FISICA', nombre: 'PERSONA QA', apellido_paterno: 'PRUEBA', apellido_materno: 'SINTETICA',
  fecha_nacimiento: '1980-10-10', pais_nacionalidad: 'MX', actividad_economica: '1111100' };
const corp = { tipo_persona: 'MORAL', denominacion_razon: 'SOCIEDAD QA', fecha_constitucion: '2000-03-05', rfc: 'QAZ000305QA1',
  pais_nacionalidad: 'MX', giro_mercantil: '5313110', capital_social_fijo: '50.00', folio_mercantil: 'QA-01' };
const richCorp = { ...corp, cotiza_en_bolsa: false, numero_total_acciones: '2.00', accionistas: [{ ...person, numero_acciones: '2.00', cargo_accionista: '5' }] };
const money = { moneda: '1', monto_operacion: '50.00' };
const values = {
  mes_reportado: '202611', clave_sujeto_obligado: 'QAXA851212QL1', referencia_aviso: 'QA01', prioridad: '1', tipo_alerta: '100',
  fecha_operacion: operationDate, solicitantes: [person],
};
type Source = { channel: string; layout: string; version: string; documentSha: string; instructivoSha?: string; sampleSha?: string; templateSha?: string };
const cases: Array<{ source: Source; params: Record<string, unknown> }> = [
  { source: PLD_FEP_PODER, params: { poderdantes: [corp], apoderados: [{ ...person, tipo_poder: '1' }] } },
  { source: PLD_FEP_CONSTITUCION, params: { constitucion: { ...richCorp, tipo_persona_moral: '2', entidad_federativa: '18', consejo_vigilancia: 'NO', motivo_constitucion: '3', capital_social: { capital_fijo: '100.00', capital_variable: '0.00' } } } },
  { source: PLD_FEP_MODIFICACION_PATRIMONIAL, params: { modificacion_patrimonial: { persona_moral_modifica: { ...richCorp, motivo_modificacion: '3' }, datos_modificacion: {
    tipo_modificacion_capital_fijo: '1', inicial_capital_fijo: '50.00', final_capital_fijo: '100.00', tipo_modificacion_capital_variable: '3', inicial_capital_variable: '0.00', final_capital_variable: '0.00', cotiza_en_bolsa: false, accionistas: richCorp.accionistas } } } },
];
const additional = {
  FUSION: { fusion: { tipo_fusion: '1', fusionadas: [corp], fusionante_determinadas: 'SI', fusionante: richCorp } },
  ESCISION: { escision: { escindente: { ...richCorp, escindente_subsiste: 'SI' }, escindidas_determinadas: 'SI', escindidas: [richCorp] } },
  COMPRAVENTA_ACCIONES: { compra_venta_acciones: { tipo_operacion: '1', emisoras: [{ ...corp, valor_nominal: '25.00', numero_acciones: '2.00', vendedores: [{ ...person, numero_acciones_vendidas: '2.00' }], compradores: [{ ...corp, numero_acciones_compradas: '2.00' }] }],
    liquidaciones: [{ ...money, fecha_pago: operationDate, forma_pago: '1', instrumento_monetario: '1' }] } },
  FIDEICOMISO: { constitucion_modificacion_fideicomiso: { tipo_movimiento: '1', tipo_fideicomiso: '1', identificador_fideicomiso: 'QA-1', denominacion_razon: 'FIDUCIARIA QA', monto_patrimonio: '50.00',
    fideicomitentes: [{ ...person, tipo_movimiento_fideicomitente: '1', patrimonios: [{ tipo: 'MONETARIO', ...money }] }], beneficiarios: [{ datos_fideicomisarios_determinados: 'SI', personas: [{ ...person, tipo_movimiento_fideicomisario: '1' }] }], comite: { comite_tecnico: 'SI', modificacion_comite_tecnico: 'NO' } } },
  CESION_DERECHOS: { cesion_derechos_fideicomitente_fideicomisario: { tipo_cesion: '1', identificador_fideicomiso: 'QA-1', denominacion_razon: 'FIDUCIARIA QA', cedente: person, cesionario: corp, monto_cesion: '50.00' } },
  MUTUO_CREDITO: { contrato_mutuo_credito: { tipo_otorgamiento: '1', acreedores: [corp], deudores: [person], liquidaciones: [money] } },
  AVALUO: { avaluo: { calidad_fedatario: 'CORREDOR_PUBLICO', tipo_bien: '1', valor_avaluo: '50.00', propietario_solicita: 'SI' } },
};
for (const source of PLD_FEP_ADDITIONAL) cases.push({ source, params: additional[source.family] });

const actAs = <T>(actor: Actor, work: () => T) => runWithActorContext({ userId: actor.id, organizationId: actor.organizationId,
  membershipId: actor.membershipId, sessionId: actor.sessionId, role: 'DIRECCION', permissions: actor.permissions, scope: 'GLOBAL' }, work);

describe.runIf(enabled)('Diez modalidades PLD sin presentación: ficha H6, PostgreSQL, Storage y XSD', () => {
  beforeAll(async () => {
    if (browser && !process.env.LOCAL_STORAGE_PATH) throw new Error('PLD browser QA needs an isolated local storage directory.');
    for (let i = 0; i < 2; i++) {
      const org = await db!.organization.create({ data: { name: `SINTÉTICO QA PLD ${randomUUID()}` } });
      const email = `qa-pld-${randomUUID()}@pravia.test`;
      const passwordHash = i === 0 && browserPassword ? await bcrypt.hash(browserPassword, 10) : 'LOCAL_QA_NO_LOGIN';
      const user = await db!.user.create({ data: { email, password_hash: passwordHash, nombre: 'QA', apellido: 'PLD', rol: 'DIRECCION', activo: true, requires_password_change: false } });
      if (i === 0 && browser) browserEmail = email;
      const membership = await db!.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
      const permissions = ['expedientes.read', 'compliance.review', 'documentos.read', 'documentos.write'];
      orgs.push({ id: user.id, organizationId: org.id, membershipId: membership.id, sessionId: randomUUID(), rol: 'DIRECCION', permissions, scope: 'GLOBAL' } as Actor);
      await db!.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
      await db!.tenantStorageUsage.create({ data: { organization_id: org.id } });
    }
  });
  afterAll(async () => {
    try {
      if (browser && browserCases.length === cases.length) {
        await writeFile(join(process.env.LOCAL_STORAGE_PATH!, 'h6-browser.json'), JSON.stringify({ email: browserEmail, password: browserPassword, cases: browserCases }), { flag: 'wx', mode: 0o600 });
      }
    } finally { await db?.$disconnect(); }
  });
  it.each(cases)(browser ? 'prepara la ficha para Chrome: $source.layout' : 'certifica el flujo de servicio $source.layout', async ({ source, params }) => {
    const [actor, outsider] = orgs;
    const tag = randomUUID().slice(0, 8);
    const expediente = await db!.expediente.create({ data: { organization_id: actor.organizationId, numero_pravia: `EXP-PLD-${tag}`, numero_escritura: 'QA0001', creador_id: actor.id, abogado_id: actor.id } });
    const review = await db!.complianceReview.create({ data: { organization_id: actor.organizationId, expediente_id: expediente.id, tipo: 'QA_SINTETICO', rule_version_snapshot: 'QA', cuestionario_json: {}, rule_snapshot: {}, master_snapshot: {}, creado_por_id: actor.id } });
    const stable = `${source.layout}:QA:${tag}`;
    const fixture = await db!.complianceObligation.create({ data: { organization_id: actor.organizationId, expediente_id: expediente.id, review_id: review.id,
      type: 'PLD_QA_NOT_FOR_SUBMISSION', channel: source.channel, channel_code: source.channel, legal_obligation_key: stable, obligation_type_code: 'XML',
      canonical_scope_kind: 'EXPEDIENTE', canonical_scope_key: expediente.id, stable_identity_hash: createHash('sha256').update(stable).digest('hex'),
      rule_version: 'QA', rule_status: 'ACTIVE', legal_basis: 'QA sintético, no genera obligación real', origin_date: new Date(`${operationDate}T12:00:00Z`), checklist: {}, snapshot: {} } });
    const h6 = ComplianceH6Service;
    await expect(actAs(actor, () => h6.ensureFicheDraft(actor, fixture.id))).rejects.toMatchObject({ code: 'H6_OFFICIAL_NOT_CONFIGURED' });
    const def = await actAs(actor, () => h6.createOfficialDefinition(actor, { stable_definition_key: stable, institution_code: 'SAT', channel_code: source.channel, product_family: 'PLD_FEP_QA', product_type: 'XML' }));
    const data = { ...values, ...params };
    const fields = Object.entries(data).map(([key, val]) => ({ key, authority: 'NOTICE_LOCAL_FIELD', type: Array.isArray(val) ? 'array' : typeof val === 'object' ? 'object' : 'string', required: true }));
    const revision = await actAs(actor, () => h6.createOfficialRevision(actor, def.id, { layout_key: source.layout, adapter_version: source.version,
      effective_date_basis: 'LEGAL_DATE', effective_from: '2013-09-01T00:00:00Z', effective_to: '2027-06-01T00:00:00Z', catalogs,
      schema: { fields: [...fields, { key: 'instrumento_publico', authority: 'MASTER_SOURCE', path: 'expediente.numero_escritura', required: true }] },
      provenance: { document_sha256: source.documentSha, instructivo_sha256: source.instructivoSha, sample_sha256: source.sampleSha, template_sha256: source.templateSha } }));
    await actAs(actor, () => h6.verifyOfficialRevision(actor, def.id, revision.id));
    await actAs(actor, () => h6.activateOfficialRevision(actor, def.id, revision.id));
    const draft = await actAs(actor, () => h6.ensureFicheDraft(actor, fixture.id));
    await expect(actAs(actor, () => h6.finalizeFiche(actor, fixture.id, draft.id, { expected_version: draft.version }))).rejects.toMatchObject({ code: 'H6_FICHE_INCOMPLETE' });
    await expect(actAs(actor, () => h6.saveFicheDraft(actor, fixture.id, draft.id, { expected_version: draft.version, local_values: { ...data, instrumento_publico: 'ALTERADO' } }))).rejects.toMatchObject({ code: 'H6_FICHE_FIELD_NOT_ALLOWED' });
    const invalid = await actAs(actor, () => h6.saveFicheDraft(actor, fixture.id, draft.id, { expected_version: draft.version, local_values: { ...data, tipo_alerta: '0000' } }));
    await expect(actAs(actor, () => h6.finalizeFiche(actor, fixture.id, draft.id, { expected_version: invalid!.version }))).rejects.toMatchObject({ code: 'H6_PLD_FIELD_INVALID' });
    await expect(actAs(actor, () => h6.saveFicheDraft(actor, fixture.id, draft.id, { expected_version: draft.version, local_values: data }))).rejects.toMatchObject({ code: 'H6_FICHE_VERSION_CONFLICT' });
    const saved = await actAs(actor, () => h6.saveFicheDraft(actor, fixture.id, draft.id, { expected_version: invalid!.version, local_values: data }));
    if (browser) {
      expect(saved).toMatchObject({ status: 'DRAFT' });
      browserCases.push({ expedienteId: expediente.id, obligationId: fixture.id, layout: source.layout });
      return;
    }
    const valid = await actAs(actor, () => h6.finalizeFiche(actor, fixture.id, draft.id, { expected_version: saved!.version }));
    const generate = (key: string) => actAs(actor, () => h6.generateOfficialProduct(actor, fixture.id, { fiche_revision_id: valid.id, idempotency_key: key }));
    const requestId = randomUUID();
    const product = await generate(requestId);
    expect((await generate(requestId)).id).toBe(product.id);
    expect((await generate(randomUUID())).id).toBe(product.id);
    const get = () => actAs(actor, () => h6.readOfficialProduct(actor, fixture.id, product.id));
    const file = await get();
    expect(createHash('sha256').update(file.bytes).digest('hex')).toBe(product.checksum);
    expect(file.bytes.toString()).toContain('<instrumento_publico>QA0001</instrumento_publico>');
    await expect(validatePldFepXml(file.bytes)).resolves.toBeUndefined();
    const reloaded = await actAs(actor, () => h6.readWorkspace(actor, expediente.id));
    expect(reloaded.obligations[0]).toMatchObject({ avi_state: 'LISTO_PARA_PRESENTAR', presentations: [], officialProducts: [{ id: product.id, requires_presentation_evidence: true }] });
    expect((await get()).bytes).toEqual(file.bytes);
    await expect(actAs(outsider, () => h6.readOfficialProduct(outsider, fixture.id, product.id))).rejects.toMatchObject({ code: 'H6_OBLIGATION_NOT_FOUND' });
    expect(await db!.complianceNoticePresentation.count({ where: { obligation_id: fixture.id } })).toBe(0);
  }, 35_000);
});
