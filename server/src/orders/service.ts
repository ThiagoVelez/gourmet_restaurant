import {
  sumTotals,
  suggestedTip,
  lineTotal,
  type Account,
  type AccountStatus,
  type DraftLine,
  type ModifierRef,
  type OrderLine,
  type PrinterTarget,
  type Table,
  type TaxKind,
  type Totals,
} from '@resto/shared';
import type { Db } from '../db/db';
import { AppError } from '../http/errors';
import type { AuthUser } from '../http/auth';
import { currentShift } from '../shift/service';
import { getTable } from '../tables/service';
import { getProductRow } from '../menu/service';
import { enqueuePrint } from '../printing/queue';
import { getRestaurantInfo, ticketHeader } from '../settings/service';
import { renderComanda, renderPrebill, type ComandaInput } from '../printing/tickets';

export const NOTE_MAX = 200;
const OPEN_STATUSES = "('abierta', 'precuenta')";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SendInput {
  requestId: string;
  tableId: number;
  accountId?: number;
  accountName?: string;
  lines: DraftLine[];
}
export interface SendResult {
  accountId: number;
  lineIds: number[];
}
export type AccountDetail = Account & { lines: OrderLine[]; totals: Totals };

export interface AccountRow {
  id: number;
  table_id: number;
  name: string | null;
  opened_by: number;
  opened_at: string;
  status: AccountStatus;
  parent_account_id: number | null;
  shift_id: number;
}
export interface LineRow {
  id: number;
  account_id: number;
  product_id: number;
  name: string;
  unit_price: number;
  tax_kind: TaxKind;
  qty: number;
  note: string;
  modifiers_json: string;
  target: PrinterTarget;
  added_by: number;
  sent_at: string;
  voided: number;
  voided_by: number | null;
}

const toAccount = (r: AccountRow): Account => ({
  id: r.id,
  tableId: r.table_id,
  name: r.name,
  openedBy: r.opened_by,
  openedAt: r.opened_at,
  status: r.status,
  parentAccountId: r.parent_account_id,
  shiftId: r.shift_id,
});

export const toLine = (r: LineRow): OrderLine => ({
  id: r.id,
  accountId: r.account_id,
  productId: r.product_id,
  name: r.name,
  unitPrice: r.unit_price,
  taxKind: r.tax_kind,
  qty: r.qty,
  note: r.note,
  modifiers: JSON.parse(r.modifiers_json) as ModifierRef[],
  target: r.target,
  addedBy: r.added_by,
  sentAt: r.sent_at,
  voided: !!r.voided,
});

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Shape-check the send body (no db access). */
export function parseSendInput(body: unknown): SendInput {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.requestId !== 'string' || !UUID_RE.test(b.requestId)) throw new AppError(400, 'DATOS_INVALIDOS');
  if (!isInt(b.tableId)) throw new AppError(400, 'DATOS_INVALIDOS');
  if (b.accountId !== undefined && !isInt(b.accountId)) throw new AppError(400, 'DATOS_INVALIDOS');
  if (b.accountName !== undefined && typeof b.accountName !== 'string') throw new AppError(400, 'DATOS_INVALIDOS');
  if (!Array.isArray(b.lines)) throw new AppError(400, 'DATOS_INVALIDOS');
  if (b.lines.length === 0) throw new AppError(400, 'PEDIDO_VACIO');
  const lines = b.lines.map((raw): DraftLine => {
    const l = (raw ?? {}) as Record<string, unknown>;
    const note = l.note === undefined ? '' : l.note;
    const modifierIds = l.modifierIds === undefined ? [] : l.modifierIds;
    if (!isInt(l.productId) || !isInt(l.qty) || l.qty < 1) throw new AppError(400, 'DATOS_INVALIDOS');
    if (typeof note !== 'string' || note.length > NOTE_MAX) throw new AppError(400, 'DATOS_INVALIDOS');
    if (!Array.isArray(modifierIds) || !modifierIds.every(isInt) || new Set(modifierIds).size !== modifierIds.length) {
      throw new AppError(400, 'DATOS_INVALIDOS');
    }
    return { productId: l.productId, qty: l.qty, note: note.trim(), modifierIds };
  });
  return {
    requestId: b.requestId,
    tableId: b.tableId,
    accountId: b.accountId as number | undefined,
    accountName: b.accountName as string | undefined,
    lines,
  };
}

export function userName(db: Db, id: number): string {
  const row = db.prepare('SELECT name FROM users WHERE id = ?').get(id) as { name: string } | undefined;
  return row?.name ?? '';
}

export function getAccountRow(db: Db, id: number): AccountRow {
  const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | undefined;
  if (!row) throw new AppError(404, 'CUENTA_NO_ENCONTRADA');
  return row;
}

