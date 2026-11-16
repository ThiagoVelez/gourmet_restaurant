import type { Db } from '../db/db';
import { AppError } from '../http/errors';

export interface Shift {
  id: number;
  openedBy: number;
  openedAt: string;
  closedAt: string | null;
  closedBy: number | null;
  cashBase: number;
}

interface ShiftRow {
  id: number;
  opened_by: number;
  opened_at: string;
  closed_at: string | null;
  closed_by: number | null;
  cash_base: number;
}

const toShift = (r: ShiftRow): Shift => ({
  id: r.id,
  openedBy: r.opened_by,
  openedAt: r.opened_at,
  closedAt: r.closed_at,
  closedBy: r.closed_by,
  cashBase: r.cash_base,
});

export function currentShift(db: Db): Shift | null {
  const row = db
    .prepare('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1')
    .get() as ShiftRow | undefined;
  return row ? toShift(row) : null;
}

export function openShift(db: Db, userId: number, cashBase: number, now: Date): Shift {
  if (currentShift(db)) throw new AppError(409, 'TURNO_ABIERTO');
  const res = db
    .prepare('INSERT INTO shifts (opened_by, opened_at, cash_base) VALUES (?, ?, ?)')
    .run(userId, now.toISOString(), cashBase);
  return toShift(db.prepare('SELECT * FROM shifts WHERE id = ?').get(res.lastInsertRowid) as ShiftRow);
}

export function closeShift(db: Db, userId: number, now: Date): { shift: Shift } {
  const shift = currentShift(db);
  if (!shift) throw new AppError(409, 'TURNO_CERRADO');
  const open = db
    .prepare(
      `SELECT DISTINCT t.name FROM accounts a JOIN tables t ON t.id = a.table_id
       WHERE a.status IN ('abierta', 'precuenta') AND t.kind <> 'domicilio_por_pagar'
       ORDER BY t.name`,
    )
    .all() as Array<{ name: string }>;
  if (open.length > 0) {
    throw new AppError(409, 'MESAS_ABIERTAS', { tables: open.map((r) => r.name) });
  }
  db.prepare('UPDATE shifts SET closed_at = ?, closed_by = ? WHERE id = ?').run(
    now.toISOString(),
    userId,
    shift.id,
  );
  return { shift: toShift(db.prepare('SELECT * FROM shifts WHERE id = ?').get(shift.id) as ShiftRow) };
}
