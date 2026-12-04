import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';

const database = 'postgresql://qa@127.0.0.1:55643/pravia_predio_draft_qa?schema=pravia_os';

test('PM-01 · alta, propuesta fiscal, originales y edición después de volver a entrar', async ({ browser, request }, testInfo) => {
  test.skip(process.env.PRAVIA_PM01_QA !== '1', 'Requiere PostgreSQL y almacenamiento aislados de QA.');
  const baseURL = new URL(String(testInfo.project.use.baseURL)).origin;
  expect(baseURL).toBe('http://127.0.0.1:5188');
  expect(process.env.PRAVIA_E2E_LOCAL_DATABASE_URL).toBe(database);
  expect(await (await request.get('/api/health')).json()).toMatchObject({ api: 'ok', database_mode: 'local', storage_mode: 'local' });
  const db = new PrismaClient({ datasourceUrl: database });
  const page = await browser.newPage({ baseURL, viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await page.route(/^https?:/, route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  try {
    const org = await db.organization.create({ data: { name: 'Validación QA Persona moral sintética' } });
    const organization_id = org.id;
    const email = `qa-pm-${randomUUID()}@pravia.test`, password = `QA!${randomBytes(24).toString('hex')}`;
    const user = await db.user.create({ data: { email, password_hash: await bcrypt.hash(password, 10), nombre: 'QA', apellido: 'Sociedad', rol: 'DIRECCION', activo: true, requires_password_change: false } });
    await db.organizationMembership.create({ data: { organization_id, user_id: user.id, rol: 'DIRECCION' } });
    await db.tenantEntitlement.create({ data: { organization_id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
    await db.tenantStorageUsage.create({ data: { organization_id } });
    const login = async (target: RegExp) => {
      await page.goto('/login');
      await page.getByLabel('Correo electrónico').fill(email);
      await page.getByLabel('Contraseña', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
      await expect(page).toHaveURL(target);
    };
    await login(/\/mi-dia$/);
    await page.goto('/comparecientes/nuevo');
    await page.getByRole('button', { name: 'Persona moral' }).click();
    const name = 'SOCIEDAD SINTETICA QA';
    await page.getByLabel(/Razón social/).fill(name);
    await expect(page.getByLabel('CURP', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Registrar compareciente' }).click();
    await expect(page).toHaveURL(/\/comparecientes\/[a-f0-9-]{36}$/);
    const id = new URL(page.url()).pathname.split('/').at(-1)!;
    const read = () => db.compareciente.findUniqueOrThrow({ where: { id }, include: { personaMoral: true, personaFisica: true, documentos: { include: { documento: true } } } });
    expect(await read()).toMatchObject({ tipo_persona: 'MORAL', personaFisica: null, personaMoral: { razon_social: name, rfc: null } });
    const rfc = `QAM260101${randomUUID().replaceAll('-', '').slice(0, 3).toUpperCase()}`;
    for (const [category, filename, content] of [
      ['ACTA_CONSTITUTIVA', 'ACTA QA SINTETICA.pdf', `ACTA CONSTITUTIVA DE PRUEBA SIN VALIDEZ\n${name}`],
      ['CONSTANCIA_FISCAL', 'CSF QA SINTETICA.pdf', `Constancia de Situacion Fiscal\nRFC: ${rfc}\nNombre completo: ${name}\nCodigo Postal: 63735\nDomicilio Fiscal: CALLE DE PRUEBA`],
    ]) {
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText(content, { x: 30, y: 680, size: 12, lineHeight: 20 });
      const buffer = Buffer.from(await pdf.save());
      await page.getByLabel('Tipo de documento').selectOption(category);
      const uploaded = page.waitForResponse(res => new URL(res.url()).pathname === `/api/comparecientes/${id}/documentos` && res.request().method() === 'POST');
      await page.locator('input[type=file]').setInputFiles({ name: filename, mimeType: 'application/pdf', buffer });
      expect((await uploaded).status()).toBe(201);
      await expect(page.getByRole('button', { name: `Previsualizar ${filename}` })).toBeVisible();
      expect((await read()).documentos.find(item => item.documento.nombre_original === filename)?.documento.checksum_sha256).toBe(createHash('sha256').update(buffer).digest('hex'));
    }
    const called = page.waitForResponse(res => new URL(res.url()).pathname === `/api/comparecientes/${id}/extraer-ia` && res.request().method() === 'POST');
    await page.getByRole('button', { name: 'Extraer información con IA' }).click();
    const response = await called;
    expect(response.status(), await response.text()).toBe(200);
    const proposal = (await response.json()).data;
    expect(proposal.values).toMatchObject({ rfc });
    expect(proposal.proposals.rfc.fuente).toBe('CSF QA SINTETICA.pdf');
    expect((await read()).personaMoral?.rfc).toBeNull();
    const rfcInput = page.locator('input[name="rfc"]');
    await expect(rfcInput).toHaveValue(rfc);
    const edited = `${name} REVISADA`;
    await page.getByRole('textbox', { name: /Razón social/ }).fill(edited);
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByText('Cambios guardados correctamente.')).toBeVisible();
    expect(await read()).toMatchObject({ personaMoral: { rfc, razon_social: edited } });
    await page.getByRole('button', { name: /Menú de usuario/ }).click();
    await page.getByRole('menuitem', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await login(new RegExp(`/comparecientes/${id}$`));
    await expect(page.getByLabel(/Razón social/)).toHaveValue(edited);
    await expect(page.locator('input[name="rfc"]')).toHaveValue(rfc);
    await expect(page.getByRole('button', { name: 'Previsualizar ACTA QA SINTETICA.pdf' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Previsualizar CSF QA SINTETICA.pdf' })).toBeVisible();
    expect(await db.aiUsageEvent.count({ where: { organization_id } })).toBe(0);
  } finally {
    await page.close();
    await db.$disconnect();
  }
});
