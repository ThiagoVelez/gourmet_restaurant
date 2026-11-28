import { describe, it, expect, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { makeTestApp } from './helpers';
import { decode } from '../src/printing/escpos';
import { seedDefaultTables, floorState } from '../src/tables/service';

let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function setup(opts: { openShift?: boolean } = {}) {
  const t = await makeTestApp();
  cleanup.push(() => t.app.close());
  seedDefaultTables(t.db);
  const admin = await t.as('admin');
  if (opts.openShift !== false) {
    expect((await admin.post('/api/shift/open', { cashBase: 0 })).statusCode).toBe(201);
  }
  const cocina = Number(t.db.prepare("INSERT INTO categories (name, target) VALUES ('Platos', 'cocina')").run().lastInsertRowid);
  const bar = Number(t.db.prepare("INSERT INTO categories (name, target) VALUES ('Bebidas', 'bar')").run().lastInsertRowid);
  const addProduct = (cat: number, name: string, price: number) =>
    Number(
      t.db.prepare('INSERT INTO products (category_id, name, price) VALUES (?, ?, ?)').run(cat, name, price).lastInsertRowid,
    );
  const churrasco = addProduct(cocina, 'Churrasco', 45000);
  const limonada = addProduct(bar, 'Limonada', 8000);
  const queso = Number(
    t.db.prepare("INSERT INTO modifiers (product_id, name, price) VALUES (?, 'Queso extra', 3000)").run(churrasco)
      .lastInsertRowid,
  );
  const tableId = (name: string) =>
    (t.db.prepare('SELECT id FROM tables WHERE name = ?').get(name) as { id: number }).id;
  const jobs = () =>
    (t.db.prepare('SELECT target, payload FROM print_jobs ORDER BY id').all() as { target: string; payload: Buffer }[]).map(
      (j) => ({ target: j.target, text: decode(j.payload) }),
    );
  const lineCount = () => (t.db.prepare('SELECT COUNT(*) AS n FROM order_lines').get() as { n: number }).n;
  const accountCount = () => (t.db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n;
  const line = (productId: number, qty = 1, extra: { note?: string; modifierIds?: number[] } = {}) => ({
    productId,
    qty,
    note: extra.note ?? '',
    modifierIds: extra.modifierIds ?? [],
  });
  return { ...t, admin, churrasco, limonada, queso, tableId, jobs, lineCount, accountCount, line };
}

describe('POST /api/orders/send', () => {
  it('splits comanda by target', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    const res = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 5'),
      lines: [t.line(t.churrasco, 2, { note: 'sin cebolla', modifierIds: [t.queso] }), t.line(t.limonada)],
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.lineIds).toHaveLength(2);
    const jobs = t.jobs();
    expect(jobs.map((j) => j.target).sort()).toEqual(['bar', 'cocina']);
    const kitchen = jobs.find((j) => j.target === 'cocina')!.text;
    expect(kitchen).toContain('PEDIDO');
    expect(kitchen).toContain('MESA 5');
    expect(kitchen).not.toContain('MESA MESA');
    expect(kitchen).toContain('2 x Churrasco');
    expect(kitchen).toContain('  + Queso extra');
    expect(kitchen).toContain('  >> sin cebolla');
    expect(kitchen).toContain(mesero.user.name);
    expect(kitchen).not.toContain('Limonada');
    const barTicket = jobs.find((j) => j.target === 'bar')!.text;
    expect(barTicket).toContain('1 x Limonada');
    expect(barTicket).not.toContain('Churrasco');

    const acc = (await mesero.get(`/api/accounts/${body.accountId}`)).json();
    expect(acc).toMatchObject({ id: body.accountId, tableId: t.tableId('MESA 5'), status: 'abierta', openedBy: mesero.user.id });
    expect(acc.lines).toHaveLength(2);
    expect(acc.lines[0]).toMatchObject({
      name: 'Churrasco',
      unitPrice: 45000,
      taxKind: 'impoconsumo',
      qty: 2,
      note: 'sin cebolla',
      modifiers: [{ name: 'Queso extra', price: 3000 }],
      target: 'cocina',
      addedBy: mesero.user.id,
      sentAt: '2026-01-01T17:00:00.000Z',
      voided: false,
    });
    expect(acc.totals.total).toBe(2 * 48000 + 8000);

    // tick delivers both jobs once printers exist
    t.db.prepare("INSERT INTO printers (name, target, host) VALUES ('K', 'cocina', 'k'), ('B', 'bar', 'b')").run();
    await t.app.printWorker.tick();
    expect(t.driver.sent.map((s) => s.host).sort()).toEqual(['b', 'k']);
  });

  it('send is idempotent', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    const payload = { requestId: randomUUID(), tableId: t.tableId('MESA 1'), lines: [t.line(t.churrasco)] };
    const a = await mesero.post('/api/orders/send', payload);
    const lines = t.lineCount();
    const jobs = t.jobs().length;
    const b = await mesero.post('/api/orders/send', payload);
    expect(b.statusCode).toBe(a.statusCode);
    expect(b.json()).toEqual(a.json());
    expect(t.lineCount()).toBe(lines);
    expect(t.jobs()).toHaveLength(jobs);
  });

  it('concurrent first sends share one account', async () => {
    const t = await setup();
    const m1 = await t.as('mesero');
    const m2 = await t.as('mesero');
    const tableId = t.tableId('MESA 2');
    const [a, b] = await Promise.all([
      m1.post('/api/orders/send', { requestId: randomUUID(), tableId, lines: [t.line(t.churrasco)] }),
      m2.post('/api/orders/send', { requestId: randomUUID(), tableId, lines: [t.line(t.limonada)] }),
    ]);
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(a.json().accountId).toBe(b.json().accountId);
    expect(t.accountCount()).toBe(1);
    const acc = (await m1.get(`/api/accounts/${a.json().accountId}`)).json();
    expect(acc.lines).toHaveLength(2);
    const first = acc.lines.reduce((x: { id: number }, y: { id: number }) => (x.id < y.id ? x : y));
    expect(acc.openedBy).toBe(first.addedBy);
  });

  it('rejects unavailable products', async () => {
    const t = await setup();
    t.db.prepare('UPDATE products SET available = 0 WHERE id = ?').run(t.limonada);
    const mesero = await t.as('mesero');
    const requestId = randomUUID();
    const payload = { requestId, tableId: t.tableId('MESA 1'), lines: [t.line(t.churrasco), t.line(t.limonada)] };
    const res = await mesero.post('/api/orders/send', payload);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'AGOTADO', products: ['Limonada'] });
    expect(t.lineCount()).toBe(0);
    expect(t.accountCount()).toBe(0);
    expect(t.jobs()).toHaveLength(0);
    // the failure is not stored: a retry re-evaluates
    t.db.prepare('UPDATE products SET available = 1 WHERE id = ?').run(t.limonada);
    expect((await mesero.post('/api/orders/send', payload)).statusCode).toBe(201);
  });

  it('sent lines keep price after product edit', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    const res = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 3'),
      lines: [t.line(t.churrasco, 2)],
    });
    t.db.prepare('UPDATE products SET price = 50000 WHERE id = ?').run(t.churrasco);
    const acc = (await mesero.get(`/api/accounts/${res.json().accountId}`)).json();
    expect(acc.totals.total).toBe(90000);
    expect(acc.totals.base + acc.totals.tax).toBe(90000);
  });

  it('multiple table needs account name', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    const tableId = t.tableId('Domicilio');
    const bad = await mesero.post('/api/orders/send', { requestId: randomUUID(), tableId, lines: [t.line(t.churrasco)] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('NOMBRE_CUENTA');
    const a = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId,
      accountName: 'Juan',
      lines: [t.line(t.churrasco)],
    });
    const b = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId,
      accountName: 'Pedro',
      lines: [t.line(t.limonada)],
    });
    expect(a.json().accountId).not.toBe(b.json().accountId);
    expect(t.accountCount()).toBe(2);
    expect(t.jobs()[0].text).toContain('Cuenta: Juan');
    // adding to an existing account of the multiple table
    const c = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId,
      accountId: a.json().accountId,
      lines: [t.line(t.limonada)],
    });
    expect(c.json().accountId).toBe(a.json().accountId);
    expect(t.accountCount()).toBe(2);
  });

  it('prints table names as stored', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('Domicilio'),
      accountName: 'Calle 10',
      lines: [t.line(t.churrasco)],
    });
    const text = t.jobs()[0].text;
    expect(text).toContain('Domicilio');
    expect(text).toContain('Cuenta: Calle 10');
    expect(text).not.toContain('MESA Domicilio');
  });

  it('accountId must be open on that table', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    const a = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 1'),
      lines: [t.line(t.churrasco)],
    });
    const wrongTable = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 2'),
      accountId: a.json().accountId,
      lines: [t.line(t.churrasco)],
    });
    expect(wrongTable.statusCode).toBe(409);
    expect(wrongTable.json().error).toBe('CUENTA_CERRADA');
    t.db.prepare("UPDATE accounts SET status = 'pagada' WHERE id = ?").run(a.json().accountId);
    const closed = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 1'),
      accountId: a.json().accountId,
      lines: [t.line(t.churrasco)],
    });
    expect(closed.json().error).toBe('CUENTA_CERRADA');
    // without accountId a paid table gets a fresh account
    const fresh = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 1'),
      lines: [t.line(t.churrasco)],
    });
    expect(fresh.json().accountId).not.toBe(a.json().accountId);
  });

  it('validates the body', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    const tableId = t.tableId('MESA 1');
    const send = (body: object) => mesero.post('/api/orders/send', { requestId: randomUUID(), tableId, ...body });
    expect((await send({ lines: [] })).json().error).toBe('PEDIDO_VACIO');
    expect((await send({ lines: [t.line(t.churrasco, 0)] })).json().error).toBe('DATOS_INVALIDOS');
    expect((await send({ lines: [t.line(t.churrasco, 1.5)] })).json().error).toBe('DATOS_INVALIDOS');
    expect((await send({ lines: [t.line(9999)] })).json().error).toBe('DATOS_INVALIDOS');
    expect((await send({ lines: [t.line(t.limonada, 1, { modifierIds: [t.queso] })] })).json().error).toBe(
      'DATOS_INVALIDOS',
    );
    expect((await send({ lines: [t.line(t.churrasco, 1, { note: 'x'.repeat(201) })] })).json().error).toBe(
      'DATOS_INVALIDOS',
    );
    expect(
      (await mesero.post('/api/orders/send', { requestId: 'nope', tableId, lines: [t.line(t.churrasco)] })).statusCode,
    ).toBe(400);
    expect(
      (await mesero.post('/api/orders/send', { requestId: randomUUID(), tableId: 9999, lines: [t.line(t.churrasco)] }))
        .statusCode,
    ).toBe(404);
    expect(t.lineCount()).toBe(0);
    expect(t.accountCount()).toBe(0);
  });

  it('broadcasts tables', async () => {
    const t = await setup();
    const spy = vi.spyOn(t.app.hub, 'broadcast');
    const mesero = await t.as('mesero');
    await mesero.post('/api/orders/send', { requestId: randomUUID(), tableId: t.tableId('MESA 1'), lines: [t.line(t.churrasco)] });
    expect(spy).toHaveBeenCalledWith('tables');
  });
});

