import { describe, it, expect } from 'vitest';
import { lineTotal, lineTotals, sumTotals, suggestedTip, formatCOP } from '../src/money';
import type { PricedLine } from '../src/types';

const churrasco: PricedLine = { unitPrice: 45000, qty: 2, taxKind: 'impoconsumo', modifiers: [] };

describe('money', () => {
  it('lineTotal', () => {
    expect(lineTotal(churrasco)).toBe(90000);
    expect(lineTotal({ unitPrice: 20000, qty: 2, taxKind: 'iva', modifiers: [{ name: 'queso', price: 3000 }] })).toBe(46000);
  });
  it('lineTotals', () => {
    expect(lineTotals(churrasco)).toEqual({ total: 90000, base: 83333, tax: 6667 });
    expect(lineTotals({ unitPrice: 10000, qty: 1, taxKind: 'exento', modifiers: [] })).toEqual({ total: 10000, base: 10000, tax: 0 });
  });
  it('sumTotals skips voided', () => {
    expect(sumTotals([churrasco, { ...churrasco, voided: true }]).total).toBe(90000);
  });
  it('suggestedTip', () => {
    expect(suggestedTip(83333)).toBe(8333);
  });
  it('formatCOP', () => {
    expect(formatCOP(202000)).toBe('$ 202.000');
    expect(formatCOP(0)).toBe('$ 0');
    expect(formatCOP(1500000)).toBe('$ 1.500.000');
  });
});
