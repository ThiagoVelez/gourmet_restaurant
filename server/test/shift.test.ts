import { describe, it, expect, afterEach } from 'vitest';
import { makeTestApp } from './helpers';
import { authenticate, requireOpenShift } from '../src/http/auth';

let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function setup() {
  const t = await makeTestApp();
  cleanup.push(() => t.app.close());
  t.app.get('/test/guarded', { preHandler: [authenticate, requireOpenShift] }, async () => ({ ok: true }));
  return t;
}

type T = Awaited<ReturnType<typeof setup>>;
function addAccount(t: T, tableName: string, kind: string, status: string, userId: number, shiftId: number) {
  const tb = t.db.prepare('INSERT INTO tables (name, kind) VALUES (?, ?)').run(tableName, kind);
  t.db
    .prepare('INSERT INTO accounts (table_id, opened_by, opened_at, status, shift_id) VALUES (?, ?, ?, ?, ?)')
    .run(tb.lastInsertRowid, userId, '2026-01-01T12:00:00.000Z', status, shiftId);
}

describe('shift', () => {
  it('GET returns null before opening, the shift after', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    expect((await mesero.get('/api/shift')).json()).toEqual({ shift: null });
    const admin = await t.as('admin');
    const res = await admin.post('/api/shift/open', { cashBase: 50000 });
    expect(res.statusCode).toBe(201);
    expect(res.json().cashBase).toBe(50000);
    const cur = (await mesero.get('/api/shift')).json().shift;
    expect(cur.cashBase).toBe(50000);
    expect(cur.openedAt).toBe('2026-01-01T17:00:00.000Z');
    expect(cur.closedAt).toBeNull();
  });

  it('rejects opening twice and opening by a waiter, validates cashBase', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const mesero = await t.as('mesero');
    expect((await mesero.post('/api/shift/open', { cashBase: 0 })).statusCode).toBe(403);
    expect((await admin.post('/api/shift/open', { cashBase: -1 })).statusCode).toBe(400);
    expect((await admin.post('/api/shift/open', { cashBase: 1.5 })).json().error).toBe('DATOS_INVALIDOS');
    expect((await admin.post('/api/shift/open', {})).statusCode).toBe(201);
    const again = await admin.post('/api/shift/open', { cashBase: 0 });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('TURNO_ABIERTO');
  });

  it('blocks close while a regular table has an open account', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const shiftId = (await admin.post('/api/shift/open', { cashBase: 0 })).json().id;
    addAccount(t, 'MESA 5', 'normal', 'abierta', admin.user.id, shiftId);
    addAccount(t, 'MESA 6', 'normal', 'precuenta', admin.user.id, shiftId);
    const res = await admin.post('/api/shift/close');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'MESAS_ABIERTAS', tables: ['MESA 5', 'MESA 6'] });
  });

  it('closes when only a domicilio_por_pagar account is open', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const shiftId = (await admin.post('/api/shift/open', { cashBase: 0 })).json().id;
    addAccount(t, 'Domicilio por pagar', 'domicilio_por_pagar', 'abierta', admin.user.id, shiftId);
    t.clock.set(new Date('2026-01-01T23:00:00Z'));
    const res = await admin.post('/api/shift/close');
    expect(res.statusCode).toBe(200);
    const { shift } = res.json();
    expect(shift.closedAt).toBe('2026-01-01T23:00:00.000Z');
    expect(shift.closedBy).toBe(admin.user.id);
    expect((await admin.get('/api/shift')).json()).toEqual({ shift: null });
    expect((await admin.post('/api/shift/close')).json().error).toBe('TURNO_CERRADO');
  });

  it('waiter cannot close', async () => {
    const t = await setup();
    const mesero = await t.as('mesero');
    expect((await mesero.post('/api/shift/close')).statusCode).toBe(403);
  });

  it('requireOpenShift guards routes', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const mesero = await t.as('mesero');
    const before = await mesero.get('/test/guarded');
    expect(before.statusCode).toBe(409);
    expect(before.json().error).toBe('TURNO_CERRADO');
    await admin.post('/api/shift/open', { cashBase: 0 });
    expect((await mesero.get('/test/guarded')).statusCode).toBe(200);
  });
});
