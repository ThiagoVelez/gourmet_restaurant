import { openSync, writeSync, closeSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export class InstanceLockedError extends Error {
  constructor(public readonly pid: number) {
    super(`Ya hay un servidor del restaurante corriendo (proceso ${pid}). Ciérrelo antes de iniciar otro.`);
    this.name = 'InstanceLockedError';
  }
}

export interface InstanceLock {
  release(): void;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Exclusive lock in dataDir so two servers never share one database (each would print every comanda).
 * A lock left by a dead process is taken over.
 */
export function acquireInstanceLock(
  dataDir: string,
  opts: { pid?: number; isAlive?: (pid: number) => boolean } = {},
): InstanceLock {
  const pid = opts.pid ?? process.pid;
  const isAlive = opts.isAlive ?? pidAlive;
  const file = join(dataDir, 'servidor.lock');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, String(pid));
      closeSync(fd);
      let released = false;
      return {
        release() {
          if (released) return;
          released = true;
          try {
            if (readFileSync(file, 'utf8').trim() === String(pid)) unlinkSync(file);
          } catch {
            /* already gone */
          }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    let owner = NaN;
    try {
      owner = Number(readFileSync(file, 'utf8').trim());
    } catch {
      continue; // removed meanwhile: retry
    }
    if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) throw new InstanceLockedError(owner);
    try {
      unlinkSync(file); // stale lock from a dead process
    } catch {
      /* someone else removed it */
    }
  }
  throw new Error('No se pudo tomar el bloqueo del servidor (servidor.lock).');
}
