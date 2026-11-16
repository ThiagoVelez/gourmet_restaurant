import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app';
import type { Role } from '@resto/shared';
import { openDb } from '../src/db/db';
import { FakeDriver } from '../src/printing/fakeDriver';
import { createSession } from '../src/users/service';


export async function makeTestApp(opts: { now?: Date; logStream?: { write(msg: string): void } } = {}) {
  let current = opts.now ?? new Date('2026-01-01T12:00:00-05:00');
  const clock = {
    set(d: Date) {
      current = d;
    },
  };
  const db = openDb(':memory:');
  const photosDir = mkdtempSync(join(tmpdir(), 'resto-photos-'));
  const driver = new FakeDriver();
  const app = await buildApp({
    db,
    now: () => current,
    printerDriver: driver,
    photosDir,
    logStream: opts.logStream,
  });
  let seq = 0;
  async function as(role: Role) {
    seq += 1;
    const name = `Test ${role} ${seq}`;
    const res = db
      .prepare('INSERT INTO users (name, role, username) VALUES (?, ?, ?)')
      .run(name, role, role === 'mesero' ? null : `${role}${seq}`);
    const user = { id: Number(res.lastInsertRowid), name, role };
    const token = createSession(db, user.id, current);
    const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
      app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { payload: body as object }),
      });
    return {
      user,
      token,
      get: (url: string) => call('GET', url),
      post: (url: string, body?: unknown) => call('POST', url, body),
      put: (url: string, body?: unknown) => call('PUT', url, body),
      del: (url: string) => call('DELETE', url),
    };
  }
  return { app, db, clock, driver, photosDir, as };
}
