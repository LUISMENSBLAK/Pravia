import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';
import { Document, Packer, Paragraph } from '../../backend/node_modules/docx/dist/index.cjs';
import JSZip from 'jszip';

const origin = 'http://127.0.0.1:5186';
const database = 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os';

test('proyección asistida falla cerrada; el borrador editable y su revisión tienen ciclos independientes', async ({ page, baseURL }) => {
  expect(process.env.PRAVIA_PROJECT_GUARD_BROWSER_QA).toBe('1');
  expect(baseURL).toBe(origin);
  expect(await (await page.request.get(`${origin}/api/health`)).json()).toMatchObject({ database_mode: 'local', storage_mode: 'local' });
  const db = new PrismaClient({ datasourceUrl: database });
  const password = `Qa!${randomBytes(24).toString('hex')}`;
  const suffix = randomUUID().slice(0, 8);
  const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  try {
    const org = await db.organization.create({ data: { name: `PROYECCIÓN QA ${suffix}` } });
    const user = await db.user.create({ data: { email: `revision-proyecto-${suffix}@pravia.test`, nombre: 'QA', apellido: 'Proyecto',
      password_hash: await bcrypt.hash(password, 10), rol: 'DIRECCION', activo: true, requires_password_change: false } });
    await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
    await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
    await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
    const act = await db.tipoActo.create({ data: { organization_id: org.id, nombre: 'Compraventa sintética QA' } });
    const current = await db.expediente.create({ data: { organization_id: org.id, tipo_acto_id: act.id,
      numero_pravia: `EXP-QA-PROY-${suffix}`, creador_id: user.id, abogado_id: user.id } });
    await db.expedienteActo.create({ data: { organization_id: org.id, expediente_id: current.id, tipo_acto_id: act.id, created_by: user.id, origen: 'ADICIONAL' } });
    const fileName = 'Machote_sintetico_sin_validez.docx';
    const buffer = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('EJEMPLAR SINTÉTICO SIN VALIDEZ. Folio {{expediente.folio}}.'),
      new Paragraph('Superficie: {{inmueble.superficie}}. Cláusula de control.') ] }] }));
    await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'Correo electrónico' }).fill(user.email);
    await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(password);
    const login = page.waitForResponse(item => item.url().endsWith('/auth/login') && item.request().method() === 'POST');
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    const { access_token } = await (await login).json();
    expect(typeof access_token).toBe('string');
    let activeAuthorization = `Bearer ${access_token}`;
    page.on('response', (item) => {
      if (item.ok() && /\/api\/expedientes\//.test(item.url()) && item.request().headers().authorization) {
        activeAuthorization = item.request().headers().authorization;
      }
    });
    const requestHeaders = () => ({ Authorization: activeAuthorization });
    await page.waitForURL('**/mi-dia');
    await page.goto(`/expedientes/${current.id}#proyecto`);
    await expect(page.getByRole('heading', { name: 'Proyecto de escritura', exact: true })).toBeVisible({ timeout: 45_000 });
    const options = page.locator('#project-advanced-options');
    await options.locator('summary').first().click();
    await options.locator('input[type=file]').setInputFiles({ name: fileName, mimeType, buffer });
    await expect(page.getByText(`${fileName} · exclusivo para esta proyección`)).toBeVisible();
    await page.getByLabel(/Indicaciones para la proyección/).fill('Conserva la cláusula fija y marca como pendiente la superficie que no está acreditada.');
    const response = page.waitForResponse(item => item.url().endsWith('/proyecto/generar-desde-machote') && item.request().method() === 'POST');
    await page.getByRole('button', { name: 'PROYECTAR CON IA', exact: true }).click();
    const failed = await response;
    expect(await failed.json()).toMatchObject({ code: 'AI_OPERATION_DISABLED' });
    expect(failed.status()).toBe(409);
    await expect(page.getByRole('alert').filter({ hasText: 'La operación IA no está disponible.' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Proyecto generado' })).toHaveCount(0);
    expect(await db.documento.count({ where: { expediente_id: current.id } })).toBe(0);
    expect(await db.aiUsageEvent.count({ where: { organization_id: org.id } })).toBe(0);

    const endpoint = `${origin}/api/expedientes/${current.id}`;
    const supportingFile = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('EJEMPLAR SINTÉTICO SIN VALIDEZ. Fuente de prueba; no acredita superficie.')] }] }));
    const source = await page.request.post(`${endpoint}/documentos`, { headers: requestHeaders(), multipart: {
      carpeta: 'FUENTE_PROYECTO', categoria: 'PROYECTO', file: { name: 'Fuente_sintetica.docx', mimeType, buffer: supportingFile },
    } });
    expect(source.status(), `Carga de fuente QA: ${(await source.json()).code || 'sin código'}`).toBe(201);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Proyecto de escritura', exact: true })).toBeVisible();
    await options.locator('summary').first().click();
    await options.locator('input[type=file]').setInputFiles({ name: fileName, mimeType, buffer });
    await expect(page.getByText(`${fileName} · exclusivo para esta proyección`)).toBeVisible();
    const draftResponse = page.waitForResponse(item => item.url().endsWith('/proyecto/borrador-desde-machote') && item.request().method() === 'POST');
    await page.getByRole('button', { name: 'Generar borrador sin IA' }).click();
    const draft = await draftResponse;
    expect(draft.status()).toBe(201);
    const generated = await draft.json();
    expect(generated).toMatchObject({ pending_count: 1, version: { review_status: 'PENDING', es_version_final: false }, instructions_consumed: false });
    await page.getByRole('button', { name: 'Ver proyecto', exact: true }).click();
    const preview = page.getByRole('dialog', { name: generated.version.nombre_original });
    await expect(preview.getByText(/Cláusula de control/)).toBeVisible();
    await preview.getByRole('button', { name: 'Cerrar vista previa' }).click();
    const versionId = generated.version.id;
    const versionEndpoint = `${endpoint}/proyecto/versions/${versionId}`;
    const downloaded = await page.request.get(`${versionEndpoint}/descargar`, { headers: requestHeaders() });
    expect(downloaded.status()).toBe(200);
    const draftBytes = await downloaded.body();
    const sha = createHash('sha256').update(draftBytes).digest('hex');
    const document = await JSZip.loadAsync(draftBytes);
    const baseline = await JSZip.loadAsync(buffer);
    const xml = await document.file('word/document.xml')!.async('string');
    expect(xml).toContain(current.numero_pravia);
    expect(xml).toContain('Cláusula de control.');
    expect(xml).toContain('PENDIENTE:');
    expect(xml).toContain('w:highlight w:val="yellow"');
    expect(await document.file('word/styles.xml')!.async('string')).toBe(await baseline.file('word/styles.xml')!.async('string'));
    const repeated = await page.request.post(`${endpoint}/proyecto/borrador-desde-machote`, {
      headers: { ...requestHeaders(), 'Idempotency-Key': draft.request().headers()['idempotency-key'] },
      multipart: { file: { name: fileName, mimeType, buffer } },
    });
    expect(await repeated.json()).toMatchObject({ idempotent: true, version: { id: versionId } });
    const earlyApproval = await page.request.patch(versionEndpoint, { headers: requestHeaders(), data: { accion: 'MARCAR_FINAL' } });
    expect(earlyApproval.status()).toBe(409);
    expect(await earlyApproval.json()).toMatchObject({ code: 'PROJECT_REVIEW_REQUIRED_FOR_APPROVAL' });

    await page.reload();
    await expect(page.getByRole('status').filter({ hasText: 'Borrador sin revisión IA · Revisión pendiente' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Validar proyecto' })).toBeDisabled();
    const reviewResponse = page.waitForResponse(item => item.url().endsWith('/proyecto/analizar-ia') && item.request().method() === 'POST');
    await page.getByRole('button', { name: 'Revisar versión vigente con IA' }).click();
    const review = await reviewResponse;
    expect(review.status()).toBe(409);
    expect(await review.json()).toMatchObject({ code: 'AI_OPERATION_DISABLED' });
    await expect(page.getByRole('status').filter({ hasText: 'Revisión no disponible. El Word quedó intacto' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reintentar revisión con IA' })).toBeEnabled();
    await page.reload();
    await expect(page.getByRole('status').filter({ hasText: 'Borrador sin revisión IA · Revisión pendiente' })).toBeVisible();
    const afterReview = await page.request.get(`${versionEndpoint}/descargar`, { headers: requestHeaders() });
    expect(createHash('sha256').update(await afterReview.body()).digest('hex')).toBe(sha);
    expect(await db.documento.count({ where: { expediente_id: current.id, tipo: 'PROYECTO_ESCRITURA' } })).toBe(1);
    expect(await db.documento.count({ where: { expediente_id: current.id, tipo: 'REPORTE_IA_PROYECTO' } })).toBe(0);
    expect(await db.aiUsageEvent.count({ where: { organization_id: org.id } })).toBe(0);
  } finally { await db.$disconnect(); }
});
