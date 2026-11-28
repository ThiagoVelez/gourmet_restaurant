import { formatCOP } from '@resto/shared';
import { TicketBuilder, twoCol, truncate, WIDTH } from './escpos';

const pad2 = (n: number) => String(n).padStart(2, '0');
const hhmm = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const ymdhm = (d: Date) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hhmm(d)}`;

export interface ComandaInput {
  kind: 'pedido' | 'anulacion';
  table: string;
  account: string | null;
  waiter: string;
  at: Date;
  items: { qty: number; name: string; note: string; modifiers: string[] }[];
  /** Reprint of an earlier comanda. */
  copy?: boolean;
}

export function renderComanda(c: ComandaInput): Buffer {
  const t = new TicketBuilder();
  t.center(c.kind === 'anulacion' ? '*** ANULACION ***' : 'PEDIDO');
  if (c.copy) t.center('COPIA');
  t.big(c.table);
  if (c.account) t.text(`Cuenta: ${c.account}`);
  t.text(twoCol(c.waiter, hhmm(c.at)));
  t.rule();
  for (const it of c.items) {
    t.big(truncate(`${it.qty} x ${it.name}`, WIDTH));
    for (const m of it.modifiers) t.text(`  + ${m}`);
    if (it.note) t.text(`  >> ${it.note}`);
  }
  t.rule();
  return t.build();
}

export interface BillLine {
  qty: number;
  name: string;
  modifiers?: string[];
  lineTotal: number;
}
export interface BillInput {
  tableName: string;
  accountName: string | null;
  waiter: string;
  at: Date;
  lines: BillLine[];
  totals: { total: number; base: number; tax: number };
  /** Prebill: suggested tip. */
  suggestedTip?: number;
  /** Receipt: tip actually paid. */
  tip?: number;
  payments?: { method: string; amount: number }[];
  copy?: boolean;
  /** Restaurant header (logo, name, NIT...), see ticketHeader. */
  header?: Buffer;
  footer?: string;
}

const METHOD_LABEL: Record<string, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
  transferencia: 'Transferencia',
};

function billBody(t: TicketBuilder, b: BillInput, title: string): void {
  if (b.header) t.raw(b.header).rule();
  t.center(title);
  if (b.copy) t.center('COPIA');
  t.big(b.tableName);
  if (b.accountName) t.text(`Cuenta: ${b.accountName}`);
  t.text(twoCol(b.waiter, ymdhm(b.at)));
  t.rule();
  for (const l of b.lines) {
    t.text(twoCol(`${l.qty} x ${l.name}`, formatCOP(l.lineTotal)));
    for (const m of l.modifiers ?? []) t.text(`  + ${m}`);
  }
  t.rule();
  t.text(twoCol('Base', formatCOP(b.totals.base)));
  t.text(twoCol('Impuesto', formatCOP(b.totals.tax)));
}

export function renderPrebill(b: BillInput): Buffer {
  const t = new TicketBuilder();
  billBody(t, b, 'PRECUENTA');
  t.bold(twoCol('TOTAL', formatCOP(b.totals.total)));
  if (b.suggestedTip !== undefined) {
    t.text(twoCol('Propina sugerida', formatCOP(b.suggestedTip)));
    t.bold(twoCol('TOTAL CON PROPINA', formatCOP(b.totals.total + b.suggestedTip)));
  }
  t.rule();
  t.center('La propina es voluntaria');
  if (b.footer) t.center(b.footer);
  return t.build();
}

export function renderReceipt(b: BillInput): Buffer {
  const t = new TicketBuilder();
  billBody(t, b, 'RECIBO');
  t.bold(twoCol('TOTAL', formatCOP(b.totals.total)));
  const tip = b.tip ?? 0;
  t.text(twoCol('Propina pagada', formatCOP(tip)));
  t.bold(twoCol('TOTAL PAGADO', formatCOP(b.totals.total + tip)));
  if (b.payments?.length) {
    t.rule();
    for (const p of b.payments) t.text(twoCol(METHOD_LABEL[p.method] ?? p.method, formatCOP(p.amount)));
  }
  t.rule();
  if (b.footer) t.center(b.footer);
  return t.build();
}

export interface ShiftSummaryInput {
  openedAt: Date;
  closedAt: Date;
  openedBy: string;
  totalSales: number;
  totalTips: number;
  byMethod: { method: string; amount: number }[];
  byWaiter: { waiter: string; sales: number; tips: number }[];
  cashBase?: number;
  expectedCash?: number;
  pendingDomicilios?: { name: string; total: number }[];
  courtesy?: { accounts: number; total: number };
  header?: Buffer;
}

export function renderShiftSummary(s: ShiftSummaryInput): Buffer {
  const t = new TicketBuilder();
  if (s.header) t.raw(s.header).rule();
  t.center('CIERRE DE TURNO');
  t.text(`Abrio: ${s.openedBy}`);
  t.text(`Desde: ${ymdhm(s.openedAt)}`);
  t.text(`Hasta: ${ymdhm(s.closedAt)}`);
  t.rule();
  t.bold(twoCol('Ventas', formatCOP(s.totalSales)));
  t.bold(twoCol('Propinas', formatCOP(s.totalTips)));
  t.rule();
  for (const m of s.byMethod) t.text(twoCol(METHOD_LABEL[m.method] ?? m.method, formatCOP(m.amount)));
  if (s.byWaiter.length) {
    t.rule();
    for (const w of s.byWaiter) {
      t.text(w.waiter);
      t.text(twoCol('  Ventas', formatCOP(w.sales)));
      t.text(twoCol('  Propinas', formatCOP(w.tips)));
    }
  }
  if (s.courtesy && s.courtesy.accounts > 0) {
    t.rule();
    t.text(`Cortesías: ${s.courtesy.accounts} · ${formatCOP(s.courtesy.total)}`);
  }
  if (s.expectedCash !== undefined) {
    t.rule();
    t.text(twoCol('Base de caja', formatCOP(s.cashBase ?? 0)));
    t.bold(twoCol('Efectivo esperado', formatCOP(s.expectedCash)));
  }
  if (s.pendingDomicilios?.length) {
    t.rule();
    t.text('Domicilios por cobrar');
    for (const d of s.pendingDomicilios) t.text(twoCol(`  ${d.name}`, formatCOP(d.total)));
  }
  return t.build();
}

export function renderPinTicket(waiter: string, pin: string): Buffer {
  const t = new TicketBuilder();
  t.center('PIN DE ACCESO');
  t.rule();
  t.text(`Mesero: ${waiter}`);
  t.big(`PIN: ${pin}`);
  t.rule();
  t.center('Entregar y no compartir');
  return t.build();
}

export function renderTestTicket(name: string, at: Date): Buffer {
  const t = new TicketBuilder();
  t.center('PRUEBA DE IMPRESION');
  t.text(name);
  t.text(ymdhm(at));
  t.center('Impresora OK');
  return t.build();
}
