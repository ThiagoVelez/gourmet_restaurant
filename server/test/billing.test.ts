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
  const mesero = await t.as('mesero');
  const cocina = Number(t.db.prepare("INSERT INTO categories (name, target) VALUES ('Platos', 'cocina')").run().lastInsertRowid);
  const bar = Number(t.db.prepare("INSERT INTO categories (name, target) VALUES ('Bebidas', 'bar')").run().lastInsertRowid);
  const addProduct = (cat: number, name: string, price: number) =>
    Number(
      t.db.prepare('INSERT INTO products (category_id, name, price) VALUES (?, ?, ?)').run(cat, name, price).lastInsertRowid,
    );
  const churrasco = addProduct(cocina, 'Churrasco', 45000);
  const cerveza = addProduct(bar, 'Cerveza', 9000);
  const tableId = (name: string) =>
    (t.db.prepare('SELECT id FROM tables WHERE name = ?').get(name) as { id: number }).id;
  const jobs = () =>
    (t.db.prepare('SELECT id, target, payload FROM print_jobs ORDER BY id').all() as {
      id: number;
      target: string;
      payload: Buffer;
    }[]).map((j) => ({ id: j.id, target: j.target, text: decode(j.payload) }));
  const line = (productId: number, qty = 1) => ({ productId, qty, note: '', modifierIds: [] as number[] });
  const send = async (tableName: string, lines: ReturnType<typeof line>[]) => {
    const res = await mesero.post('/api/orders/send', { requestId: randomUUID(), tableId: tableId(tableName), lines });
    expect(res.statusCode).toBe(201);
    return res.json() as { accountId: number; lineIds: number[] };
  };
  const stateOf = (name: string) => floorState(t.db, new Date()).find((f) => f.name === name)!.state;
  const account = (id: number) =>
    t.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as {
      status: string;
      parent_account_id: number | null;
      opened_by: number;
      table_id: number;
      name: string | null;
    };
  const payments = (accountId: number) =>
    t.db.prepare('SELECT * FROM payments WHERE account_id = ? ORDER BY id').all(accountId) as {
      method: string;
      amount: number;
      tip: number;
      shift_id: number;
      paid_by: number;
    }[];
  return { ...t, admin, mesero, churrasco, cerveza, tableId, jobs, line, send, stateOf, account, payments };
}

