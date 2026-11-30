import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const origin = 'http://127.0.0.1:5186';
type Fixture = { expedienteId: string; obligationId: string; layout: string };
const manifestPath = process.env.PRAVIA_PLD_BROWSER_MANIFEST;

test('las diez modalidades PLD se validan, generan, consultan y descargan sin presentarlas', async ({ page, baseURL }) => {
  expect(process.env.PRAVIA_PLD_BROWSER_QA).toBe('1');
  expect(baseURL).toBe(origin);
  expect(await (await page.request.get(`${origin}/api/health`)).json()).toMatchObject({ environment: 'test', database_mode: 'local', storage_mode: 'local' });
  if (!manifestPath || !/^\/tmp\/pravia-pld-browser\.[A-Za-z0-9]+\/h6-browser\.json$/.test(manifestPath)) throw new Error('Provide the synthetic QA manifest.');
  expect((await stat(manifestPath)).mode & 0o777).toBe(0o600);
  const { email, password, cases } = JSON.parse(await readFile(manifestPath, 'utf8')) as { email: string; password: string; cases: Fixture[] };
  expect(new Set(cases.map(item => item.layout)).size).toBe(10);
  if (!/^qa-pld-[\da-f-]{36}@pravia\.test$/.test(email) || !/^QA![\da-f]{48}$/.test(password)) throw new Error('Only synthetic QA credentials are accepted.');
  await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Correo electrónico' }).fill(email);
  await page.getByRole('textbox', { name: 'Contraseña', exact: true }).fill(password);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await page.waitForURL('**/mi-dia');

  for (const { expedienteId, obligationId, layout } of cases) await test.step(layout, async () => {
    await page.goto(`/expedientes/${expedienteId}#cumplimiento`);
    const workspace = page.getByRole('region', { name: 'Avisos / Declaraciones' });
    await expect(workspace.getByRole('button', { name: 'Validar ficha' })).toBeEnabled();
    await workspace.getByRole('button', { name: 'Validar ficha' }).click();
    await expect(workspace.getByText('Ficha validada y congelada.')).toBeVisible();
    const response = page.waitForResponse(item => item.url().endsWith(`/avisos/${obligationId}/productos`) && item.request().method() === 'POST');
    await workspace.getByRole('button', { name: 'Generar producto' }).click();
    const created = await response;
    expect(created.ok()).toBe(true);
    const { data: product } = await created.json();
    expect(product.checksum).toMatch(/^[\da-f]{64}$/);
    await expect(workspace.getByText('Producto oficial generado; aún no está presentado.')).toBeVisible();
    await expect(workspace.getByRole('button', { name: 'Registrar presentación' })).toBeDisabled();
    await workspace.getByRole('button', { name: 'Vista previa' }).click();
    await expect(workspace.getByLabel('Contenido del archivo verificado')).toContainText('<instrumento_publico>QA0001</instrumento_publico>');
    await page.reload();
    await expect(workspace.getByText('No registrada', { exact: true })).toBeVisible();
    const downloading = page.waitForEvent('download');
    await workspace.getByRole('button', { name: 'Descargar archivo' }).click();
    const file = await downloading;
    expect(file.suggestedFilename()).toMatch(/\.xml$/i);
    expect(createHash('sha256').update(await readFile((await file.path())!)).digest('hex')).toBe(product.checksum);
    await expect(workspace.getByText('No registrada', { exact: true })).toBeVisible();
  });
});
