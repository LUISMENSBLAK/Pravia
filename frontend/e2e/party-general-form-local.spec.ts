import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import JSZip from '../../backend/node_modules/jszip/lib/index.js';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';

const database = 'postgresql://qa@127.0.0.1:55643/pravia_predio_draft_qa?schema=pravia_os';
const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
test.use({ video: 'off', trace: 'off', screenshot: 'off' });

async function synthetic(phone = 'Revisar comprobante') {
  const zip = new JSZip();
  const lines = ['ANEXO 3: PRUEBA SIN VALIDEZ', 'Apellido paterno: PRUEBA', 'Nombre(s): ELENA', 'Datos generales',
    'Estado civil (Marital Status): Soltera', 'Correo electrónico: general.form@example.test', 'Celular: ' + phone];
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`);
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  return zip.generateAsync({ type: 'nodebuffer' });
}

for (const mode of ['synthetic','original','batch','retry']) {
  const original = mode === 'original' || mode === 'batch';
  test(`PF-03/PF-04/PF-09 · alta asistida · ${mode}`, async ({ browser, request }, info) => {
    const privatePath = process.env.PRAVIA_PF03_PRIVATE_DOCX;
    test.skip(process.env.PRAVIA_PF03_QA !== '1' || (original && !privatePath), 'Requiere QA local explícito y ruta privada para el original.');
    test.skip(mode === 'batch' && !process.env.PRAVIA_PF09_MANIFEST, 'Prueba optativa con seis originales seleccionados.');
    const baseURL = new URL(String(info.project.use.baseURL)).origin;
    expect(baseURL).toBe('http://127.0.0.1:5187');
    expect(process.env.PRAVIA_E2E_LOCAL_DATABASE_URL).toBe(database);
    expect(await (await request.get('/api/health')).json()).toMatchObject({ api: 'ok', database_mode: 'local', storage_mode: 'local' });
    const db = new PrismaClient({ datasourceUrl: database });
    const page = await browser.newPage({ baseURL, serviceWorkers: 'block' });
    await page.route(/^https?:/, route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
    try {
      const { id: organization_id } = await db.organization.create({ data: { name: 'Validación local de Anexo 3' } });
      const email = `qa-pf03-${randomUUID()}@pravia.test`, password = `QA!${randomBytes(24).toString('hex')}`;
      const user = await db.user.create({ data: { email, password_hash: await bcrypt.hash(password, 10),
        nombre: 'QA', apellido: 'Anexo', rol: 'DIRECCION', activo: true, requires_password_change: false } });
      await db.organizationMembership.create({ data: { organization_id, user_id: user.id, rol: 'DIRECCION' } });
      await db.tenantEntitlement.create({ data: { organization_id, included_storage_bytes: 16777216n, total_storage_capacity_bytes: 16777216n } });
      await db.tenantStorageUsage.create({ data: { organization_id } });
      await page.goto('/login');
      await page.getByLabel('Correo electrónico').fill(email);
      await page.getByLabel('Contraseña', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
      await expect(page).toHaveURL(/\/mi-dia$/);
      await page.goto('/comparecientes/nuevo');
      if (mode === 'retry') {
        const firstName = 'QA-correo.docx', secondName = 'QA-telefono.docx';
        const legalPhone = '5550100100';
        await page.locator('input[type=file]').setInputFiles([
          {name:firstName,mimeType,buffer:await synthetic()},
          {name:secondName,mimeType,buffer:await synthetic(legalPhone)},
        ]);
        await expect(page.getByRole('button',{name:`Previsualizar ${secondName}`})).toBeVisible();
        const pending = await db.cargaTemporalDocumento.findFirstOrThrow({where:{organization_id,nombre_original:secondName}});
        const sessionId = pending.alta_session_id!;
        const read = () => page.waitForResponse(item => new URL(item.url()).pathname.endsWith('/altas/'+sessionId+'/extraer') && item.request().method()==='POST');
        const clear = async() => {
          const cancelled=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/altas/'+sessionId)&&r.request().method()==='DELETE');
          await page.getByRole('button',{name:'Cancelar',exact:true}).click();
          expect((await cancelled).ok()).toBe(true);
        };
        try {
          // Simulate an integrity failure only on the synthetic second upload.
          await db.cargaTemporalDocumento.update({where:{id:pending.id},data:{sha256:'f'.repeat(64)}});
          try {
            const extraction=read();
            await page.getByRole('button',{name:'Extraer información con IA'}).click();
            const result=await extraction;
            expect(result.status()).toBe(200);
            expect(await result.json()).toMatchObject({procesados:1,reutilizados:0,errores:[{documento_id:pending.id}]});
            await expect(page.getByLabel('Correo electrónico',{exact:true})).toHaveValue('general.form@example.test');
          } finally {
            await db.cargaTemporalDocumento.update({where:{id:pending.id},data:{sha256:pending.sha256}});
          }
          const resumed=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/altas/'+sessionId)&&r.request().method()==='GET');
          await page.reload();
          expect((await resumed).ok()).toBe(true);
          expect((await (await resumed).json()).session.borrador_json).not.toHaveProperty('_ia_checkpoint_v1');
          await expect(page.getByLabel('Correo electrónico',{exact:true})).toHaveValue('general.form@example.test');
          await expect(page.getByRole('button',{name:`Abrir fuente de Correo electrónico: ${firstName}`})).toBeVisible();
          const retry=read();
          await page.getByRole('button',{name:'Reintentar extracción pendiente'}).click();
          const response=await retry;
          expect(response.status()).toBe(200);
          expect(await response.json()).toMatchObject({procesados:1,reutilizados:1,errores:[]});
          await expect(page.getByLabel('Teléfono',{exact:true})).toHaveValue(legalPhone);
          await expect(page.getByLabel('Correo electrónico',{exact:true})).toHaveValue('general.form@example.test');
        } finally { await clear(); }
        return;
      }
      if (mode === 'batch') {
        const files = JSON.parse(await readFile(process.env.PRAVIA_PF09_MANIFEST!, 'utf8')).documents as Array<{path:string}>;
        expect(files.length).toBe(6);
        const expected = ['ACTA_NACIMIENTO','GENERALES','COMPROBANTE_DOMICILIO','CONSTANCIA_FISCAL','CURP','PASAPORTE'];
        const uploads: Promise<{tipo_documento:string}>[] = [];
        let sessionId = '';
        page.on('response', r => {
          const hit = new URL(r.url()).pathname.match(/\/altas\/([^/]+)\/documentos$/);
          if (hit && r.request().method() === 'POST') { sessionId=hit[1]; uploads.push(r.json().then(body=>({tipo_documento: r.status() === 201 ? body.documento?.tipo_documento : 'HTTP '+r.status()}))); }
        });
        try {
          await page.locator('input[type=file]').setInputFiles(await Promise.all(files.map(async (file,i) => ({
            name: `original-${i+1}.${i===1?'docx':'pdf'}`, mimeType:i===1?mimeType:'application/pdf', buffer:await readFile(file.path),
          }))));
          await expect.poll(()=>uploads.length,{timeout:240000}).toBe(6);
          const categories=(await Promise.all(uploads)).map(d=>d.tipo_documento);
          expect(categories).toEqual(expected);
          await expect(page.getByRole('button',{name:/Previsualizar original-/})).toHaveCount(6);
          const stored=await db.cargaTemporalDocumento.findMany({where:{alta_session_id:sessionId,organization_id},orderBy:{nombre_original:'asc'},select:{tipo_documento:true,clasificacion_automatica:true}});
          expect(stored.map(d=>d.tipo_documento)).toEqual(expected);
          expect(stored.every(d=>d.clasificacion_automatica===true)).toBe(true);
        } finally {
          if (sessionId) {
            const cancelled=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/altas/'+sessionId)&&r.request().method()==='DELETE');
            await page.getByRole('button',{name:'Cancelar',exact:true}).click();
            expect((await cancelled).ok()).toBe(true);
          }
        }
        return;
      }
      const file = { name: 'QA-Anexo-privado.docx', mimeType, buffer: original ? await readFile(privatePath!) : await synthetic() };
      await page.locator('input[type=file]').setInputFiles(file);
      await expect(page.getByRole('button', { name: `Previsualizar ${file.name}` })).toBeVisible();
      const response = page.waitForResponse(item => /\/altas\/[^/]+\/(?:extraer|extraer-ia)$/.test(new URL(item.url()).pathname) && item.request().method() === 'POST');
      await page.getByRole('button', { name: 'Extraer información con IA' }).click();
      const extraction = await response;
      expect(extraction.status()).toBe(200);
      await expect(page.getByLabel('Estado civil', { exact: true })).toHaveValue('SOLTERO');
      const emailInput = page.getByLabel('Correo electrónico', { exact: true });
      expect(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(await emailInput.inputValue())).toBe(true);
      await expect(page.getByLabel('Teléfono', { exact: true })).toHaveValue('');
      const source = page.getByRole('button', { name: `Abrir fuente de Correo electrónico: ${file.name}`, exact: true });
      await source.click();
      await expect(page.getByRole('dialog', { name: file.name }).locator('[data-preview-loaded=true]')).toBeVisible();
      await page.keyboard.press('Escape');
      if (original) {
        const sessionId = new URL(extraction.url()).pathname.split('/').at(-2)!;
        const cancelled = page.waitForResponse(item => new URL(item.url()).pathname.endsWith(`/altas/${sessionId}`) && item.request().method() === 'DELETE');
        await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
        expect((await cancelled).ok()).toBe(true);
        await expect(page).toHaveURL(/\/comparecientes$/);
        const cleared = await db.comparecienteAltaSession.updateMany({ where: {
          id: sessionId, organization_id, usuario_id: user.id, estatus: 'CANCELADO',
        }, data: { borrador_json: {} } });
        expect(cleared.count).toBe(1);
        return;
      }
      await page.getByRole('button', { name: 'Registrar compareciente' }).click();
      await expect(page).toHaveURL(/\/comparecientes\/[a-f0-9-]{36}$/);
      await page.reload();
      await expect(page.getByLabel('Estado civil', { exact: true })).toHaveValue('SOLTERO');
      await expect(source).toBeVisible();
      const id = new URL(page.url()).pathname.split('/').at(-1)!;
      const audit = await db.comparecienteDatoFuente.findFirstOrThrow({ where: { compareciente_id: id, campo: 'correo', estado: 'CONFIRMADO' },
        select: { fragmento_fuente: true, valor_confirmado: true, documento: { select: { checksum_sha256: true } } } });
      expect(audit.documento?.checksum_sha256 === hash(file.buffer)).toBe(true);
      expect(Boolean(audit.valor_confirmado && audit.fragmento_fuente?.includes(audit.valor_confirmado))).toBe(true);
    } finally { await page.close(); await db.$disconnect(); }
  });
}
