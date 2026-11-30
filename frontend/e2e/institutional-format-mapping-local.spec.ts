import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';
import { Document, Packer, Paragraph } from '../../backend/node_modules/docx/dist/index.cjs';
import JSZip from '../../backend/node_modules/jszip/lib/index.js';

const origin = 'http://127.0.0.1:5186';
const dbUrl = 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os';
const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

for (const individual of [false, true]) test(`formato de banco propio ${individual ? 'por titular' : 'por expediente'}: selección, generación, vista, descarga y recarga en Chrome`, async ({ page, baseURL }) => {
  expect(baseURL).toBe(origin);
  expect(process.env.PRAVIA_INSTITUTION_FORMAT_BROWSER_QA).toBe('1');
  const health = await page.request.get(`${origin}/api/health`);
  expect(await health.json()).toMatchObject({ database_mode: 'local', storage_mode: 'local', database: 'ok', storage: 'ok' });
  const db = new PrismaClient({ datasourceUrl: dbUrl });
  const password = `Qa!${randomBytes(24).toString('hex')}`;
  const suffix = randomUUID().slice(0, 8);
  try {
    const org = await db.organization.create({ data: { name: `Navegador QA formato ${suffix}` } });
    const user = await db.user.create({ data: { nombre: 'QA', apellido: 'Formato', rol: 'DIRECCION', activo: true, requires_password_change: false,
      email: `banco-browser-${suffix}@pravia.test`, password_hash: await bcrypt.hash(password, 10) } });
    await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION', status: 'ACTIVE' } });
    await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
    await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
    const caseRecord = await db.expediente.create({ data: { organization_id: org.id, creador_id: user.id, abogado_id: user.id, numero_pravia: `EXP-QA-BROWSER-${suffix}` } });
    const subjects: Array<{ label: string; rfc: string; relationId: string }> = [];
    if (individual) {
      const role = await db.caracterCompareciente.create({ data: { organization_id: org.id, clave: `QA_BANCO_${suffix}`, nombre: 'Titular sintético' } });
      for (const [label, prefix] of [['QA TITULAR ALFA', 'QAFA010101'], ['QA TITULAR BETA', 'QAFB020202']]) {
        const rfc = prefix + suffix.slice(0, 3).toUpperCase();
        const person = await db.compareciente.create({ data: { organization_id: org.id, creado_por_id: user.id, nombre_busqueda: label, tipo_persona: 'FISICA' } });
        await db.personaFisica.create({ data: { organization_id: org.id, compareciente_id: person.id, nombre: label, nombre_completo_calculado: label, rfc } });
        const relation = await db.expedienteCompareciente.create({ data: { organization_id: org.id, expediente_id: caseRecord.id, compareciente_id: person.id, caracter_id: role.id, creado_por_id: user.id } });
        subjects.push({ label, rfc, relationId: relation.id });
      }
    }
    const requestedLabel = `Anexo sintético QA ${suffix}`;
    const bank = `Banco ficticio QA ${suffix}`;
    await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'Correo electrónico' }).fill(user.email);
    await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(password);
    const login = page.waitForResponse(response => response.url().endsWith('/auth/login') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    const loginResponse = await login;
    expect(loginResponse.status()).toBe(200);
    const auth = await loginResponse.json();
    expect(typeof auth.access_token).toBe('string');
    await page.waitForURL('**/mi-dia');
    const headers = { Authorization: `Bearer ${auth.access_token}` };
    const settings = `${origin}/api/settings/catalogs`;
    const institution = await page.request.post(`${settings}/institutions`, { headers, data: { nombre: bank, tipo: 'BANCO' } });
    expect(institution.status()).toBe(201);
    const bankId = (await institution.json()).data.id;
    const original = await Packer.toBuffer(new Document({ sections: [{ children: [
      new Paragraph(individual ? 'EJEMPLAR SINTÉTICO SIN VALIDEZ. Titular: {{titular}} | {{rfc}}.' : 'EJEMPLAR SINTÉTICO SIN VALIDEZ. Expediente: {{numero}}.'),
    ] }] }));
    const upload = await page.request.post(`${settings}/artifacts`, { headers, multipart: {
      metadata: JSON.stringify({ nombre: requestedLabel, tipo: 'FORMATO', propietario_tipo: 'INSTITUCION', institucion_id: bankId, activo: false }),
      file: { name: 'Formato_Bancario_Sintetico.docx', mimeType: docx, buffer: original },
    } });
    expect(upload.status()).toBe(201);
    const artifact = (await upload.json()).data;
    const label = String(artifact.nombre);
    const originalVersion = artifact.versiones[0];
    expect(originalVersion.checksum_sha256).toBe(sha(original));
    await page.goto('/configuracion/plantillas-formatos');
    await page.getByRole('button', { name: new RegExp(bank, 'i') }).click();
    await page.getByRole('button', { name: /DOCUMENTO PARA LLENADO.*Formatos/ }).click();
    const catalogCard = page.locator('article').filter({ has: page.getByRole('heading', { name: label, exact: true }) });
    await catalogCard.getByRole('button', { name: 'Conectar a módulos' }).click();
    const mapping = page.getByRole('dialog', { name: `Destinos funcionales · ${label}` });
    await mapping.getByRole('checkbox', { name: 'Documento genérico del expediente' }).check();
    const fields = individual ? [['titular', 'nombre_busqueda'], ['rfc', 'rfc']] : [['numero', 'expediente.numero_pravia']];
    for (const [index, [variable, source]] of fields.entries()) {
      await mapping.getByRole('button', { name: 'Agregar correspondencia' }).click();
      const field = mapping.getByRole('group', { name: `Correspondencia ${index + 1}` });
      await field.getByLabel('Variable o campo del archivo').fill(variable);
      await field.getByLabel('Dato de PRAVIA').selectOption(source);
    }
    await mapping.getByRole('button', { name: 'Aplicar mapeo al borrador' }).click();
    const configuration = page.waitForResponse(item => item.url().endsWith(`/artifacts/${artifact.id}/functional-destinations`) && item.request().method() === 'PUT');
    await mapping.getByRole('button', { name: 'Guardar conexiones' }).click();
    expect((await configuration).status()).toBe(200);
    await expect(mapping).toHaveCount(0);
    const activation = page.waitForResponse(item => item.url().endsWith(`/artifacts/${artifact.id}`) && item.request().method() === 'PATCH');
    await catalogCard.getByRole('button', { name: 'Activar', exact: true }).click();
    expect((await activation).status()).toBe(200);
    await page.goto(`/expedientes/${caseRecord.id}#plantillas`);
    const manual = page.getByRole('region', { name: 'Selección manual de formatos' });
    await expect(manual.getByRole('checkbox', { name: new RegExp(label) })).toHaveCount(0);
    await page.getByLabel('Instituciones aplicables').selectOption(bankId);
    await page.getByLabel('Motivo del cambio de instituciones').fill('Seleccionar un banco propio para la prueba');
    await page.getByRole('button', { name: 'Guardar instituciones' }).click();
    if (individual) {
      for (const subject of subjects) {
        await manual.getByLabel('Sujeto del formato').selectOption(subject.relationId);
        await manual.getByRole('checkbox', { name: new RegExp(label) }).check();
        await manual.getByLabel('Motivo de la selección de formatos').fill('Asignar el anexo únicamente al titular seleccionado');
        const selection = page.waitForResponse(item => item.url().endsWith('/plantillas-formatos/seleccion') && item.request().method() === 'PUT');
        await manual.getByRole('button', { name: 'Guardar formatos aplicables' }).click();
        expect((await selection).status()).toBe(200);
        await page.reload();
      }
      const cardFor = (subject: typeof subjects[number]) => page.locator('article').filter({ has: page.getByRole('heading', { name: label, exact: true }) }).filter({ hasText: subject.label });
      for (const subject of subjects) {
        const card = cardFor(subject);
        const other = subjects.find(candidate => candidate.relationId !== subject.relationId)!;
        await card.getByRole('button', { name: 'Generar', exact: true }).click();
        const response = page.waitForResponse(item => item.url().endsWith('/generar') && item.request().method() === 'POST');
        await page.getByRole('button', { name: 'Generar borrador', exact: true }).click();
        const created = await response;
        expect(created.ok()).toBe(true);
        const generated = await created.json();
        await card.getByRole('button', { name: 'Ver documento' }).click();
        const viewer = page.getByRole('dialog');
        await expect(viewer.locator('[data-preview-loaded="true"]')).toBeVisible({ timeout: 45_000 });
        await expect(viewer.getByText(new RegExp(subject.label))).toBeVisible();
        const downloading = page.waitForEvent('download');
        await viewer.getByRole('button', { name: /^Descargar / }).click();
        const bytes = await readFile((await (await downloading).path())!);
        const stored = await db.documento.findUniqueOrThrow({ where: { id: generated.document_id } });
        expect(sha(bytes)).toBe(stored.checksum_sha256);
        const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
        expect(xml).toContain(subject.label);
        expect(xml).toContain(subject.rfc);
        expect(xml).not.toContain(other.label);
        expect(xml).not.toContain(other.rfc);
        await viewer.getByRole('button', { name: 'Cerrar vista previa' }).click();
      }
      await page.reload();
      for (const subject of subjects) await expect(cardFor(subject).getByRole('button', { name: 'Ver documento' })).toBeVisible();
      expect((await db.catalogoArtefactoVersion.findUniqueOrThrow({ where: { id: originalVersion.id } })).checksum_sha256).toBe(sha(original));
      return;
    }
    await manual.getByRole('checkbox', { name: new RegExp(label) }).check();
    await manual.getByLabel('Motivo de la selección de formatos').fill('Asignar el formato de prueba a todo el expediente');
    await manual.getByRole('button', { name: 'Guardar formatos aplicables' }).click();
    const card = page.locator('article').filter({ has: page.getByRole('heading', { name: label, exact: true }) });
    await card.getByRole('button', { name: 'Generar', exact: true }).click();
    const response = page.waitForResponse(item => item.url().endsWith('/generar') && item.request().method() === 'POST');
    await page.getByRole('button', { name: 'Generar borrador', exact: true }).click();
    const created = await response;
    expect([200, 201], await created.text()).toContain(created.status());
    const generated = await created.json();
    await card.getByRole('button', { name: 'Ver documento' }).click();
    const viewer = page.getByRole('dialog', { name: `${label}.docx` });
    await expect(viewer.locator('[data-preview-loaded="true"]')).toBeVisible({ timeout: 45_000 });
    await expect(viewer.getByText(new RegExp(caseRecord.numero_pravia))).toBeVisible();
    const save = page.waitForEvent('download');
    await viewer.getByRole('button', { name: /^Descargar / }).click();
    const bytes = await readFile((await (await save).path())!);
    const stored = await db.documento.findUniqueOrThrow({ where: { id: generated.document_id } });
    expect(sha(bytes)).toBe(stored.checksum_sha256);
    expect(await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string')).toContain(caseRecord.numero_pravia);
    await page.reload();
    await expect(card.getByRole('button', { name: 'Ver documento' })).toBeVisible();
    expect((await db.catalogoArtefactoVersion.findUniqueOrThrow({ where: { id: originalVersion.id } })).checksum_sha256).toBe(sha(original));
  } finally { await db.$disconnect(); }
});
