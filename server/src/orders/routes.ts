import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../http/errors';
import { authenticate, requireOpenShift, requireRole } from '../http/auth';
import { getAccountDetail, moveAccount, parseSendInput, prebill, reprintComandas, sendOrder, voidLine } from './service';

const idParam = (req: FastifyRequest): number => {
  const id = Number((req.params as { id: string }).id);
  if (!Number.isInteger(id)) throw new AppError(400, 'DATOS_INVALIDOS');
  return id;
};

export async function registerOrderRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;
  const guarded = [authenticate, requireOpenShift];
  const adminGuarded = [authenticate, requireRole('dueno', 'admin'), requireOpenShift];

  app.post('/api/orders/send', { preHandler: guarded }, async (req, reply) => {
    const input = parseSendInput(req.body);
    const { status, body, replayed } = sendOrder(db, input, req.user!, app.deps.now());
    if (!replayed) app.hub.broadcast('tables');
    return reply.status(status).send(body);
  });

  app.get('/api/accounts/:id', { preHandler: guarded }, async (req) => getAccountDetail(db, idParam(req)));

  app.post('/api/lines/:id/void', { preHandler: adminGuarded }, async (req) => {
    const line = voidLine(db, idParam(req), req.user!, app.deps.now());
    app.hub.broadcast('tables');
    return line;
  });

  // Reprints work without an open shift (e.g. after closing).
  app.post('/api/accounts/:id/comandas/reprint', { preHandler: [authenticate, requireRole('dueno', 'admin')] }, async (req) =>
    reprintComandas(db, idParam(req), app.deps.now()),
  );

  app.post('/api/accounts/:id/move', { preHandler: guarded }, async (req) => {
    const { toTableId } = (req.body ?? {}) as { toTableId?: unknown };
    if (typeof toTableId !== 'number' || !Number.isInteger(toTableId)) throw new AppError(400, 'DATOS_INVALIDOS');
    const account = moveAccount(db, idParam(req), toTableId);
    app.hub.broadcast('tables');
    return account;
  });

  app.post('/api/accounts/:id/prebill', { preHandler: guarded }, async (req) => {
    const account = prebill(db, idParam(req), app.deps.now());
    app.hub.broadcast('tables');
    return account;
  });
}
