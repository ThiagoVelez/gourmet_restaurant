import type { Category, Modifier, PrinterTarget, Product, TaxKind } from '@resto/shared';
import type { Db } from '../db/db';
import { AppError } from '../http/errors';
import { photoUrl } from './photos';

export const TAX_KINDS: TaxKind[] = ['impoconsumo', 'iva', 'exento'];
export const TARGETS: PrinterTarget[] = ['cocina', 'bar'];

export type ProductDto = Product & { effectiveTarget: PrinterTarget };

interface CategoryRow {
  id: number;
  name: string;
  sort: number;
  target: PrinterTarget;
  photo_path: string | null;
}
interface ProductRow {
  id: number;
  category_id: number;
  code: string | null;
  name: string;
  description: string;
  price: number;
  tax_kind: TaxKind;
  photo_path: string | null;
  available: number;
  favorite: number;
  target_override: PrinterTarget | null;
  sort: number;
  category_target: PrinterTarget;
}

export async function categoryDto(photosDir: string, r: CategoryRow): Promise<Category> {
  return { id: r.id, name: r.name, sort: r.sort, target: r.target, photoUrl: await photoUrl(photosDir, r.photo_path) };
}

export async function productDto(photosDir: string, r: ProductRow): Promise<ProductDto> {
  return {
    id: r.id,
    categoryId: r.category_id,
    code: r.code,
    name: r.name,
    description: r.description,
    price: r.price,
    taxKind: r.tax_kind,
    photoUrl: await photoUrl(photosDir, r.photo_path),
    available: !!r.available,
    favorite: !!r.favorite,
    targetOverride: r.target_override,
    sort: r.sort,
    effectiveTarget: r.target_override ?? r.category_target,
  };
}

const PRODUCT_SELECT = `SELECT p.*, c.target AS category_target FROM products p JOIN categories c ON c.id = p.category_id`;

export function getCategoryRow(db: Db, id: number): CategoryRow {
  const row = db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as CategoryRow | undefined;
  if (!row) throw new AppError(404, 'CATEGORIA_NO_ENCONTRADA');
  return row;
}

export function getProductRow(db: Db, id: number): ProductRow {
  const row = db.prepare(`${PRODUCT_SELECT} WHERE p.id = ?`).get(id) as ProductRow | undefined;
  if (!row) throw new AppError(404, 'PRODUCTO_NO_ENCONTRADO');
  return row;
}

export async function getMenu(db: Db, photosDir: string) {
  const cats = db.prepare('SELECT * FROM categories ORDER BY sort, id').all() as CategoryRow[];
  const prods = db.prepare(`${PRODUCT_SELECT} ORDER BY p.sort, p.id`).all() as ProductRow[];
  const mods = db.prepare('SELECT id, product_id, name, price FROM modifiers ORDER BY id').all() as {
    id: number;
    product_id: number;
    name: string;
    price: number;
  }[];
  const modifiers: Modifier[] = mods.map((m) => ({ id: m.id, productId: m.product_id, name: m.name, price: m.price }));
  return {
    categories: await Promise.all(cats.map((c) => categoryDto(photosDir, c))),
    products: await Promise.all(prods.map((p) => productDto(photosDir, p))),
    modifiers,
  };
}

export function validPrice(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new AppError(400, 'PRECIO_INVALIDO');
  return v;
}

export function validName(v: unknown): string {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name) throw new AppError(400, 'NOMBRE_INVALIDO');
  return name;
}

export function validSort(v: unknown): number {
  if (v === undefined) return 0;
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new AppError(400, 'DATOS_INVALIDOS');
  return v;
}

export function validTarget(v: unknown): PrinterTarget {
  if (typeof v !== 'string' || !TARGETS.includes(v as PrinterTarget)) throw new AppError(400, 'DATOS_INVALIDOS');
  return v as PrinterTarget;
}

export function validTaxKind(v: unknown): TaxKind {
  if (typeof v !== 'string' || !TAX_KINDS.includes(v as TaxKind)) throw new AppError(400, 'DATOS_INVALIDOS');
  return v as TaxKind;
}

export function isSqliteError(err: unknown, codePrefix: string): boolean {
  const code = (err as { code?: string } | null)?.code;
  return typeof code === 'string' && code.startsWith(codePrefix);
}
