import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../http/errors';
import { authenticate, requireOpenShift, requireRole } from '../http/auth';
import { currentShift } from '../shift/service';
import {
  chargeAccount,
  getBill,
  paidAccounts,
  parseChargeInput,
  parseSplitInput,
  reprintReceipt,
  splitAccount,
} from './service';

const idParam = (req: FastifyRequest): number => {
  const id = Number((req.params as { id: string }).id);
  if (!Number.isInteger(id)) throw new AppError(400, 'DATOS_INVALIDOS');
  return id;
};

export async function registerBillingRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;
  const guarded = [authenticate, requireOpenShift];
  const adminGuarded = [authenticate, requireRole('dueno', 'admin'), requireOpenShift];

  app.get('/api/accounts/paid', { preHandler: adminGuarded }, async (req) => {
    if ((req.query as { shift?: unknown }).shift !== 'current') throw new AppError(400, 'DATOS_INVALIDOS');
    const shift = currentShift(db);
    if (!shift) throw new AppError(409, 'TURNO_CERRADO');
    return paidAccounts(db, shift.id);
  });

  app.get('/api/accounts/:id/bill', { preHandler: guarded }, async (req) => getBill(db, idParam(req)));

  app.post('/api/accounts/:id/split', { preHandler: guarded }, async (req) => {
    const input = parseSplitInput(req.body);
    const result = splitAccount(db, idParam(req), input, app.deps.now());
    app.hub.broadcast('tables');
    return result;
  });

  app.post('/api/accounts/:id/charge', { preHandler: adminGuarded }, async (req) => {
    const input = parseChargeInput(req.body);
    const result = chargeAccount(db, idParam(req), input, req.user!, app.deps.now());
    app.hub.broadcast('tables');
    return result;
  });

  // Reprints work without an open shift (e.g. after closing).
  app.post('/api/accounts/:id/receipt/reprint', { preHandler: [authenticate, requireRole('dueno', 'admin')] }, async (req) =>
    reprintReceipt(db, idParam(req), app.deps.now()),
  );
}
