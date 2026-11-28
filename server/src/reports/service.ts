import { lineTotal, sumTotals, type PaymentMethod } from '@resto/shared';
import type { Db } from '../db/db';
import { AppError } from '../http/errors';
import { accountLines, toLine, type LineRow } from '../orders/service';

export interface SalesFilter {
  shiftId?: number;
  /** Colombia local date `YYYY-MM-DD`, inclusive. */
  from?: string;
  /** Colombia local date `YYYY-MM-DD`, inclusive. */
  to?: string;
  waiterId?: number;
}

export interface SalesReport {
  total: number;
  base: number;
  tax: number;
  tips: number;
  accounts: number;
  avgTicket: number;
  byWaiter: { waiterId: number; name: string; total: number; tips: number; accounts: number }[];
  byProduct: { name: string; qty: number; total: number }[];
  byCategory: { name: string; total: number }[];
  /** Sum of payment amounts per method. Amounts INCLUDE the tip paid with that method. */
  byMethod: Record<PaymentMethod, number>;
  courtesy: { accounts: number; total: number };
}

export interface ShiftSummary extends SalesReport {
  cashBase: number;
  expectedCash: number;
  pendingDomicilios: { name: string; total: number }[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseDate(v: unknown): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new AppError(400, 'DATOS_INVALIDOS');
  }
  return v;
}

const LOCAL_MIDNIGHT_UTC = 'T05:00:00.000Z'; // Colombia is UTC-5 all year (no DST).

