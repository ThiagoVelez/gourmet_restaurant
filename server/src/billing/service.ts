import { lineTotal, suggestedTip, sumTotals, type OrderLine, type PaymentMethod, type Totals } from '@resto/shared';
import type { Db } from '../db/db';
import { AppError } from '../http/errors';
import type { AuthUser } from '../http/auth';
import { currentShift } from '../shift/service';
import { enqueuePrint } from '../printing/queue';
import { getRestaurantInfo, ticketHeader } from '../settings/service';
import { renderReceipt } from '../printing/tickets';
import {
  accountLines,
  getAccountRow,
  getOpenAccountRow,
  getTableAny,
  userName,
  type AccountRow,
  type LineRow,
} from '../orders/service';

const METHODS: PaymentMethod[] = ['efectivo', 'tarjeta', 'transferencia'];

export interface SplitInput {
  moves: { lineId: number; qty: number }[];
  name?: string;
}
export interface ChargeInput {
  payments: { method: PaymentMethod; amount: number }[];
  tip: number;
}
export interface Bill {
  lines: OrderLine[];
  totals: Totals;
  suggestedTip: number;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

export function parseSplitInput(body: unknown): SplitInput {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(b.moves) || b.moves.length === 0) throw new AppError(400, 'DATOS_INVALIDOS');
  if (b.name !== undefined && typeof b.name !== 'string') throw new AppError(400, 'DATOS_INVALIDOS');
  const moves = b.moves.map((raw) => {
    const m = (raw ?? {}) as Record<string, unknown>;
    if (!isInt(m.lineId) || !isInt(m.qty) || m.qty < 1) throw new AppError(400, 'DATOS_INVALIDOS');
    return { lineId: m.lineId, qty: m.qty };
  });
  if (new Set(moves.map((m) => m.lineId)).size !== moves.length) throw new AppError(400, 'DATOS_INVALIDOS');
  return { moves, name: b.name as string | undefined };
}

export function parseChargeInput(body: unknown): ChargeInput {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(b.payments) || !isInt(b.tip) || b.tip < 0) throw new AppError(400, 'DATOS_INVALIDOS');
  const payments = b.payments.map((raw) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (!METHODS.includes(p.method as PaymentMethod) || !isInt(p.amount) || p.amount <= 0) {
      throw new AppError(400, 'DATOS_INVALIDOS');
    }
    return { method: p.method as PaymentMethod, amount: p.amount };
  });
  return { payments, tip: b.tip };
}

const liveLines = (db: Db, accountId: number) => accountLines(db, accountId).filter((l) => !l.voided);

export function getBill(db: Db, accountId: number): Bill {
  getAccountRow(db, accountId);
  const lines = liveLines(db, accountId);
  const totals = sumTotals(lines);
  return { lines, totals, suggestedTip: suggestedTip(totals.base) };
}

