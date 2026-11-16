import { sumTotals, type PricedLine, type Table, type TableKind, type TableState } from '@resto/shared';
import type { Db } from '../db/db';
import { AppError } from '../http/errors';

export interface FloorAccount {
  id: number;
  name: string | null;
  status: string;
  total: number;
  openedBy: number;
}
export type FloorReservation = { name: string; startsAt: string };
export type FloorTable = Table & {
  state: TableState;
  total: number;
  accounts: FloorAccount[];
  reservation: FloorReservation | null;
};
export type UpcomingFn = (tableId: number, now: Date) => FloorReservation | null;

interface TableRow {
  id: number;
  name: string;
  x: number;
  y: number;
  multiple: number;
  kind: TableKind;
  active: number;
}

const toTable = (r: TableRow): Table => ({
  id: r.id,
  name: r.name,
  x: r.x,
  y: r.y,
  multiple: !!r.multiple,
  kind: r.kind,
  active: !!r.active,
});

export function getTable(db: Db, id: number): Table {
  const row = db.prepare('SELECT * FROM tables WHERE id = ? AND active = 1').get(id) as TableRow | undefined;
  if (!row) throw new AppError(404, 'MESA_NO_ENCONTRADA');
  return toTable(row);
}

export function validCell(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new AppError(400, 'DATOS_INVALIDOS');
  return v;
}

export function validKind(v: unknown): TableKind {
  if (v === 'normal' || v === 'domicilio_por_pagar' || v === 'consumo_personal') return v;
  throw new AppError(400, 'DATOS_INVALIDOS');
}

export function validBool(v: unknown): boolean {
  if (typeof v !== 'boolean') throw new AppError(400, 'DATOS_INVALIDOS');
  return v;
}

export function createTable(
  db: Db,
  t: { name: string; x: number; y: number; multiple: boolean; kind: TableKind },
): Table {
  const res = db
    .prepare('INSERT INTO tables (name, x, y, multiple, kind) VALUES (?, ?, ?, ?, ?)')
    .run(t.name, t.x, t.y, t.multiple ? 1 : 0, t.kind);
  return getTable(db, Number(res.lastInsertRowid));
}

export function updateTable(db: Db, id: number, patch: Partial<Omit<Table, 'id' | 'active'>>): Table {
  const cur = getTable(db, id);
  const n = { ...cur, ...patch };
  db.prepare('UPDATE tables SET name = ?, x = ?, y = ?, multiple = ?, kind = ? WHERE id = ?').run(
    n.name,
    n.x,
    n.y,
    n.multiple ? 1 : 0,
    n.kind,
    id,
  );
  return getTable(db, id);
}

export function deleteTable(db: Db, id: number): void {
  getTable(db, id);
  const open = db
    .prepare("SELECT 1 FROM accounts WHERE table_id = ? AND status IN ('abierta', 'precuenta') LIMIT 1")
    .get(id);
  if (open) throw new AppError(409, 'MESA_CON_CUENTA');
  db.prepare('UPDATE tables SET active = 0 WHERE id = ?').run(id);
}

export function updateLayout(db: Db, items: Array<{ id: number; x: number; y: number }>): void {
  db.transaction(() => {
    const stmt = db.prepare('UPDATE tables SET x = ?, y = ? WHERE id = ? AND active = 1');
    for (const it of items) {
      if (stmt.run(it.x, it.y, it.id).changes === 0) throw new AppError(404, 'MESA_NO_ENCONTRADA');
    }
  })();
}

interface AccountRow {
  id: number;
  table_id: number;
  name: string | null;
  status: string;
  opened_by: number;
}
interface LineRow {
  account_id: number;
  unit_price: number;
  qty: number;
  tax_kind: PricedLine['taxKind'];
  modifiers_json: string;
  voided: number;
}

export function floorState(db: Db, now: Date, upcoming: UpcomingFn = () => null): FloorTable[] {
  const tables = (db.prepare('SELECT * FROM tables WHERE active = 1 ORDER BY id').all() as TableRow[]).map(toTable);
  const accounts = db
    .prepare("SELECT id, table_id, name, status, opened_by FROM accounts WHERE status IN ('abierta', 'precuenta') ORDER BY id")
    .all() as AccountRow[];
  const lines = db
    .prepare(
      `SELECT l.account_id, l.unit_price, l.qty, l.tax_kind, l.modifiers_json, l.voided
       FROM order_lines l JOIN accounts a ON a.id = l.account_id
       WHERE a.status IN ('abierta', 'precuenta')`,
    )
    .all() as LineRow[];
  const byAccount = new Map<number, PricedLine[]>();
  for (const l of lines) {
    const list = byAccount.get(l.account_id) ?? [];
    list.push({
      unitPrice: l.unit_price,
      qty: l.qty,
      taxKind: l.tax_kind,
      modifiers: JSON.parse(l.modifiers_json),
      voided: !!l.voided,
    });
    byAccount.set(l.account_id, list);
  }
  const byTable = new Map<number, FloorAccount[]>();
  for (const a of accounts) {
    const list = byTable.get(a.table_id) ?? [];
    list.push({
      id: a.id,
      name: a.name,
      status: a.status,
      total: sumTotals(byAccount.get(a.id) ?? []).total,
      openedBy: a.opened_by,
    });
    byTable.set(a.table_id, list);
  }
  return tables.map((t) => {
    const accs = byTable.get(t.id) ?? [];
    const total = accs.reduce((s, a) => s + a.total, 0);
    const reservation = accs.length === 0 ? upcoming(t.id, now) : null;
    let state: TableState = 'libre';
    if (accs.some((a) => a.status === 'precuenta')) state = 'precuenta';
    else if (accs.length > 0) state = 'ocupada';
    else if (reservation) state = 'reservada';
    return { ...t, state, total, accounts: accs, reservation };
  });
}

export function seedDefaultTables(db: Db): void {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM tables').get() as { n: number };
  if (n > 0) return;
  db.transaction(() => {
    for (let i = 1; i <= 20; i++) {
      createTable(db, { name: `MESA ${i}`, x: (i - 1) % 5, y: Math.floor((i - 1) / 5), multiple: false, kind: 'normal' });
    }
    createTable(db, { name: 'T 2', x: 0, y: 4, multiple: false, kind: 'normal' });
    const specials: Array<{ name: string; multiple: boolean; kind: TableKind }> = [
      { name: 'Caja', multiple: true, kind: 'normal' },
      { name: 'Domicilio', multiple: true, kind: 'normal' },
      { name: 'Domicilio por pagar', multiple: true, kind: 'domicilio_por_pagar' },
      { name: 'Mesa extra', multiple: true, kind: 'normal' },
      { name: 'Consumo personal', multiple: false, kind: 'consumo_personal' },
    ];
    specials.forEach((s, i) => createTable(db, { ...s, x: 6, y: i }));
  })();
}
