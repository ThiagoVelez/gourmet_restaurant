import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from '../src/db/db';
import { backupNow } from '../src/system/backup';
import { lanUrls } from '../src/system/routes';
import { registerClient } from '../src/system/client';
import { makeTestApp } from './helpers';

const tmp = () => mkdtempSync(join(tmpdir(), 'resto-sys-'));

describe('backupNow', () => {
  it('creates a readable file named with the Colombia local date', async () => {
    const db = openDb(':memory:');
    db.prepare('INSERT INTO users (name, role) VALUES (?, ?)').run('Ana', 'mesero');
    const dir = tmp();
    // 2026-03-02T03:00Z is still 2026-03-01 in Colombia
    const file = await backupNow(db, dir, new Date('2026-03-02T03:00:00Z'));
    expect(file).toBe(join(dir, 'backup-2026-03-01.sqlite'));
    const copy = new Database(file, { readonly: true });
    expect((copy.prepare('SELECT name FROM users').get() as { name: string }).name).toBe('Ana');
    copy.close();
  });

  it('overwrites a same-day backup', async () => {
    const db = openDb(':memory:');
    const dir = tmp();
    const now = new Date('2026-03-02T15:00:00Z');
    await backupNow(db, dir, now);
    await backupNow(db, dir, now);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('keeps only the newest 30 backups', async () => {
    const db = openDb(':memory:');
    const dir = tmp();
    for (let d = 1; d <= 31; d++) {
      writeFileSync(join(dir, `backup-2026-01-${String(d).padStart(2, '0')}.sqlite`), 'x');
    }
    await backupNow(db, dir, new Date('2026-02-01T15:00:00Z'));
    const files = readdirSync(dir).sort();
    expect(files).toHaveLength(30);
    expect(files).not.toContain('backup-2026-01-01.sqlite');
    expect(files).not.toContain('backup-2026-01-02.sqlite');
    expect(files).toContain('backup-2026-02-01.sqlite');
  });
});

describe('lanUrls', () => {
  it('lists non-internal IPv4 addresses only', () => {
    const urls = lanUrls(8080, () => ({
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      eth0: [
        { address: '192.168.1.20', family: 'IPv4', internal: false },
        { address: 'fe80::1', family: 'IPv6', internal: false },
      ],
    }) as never);
    expect(urls).toEqual(['http://192.168.1.20:8080']);
  });
  it('omits the port when it is 80', () => {
    const urls = lanUrls(80, () => ({ e: [{ address: '10.0.0.5', family: 'IPv4', internal: false }] }) as never);
    expect(urls).toEqual(['http://10.0.0.5']);
  });
});

describe('GET /api/server-info', () => {
  it('returns urls for admin and rejects mesero', async () => {
    const t = await makeTestApp();
    const admin = await t.as('admin');
    const res = await admin.get('/api/server-info');
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().urls)).toBe(true);
    const mesero = await t.as('mesero');
    expect((await mesero.get('/api/server-info')).statusCode).toBe(403);
    await t.app.close();
  });
});

describe('registerClient', () => {
  const apps: { close(): Promise<unknown> }[] = [];
  afterEach(async () => {
    while (apps.length) await apps.pop()!.close();
  });

  it('serves index.html as SPA fallback but not for /api', async () => {
    const t = await makeTestApp();
    apps.push(t.app);
    const dist = tmp();
    writeFileSync(join(dist, 'index.html'), '<html>CLIENT</html>');
    expect(registerClient(t.app, dist)).toBe(true);
    const page = await t.app.inject({ method: 'GET', url: '/mesas/3' });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('CLIENT');
    const api = await t.app.inject({ method: 'GET', url: '/api/nope' });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: 'NO_ENCONTRADO' });
    const photo = await t.app.inject({ method: 'GET', url: '/photos/none.jpg' });
    expect(photo.statusCode).toBe(404);
    expect(photo.body).not.toContain('CLIENT');
  });

  it('returns false when the dist dir is missing', async () => {
    const t = await makeTestApp();
    apps.push(t.app);
    expect(registerClient(t.app, join(tmp(), 'nope'))).toBe(false);
    expect(existsSync(join(tmp(), 'x'))).toBe(false);
  });
});

describe('createLogStream', () => {
  it('writes to logs/servidor-YYYY-MM-DD.log (Colombia date) and the console, rolling over by day', async () => {
    const { createLogStream } = await import('../src/system/logs');
    const dir = tmp();
    let now = new Date('2026-03-02T03:00:00Z'); // 2026-03-01 in Colombia
    const echoed: string[] = [];
    const stream = createLogStream(join(dir, 'logs'), { now: () => now, echo: (m) => echoed.push(m) });
    stream.write('{"msg":"uno"}\n');
    now = new Date('2026-03-02T15:00:00Z');
    stream.write('{"msg":"dos"}\n');
    stream.close();
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(dir, 'logs', 'servidor-2026-03-01.log'), 'utf8')).toBe('{"msg":"uno"}\n');
    expect(readFileSync(join(dir, 'logs', 'servidor-2026-03-02.log'), 'utf8')).toBe('{"msg":"dos"}\n');
    expect(echoed).toEqual(['{"msg":"uno"}\n', '{"msg":"dos"}\n']);
  });

  it('keeps only the newest 30 log files', async () => {
    const { createLogStream } = await import('../src/system/logs');
    const dir = join(tmp(), 'logs');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(dir);
    for (let d = 1; d <= 31; d++) writeFileSync(join(dir, `servidor-2026-01-${String(d).padStart(2, '0')}.log`), 'x');
    writeFileSync(join(dir, 'otro.txt'), 'x');
    const stream = createLogStream(dir, { now: () => new Date('2026-02-01T15:00:00Z'), echo: () => {} });
    stream.write('hola\n');
    stream.close();
    const files = readdirSync(dir).sort();
    expect(files.filter((f) => f.startsWith('servidor-'))).toHaveLength(30);
    expect(files).not.toContain('servidor-2026-01-01.log');
    expect(files).not.toContain('servidor-2026-01-02.log');
    expect(files).toContain('servidor-2026-02-01.log');
    expect(files).toContain('otro.txt');
  });

  it('buildApp logs through the given stream', async () => {
    const lines: string[] = [];
    const { app } = await makeTestApp({ logStream: { write: (m: string) => void lines.push(m) } });
    app.get('/boom', async () => {
      throw new Error('kaput');
    });
    expect((await app.inject({ method: 'GET', url: '/boom' })).statusCode).toBe(500);
    await app.close();
    expect(lines.some((l) => l.includes('kaput'))).toBe(true);
  });
});
