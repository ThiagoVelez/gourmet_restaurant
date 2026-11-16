import { lineTotal, sumTotals, type PaymentMethod } from '@resto/shared';
import type { Db } from '../db/db';
import { AppError } from '../http/errors';
import { accountLines } from '../orders/service';
import { toLocalWallClock } from '../reservations/time';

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
const localDate = (iso: string) => toLocalWallClock(new Date(iso)).slice(0, 10);

export function parseDate(v: unknown): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new AppError(400, 'DATOS_INVALIDOS');
  }
  return v;
}

function inDateRange(iso: string, f: SalesFilter): boolean {
  const d = localDate(iso);
  return (!f.from || d >= f.from) && (!f.to || d <= f.to);
}

interface AccountRef {
  id: number;
  opened_by: number;
  opened_at: string;
  shift_id: number;
  status: string;
}

export function salesReport(db: Db, filter: SalesFilter): SalesReport {
  const accounts = db
    .prepare("SELECT id, opened_by, opened_at, shift_id, status FROM accounts WHERE status IN ('pagada', 'cortesia') ORDER BY id")
    .all() as AccountRef[];
  const paymentsOf = db.prepare('SELECT method, amount, tip, shift_id, paid_at FROM payments WHERE account_id = ? ORDER BY id');
  const categoryOf = db.prepare(
    `SELECT c.name FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id = ?`,
  );
  const userNameOf = db.prepare('SELECT name FROM users WHERE id = ?');

  const out: SalesReport = {
    total: 0, base: 0, tax: 0, tips: 0, accounts: 0, avgTicket: 0,
    byWaiter: [], byProduct: [], byCategory: [],
    byMethod: { efectivo: 0, tarjeta: 0, transferencia: 0 },
    courtesy: { accounts: 0, total: 0 },
  };
  const waiters = new Map<number, SalesReport['byWaiter'][number]>();
  const products = new Map<string, { name: string; qty: number; total: number }>();
  const categories = new Map<string, number>();
  const catCache = new Map<number, string>();

  for (const a of accounts) {
    if (filter.waiterId !== undefined && a.opened_by !== filter.waiterId) continue;
    if (a.status === 'cortesia') {
      // Courtesy has no payments: attribute to the account's own shift / opening date.
      if (filter.shiftId !== undefined && a.shift_id !== filter.shiftId) continue;
      if (!inDateRange(a.opened_at, filter)) continue;
      out.courtesy.accounts += 1;
      out.courtesy.total += sumTotals(accountLines(db, a.id)).total;
      continue;
    }
    const pays = paymentsOf.all(a.id) as { method: PaymentMethod; amount: number; tip: number; shift_id: number; paid_at: string }[];
    // Zero-total accounts closed without payments are not sales.
    if (pays.length === 0) continue;
    if (filter.shiftId !== undefined && pays[0].shift_id !== filter.shiftId) continue;
    if (!inDateRange(pays[0].paid_at, filter)) continue;

    const lines = accountLines(db, a.id).filter((l) => !l.voided);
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
      const u = userNameOf.get(a.opened_by) as { name: string } | undefined;
      w = { waiterId: a.opened_by, name: u?.name ?? '', total: 0, tips: 0, accounts: 0 };
      waiters.set(a.opened_by, w);
    }
    w.total += t.total;
    w.tips += tip;
    w.accounts += 1;

    for (const l of lines) {
      const lt = lineTotal(l);
      const p = products.get(l.name) ?? { name: l.name, qty: 0, total: 0 };
      p.qty += l.qty;
      p.total += lt;
      products.set(l.name, p);
      let cat = catCache.get(l.productId);
      if (cat === undefined) {
        cat = (categoryOf.get(l.productId) as { name: string } | undefined)?.name ?? 'Sin categoría';
        catCache.set(l.productId, cat);
      }
      categories.set(cat, (categories.get(cat) ?? 0) + lt);
    }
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
