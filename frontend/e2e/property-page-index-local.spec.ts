import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';
import { PDFDocument } from '../../backend/node_modules/pdf-lib/cjs/index.js';

const origin = 'http://127.0.0.1:5186';
const database = 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os';

test('Predios: Chrome consulta el índice persistente y permite elegir una página sin enviar el PDF', async ({ page, baseURL }) => {
  expect(process.env.PRAVIA_PROPERTY_INDEX_BROWSER_QA).toBe('1');
  expect(baseURL).toBe(origin);
  expect(await (await page.request.get(`${origin}/api/health`)).json()).toMatchObject({ database_mode: 'local', storage_mode: 'local' });
  const db = new PrismaClient({ datasourceUrl: database });
  const password = `Qa!${randomBytes(24).toString('hex')}`;
  const suffix = randomUUID().slice(0, 8);
  const apodo = `QA PREDIO ${suffix}`.toUpperCase();
  try {
    const org = await db.organization.create({ data: { name: `ÍNDICE PREDIO QA ${suffix}` } });
    const user = await db.user.create({ data: { email: `indice-predio-${suffix}@pravia.test`, nombre: 'QA', apellido: 'Predio',
      password_hash: await bcrypt.hash(password, 10), rol: 'DIRECCION', activo: true, requires_password_change: false } });
    await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
    await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
    await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
    await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'Correo electrónico' }).fill(user.email);
    await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(password);
    const login = page.waitForResponse(item => item.url().endsWith('/auth/login') && item.request().method() === 'POST');
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    const { access_token } = await (await login).json();
    expect(typeof access_token).toBe('string');
    const headers = { Authorization: `Bearer ${access_token}` };
    await page.waitForURL('**/mi-dia');
    const created = await page.request.post(`${origin}/api/predios`, { headers, data: { apodo, folio_real: '008771' } });
    expect(created.status()).toBe(201);
    const { data: property } = await created.json();
    const pdf = await PDFDocument.create();
    for (let n = 1; n <= 6; n++) pdf.addPage().drawText(`Folio real: ${n === 6 ? '008771' : '009915'}. Departamento A-${n}. Superficie segun escritura sintetica.`, { x: 30, y: 680, size: 12 });
    const buffer = Buffer.from(await pdf.save());
    const fileName = 'Escritura_sintetica_QA.pdf';
    const upload = await page.request.post(`${origin}/api/predios/${property.id}/documentos`, { headers, multipart: { tipo: 'ANTECEDENTE', file: { name: fileName, mimeType: 'application/pdf', buffer } } });
    expect(upload.status()).toBe(201);
    const { data: updated } = await upload.json();
    const sourceId = updated.documentos[0].documento_id;
    const endpoint = `${origin}/api/predios/${property.id}/documentos/${sourceId}/indice`;
    expect((await page.request.post(endpoint, { headers, data: {} })).status()).toBe(200);
    await page.goto(`/predios/${property.id}`);
    await expect(page.getByRole('heading', { name: apodo })).toBeVisible();
    const consult = async () => {
      await page.getByRole('checkbox', { name: fileName }).check();
      await page.getByRole('button', { name: 'Consultar índice local del PDF' }).click();
    };
    await consult();
    const panel = page.getByRole('region', { name: 'Índice local del PDF' });
    await expect(panel.getByText('5 de 6 páginas procesadas · Lectura parcial')).toBeVisible();
    await panel.getByRole('button', { name: 'Continuar indexación' }).click();
    await expect(panel.getByText('6 de 6 páginas procesadas · Lectura completa')).toBeVisible();
    await page.reload();
    await consult();
    await expect(panel.getByText('6 de 6 páginas procesadas · Lectura completa')).toBeVisible();
    await panel.getByRole('searchbox').fill('008771');
    await panel.getByRole('button', { name: 'Buscar', exact: true }).click();
    const folio = panel.getByRole('listitem').filter({ hasText: 'Coincide con un identificador de la ficha' });
    const range = page.getByPlaceholder('Ej. 4-6, 9');
    await expect(range).toHaveValue('');
    await folio.getByRole('button', { name: 'Incluir página 6' }).click();
    await expect(range).toHaveValue('6');
    await page.setViewportSize({ width: 375, height: 812 });
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await db.predioIndicePagina.count({ where: { documento_id: sourceId, source_sha256: createHash('sha256').update(buffer).digest('hex') } })).toBe(6);
    expect(await db.aiUsageEvent.count({ where: { organization_id: org.id } })).toBe(0);
    expect((await db.predio.findUniqueOrThrow({ where: { id: property.id } })).version).toBe(property.version);
  } finally { await db.$disconnect(); }
});
