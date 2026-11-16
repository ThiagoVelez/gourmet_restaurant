import type { FastifyInstance } from 'fastify';
import { AppError } from '../http/errors';
import { authenticate, requireRole } from '../http/auth';
import { closeShift, currentShift, openShift } from './service';

export async function registerShiftRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;
  const adminOnly = [authenticate, requireRole('dueno', 'admin')];

  app.get('/api/shift', { preHandler: [authenticate] }, async () => ({ shift: currentShift(db) }));

  app.post('/api/shift/open', { preHandler: adminOnly }, async (req, reply) => {
    const { cashBase = 0 } = (req.body ?? {}) as { cashBase?: unknown };
    if (typeof cashBase !== 'number' || !Number.isInteger(cashBase) || cashBase < 0) {
      throw new AppError(400, 'DATOS_INVALIDOS');
    }
    const shift = openShift(db, req.user!.id, cashBase, app.deps.now());
    app.hub.broadcast('shift');
    return reply.status(201).send(shift);
  });

  app.post('/api/shift/close', { preHandler: adminOnly }, async (req) => {
    const result = closeShift(db, req.user!.id, app.deps.now());
    app.hub.broadcast('shift');
    return result;
  });
}
