import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';

const database = 'postgresql://qa@127.0.0.1:55643/pravia_predio_draft_qa?schema=pravia_os';

test('CO-03 · cambia y quita actos de la cotización sin alterar el presupuesto ni el prospecto', async ({ browser, request }, testInfo) => {
  test.skip(process.env.PRAVIA_QUOTE_ACT_QA !== '1', 'Requiere PostgreSQL y frontend locales de QA.');
  const baseURL = new URL(String(testInfo.project.use.baseURL)).origin;
  expect(baseURL).toBe('http://127.0.0.1:5188');
  expect(process.env.PRAVIA_E2E_LOCAL_DATABASE_URL).toBe(database);
  expect(await (await request.get('/api/health')).json()).toMatchObject({ api: 'ok', database_mode: 'local', storage_mode: 'local' });
  const db = new PrismaClient({ datasourceUrl: database });
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await page.route(/^https?:/, route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  try {
    const org = await db.organization.create({ data: { name: 'QA cotizaciones sintéticas' } });
    const outside = await db.organization.create({ data: { name: 'QA catálogo externo sintético' } });
    const organization_id = org.id;
    const email = `qa-cot-act-${randomUUID()}@pravia.test`, password = `QA!${randomBytes(24).toString('hex')}`;
    const user = await db.user.create({ data: { email, password_hash: await bcrypt.hash(password, 10), nombre: 'QA Actos', apellido: 'Sintético', rol: 'DIRECCION', activo: true, requires_password_change: false } });
    await db.organizationMembership.create({ data: { organization_id, user_id: user.id, rol: 'DIRECCION' } });
    const sale = await db.tipoActo.create({ data: { organization_id, nombre: 'Compraventa QA' } });
    const donation = await db.tipoActo.create({ data: { organization_id, nombre: 'Donación QA' } });
    const external = await db.tipoActo.create({ data: { organization_id: outside.id, nombre: 'Acto externo QA' } });
    await db.configuracionActo.createMany({ data: [sale, donation].map(act => ({ organization_id, tipo_acto_id: act.id, creado_por_id: user.id, actualizado_por_id: user.id })) });
    const prospect = await db.prospecto.create({ data: { organization_id, user_id: user.id, nombre: 'Cliente QA', tipo_acto: sale.nombre } });
    const prospectAct = await db.prospectoActo.create({ data: { organization_id, prospecto_id: prospect.id, tipo_acto_id: sale.id, created_by_id: user.id } });
    const quote = await db.$transaction(async tx => {
      const created = await tx.cotizacion.create({ data: { organization_id, prospecto_id: prospect.id, user_id: user.id, estado: 'BORRADOR', total_cliente: '123.45' } });
      const event = await tx.cotizacionTransicion.create({ data: {
        organization_id, cotizacion_id: created.id, actor_id: user.id, etapa_nueva: 'BORRADOR', effective_at: new Date(),
        accion: 'CREAR', procedencia: 'CONVERSION_PRO001', evidencia: { origin: 'PROSPECT_DIRECT', prospectId: prospect.id },
        version: 1, idempotency_key: randomUUID(), payload_hash: createHash('sha256').update(created.id).digest('hex'),
      } });
      return tx.cotizacion.update({ where: { id: created.id }, data: { etapa_contractual: 'BORRADOR', version_operativa: 1, transicion_actual_id: event.id } });
    });
    const budget = await db.cotizacionConcepto.create({ data: { organization_id, cotizacion_id: quote.id, concepto: 'Gasto manual QA', categoria: 'OTRO_GASTO', importe: '123.45' } });
    const original = await db.cotizacionActo.create({ data: { organization_id, cotizacion_id: quote.id, tipo_acto_id: sale.id, prospecto_acto_origen_id: prospectAct.id } });
    const pending = await db.cotizacionIAProposal.create({ data: { organization_id, cotizacion_id: quote.id, created_by_id: user.id, idempotency_key: randomUUID(), model_version: 'PRAVIA-COT-IA-001/layered-v3', evidence_packet: { quote_updated_at: quote.updated_at.toISOString(), operation_territory: null }, proposal: { concepts: [] } } });
    const quotePath = `/cotizaciones/${quote.id}`;
    const actsOf = () => db.cotizacionActo.findMany({ where: { cotizacion_id: quote.id }, orderBy: { orden: 'asc' } });
    const session = await request.post('/api/auth/login', { data: { email, password } });
    expect(session.status()).toBe(200);
    const headers = { Authorization: `Bearer ${(await session.json()).access_token}` };
    const revise = (id: string, data: object) => request.patch(`/api${quotePath}/actos/${id}`, { headers, data });
    expect((await revise(original.id, { action: 'REEMPLAZAR', tipo_acto_id: external.id })).status()).toBe(404);
    expect((await revise(original.id, { action: 'REEMPLAZAR', tipo_acto_id: sale.id })).status()).toBe(409);

    await page.goto('/login');
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await expect(page).toHaveURL(/\/mi-dia$/);
    await page.goto(quotePath);
    const section = page.getByRole('region', { name: 'Actos de la cotización' });
    await section.getByRole('button', { name: 'Quitar Compraventa QA' }).click();
    await section.getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect((await actsOf()).map(act => act.id)).toEqual([original.id]);

    await section.getByRole('button', { name: 'Cambiar Compraventa QA' }).click();
    await section.getByLabel('Acto del catálogo').selectOption({ label: donation.nombre });
    await section.getByRole('button', { name: 'Confirmar cambio' }).click();
    await expect(section.getByRole('button', { name: 'Quitar Donación QA' })).toBeVisible();
    const [replaced] = await actsOf();
    expect(replaced).toMatchObject({ tipo_acto_id: donation.id, orden: original.orden, prospecto_acto_origen_id: null });
    expect(replaced.id).not.toBe(original.id);
    expect((await revise(original.id, { action: 'QUITAR' })).status()).toBe(409);
    const outdated = await request.patch(`/api${quotePath}/propuestas-ia/${pending.id}`, { headers, data: { action: 'APLICAR' } });
    expect(outdated.status()).toBe(409);
    expect(await outdated.json()).toMatchObject({ code: 'QUOTE_AI_STALE' });

    await page.reload();
    await expect(section.getByRole('button', { name: 'Quitar Donación QA' })).toBeVisible();
    await section.getByRole('button', { name: 'Quitar Donación QA' }).click();
    await section.getByRole('button', { name: 'Confirmar retiro' }).click();
    await expect(section.getByText('Sin actos vinculados.')).toBeVisible();
    expect(await actsOf()).toEqual([]);
    const foundMatches = await request.get('/api/cotizaciones', { headers, params: { acto: sale.nombre } });
    expect(await foundMatches.json()).toEqual([]);
    expect(await db.prospectoActo.findUnique({ where: { id: prospectAct.id } })).toEqual(prospectAct);
    expect(await db.cotizacionConcepto.findUnique({ where: { id: budget.id } })).toEqual(budget);
    expect((await db.cotizacion.findUniqueOrThrow({ where: { id: quote.id } })).total_cliente?.toFixed(2)).toBe('123.45');
    expect(await db.auditLog.findMany({ where: { organization_id, entidad: 'CotizacionActo', accion: { in: ['COTIZACION_ACTO_REEMPLAZADO', 'COTIZACION_ACTO_RETIRADO'] } }, select: { accion: true }, orderBy: { created_at: 'asc' } })).toEqual([{ accion: 'COTIZACION_ACTO_REEMPLAZADO' }, { accion: 'COTIZACION_ACTO_RETIRADO' }]);

    await section.getByLabel('Acto del catálogo').selectOption({ label: sale.nombre });
    await section.getByRole('button', { name: 'Agregar acto a la cotización' }).click();
    await expect(section.getByRole('button', { name: 'Quitar Compraventa QA' })).toBeVisible();
    const [reattached] = await actsOf();
    const transition = (action: string, version: number, extra: object = {}) => request.post(`/api${quotePath}/acciones`, { headers, data: {
      action, expectedVersion: version, idempotencyKey: randomUUID(), confirm: true, effectiveAt: new Date().toISOString(), ...extra,
    } });
    const began = await transition('COMENZAR_ELABORACION', 1);
    expect(began.status(), await began.text()).toBe(201);
    const sent = await transition('ENVIAR_CLIENTE', 2, { channel: 'presencial', recipient: 'Cliente QA', evidence: 'Entrega presencial simulada', deliveryMode: 'MANUAL_CONFIRMED' });
    expect(sent.status(), await sent.text()).toBe(201);
    const blocked = await revise(reattached.id, { action: 'QUITAR' });
    expect(blocked.status()).toBe(409);
    expect(await blocked.json()).toMatchObject({ code: 'COT_ACTS_FROZEN' });
    await page.reload();
    await expect(section.getByText(sale.nombre, { exact: true })).toBeVisible();
    await expect(section.getByRole('button', { name: 'Quitar Compraventa QA' })).toHaveCount(0);
  } finally {
    await page.close();
    await db.$disconnect();
  }
});

test('CO-01/CO-02 · cliente escrito o seleccionado y simulación sin cambiar la ficha maestra', async ({ browser, request }, testInfo) => {
  test.skip(process.env.PRAVIA_QUOTE_ACT_QA !== '1', 'Requiere PostgreSQL y frontend locales de QA.');
  const baseURL = new URL(String(testInfo.project.use.baseURL)).origin;
  expect(baseURL).toBe('http://127.0.0.1:5188');
  expect(process.env.PRAVIA_E2E_LOCAL_DATABASE_URL).toBe(database);
  expect(await (await request.get('/api/health')).json()).toMatchObject({ api: 'ok', database_mode: 'local', storage_mode: 'local' });
  const db = new PrismaClient({ datasourceUrl: database });
  const page = await browser.newPage({ baseURL, viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await page.route(/^https?:/, route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  try {
    const org = await db.organization.create({ data: { name: 'QA clientes y valores de cotización' } });
    const organization_id = org.id;
    const email = `qa-cot-client-${randomUUID()}@pravia.test`, password = `QA!${randomBytes(24).toString('hex')}`;
    const user = await db.user.create({ data: { email, password_hash: await bcrypt.hash(password, 10), nombre: 'QA Cliente', apellido: 'Sintético', rol: 'DIRECCION', activo: true, requires_password_change: false } });
    await db.organizationMembership.create({ data: { organization_id, user_id: user.id, rol: 'DIRECCION' } });
    const applicant = await db.compareciente.create({ data: { organization_id, creado_por_id: user.id, nombre_busqueda: 'CLIENTE SINTETICO QA' } });
    const master = await db.predio.create({ data: { organization_id, created_by: user.id, updated_by: user.id, apodo: 'Lote sintético QA', valor_operacion: '2000000', valor_catastral: '2000000' } });
    const act = await db.tipoActo.create({ data: { organization_id, nombre: 'Compraventa sintética QA' } });
    const session = await request.post('/api/auth/login', { data: { email, password } });
    expect(session.status()).toBe(200);
    const headers = { Authorization: `Bearer ${(await session.json()).access_token}` };
    await page.goto('/login');
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await expect(page).toHaveURL(/\/mi-dia$/);
    const create = async (selectExisting: boolean) => {
      await page.goto('/cotizaciones?new=1');
      await page.getByRole('combobox', { name: 'Cliente (opcional)' }).fill(applicant.nombre_busqueda);
      const option = page.getByRole('option', { name: applicant.nombre_busqueda });
      await expect(option).toBeVisible();
      if (selectExisting) await option.click();
      await page.getByRole('button', { name: 'Crear cotización', exact: true }).click();
      await expect(page).toHaveURL(/\/cotizaciones\/[\da-f-]{36}$/);
      return new URL(page.url()).pathname;
    };
    const draftPath = await create(false);
    const id = draftPath.split('/').at(-1)!;
    const read = () => db.cotizacion.findUniqueOrThrow({ where: { id } });
    expect(await read()).toMatchObject({ solicitante_formal_id: null, cliente_provisional_nombre: applicant.nombre_busqueda, prospecto_id: null, predio_principal_id: null });
    const picker = page.getByRole('region', { name: 'Inmueble de la operación' });
    await expect(picker.getByText('Sin inmueble vinculado')).toBeVisible();
    const manual = page.getByRole('group', { name: 'Valores del inmueble · opcionales' });
    await manual.getByLabel('Valor de operación (MXN)').fill('1900000');
    await page.getByRole('button', { name: 'Guardar datos del inmueble' }).click();
    await expect(page.getByText('Datos del inmueble guardados. El presupuesto y los cobros no cambiaron.')).toBeVisible();
    expect((await read()).valor_operacion?.toFixed(2)).toBe('1900000.00');
    expect((await read()).predio_principal_id).toBeNull();

    await picker.getByRole('searchbox').fill(master.apodo!);
    await picker.getByRole('button', { name: /Lote sintético QA/ }).click();
    await picker.getByRole('button', { name: 'Confirmar vínculo' }).click();
    const simulation = page.getByRole('group', { name: 'Valores de simulación · opcionales' });
    await simulation.getByLabel('Valor de operación (MXN)').fill('2500000');
    await simulation.getByLabel('Valor catastral (MXN)').fill('2200000');
    await page.getByRole('button', { name: 'Guardar simulación', exact: true }).click();
    await expect(page.getByText('Simulación guardada sólo en esta cotización. La ficha maestra no cambió.')).toBeVisible();
    await page.reload();
    await expect(simulation.getByLabel('Valor de operación (MXN)')).toHaveValue('2500000.00');
    await expect(simulation.getByLabel('Valor catastral (MXN)')).toHaveValue('2200000.00');
    expect(await db.predio.findUnique({ where: { id: master.id } })).toEqual(master);
    const values = await request.get(`/api${draftPath}/inmueble`, { headers });
    expect(await values.json()).toMatchObject({ data: { source: 'PREDIO_MASTER', values: {
      operationValue: expect.stringMatching(/^2500000(?:\.00)?$/), cadastralValue: expect.stringMatching(/^2200000(?:\.00)?$/),
    } } });

    const formalPath = await create(true);
    expect(await db.cotizacion.findUniqueOrThrow({ where: { id: formalPath.split('/').at(-1)! } })).toMatchObject({ solicitante_formal_id: applicant.id, cliente_provisional_nombre: null });
    expect(await db.compareciente.count({ where: { organization_id } })).toBe(1);
    expect(await db.prospecto.count({ where: { organization_id } })).toBe(0);

    const attached = await request.post(`/api${draftPath}/actos`, { headers, data: { tipo_acto_id: act.id } });
    expect(attached.status(), await attached.text()).toBe(201);
    const relation = (await attached.json()).relation;
    await db.cotizacionConcepto.create({ data: { organization_id, cotizacion_id: id, concepto: 'Gasto manual QA', categoria: 'OTRO_GASTO', importe: '123.45' } });
    async function transition(action: string, version: number, extra: object = {}) {
      const response = await request.post(`/api${draftPath}/acciones`, { headers, data: { action, expectedVersion: version, idempotencyKey: randomUUID(), confirm: true, effectiveAt: new Date().toISOString(), ...extra } });
      expect(response.status(), await response.text()).toBe(201);
    }
    await transition('COMENZAR_ELABORACION', 1);
    await transition('ENVIAR_CLIENTE', 2, { channel: 'presencial', recipient: 'Cliente QA', evidence: 'Entrega presencial simulada', deliveryMode: 'MANUAL_CONFIRMED' });
    await transition('ACEPTAR', 3, { confirmedActIds: [relation.id] });
    expect(await read()).toMatchObject({ etapa_contractual: 'ACEPTADA', solicitante_formal_id: null });
    const withoutApplicant = await request.post(`/api${draftPath}/convertir`, { headers, data: { expectedVersion: 4, confirm: true, idempotencyKey: randomUUID(), effectiveAt: new Date().toISOString() } });
    expect(withoutApplicant.status()).toBe(409);
    expect(await withoutApplicant.json()).toMatchObject({ code: 'COTIZACION_FORMAL_APPLICANT_REQUIRED' });
    expect(await db.expediente.count({ where: { organization_id } })).toBe(0);
    const converted = await request.post(`/api${draftPath}/convertir`, { headers, data: {
      expectedVersion: 4, confirm: true, idempotencyKey: randomUUID(), effectiveAt: new Date().toISOString(),
      solicitante_formal_id: applicant.id, solicitante_caracter_por_acto: { [relation.id]: null }, tipo_acto_id: act.id,
    } });
    expect(converted.status(), await converted.text()).toBe(201);
    const expediente = await db.expediente.findUniqueOrThrow({ where: { cotizacion_id: id }, include: { predios: true } });
    expect(expediente.cliente_compareciente_id).toBe(applicant.id);
    expect(expediente.predios.map(link => link.predio_id)).toEqual([master.id]);
    expect(await db.predio.findUnique({ where: { id: master.id } })).toEqual(master);
  } finally {
    await page.close();
    await db.$disconnect();
  }
});
