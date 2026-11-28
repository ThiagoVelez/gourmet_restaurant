import type { FastifyInstance } from 'fastify';
import { AppError } from '../http/errors';
import { authenticate } from '../http/auth';
import { currentShift } from '../shift/service';
import { parseDate, salesReport, type SalesFilter } from './service';

export async function registerReportRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;

  app.get('/api/reports/sales', { preHandler: [authenticate] }, async (req) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const filter: SalesFilter = { from: parseDate(q.from), to: parseDate(q.to) };
    if (q.shift === 'current') {
      const shift = currentShift(db);
      if (!shift) throw new AppError(409, 'TURNO_CERRADO');
      filter.shiftId = shift.id;
    } else if (q.shift !== undefined && q.shift !== '') {
      const id = Number(q.shift);
      if (!Number.isInteger(id)) throw new AppError(400, 'DATOS_INVALIDOS');
      filter.shiftId = id;
    }
    if (req.user!.role === 'mesero') {
      filter.waiterId = req.user!.id;
    } else if (q.waiterId !== undefined && q.waiterId !== '') {
      const w = Number(q.waiterId);
      if (!Number.isInteger(w)) throw new AppError(400, 'DATOS_INVALIDOS');
      filter.waiterId = w;
    }
    return salesReport(db, filter);
  });
}
