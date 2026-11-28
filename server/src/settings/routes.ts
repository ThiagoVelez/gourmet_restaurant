import type { FastifyInstance } from 'fastify';
import { AppError } from '../http/errors';
import { authenticate, requireRole } from '../http/auth';
import { getRestaurantInfo, saveLogo, updateRestaurantInfo } from './service';

export async function registerSettingsRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;
  const adminOnly = [authenticate, requireRole('dueno', 'admin')];

  // Public: the login screen shows the name and logo.
  app.get('/api/restaurant', async () => getRestaurantInfo(db));

  app.put('/api/restaurant', { preHandler: adminOnly }, async (req) => {
    const info = updateRestaurantInfo(db, (req.body ?? {}) as Record<string, unknown>);
    app.hub.broadcast('menu');
    return info;
  });

  // The multipart plugin is registered by the menu routes.
  app.post('/api/restaurant/logo', { preHandler: adminOnly }, async (req) => {
    if (!req.isMultipart()) throw new AppError(400, 'IMAGEN_INVALIDA');
    const file = await req.file();
    if (!file || file.fieldname !== 'logo') throw new AppError(400, 'IMAGEN_INVALIDA');
    const buf = await file.toBuffer();
    if (file.file.truncated) throw new AppError(400, 'IMAGEN_INVALIDA');
    const info = await saveLogo(db, app.deps.photosDir, buf);
    app.hub.broadcast('menu');
    return info;
  });
}
