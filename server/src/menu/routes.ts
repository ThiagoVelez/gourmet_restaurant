import type { FastifyInstance, FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { AppError } from '../http/errors';
import { authenticate, requireRole } from '../http/auth';
import { removePhoto, savePhoto, type PhotoKind } from './photos';
import {
  categoryDto,
  getCategoryRow,
  getMenu,
  getProductRow,
  isSqliteError,
  productDto,
  validName,
  validPrice,
  validSort,
  validTarget,
  validTaxKind,
} from './service';

type Body = Record<string, unknown>;
const bodyOf = (req: FastifyRequest): Body => (req.body ?? {}) as Body;
const idOf = (req: FastifyRequest, key = 'id'): number => Number((req.params as Record<string, string>)[key]);

export async function registerMenuRoutes(app: FastifyInstance): Promise<void> {
  const db = app.deps.db;
  const dir = app.deps.photosDir;
  const adminOnly = [authenticate, requireRole('dueno', 'admin')];

  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 1 } });
  if (dir) {
    await app.register(fastifyStatic, { root: dir, prefix: '/photos/', decorateReply: false, serve: true });
  }

  app.get('/api/menu', { preHandler: [authenticate] }, async () => getMenu(db, dir));

  // ---- categories
  app.post('/api/categories', { preHandler: adminOnly }, async (req, reply) => {
    const b = bodyOf(req);
    const name = validName(b.name);
    const sort = validSort(b.sort);
    const target = validTarget(b.target);
    const res = db.prepare('INSERT INTO categories (name, sort, target) VALUES (?, ?, ?)').run(name, sort, target);
    app.hub.broadcast('menu');
    return reply.status(201).send(await categoryDto(dir, getCategoryRow(db, Number(res.lastInsertRowid))));
  });

  app.put('/api/categories/:id', { preHandler: adminOnly }, async (req) => {
    const cur = getCategoryRow(db, idOf(req));
    const b = bodyOf(req);
    const name = b.name === undefined ? cur.name : validName(b.name);
    const sort = b.sort === undefined ? cur.sort : validSort(b.sort);
    const target = b.target === undefined ? cur.target : validTarget(b.target);
    db.prepare('UPDATE categories SET name = ?, sort = ?, target = ? WHERE id = ?').run(name, sort, target, cur.id);
    app.hub.broadcast('menu');
    return categoryDto(dir, getCategoryRow(db, cur.id));
  });

  app.delete('/api/categories/:id', { preHandler: adminOnly }, async (req) => {
    const cur = getCategoryRow(db, idOf(req));
    if (db.prepare('SELECT 1 FROM products WHERE category_id = ?').get(cur.id)) {
      throw new AppError(409, 'CATEGORIA_CON_PRODUCTOS');
    }
    db.prepare('DELETE FROM categories WHERE id = ?').run(cur.id);
    await removePhoto(dir, cur.photo_path);
    app.hub.broadcast('menu');
    return { ok: true };
  });

  async function receivePhoto(req: FastifyRequest, kind: PhotoKind, id: number): Promise<string> {
    if (!req.isMultipart()) throw new AppError(400, 'IMAGEN_INVALIDA');
    const file = await req.file();
    if (!file || file.fieldname !== 'photo') throw new AppError(400, 'IMAGEN_INVALIDA');
    const buf = await file.toBuffer();
    if (file.file.truncated) throw new AppError(400, 'IMAGEN_INVALIDA');
    return savePhoto(dir, kind, id, buf);
  }

  app.post('/api/categories/:id/photo', { preHandler: adminOnly }, async (req) => {
    const cur = getCategoryRow(db, idOf(req));
    const name = await receivePhoto(req, 'category', cur.id);
    db.prepare('UPDATE categories SET photo_path = ? WHERE id = ?').run(name, cur.id);
    app.hub.broadcast('menu');
    return categoryDto(dir, getCategoryRow(db, cur.id));
  });

  // ---- products
  function categoryExists(id: unknown): number {
    if (typeof id !== 'number' || !Number.isInteger(id) || !db.prepare('SELECT 1 FROM categories WHERE id = ?').get(id)) {
      throw new AppError(400, 'DATOS_INVALIDOS');
    }
    return id;
  }
  const validCode = (v: unknown): string | null => {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') throw new AppError(400, 'DATOS_INVALIDOS');
    return v.trim() === '' ? null : v.trim();
  };
  const bool = (v: unknown, dflt: boolean): boolean => {
    if (v === undefined) return dflt;
    if (typeof v !== 'boolean') throw new AppError(400, 'DATOS_INVALIDOS');
    return v;
  };
  const validOverride = (v: unknown) => (v === undefined || v === null ? null : validTarget(v));
  const validDescription = (v: unknown): string => {
    if (v === undefined) return '';
    if (typeof v !== 'string') throw new AppError(400, 'DATOS_INVALIDOS');
    return v;
  };
  function checkCode(code: string | null, exceptId: number): void {
    if (code && db.prepare('SELECT 1 FROM products WHERE code = ? AND id != ?').get(code, exceptId)) {
      throw new AppError(409, 'CODIGO_REPETIDO');
    }
  }

  app.post('/api/products', { preHandler: adminOnly }, async (req, reply) => {
    const b = bodyOf(req);
    const categoryId = categoryExists(b.categoryId);
    const name = validName(b.name);
    const price = validPrice(b.price);
    const code = validCode(b.code);
    const description = validDescription(b.description);
    const taxKind = b.taxKind === undefined ? 'impoconsumo' : validTaxKind(b.taxKind);
    const available = bool(b.available, true);
    const favorite = bool(b.favorite, false);
    const override = validOverride(b.targetOverride);
    const sort = validSort(b.sort);
    checkCode(code, 0);
    const res = db
      .prepare(
        `INSERT INTO products (category_id, code, name, description, price, tax_kind, available, favorite, target_override, sort)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(categoryId, code, name, description, price, taxKind, available ? 1 : 0, favorite ? 1 : 0, override, sort);
    app.hub.broadcast('menu');
    return reply.status(201).send(await productDto(dir, getProductRow(db, Number(res.lastInsertRowid))));
  });

  app.put('/api/products/:id', { preHandler: adminOnly }, async (req) => {
    const cur = getProductRow(db, idOf(req));
    const b = bodyOf(req);
    const categoryId = b.categoryId === undefined ? cur.category_id : categoryExists(b.categoryId);
    const name = b.name === undefined ? cur.name : validName(b.name);
    const price = b.price === undefined ? cur.price : validPrice(b.price);
    const code = b.code === undefined ? cur.code : validCode(b.code);
    const description = b.description === undefined ? cur.description : validDescription(b.description);
    const taxKind = b.taxKind === undefined ? cur.tax_kind : validTaxKind(b.taxKind);
    const available = bool(b.available, !!cur.available);
    const favorite = bool(b.favorite, !!cur.favorite);
    const override = b.targetOverride === undefined ? cur.target_override : validOverride(b.targetOverride);
    const sort = b.sort === undefined ? cur.sort : validSort(b.sort);
    checkCode(code, cur.id);
    db.prepare(
      `UPDATE products SET category_id = ?, code = ?, name = ?, description = ?, price = ?, tax_kind = ?,
         available = ?, favorite = ?, target_override = ?, sort = ? WHERE id = ?`,
    ).run(categoryId, code, name, description, price, taxKind, available ? 1 : 0, favorite ? 1 : 0, override, sort, cur.id);
    app.hub.broadcast('menu');
    return productDto(dir, getProductRow(db, cur.id));
  });

  app.delete('/api/products/:id', { preHandler: adminOnly }, async (req) => {
    const cur = getProductRow(db, idOf(req));
    try {
      db.transaction(() => {
        db.prepare('DELETE FROM modifiers WHERE product_id = ?').run(cur.id);
        db.prepare('DELETE FROM products WHERE id = ?').run(cur.id);
      })();
    } catch (err) {
      if (isSqliteError(err, 'SQLITE_CONSTRAINT')) throw new AppError(409, 'PRODUCTO_EN_USO');
      throw err;
    }
    await removePhoto(dir, cur.photo_path);
    app.hub.broadcast('menu');
    return { ok: true };
  });

  app.post('/api/products/:id/photo', { preHandler: adminOnly }, async (req) => {
    const cur = getProductRow(db, idOf(req));
    const name = await receivePhoto(req, 'product', cur.id);
    db.prepare('UPDATE products SET photo_path = ? WHERE id = ?').run(name, cur.id);
    app.hub.broadcast('menu');
    return productDto(dir, getProductRow(db, cur.id));
  });

  // ---- modifiers
  const modifierRow = (productId: number, id: number) => {
    const row = db.prepare('SELECT id, product_id, name, price FROM modifiers WHERE id = ? AND product_id = ?').get(id, productId) as
      | { id: number; product_id: number; name: string; price: number }
      | undefined;
    if (!row) throw new AppError(404, 'MODIFICADOR_NO_ENCONTRADO');
    return row;
  };
  const modifierDto = (r: { id: number; product_id: number; name: string; price: number }) => ({
    id: r.id,
    productId: r.product_id,
    name: r.name,
    price: r.price,
  });

  app.post('/api/products/:id/modifiers', { preHandler: adminOnly }, async (req, reply) => {
    const product = getProductRow(db, idOf(req));
    const b = bodyOf(req);
    const name = validName(b.name);
    const price = b.price === undefined ? 0 : validPrice(b.price);
    const res = db.prepare('INSERT INTO modifiers (product_id, name, price) VALUES (?, ?, ?)').run(product.id, name, price);
    app.hub.broadcast('menu');
    return reply.status(201).send(modifierDto(modifierRow(product.id, Number(res.lastInsertRowid))));
  });

  app.put('/api/products/:id/modifiers/:modifierId', { preHandler: adminOnly }, async (req) => {
    const product = getProductRow(db, idOf(req));
    const cur = modifierRow(product.id, idOf(req, 'modifierId'));
    const b = bodyOf(req);
    const name = b.name === undefined ? cur.name : validName(b.name);
    const price = b.price === undefined ? cur.price : validPrice(b.price);
    db.prepare('UPDATE modifiers SET name = ?, price = ? WHERE id = ?').run(name, price, cur.id);
    app.hub.broadcast('menu');
    return modifierDto(modifierRow(product.id, cur.id));
  });

  app.delete('/api/products/:id/modifiers/:modifierId', { preHandler: adminOnly }, async (req) => {
    const product = getProductRow(db, idOf(req));
    const cur = modifierRow(product.id, idOf(req, 'modifierId'));
    db.prepare('DELETE FROM modifiers WHERE id = ?').run(cur.id);
    app.hub.broadcast('menu');
    return { ok: true };
  });
}
