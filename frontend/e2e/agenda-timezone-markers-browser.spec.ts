import { expect, test } from '@playwright/test';

test.use({ timezoneId: 'Europe/Madrid', serviceWorkers: 'block' });

test('indicadores: horario de México, reintento, posición y expiración en Chrome', async ({ page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('127.0.0.1');
  const event = { fecha_inicio: '2027-01-11T05:30:00Z', fecha_fin: '2027-01-11T05:59:00Z', estatus: 'ACTIVO', user_id: 'qa-user' };
  const requestRanges: Array<[string | null, string | null]> = [];
  let markerFailed = true;
  await page.route(url => url.origin === new URL(baseURL!).origin && url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: { id: 'qa-user', name: 'Usuario sintético', role: 'ADMINISTRACION', permissions: ['agenda.read', 'agenda.write'] } } });
    if (url.pathname === '/api/agenda/catalogos') return route.fulfill({ json: { catalogos: {
      usuarios: [], expedientes: [], comparecientes: [], tipos: [], timezone: 'America/Mexico_City', permisos: { gestionar_equipo: true, escribir: true },
    } } });
    if (url.pathname === '/api/agenda/tareas') return route.fulfill({ json: { tareas: [] } });
    if (url.pathname === '/api/agenda' && url.searchParams.get('mode') === 'markers') {
      const bounds: [string | null, string | null] = [url.searchParams.get('desde'), url.searchParams.get('hasta')];
      requestRanges.push(bounds);
      if (markerFailed) return route.fulfill({ status: 503, json: { error: 'Indisponibilidad sintética' } });
      return route.fulfill({ json: { eventos: bounds[0]! <= event.fecha_inicio && bounds[1]! >= event.fecha_inicio ? [event] : [] } });
    }
    if (url.pathname === '/api/agenda') return route.fulfill({ json: { eventos: [] } });
    return route.fulfill({ json: { data: [], count: 0 } });
  });

  await page.clock.install({ time: new Date('2026-12-01T04:30:00Z') });
  await page.goto('/agenda?date=2026-12-01');
  const calendar = page.getByRole('region', { name: 'Calendario mensual', exact: true });
  const retry = calendar.getByRole('button', { name: 'Reintentar indicadores' });
  await expect(retry).toBeVisible();
  await expect(calendar.getByRole('button', { name: /30 de noviembre/ })).toHaveAttribute('data-today', 'true');
  markerFailed = false;
  await retry.click();
  const marked = calendar.getByRole('button', { name: /10 de enero.*Con pendientes/ });
  await expect(marked).toBeVisible();
  expect(requestRanges.at(-1)).toEqual(['2026-11-30T06:00:00.000Z', '2027-01-11T05:59:59.999Z']);
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const [dot, number] = await Promise.all([marked.locator('i').boundingBox(), marked.locator('span').boundingBox()]);
    expect(dot!.y + dot!.height).toBeLessThan(number!.y);
    expect(Math.abs(dot!.x + dot!.width / 2 - number!.x - number!.width / 2)).toBeLessThan(1);
  }
  await page.clock.setSystemTime(new Date('2027-01-11T06:00:00Z'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(marked).toHaveCount(0);
  await expect(calendar.getByRole('button', { name: /10 de enero/ })).toBeVisible();
});
