import type { PrinterTarget } from '@resto/shared';
import type { Db } from '../db/db';
import type { Hub } from '../realtime';
import type { PrinterDriver } from './driver';

export type PrinterStatus = 'ok' | 'sin_conexion' | 'sin_configurar';

export interface PrintDeps {
  db: Db;
  now: () => Date;
  printerDriver: PrinterDriver;
}

export interface PrintWorker {
  start(): void;
  stop(): void;
  tick(): Promise<void>;
  printerStatus(): Record<PrinterTarget, PrinterStatus>;
  /** Forget a recorded failure (e.g. after the printer config changed). */
  reset(target: PrinterTarget): void;
}

const TARGETS: PrinterTarget[] = ['cocina', 'bar'];

export function enqueuePrint(db: Db, target: PrinterTarget, payload: Buffer, now = new Date()): number {
  const res = db
    .prepare('INSERT INTO print_jobs (target, payload, created_at) VALUES (?, ?, ?)')
    .run(target, payload, now.toISOString());
  return Number(res.lastInsertRowid);
}

export function createPrintWorker(
  deps: PrintDeps,
  hub: Pick<Hub, 'broadcast'>,
  opts: { intervalMs?: number; log?: (msg: string, err: unknown) => void } = {},
): PrintWorker {
  const log = opts.log ?? ((msg: string, err: unknown) => console.error(msg, err));
  const intervalMs = opts.intervalMs ?? 2000;
  const { db } = deps;
  const failed = new Set<PrinterTarget>();
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  // Jobs already sent whose 'impreso' update failed; never re-sent, update retried.
  const sentNotMarked = new Set<number>();

  const printerStatus = (): Record<PrinterTarget, PrinterStatus> => {
    const out = {} as Record<PrinterTarget, PrinterStatus>;
    for (const t of TARGETS) {
      const row = db.prepare('SELECT id FROM printers WHERE target = ?').get(t);
      out[t] = !row ? 'sin_configurar' : failed.has(t) ? 'sin_conexion' : 'ok';
    }
    return out;
  };

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const before = JSON.stringify(printerStatus());
      const blocked = new Set<string>();
      const jobs = db
        .prepare("SELECT id, target, payload FROM print_jobs WHERE status = 'pendiente' ORDER BY id")
        .all() as { id: number; target: PrinterTarget; payload: Buffer }[];
      for (const job of jobs) {
        if (blocked.has(job.target)) continue;
        const printer = db
          .prepare('SELECT host, port FROM printers WHERE target = ?')
          .get(job.target) as { host: string; port: number } | undefined;
        if (!printer) {
          blocked.add(job.target);
          continue;
        }
        if (!sentNotMarked.has(job.id)) {
          try {
            await deps.printerDriver.send(printer.host, printer.port, job.payload);
          } catch {
            db.prepare('UPDATE print_jobs SET attempts = attempts + 1 WHERE id = ?').run(job.id);
            failed.add(job.target);
            blocked.add(job.target);
            continue;
          }
          failed.delete(job.target);
          sentNotMarked.add(job.id);
        }
        try {
          db.prepare("UPDATE print_jobs SET status = 'impreso', printed_at = ? WHERE id = ?").run(
            deps.now().toISOString(),
            job.id,
          );
          sentNotMarked.delete(job.id);
        } catch (err) {
          log('print: could not mark job as printed', err);
        }
      }
      if (JSON.stringify(printerStatus()) !== before) hub.broadcast('printers');
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => {
        tick().catch((err) => log('print: tick failed', err));
      }, intervalMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
    printerStatus,
    reset(target) {
      failed.delete(target);
    },
  };
}

export function startPrintWorker(
  deps: PrintDeps,
  hub: Pick<Hub, 'broadcast'>,
  opts: { intervalMs?: number } = {},
): PrintWorker {
  const w = createPrintWorker(deps, hub, opts);
  w.start();
  return w;
}
