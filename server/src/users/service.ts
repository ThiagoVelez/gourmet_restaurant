import { randomBytes, randomInt as cryptoRandomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Role } from '@resto/shared';
import type { Db } from '../db/db';

export function hashSecret(secret: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(secret, salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifySecret(secret: string, stored: string | null): boolean {
  if (!stored) return false;
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(secret, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

const TRIVIAL_PINS = new Set([
  '0123', '1234', '2345', '3456', '4567', '5678', '6789',
  '9876', '8765', '7654', '6543', '5432', '4321', '3210',
]);

export function isTrivialPin(pin: string): boolean {
  return /^(\d)\1{3}$/.test(pin) || TRIVIAL_PINS.has(pin);
}

type RandomInt = (min: number, max: number) => number;

export function generatePin(db: Db, randomInt: RandomInt = cryptoRandomInt): string {
  const hashes = (
    db.prepare("SELECT pin_hash FROM users WHERE role = 'mesero' AND active = 1 AND pin_hash IS NOT NULL").all() as {
      pin_hash: string;
    }[]
  ).map((r) => r.pin_hash);
  for (let i = 0; i < 10000; i++) {
    const pin = String(randomInt(0, 10000)).padStart(4, '0');
    if (isTrivialPin(pin)) continue;
    if (hashes.some((h) => verifySecret(pin, h))) continue;
    return pin;
  }
  throw new Error('No hay PINs disponibles');
}

export interface UserRow {
  id: number;
  name: string;
  role: Role;
  username: string | null;
  active: number;
}

export function createSession(db: Db, userId: number, now: Date): string {
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(
    token,
    userId,
    now.toISOString(),
  );
  return token;
}

export function createOwner(
  db: Db,
  input: { name: string; username: string; password: string },
): number {
  if (!input.name?.trim() || !input.username?.trim() || !input.password) {
    throw new Error('Nombre, usuario y contraseña son obligatorios');
  }
  if (db.prepare("SELECT 1 FROM users WHERE role = 'dueno'").get()) {
    throw new Error('Ya existe un dueño');
  }
  const res = db
    .prepare("INSERT INTO users (name, role, username, password_hash) VALUES (?, 'dueno', ?, ?)")
    .run(input.name.trim(), input.username.trim(), hashSecret(input.password));
  return Number(res.lastInsertRowid);
}
