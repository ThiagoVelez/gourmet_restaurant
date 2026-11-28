import { appendFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { toLocalWallClock } from '../reservations/time';

export const LOGS_TO_KEEP = 30;
const LOG_RE = /^servidor-\d{4}-\d{2}-\d{2}\.log$/;

export interface LogStream {
  write(msg: string): void;
  close(): void;
}

/**
 * Log sink for Fastify: appends each line to `<dir>/servidor-YYYY-MM-DD.log` (Colombia date, new file each day,
 * newest 30 kept) and echoes it to the console.
 */
export function createLogStream(
  dir: string,
  opts: { now?: () => Date; echo?: (msg: string) => void } = {},
): LogStream {
  const now = opts.now ?? (() => new Date());
  const echo = opts.echo ?? ((msg: string) => process.stdout.write(msg));
  mkdirSync(dir, { recursive: true });
  let currentDay = '';
  const prune = () => {
    const old = readdirSync(dir)
      .filter((f) => LOG_RE.test(f))
      .sort()
      .slice(0, -LOGS_TO_KEEP);
    for (const f of old) rmSync(join(dir, f), { force: true });
  };
  return {
    write(msg: string) {
      echo(msg);
      const day = toLocalWallClock(now()).slice(0, 10);
      const file = join(dir, `servidor-${day}.log`);
      try {
        appendFileSync(file, msg);
        if (day !== currentDay) {
          currentDay = day;
          prune();
        }
      } catch {
        // Logging must never take the server down.
      }
    },
    close() {
      currentDay = '';
    },
  };
}
