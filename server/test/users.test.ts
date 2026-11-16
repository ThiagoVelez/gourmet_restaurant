import { describe, it, expect, afterEach } from 'vitest';
import { makeTestApp } from './helpers';
import { openDb } from '../src/db/db';
import { createOwner, generatePin, hashSecret } from '../src/users/service';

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
const login = (t: Awaited<ReturnType<typeof setup>>, body: object) =>
  t.app.inject({ method: 'POST', url: '/api/login', payload: body });

describe('users and login', () => {
  it('admin creates a waiter, who logs in with the PIN', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const res = await admin.post('/api/users', { name: 'Santiago', role: 'mesero' });
    expect(res.statusCode).toBe(201);
    const { id, pin } = res.json();
    expect(pin).toMatch(/^\d{4}$/);

    const waiters = await t.app.inject({ method: 'GET', url: '/api/login/waiters' });
    expect(waiters.json()).toContainEqual({ id, name: 'Santiago' });

    const ok = await login(t, { userId: id, pin });
    expect(ok.statusCode).toBe(200);
    const { token, user } = ok.json();
    expect(user).toEqual({ id, name: 'Santiago', role: 'mesero' });
    const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } });
    expect(me.json()).toEqual(user);

    const bad = await login(t, { userId: id, pin: pin === '4821' ? '4822' : '4821' });
    expect(bad.statusCode).toBe(401);
    expect(bad.json()).toEqual({ error: 'CREDENCIALES' });
  });

  it('username/password login only for dueno/admin; PIN login only for mesero', async () => {
    const t = await setup();
    await createOwner(t.db, { name: 'Ana', username: 'ana', password: 'secreto' });
    const ok = await login(t, { username: 'ana', password: 'secreto' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user.role).toBe('dueno');
    expect((await login(t, { username: 'ana', password: 'otra' })).statusCode).toBe(401);
    const admin = await t.as('admin');
    const w = (await admin.post('/api/users', { name: 'Luis', role: 'mesero' })).json();
    t.db.prepare('UPDATE users SET username = ?, password_hash = ? WHERE id = ?').run('luis', await hashSecret('pw'), w.id);
    expect((await login(t, { username: 'luis', password: 'pw' })).statusCode).toBe(401);
    expect((await login(t, { userId: 1, pin: '0000' })).statusCode).toBe(401);
  });

  it('requires authentication', async () => {
    const t = await setup();
    const res = await t.app.inject({ method: 'GET', url: '/api/users' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'NO_AUTENTICADO' });
  });

  it('GET /api/users never returns pin or hashes', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    await admin.post('/api/users', { name: 'Santiago', role: 'mesero' });
    const res = await admin.get('/api/users');
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toMatch(/pin|hash/i);
    expect(res.json().some((u: { name: string }) => u.name === 'Santiago')).toBe(true);
  });

  it('reset-pin returns a different PIN and the old one stops working', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const { id, pin } = (await admin.post('/api/users', { name: 'Santiago', role: 'mesero' })).json();
    const res = await admin.post(`/api/users/${id}/reset-pin`);
    expect(res.statusCode).toBe(200);
    const next = res.json().pin;
    expect(next).toMatch(/^\d{4}$/);
    expect(next).not.toBe(pin);
    expect((await login(t, { userId: id, pin })).statusCode).toBe(401);
    expect((await login(t, { userId: id, pin: next })).statusCode).toBe(200);
  });

  it('rejects empty names and enforces role rules on creation', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const owner = await t.as('dueno');
    const waiter = await t.as('mesero');
    const empty = await admin.post('/api/users', { name: '  ', role: 'mesero' });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toEqual({ error: 'NOMBRE_INVALIDO' });
    const body = { name: 'Otro', role: 'admin', username: 'otro', password: 'x' };
    const denied = await admin.post('/api/users', body);
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ error: 'SIN_PERMISO' });
    const created = await owner.post('/api/users', body);
    expect(created.statusCode).toBe(201);
    expect(created.json()).not.toHaveProperty('pin');
    expect((await waiter.post('/api/users', { name: 'X', role: 'mesero' })).statusCode).toBe(403);
  });

  it('deactivated user token stops working; logout invalidates token', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const w = await t.as('mesero');
    expect((await w.get('/api/me')).statusCode).toBe(200);
    const res = await admin.put(`/api/users/${w.user.id}`, { active: false });
    expect(res.statusCode).toBe(200);
    expect((await w.get('/api/me')).statusCode).toBe(401);
    const w2 = await t.as('mesero');
    expect((await w2.post('/api/logout')).statusCode).toBe(200);
    expect((await w2.get('/api/me')).statusCode).toBe(401);
  });
});

