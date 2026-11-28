import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeTestApp } from './helpers';

async function pngFixture(): Promise<Buffer> {
  return sharp({ create: { width: 1200, height: 800, channels: 3, background: { r: 200, g: 30, b: 30 } } })
    .png()
    .toBuffer();
}

function multipart(filename: string, content: Buffer, contentType: string) {
  const boundary = '----resto-test-boundary';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    getHeaders: () => ({ 'content-type': `multipart/form-data; boundary=${boundary}` }),
    getBuffer: () => Buffer.concat([head, content, tail]),
  };
}

describe('menu', () => {
  async function setup() {
    const t = await makeTestApp();
    const owner = await t.as('dueno');
    const cat = (await owner.post('/api/categories', { name: 'Bebidas', sort: 1, target: 'bar' })).json();
    return { ...t, owner, cat };
  }

  it('effectiveTarget uses category target unless overridden', async () => {
    const { owner, cat } = await setup();
    const a = await owner.post('/api/products', { categoryId: cat.id, name: 'Limonada', description: '', price: 8000, sort: 1 });
    expect(a.statusCode).toBe(201);
    expect(a.json().effectiveTarget).toBe('bar');
    expect(a.json().taxKind).toBe('impoconsumo');
    const b = await owner.post('/api/products', {
      categoryId: cat.id, name: 'Sopa', description: '', price: 9000, sort: 2, targetOverride: 'cocina',
    });
    expect(b.json().effectiveTarget).toBe('cocina');
    const menu = (await owner.get('/api/menu')).json();
    expect(menu.categories).toHaveLength(1);
    expect(menu.products.map((p: { name: string }) => p.name)).toEqual(['Limonada', 'Sopa']);
  });

  it('validates price, category, enums and duplicate codes', async () => {
    const { owner, cat } = await setup();
    const base = { categoryId: cat.id, name: 'X', description: '', sort: 0 };
    const bad = await owner.post('/api/products', { ...base, price: 12.5 });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('PRECIO_INVALIDO');
    expect((await owner.post('/api/products', { ...base, categoryId: 999, price: 1 })).json().error).toBe('DATOS_INVALIDOS');
    expect((await owner.post('/api/products', { ...base, price: 1, taxKind: 'foo' })).statusCode).toBe(400);
    expect((await owner.post('/api/products', { ...base, price: 1, code: 'A1' })).statusCode).toBe(201);
    const dup = await owner.post('/api/products', { ...base, price: 1, code: 'A1' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe('CODIGO_REPETIDO');
    expect((await owner.post('/api/products', { ...base, price: 1 })).statusCode).toBe(201);
    expect((await owner.post('/api/products', { ...base, price: 1 })).statusCode).toBe(201);
  });

  it('mesero can read the menu but not modify it', async () => {
    const { cat, as } = await setup();
    const w = await as('mesero');
    expect((await w.get('/api/menu')).statusCode).toBe(200);
    expect((await w.post('/api/categories', { name: 'N', sort: 0, target: 'bar' })).statusCode).toBe(403);
    expect((await w.post('/api/products', { categoryId: cat.id, name: 'N', price: 1 })).statusCode).toBe(403);
  });

  it('refuses to delete a category with products', async () => {
    const { owner, cat } = await setup();
    const p = (await owner.post('/api/products', { categoryId: cat.id, name: 'A', description: '', price: 1, sort: 0 })).json();
    const res = await owner.del(`/api/categories/${cat.id}`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('CATEGORIA_CON_PRODUCTOS');
    expect((await owner.del(`/api/products/${p.id}`)).statusCode).toBe(200);
    expect((await owner.del(`/api/categories/${cat.id}`)).statusCode).toBe(200);
  });

  it('manages modifiers and deletes them with the product', async () => {
    const { owner, cat, db } = await setup();
    const p = (await owner.post('/api/products', { categoryId: cat.id, name: 'A', description: '', price: 1, sort: 0 })).json();
    const m = (await owner.post(`/api/products/${p.id}/modifiers`, { name: 'Sin hielo', price: 0 })).json();
    expect((await owner.post(`/api/products/${p.id}/modifiers`, { name: 'Extra', price: -1 })).json().error).toBe('PRECIO_INVALIDO');
    const up = await owner.put(`/api/products/${p.id}/modifiers/${m.id}`, { name: 'Extra queso', price: 2000 });
    expect(up.json()).toMatchObject({ name: 'Extra queso', price: 2000, productId: p.id });
    expect((await owner.get('/api/menu')).json().modifiers).toHaveLength(1);
    await owner.del(`/api/products/${p.id}`);
    expect(db.prepare('SELECT COUNT(*) c FROM modifiers').get()).toEqual({ c: 0 });
  });

  it('processes product photos into webp <= 600px and serves them', async () => {
    const { owner, cat, app, photosDir } = await setup();
    const p = (await owner.post('/api/products', { categoryId: cat.id, name: 'A', description: '', price: 1, sort: 0 })).json();
    const form = multipart('foto.png', await pngFixture(), 'image/png');
    const res = await app.inject({
      method: 'POST',
      url: `/api/products/${p.id}/photo`,
      headers: { ...form.getHeaders(), authorization: `Bearer ${owner.token}` },
      payload: form.getBuffer(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().photoUrl).toMatch(new RegExp(`^/photos/${p.id}\\.webp\\?v=\\d+$`));
    const meta = await sharp(await readFile(join(photosDir, `${p.id}.webp`))).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBeLessThanOrEqual(600);
    expect(meta.height).toBeLessThanOrEqual(600);
    const served = await app.inject({ method: 'GET', url: `/photos/${p.id}.webp` });
    expect(served.statusCode).toBe(200);
    expect((await owner.get('/api/menu')).json().products[0].photoUrl).toBe(res.json().photoUrl);
  });

  it('processes category photos at 200px', async () => {
    const { owner, cat, app, photosDir } = await setup();
    const form = multipart('c.png', await pngFixture(), 'image/png');
    const res = await app.inject({
      method: 'POST',
      url: `/api/categories/${cat.id}/photo`,
      headers: { ...form.getHeaders(), authorization: `Bearer ${owner.token}` },
      payload: form.getBuffer(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().photoUrl).toMatch(new RegExp(`^/photos/cat-${cat.id}\\.webp\\?v=\\d+$`));
    const meta = await sharp(await readFile(join(photosDir, `cat-${cat.id}.webp`))).metadata();
    expect(meta.width).toBeLessThanOrEqual(200);
  });

  it('rejects non-image uploads', async () => {
    const { owner, cat, app } = await setup();
    const p = (await owner.post('/api/products', { categoryId: cat.id, name: 'A', description: '', price: 1, sort: 0 })).json();
    const form = multipart('nota.txt', Buffer.from('esto no es una imagen'), 'text/plain');
    const res = await app.inject({
      method: 'POST',
      url: `/api/products/${p.id}/photo`,
      headers: { ...form.getHeaders(), authorization: `Bearer ${owner.token}` },
      payload: form.getBuffer(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('IMAGEN_INVALIDA');
  });
});
