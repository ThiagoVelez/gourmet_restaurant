import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { makeTestApp } from './helpers';
import { decode } from '../src/printing/escpos';
import { seedDefaultTables } from '../src/tables/service';

let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function setup() {
  const t = await makeTestApp();
  cleanup.push(() => t.app.close());
  return t;
}

function logoUpload(content: Buffer, filename = 'logo.png') {
  const boundary = '----resto-test-boundary';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="logo"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`,
  );
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([head, content, Buffer.from(`\r\n--${boundary}--\r\n`)]),
  };
}

describe('restaurant data', () => {
  it('returns defaults publicly before any update', async () => {
    const t = await setup();
    const res = await t.app.inject({ method: 'GET', url: '/api/restaurant' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      name: 'Mi Restaurante',
      nit: '',
      address: '',
      phone: '',
      footer: '¡Gracias por su visita!',
      logoUrl: null,
    });
  });

  it('mesero cannot update; invalid data is rejected', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    expect((await mesero.put('/api/restaurant', { name: 'X' })).statusCode).toBe(403);
    const admin = await t.as('admin');
    const bad = await admin.put('/api/restaurant', { name: 'x'.repeat(61) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('DATOS_INVALIDOS');
    expect((await admin.put('/api/restaurant', { name: '  ' })).statusCode).toBe(400);
    expect((await admin.put('/api/restaurant', { address: 'y'.repeat(121) })).statusCode).toBe(400);
    expect((await admin.put('/api/restaurant', { footer: '' })).statusCode).toBe(200);
  });

  it('prints name, NIT and footer on prebill and receipt but not on comandas', async () => {
    const t = await setup();
    seedDefaultTables(t.db);
    const admin = await t.as('admin');
    expect((await admin.post('/api/shift/open', { cashBase: 0 })).statusCode).toBe(201);
    const put = await admin.put('/api/restaurant', { name: ' La Brasa ', nit: '900.123.456-7', footer: 'Vuelva pronto' });
    expect(put.json().name).toBe('La Brasa');
    const cat = Number(t.db.prepare("INSERT INTO categories (name, target) VALUES ('Platos', 'cocina')").run().lastInsertRowid);
    const prod = Number(t.db.prepare('INSERT INTO products (category_id, name, price) VALUES (?, ?, ?)').run(cat, 'Churrasco', 45000).lastInsertRowid);
    const tableId = (t.db.prepare("SELECT id FROM tables WHERE name = 'MESA 5'").get() as { id: number }).id;
    const send = await admin.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId,
      lines: [{ productId: prod, qty: 1, note: '', modifierIds: [] }],
    });
    expect(send.statusCode).toBe(201);
    const accountId = send.json().accountId;
    const jobs = () =>
      (t.db.prepare('SELECT payload FROM print_jobs ORDER BY id').all() as { payload: Buffer }[]).map((j) => decode(j.payload));
    expect(jobs()[0]).not.toContain('La Brasa');
    expect((await admin.post(`/api/accounts/${accountId}/prebill`)).statusCode).toBe(200);
    const pre = jobs().at(-1)!;
    expect(pre).toContain('La Brasa');
    expect(pre).toContain('NIT 900.123.456-7');
    expect(pre).toContain('Vuelva pronto');
    const charge = await admin.post(`/api/accounts/${accountId}/charge`, { tip: 0, payments: [{ method: 'efectivo', amount: 45000 }] });
    expect(charge.statusCode).toBe(200);
    const rec = jobs().at(-1)!;
    expect(rec).toContain('RECIBO');
    expect(rec).toContain('La Brasa');
    expect(rec).toContain('Vuelva pronto');
  });

  it('default header appears on tickets when nothing is configured', async () => {
    const { renderPrebill } = await import('../src/printing/tickets');
    const { ticketHeader } = await import('../src/settings/service');
    const t = await setup();
    const out = decode(
      renderPrebill({
        tableName: '1', accountName: null, waiter: 'A', at: new Date(), lines: [],
        totals: { total: 0, base: 0, tax: 0 }, header: ticketHeader(t.db),
      }),
    );
    expect(out).toContain('Mi Restaurante');
  });

  it('logo upload stores display file and a GS v 0 raster of width 384', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const png = await sharp({ create: { width: 600, height: 300, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer();
    const { headers, payload } = logoUpload(png);
    const res = await t.app.inject({ method: 'POST', url: '/api/restaurant/logo', headers: { ...headers, authorization: `Bearer ${admin.token}` }, payload });
    expect(res.statusCode).toBe(200);
    expect(res.json().logoUrl).toMatch(/^\/photos\/logo\.png\?v=\d+$/);
    expect((await t.app.inject({ method: 'GET', url: '/photos/logo.png' })).statusCode).toBe(200);
    const { ticketHeader } = await import('../src/settings/service');
    const h = ticketHeader(t.db);
    const i = h.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0x00]));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(h[i + 4] + h[i + 5] * 256).toBe(48);
    const height = h[i + 6] + h[i + 7] * 256;
    expect(height).toBe(192);
    expect(h[i + 8]).toBe(0xff); // black pixels
    expect(h.length).toBeGreaterThan(i + 8 + 48 * height - 1);
  });

  it('rejects non-image logo', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const { headers, payload } = logoUpload(Buffer.from('not an image'));
    const res = await t.app.inject({ method: 'POST', url: '/api/restaurant/logo', headers: { ...headers, authorization: `Bearer ${admin.token}` }, payload });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('IMAGEN_INVALIDA');
  });
});
