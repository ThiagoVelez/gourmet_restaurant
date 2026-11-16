import type { PricedLine, TaxKind, Totals } from './types';

export const TAX_RATES: Record<TaxKind, number> = { impoconsumo: 0.08, iva: 0.19, exento: 0 };

export function lineTotal(l: PricedLine): number {
  const mods = l.modifiers.reduce((s, m) => s + m.price, 0);
  return (l.unitPrice + mods) * l.qty;
}

export function lineTotals(l: PricedLine): Totals {
  const total = lineTotal(l);
  const base = Math.round(total / (1 + TAX_RATES[l.taxKind]));
  return { total, base, tax: total - base };
}

export function sumTotals(lines: PricedLine[]): Totals {
  const acc: Totals = { total: 0, base: 0, tax: 0 };
  for (const l of lines) {
    if (l.voided) continue;
    const t = lineTotals(l);
    acc.total += t.total;
    acc.base += t.base;
    acc.tax += t.tax;
  }
  return acc;
}

export function suggestedTip(base: number): number {
  return Math.round(base * 0.1);
}

export function formatCOP(n: number): string {
  const neg = n < 0;
  const s = String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '-' : ''}$ ${s}`;
}
