import { describe, it, expect, afterEach } from 'vitest';
import { makeTestApp } from './helpers';
import { toLocalWallClock } from '../src/reservations/time';

let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

// Colombia is UTC-5: 18:05 local = 23:05Z.
const at = (hhmm: string) => new Date(`2026-03-10T${hhmm}:00-05:00`);

async function setup() {
  const t = await makeTestApp({ now: at('12:00') });
  cleanup.push(() => t.app.close());
  const admin = await t.as('admin');
  const mesero = await t.as('mesero');
  const tableId = (await admin.post('/api/tables', { name: 'Mesa 5', x: 0, y: 0 })).json().id as number;
  const body = (startsAt: string, extra: object = {}) => ({
    name: 'Ana',
    phone: '300 123 4567',
    people: 4,
    tableId,
    startsAt,
    ...extra,
  });
  const floorTable = async () => {
    const f = (await admin.get('/api/floor')).json() as Array<{ id: number; state: string; reservation: unknown }>;
    return f.find((x) => x.id === tableId)!;
  };
  const openShift = () =>
    t.db.prepare('INSERT INTO shifts (opened_by, opened_at, cash_base) VALUES (?, ?, 0)').run(admin.user.id, at('12:00').toISOString());
  return { ...t, admin, mesero, tableId, body, floorTable, openShift };
}