describe('user management security', () => {
  it('admin cannot update or reset targets that are dueno/admin', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const owner = await t.as('dueno');
    const other = await t.as('admin');
    for (const target of [owner.user.id, other.user.id]) {
      const put = await admin.put(`/api/users/${target}`, { name: 'X' });
      expect(put.statusCode).toBe(403);
      expect(put.json()).toEqual({ error: 'SIN_PERMISO' });
      expect((await admin.post(`/api/users/${target}/reset-pin`)).statusCode).toBe(403);
    }
  });

  it('password change works and revokes old sessions', async () => {
    const t = await setup();
    const owner = await t.as('dueno');
    const adminId = (
      await owner.post('/api/users', { name: 'Adm', role: 'admin', username: 'adm', password: 'viejo' })
    ).json().id;
    const { token } = (await login(t, { username: 'adm', password: 'viejo' })).json();
    const res = await owner.put(`/api/users/${adminId}`, { password: 'nuevo' });
    expect(res.statusCode).toBe(200);
    const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } });
    expect(me.statusCode).toBe(401);
    expect((await login(t, { username: 'adm', password: 'viejo' })).statusCode).toBe(401);
    expect((await login(t, { username: 'adm', password: 'nuevo' })).statusCode).toBe(200);
  });

  it('reset-pin invalidates existing sessions', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const { id, pin } = (await admin.post('/api/users', { name: 'Santiago', role: 'mesero' })).json();
    const { token } = (await login(t, { userId: id, pin })).json();
    await admin.post(`/api/users/${id}/reset-pin`);
    const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } });
    expect(me.statusCode).toBe(401);
  });

  it('a PUT that fails validation changes nothing', async () => {
    const t = await setup();
    const admin = await t.as('admin');
    const w = await t.as('mesero');
    const res = await admin.put(`/api/users/${w.user.id}`, { name: 'Nuevo', active: false, password: 'x' });
    expect(res.statusCode).toBe(400);
    const row = t.db.prepare('SELECT name, active FROM users WHERE id = ?').get(w.user.id);
    expect(row).toEqual({ name: w.user.name, active: 1 });
  });
});

describe('generatePin', () => {
  const seq = (...vals: number[]) => {
    let i = 0;
    return () => vals[i++];
  };
  it('skips trivial PINs', async () => {
    const db = openDb(':memory:');
    expect(await generatePin(db, seq(1234, 1111, 4821))).toBe('4821');
  });
  it('skips PINs already used by active waiters', async () => {
    const db = openDb(':memory:');
    db.prepare("INSERT INTO users (name, role, pin_hash) VALUES ('A','mesero',?)").run(await hashSecret('4821'));
    expect(await generatePin(db, seq(4821, 7305))).toBe('7305');
  });
  it('pads with leading zeros', async () => {
    const db = openDb(':memory:');
    expect(await generatePin(db, seq(42))).toBe('0042');
  });
});

