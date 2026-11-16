import type { PaymentMethod } from '@resto/shared';

export const METHOD_LABELS: Record<PaymentMethod, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
  transferencia: 'Transferencia',
};

/** True when `text` is a whole peso amount, optionally with dots as thousands separators ("45.000", "45000"). */
export function isAmount(text: string): boolean {
  return /^\d+$/.test(text.trim().replace(/\./g, ''));
}

/** "45.000" or "45000" → 45000; anything else → 0. */
export function parseAmount(text: string): number {
  return isAmount(text) ? Number(text.trim().replace(/\./g, '')) : 0;
}
