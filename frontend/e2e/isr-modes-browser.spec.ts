import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('ISR: cinco modalidades visibles, accesibles y persistencia de captura al alternar', async ({ page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
  const origin = new URL(baseURL!).origin;
  await page.route(url => url.origin === origin && url.pathname.startsWith('/api/'), route => route.fulfill({ json: { data: [], count: 0 } }));
  await page.goto('/calculo-isr/fixture?fixture=result&visual=1');
  const modes = page.getByRole('group', { name: 'Tipo de cálculo' });
  const radios = modes.getByRole('radio');
  await expect(radios).toHaveCount(5);
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const bounds = await modes.evaluate(element => ({ start: element.getBoundingClientRect().left, end: element.getBoundingClientRect().right, width: window.innerWidth, scroll: element.scrollWidth, client: element.clientWidth }));
    expect(bounds.start).toBeGreaterThanOrEqual(0);
    expect(bounds.end).toBeLessThanOrEqual(bounds.width + 1);
    expect(bounds.scroll).toBeLessThanOrEqual(bounds.client + 1);
    for (const radio of await radios.all()) await expect(radio).toBeVisible();
  }
  await modes.getByRole('radio', { name: /Excedente de terreno/i }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(modes.getByRole('radio', { name: /Sólo adquisición/i })).toBeChecked();
  await expect(page.getByRole('heading', { name: 'Enajenantes' })).toHaveCount(0);
  await expect(page.getByLabel('Supuesto de adquisición')).toBeVisible();
  await modes.getByRole('radio', { name: /diferente fecha/i }).check();
  await expect(page.getByLabel('Valor de enajenación terreno')).toHaveValue('1200000.00');
  await expect(page.getByLabel('Costo construcción')).toHaveValue('450000.00');
  const agrarian = page.getByRole('group', { name: /Primera transmisión agraria/ });
  await agrarian.getByLabel('Revisar exención agraria').check();
  await agrarian.getByLabel('Tipo de derecho que se transmite').selectOption('PARCELA_DOMINIO_PLENO');
  await expect(agrarian.getByRole('option', { name: 'Exención acreditada' })).toHaveAttribute('disabled', '');
  const width = await agrarian.evaluate(element => ({ end: element.getBoundingClientRect().right, viewport: window.innerWidth, scroll: element.scrollWidth, client: element.clientWidth }));
  expect(width.end).toBeLessThanOrEqual(width.viewport + 1);
  expect(width.scroll).toBeLessThanOrEqual(width.client + 1);
  await agrarian.getByLabel('Revisar exención agraria').uncheck();
  await modes.getByRole('radio', { name: /Excedente de terreno/i }).check();
  await expect(page.getByLabel('Área cubierta habitacional (m²)')).toBeVisible();
  await expect(page.getByLabel(/Analizar exención de casa habitación/)).not.toBeChecked();
});
