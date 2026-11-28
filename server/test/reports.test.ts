import { describe, it, expect, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { makeTestApp } from './helpers';
import { decode } from '../src/printing/escpos';
import { seedDefaultTables } from '../src/tables/service';
import { salesReport } from '../src/reports/service';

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
    t.db.prepare("INSERT INTO tables (name, kind) VALUES ('CP', 'consumo_personal')").run();
    await t.charge(await t.send(t.w1, 'CP', p2), [], 0);
    const res = await t.admin.post('/api/shift/close');
    expect(res.statusCode).toBe(200);
    const { shift, summary } = res.json();
    expect(shift.closedAt).not.toBeNull();
    expect(summary.expectedCash).toBe(294000);
    expect(summary.cashBase).toBe(200000);
    expect(summary.pendingDomicilios).toEqual([{ name: 'DOM', total: 50000 }]);
    const jobs = t.db.prepare("SELECT target, payload FROM print_jobs WHERE target = 'bar' ORDER BY id").all() as { payload: Buffer }[];
    expect(decode(jobs[jobs.length - 1].payload)).toContain('CIERRE DE TURNO');
    expect(summary.courtesy).toEqual({ accounts: 1, total: 40000 });
    expect(decode(jobs[jobs.length - 1].payload)).toContain('Cortesías: 1 · $ 40.000');
  });

  it('a report for one shift ignores other shifts\' accounts (sales and cortesías)', async () => {
    const t = await setup();
    const p = t.addProduct('Plato', 10000);
    t.db.prepare("INSERT INTO tables (name, kind) VALUES ('CP', 'consumo_personal')").run();
    const first = (t.db.prepare('SELECT id FROM shifts ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
    await t.charge(await t.send(t.w1, 'MESA 1', p), [{ method: 'efectivo', amount: 10000 }], 0);
    await t.charge(await t.send(t.w1, 'CP', p, 3), [], 0);
    expect((await t.admin.post('/api/shift/close')).statusCode).toBe(200);
    expect((await t.admin.post('/api/shift/open', { cashBase: 0 })).statusCode).toBe(201);
    const p2 = t.addProduct('Plato2', 20000);
    await t.charge(await t.send(t.w2, 'MESA 2', p2), [{ method: 'tarjeta', amount: 22000 }], 2000);
    await t.charge(await t.send(t.w2, 'CP', p2), [], 0);

    const one = (await t.admin.get(`/api/reports/sales?shift=${first}`)).json();
    expect(one.total).toBe(10000);
    expect(one.accounts).toBe(1);
    expect(one.tips).toBe(0);
    expect(one.byMethod).toEqual({ efectivo: 10000, tarjeta: 0, transferencia: 0 });
    expect(one.byWaiter.map((w: { waiterId: number }) => w.waiterId)).toEqual([t.w1.user.id]);
    expect(one.courtesy).toEqual({ accounts: 1, total: 30000 });

    const cur = (await t.admin.get('/api/reports/sales?shift=current')).json();
    expect(cur.total).toBe(20000);
    expect(cur.tips).toBe(2000);
    expect(cur.byProduct).toEqual([{ name: 'Plato2', qty: 1, total: 20000 }]);
    expect(cur.courtesy).toEqual({ accounts: 1, total: 20000 });

    const all = (await t.admin.get('/api/reports/sales')).json();
    expect(all.total).toBe(30000);
    expect(all.courtesy).toEqual({ accounts: 2, total: 50000 });
  });

  it('schema has the indexes reports rely on', async () => {
    const t = await setup();
    const idx = (t.db.prepare("SELECT tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all() as {
      tbl_name: string;
      sql: string;
    }[]).map((r) => `${r.tbl_name}(${/\(([^)]*)\)/.exec(r.sql)![1].trim()})`);
    for (const want of [
      'order_lines(account_id)',
      'payments(account_id)',
      'payments(shift_id)',
      'payments(paid_at)',
      'accounts(status)',
      'accounts(table_id)',
      'print_jobs(status)',
    ]) {
      expect(idx).toContain(want);
    }
  });

  it('runs a constant number of queries regardless of the number of accounts (no N+1)', async () => {
    const t = await setup();
    const p = t.addProduct('Plato', 10000);
    const countQueries = () => {
      let n = 0;
      const prepare = t.db.prepare.bind(t.db);
      const spy = vi.spyOn(t.db, 'prepare').mockImplementation(((sql: string) => {
        const st = prepare(sql);
        for (const k of ['all', 'get', 'iterate'] as const) {
          const orig = (st as any)[k].bind(st);
          (st as any)[k] = (...a: unknown[]) => {
            n += 1;
            return orig(...a);
          };
        }
        return st;
      }) as never);
      salesReport(t.db, { shiftId: 1 });
      spy.mockRestore();
      return n;
    };
    await t.charge(await t.send(t.w1, 'MESA 1', p), [{ method: 'efectivo', amount: 10000 }], 0);
    const few = countQueries();
    for (const m of ['MESA 2', 'MESA 3', 'MESA 4', 'MESA 5']) {
      await t.charge(await t.send(t.w2, m, p), [{ method: 'efectivo', amount: 10000 }], 0);
    }
    expect(countQueries()).toBe(few);
  });
});
