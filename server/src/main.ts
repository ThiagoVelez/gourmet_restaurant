import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app';
import { defaultDataDir } from './config';
import { openDb } from './db/db';
import { TcpDriver } from './printing/tcpDriver';
import { backupNow } from './system/backup';
import { registerClient } from './system/client';

const DAY_MS = 24 * 60 * 60 * 1000;

async function main(): Promise<void> {
  const dataDir = defaultDataDir();
  const photosDir = join(dataDir, 'photos');
  const backupsDir = join(dataDir, 'backups');
  mkdirSync(photosDir, { recursive: true });
  mkdirSync(backupsDir, { recursive: true });

  const db = openDb(join(dataDir, 'restaurante.sqlite'));
  const app = await buildApp({ db, now: () => new Date(), printerDriver: new TcpDriver(), photosDir });

  const distDir = fileURLToPath(new URL('../../client/dist', import.meta.url));
  if (!registerClient(app, distDir)) {
    console.warn(`Aviso: no existe ${distDir}. Ejecute "npm run build" para generar la interfaz.`);
  }

  const wanted = Number(process.env.PORT ?? 80);
  try {
    await app.listen({ host: '0.0.0.0', port: wanted });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (process.env.PORT || wanted !== 80 || (code !== 'EACCES' && code !== 'EADDRINUSE')) throw e;
    console.warn(`No se pudo usar el puerto 80 (${code}); usando 8080.`);
    await app.listen({ host: '0.0.0.0', port: 8080 });
  }
  console.log('Restaurante en marcha:', app.server.address());
  app.printWorker.start();

  const runBackup = () =>
    backupNow(db, backupsDir, new Date()).catch((e) => console.error('Error en la copia de seguridad:', e));
  void runBackup();
  const backupTimer = setInterval(runBackup, DAY_MS);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    clearInterval(backupTimer);
    app.printWorker.stop();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
