export type Role = 'dueno' | 'admin' | 'mesero';
export type PrinterTarget = 'cocina' | 'bar';
export type TaxKind = 'impoconsumo' | 'iva' | 'exento';
export type PaymentMethod = 'efectivo' | 'tarjeta' | 'transferencia';
export type TableKind = 'normal' | 'domicilio_por_pagar' | 'consumo_personal';
export type TableState = 'libre' | 'ocupada' | 'reservada' | 'precuenta';
export type AccountStatus = 'abierta' | 'precuenta' | 'pagada' | 'cortesia';
export type ReservationStatus = 'activa' | 'cancelada' | 'llego';

export interface ModifierRef { name: string; price: number }
export interface DraftLine { productId: number; qty: number; note: string; modifierIds: number[] }
export interface PricedLine { unitPrice: number; qty: number; taxKind: TaxKind; modifiers: ModifierRef[]; voided?: boolean }
export interface Totals { total: number; base: number; tax: number }

export interface User { id: number; name: string; role: Role; username?: string; active: boolean }
export interface Shift { id: number; openedBy: number; openedAt: string; closedAt: string | null; closedBy: number | null; cashBase: number }
export interface Category { id: number; name: string; sort: number; target: PrinterTarget; photoUrl: string | null }
export interface Product {
  id: number; categoryId: number; code: string | null; name: string; description: string; price: number;
  taxKind: TaxKind; photoUrl: string | null; available: boolean; favorite: boolean;
  targetOverride: PrinterTarget | null; sort: number;
}
export interface Modifier { id: number; productId: number; name: string; price: number }
export interface Table { id: number; name: string; x: number; y: number; multiple: boolean; kind: TableKind; active: boolean }
export interface Account {
  id: number; tableId: number; name: string | null; openedBy: number; openedAt: string;
  status: AccountStatus; parentAccountId: number | null; shiftId: number;
}
export interface OrderLine {
  id: number; accountId: number; productId: number; name: string; unitPrice: number; taxKind: TaxKind;
  qty: number; note: string; modifiers: ModifierRef[]; target: PrinterTarget; addedBy: number; sentAt: string; voided: boolean;
}
export interface Payment {
  id: number; accountId: number; shiftId: number; method: PaymentMethod; amount: number; tip: number; paidBy: number; paidAt: string;
}
export interface Reservation {
  id: number; name: string; phone: string; people: number; tableId: number; startsAt: string; note: string;
  status: ReservationStatus; createdBy: number; updatedBy: number;
}
export interface Printer { id: number; name: string; target: PrinterTarget; host: string; port: number }

export type RealtimeEvent = 'tables' | 'shift' | 'menu' | 'reservations' | 'printers';
export type SendRequest = {
  requestId: string; tableId: number; tableName: string; accountId?: number; accountName?: string; lines: DraftLine[];
};
