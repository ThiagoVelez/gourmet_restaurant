import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { authenticate, requireRole } from '../http/auth';

type Ifaces = () => ReturnType<typeof os.networkInterfaces>;

/** `http://<ip>[:port]` for every non-internal IPv4 address. */
export function lanUrls(port: number, ifaces: Ifaces = os.networkInterfaces): string[] {
  const urls: string[] = [];
  for (const list of Object.values(ifaces())) {
    for (const i of list ?? []) {
      if (i.family === 'IPv4' && !i.internal) urls.push(`http://${i.address}${port === 80 ? '' : `:${port}`}`);
    }
  }
  return urls;
}

export async function registerSystemRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/server-info', { preHandler: [authenticate, requireRole('dueno', 'admin')] }, async () => {
    const addr = app.server.address();
    const port = addr && typeof addr === 'object' ? addr.port : Number(process.env.PORT ?? 80);
    return { urls: lanUrls(port) };
  });
}
