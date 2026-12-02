import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';

const qaDb = 'postgresql://qa@127.0.0.1:55643/pravia_predio_draft_qa?schema=pravia_os';
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const sameEndpoint = (url: string, pathname: string) => new URL(url).pathname === pathname;

test('PR-01/PR-02 · borrador privado, adjuntos antes del apodo, reingreso y registro sin duplicar la ficha', async ({ browser, request }, testInfo) => {
  test.skip(process.env.PRAVIA_PREDIO_DRAFT_QA !== '1', 'Requiere PostgreSQL y almacenamiento aislados de QA.');
  const baseURL = new URL(String(testInfo.project.use.baseURL)).origin;
  expect(baseURL).toBe('http://127.0.0.1:5188');
  expect(process.env.PRAVIA_E2E_LOCAL_DATABASE_URL).toBe(qaDb);
  expect(await (await request.get('/api/health')).json()).toMatchObject({ api: 'ok', database_mode: 'local', storage_mode: 'local' });
  const db = new PrismaClient({ datasourceUrl: qaDb });
  const page = await browser.newPage({ baseURL, viewport: { width: 375, height: 812 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await page.route(/^https?:/, route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  try {
    const org = await db.organization.create({ data: { name: 'QA borrador inmobiliario sintético' } });
    const external = await db.organization.create({ data: { name: 'QA notaría externa sintética' } });
    async function member(organization_id: string) {
      const email = `qa-draft-${randomUUID()}@pravia.test`, password = `QA!${randomBytes(24).toString('hex')}`;
      const user = await db.user.create({ data: { email, password_hash: await bcrypt.hash(password, 10), nombre: 'QA', apellido: 'Predio', rol: 'DIRECCION', activo: true, requires_password_change: false } });
      await db.organizationMembership.create({ data: { organization_id, user_id: user.id, rol: 'DIRECCION' } });
      return { id: user.id, email, password };
    }
    const owner = await member(org.id);
    const colleague = await member(org.id);
    const outsider = await member(external.id);
    await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
    await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
    const caseRecord = await db.expediente.create({ data: { organization_id: org.id, numero_pravia: `EXP-QA-${randomUUID().slice(0, 8)}`, creador_id: owner.id, abogado_id: owner.id } });
    const headersOf = (token: string) => ({ Authorization: `Bearer ${token}` });
    const login = async (afterLogin = /\/mi-dia$/) => {
      await page.goto('/login');
      await page.getByLabel('Correo electrónico').fill(owner.email);
      await page.getByLabel('Contraseña', { exact: true }).fill(owner.password);
      const response = page.waitForResponse(item => sameEndpoint(item.url(), '/api/auth/login') && item.request().method() === 'POST');
      await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
      const signed = await response;
      expect(signed.status()).toBe(200);
      await expect(page).toHaveURL(afterLogin);
      // Reloads rotate the browser's session; keep an independent session for
      // direct API checks so a valid UI rotation cannot invalidate diagnostics.
      const apiSession = await request.post('/api/auth/login', { data: { email: owner.email, password: owner.password } });
      expect(apiSession.status()).toBe(200);
      return headersOf((await apiSession.json()).access_token);
    };
    let headers = await login();
    await page.goto('/predios');
    await page.getByRole('button', { name: 'Nuevo predio', exact: true }).click();
    await expect(page).toHaveURL(/\/predios\/([0-9a-f-]{36})$/);
    const id = new URL(page.url()).pathname.split('/').at(-1)!;
    const draftApi = `/api/predios/${id}`;
    const read = () => db.predio.findUniqueOrThrow({ where: { id }, include: { documentos: true } });
    await expect(page.getByText('Borrador personal')).toBeVisible();
    await expect(page.getByLabel('Apodo / nombre corto')).toHaveValue('');
    expect(await read()).toMatchObject({ es_borrador: true, version: 1, apodo: null });
    const replay = () => request.post('/api/predios/borradores', { headers: { ...headers, 'Idempotency-Key': id } });
    expect((await Promise.all([replay(), replay()])).map(result => result.status())).toEqual([200, 200]);
    expect(await db.auditLog.count({ where: { entidad_id: id, accion: 'CREATE_PROPERTY_DRAFT' } })).toBe(1);

    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('PREDIAL SINTETICO QA SIN VALIDEZ', { x: 30, y: 680, size: 12 });
    const bytes = Buffer.from(await pdf.save());
    await page.getByLabel('Archivo', { exact: true }).setInputFiles({ name: 'Predial QA.pdf', mimeType: 'application/pdf', buffer: bytes });
    await expect(page.getByRole('button', { name: 'Registrar predio' })).toBeDisabled();
    await page.getByRole('button', { name: 'Vincular documento', exact: true }).click();
    await expect(page.getByText('1 de 1 documentos vinculados.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Visualizar Predial QA.pdf' })).toBeVisible();
    const initial = await read();
    const document = initial.documentos[0].documento_id;
    const privateBytes = async () => {
      const response = await request.get(`${draftApi}/documentos/${document}/url`, { headers });
      expect(response.status()).toBe(200);
      const link = new URL((await response.json()).url, baseURL);
      expect(link.origin).toBe(baseURL);
      const download = await request.get(link.href);
      expect(download.status()).toBe(200);
      return download.body();
    };
    expect(sha(await privateBytes())).toBe(sha(bytes));
    const catalog = async () => (await (await request.get('/api/predios', { headers })).json()).data as { id: string }[];
    expect((await catalog()).some(row => row.id === id)).toBe(false);
    const rejectedLink = await request.post(`/api/expedientes/${caseRecord.id}/predios/preview`, { headers, data: { operation: 'LINK', predio_id: id } });
    expect(rejectedLink.status()).toBe(403);
    expect(await rejectedLink.json()).toMatchObject({ code: 'PREDIO_ACCESS_DENIED' });

    for (const other of [colleague, outsider]) {
      const auth = await request.post('/api/auth/login', { data: { email: other.email, password: other.password } });
      expect(auth.status()).toBe(200);
      const otherHeaders = headersOf((await auth.json()).access_token);
      expect((await request.get(draftApi, { headers: otherHeaders })).status()).toBe(403);
      expect((await request.get(`${draftApi}/documentos/${document}/url`, { headers: otherHeaders })).status()).toBe(403);
      expect((await request.get(`/api/documentos/${document}/url`, { headers: otherHeaders })).status()).toBe(403);
      expect((await request.post('/api/predios/borradores', { headers: { ...otherHeaders, 'Idempotency-Key': id } })).status()).toBe(403);
      const listed = await request.get('/api/predios/borradores', { headers: otherHeaders });
      expect(await listed.json()).toEqual({ data: [] });
    }

    await page.getByLabel('Colonia', { exact: true }).fill('Colonia QA');
    await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
    await expect(page.getByText(/Borrador guardado\. Puedes retomarlo/)).toBeVisible();
    expect(await read()).toMatchObject({ apodo: null, colonia: 'COLONIA QA', es_borrador: true, version: initial.version + 1 });
    const stale = await request.patch(draftApi, { headers, data: { apodo: 'No sobreescribir', expected_version: initial.version } });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'PREDIO_VERSION_STALE' });
    const missingIdentity = await request.patch(draftApi, { headers, data: { expected_version: initial.version + 1, confirmar_borrador: true } });
    expect(missingIdentity.status()).toBe(400);
    expect(await missingIdentity.json()).toMatchObject({ code: 'PREDIO_IDENTITY_REQUIRED' });
    expect(await read()).toMatchObject({ es_borrador: true, colonia: 'COLONIA QA' });

    await page.getByRole('button', { name: /Menú de usuario/ }).click();
    await page.getByRole('menuitem', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    headers = await login(new RegExp(`/predios/${id}$`));
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto('/predios');
    const personal = page.getByRole('region', { name: 'Mis borradores' });
    await personal.getByRole('link', { name: /Reanudar borrador/ }).click();
    await expect(page).toHaveURL(new RegExp(`/predios/${id}$`));
    await expect(page.getByLabel('Colonia', { exact: true })).toHaveValue('COLONIA QA');
    await expect(page.getByRole('button', { name: 'Visualizar Predial QA.pdf' })).toBeVisible();
    expect(sha(await privateBytes())).toBe(sha(bytes));

    // Saving a folio in the draft does not reserve it for a private record.
    const folio = `QA-${randomUUID().slice(0, 10)}`.toUpperCase();
    const collision = `OTRO-${folio}`;
    await page.getByLabel('Folio real', { exact: true }).fill(collision);
    await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
    await expect(page.getByText(/Borrador guardado\. Puedes retomarlo/)).toBeVisible();
    const registered = await request.post('/api/predios', { headers, data: { folio_real: collision } });
    expect(registered.status()).toBe(201);
    await page.getByRole('button', { name: 'Registrar predio' }).click();
    await expect(page.getByText('Ya existe un inmueble con ese identificador registral o catastral.')).toBeVisible();
    expect(await read()).toMatchObject({ es_borrador: true, apodo: null, folio_real: collision });

    await page.getByLabel('Folio real', { exact: true }).fill(folio);
    await page.getByRole('button', { name: 'Registrar predio' }).click();
    await expect(page.getByText(/Predio registrado\. Ya puedes vincularlo/)).toBeVisible();
    expect(await read()).toMatchObject({ es_borrador: false, apodo: null, folio_real: folio, documentos: [{ documento_id: document }] });
    expect((await catalog()).some(row => row.id === id)).toBe(true);
    expect(await (await request.get('/api/predios/borradores', { headers })).json()).toEqual({ data: [] });
    expect(await db.auditLog.count({ where: { entidad_id: id, accion: 'REGISTER_PROPERTY_DRAFT' } })).toBe(1);
    const replayed = await replay();
    expect(replayed.status()).toBe(200);
    expect((await replayed.json()).data).toMatchObject({ id, es_borrador: false });
    await page.reload();
    await expect(page.getByLabel('Folio real', { exact: true })).toHaveValue(folio);
    await expect(page.getByRole('button', { name: 'Visualizar Predial QA.pdf' })).toBeVisible();
    expect(sha(await privateBytes())).toBe(sha(bytes));
  } finally {
    await page.close();
    await db.$disconnect();
  }
});
