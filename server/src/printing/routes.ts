import type { FastifyInstance } from 'fastify';
import type { PrinterTarget } from '@resto/shared';
import { AppError } from '../http/errors';
import { authenticate, requireRole } from '../http/auth';
import { enqueuePrint } from './queue';
import { renderPinTicket, renderTestTicket } from './tickets';

const isTarget = (t: unknown): t is PrinterTarget => t === 'cocina' || t === 'bar';

export async function registerPrintingRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;
  const adminOnly = [authenticate, requireRole('dueno', 'admin')];

  app.get('/api/printers', { preHandler: adminOnly }, async () =>
    db.prepare('SELECT id, name, target, host, port FROM printers ORDER BY id').all(),
  );

  app.put('/api/printers', { preHandler: adminOnly }, async (req) => {
    const b = (req.body ?? {}) as { target?: unknown; name?: unknown; host?: unknown; port?: unknown };
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    const host = typeof b.host === 'string' ? b.host.trim() : '';
    const port = b.port === undefined ? 9100 : b.port;
    if (
      !isTarget(b.target) ||
      !name ||
      !host ||
      typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      throw new AppError(400, 'IMPRESORA_INVALIDA');
    }
    db.prepare(
      `INSERT INTO printers (name, target, host, port) VALUES (?, ?, ?, ?)
       ON CONFLICT(target) DO UPDATE SET name = excluded.name, host = excluded.host, port = excluded.port`,
    ).run(name, b.target, host, port);
    app.printWorker.reset(b.target);
    app.hub.broadcast('printers');
    return db.prepare('SELECT id, name, target, host, port FROM printers WHERE target = ?').get(b.target);
  });

  app.get('/api/printers/status', { preHandler: authenticate }, async () => app.printWorker.printerStatus());

  app.post('/api/printers/:target/test', { preHandler: adminOnly }, async (req) => {
    const { target } = req.params as { target: string };
    if (!isTarget(target)) throw new AppError(400, 'IMPRESORA_INVALIDA');
    const now = app.deps.now();
    enqueuePrint(db, target, renderTestTicket(target, now), now);
    await app.printWorker.tick();
    return { ok: true, status: app.printWorker.printerStatus()[target] };
  });

  app.post('/api/users/:id/print-pin', { preHandler: adminOnly }, async (req) => {
    const { id } = req.params as { id: string };
    const { pin } = (req.body ?? {}) as { pin?: unknown };
    if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) throw new AppError(400, 'PIN_INVALIDO');
    const waiter = db.prepare("SELECT name FROM users WHERE id = ? AND role = 'mesero'").get(Number(id)) as
      | { name: string }
      | undefined;
    if (!waiter) throw new AppError(404, 'USUARIO_NO_ENCONTRADO');
    const now = app.deps.now();
    enqueuePrint(db, 'bar', renderPinTicket(waiter.name, pin), now);
    await app.printWorker.tick();
    return { ok: true };
  });
}
