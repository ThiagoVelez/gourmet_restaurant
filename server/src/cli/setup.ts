import { mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openDb } from '../db/db';
import { createOwner } from '../users/service';
import { seedDefaultTables } from '../tables/service';
import { defaultDataDir } from '../config';

export { createOwner };

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { name: { type: 'string' }, username: { type: 'string' }, password: { type: 'string' } },
  });
  if (!values.name || !values.username || !values.password) {
    console.error('Uso: npm run setup -w server -- --name "Nombre" --username dueno --password <clave>');
    process.exit(1);
  }
  const dir = defaultDataDir();
  mkdirSync(dir, { recursive: true });
  const db = openDb(`${dir}/restaurante.sqlite`);
  try {
    await createOwner(db, { name: values.name, username: values.username, password: values.password });
    seedDefaultTables(db);
    console.log(`Dueño "${values.name}" creado.`);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) void main();