export function getOpenAccountRow(db: Db, id: number): AccountRow {
  const row = getAccountRow(db, id);
  if (row.status !== 'abierta' && row.status !== 'precuenta') throw new AppError(409, 'CUENTA_CERRADA');
  return row;
}

export function accountLines(db: Db, accountId: number): OrderLine[] {
  return (db.prepare('SELECT * FROM order_lines WHERE account_id = ? ORDER BY id').all(accountId) as LineRow[]).map(
    toLine,
  );
}

export function getAccountDetail(db: Db, id: number): AccountDetail {
  const account = toAccount(getAccountRow(db, id));
  const lines = accountLines(db, id);
  return { ...account, lines, totals: sumTotals(lines) };
}

function comandaItem(l: Pick<OrderLine, 'qty' | 'name' | 'note' | 'modifiers'>): ComandaInput['items'][number] {
  return { qty: l.qty, name: l.name, note: l.note, modifiers: l.modifiers.map((m) => m.name) };
}

function resolveAccount(db: Db, table: Table, input: SendInput, user: AuthUser, now: Date): AccountRow {
  if (input.accountId !== undefined) {
    const row = db
      .prepare(`SELECT * FROM accounts WHERE id = ? AND table_id = ? AND status IN ${OPEN_STATUSES}`)
      .get(input.accountId, table.id) as AccountRow | undefined;
    if (!row) throw new AppError(409, 'CUENTA_CERRADA');
    return row;
  }
  let name: string | null = null;
  if (table.multiple) {
    name = input.accountName?.trim() ?? '';
    if (!name) throw new AppError(400, 'NOMBRE_CUENTA');
  } else {
    const existing = db
      .prepare(`SELECT * FROM accounts WHERE table_id = ? AND status IN ${OPEN_STATUSES} ORDER BY id LIMIT 1`)
      .get(table.id) as AccountRow | undefined;
    if (existing) return existing;
  }
  const shift = currentShift(db);
  if (!shift) throw new AppError(409, 'TURNO_CERRADO');
  const res = db
    .prepare('INSERT INTO accounts (table_id, name, opened_by, opened_at, shift_id) VALUES (?, ?, ?, ?, ?)')
    .run(table.id, name, user.id, now.toISOString(), shift.id);
  return getAccountRow(db, Number(res.lastInsertRowid));
}