/** UTC ISO bounds [from, toExclusive) for Colombia local dates, comparable with stored ISO timestamps. */
function isoRange(f: SalesFilter): { from?: string; toExclusive?: string } {
  const out: { from?: string; toExclusive?: string } = {};
  if (f.from) out.from = `${f.from}${LOCAL_MIDNIGHT_UTC}`;
  if (f.to) {
    const next = new Date(Date.parse(`${f.to}T00:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    out.toExclusive = `${next}${LOCAL_MIDNIGHT_UTC}`;
  }
  return out;
}

/**
 * Paid accounts in the filter, attributed to their first payment's shift / date, as SQL + params.
 * Zero-total accounts closed without payments have no payment row, so they are not sales.
 */
function paidAccountsSql(f: SalesFilter): { sql: string; params: unknown[] } {
  const where = [
    "a.status = 'pagada'",
    'fp.id = (SELECT MIN(p2.id) FROM payments p2 WHERE p2.account_id = fp.account_id)',
  ];
  const params: unknown[] = [];
  const r = isoRange(f);
  if (f.shiftId !== undefined) (where.push('fp.shift_id = ?'), params.push(f.shiftId));
  if (r.from) (where.push('fp.paid_at >= ?'), params.push(r.from));
  if (r.toExclusive) (where.push('fp.paid_at < ?'), params.push(r.toExclusive));
  if (f.waiterId !== undefined) (where.push('a.opened_by = ?'), params.push(f.waiterId));
  return {
    sql: `SELECT a.id, a.opened_by FROM payments fp JOIN accounts a ON a.id = fp.account_id WHERE ${where.join(' AND ')}`,
    params,
  };
}

/** Courtesy accounts have no payments: attributed to their own shift / opening date. */
function courtesyAccountsSql(f: SalesFilter): { sql: string; params: unknown[] } {
  const where = ["a.status = 'cortesia'"];
  const params: unknown[] = [];
  const r = isoRange(f);
  if (f.shiftId !== undefined) (where.push('a.shift_id = ?'), params.push(f.shiftId));
  if (r.from) (where.push('a.opened_at >= ?'), params.push(r.from));
  if (r.toExclusive) (where.push('a.opened_at < ?'), params.push(r.toExclusive));
  if (f.waiterId !== undefined) (where.push('a.opened_by = ?'), params.push(f.waiterId));
  return { sql: `SELECT a.id FROM accounts a WHERE ${where.join(' AND ')}`, params };
}

type ReportLineRow = LineRow & { category: string | null };

export function salesReport(db: Db, filter: SalesFilter): SalesReport {
  const paid = paidAccountsSql(filter);
  const accounts = db
    .prepare(
      `SELECT pa.id, pa.opened_by, COALESCE(u.name, '') AS waiter
       FROM (${paid.sql}) pa LEFT JOIN users u ON u.id = pa.opened_by ORDER BY pa.id`,
    )
    .all(...paid.params) as { id: number; opened_by: number; waiter: string }[];
  const payments = db
    .prepare(
      `SELECT account_id, method, amount, tip FROM payments
       WHERE account_id IN (SELECT id FROM (${paid.sql})) ORDER BY id`,
    )
    .all(...paid.params) as { account_id: number; method: PaymentMethod; amount: number; tip: number }[];
  const lineRows = db
    .prepare(
      `SELECT ol.*, c.name AS category FROM order_lines ol
       LEFT JOIN products p ON p.id = ol.product_id LEFT JOIN categories c ON c.id = p.category_id
       WHERE ol.voided = 0 AND ol.account_id IN (SELECT id FROM (${paid.sql}))
       ORDER BY ol.account_id, ol.id`,
    )
    .all(...paid.params) as ReportLineRow[];
  const courtesy = courtesyAccountsSql(filter);
  const courtesyLines = db
    .prepare(`SELECT * FROM order_lines WHERE account_id IN (SELECT id FROM (${courtesy.sql}))`)
    .all(...courtesy.params) as LineRow[];
  const courtesyCount = (
    db.prepare(`SELECT COUNT(*) AS n FROM (${courtesy.sql})`).get(...courtesy.params) as { n: number }
  ).n;

  const out: SalesReport = {
    total: 0, base: 0, tax: 0, tips: 0, accounts: 0, avgTicket: 0,
    byWaiter: [], byProduct: [], byCategory: [],
    byMethod: { efectivo: 0, tarjeta: 0, transferencia: 0 },
    courtesy: { accounts: courtesyCount, total: sumTotals(courtesyLines.map(toLine)).total },
  };

  const paysByAccount = new Map<number, typeof payments>();
  for (const p of payments) {
    const list = paysByAccount.get(p.account_id) ?? [];
    list.push(p);
    paysByAccount.set(p.account_id, list);
  }
  const linesByAccount = new Map<number, ReportLineRow[]>();
  for (const l of lineRows) {
    const list = linesByAccount.get(l.account_id) ?? [];
    list.push(l);
    linesByAccount.set(l.account_id, list);
  }

  const waiters = new Map<number, SalesReport['byWaiter'][number]>();
  const products = new Map<string, { name: string; qty: number; total: number }>();
  const categories = new Map<string, number>();

  for (const a of accounts) {
    const pays = paysByAccount.get(a.id) ?? [];
    const rows = linesByAccount.get(a.id) ?? [];
    const lines = rows.map(toLine);
    const t = sumTotals(lines);
    const tip = pays.reduce((s, p) => s + p.tip, 0);
    out.total += t.total;
    out.base += t.base;
    out.tax += t.tax;
    out.tips += tip;
    out.accounts += 1;
    for (const p of pays) out.byMethod[p.method] += p.amount;

    let w = waiters.get(a.opened_by);
    if (!w) {
      w = { waiterId: a.opened_by, name: a.waiter, total: 0, tips: 0, accounts: 0 };
      waiters.set(a.opened_by, w);
    }
    w.total += t.total;
    w.tips += tip;
    w.accounts += 1;

    lines.forEach((l, i) => {
      const lt = lineTotal(l);
      const p = products.get(l.name) ?? { name: l.name, qty: 0, total: 0 };
      p.qty += l.qty;
      p.total += lt;
      products.set(l.name, p);
      const cat = rows[i].category ?? 'Sin categoría';
      categories.set(cat, (categories.get(cat) ?? 0) + lt);
    });
  }
  out.avgTicket = out.accounts ? Math.round(out.total / out.accounts) : 0;
  out.byWaiter = [...waiters.values()].sort((x, y) => y.total - x.total);
  out.byProduct = [...products.values()].sort((x, y) => y.total - x.total).slice(0, 20);
  out.byCategory = [...categories].map(([name, total]) => ({ name, total })).sort((x, y) => y.total - x.total);
  return out;
}

export function shiftSummary(db: Db, shiftId: number): ShiftSummary {
  const shift = db.prepare('SELECT cash_base FROM shifts WHERE id = ?').get(shiftId) as { cash_base: number } | undefined;
  if (!shift) throw new AppError(404, 'TURNO_NO_ENCONTRADO');
  const sales = salesReport(db, { shiftId });
  const open = db
    .prepare(
      `SELECT a.id, COALESCE(a.name, t.name) AS name FROM accounts a JOIN tables t ON t.id = a.table_id
       WHERE a.status IN ('abierta', 'precuenta') AND t.kind = 'domicilio_por_pagar' ORDER BY a.id`,
    )
    .all() as { id: number; name: string }[];
  return {
    ...sales,
    cashBase: shift.cash_base,
    // Cash payment amounts already include any tip paid in cash.
    expectedCash: shift.cash_base + sales.byMethod.efectivo,
    pendingDomicilios: open.map((o) => ({ name: o.name, total: sumTotals(accountLines(db, o.id)).total })),
  };
}
