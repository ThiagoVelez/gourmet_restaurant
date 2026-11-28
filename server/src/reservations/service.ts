import type { Reservation, ReservationStatus } from '@resto/shared';
import type { Db } from '../db/db';
import { AppError } from '../http/errors';
import type { AuthUser } from '../http/auth';
import { currentShift } from '../shift/service';
import { getTable } from '../tables/service';
import { toLocalWallClock, wallClockMinutes } from './time';

export type ReservationView = Reservation & { createdByName: string; tableName: string };
export interface ReservationInput {
  name: string;
  phone: string;
  people: number;
  tableId: number;
  startsAt: string;
  note: string;
  force: boolean;
}

const CONFLICT_MINUTES = 120;
const BEFORE_MINUTES = 60;
const AFTER_MINUTES = 30;
const STARTS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const PHONE_RE = /^[0-9+ ]{7,20}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface Row {
  id: number;
  name: string;
  phone: string;
  people: number;
  table_id: number;
  starts_at: string;
  note: string;
  status: ReservationStatus;
  created_by: number;
  updated_by: number;
  created_name: string;
  table_name: string;
}

const SELECT = `SELECT r.*, u.name AS created_name, t.name AS table_name
  FROM reservations r JOIN users u ON u.id = r.created_by JOIN tables t ON t.id = r.table_id`;

const toView = (r: Row): ReservationView => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  people: r.people,
  tableId: r.table_id,
  startsAt: r.starts_at,
  note: r.note,
  status: r.status,
  createdBy: r.created_by,
  updatedBy: r.updated_by,
  createdByName: r.created_name,
  tableName: r.table_name,
});

function isRealDateTime(s: string): boolean {
  if (!STARTS_RE.test(s)) return false;
  const d = new Date(`${s}:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 16) === s;
}

/** Validate and normalize a request body; throws 400 DATOS_INVALIDOS { fields }. */
export function parseReservationInput(db: Db, body: unknown): ReservationInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const fields: string[] = [];
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 80) fields.push('name');
  if (typeof b.phone !== 'string' || !PHONE_RE.test(b.phone)) fields.push('phone');
  if (typeof b.people !== 'number' || !Number.isInteger(b.people) || b.people < 1) fields.push('people');
  if (
    typeof b.tableId !== 'number' ||
    !db.prepare('SELECT 1 FROM tables WHERE id = ? AND active = 1').get(b.tableId)
  ) {
    fields.push('tableId');
  }
  if (typeof b.startsAt !== 'string' || !isRealDateTime(b.startsAt)) fields.push('startsAt');
  if (b.note !== undefined && typeof b.note !== 'string') fields.push('note');
  if (fields.length > 0) throw new AppError(400, 'DATOS_INVALIDOS', { fields });
  return {
    name,
    phone: b.phone as string,
    people: b.people as number,
    tableId: b.tableId as number,
    startsAt: b.startsAt as string,
    note: ((b.note as string | undefined) ?? '').trim(),
    force: b.force === true,
  };
}

export function getReservation(db: Db, id: number): ReservationView {
  const row = db.prepare(`${SELECT} WHERE r.id = ?`).get(id) as Row | undefined;
  if (!row) throw new AppError(404, 'RESERVA_NO_ENCONTRADA');
  return toView(row);
}

export function listReservations(db: Db, from?: string, to?: string): ReservationView[] {
  if ((from !== undefined && !DATE_RE.test(from)) || (to !== undefined && !DATE_RE.test(to))) {
    throw new AppError(400, 'DATOS_INVALIDOS', { fields: ['from', 'to'] });
  }
  const rows = db
    .prepare(
      `${SELECT} WHERE r.status IN ('activa', 'llego')
         AND (? IS NULL OR r.starts_at >= ?) AND (? IS NULL OR r.starts_at < ?)
       ORDER BY r.starts_at, r.id`,
    )
    .all(from ?? null, from ? `${from}T00:00` : null, to ?? null, to ? `${to}T24:00` : null) as Row[];
  return rows.map(toView);
}

function findConflicts(db: Db, tableId: number, startsAt: string, excludeId: number | null): ReservationView[] {
  const start = wallClockMinutes(startsAt);
  const rows = db
    .prepare(`${SELECT} WHERE r.table_id = ? AND r.status = 'activa' AND r.id <> ? ORDER BY r.starts_at`)
    .all(tableId, excludeId ?? -1) as Row[];
  return rows.filter((r) => Math.abs(wallClockMinutes(r.starts_at) - start) < CONFLICT_MINUTES).map(toView);
}

function checkConflicts(db: Db, input: ReservationInput, excludeId: number | null): void {
  if (input.force) return;
  const conflicts = findConflicts(db, input.tableId, input.startsAt, excludeId);
  if (conflicts.length > 0) throw new AppError(409, 'CHOQUE', { conflicts });
}

export function createReservation(db: Db, input: ReservationInput, user: AuthUser, now: Date): ReservationView {
  return db.transaction(() => {
    checkConflicts(db, input, null);
    const at = now.toISOString();
    const res = db
      .prepare(
        `INSERT INTO reservations (name, phone, people, table_id, starts_at, note, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.name, input.phone, input.people, input.tableId, input.startsAt, input.note, user.id, user.id, at, at);
    return getReservation(db, Number(res.lastInsertRowid));
  })();
}