describe('POST /api/accounts/:id/split', () => {
  it('partial move splits the line; totals add up; original metadata kept', async () => {
    const t = await setup();
    const { accountId, lineIds } = await t.send('MESA 1', [t.line(t.cerveza, 3), t.line(t.churrasco)]);
    const before = (await t.mesero.get(`/api/accounts/${accountId}`)).json();
    const spy = vi.spyOn(t.app.hub, 'broadcast');
    const res = await t.mesero.post(`/api/accounts/${accountId}/split`, { moves: [{ lineId: lineIds[0], qty: 1 }] });
    expect(res.statusCode).toBe(200);
    const { newAccountId } = res.json();
    expect(spy).toHaveBeenCalledWith('tables');
    const src = (await t.mesero.get(`/api/accounts/${accountId}`)).json();
    const dst = (await t.mesero.get(`/api/accounts/${newAccountId}`)).json();
    expect(src.lines.find((l: { id: number }) => l.id === lineIds[0]).qty).toBe(2);
    expect(dst.lines).toHaveLength(1);
    expect(dst.lines[0]).toMatchObject({
      name: 'Cerveza',
      qty: 1,
      unitPrice: 9000,
      addedBy: t.mesero.user.id,
      sentAt: before.lines[0].sentAt,
    });
    expect(src.totals.total + dst.totals.total).toBe(before.totals.total);
    const acc = t.account(newAccountId);
    expect(acc).toMatchObject({
      parent_account_id: accountId,
      opened_by: t.mesero.user.id,
      table_id: t.tableId('MESA 1'),
      name: 'MESA 1 (2)',
      status: 'abierta',
    });
  });

  it('full-line move moves the row; custom name', async () => {
    const t = await setup();
    const { accountId, lineIds } = await t.send('MESA 2', [t.line(t.cerveza, 3), t.line(t.churrasco)]);
    const res = await t.admin.post(`/api/accounts/${accountId}/split`, {
      moves: [{ lineId: lineIds[0], qty: 3 }],
      name: 'Juan',
    });
    expect(res.statusCode).toBe(200);
    const dst = (await t.admin.get(`/api/accounts/${res.json().newAccountId}`)).json();
    expect(dst.name).toBe('Juan');
    expect(dst.lines.map((l: { id: number }) => l.id)).toEqual([lineIds[0]]);
    const src = (await t.admin.get(`/api/accounts/${accountId}`)).json();
    expect(src.lines.map((l: { id: number }) => l.id)).toEqual([lineIds[1]]);
  });

  it('qty above line qty → 400 CANTIDAD_INVALIDA; moving everything → 400 CUENTA_VACIA', async () => {
    const t = await setup();
    const { accountId, lineIds } = await t.send('MESA 1', [t.line(t.cerveza, 3), t.line(t.churrasco)]);
    const accounts = () => (t.db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n;
    const tooMany = await t.mesero.post(`/api/accounts/${accountId}/split`, { moves: [{ lineId: lineIds[0], qty: 4 }] });
    expect(tooMany.statusCode).toBe(400);
    expect(tooMany.json().error).toBe('CANTIDAD_INVALIDA');
    const all = await t.mesero.post(`/api/accounts/${accountId}/split`, {
      moves: [
        { lineId: lineIds[0], qty: 3 },
        { lineId: lineIds[1], qty: 1 },
      ],
    });
    expect(all.statusCode).toBe(400);
    expect(all.json().error).toBe('CUENTA_VACIA');
    expect(accounts()).toBe(1);
    const src = (await t.mesero.get(`/api/accounts/${accountId}`)).json();
    expect(src.lines.map((l: { qty: number }) => l.qty)).toEqual([3, 1]);
  });

  it('voided lines, foreign lines, bad bodies and closed accounts are rejected', async () => {
    const t = await setup();
    const { accountId, lineIds } = await t.send('MESA 1', [t.line(t.cerveza, 3), t.line(t.churrasco)]);
    const other = await t.send('MESA 2', [t.line(t.cerveza)]);
    await t.admin.post(`/api/lines/${lineIds[1]}/void`);
    const split = (body: unknown) => t.mesero.post(`/api/accounts/${accountId}/split`, body);
    expect((await split({ moves: [{ lineId: lineIds[1], qty: 1 }] })).json().error).toBe('LINEA_ANULADA');
    expect((await split({ moves: [{ lineId: other.lineIds[0], qty: 1 }] })).statusCode).toBe(400);
    expect((await split({ moves: [] })).json().error).toBe('DATOS_INVALIDOS');
    expect((await split({ moves: [{ lineId: lineIds[0], qty: 0 }] })).json().error).toBe('DATOS_INVALIDOS');
    expect((await split({ moves: [{ lineId: lineIds[0], qty: 1.5 }] })).json().error).toBe('DATOS_INVALIDOS');
    expect((await split({})).json().error).toBe('DATOS_INVALIDOS');
    expect((await t.mesero.post('/api/accounts/9999/split', { moves: [{ lineId: 1, qty: 1 }] })).statusCode).toBe(404);
    t.db.prepare("UPDATE accounts SET status = 'pagada' WHERE id = ?").run(accountId);
    const closed = await split({ moves: [{ lineId: lineIds[0], qty: 1 }] });
    expect(closed.statusCode).toBe(409);
    expect(closed.json().error).toBe('CUENTA_CERRADA');
  });
});

describe('GET /api/accounts/:id/bill', () => {
  it('returns lines, totals and suggested tip', async () => {
    const t = await setup();
    const { accountId } = await t.send('MESA 1', [t.line(t.churrasco, 2)]);
    const res = await t.mesero.get(`/api/accounts/${accountId}/bill`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.lines).toHaveLength(1);
    expect(body.totals).toEqual({ total: 90000, base: 83333, tax: 6667 });
    expect(body.suggestedTip).toBe(8333);
  });
});

describe('POST /api/accounts/:id/charge', () => {
  it('charges with split payments; tip on first row; table libre; receipt to bar', async () => {
    const t = await setup();
    const { accountId } = await t.send('MESA 1', [t.line(t.churrasco, 2)]);
    const spy = vi.spyOn(t.app.hub, 'broadcast');
    const res = await t.admin.post(`/api/accounts/${accountId}/charge`, {
      payments: [
        { method: 'efectivo', amount: 50000 },
        { method: 'tarjeta', amount: 48333 },
      ],
      tip: 8333,
    });
    expect(res.statusCode).toBe(200);
    expect(spy).toHaveBeenCalledWith('tables');
    expect(t.account(accountId).status).toBe('pagada');
    expect(t.stateOf('MESA 1')).toBe('libre');
    const shiftId = (t.db.prepare('SELECT id FROM shifts WHERE closed_at IS NULL').get() as { id: number }).id;
    expect(t.payments(accountId)).toEqual([
      expect.objectContaining({ method: 'efectivo', amount: 50000, tip: 8333, shift_id: shiftId, paid_by: t.admin.user.id }),
      expect.objectContaining({ method: 'tarjeta', amount: 48333, tip: 0, shift_id: shiftId, paid_by: t.admin.user.id }),
    ]);
    const job = t.jobs().find((j) => j.id === res.json().receiptJobId)!;
    expect(job.target).toBe('bar');
    expect(job.text).toContain('RECIBO');
    expect(job.text).not.toContain('COPIA');
    expect(job.text).toContain('2 x Churrasco');
    expect(job.text).toContain('$ 8.333');
    expect(job.text).toContain('$ 98.333');
    expect(job.text).toContain('Efectivo');
    expect(job.text).toContain('Tarjeta');
    expect(job.text).toContain(t.mesero.user.name);
    // already paid → closed
    const again = await t.admin.post(`/api/accounts/${accountId}/charge`, {
      payments: [{ method: 'efectivo', amount: 90000 }],
      tip: 0,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('CUENTA_CERRADA');
  });

  it('mismatched sum → 400 PAGO_NO_CUADRA with expected', async () => {
    const t = await setup();
    const { accountId } = await t.send('MESA 1', [t.line(t.churrasco, 2)]);
    const res = await t.admin.post(`/api/accounts/${accountId}/charge`, {
      payments: [{ method: 'efectivo', amount: 90000 }],
      tip: 8333,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'PAGO_NO_CUADRA', expected: 98333 });
    expect(t.account(accountId).status).toBe('abierta');
    expect(t.payments(accountId)).toHaveLength(0);
  });

  it('validates payments', async () => {
    const t = await setup();
    const { accountId } = await t.send('MESA 1', [t.line(t.churrasco, 2)]);
    const charge = (body: unknown) => t.admin.post(`/api/accounts/${accountId}/charge`, body);
    const bad = [
      { payments: [], tip: 0 },
      { payments: [{ method: 'bitcoin', amount: 90000 }], tip: 0 },
      { payments: [{ method: 'efectivo', amount: 0 }, { method: 'efectivo', amount: 90000 }], tip: 0 },
      { payments: [{ method: 'efectivo', amount: 90000.5 }], tip: 0 },
      { payments: [{ method: 'efectivo', amount: 90000 }], tip: -1 },
      { payments: [{ method: 'efectivo', amount: 90000 }] },
      {},
    ];
    for (const body of bad) {
      const res = await charge(body);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('DATOS_INVALIDOS');
    }
    expect(t.payments(accountId)).toHaveLength(0);
  });

  it('zero-total account closes with no payments; shift can then close', async () => {
    const t = await setup();
    const { accountId, lineIds } = await t.send('MESA 6', [t.line(t.churrasco), t.line(t.cerveza)]);
    for (const id of lineIds) expect((await t.admin.post(`/api/lines/${id}/void`)).statusCode).toBe(200);
    const jobsBefore = t.jobs().length;
    const res = await t.admin.post(`/api/accounts/${accountId}/charge`, { payments: [], tip: 0 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ receiptJobId: null });
    expect(t.account(accountId).status).toBe('pagada');
    expect(t.payments(accountId)).toHaveLength(0);
    expect(t.jobs()).toHaveLength(jobsBefore);
    expect(t.stateOf('MESA 6')).toBe('libre');
    expect((await t.admin.post('/api/shift/close')).statusCode).toBe(200);
  });

  it('account with a non-zero total still rejects empty payments', async () => {
    const t = await setup();
    const { accountId } = await t.send('MESA 6', [t.line(t.churrasco)]);
    const res = await t.admin.post(`/api/accounts/${accountId}/charge`, { payments: [], tip: 0 });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('DATOS_INVALIDOS');
    expect(t.account(accountId).status).toBe('abierta');
  });

  it('mesero → 403', async () => {
    const t = await setup();
    const { accountId } = await t.send('MESA 1', [t.line(t.churrasco, 2)]);
    const res = await t.mesero.post(`/api/accounts/${accountId}/charge`, {
      payments: [{ method: 'efectivo', amount: 90000 }],
      tip: 0,
    });
    expect(res.statusCode).toBe(403);
  });

  it('consumo personal → cortesia without payments', async () => {
    const t = await setup();
    const { accountId } = await t.send('Consumo personal', [t.line(t.churrasco)]);
    const withPayment = await t.admin.post(`/api/accounts/${accountId}/charge`, {
      payments: [{ method: 'efectivo', amount: 45000 }],
      tip: 0,
    });
    expect(withPayment.json().error).toBe('DATOS_INVALIDOS');
    expect(
      (await t.admin.post(`/api/accounts/${accountId}/charge`, { payments: [], tip: 1000 })).json().error,
    ).toBe('DATOS_INVALIDOS');
    const res = await t.admin.post(`/api/accounts/${accountId}/charge`, { payments: [], tip: 0 });
    expect(res.statusCode).toBe(200);
    expect(t.account(accountId).status).toBe('cortesia');
    expect(t.payments(accountId)).toHaveLength(0);
    expect(t.stateOf('Consumo personal')).toBe('libre');
  });

  it('charging one of two split accounts leaves table ocupada', async () => {
    const t = await setup();
    const { accountId, lineIds } = await t.send('MESA 3', [t.line(t.cerveza, 3), t.line(t.churrasco)]);
    const { newAccountId } = (
      await t.mesero.post(`/api/accounts/${accountId}/split`, { moves: [{ lineId: lineIds[0], qty: 3 }] })
    ).json();
    const res = await t.admin.post(`/api/accounts/${newAccountId}/charge`, {
      payments: [{ method: 'transferencia', amount: 27000 }],
      tip: 0,
    });
    expect(res.statusCode).toBe(200);
    expect(t.stateOf('MESA 3')).toBe('ocupada');
    const rest = await t.admin.post(`/api/accounts/${accountId}/charge`, {
      payments: [{ method: 'efectivo', amount: 45000 }],
      tip: 0,
    });
    expect(rest.statusCode).toBe(200);
    expect(t.stateOf('MESA 3')).toBe('libre');
  });
});

describe('POST /api/accounts/:id/receipt/reprint', () => {
  it('reprints a paid account with COPIA; unpaid → 409', async () => {
    const t = await setup();
    const { accountId } = await t.send('MESA 1', [t.line(t.churrasco, 2)]);
    const unpaid = await t.admin.post(`/api/accounts/${accountId}/receipt/reprint`);
    expect(unpaid.statusCode).toBe(409);
    expect(unpaid.json().error).toBe('CUENTA_NO_PAGADA');
    await t.admin.post(`/api/accounts/${accountId}/charge`, {
      payments: [
        { method: 'efectivo', amount: 50000 },
        { method: 'tarjeta', amount: 48333 },
      ],
      tip: 8333,
    });
    expect((await t.mesero.post(`/api/accounts/${accountId}/receipt/reprint`)).statusCode).toBe(403);
    const before = t.jobs().length;
    const res = await t.admin.post(`/api/accounts/${accountId}/receipt/reprint`);
    expect(res.statusCode).toBe(200);
    const jobs = t.jobs();
    expect(jobs).toHaveLength(before + 1);
    const copy = jobs[jobs.length - 1];
    expect(copy.target).toBe('bar');
    expect(copy.text).toContain('COPIA');
    expect(copy.text).toContain('RECIBO');
    expect(copy.text).toContain('$ 98.333');
    expect(copy.text).toContain('$ 48.333');
  });
});

describe('shift guard', () => {
  it('billing endpoints need an open shift', async () => {
    const t = await setup({ openShift: false });
    expect((await t.admin.post('/api/accounts/1/split', { moves: [] })).json().error).toBe('TURNO_CERRADO');
    expect((await t.admin.post('/api/accounts/1/charge', { payments: [], tip: 0 })).json().error).toBe('TURNO_CERRADO');
    expect((await t.admin.get('/api/accounts/1/bill')).json().error).toBe('TURNO_CERRADO');
  });

  it('receipt reprint works without an open shift (dueño/admin only)', async () => {
    const t = await setup();
    const { accountId } = await t.send('MESA 1', [t.line(t.churrasco, 2)]);
    await t.admin.post(`/api/accounts/${accountId}/charge`, { payments: [{ method: 'efectivo', amount: 98333 }], tip: 8333 });
    expect((await t.admin.post('/api/shift/close')).statusCode).toBe(200);
    expect((await t.mesero.post(`/api/accounts/${accountId}/receipt/reprint`)).statusCode).toBe(403);
    const res = await t.admin.post(`/api/accounts/${accountId}/receipt/reprint`);
    expect(res.statusCode).toBe(200);
    const last = t.jobs()[t.jobs().length - 1];
    expect(last.text).toContain('RECIBO');
    expect(last.text).toContain('COPIA');
    expect((await t.admin.post('/api/accounts/9999/receipt/reprint')).json().error).toBe('CUENTA_NO_ENCONTRADA');
  });
});

describe('GET /api/accounts/paid?shift=current', () => {
  it("lists the current shift's paid accounts with payments, newest first", async () => {
    const t = await setup();
    const a = await t.send('MESA 1', [t.line(t.churrasco, 2)]);
    const b = await t.send('MESA 4', [t.line(t.cerveza)]);
    const voided = await t.send('MESA 6', [t.line(t.cerveza)]);
    const open = await t.send('MESA 2', [t.line(t.cerveza)]);
    const cortesia = await t.send('Consumo personal', [t.line(t.cerveza)]);
    t.clock.set(new Date('2026-01-01T13:00:00-05:00'));
    await t.admin.post(`/api/accounts/${a.accountId}/charge`, {
      payments: [
        { method: 'efectivo', amount: 50000 },
        { method: 'tarjeta', amount: 48333 },
      ],
      tip: 8333,
    });
    t.clock.set(new Date('2026-01-01T14:00:00-05:00'));
    t.db.prepare("UPDATE accounts SET name = 'Pedro' WHERE id = ?").run(b.accountId);
    await t.admin.post(`/api/accounts/${b.accountId}/charge`, { payments: [{ method: 'transferencia', amount: 9000 }], tip: 0 });
    await t.admin.post(`/api/lines/${voided.lineIds[0]}/void`);
    await t.admin.post(`/api/accounts/${voided.accountId}/charge`, { payments: [], tip: 0 });
    await t.admin.post(`/api/accounts/${cortesia.accountId}/charge`, { payments: [], tip: 0 });

    const res = await t.admin.get('/api/accounts/paid?shift=current');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { id: b.accountId, tableName: 'MESA 4', accountName: 'Pedro', total: 9000, tip: 0, paidAt: new Date('2026-01-01T14:00:00-05:00').toISOString() },
      { id: a.accountId, tableName: 'MESA 1', accountName: null, total: 90000, tip: 8333, paidAt: new Date('2026-01-01T13:00:00-05:00').toISOString() },
    ]);
    expect(t.account(open.accountId).status).toBe('abierta');
  });

  it('guards: mesero 403, closed shift 409, bad shift param 400', async () => {
    const t = await setup();
    expect((await t.mesero.get('/api/accounts/paid?shift=current')).statusCode).toBe(403);
    expect((await t.admin.get('/api/accounts/paid')).json().error).toBe('DATOS_INVALIDOS');
    const closed = await setup({ openShift: false });
    expect((await closed.admin.get('/api/accounts/paid?shift=current')).json().error).toBe('TURNO_CERRADO');
  });
});