describe('reservations', () => {
  it('converts to Colombia wall clock', () => {
    expect(toLocalWallClock(new Date('2026-03-10T23:05:00Z'))).toBe('2026-03-10T18:05');
    expect(toLocalWallClock(new Date('2026-03-11T03:00:00Z'))).toBe('2026-03-10T22:00');
  });

  it('detects conflicts (strict 2h), force, cancel', async () => {
    const t = await setup();
    const first = await t.admin.post('/api/reservations', t.body('2026-03-10T19:00'));
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ status: 'activa', createdBy: t.admin.user.id, updatedBy: t.admin.user.id });
    const clash = await t.admin.post('/api/reservations', t.body('2026-03-10T20:30'));
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toBe('CHOQUE');
    expect(clash.json().conflicts).toHaveLength(1);
    expect((await t.admin.post('/api/reservations', t.body('2026-03-10T21:00'))).statusCode).toBe(201);
    expect((await t.admin.post('/api/reservations', t.body('2026-03-10T20:30', { force: true }))).statusCode).toBe(201);
    await t.admin.post(`/api/reservations/${first.json().id}/cancel`);
    const other = await t.admin.post('/api/reservations', t.body('2026-03-10T19:30'));
    expect(other.statusCode).toBe(409); // still clashes with 20:30/21:00
    expect(other.json().conflicts.map((c: { startsAt: string }) => c.startsAt)).not.toContain('2026-03-10T19:00');
  });

  it('floor shows reservada only inside the window', async () => {
    const t = await setup();
    await t.admin.post('/api/reservations', t.body('2026-03-10T19:00'));
    t.clock.set(at('17:55'));
    expect((await t.floorTable()).state).toBe('libre');
    t.clock.set(at('18:05'));
    expect(await t.floorTable()).toMatchObject({
      state: 'reservada',
      reservation: { name: 'Ana', startsAt: '2026-03-10T19:00' },
    });
    t.clock.set(at('19:31'));
    expect((await t.floorTable()).state).toBe('libre');
  });

  it('mesero can create; validation lists fields', async () => {
    const t = await setup();
    expect((await t.mesero.post('/api/reservations', t.body('2026-03-10T19:00'))).statusCode).toBe(201);
    const bad = await t.mesero.post('/api/reservations', {
      name: ' ',
      phone: 'abc',
      people: 0,
      tableId: 9999,
      startsAt: '2026-02-30T10:00',
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({
      error: 'DATOS_INVALIDOS',
      fields: ['name', 'phone', 'people', 'tableId', 'startsAt'],
    });
  });

  it('lists by local date range with names, excludes cancelled', async () => {
    const t = await setup();
    const a = await t.admin.post('/api/reservations', t.body('2026-03-10T23:30'));
    await t.admin.post('/api/reservations', t.body('2026-03-11T00:10', { force: true }));
    const c = await t.admin.post('/api/reservations', t.body('2026-03-12T19:00'));
    await t.admin.post(`/api/reservations/${c.json().id}/cancel`);
    const r = await t.mesero.get('/api/reservations?from=2026-03-10&to=2026-03-11');
    const list = r.json();
    expect(list.map((x: { startsAt: string }) => x.startsAt)).toEqual(['2026-03-10T23:30', '2026-03-11T00:10']);
    expect(list[0]).toMatchObject({ id: a.json().id, tableName: 'Mesa 5', createdByName: t.admin.user.name });
    expect((await t.admin.get('/api/reservations?from=2026-03-11&to=2026-03-11')).json()).toHaveLength(1);
  });

  it('update excludes itself, tracks updatedBy; cancel twice is 409', async () => {
    const t = await setup();
    const a = (await t.admin.post('/api/reservations', t.body('2026-03-10T19:00'))).json();
    const u = await t.mesero.put(`/api/reservations/${a.id}`, t.body('2026-03-10T19:30', { people: 6 }));
    expect(u.statusCode).toBe(200);
    expect(u.json()).toMatchObject({ people: 6, startsAt: '2026-03-10T19:30', updatedBy: t.mesero.user.id });
    expect((await t.admin.post(`/api/reservations/${a.id}/cancel`)).statusCode).toBe(200);
    const again = await t.admin.post(`/api/reservations/${a.id}/cancel`);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('RESERVA_NO_ACTIVA');
    expect((await t.admin.post('/api/reservations/9999/cancel')).json().error).toBe('RESERVA_NO_ENCONTRADA');
  });

  it('arrived needs an open shift, opens the table, and is not repeatable', async () => {
    const t = await setup();
    const a = (await t.admin.post('/api/reservations', t.body('2026-03-10T19:00'))).json();
    const closed = await t.mesero.post(`/api/reservations/${a.id}/arrived`);
    expect(closed.statusCode).toBe(409);
    expect(closed.json().error).toBe('TURNO_CERRADO');
    t.openShift();
    t.clock.set(at('18:30'));
    const ok = await t.mesero.post(`/api/reservations/${a.id}/arrived`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe('llego');
    expect((await t.floorTable()).state).toBe('ocupada');
    expect((await t.admin.post(`/api/reservations/${a.id}/arrived`)).json().error).toBe('RESERVA_NO_ACTIVA');
  });

  it('arrived on an occupied table does not create a second account; multiple tables get a named one', async () => {
    const t = await setup();
    t.openShift();
    const shiftId = (t.db.prepare('SELECT id FROM shifts').get() as { id: number }).id;
    t.db
      .prepare('INSERT INTO accounts (table_id, opened_by, opened_at, shift_id) VALUES (?, ?, ?, ?)')
      .run(t.tableId, t.admin.user.id, at('12:00').toISOString(), shiftId);
    t.clock.set(at('18:30'));
    const a = (await t.admin.post('/api/reservations', t.body('2026-03-10T19:00'))).json();
    expect(await t.floorTable()).toMatchObject({ state: 'ocupada', reservation: { name: 'Ana' } });
    await t.admin.post(`/api/reservations/${a.id}/arrived`);
    expect(t.db.prepare('SELECT COUNT(*) n FROM accounts WHERE table_id = ?').get(t.tableId)).toEqual({ n: 1 });

    const multi = (await t.admin.post('/api/tables', { name: 'Terraza', x: 1, y: 0, multiple: true })).json().id;
    const b = (await t.admin.post('/api/reservations', t.body('2026-03-10T19:00', { tableId: multi, name: 'Luis' }))).json();
    await t.admin.post(`/api/reservations/${b.id}/arrived`);
    expect(t.db.prepare('SELECT name FROM accounts WHERE table_id = ?').all(multi)).toEqual([{ name: 'Luis' }]);
  });
});
