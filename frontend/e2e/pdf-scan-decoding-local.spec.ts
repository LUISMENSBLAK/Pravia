import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { PrismaClient } from '../../backend/node_modules/@prisma/client/default.js';
import bcrypt from '../../backend/node_modules/bcryptjs/index.js';

// Never persist images, private HTTP bodies, or credentials in test artifacts.
test.use({ screenshot: 'off', trace: 'off', video: 'off' });

const qaDb = 'postgresql://qa@127.0.0.1:55643/pravia_predio_draft_qa?schema=pravia_os';
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const originalSamples = [
  { category: 'PASAPORTE', filename: process.env.PRAVIA_PDF_SCAN_QA_PASSPORT, pages: 1 },
  { category: 'CONSTANCIA_FISCAL', filename: process.env.PRAVIA_PDF_SCAN_QA_CSF, pages: 2 },
  { category: 'ACTA_NACIMIENTO', filename: process.env.PRAVIA_PDF_SCAN_QA_BIRTH, pages: 1 },
];
const productionCsp = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8')
  .match(/^\s*Content-Security-Policy:\s*(.+)$/m)?.[1];

async function syntheticScanPdf() {
  // 64×64 synthetic bitmap: solid 32×32 centered square, white margins;
  // the strip was encoded locally as TIFF Group 4 and contains no source data.
  const fax = Buffer.from('JqB4b/////yC43////////////////////+P////8AEAEA==', 'base64');
  // The same square encoded as a lossless raw JPEG 2000 codestream.
  const jpx = Buffer.from('/0//UQApAAAAAABAAAAAQAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAAAAABBwEB/1IADAAAAAEABQQEAAH/XAATQEBISFBISFBISFBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAGsAAH/k9+AMArUUPVdf8/AFn4A0fgCgA+7p+vaD7hjdF43EIVJZkXPwE5+AnB9QiAJ4/vvxFwknwHPDKCtDoyKiNNfHP1/zcflKcfd3OfBKZDH2NKHVRF4gu1pMY7ByAv147k/GYCnz8B+fgQQ+0TAGcqpoxdAK/H+IIIgc/zlPrS7y3LHakntJ7Sei5fyjyDdDZZdjkw5o/Arr6lH+3fYGPgVdfnBL6uJV/lJAZx/FfMWYUVYcLFQbIOJOHA5W+0jP8/Arn4FEPtFQHLTWvtbYEp7wJiAVtkxFQSCnv33tO9u7ZCrlgfIFKnRJGb0l7GRsjyL/38uQtze8OI8YzcVaj7+2MejqhsxEwHAiCswyTGlQ4otW3YEROFdBSbvJMujAg2RZJPsA7vtS8D5WKJKARu8z8C+fgWQ+0MAtaAAmDzm2eLyMT7csFFSa5rLDFHH4SKgOSSwbDWzT7bvN83xulVFbdgElHIrbr+WOKfabImdS5go3MnlgmyKF5F/BUhF/MXrVnKhGd/9U1R2u4Tuqu9y27qrv5QD/DpdP5uDExtij//Z', 'base64');
  const doc = await PDFDocument.create();
  for (const [bytes, options] of [
    [fax, { BitsPerComponent: 1, Filter: 'CCITTFaxDecode', DecodeParms: { K: -1, Columns: 64, Rows: 64, BlackIs1: false } }],
    [jpx, { BitsPerComponent: 8, Filter: 'JPXDecode' }],
  ] as const) {
    const page = doc.addPage([512, 512]);
    const image = doc.context.register(doc.context.stream(bytes, {
      Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray', Width: 64, Height: 64, ...options,
    }));
    page.node.setXObject(doc.context.obj('Scan'), image);
    page.node.addContentStream(doc.context.register(doc.context.stream('q 512 0 0 512 0 0 cm /Scan Do Q')));
  }
  return Buffer.from(await doc.save());
}

