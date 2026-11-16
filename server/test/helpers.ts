import { buildApp } from '../src/app';
import { openDb } from '../src/db/db';

// Placeholder until Task 7 introduces FakeDriver.
export interface PlaceholderDriver {
  sent: unknown[];
}

// `as(role)` is added in Task 3 (needs users/login).
export async function makeTestApp(opts: { now?: Date } = {}) {
  let current = opts.now ?? new Date('2026-01-01T12:00:00-05:00');
  const clock = {
    set(d: Date) {
      current = d;
    },
  };
  const db = openDb(':memory:');
  const driver: PlaceholderDriver = { sent: [] };
  const app = await buildApp({
    db,
    now: () => current,
    printerDriver: driver,
    photosDir: '',
  });
  return { app, db, clock, driver };
}
