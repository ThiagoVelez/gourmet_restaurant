import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Role } from '@resto/shared';
import { AppError } from './errors';
import { currentShift } from '../shift/service';

export interface AuthUser {
  id: number;
  name: string;
  role: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export async function authenticate(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const header = req.headers.authorization;
  const match = typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header) : null;
  if (!match) throw new AppError(401, 'NO_AUTENTICADO');
  const row = req.server.deps.db
    .prepare(
      `SELECT u.id, u.name, u.role FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND u.active = 1`,
    )
    .get(match[1]) as AuthUser | undefined;
  if (!row) throw new AppError(401, 'NO_AUTENTICADO');
  req.user = row;
}

export function requireRole(...roles: Role[]) {
  return async (req: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    if (!req.user) throw new AppError(401, 'NO_AUTENTICADO');
    if (!roles.includes(req.user.role)) throw new AppError(403, 'SIN_PERMISO');
  };
}

export async function requireOpenShift(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (!currentShift(req.server.deps.db)) throw new AppError(409, 'TURNO_CERRADO');
}