for (const originals of [false, true]) {
  test(`PF-02 · ${originals ? 'originales escaneados JBIG2' : 'escaneo sintético Group 4 y JPEG 2000'}: decodificación y bytes intactos`, async ({ browser, request }, testInfo) => {
    test.skip(process.env.PRAVIA_PDF_SCAN_QA !== '1' || (originals && originalSamples.some(sample => !sample.filename)), 'Requiere QA local explícito y, para originales, rutas privadas.');
    const baseURL = new URL(String(testInfo.project.use.baseURL)).origin;
    expect(['http://127.0.0.1:5186', 'http://127.0.0.1:5187']).toContain(baseURL);
    expect(process.env.PRAVIA_E2E_LOCAL_DATABASE_URL).toBe(qaDb);
    expect(productionCsp).toBeTruthy();
    const health = await request.get('/api/health');
    expect(await health.json()).toMatchObject({ api: 'ok', database_mode: 'local', storage_mode: 'local' });

    const db = new PrismaClient({ datasourceUrl: qaDb });
    const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 }, serviceWorkers: 'block' });
    const decoderErrors: string[] = [];
    const decodedAssets: Array<{ pathname: string; status: number }> = [];
    page.on('console', message => {
      if (/Jbig2Error|failed to initialize|ignoring XObject|#getJsModule|#instantiateWasm/i.test(message.text())) decoderErrors.push(message.text());
    });
    page.on('response', response => {
      const { pathname } = new URL(response.url());
      if (/\/(?:jbig2|openjpeg)_nowasm_fallback\.js$/.test(pathname)) decodedAssets.push({ pathname, status: response.status() });
    });
    await page.route(/^https?:/, async route => {
      const req = route.request();
      const target = new URL(req.url());
      if (target.origin !== baseURL) return route.abort();
      // Vite dev injects an inline React HMR preamble; the built app does not.
      if (target.port !== '5187') return route.continue();
      if (req.resourceType() !== 'document' && !/\/pdf\.worker[^/]*\.mjs$/.test(target.pathname)) return route.continue();
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': productionCsp! } });
    });
    try {
      const suffix = randomUUID();
      const organization = await db.organization.create({ data: { name: `PDF RASTER QA ${suffix}` } });
      const email = `qa-pdf-raster-${suffix}@pravia.test`, password = `QA!${randomBytes(24).toString('hex')}`;
      const user = await db.user.create({ data: { email, password_hash: await bcrypt.hash(password, 10), nombre: 'QA', apellido: 'PDF',
        rol: 'DIRECCION', activo: true, requires_password_change: false } });
      await db.organizationMembership.create({ data: { organization_id: organization.id, user_id: user.id, rol: 'DIRECCION' } });
      await db.tenantEntitlement.create({ data: { organization_id: organization.id, included_storage_bytes: 33554432n, total_storage_capacity_bytes: 33554432n } });
      await db.tenantStorageUsage.create({ data: { organization_id: organization.id } });
      await page.goto('/login');
      await page.getByLabel('Correo electrónico').fill(email);
      await page.getByLabel('Contraseña', { exact: true }).fill(password);
      const login = page.waitForResponse(response => response.url() === `${baseURL}/api/auth/login` && response.request().method() === 'POST');
      await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
      const logged = await login;
      expect(logged.status()).toBe(200);
      const actor = await logged.json();
      expect(actor.user.organization.id).toBe(organization.id);
      await expect(page).toHaveURL(/\/mi-dia$/);
      const headers = { Authorization: `Bearer ${actor.access_token}` };
      const created = await request.post('/api/comparecientes/persona-fisica', { headers, data: { nombre: 'QA ESCANEO LOCAL' } });
      expect(created.status()).toBe(201);
      const id = (await created.json()).data.compareciente.id as string;
      const documents = originals ? await Promise.all(originalSamples.map(async ({ category, filename, pages }, index) => ({
        category, name: `QA-original-${index + 1}.pdf`, pages,
        bytes: await readFile(filename!),
      }))) : [{ category: 'OTROS', name: 'QA-patron-escaneos.pdf', pages: 2, bytes: await syntheticScanPdf() }];
      for (const document of documents) {
        const uploaded = await request.post(`/api/comparecientes/${id}/documentos`, {
          headers, multipart: { categoria: document.category, vigencia: 'VIGENTE', file: {
            name: document.name, mimeType: 'application/pdf', buffer: document.bytes,
          } },
        });
        expect(uploaded.status()).toBe(201);
        const master = (await uploaded.json()).data.docMaster;
        const original = await request.get(`/api/comparecientes/${id}/documentos/${master.id}/descargar`, { headers });
        expect(original.status()).toBe(200);
        expect(sha(await original.body())).toBe(sha(document.bytes));
        if (!originals) await db.comparecienteDatoFuente.create({ data: {
          organization_id: organization.id, compareciente_id: id, documento_id: master.id, campo: 'nombre',
          estado: 'CONFIRMADO', valor_detectado: 'QA ESCANEO LOCAL', valor_confirmado: 'QA ESCANEO LOCAL',
          fragmento_fuente: 'Evidencia QA sintética', pagina: 2, confianza: 'LECTURA_CLARA',
          confirmado_por_id: user.id, confirmado_at: new Date(),
        } });
      }
      await page.goto(`/comparecientes/${id}`);
      if (!originals) {
        for (const viewport of [{ width: 1366, height: 900 }, { width: 375, height: 760 }]) {
          await page.setViewportSize(viewport);
          const source = page.getByRole('button', { name: /Abrir fuente de Nombre\(s\): QA-patron-escaneos\.pdf, página 2/ });
          await expect(source).toBeVisible();
          await source.focus();
          await page.keyboard.press('Enter');
          const dialog = page.getByRole('dialog', { name: documents[0].name });
          await expect(dialog.getByText('2 / 2')).toBeVisible();
          const atSource = dialog.getByLabel(`Página 2 de ${documents[0].name}`, { exact: true });
          await expect(atSource).toHaveAttribute('data-preview-loaded', 'true');
          await expect(atSource).toBeInViewport({ ratio: .15 });
          await page.keyboard.press('Escape');
          await expect(dialog).toHaveCount(0);
          await expect(source).toBeFocused();
        }
      }
      for (const document of documents) {
        await page.getByRole('button', { name: `Previsualizar ${document.name}`, exact: true }).click();
        const dialog = page.getByRole('dialog', { name: document.name });
        const canvases = dialog.locator('canvas[data-preview-loaded=true]');
        await expect(canvases).toHaveCount(document.pages, { timeout: 30_000 });
        const first = canvases.first();
        const width = await first.evaluate(canvas => (canvas as HTMLCanvasElement).width);
        if (!originals) {
          for (const pageCanvas of await canvases.all()) {
            const pixels = await pageCanvas.evaluate(element => {
              const canvas = element as HTMLCanvasElement;
              const ctx = canvas.getContext('2d')!;
              const sample = (x: number, y: number) => ctx.getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1).data[0];
              return { center: sample(.5, .5), margin: sample(.1, .1) };
            });
            expect(Math.abs(pixels.center - pixels.margin)).toBeGreaterThan(220);
          }
        } else {
          // Don't export private pixels: check only that each page has both ink and background.
          for (const canvas of await canvases.all()) {
            const hasInk = await canvas.evaluate(element => {
              const source = element as HTMLCanvasElement;
              const thumb = window.document.createElement('canvas');
              thumb.width = thumb.height = 96;
              const ctx = thumb.getContext('2d')!;
              ctx.drawImage(source, 0, 0, 96, 96);
              const pixels = ctx.getImageData(0, 0, 96, 96).data;
              let dark = 0, light = 0;
              for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i] < 160) dark++;
                if (pixels[i] > 230) light++;
              }
              return dark > 20 && light > 20;
            });
            expect(hasInk).toBe(true);
          }
        }
        await dialog.getByRole('button', { name: 'Aumentar zoom' }).click();
        await dialog.getByRole('button', { name: 'Aumentar zoom' }).click();
        await expect.poll(() => first.evaluate(canvas => (canvas as HTMLCanvasElement).width)).toBeGreaterThan(width);
        await dialog.getByRole('button', { name: 'Cerrar vista previa', exact: true }).click();
      }
      expect(decoderErrors).toEqual([]);
      expect(decodedAssets.every(asset => asset.status === 200)).toBe(true);
      expect(decodedAssets.some(asset => asset.pathname.endsWith('/jbig2_nowasm_fallback.js'))).toBe(true);
      if (!originals) expect(decodedAssets.some(asset => asset.pathname.endsWith('/openjpeg_nowasm_fallback.js'))).toBe(true);
    } finally {
      await page.close();
      await db.$disconnect();
    }
  });
}
