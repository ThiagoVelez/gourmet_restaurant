import type { SendRequest } from '@resto/shared';
import { api, ApiError, getToken } from './api';
import { onReconnect } from './realtime';

export const OUTBOX_KEY = 'outbox';
/** Unreadable outbox contents are moved here (appended) instead of being overwritten. */
export const OUTBOX_CORRUPT_KEY = 'outbox.corrupt';
export const FLUSH_INTERVAL_MS = 3000;

/** The order could not be saved on this device; the caller must tell the waiter. */
export class OutboxStorageError extends Error {
  constructor() {
    super('No se pudo guardar el pedido en este dispositivo');
    this.name = 'OutboxStorageError';
  }
}

interface Entry {
  req: SendRequest;
  queuedAt: number;
}

export interface OutboxOptions {
  storage: Storage;
  send: (req: SendRequest) => Promise<unknown>;
  onRejected: (req: SendRequest, err: ApiError) => void;
  now: () => number;
  /** When false, flushing is skipped (e.g. no session token). Defaults to always true. */
  canSend?: () => boolean;
}

export interface Outbox {
  /** Persists the order and starts a flush. Throws OutboxStorageError if it could not be saved. */
  enqueue(req: SendRequest): void;
  pending(): SendRequest[];
  flush(): Promise<void>;
  subscribe(cb: () => void): () => void;
  /** Starts the periodic flush; returns a stop function. */
  start(intervalMs?: number): () => void;
}

export function createOutbox({ storage, send, onRejected, now, canSend = () => true }: OutboxOptions): Outbox {
  const listeners = new Set<() => void>();
  let inFlight: Promise<void> | null = null;

  /** Moves an unreadable stored value aside so no later write destroys it. */
  const quarantine = (raw: string): void => {
    const prev = storage.getItem(OUTBOX_CORRUPT_KEY);
    storage.setItem(OUTBOX_CORRUPT_KEY, prev ? `${prev}\n${raw}` : raw);
    storage.setItem(OUTBOX_KEY, '[]');
  };

  const read = (): Entry[] => {
    let raw: string | null;
    try {
      raw = storage.getItem(OUTBOX_KEY);
    } catch {
      throw new OutboxStorageError();
    }
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    if (Array.isArray(parsed)) return parsed as Entry[];
    try {
      quarantine(raw);
    } catch {
      throw new OutboxStorageError(); // could not set it aside: never overwrite it
    }
    return [];
  };
  const write = (entries: Entry[]): void => {
    try {
      storage.setItem(OUTBOX_KEY, JSON.stringify(entries));
    } catch {
      throw new OutboxStorageError();
    }
    for (const l of [...listeners]) {
      try {
        l();
      } catch {
        /* a broken listener must not break the queue */
      }
    }
  };
  const remove = (requestId: string): void => {
    const entries = read();
    const i = entries.findIndex((e) => e.req.requestId === requestId);
    if (i >= 0) entries.splice(i, 1);
    write(entries);
  };

  async function run(): Promise<void> {
    for (;;) {
      if (!canSend()) return;
      const head = read()[0];
      if (!head) return;
      try {
        await send(head.req);
      } catch (err) {
        // 401: session expired or revoked. Keep the order and retry after re-login.
        if (err instanceof ApiError && err.status !== 401) {
          remove(head.req.requestId);
          try {
            onRejected(head.req, err);
          } catch {
            /* a throwing listener must not stop the queue */
          }
          continue;
        }
        return; // NetworkError, 401 or unknown: keep it untouched and retry later.
      }
      // If this write fails the item stays and is resent with the same requestId (server replays).
      remove(head.req.requestId);
    }
  }

  const pending = (): SendRequest[] => {
    try {
      return read().map((e) => e.req);
    } catch {
      return [];
    }
  };

  const outbox: Outbox = {
    enqueue(req) {
      write([...read(), { req, queuedAt: now() }]);
      void outbox.flush();
    },
    pending,
    flush() {
      if (!inFlight) inFlight = run().catch(() => {}).finally(() => (inFlight = null));
      return inFlight;
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    start(intervalMs = FLUSH_INTERVAL_MS) {
      const timer = setInterval(() => void outbox.flush(), intervalMs);
      const off = onReconnect(() => void outbox.flush());
      void outbox.flush();
      return () => {
        clearInterval(timer);
        off();
      };
    },
  };
  return outbox;
}

type RejectedListener = (req: SendRequest, err: ApiError) => void;
const rejectedListeners = new Set<RejectedListener>();

/** UI hook-in point for orders the server refused (e.g. TURNO_CERRADO). */
export function onOutboxRejected(cb: RejectedListener): () => void {
  rejectedListeners.add(cb);
  return () => void rejectedListeners.delete(cb);
}

export const outbox = createOutbox({
  storage: localStorage,
  send: (req) => api('POST', '/api/orders/send', req),
  onRejected: (req, err) => {
    for (const l of [...rejectedListeners]) {
      try {
        l(req, err);
      } catch {
        /* ignore broken listeners */
      }
    }
  },
  now: () => Date.now(),
  canSend: () => getToken() !== null,
});