describe('createOwner', () => {
  it('creates the first dueno and refuses a second', async () => {
    const db = openDb(':memory:');
    const id = await createOwner(db, { name: 'Ana', username: 'ana', password: 'x' });
    expect(id).toBeGreaterThan(0);
    await expect(createOwner(db, { name: 'B', username: 'b', password: 'y' })).rejects.toThrow(/dueño/);
  });
});

describe('login throttling', () => {
  const T0 = new Date('2026-01-01T12:00:00-05:00');
  const after = (ms: number) => new Date(T0.getTime() + ms);
  const MIN = 60_000;

  async function withWaiters() {
    const t = await makeTestApp({ now: T0 });
    cleanup.push(() => t.app.close());
    const admin = await t.as('admin');
    const a = (await admin.post('/api/users', { name: 'Ana', role: 'mesero' })).json() as { id: number; pin: string };
    const b = (await admin.post('/api/users', { name: 'Luis', role: 'mesero' })).json() as { id: number; pin: string };
    const wrong = (pin: string) => (pin === '9999' ? '9998' : '9999');
    return { ...t, a, b, wrong };
  }

  it('locks a waiter for 5 minutes after 5 consecutive wrong PINs', async () => {
    const t = await withWaiters();
    for (let i = 0; i < 5; i++) expect((await login(t, { userId: t.a.id, pin: t.wrong(t.a.pin) })).statusCode).toBe(401);
    const locked = await login(t, { userId: t.a.id, pin: t.a.pin });
    expect(locked.statusCode).toBe(429);
    expect(locked.json()).toEqual({ error: 'DEMASIADOS_INTENTOS' });
    // Other waiters are not affected.
    expect((await login(t, { userId: t.b.id, pin: t.b.pin })).statusCode).toBe(200);
    t.clock.set(after(4 * MIN));
    expect((await login(t, { userId: t.a.id, pin: t.a.pin })).statusCode).toBe(429);
    t.clock.set(after(5 * MIN + 1000));
    expect((await login(t, { userId: t.a.id, pin: t.a.pin })).statusCode).toBe(200);
  });

  it('a successful login resets the consecutive failure count', async () => {
    const t = await withWaiters();
    for (let i = 0; i < 4; i++) await login(t, { userId: t.a.id, pin: t.wrong(t.a.pin) });
    expect((await login(t, { userId: t.a.id, pin: t.a.pin })).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) {
      expect((await login(t, { userId: t.a.id, pin: t.wrong(t.a.pin) })).statusCode).toBe(401);
    }
    expect((await login(t, { userId: t.a.id, pin: t.a.pin })).statusCode).toBe(200);
  });

  it('limits failures per IP (20 in 5 minutes), whatever the account', async () => {
    const t = await withWaiters();
    await createOwner(t.db, { name: 'Dueño', username: 'dueno', password: 'secreto' });
    for (let i = 0; i < 20; i++) {
      expect((await login(t, { username: `nadie${i}`, password: 'x' })).statusCode).toBe(401);
    }
    const res = await login(t, { username: 'dueno', password: 'secreto' });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: 'DEMASIADOS_INTENTOS' });
    const other = await t.app.inject({
      method: 'POST',
      url: '/api/login',
      remoteAddress: '192.168.1.50',
      payload: { username: 'dueno', password: 'secreto' },
    });
    expect(other.statusCode).toBe(200);
    t.clock.set(after(5 * MIN + 1000));
    expect((await login(t, { username: 'dueno', password: 'secreto' })).statusCode).toBe(200);
  });
});

describe('async hashing', () => {
  it('hashSecret and verifySecret are asynchronous', async () => {
    const { verifySecret } = await import('../src/users/service');
    const h = hashSecret('1234') as unknown;
    expect(h).toBeInstanceOf(Promise);
    const stored = await (h as Promise<string>);
    const ok = verifySecret('1234', stored) as unknown;
    expect(ok).toBeInstanceOf(Promise);
    expect(await ok).toBe(true);
    expect(await verifySecret('4321', stored)).toBe(false);
  });
});
