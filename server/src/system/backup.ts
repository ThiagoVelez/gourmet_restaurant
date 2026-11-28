import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db/db';
import { toLocalWallClock } from '../reservations/time';

export const BACKUPS_TO_KEEP = 30;
const BACKUP_RE = /^backup-\d{4}-\d{2}-\d{2}\.sqlite$/;

/** Copies the live DB to `<dir>/backup-YYYY-MM-DD.sqlite` (Colombia date) and prunes to the newest 30. */
export async function backupNow(db: Db, dir: string, now: Date): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `backup-${toLocalWallClock(now).slice(0, 10)}.sqlite`);
  await db.backup(file);
  const old = readdirSync(dir)
    .filter((f) => BACKUP_RE.test(f))
    .sort()
    .slice(0, -BACKUPS_TO_KEEP);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return file;
}
