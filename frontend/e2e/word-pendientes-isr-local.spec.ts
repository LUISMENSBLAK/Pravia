import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';
import { ISR2026_RULESET } from '../../backend/src/domain/isrTaxEngine';
import { ISR_V3_CALCULATION_REVISION } from '../../backend/src/domain/isrV3Engine';

test('Word ISR-1 · fechas distintas: API real, guardado/recarga, cálculo, idempotencia y snapshots inmutables', async ({ request, page }, info) => {
  const origin = new URL(String(info.project.use.baseURL)).origin;
  const url = process.env.PRAVIA_E2E_LOCAL_DATABASE_URL;
  const targets: Record<string, string> = {
    'http://127.0.0.1:5193': 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os',
    'http://127.0.0.1:5188': 'postgresql://qa@127.0.0.1:55643/pravia_predio_draft_qa?schema=pravia_os',
  };
  if (!url || targets[origin] !== url) throw new Error('ISOLATED_WORD_QA_ONLY');
  expect(await (await request.get('/api/health')).json()).toMatchObject({ environment: 'test', database_mode: 'local', storage_mode: 'local' });
  const db = new PrismaClient({ datasources: { db: { url } } });
  try {
    const seed = randomUUID(), email = `word-isr-${seed}@pravia.test`, password = `QA!${randomBytes(24).toString('hex')}`;
    const org = await db.organization.create({ data: { name: `WORD ISR SINTÉTICO ${seed}` } });
    const user = await db.user.create({ data: { email, password_hash: await bcrypt.hash(password, 10), nombre: 'QA', apellido: 'ISR', rol: 'DIRECCION', activo: true, requires_password_change: false } });
    await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
    // Only the isolated database receives these official reference fixtures.
    const rule = ISR2026_RULESET;
    await db.fiscalRuleSet.upsert({ where: { clave_version: { clave: rule.key, version: rule.version } }, update: {}, create: {
      clave: rule.key, version: rule.version, ejercicio: 2026, tipo_operacion: 'ENAJENACION_INMUEBLE', jurisdiccion: 'MX-FED', vigencia_desde: new Date(rule.validFrom), vigencia_hasta: new Date(rule.validTo!), fuente_normativa: rule.normativeSource, fuente_url: rule.sourceUrl, parametros: { years_cap: 20 },
      rate_tables: { create: { clave: 'ANEXO8_A_I', nombre: 'Anexo 8 RMF 2026 A.I', brackets: { create: rule.brackets.map(row => ({ orden: row.order, limite_inferior: row.lower, limite_superior: row.upper, cuota_fija: row.fixedFee, porcentaje: row.percentage })) } } },
    } });
    for (const [code, value, source] of [['LISR121_MIN_ACQUISITION_PERCENT', '10', 'LISR 121 I'], ['LISR127_STATE_RATE', '5', 'LISR 127'], ['RLISR217_THRESHOLD_PERCENT', '10', 'LISR 125 y RLISR 217'], ['RLISR217_ACQUISITION_RATE', '20', 'LISR 132']]) {
      await db.fiscalReferenceRevision.create({ data: { organization_id: org.id, reference_type: 'RATE', code, version: 1, effective_from: new Date('2026-01-01'), effective_to: new Date('2026-12-31'), value: { value }, source_title: source, source_url: rule.sourceUrl, verification_status: 'VERIFICADA', created_by_id: user.id, verified_by_id: user.id, verified_at: new Date() } });
    }
    const auth = await request.post('/api/auth/login', { data: { email, password } }); expect(auth.status()).toBe(200);
    const headers = { Authorization: `Bearer ${(await auth.json()).access_token}` };
    const created = await request.post('/api/isr', { headers, data: { ejercicio: 2026, tipo_operacion: 'ENAJENACION_INMUEBLE', idempotency_key: seed } }); expect(created.status()).toBe(201);
    const record = (await created.json()).data;
    const input = { schemaVersion: 3, taxYear: 2026, operationDate: '2026-11-11', act: { name: 'Compraventa sintética QA', fiscalClassification: 'OTRO', otherDescription: 'Compraventa QA manual' }, property: { type: 'TERRENO_CONSTRUCCION', sameAcquisitionDate: false }, values: { operation: '2500000', appraisal: '2500000', cadastral: '', landSale: '1000000', constructionSale: '1500000' }, calculateIVA: false, deductions: [], parties: [
      { id: 'seller', role: 'ENAJENANTE', name: 'PERSONA SINTÉTICA ENAJENANTE', subjectType: 'PF', nationalityCode: 'MX', fiscalResidence: 'MEXICO', percentage: '100', acquisitionLayers: [
        { id: 'land', component: 'TERRENO', percentage: '100', acquisitionAct: 'ONEROSA', legalDate: '2016-11-11', fiscalDate: '2016-11-11', adjustedLandCost: '612000', adjustedConstructionCost: '0', verified: true, source: 'Antecedente sintético' },
        { id: 'building', component: 'CONSTRUCCION', percentage: '100', acquisitionAct: 'ONEROSA', legalDate: '2021-11-11', fiscalDate: '2021-11-11', adjustedLandCost: '0', adjustedConstructionCost: '622200', verified: true, source: 'Obra sintética' },
      ] }, { id: 'buyer', role: 'ADQUIRENTE', name: 'PERSONA SINTÉTICA ADQUIRENTE', subjectType: 'PF', nationalityCode: 'MX', fiscalResidence: 'MEXICO', percentage: '100' },
    ] };
    const saved = await request.patch(`/api/isr/${record.id}`, { headers, data: { input_data: input, expected_updated_at: record.updated_at } }); expect(saved.status()).toBe(200);
    expect((await (await request.get(`/api/isr/${record.id}`, { headers })).json()).data.input_data).toEqual(input);
    const key = randomUUID();
    const calculate = () => request.post(`/api/isr/${record.id}/calculate`, { headers: { ...headers, 'Idempotency-Key': key }, data: { expected_version: 0 } });
    const response = await calculate(); expect(response.status()).toBe(201);
    const version = (await response.json()).data;
    expect(version.result.saleISR[0]).toMatchObject({ amount: '136566.60', taxableBase: '1265800.00', distribution: { statePayment: '63290.00', federalRemainder: '73276.60' } });
    expect(version.ruleset_snapshot.calculationRevision).toBe(ISR_V3_CALCULATION_REVISION);
    expect(version.result.calculationRevision).toBe(ISR_V3_CALCULATION_REVISION);
    expect((await (await calculate()).json()).data.id).toBe(version.id);
    expect(await db.calculoISRVersion.count({ where: { calculo_id: record.id } })).toBe(1);
    await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto('/login'); await page.getByLabel('Correo electrónico').fill(email); await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click(); await page.waitForURL('**/mi-dia');
    await page.goto(`/calculo-isr/${record.id}`);
    const components = page.getByRole('combobox', { name: 'Componente de esta adquisición' }); await expect(components).toHaveCount(2);
    expect(await components.evaluateAll(elements => elements.map(element => (element as HTMLSelectElement).value))).toEqual(['TERRENO', 'CONSTRUCCION']);
    await expect(page.getByText(/136,566\.60/).first()).toBeVisible();
    await page.reload(); await expect(components).toHaveCount(2);
    const current = (await (await request.get(`/api/isr/${record.id}`, { headers })).json()).data;
    input.parties[0].acquisitionLayers![0].adjustedLandCost = '620000';
    expect((await request.patch(`/api/isr/${record.id}`, { headers, data: { input_data: input, expected_updated_at: current.updated_at } })).status()).toBe(200);
    const historical = await db.calculoISRVersion.findUniqueOrThrow({ where: { id: version.id } });
    expect(historical.result).toEqual(version.result); expect(historical.input_snapshot).toEqual(version.input_snapshot);
    expect(historical.ruleset_snapshot).toEqual(version.ruleset_snapshot);
  } finally { await db.$disconnect(); }
});
