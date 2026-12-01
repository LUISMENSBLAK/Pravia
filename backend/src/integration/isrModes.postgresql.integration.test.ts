import { randomUUID } from 'node:crypto';
import { PrismaClient, type Prisma } from '@prisma/client';
import type { Request } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { ISRService } from '../services/isr.service';
import type { ISRV3Input } from '../domain/isrV3Engine';

const isolatedUrl = 'postgresql://spouse_qa@127.0.0.1:55642/pravia_spouse_qa?schema=pravia_os';
const target = process.env.PRAVIA_ISR_MODES_QA_DATABASE_URL;
if (target && target !== isolatedUrl) throw new Error('ISR modes require the dedicated local QA database.');
const db = new PrismaClient({ datasourceUrl: isolatedUrl });
type Actor = NonNullable<Request['user']>;

describe.runIf(Boolean(target))('ISR modalidades: versionado real PostgreSQL aislado', () => {
  afterAll(() => db.$disconnect());

  it('sólo adquisición funciona sin tarifa de venta, guarda el snapshot y no muta otras versiones', async () => {
    const [where] = await db.$queryRaw<{ database: string; schema: string }[]>`SELECT current_database() AS database, current_schema() AS schema`;
    expect(where).toEqual({ database: 'pravia_spouse_qa', schema: 'pravia_os' });
    const org = await db.organization.create({ data: { name: `ISR QA ${randomUUID()}` } });
    const fiscalUser = await db.user.create({ data: { nombre: 'Fixture', apellido: 'Sintética', rol: 'ADMINISTRACION', email: `isr-qa-${randomUUID()}@example.test`, password_hash: 'not-a-login' } });
    const member = await db.organizationMembership.create({ data: { organization_id: org.id, user_id: fiscalUser.id, rol: 'ADMINISTRACION' } });
    const actor = { id: fiscalUser.id, organizationId: org.id, membershipId: member.id, sessionId: randomUUID(), nombre: 'Fixture', apellido: 'Sintética', email: fiscalUser.email, rol: 'ADMINISTRACION', scope: 'GLOBAL', requiresPasswordChange: false, permissions: ['isr.read', 'isr.write', 'isr.calculate', 'documentos.write'] } satisfies Actor;
    const service = new ISRService(db);
    const first = new Date('2026-01-01T00:00:00Z');
    await db.fiscalRuleSet.create({ data: { clave: `ISR_SYNTHETIC_${randomUUID()}`, version: 'QA', ejercicio: 2026, tipo_operacion: 'ENAJENACION_INMUEBLE', vigencia_desde: first, vigencia_hasta: new Date('2026-12-31T00:00:00Z'), fuente_normativa: 'Conjunto sintético sin tarifa progresiva', fuente_url: 'https://qa.example.test/', parametros: {} } });
    for (const [code, value] of [['RLISR217_THRESHOLD_PERCENT', '10'], ['RLISR217_ACQUISITION_RATE', '20']]) {
      await db.fiscalReferenceRevision.create({ data: { organization_id: org.id, reference_type: 'RATE', code, version: 1, effective_from: first, value: { value }, source_title: 'Fixture QA no oficial', source_url: 'https://qa.example.test/', verification_status: 'VERIFICADA', created_by_id: actor.id, verified_by_id: actor.id } });
    }
    const input: ISRV3Input = { schemaVersion: 3, calculationMode: 'SOLO_ADQUISICION', acquisitionScenario: 'DIFERENCIA_AVALUO', taxYear: 2026, operationDate: '2026-11-11',
      act: { fiscalClassification: 'OTRO', name: 'Operación QA', otherDescription: 'Compraventa sintética' }, property: { type: 'TERRENO', sameAcquisitionDate: true },
      values: { operation: '1000000', appraisal: '1200000', cadastral: '', landSale: '', constructionSale: '' }, deductions: [], calculateIVA: false,
      parties: [{ id: 'buyer-qa', role: 'ADQUIRENTE', name: 'Adquirente sintético', subjectType: 'PF', nationalityCode: '', fiscalResidence: 'MEXICO', percentage: '100' }] };
    const calc = await db.calculoISR.create({ data: { organization_id: org.id, folio: `ISR-QA-${randomUUID()}`, ejercicio: 2026, tipo_operacion: 'ENAJENACION_INMUEBLE', input_data: input as unknown as Prisma.InputJsonValue, creado_por_id: actor.id, actualizado_por_id: actor.id } });
    const v1 = await service.calculate(actor, calc.id, { expectedVersion: 0, requestKey: 'first' });
    expect(v1.input_snapshot).toEqual(input);
    expect(v1.result).toMatchObject({ calculationMode: 'SOLO_ADQUISICION', saleISR: [], acquisitionISR: [{ amount: '40000.00' }], missing: [] });
    expect(await service.calculate(actor, calc.id, { expectedVersion: 0, requestKey: 'first' })).toMatchObject({ id: v1.id, version: 1 });
    const current = await service.get(actor, calc.id);
    const blankSupport = { ...input, calculationMode: 'EXCEDENTE_TERRENO', landExcess: { terrainArea: '900', residentialFootprint: '200', saleAmount: '100000', supportDocumentId: randomUUID(), verified: true } };
    await service.update(actor, calc.id, { input_data: blankSupport, expected_updated_at: current.updated_at.toISOString() });
    await expect(service.calculate(actor, calc.id, { expectedVersion: 1 })).rejects.toMatchObject({ code: 'ISR_SUPPORT_DOCUMENT_INVALID' });
    const seller: ISRV3Input['parties'][number] = { ...input.parties[0], id: 'agrarian-qa', role: 'ENAJENANTE', name: 'Titular sintético' };
    seller.agrarianExemption = { status: 'ACREDITADA', category: 'DERECHOS_PARCELARIOS', titleDocumentId: randomUUID(), transferDocumentId: randomUUID(),
      titleAndStatusVerified: true, firstTransferVerified: true, beforeNotaryVerified: true, agrarianRequirementsVerified: true,
      reviewedOperationDate: input.operationDate, reviewedPartyKey: JSON.stringify([seller.id, '', seller.name, '', seller.percentage]) };
    await service.update(actor, calc.id, { input_data: { ...input, calculationMode: 'SOLO_TERRENO', parties: [seller, ...input.parties] },
      expected_updated_at: (await service.get(actor, calc.id)).updated_at.toISOString() });
    await expect(service.calculate(actor, calc.id, { expectedVersion: 1 })).rejects.toMatchObject({ code: 'ISR_SUPPORT_DOCUMENT_INVALID', field: `parties.${seller.id}.agrarianExemption` });
    expect((await service.get(actor, calc.id)).versiones[0].result).toEqual(v1.result);
    expect(await db.auditLog.findFirst({ where: { entidad_id: calc.id, accion: 'GENERAR_CALCULO_ISR' } })).toMatchObject({ detalles: { scope: 'SOLO_ADQUISICION', calculation_mode: 'SOLO_ADQUISICION' } });
    await expect(service.calculate({ ...actor, organizationId: randomUUID() }, calc.id)).rejects.toMatchObject({ status: 404 });
  });
});
