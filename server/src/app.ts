import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { Db } from './db/db';
import { AppError } from './http/errors';
import { Hub } from './realtime';
import { registerUserRoutes } from './users/routes';
import { registerShiftRoutes } from './shift/routes';
import { registerMenuRoutes } from './menu/routes';
import { registerTableRoutes } from './tables/routes';

export interface Deps {
  db: Db;
  now: () => Date;
  printerDriver: unknown; // PrinterDriver arrives in Task 7
  photosDir: string;
}

declare module 'fastify' {
  interface FastifyInstance {
    hub: Hub;
    deps: Deps;
  }
}

export async function buildApp(deps: Deps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const hub = new Hub();
  app.decorate('hub', hub);
  app.decorate('deps', deps);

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
  await registerTableRoutes(app);

  return app;
}
