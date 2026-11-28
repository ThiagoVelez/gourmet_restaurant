import { fileURLToPath } from 'node:url';

export function defaultDataDir(): string {
  return process.env.DATA_DIR ?? fileURLToPath(new URL('../../data', import.meta.url));
}
