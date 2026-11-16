import type { PaymentMethod } from '@resto/shared';

export const METHOD_LABELS: Record<PaymentMethod, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
  transferencia: 'Transferencia',
};

/**
 * True when `text` is a whole peso amount: plain digits ("45000") or dots as proper thousands groups
 * ("45.000", "1.234.567"). "8.5" or "8,333" are rejected (they look like decimals).
 */
export function isAmount(text: string): boolean {
  const t = text.trim();
  return /^\d+$/.test(t) || /^\d{1,3}(\.\d{3})+$/.test(t);
}

/** "45.000" or "45000" → 45000; anything else → 0. */
export function parseAmount(text: string): number {
  return isAmount(text) ? Number(text.trim().replace(/\./g, '')) : 0;
}
