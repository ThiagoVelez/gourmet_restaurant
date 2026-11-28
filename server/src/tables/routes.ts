import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../http/errors';
import { authenticate, requireRole } from '../http/auth';
import { upcomingReservation } from '../reservations/service';
import { validName } from '../menu/service';
import {
  createTable,
  deleteTable,
  floorState,
  updateLayout,
  updateTable,
  validBool,
  validCell,
  validKind,
} from './service';

type Body = Record<string, unknown>;
const bodyOf = (req: FastifyRequest): Body => (req.body ?? {}) as Body;

export async function registerTableRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;
  const adminOnly = [authenticate, requireRole('dueno', 'admin')];

  app.get('/api/floor', { preHandler: [authenticate] }, async () =>
    floorState(db, app.deps.now(), (tableId, now) => upcomingReservation(db, tableId, now)),
  );

  app.post('/api/tables', { preHandler: adminOnly }, async (req, reply) => {
    const b = bodyOf(req);
    const table = createTable(db, {
      name: validName(b.name),
      x: validCell(b.x),
      y: validCell(b.y),
      multiple: b.multiple === undefined ? false : validBool(b.multiple),
      kind: b.kind === undefined ? 'normal' : validKind(b.kind),
    });
    app.hub.broadcast('tables');
    return reply.status(201).send(table);
  });

  // Registered before /:id so "layout" is never read as an id.
  app.put('/api/tables/layout', { preHandler: adminOnly }, async (req) => {
    const items = req.body;
    if (!Array.isArray(items)) throw new AppError(400, 'DATOS_INVALIDOS');
    const parsed = items.map((it: Body) => {
      if (typeof it?.id !== 'number' || !Number.isInteger(it.id)) throw new AppError(400, 'DATOS_INVALIDOS');
      return { id: it.id, x: validCell(it.x), y: validCell(it.y) };
    });
    updateLayout(db, parsed);
    app.hub.broadcast('tables');
    return { ok: true };
  });

  app.put('/api/tables/:id', { preHandler: adminOnly }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    const b = bodyOf(req);
    const patch: Parameters<typeof updateTable>[2] = {};
    if (b.name !== undefined) patch.name = validName(b.name);
    if (b.x !== undefined) patch.x = validCell(b.x);
    if (b.y !== undefined) patch.y = validCell(b.y);
    if (b.multiple !== undefined) patch.multiple = validBool(b.multiple);
    if (b.kind !== undefined) patch.kind = validKind(b.kind);
    const table = updateTable(db, id, patch);
    app.hub.broadcast('tables');
    return table;
  });

  app.delete('/api/tables/:id', { preHandler: adminOnly }, async (req) => {
    deleteTable(db, Number((req.params as { id: string }).id));
    app.hub.broadcast('tables');
    return { ok: true };
  });
}
