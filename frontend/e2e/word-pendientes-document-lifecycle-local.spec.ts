import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';

test('Word pendientes · clasificación, sustitución y restauración en navegador + PostgreSQL sin alterar originales', async ({ page, request }, info) => {
  const origin = new URL(String(info.project.use.baseURL)).origin;
  const url = process.env.PRAVIA_E2E_LOCAL_DATABASE_URL;
  if (origin !== 'http://127.0.0.1:5193' || url !== 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os') throw new Error('ISOLATED_WORD_QA_ONLY');
  expect(await (await request.get('/api/health')).json()).toMatchObject({ environment: 'test', database_mode: 'local', storage_mode: 'local' });
  const db = new PrismaClient({ datasources: { db: { url } } });
  const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  try {
    const seed = randomUUID();
    const password = `QA!${randomBytes(24).toString('hex')}`;
    const email = `word-documentos-${seed}@pravia.test`;
    const org = await db.organization.create({ data: { name: `WORD SINTÉTICO ${seed}` } });
    const actor = await db.user.create({ data: { email, password_hash: await bcrypt.hash(password, 10), nombre: 'QA', apellido: 'WORD', rol: 'DIRECCION', activo: true, requires_password_change: false } });
    await db.organizationMembership.create({ data: { organization_id: org.id, user_id: actor.id, rol: 'DIRECCION' } });
    await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 8388608n, total_storage_capacity_bytes: 8388608n } });
    await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
    const auth = await request.post('/api/auth/login', { data: { email, password } });
    expect(auth.status()).toBe(200);
    const headers = { Authorization: `Bearer ${(await auth.json()).access_token}` };
    const created = await request.post('/api/comparecientes/persona-fisica', { headers, data: { nombre: `QA DOCUMENTOS ${seed.slice(0, 8)}` } });
    expect(created.status()).toBe(201);
    const id = (await created.json()).data.compareciente.id as string;
    const root = `/api/comparecientes/${id}/documentos`;
    const sources: { id: string; bytes: Buffer; category: string }[] = [];
    for (const [category, name] of [['INE', 'mismo-nombre.pdf'], ['PASAPORTE', 'mismo-nombre.pdf'], ['OTROS', 'archivo-sin-tipo.pdf'], ['TARJETA_RESIDENTE', 'residente.pdf']]) {
      const pdf = await PDFDocument.create(); const sheet = pdf.addPage(); const font = await pdf.embedFont(StandardFonts.Helvetica);
      sheet.drawText(`SINTETICO / SIN VALIDEZ: ${category}`, { x: 40, y: 700, font, size: 15 });
      const bytes = Buffer.from(await pdf.save());
      const upload = await request.post(root, { headers, multipart: { categoria: category, file: { name, mimeType: 'application/pdf', buffer: bytes } } });
      expect(upload.status()).toBe(201);
      const result = (await upload.json()).data;
      expect(result.docMaster.checksum_sha256).toBe(digest(bytes));
      sources.push({ id: result.docMaster.id, bytes, category });
    }
    // Both a filename change and another tab cannot bypass category occupancy.
    const duplicate = await request.post(root, { headers, multipart: { categoria: 'PASAPORTE', file: { name: 'nombre-diferente.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await (await PDFDocument.create()).save()) } } });
    expect(duplicate.status()).toBeGreaterThanOrEqual(400);
    await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto('/login');
    await page.getByLabel('Correo electrónico').fill(email);
    await page.getByLabel('Contraseña', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
    await page.waitForURL('**/mi-dia');
    await page.goto(`/comparecientes/${id}`);
    await expect(page.getByRole('button', { name: 'Clasificar archivo-sin-tipo.pdf' })).toBeVisible();
    await page.getByRole('button', { name: 'Clasificar archivo-sin-tipo.pdf' }).click();
    const dialog = page.getByRole('dialog', { name: 'Clasificar documento' });
    await dialog.getByLabel('Tipo de este documento').selectOption('PASAPORTE');
    await expect(dialog.getByRole('button', { name: 'Guardar clasificación' })).toBeDisabled();
    await dialog.getByRole('checkbox').check();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('clasificacion-390.png') });
    const patch = page.waitForResponse(response => response.url().endsWith(`/documentos/${sources[2].id}/vigencia`) && response.request().method() === 'PATCH');
    await dialog.getByRole('button', { name: 'Guardar clasificación' }).click();
    expect((await patch).status()).toBe(200);
    await expect(dialog).not.toBeVisible();
    let rows = await db.comparecienteDocumento.findMany({ where: { organization_id: org.id, compareciente_id: id }, orderBy: { created_at: 'asc' } });
    expect(rows.find(row => row.documento_id === sources[0].id)).toMatchObject({ subcategoria: 'INE', vigencia: 'VIGENTE' });
    expect(rows.find(row => row.documento_id === sources[1].id)).toMatchObject({ subcategoria: 'PASAPORTE', vigencia: 'HISTORICO' });
    expect(rows.find(row => row.documento_id === sources[2].id)).toMatchObject({ subcategoria: 'PASAPORTE', vigencia: 'VIGENTE' });
    const history = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Historial documental' }) });
    await expect(history).not.toHaveAttribute('open');
    await history.locator('summary').click();
    await history.getByRole('button', { name: 'Restaurar vigente mismo-nombre.pdf' }).click();
    await expect(dialog.getByRole('note')).toContainText('archivo-sin-tipo.pdf');
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    expect((await db.comparecienteDocumento.findFirstOrThrow({ where: { documento_id: sources[1].id } })).vigencia).toBe('HISTORICO');
    await history.getByRole('button', { name: 'Restaurar vigente mismo-nombre.pdf' }).click();
    await dialog.getByRole('checkbox').check();
    const restored = page.waitForResponse(response => response.url().endsWith(`/documentos/${sources[1].id}/vigencia`) && response.request().method() === 'PATCH');
    await dialog.getByRole('button', { name: 'Guardar clasificación' }).click();
    expect((await restored).status()).toBe(200);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Clasificar mismo-nombre.pdf' })).toHaveCount(2);
    await expect(history).not.toHaveAttribute('open');
    rows = await db.comparecienteDocumento.findMany({ where: { organization_id: org.id, compareciente_id: id } });
    expect(rows.filter(row => row.vigencia === 'VIGENTE').map(row => row.subcategoria).sort()).toEqual(['INE', 'PASAPORTE', 'TARJETA_RESIDENTE']);
    expect(rows.find(row => row.documento_id === sources[2].id)?.vigencia).toBe('HISTORICO');
    for (const source of sources) {
      const downloaded = await request.get(`${root}/${source.id}/descargar`, { headers });
      expect(downloaded.status()).toBe(200); expect(digest(await downloaded.body())).toBe(digest(source.bytes));
    }
    expect(await db.auditLog.count({ where: { organization_id: org.id, accion: 'CLASIFICAR_DOCUMENTO_COMPARECIENTE', entidad_id: { in: rows.map(row => row.id) } } })).toBe(4);
    for (const foreign of [false, true]) {
      const tenant = foreign ? await db.organization.create({ data: { name: `WORD TENANT AJENO ${seed}` } }) : org;
      const role = foreign ? 'DIRECCION' : 'CONSULTA';
      const email = `word-denied-${foreign}-${seed}@pravia.test`;
      const outsider = await db.user.create({ data: { email, password_hash: actor.password_hash, nombre: 'QA', apellido: 'SIN EDICIÓN', rol: role, activo: true, requires_password_change: false } });
      await db.organizationMembership.create({ data: { organization_id: tenant.id, user_id: outsider.id, rol: role } });
      const login = await request.post('/api/auth/login', { data: { email, password } }); expect(login.status()).toBe(200);
      const denied = await request.patch(`${root}/${sources[0].id}/vigencia`, { headers: { Authorization: `Bearer ${(await login.json()).access_token}` }, data: { vigencia: 'HISTORICO', categoria: 'INE' } });
      expect([403, 404]).toContain(denied.status());
      expect((await db.comparecienteDocumento.findFirstOrThrow({ where: { documento_id: sources[0].id } })).vigencia).toBe('VIGENTE');
    }
  } finally { await db.$disconnect(); }
});