export function splitAccount(db: Db, accountId: number, input: SplitInput, now: Date): { newAccountId: number } {
  return db.transaction(() => {
    const source = getOpenAccountRow(db, accountId);
    const rows = new Map<number, LineRow>();
    for (const m of input.moves) {
      const row = db.prepare('SELECT * FROM order_lines WHERE id = ? AND account_id = ?').get(m.lineId, source.id) as
        | LineRow
        | undefined;
      if (!row) throw new AppError(400, 'DATOS_INVALIDOS');
      if (row.voided) throw new AppError(409, 'LINEA_ANULADA');
      if (m.qty > row.qty) throw new AppError(400, 'CANTIDAD_INVALIDA');
      rows.set(m.lineId, row);
    }
    const remaining = liveLines(db, source.id).some((l) => {
      const m = input.moves.find((x) => x.lineId === l.id);
      return !m || m.qty < l.qty;
    });
    if (!remaining) throw new AppError(400, 'CUENTA_VACIA');

    const shift = currentShift(db);
    if (!shift) throw new AppError(409, 'TURNO_CERRADO');
    const table = getTableAny(db, source.table_id);
    const name = input.name?.trim() || `${source.name ?? table.name} (2)`;
    const res = db
      .prepare(
        `INSERT INTO accounts (table_id, name, opened_by, opened_at, parent_account_id, shift_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(source.table_id, name, source.opened_by, now.toISOString(), source.id, shift.id);
    const newAccountId = Number(res.lastInsertRowid);

    const moveRow = db.prepare('UPDATE order_lines SET account_id = ? WHERE id = ?');
    const reduce = db.prepare('UPDATE order_lines SET qty = qty - ? WHERE id = ?');
    const copy = db.prepare(
      `INSERT INTO order_lines
         (account_id, product_id, name, unit_price, tax_kind, qty, note, modifiers_json, target, added_by, sent_at)
       SELECT ?, product_id, name, unit_price, tax_kind, ?, note, modifiers_json, target, added_by, sent_at
       FROM order_lines WHERE id = ?`,
    );
    for (const m of input.moves) {
      const row = rows.get(m.lineId)!;
      if (m.qty === row.qty) {
        moveRow.run(newAccountId, row.id);
      } else {
        copy.run(newAccountId, m.qty, row.id);
        reduce.run(m.qty, row.id);
      }
    }
    // A printed prebill no longer matches the source account.
    if (source.status === 'precuenta') db.prepare("UPDATE accounts SET status = 'abierta' WHERE id = ?").run(source.id);
    return { newAccountId };
  })();
}

function tableKind(db: Db, tableId: number): string {
  const row = db.prepare('SELECT kind FROM tables WHERE id = ?').get(tableId) as { kind: string } | undefined;
  return row?.kind ?? 'normal';
}

function receiptPayload(
  db: Db,
  account: AccountRow,
  at: Date,
  tip: number,
  payments: { method: string; amount: number }[],
  copy: boolean,
): Buffer {
  const table = getTableAny(db, account.table_id);
  const lines = liveLines(db, account.id);
  return renderReceipt({
    tableName: table.name,
    accountName: account.name,
    waiter: userName(db, account.opened_by),
    at,
    lines: lines.map((l) => ({
      qty: l.qty,
      name: l.name,
      modifiers: l.modifiers.map((m) => m.name),
      lineTotal: lineTotal(l),
    })),
    totals: sumTotals(lines),
    tip,
    payments,
    copy,
    header: ticketHeader(db),
    footer: getRestaurantInfo(db).footer,
  });
}

export function chargeAccount(
  db: Db,
  accountId: number,
  input: ChargeInput,
  user: AuthUser,
  now: Date,
): { receiptJobId: number | null } {
  return db.transaction(() => {
    const account = getOpenAccountRow(db, accountId);
    if (tableKind(db, account.table_id) === 'consumo_personal') {
      if (input.payments.length > 0 || input.tip !== 0) throw new AppError(400, 'DATOS_INVALIDOS');
      db.prepare("UPDATE accounts SET status = 'cortesia' WHERE id = ?").run(account.id);
      return { receiptJobId: null };
    }
    const expected = sumTotals(liveLines(db, account.id)).total + input.tip;
    if (input.payments.length === 0) {
      if (expected !== 0) throw new AppError(400, 'DATOS_INVALIDOS');
      // Everything was voided: close the account without payments or receipt.
      db.prepare("UPDATE accounts SET status = 'pagada' WHERE id = ?").run(account.id);
      return { receiptJobId: null };
    }
    const paid = input.payments.reduce((s, p) => s + p.amount, 0);
    if (paid !== expected) throw new AppError(400, 'PAGO_NO_CUADRA', { expected });
    const shift = currentShift(db);
    if (!shift) throw new AppError(409, 'TURNO_CERRADO');

    const insert = db.prepare(
      `INSERT INTO payments (account_id, shift_id, method, amount, tip, paid_by, paid_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    input.payments.forEach((p, i) =>
      insert.run(account.id, shift.id, p.method, p.amount, i === 0 ? input.tip : 0, user.id, now.toISOString()),
    );
    db.prepare("UPDATE accounts SET status = 'pagada' WHERE id = ?").run(account.id);
    const payload = receiptPayload(db, account, now, input.tip, input.payments, false);
    return { receiptJobId: enqueuePrint(db, 'bar', payload, now) };
  })();
}

export interface PaidAccount {
  id: number;
  tableName: string;
  accountName: string | null;
  total: number;
  tip: number;
  paidAt: string;
}

/** Accounts paid (with at least one payment) in the given shift, newest first. */
export function paidAccounts(db: Db, shiftId: number): PaidAccount[] {
  return db
    .prepare(
      `SELECT a.id, t.name AS tableName, a.name AS accountName,
              SUM(p.amount) - SUM(p.tip) AS total, SUM(p.tip) AS tip, MIN(p.paid_at) AS paidAt
       FROM accounts a
       JOIN payments p ON p.account_id = a.id
       JOIN tables t ON t.id = a.table_id
       WHERE a.status = 'pagada' AND p.shift_id = ?
       GROUP BY a.id
       ORDER BY paidAt DESC, a.id DESC`,
    )
    .all(shiftId) as PaidAccount[];
}

export function reprintReceipt(db: Db, accountId: number, now: Date): { receiptJobId: number } {
  const account = getAccountRow(db, accountId);
  if (account.status !== 'pagada') throw new AppError(409, 'CUENTA_NO_PAGADA');
  const payments = db
    .prepare('SELECT method, amount, tip, paid_at FROM payments WHERE account_id = ? ORDER BY id')
    .all(account.id) as { method: string; amount: number; tip: number; paid_at: string }[];
  const tip = payments.reduce((s, p) => s + p.tip, 0);
  const at = payments.length ? new Date(payments[0].paid_at) : now;
  const payload = receiptPayload(
    db,
    account,
    at,
    tip,
    payments.map((p) => ({ method: p.method, amount: p.amount })),
    true,
  );
  return { receiptJobId: enqueuePrint(db, 'bar', payload, now) };
}
