import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { Db } from './db/db';
import { AppError } from './http/errors';
import { Hub } from './realtime';
import { registerUserRoutes } from './users/routes';
import { registerShiftRoutes } from './shift/routes';
import { registerMenuRoutes } from './menu/routes';
import { registerTableRoutes } from './tables/routes';
import { registerPrintingRoutes } from './printing/routes';
import { registerOrderRoutes } from './orders/routes';
import { registerBillingRoutes } from './billing/routes';
import { registerReservationRoutes } from './reservations/routes';
import { registerReportRoutes } from './reports/routes';
import { registerSettingsRoutes } from './settings/routes';
import { registerSystemRoutes } from './system/routes';
import { createPrintWorker, type PrintWorker } from './printing/queue';
import type { PrinterDriver } from './printing/driver';

export interface Deps {
  db: Db;
  now: () => Date;
  printerDriver: PrinterDriver;
  photosDir: string;
  /** Where Fastify writes its JSON log lines; no logging when absent. */
  logStream?: { write(msg: string): void };
}

declare module 'fastify' {
  interface FastifyInstance {
    hub: Hub;
    deps: Deps;
    printWorker: PrintWorker;
  }
}

export async function buildApp(deps: Deps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logStream ? { level: 'info', stream: deps.logStream } : false });
  const hub = new Hub();
  app.decorate('hub', hub);
  app.decorate('deps', deps);
  // Created but not started: main.ts calls app.printWorker.start().
  app.decorate('printWorker', createPrintWorker(deps, hub, { log: (m, e) => app.log.error(e, m) }));
  app.addHook('onClose', async () => app.printWorker.stop());
  hub.startHeartbeat();
  app.addHook('onClose', async () => hub.stopHeartbeat());

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: err.code, ...err.details });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: 'SOLICITUD_INVALIDA' });
    }
    app.log.error(err);
    return reply.status(500).send({ error: 'ERROR_INTERNO' });
  });

  await app.register(websocket);
  app.get('/ws', { websocket: true }, (socket) => {
    hub.add(socket);
    socket.on('close', () => hub.remove(socket));
  });

  app.get('/api/health', async () => ({ ok: true }));

  await registerUserRoutes(app);
  await registerShiftRoutes(app);
  await registerMenuRoutes(app);
  await registerSettingsRoutes(app);
  await registerTableRoutes(app);
  await registerPrintingRoutes(app);
  await registerOrderRoutes(app);
  await registerBillingRoutes(app);
  await registerReservationRoutes(app);
  await registerReportRoutes(app);
  await registerSystemRoutes(app);

  return app;
}
