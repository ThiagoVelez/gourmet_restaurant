import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { makeTestApp } from './helpers';
import { openDb } from '../src/db/db';
import { AppError } from '../src/http/errors';

let cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

describe('app skeleton', () => {
  it('GET /api/health returns ok', async () => {
    const { app } = await makeTestApp();
    cleanup.push(() => app.close());
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it('renders AppError as { error, ...details }', async () => {
    const { app } = await makeTestApp();
    cleanup.push(() => app.close());
    app.get('/boom', async () => {
      throw new AppError(409, 'X', { a: 1 });
    });
    const res = await app.inject({ method: 'GET', url: '/boom' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'X', a: 1 });
  });

  it('broadcasts realtime events over /ws', async () => {
    const { app } = await makeTestApp();
    cleanup.push(() => app.close());
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    cleanup.push(() => ws.close());
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    const received = new Promise<string>((resolve) =>
      ws.on('message', (d) => resolve(d.toString())),
    );
    app.hub.broadcast('tables');
    expect(JSON.parse(await received)).toEqual({ type: 'tables' });
  });

  it('heartbeat keeps a socket that answers pings and still delivers events', async () => {
    const { app } = await makeTestApp();
    cleanup.push(() => app.close());
    app.hub.stopHeartbeat();
    app.hub.startHeartbeat(50, 1000);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    cleanup.push(() => ws.close());
    let pings = 0;
    ws.on('ping', () => (pings += 1));
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    await vi.waitFor(() => expect(pings).toBeGreaterThanOrEqual(3), { timeout: 3000 });
    expect(ws.readyState).toBe(WebSocket.OPEN);
    const received = new Promise<string>((resolve) => ws.on('message', (d) => resolve(d.toString())));
    app.hub.broadcast('shift');
    expect(JSON.parse(await received)).toEqual({ type: 'shift' });
  });

  it('openDb twice on the same file path does not throw', () => {
    const dir = mkdtempSync(join(tmpdir(), 'resto-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'test.db');
    const a = openDb(file);
    a.close();
    expect(() => openDb(file).close()).not.toThrow();
  });

  it('table kind defaults to normal', () => {
    const db = openDb(':memory:');
    cleanup.push(() => db.close());
    db.prepare('INSERT INTO tables (name, x, y) VALUES (?, ?, ?)').run('M1', 0, 0);
    const row = db.prepare('SELECT kind FROM tables').get() as { kind: string };
    expect(row.kind).toBe('normal');
  });
});