describe('void, move, prebill', () => {
  async function withAccount(tableName = 'MESA 1') {
    const t = await setup();
    const mesero = await t.as('mesero');
    const res = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId(tableName),
      lines: [t.line(t.churrasco, 2), t.line(t.limonada)],
    });
    const { accountId, lineIds } = res.json() as { accountId: number; lineIds: number[] };
    return { ...t, mesero, accountId, lineIds };
  }

  it('void: mesero 403; admin voids, excluded from totals, anulacion queued', async () => {
    const t = await withAccount();
    const spy = vi.spyOn(t.app.hub, 'broadcast');
    expect((await t.mesero.post(`/api/lines/${t.lineIds[1]}/void`)).statusCode).toBe(403);
    const before = t.jobs().length;
    const res = await t.admin.post(`/api/lines/${t.lineIds[1]}/void`);
    expect(res.statusCode).toBe(200);
    const acc = (await t.mesero.get(`/api/accounts/${t.accountId}`)).json();
    expect(acc.totals.total).toBe(90000);
    expect(acc.lines.find((l: { id: number }) => l.id === t.lineIds[1]).voided).toBe(true);
    const jobs = t.jobs();
    expect(jobs).toHaveLength(before + 1);
    const last = jobs[jobs.length - 1];
    expect(last.target).toBe('bar');
    expect(last.text).toContain('*** ANULACION ***');
    expect(last.text).toContain('1 x Limonada');
    expect(spy).toHaveBeenCalledWith('tables');
    const again = await t.admin.post(`/api/lines/${t.lineIds[1]}/void`);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('LINEA_ANULADA');
    expect((await t.admin.post('/api/lines/9999/void')).statusCode).toBe(404);
    t.db.prepare("UPDATE accounts SET status = 'pagada' WHERE id = ?").run(t.accountId);
    expect((await t.admin.post(`/api/lines/${t.lineIds[0]}/void`)).json().error).toBe('CUENTA_CERRADA');
  });

  it('move: occupied normal table 409; Mesa extra OK; opened_by unchanged', async () => {
    const t = await withAccount('MESA 1');
    await t.mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 2'),
      lines: [t.line(t.limonada)],
    });
    const spy = vi.spyOn(t.app.hub, 'broadcast');
    const busy = await t.admin.post(`/api/accounts/${t.accountId}/move`, { toTableId: t.tableId('MESA 2') });
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error).toBe('MESA_OCUPADA');
    const ok = await t.admin.post(`/api/accounts/${t.accountId}/move`, { toTableId: t.tableId('Mesa extra') });
    expect(ok.statusCode).toBe(200);
    const acc = (await t.mesero.get(`/api/accounts/${t.accountId}`)).json();
    expect(acc.tableId).toBe(t.tableId('Mesa extra'));
    expect(acc.openedBy).toBe(t.mesero.user.id);
    expect(spy).toHaveBeenCalledWith('tables');
    const floor = floorState(t.db, new Date());
    expect(floor.find((f) => f.name === 'MESA 1')!.state).toBe('libre');
    // free normal table is fine too
    const free = await t.mesero.post(`/api/accounts/${t.accountId}/move`, { toTableId: t.tableId('MESA 7') });
    expect(free.statusCode).toBe(200);
    expect((await t.admin.post(`/api/accounts/${t.accountId}/move`, { toTableId: 9999 })).statusCode).toBe(404);
  });

  it('prebill → precuenta, ticket to bar; another send → back to ocupada', async () => {
    const t = await withAccount('MESA 4');
    const spy = vi.spyOn(t.app.hub, 'broadcast');
    const before = t.jobs().length;
    const res = await t.mesero.post(`/api/accounts/${t.accountId}/prebill`);
    expect(res.statusCode).toBe(200);
    const stateOf = async () =>
      (await t.mesero.get('/api/floor')).json().find((f: { name: string }) => f.name === 'MESA 4').state;
    expect(await stateOf()).toBe('precuenta');
    expect(spy).toHaveBeenCalledWith('tables');
    const jobs = t.jobs();
    expect(jobs).toHaveLength(before + 1);
    const bill = jobs[jobs.length - 1];
    expect(bill.target).toBe('bar');
    expect(bill.text).toContain('PRECUENTA');
    expect(bill.text).toContain('2 x Churrasco');
    expect(bill.text).toContain('$ 98.000');
    expect(bill.text).toContain('Propina sugerida');
    // admin can also prebill
    expect((await t.admin.post(`/api/accounts/${t.accountId}/prebill`)).statusCode).toBe(200);
    await t.mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 4'),
      lines: [t.line(t.limonada)],
    });
    expect(await stateOf()).toBe('ocupada');
    expect(t.accountCount()).toBe(1);
  });

  it('void on a precuenta account resets it to abierta', async () => {
    const t = await withAccount('MESA 4');
    await t.mesero.post(`/api/accounts/${t.accountId}/prebill`);
    const status = () => (t.db.prepare('SELECT status FROM accounts WHERE id = ?').get(t.accountId) as { status: string }).status;
    expect(status()).toBe('precuenta');
    expect((await t.admin.post(`/api/lines/${t.lineIds[1]}/void`)).statusCode).toBe(200);
    expect(status()).toBe('abierta');
  });

  it('comanda reprint: admin re-enqueues live lines per target as COPIA; mesero 403', async () => {
    const t = await withAccount('MESA 1');
    await t.mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 1'),
      lines: [t.line(t.churrasco, 1, { note: 'sin sal', modifierIds: [t.queso] })],
    });
    await t.admin.post(`/api/lines/${t.lineIds[1]}/void`);
    const spy = vi.spyOn(t.app.hub, 'broadcast');
    expect((await t.mesero.post(`/api/accounts/${t.accountId}/comandas/reprint`)).statusCode).toBe(403);
    const before = t.jobs().length;
    const res = await t.admin.post(`/api/accounts/${t.accountId}/comandas/reprint`);
    expect(res.statusCode).toBe(200);
    const jobs = t.jobs().slice(before);
    expect(res.json().jobIds).toHaveLength(1);
    // The only live lines are kitchen lines (the limonada was voided).
    expect(jobs.map((j) => j.target)).toEqual(['cocina']);
    expect(jobs[0].text).toContain('COPIA');
    expect(jobs[0].text).toContain('PEDIDO');
    expect(jobs[0].text).toContain('MESA 1');
    expect(jobs[0].text).toContain('2 x Churrasco');
    expect(jobs[0].text).toContain('1 x Churrasco');
    expect(jobs[0].text).toContain('  + Queso extra');
    expect(jobs[0].text).toContain('  >> sin sal');
    expect(jobs[0].text).not.toContain('Limonada');
    expect(spy).not.toHaveBeenCalledWith('tables');
    expect((await t.admin.post('/api/accounts/9999/comandas/reprint')).statusCode).toBe(404);
  });

  it('comanda reprint works without an open shift', async () => {
    const t = await withAccount('MESA 1');
    t.db.prepare("UPDATE accounts SET status = 'pagada' WHERE id = ?").run(t.accountId);
    expect((await t.admin.post('/api/shift/close')).statusCode).toBe(200);
    const before = t.jobs().length;
    const res = await t.admin.post(`/api/accounts/${t.accountId}/comandas/reprint`);
    expect(res.statusCode).toBe(200);
    expect(t.jobs().slice(before).map((j) => j.target).sort()).toEqual(['bar', 'cocina']);
  });

  it('GET unknown account → 404', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    expect((await mesero.get('/api/accounts/9999')).statusCode).toBe(404);
  });
});

describe('shift guard', () => {
  it('with shift closed → 409 TURNO_CERRADO', async () => {
    const t = await setup({ openShift: false });
    const mesero = await t.as('mesero');
    const send = await mesero.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: t.tableId('MESA 1'),
      lines: [t.line(t.churrasco)],
    });
    expect(send.statusCode).toBe(409);
    expect(send.json().error).toBe('TURNO_CERRADO');
    expect((await mesero.get('/api/accounts/1')).json().error).toBe('TURNO_CERRADO');
    expect((await mesero.post('/api/accounts/1/prebill')).json().error).toBe('TURNO_CERRADO');
    expect((await mesero.post('/api/accounts/1/move', { toTableId: 1 })).json().error).toBe('TURNO_CERRADO');
    expect((await t.admin.post('/api/lines/1/void')).json().error).toBe('TURNO_CERRADO');
    expect(t.lineCount()).toBe(0);
  });
});