export function updateReservation(
  db: Db,
  id: number,
  input: ReservationInput,
  user: AuthUser,
  now: Date,
): ReservationView {
  return db.transaction(() => {
    const cur = getReservation(db, id);
    if (cur.status !== 'activa') throw new AppError(409, 'RESERVA_NO_ACTIVA');
    checkConflicts(db, input, id);
    db.prepare(
      `UPDATE reservations SET name = ?, phone = ?, people = ?, table_id = ?, starts_at = ?, note = ?,
         updated_by = ?, updated_at = ? WHERE id = ?`,
    ).run(input.name, input.phone, input.people, input.tableId, input.startsAt, input.note, user.id, now.toISOString(), id);
    return getReservation(db, id);
  })();
}

function setStatus(db: Db, id: number, status: ReservationStatus, user: AuthUser, now: Date): void {
  const cur = getReservation(db, id);
  if (cur.status !== 'activa') throw new AppError(409, 'RESERVA_NO_ACTIVA');
  db.prepare('UPDATE reservations SET status = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
    status,
    user.id,
    now.toISOString(),
    id,
  );
}

export function cancelReservation(db: Db, id: number, user: AuthUser, now: Date): ReservationView {
  return db.transaction(() => {
    setStatus(db, id, 'cancelada', user, now);
    return getReservation(db, id);
  })();
}

export function markArrived(db: Db, id: number, user: AuthUser, now: Date): ReservationView {
  return db.transaction(() => {
    const cur = getReservation(db, id);
    if (cur.status !== 'activa') throw new AppError(409, 'RESERVA_NO_ACTIVA');
    const shift = currentShift(db);
    if (!shift) throw new AppError(409, 'TURNO_CERRADO');
    const table = getTable(db, cur.tableId);
    const open = db
      .prepare("SELECT 1 FROM accounts WHERE table_id = ? AND status IN ('abierta', 'precuenta') LIMIT 1")
      .get(table.id);
    if (table.multiple || !open) {
      db.prepare('INSERT INTO accounts (table_id, name, opened_by, opened_at, shift_id) VALUES (?, ?, ?, ?, ?)').run(
        table.id,
        table.multiple ? cur.name : null,
        user.id,
        now.toISOString(),
        shift.id,
      );
    }
    setStatus(db, id, 'llego', user, now);
    return getReservation(db, id);
  })();
}

/** Active reservation for the table with start-60min <= now < start+30min. */
export function upcomingReservation(
  db: Db,
  tableId: number,
  now: Date,
): { name: string; startsAt: string } | null {
  const nowMin = wallClockMinutes(toLocalWallClock(now));
  const rows = db
    .prepare("SELECT name, starts_at FROM reservations WHERE table_id = ? AND status = 'activa' ORDER BY starts_at")
    .all(tableId) as Array<{ name: string; starts_at: string }>;
  for (const r of rows) {
    const start = wallClockMinutes(r.starts_at);
    if (start - BEFORE_MINUTES <= nowMin && nowMin < start + AFTER_MINUTES) {
      return { name: r.name, startsAt: r.starts_at };
    }
  }
  return null;
}
