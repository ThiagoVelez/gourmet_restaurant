import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app';
import { defaultDataDir } from './config';
import { openDb } from './db/db';
import { TcpDriver } from './printing/tcpDriver';
import { backupNow } from './system/backup';
import { registerClient } from './system/client';
import { acquireInstanceLock, InstanceLockedError } from './system/instanceLock';
import { listenWithFallback, PortInUseError } from './system/listen';
import { createLogStream } from './system/logs';

const DAY_MS = 24 * 60 * 60 * 1000;

async function main(): Promise<void> {
  const dataDir = defaultDataDir();
  const photosDir = join(dataDir, 'photos');
  const backupsDir = join(dataDir, 'backups');
  mkdirSync(photosDir, { recursive: true });
  mkdirSync(backupsDir, { recursive: true });
  // One server per database: a second one would print every comanda again.
  const lock = acquireInstanceLock(dataDir);
  process.on('exit', () => lock.release());

  const logStream = createLogStream(join(dataDir, 'logs'));
  const db = openDb(join(dataDir, 'restaurante.sqlite'));
  const app = await buildApp({ db, now: () => new Date(), printerDriver: new TcpDriver(), photosDir, logStream });

  const distDir = fileURLToPath(new URL('../../client/dist', import.meta.url));
  if (!registerClient(app, distDir)) {
    console.warn(`Aviso: no existe ${distDir}. Ejecute "npm run build" para generar la interfaz.`);
  }

  await listenWithFallback((port) => app.listen({ host: '0.0.0.0', port }).then(() => undefined), process.env, (m) =>
    console.warn(m),
  );
  console.log('Restaurante en marcha:', app.server.address());
  app.log.info({ address: app.server.address() }, 'Restaurante en marcha');
  app.printWorker.start();

  const runBackup = () =>
    backupNow(db, backupsDir, new Date()).catch((e) => app.log.error(e, 'Error en la copia de seguridad'));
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
    lock.release();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  if (e instanceof InstanceLockedError || e instanceof PortInUseError) console.error(e.message);
  else console.error(e);
  process.exit(1);
});
