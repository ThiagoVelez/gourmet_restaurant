/**
 * Test server for the end-to-end service test: a fresh temp DATA_DIR, the real app with a
 * FakeDriver instead of network printers, the built client, and a seeded restaurant.
 * GET /__test/printed returns every ticket sent so far as [{ target, text }].
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../server/src/app';
import { openDb } from '../server/src/db/db';
import { FakeDriver } from '../server/src/printing/fakeDriver';
import { decode } from '../server/src/printing/escpos';
import { registerClient } from '../server/src/system/client';
import { createOwner, hashSecret } from '../server/src/users/service';
import { seedDefaultTables } from '../server/src/tables/service';

const E2E_PORT = 4173;
const WAITER_PIN = '4821';
const PRINT_INTERVAL_MS = 200;
const HOSTS = { cocina: '10.0.0.11', bar: '10.0.0.12' } as const;

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'resto-e2e-'));
  process.env.DATA_DIR = dataDir;
  const photosDir = join(dataDir, 'photos');
  mkdirSync(photosDir, { recursive: true });
  const db = openDb(join(dataDir, 'restaurante.sqlite'));

  await createOwner(db, { name: 'Dueño', username: 'dueno', password: 'clave1234' });
  db.prepare("INSERT INTO users (name, role, username, password_hash) VALUES ('Caja', 'admin', 'caja', ?)").run(
    await hashSecret('clave1234'),
  );
  db.prepare("INSERT INTO users (name, role, pin_hash) VALUES ('Ana', 'mesero', ?)").run(await hashSecret(WAITER_PIN));
  seedDefaultTables(db);

  const category = db.prepare('INSERT INTO categories (name, sort, target) VALUES (?, ?, ?)');
  const product = db.prepare(
    'INSERT INTO products (category_id, name, price, favorite, sort) VALUES (?, ?, ?, ?, ?)',
  );
  const cocina = Number(category.run('Cocina', 1, 'cocina').lastInsertRowid);
  const bebidas = Number(category.run('Bebidas', 2, 'bar').lastInsertRowid);
  product.run(cocina, 'Churrasco', 45000, 1, 1);
  product.run(bebidas, 'Limonada', 8000, 1, 1);
  product.run(bebidas, 'Piña colada', 18000, 0, 2);

  const printer = db.prepare('INSERT INTO printers (name, target, host, port) VALUES (?, ?, ?, 9100)');
  printer.run('Cocina', 'cocina', HOSTS.cocina);
  printer.run('Bar', 'bar', HOSTS.bar);

  const driver = new FakeDriver();
  const app = await buildApp({ db, now: () => new Date(), printerDriver: driver, photosDir });

  const targetOf = new Map<string, string>(Object.entries(HOSTS).map(([t, h]) => [h, t]));
  app.get('/__test/printed', async () =>
    driver.sent.map((s) => ({ target: targetOf.get(s.host) ?? s.host, text: decode(s.data) })),
  );

  const distDir = join(import.meta.dirname, '..', 'client', 'dist');
  if (!registerClient(app, distDir)) throw new Error(`No existe ${distDir}: ejecute "npm run build"`);

  await app.listen({ host: '127.0.0.1', port: E2E_PORT });
  // Same worker as production, ticked faster so the test does not wait 2 s per ticket.
  const timer = setInterval(() => void app.printWorker.tick().catch(() => {}), PRINT_INTERVAL_MS);

  const shutdown = async () => {
    clearInterval(timer);
    await app.close();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
