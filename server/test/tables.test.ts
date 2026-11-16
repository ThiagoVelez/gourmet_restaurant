import { describe, it, expect, afterEach } from 'vitest';
import { makeTestApp } from './helpers';
import { seedDefaultTables, floorState } from '../src/tables/service';

let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function setup() {
  const t = await makeTestApp();
  cleanup.push(() => t.app.close());
  const admin = await t.as('admin');
  const shiftId = Number(
    t.db
      .prepare('INSERT INTO shifts (opened_by, opened_at, cash_base) VALUES (?, ?, 0)')
      .run(admin.user.id, '2026-01-01T12:00:00.000Z').lastInsertRowid,
  );
  const productId = Number(
    t.db.prepare("INSERT INTO categories (name, target) VALUES ('C', 'cocina')").run().lastInsertRowid,
  );
  const prod = Number(
    t.db
      .prepare("INSERT INTO products (category_id, name, price, tax_kind) VALUES (?, 'P', 45000, 'impoconsumo')")
      .run(productId).lastInsertRowid,
  );
  function addAccount(tableId: number, status: string, qty = 2) {
    const acc = Number(
      t.db
        .prepare('INSERT INTO accounts (table_id, opened_by, opened_at, status, shift_id) VALUES (?, ?, ?, ?, ?)')
        .run(tableId, admin.user.id, '2026-01-01T12:00:00.000Z', status, shiftId).lastInsertRowid,
    );
    t.db
      .prepare(
        `INSERT INTO order_lines (account_id, product_id, name, unit_price, tax_kind, qty, target, added_by)
         VALUES (?, ?, 'P', 45000, 'impoconsumo', ?, 'cocina', ?)`,
      )
      .run(acc, prod, qty, admin.user.id);
    return acc;
  }
  return { ...t, admin, addAccount };
}

describe('tables', () => {
  it('new table is libre with total 0; open account makes it ocupada with total', async () => {
    const t = await setup();
    const res = await t.admin.post('/api/tables', { name: 'MESA 1', x: 1, y: 2 });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    const mesero = await t.as('mesero');
    let floor = (await mesero.get('/api/floor')).json();
    expect(floor).toHaveLength(1);
    expect(floor[0]).toMatchObject({ name: 'MESA 1', x: 1, y: 2, multiple: false, kind: 'normal', state: 'libre', total: 0, reservation: null });
    t.addAccount(id, 'abierta');
    floor = (await mesero.get('/api/floor')).json();
    expect(floor[0].state).toBe('ocupada');
    expect(floor[0].total).toBe(90000);
    expect(floor[0].accounts[0]).toMatchObject({ status: 'abierta', total: 90000, openedBy: t.admin.user.id });
  });

  it('precuenta takes precedence', async () => {
    const t = await setup();
    const id = (await t.admin.post('/api/tables', { name: 'M', x: 0, y: 0 })).json().id;
    t.addAccount(id, 'abierta');
    t.addAccount(id, 'precuenta');
    const f = floorState(t.db, new Date());
    expect(f[0].state).toBe('precuenta');
    expect(f[0].total).toBe(180000);
  });

  it('uses injected upcoming reservation', async () => {
    const t = await setup();
    await t.admin.post('/api/tables', { name: 'M', x: 0, y: 0 });
    const f = floorState(t.db, new Date(), () => ({ name: 'Ana', startsAt: '2026-01-01T20:00:00.000Z' }));
    expect(f[0].state).toBe('reservada');
    expect(f[0].reservation).toEqual({ name: 'Ana', startsAt: '2026-01-01T20:00:00.000Z' });
  });

  it('layout moves two tables atomically; invalid layout changes nothing', async () => {
    const t = await setup();
    const a = (await t.admin.post('/api/tables', { name: 'A', x: 0, y: 0 })).json().id;
    const b = (await t.admin.post('/api/tables', { name: 'B', x: 1, y: 0 })).json().id;
    const ok = await t.admin.put('/api/tables/layout', [{ id: a, x: 5, y: 5 }, { id: b, x: 6, y: 6 }]);
    expect(ok.statusCode).toBe(200);
    const bad = await t.admin.put('/api/tables/layout', [{ id: a, x: 9, y: 9 }, { id: 9999, x: 1, y: 1 }]);
    expect(bad.statusCode).toBe(404);
    const rows = floorState(t.db, new Date());
    expect(rows.find((r) => r.id === a)).toMatchObject({ x: 5, y: 5 });
    expect(rows.find((r) => r.id === b)).toMatchObject({ x: 6, y: 6 });
  });

  it('delete with open account is 409; otherwise soft delete; validation and roles', async () => {
    const t = await setup();
    const id = (await t.admin.post('/api/tables', { name: 'A', x: 0, y: 0 })).json().id;
    t.addAccount(id, 'abierta');
    const r = await t.admin.del(`/api/tables/${id}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('MESA_CON_CUENTA');
    const id2 = (await t.admin.post('/api/tables', { name: 'B', x: 1, y: 0 })).json().id;
    expect((await t.admin.del(`/api/tables/${id2}`)).statusCode).toBe(200);
    expect(floorState(t.db, new Date()).map((x) => x.id)).toEqual([id]);
    expect((await t.admin.del('/api/tables/9999')).json().error).toBe('MESA_NO_ENCONTRADA');
    expect((await t.admin.put('/api/tables/9999', { name: 'Z' })).statusCode).toBe(404);
    expect((await t.admin.post('/api/tables', { name: 'X', x: -1, y: 0 })).json().error).toBe('DATOS_INVALIDOS');
    expect((await t.admin.post('/api/tables', { name: 'X', x: 1.5, y: 0 })).statusCode).toBe(400);
    const mesero = await t.as('mesero');
    expect((await mesero.post('/api/tables', { name: 'X', x: 0, y: 0 })).statusCode).toBe(403);
    const upd = await t.admin.put(`/api/tables/${id}`, { name: 'A2', x: 3 });
    expect(upd.json()).toMatchObject({ name: 'A2', x: 3, y: 0 });
  });

  it('seed creates 26 tables once', async () => {
    const t = await setup();
    seedDefaultTables(t.db);
    const rows = floorState(t.db, new Date());
    expect(rows).toHaveLength(26);
    expect(rows.find((r) => r.name === 'Mesa extra')!.multiple).toBe(true);
    expect(rows.find((r) => r.name === 'Caja')!.multiple).toBe(true);
    expect(rows.find((r) => r.name === 'Domicilio por pagar')!.kind).toBe('domicilio_por_pagar');
    expect(rows.find((r) => r.name === 'Consumo personal')!.kind).toBe('consumo_personal');
    seedDefaultTables(t.db);
    expect(floorState(t.db, new Date())).toHaveLength(26);
  });
});
