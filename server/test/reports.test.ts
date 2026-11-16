import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { makeTestApp } from './helpers';
import { decode } from '../src/printing/escpos';
import { seedDefaultTables } from '../src/tables/service';

let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function setup(cashBase = 0) {
  const t = await makeTestApp();
  cleanup.push(() => t.app.close());
  seedDefaultTables(t.db);
  const admin = await t.as('admin');
  expect((await admin.post('/api/shift/open', { cashBase })).statusCode).toBe(201);
  const w1 = await t.as('mesero');
  const w2 = await t.as('mesero');
  const cat = Number(t.db.prepare("INSERT INTO categories (name, target) VALUES ('Platos', 'cocina')").run().lastInsertRowid);
  const addProduct = (name: string, price: number) =>
    Number(t.db.prepare('INSERT INTO products (category_id, name, price) VALUES (?, ?, ?)').run(cat, name, price).lastInsertRowid);
  const tableId = (name: string) => (t.db.prepare('SELECT id FROM tables WHERE name = ?').get(name) as { id: number }).id;
  const send = async (w: typeof w1, table: string, productId: number, qty = 1) => {
    const res = await w.post('/api/orders/send', {
      requestId: randomUUID(),
      tableId: tableId(table),
      lines: [{ productId, qty, note: '', modifierIds: [] }],
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { accountId: number }).accountId;
  };
  const charge = async (id: number, payments: { method: string; amount: number }[], tip: number) =>
    expect((await admin.post(`/api/accounts/${id}/charge`, { payments, tip })).statusCode).toBe(200);
  return { ...t, admin, w1, w2, addProduct, send, charge, tableId };
}

describe('reports', () => {
  it('splits sales by waiter with tips separate; mesero sees only self; courtesy excluded', async () => {
    const t = await setup();
    const plato = t.addProduct('Plato', 90000);
    const otro = t.addProduct('Otro', 50000);
    const cortesia = t.addProduct('Cortesia', 20000);
    const a1 = await t.send(t.w1, 'MESA 1', plato);
    const a2 = await t.send(t.w2, 'MESA 2', otro);
    await t.charge(a1, [{ method: 'tarjeta', amount: 98333 }], 8333);
    await t.charge(a2, [{ method: 'efectivo', amount: 50000 }], 0);
    t.db.prepare("INSERT INTO tables (name, kind) VALUES ('CP', 'consumo_personal')").run();
    const a3 = await t.send(t.w1, 'CP', cortesia);
    await t.charge(a3, [], 0);

    const res = await t.admin.get('/api/reports/sales?shift=current');
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r.total).toBe(140000);
    expect(r.tips).toBe(8333);
    expect(r.accounts).toBe(2);
    expect(r.avgTicket).toBe(70000);
    expect(r.byWaiter.map((w: { total: number; tips: number }) => [w.total, w.tips])).toEqual([[90000, 8333], [50000, 0]]);
    expect(r.byMethod).toEqual({ efectivo: 50000, tarjeta: 98333, transferencia: 0 });
    expect(r.courtesy).toEqual({ accounts: 1, total: 20000 });
    expect(r.byCategory).toEqual([{ name: 'Platos', total: 140000 }]);
    expect(r.byProduct[0]).toEqual({ name: 'Plato', qty: 1, total: 90000 });
    expect(r.base + r.tax).toBe(r.total);

    const mine = (await t.w2.get(`/api/reports/sales?shift=current&waiterId=${t.w1.user.id}`)).json();
    expect(mine.byWaiter).toHaveLength(1);
    expect(mine.byWaiter[0].waiterId).toBe(t.w2.user.id);
    expect(mine.total).toBe(50000);
  });

  it('filters by local date and handles missing shift', async () => {
    const t = await setup();
    const p = t.addProduct('Plato', 10000);
    await t.charge(await t.send(t.w1, 'MESA 1', p), [{ method: 'efectivo', amount: 10000 }], 0);
    const hit = (await t.admin.get('/api/reports/sales?from=2026-01-01&to=2026-01-01')).json();
    expect(hit.total).toBe(10000);
    const miss = (await t.admin.get('/api/reports/sales?from=2026-01-02')).json();
    expect(miss.total).toBe(0);
    expect((await t.admin.get('/api/reports/sales?from=bad')).statusCode).toBe(400);
    await t.admin.post('/api/shift/close');
    const res = await t.admin.get('/api/reports/sales?shift=current');
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('TURNO_CERRADO');
  });

  it('close returns summary with expected cash and prints it to bar', async () => {
    const t = await setup(200000);
    const p = t.addProduct('Plato', 50000);
    await t.charge(await t.send(t.w1, 'MESA 1', p), [{ method: 'efectivo', amount: 50000 }], 0);
    const p2 = t.addProduct('Plato2', 40000);
    await t.charge(await t.send(t.w1, 'MESA 2', p2), [{ method: 'efectivo', amount: 44000 }], 4000);
    t.db.prepare("INSERT INTO tables (name, kind) VALUES ('DOM', 'domicilio_por_pagar')").run();
    await t.send(t.w1, 'DOM', p);
    const res = await t.admin.post('/api/shift/close');
    expect(res.statusCode).toBe(200);
    const { shift, summary } = res.json();
    expect(shift.closedAt).not.toBeNull();
    expect(summary.expectedCash).toBe(294000);
    expect(summary.cashBase).toBe(200000);
    expect(summary.pendingDomicilios).toEqual([{ name: 'DOM', total: 50000 }]);
    const jobs = t.db.prepare("SELECT target, payload FROM print_jobs WHERE target = 'bar' ORDER BY id").all() as { payload: Buffer }[];
    expect(decode(jobs[jobs.length - 1].payload)).toContain('CIERRE DE TURNO');
  });
});