export function sendOrder(
  db: Db,
  input: SendInput,
  user: AuthUser,
  now: Date,
): { status: number; body: SendResult; replayed: boolean } {
  return db.transaction(() => {
    const stored = db.prepare('SELECT response_json FROM sent_requests WHERE request_id = ?').get(input.requestId) as
      | { response_json: string }
      | undefined;
    if (stored) {
      const { status, body } = JSON.parse(stored.response_json) as { status: number; body: SendResult };
      return { status, body, replayed: true };
    }

    const table = getTable(db, input.tableId);

    // Resolve products and modifiers, snapshotting what each line will store.
    const resolved = input.lines.map((l) => {
      let product: ReturnType<typeof getProductRow>;
      try {
        product = getProductRow(db, l.productId);
      } catch (err) {
        if (err instanceof AppError) throw new AppError(400, 'DATOS_INVALIDOS');
        throw err;
      }
      const mods = db
        .prepare('SELECT id, name, price FROM modifiers WHERE product_id = ?')
        .all(product.id) as { id: number; name: string; price: number }[];
      const modifiers: ModifierRef[] = l.modifierIds.map((id) => {
        const m = mods.find((x) => x.id === id);
        if (!m) throw new AppError(400, 'DATOS_INVALIDOS');
        return { name: m.name, price: m.price };
      });
      return { draft: l, product, modifiers };
    });
    const soldOut = [...new Set(resolved.filter((r) => !r.product.available).map((r) => r.product.name))];
    if (soldOut.length > 0) throw new AppError(409, 'AGOTADO', { products: soldOut });

    const account = resolveAccount(db, table, input, user, now);
    if (account.status === 'precuenta') {
      db.prepare("UPDATE accounts SET status = 'abierta' WHERE id = ?").run(account.id);
    }

    const insert = db.prepare(
      `INSERT INTO order_lines
         (account_id, product_id, name, unit_price, tax_kind, qty, note, modifiers_json, target, added_by, sent_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const byTarget = new Map<PrinterTarget, ComandaInput['items']>();
    const lineIds = resolved.map(({ draft, product, modifiers }) => {
      const target = product.target_override ?? product.category_target;
      const res = insert.run(
        account.id,
        product.id,
        product.name,
        product.price,
        product.tax_kind,
        draft.qty,
        draft.note,
        JSON.stringify(modifiers),
        target,
        user.id,
        now.toISOString(),
      );
      const items = byTarget.get(target) ?? [];
      items.push(comandaItem({ qty: draft.qty, name: product.name, note: draft.note, modifiers }));
      byTarget.set(target, items);
      return Number(res.lastInsertRowid);
    });

    for (const [target, items] of byTarget) {
      const payload = renderComanda({
        kind: 'pedido',
        table: table.name,
        account: table.multiple ? account.name : null,
        waiter: user.name,
        at: now,
        items,
      });
      enqueuePrint(db, target, payload, now);
    }

    const result = { status: 201, body: { accountId: account.id, lineIds } };
    db.prepare('INSERT INTO sent_requests (request_id, response_json, created_at) VALUES (?, ?, ?)').run(
      input.requestId,
      JSON.stringify(result),
      now.toISOString(),
    );
    return { ...result, replayed: false };
  })();
}

export function voidLine(db: Db, lineId: number, user: AuthUser, now: Date): OrderLine {
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM order_lines WHERE id = ?').get(lineId) as LineRow | undefined;
    if (!row) throw new AppError(404, 'LINEA_NO_ENCONTRADA');
    const account = getOpenAccountRow(db, row.account_id);
    if (row.voided) throw new AppError(409, 'LINEA_ANULADA');
    db.prepare('UPDATE order_lines SET voided = 1, voided_by = ? WHERE id = ?').run(user.id, lineId);
    // A printed prebill no longer matches the account.
    if (account.status === 'precuenta') db.prepare("UPDATE accounts SET status = 'abierta' WHERE id = ?").run(account.id);
    const table = getTableAny(db, account.table_id);
    const line = toLine({ ...row, voided: 1, voided_by: user.id });
    enqueuePrint(
      db,
      line.target,
      renderComanda({
        kind: 'anulacion',
        table: table.name,
        account: table.multiple ? account.name : null,
        waiter: user.name,
        at: now,
        items: [comandaItem(line)],
      }),
      now,
    );
    return line;
  })();
}

/** Re-enqueue the account's live sent lines as comandas (one per target) marked COPIA. Any account status. */
export function reprintComandas(db: Db, accountId: number, now: Date): { jobIds: number[] } {
  return db.transaction(() => {
    const account = getAccountRow(db, accountId);
    const table = getTableAny(db, account.table_id);
    const byTarget = new Map<PrinterTarget, ComandaInput['items']>();
    for (const l of accountLines(db, account.id)) {
      if (l.voided || !l.sentAt) continue;
      const items = byTarget.get(l.target) ?? [];
      items.push(comandaItem(l));
      byTarget.set(l.target, items);
    }
    const jobIds: number[] = [];
    for (const [target, items] of byTarget) {
      const payload = renderComanda({
        kind: 'pedido',
        table: table.name,
        account: table.multiple ? account.name : null,
        waiter: userName(db, account.opened_by),
        at: now,
        items,
        copy: true,
      });
      jobIds.push(enqueuePrint(db, target, payload, now));
    }
    return { jobIds };
  })();
}

/** Table row even if it was soft-deleted (an account can outlive its table's active flag). */
export function getTableAny(db: Db, id: number): { name: string; multiple: boolean } {
  const row = db.prepare('SELECT name, multiple FROM tables WHERE id = ?').get(id) as
    | { name: string; multiple: number }
    | undefined;
  return { name: row?.name ?? '', multiple: !!row?.multiple };
}

export function moveAccount(db: Db, accountId: number, toTableId: number): AccountDetail {
  db.transaction(() => {
    const account = getOpenAccountRow(db, accountId);
    const target = getTable(db, toTableId);
    if (!target.multiple) {
      const busy = db
        .prepare(`SELECT 1 FROM accounts WHERE table_id = ? AND id <> ? AND status IN ${OPEN_STATUSES} LIMIT 1`)
        .get(target.id, account.id);
      if (busy) throw new AppError(409, 'MESA_OCUPADA');
    }
    db.prepare('UPDATE accounts SET table_id = ? WHERE id = ?').run(target.id, account.id);
  })();
  return getAccountDetail(db, accountId);
}

export function prebill(db: Db, accountId: number, now: Date): AccountDetail {
  db.transaction(() => {
    const account = getOpenAccountRow(db, accountId);
    db.prepare("UPDATE accounts SET status = 'precuenta' WHERE id = ?").run(account.id);
    const table = getTableAny(db, account.table_id);
    const lines = accountLines(db, account.id).filter((l) => !l.voided);
    const totals = sumTotals(lines);
    enqueuePrint(
      db,
      'bar',
      renderPrebill({
        tableName: table.name,
        accountName: table.multiple ? account.name : null,
        waiter: userName(db, account.opened_by),
        at: now,
        lines: lines.map((l) => ({
          qty: l.qty,
          name: l.name,
          modifiers: l.modifiers.map((m) => m.name),
          lineTotal: lineTotal(l),
        })),
        totals,
        suggestedTip: suggestedTip(totals.base),
        header: ticketHeader(db),
        footer: getRestaurantInfo(db).footer,
      }),
      now,
    );
  })();
  return getAccountDetail(db, accountId);
}
