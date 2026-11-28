import { devices, expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

// Seeded by e2e/start-test-server.ts.
const WAITER = { name: 'Ana', pin: '4821' };
const ADMIN = { username: 'caja', password: 'clave1234' };

interface Printed {
  target: string;
  text: string;
}

async function printed(request: APIRequestContext, target: string): Promise<string[]> {
  const res = await request.get('/__test/printed');
  expect(res.ok()).toBe(true);
  return ((await res.json()) as Printed[]).filter((p) => p.target === target).map((p) => p.text);
}

/** Floor-plan tile of a table, matched by its exact name ("MESA 5" must not match "MESA 15"). */
function tile(page: Page, name: string): Locator {
  return page.locator('.tile', { has: page.locator('.tile-name', { hasText: new RegExp(`^${name}$`) }) });
}

/** "YYYY-MM-DD" and "HH:mm" in Colombia (UTC-5, no DST), `minutes` from now. */
function colombiaIn(minutes: number): { date: string; time: string } {
  const iso = new Date(Date.now() + minutes * 60_000 - 5 * 60 * 60_000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

test('servicio completo: turno, pedido, comandas, sin conexión, reserva, cobro y cierre', async ({
  browser,
  request,
}) => {
  // devices[...] carries defaultBrowserType (webkit); the emulation itself runs on chromium.
  const { defaultBrowserType: _ignored, ...iPhone } = devices['iPhone 13'];
  const waiterCtx = await browser.newContext({ ...iPhone, timezoneId: 'America/Bogota', locale: 'es-CO' });
  const adminCtx = await browser.newContext({ timezoneId: 'America/Bogota', locale: 'es-CO' });
  const waiter = await waiterCtx.newPage();
  const admin = await adminCtx.newPage();

  // 1. Waiter logs in before the shift is open.
  await waiter.goto('/');
  await waiter.getByRole('button', { name: WAITER.name, exact: true }).tap();
  for (const d of WAITER.pin) await waiter.getByRole('button', { name: d, exact: true }).tap();
  await expect(waiter.getByRole('heading', { name: 'Esperando apertura del turno' })).toBeVisible();

  // 2. Admin (second context) opens the shift; the waiter's screen switches without reload.
  await admin.goto('/');
  await admin.getByRole('button', { name: 'Administrador' }).click();
  await admin.getByLabel('Usuario').fill(ADMIN.username);
  await admin.getByLabel('Contraseña').fill(ADMIN.password);
  await admin.getByRole('button', { name: 'Entrar' }).click();
  await expect(admin).toHaveURL(/\/mesas$/);
  await admin.goto('/admin/turno');
  await admin.getByRole('button', { name: 'Abrir turno' }).click();
  await expect(admin.getByRole('region', { name: 'Turno abierto' })).toBeVisible();

  const waiterUrlBefore = waiter.url();
  await expect(tile(waiter, 'MESA 5')).toBeVisible();
  await expect(waiter.getByRole('heading', { name: 'Esperando apertura del turno' })).toHaveCount(0);
  expect(await waiter.evaluate(() => performance.getEntriesByType('navigation').length)).toBe(1);
  expect(waiter.url()).toBe(waiterUrlBefore);

  // 3. Open MESA 5, then exactly 3 taps (both products are favorites) reach Enviar.
  await tile(waiter, 'MESA 5').tap();
  await expect(waiter).toHaveURL(/\/mesas\/\d+$/);
  const orderUrl = waiter.url();
  const favorites = waiter.getByTestId('favorites');
  let taps = 0;
  const tapProduct = async (name: string) => {
    await favorites.getByRole('button', { name, exact: true }).tap();
    taps++;
  };
  await tapProduct('Churrasco');
  await tapProduct('Churrasco');
  await tapProduct('Limonada');
  expect(taps).toBe(3);
  expect(waiter.url()).toBe(orderUrl);
  const enviar = waiter.getByRole('button', { name: 'Enviar (3)' });
  await expect(enviar).toBeEnabled();
  await enviar.tap();
  await expect(waiter).toHaveURL(/\/mesas$/);

  // 4. One kitchen ticket and one bar ticket.
  await expect.poll(() => printed(request, 'cocina')).toHaveLength(1);
  await expect.poll(() => printed(request, 'bar')).toHaveLength(1);
  expect((await printed(request, 'cocina'))[0]).toContain('2 x Churrasco');
  expect((await printed(request, 'bar'))[0]).toContain('1 x Limonada');

  // 5. Admin floor: MESA 5 green with its total.
  await admin.goto('/mesas');
  await expect(tile(admin, 'MESA 5')).toHaveClass(/estado-ocupada/);
  await expect(tile(admin, 'MESA 5')).toContainText('$ 98.000');

  // 6. Offline after the order screen loaded: the order is queued, then sent once online.
  await tile(waiter, 'MESA 5').tap();
  await expect(waiter.getByTestId('sent-lines')).toContainText('2 × Churrasco');
  await waiterCtx.setOffline(true);
  await waiter.getByRole('tab', { name: 'Bebidas' }).tap();
  await waiter.getByTestId('product-grid').getByRole('button', { name: 'Piña colada', exact: true }).tap();
  await waiter.getByRole('button', { name: 'Enviar (1)' }).tap();
  await expect(waiter).toHaveURL(/\/mesas$/);
  await expect(waiter.getByText('1 pedidos pendientes de envío')).toBeVisible();
  expect(await printed(request, 'bar')).toHaveLength(1);

  await waiterCtx.setOffline(false);
  await expect(waiter.getByText('1 pedidos pendientes de envío')).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(() => printed(request, 'bar'), { timeout: 15_000 }).toHaveLength(2);
  const bar = await printed(request, 'bar');
  expect(bar[1]).toContain('1 x Piña colada');
  expect(await printed(request, 'cocina')).toHaveLength(1);

  // 7. Waiter books MESA 12 for now + 30 min: the floor shows it reserved (yellow).
  await waiter.getByRole('button', { name: 'Menú' }).tap();
  await waiter.getByRole('link', { name: 'Reservas' }).tap();
  await waiter.getByRole('button', { name: '+ Nueva reserva' }).tap();
  const form = waiter.getByRole('dialog', { name: 'Nueva reserva' });
  const at = colombiaIn(30);
  await form.getByLabel('Nombre').fill('Familia Pérez');
  await form.getByLabel('Teléfono').fill('3001234567');
  await form.getByLabel('Personas').fill('4');
  await form.getByLabel('Mesa').selectOption({ label: 'MESA 12' });
  await form.getByLabel('Fecha').fill(at.date);
  await form.getByLabel('Hora').fill(at.time);
  await form.getByRole('button', { name: 'Guardar' }).tap();
  await expect(form).toHaveCount(0);
  await waiter.getByRole('button', { name: 'Menú' }).tap();
  await waiter.getByRole('link', { name: 'Mesas' }).tap();
  await expect(tile(waiter, 'MESA 12')).toHaveClass(/estado-reservada/);
  await expect(tile(waiter, 'MESA 12')).toContainText(`Familia Pérez · ${at.time}`);
  await expect(tile(admin, 'MESA 12')).toHaveClass(/estado-reservada/);

  // 8. Admin charges MESA 5 (suggested tip, cash via "Resto"), then closes the shift.
  await admin.goto('/caja');
  await admin.getByRole('region', { name: 'Cuentas abiertas' }).getByRole('button', { name: /^MESA 5\b/ }).click();
  await expect(admin.locator('.charge-total')).toHaveText('$ 116.000');
  // 10 % of the pre-tax base: 83.333 + 7.407 + 16.667 = 107.407 -> 10.741.
  await expect(admin.getByLabel('Propina')).toHaveValue('10741');
  await expect(admin.getByLabel('Método 1')).toHaveValue('efectivo');
  await admin.getByRole('button', { name: 'Resto 1' }).click();
  await expect(admin.getByLabel('Monto 1')).toHaveValue('126741');
  await admin.getByRole('button', { name: 'Cobrar' }).click();
  await expect(admin.getByText('Cuenta cobrada')).toBeVisible();

  await admin.goto('/mesas');
  await expect(tile(admin, 'MESA 5')).toHaveClass(/estado-libre/);
  await expect(tile(waiter, 'MESA 5')).toHaveClass(/estado-libre/);

  await admin.goto('/admin/turno');
  await admin.getByRole('region', { name: 'Turno abierto' }).getByRole('button', { name: 'Cerrar turno' }).click();
  await admin.getByRole('dialog', { name: '¿Cerrar el turno?' }).getByRole('button', { name: 'Cerrar turno' }).click();
  const summary = admin.getByRole('region', { name: 'Resumen del turno' });
  await expect(summary).toBeVisible();
  await expect(summary.locator('.sent-line', { hasText: 'Ana' })).toContainText('Ana · 1 cuenta');
  await expect(summary.locator('.sent-line', { hasText: 'Ana' })).toContainText('$ 116.000');

  await waiterCtx.close();
  await adminCtx.close();
});
