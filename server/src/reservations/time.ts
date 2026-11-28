const COLOMBIA_OFFSET_MS = -5 * 60 * 60 * 1000;

/** Local wall-clock (Colombia, UTC-5, no DST) as `YYYY-MM-DDTHH:mm`. */
export function toLocalWallClock(now: Date): string {
  return new Date(now.getTime() + COLOMBIA_OFFSET_MS).toISOString().slice(0, 16);
}

/** Wall-clock string -> minutes on a timezone-free axis (only differences are meaningful). */
export function wallClockMinutes(s: string): number {
  return Date.parse(`${s}:00Z`) / 60000;
}
