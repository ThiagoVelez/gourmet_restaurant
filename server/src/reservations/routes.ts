import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../http/errors';
import { authenticate, requireOpenShift } from '../http/auth';
import {
  cancelReservation,
  createReservation,
  listReservations,
  markArrived,
  parseReservationInput,
  updateReservation,
} from './service';

const idParam = (req: FastifyRequest): number => {
  const id = Number((req.params as { id: string }).id);
  if (!Number.isInteger(id)) throw new AppError(400, 'DATOS_INVALIDOS');
  return id;
};

export async function registerReservationRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;
  const auth = { preHandler: [authenticate] };
  const changed = () => {
    app.hub.broadcast('reservations');
    app.hub.broadcast('tables');
  };

  app.get('/api/reservations', auth, async (req) => {
    const q = req.query as { from?: string; to?: string };
    return listReservations(db, q.from, q.to);
  });

  app.post('/api/reservations', auth, async (req, reply) => {
    const r = createReservation(db, parseReservationInput(db, req.body), req.user!, app.deps.now());
    changed();
    return reply.status(201).send(r);
  });

  app.put('/api/reservations/:id', auth, async (req) => {
    const r = updateReservation(db, idParam(req), parseReservationInput(db, req.body), req.user!, app.deps.now());
    changed();
    return r;
  });

  app.post('/api/reservations/:id/cancel', auth, async (req) => {
    const r = cancelReservation(db, idParam(req), req.user!, app.deps.now());
    changed();
    return r;
  });

  app.post('/api/reservations/:id/arrived', { preHandler: [authenticate, requireOpenShift] }, async (req) => {
    const r = markArrived(db, idParam(req), req.user!, app.deps.now());
    changed();
    return r;
  });
}
