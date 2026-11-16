import type { FastifyInstance } from 'fastify';
import type { Role } from '@resto/shared';
import { AppError } from '../http/errors';
import { authenticate, requireRole } from '../http/auth';
import { createSession, generatePin, hashSecret, verifySecret, type UserRow } from './service';

const ROLES: Role[] = ['dueno', 'admin', 'mesero'];

interface LoginBody {
  userId?: number;
  pin?: string;
  username?: string;
  password?: string;
}
interface CreateBody {
  name?: string;
  role?: Role;
  username?: string;
  password?: string;
}
interface UpdateBody {
  name?: string;
  active?: boolean;
  password?: string;
}

const publicUser = (u: UserRow) => ({
  id: u.id,
  name: u.name,
  role: u.role,
  username: u.username ?? undefined,
  active: !!u.active,
});

export async function registerUserRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;
  const adminOnly = [authenticate, requireRole('dueno', 'admin')];

  app.get('/api/login/waiters', async () =>
    db.prepare("SELECT id, name FROM users WHERE role = 'mesero' AND active = 1 ORDER BY name").all(),
  );

  app.post('/api/login', async (req) => {
    const body = (req.body ?? {}) as LoginBody;
    let user: (UserRow & { pin_hash: string | null; password_hash: string | null }) | undefined;
    let ok = false;
    if (typeof body.userId === 'number' && typeof body.pin === 'string') {
      user = db
        .prepare("SELECT * FROM users WHERE id = ? AND role = 'mesero' AND active = 1")
        .get(body.userId) as typeof user;
      ok = !!user && verifySecret(body.pin, user.pin_hash);
    } else if (typeof body.username === 'string' && typeof body.password === 'string') {
      user = db
        .prepare("SELECT * FROM users WHERE username = ? AND role IN ('dueno','admin') AND active = 1")
        .get(body.username) as typeof user;
      ok = !!user && verifySecret(body.password, user.password_hash);
    }
    if (!user || !ok) throw new AppError(401, 'CREDENCIALES');
    const token = createSession(db, user.id, app.deps.now());
    return { token, user: { id: user.id, name: user.name, role: user.role } };
  });

  app.post('/api/logout', { preHandler: authenticate }, async (req) => {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')![1];
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return { ok: true };
  });

  app.get('/api/me', { preHandler: authenticate }, async (req) => req.user);

  app.get('/api/users', { preHandler: adminOnly }, async () =>
    (db.prepare('SELECT id, name, role, username, active FROM users ORDER BY id').all() as UserRow[]).map(
      publicUser,
    ),
  );

  app.post('/api/users', { preHandler: adminOnly }, async (req, reply) => {
    const body = (req.body ?? {}) as CreateBody;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw new AppError(400, 'NOMBRE_INVALIDO');
    if (!body.role || !ROLES.includes(body.role)) throw new AppError(400, 'ROL_INVALIDO');
    if (body.role !== 'mesero' && req.user!.role !== 'dueno') throw new AppError(403, 'SIN_PERMISO');

    if (body.role === 'mesero') {
      const pin = generatePin(db);
      const res = db
        .prepare("INSERT INTO users (name, role, pin_hash) VALUES (?, 'mesero', ?)")
        .run(name, hashSecret(pin));
      return reply.status(201).send({ id: Number(res.lastInsertRowid), name, role: 'mesero', active: true, pin });
    }

    const username = typeof body.username === 'string' ? body.username.trim() : '';
    if (!username || typeof body.password !== 'string' || !body.password) {
      throw new AppError(400, 'DATOS_INVALIDOS');
    }
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      throw new AppError(409, 'USUARIO_EXISTE');
    }
    const res = db
      .prepare('INSERT INTO users (name, role, username, password_hash) VALUES (?, ?, ?, ?)')
      .run(name, body.role, username, hashSecret(body.password));
    return reply
      .status(201)
      .send({ id: Number(res.lastInsertRowid), name, role: body.role, username, active: true });
  });

  function loadManageable(req: { user?: { role: Role } }, id: unknown): UserRow {
    const user = db.prepare('SELECT id, name, role, username, active FROM users WHERE id = ?').get(Number(id)) as
      | UserRow
      | undefined;
    if (!user) throw new AppError(404, 'USUARIO_NO_ENCONTRADO');
    if (user.role !== 'mesero' && req.user!.role !== 'dueno') throw new AppError(403, 'SIN_PERMISO');
    return user;
  }

  app.put('/api/users/:id', { preHandler: adminOnly }, async (req) => {
    const user = loadManageable(req, (req.params as { id: string }).id);
    const body = (req.body ?? {}) as UpdateBody;
    let name = user.name;
    if (body.name !== undefined) {
      name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) throw new AppError(400, 'NOMBRE_INVALIDO');
    }
    if (body.password !== undefined && (user.role === 'mesero' || typeof body.password !== 'string' || !body.password)) {
      throw new AppError(400, 'DATOS_INVALIDOS');
    }
    const active = body.active === undefined ? user.active : body.active ? 1 : 0;
    db.transaction(() => {
      db.prepare('UPDATE users SET name = ?, active = ? WHERE id = ?').run(name, active, user.id);
      if (body.password !== undefined) {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashSecret(body.password), user.id);
      }
      if (!active || body.password !== undefined) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    })();
    return publicUser({ ...user, name, active });
  });

  app.post('/api/users/:id/reset-pin', { preHandler: adminOnly }, async (req) => {
    const user = loadManageable(req, (req.params as { id: string }).id);
    if (user.role !== 'mesero') throw new AppError(400, 'DATOS_INVALIDOS');
    const pin = generatePin(db);
    db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(hashSecret(pin), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    return { pin };
  });
}
