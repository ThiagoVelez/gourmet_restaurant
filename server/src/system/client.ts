import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/** Serves the built client with SPA fallback. Returns false (nothing registered) if distDir is missing. */
export function registerClient(app: FastifyInstance, distDir: string): boolean {
  if (!existsSync(join(distDir, 'index.html'))) return false;
  void app.register(fastifyStatic, { root: distDir, prefix: '/', decorateReply: false });
  app.setNotFoundHandler(async (req, reply) => {
    const isApi = /^\/(api|photos|ws)(\/|$|\?)/.test(req.url);
    if (req.method === 'GET' && !isApi) {
      return reply.type('text/html').send(await readFile(join(distDir, 'index.html')));
    }
    return reply.status(404).send({ error: 'NO_ENCONTRADO' });
  });
  return true;
}
