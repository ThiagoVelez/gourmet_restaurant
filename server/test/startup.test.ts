import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireInstanceLock, InstanceLockedError } from '../src/system/instanceLock';
import { listenWithFallback } from '../src/system/listen';

const tmp = () => mkdtempSync(join(tmpdir(), 'resto-lock-'));
const errno = (code: string) => Object.assign(new Error(code), { code });

describe('acquireInstanceLock', () => {
  it('writes the PID and releases on demand', () => {
    const dir = tmp();
    const lock = acquireInstanceLock(dir, { pid: 4242, isAlive: () => false });
    expect(readFileSync(join(dir, 'servidor.lock'), 'utf8').trim()).toBe('4242');
    lock.release();
    expect(existsSync(join(dir, 'servidor.lock'))).toBe(false);
  });

  it('refuses to start while the PID in the lock is alive', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'servidor.lock'), '1111');
    expect(() => acquireInstanceLock(dir, { pid: 2222, isAlive: (p) => p === 1111 })).toThrow(InstanceLockedError);
    expect(() => acquireInstanceLock(dir, { pid: 2222, isAlive: (p) => p === 1111 })).toThrow(
      'Ya hay un servidor del restaurante corriendo',
    );
    expect(readFileSync(join(dir, 'servidor.lock'), 'utf8').trim()).toBe('1111');
  });

  it('takes over a stale lock from a dead PID', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'servidor.lock'), '1111');
    const lock = acquireInstanceLock(dir, { pid: 2222, isAlive: () => false });
    expect(readFileSync(join(dir, 'servidor.lock'), 'utf8').trim()).toBe('2222');
    lock.release();
  });

  it('a second acquire in the same process (live PID) is refused', () => {
    const dir = tmp();
    const lock = acquireInstanceLock(dir);
    expect(() => acquireInstanceLock(dir)).toThrow(InstanceLockedError);
    lock.release();
  });
});

describe('listenWithFallback', () => {
  it('falls back to 8080 only on EACCES', async () => {
    const tried: number[] = [];
    const port = await listenWithFallback(async (p) => {
      tried.push(p);
      if (p === 80) throw errno('EACCES');
    }, {});
    expect(port).toBe(8080);
    expect(tried).toEqual([80, 8080]);
  });

  it('never falls back on EADDRINUSE; fails with a Spanish message', async () => {
    const tried: number[] = [];
    await expect(
      listenWithFallback(async (p) => {
        tried.push(p);
        throw errno('EADDRINUSE');
      }, {}),
    ).rejects.toThrow(/puerto 80 ya está en uso/);
    expect(tried).toEqual([80]);
  });

  it('uses PORT verbatim without fallback', async () => {
    const tried: number[] = [];
    await expect(
      listenWithFallback(async (p) => {
        tried.push(p);
        throw errno('EACCES');
      }, { PORT: '3000' }),
    ).rejects.toThrow();
    expect(tried).toEqual([3000]);
    expect(await listenWithFallback(async () => {}, { PORT: '3000' })).toBe(3000);
  });
});
