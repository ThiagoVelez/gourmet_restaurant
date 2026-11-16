import type { SendRequest } from '@resto/shared';
import { api, ApiError } from './api';
import { onReconnect } from './realtime';

export const OUTBOX_KEY = 'outbox';
export const FLUSH_INTERVAL_MS = 3000;

interface Entry {
  req: SendRequest;
  queuedAt: number;
}

export interface OutboxOptions {
  storage: Storage;
  send: (req: SendRequest) => Promise<unknown>;
  onRejected: (req: SendRequest, err: ApiError) => void;
  now: () => number;
}

export interface Outbox {
  enqueue(req: SendRequest): void;
  pending(): SendRequest[];
  flush(): Promise<void>;
  subscribe(cb: () => void): () => void;
  /** Starts the periodic flush; returns a stop function. */
  start(intervalMs?: number): () => void;
}

export function createOutbox({ storage, send, onRejected, now }: OutboxOptions): Outbox {
  const listeners = new Set<() => void>();
  let inFlight: Promise<void> | null = null;

  const read = (): Entry[] => {
    try {
      const raw = storage.getItem(OUTBOX_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? (parsed as Entry[]) : [];
    } catch {
      return [];
    }
  };
  const write = (entries: Entry[]): void => {
    try {
      storage.setItem(OUTBOX_KEY, JSON.stringify(entries));
    } catch {
      /* storage full or blocked: nothing better to do */
    }
    for (const l of [...listeners]) l();
  };
  const removeFirst = (requestId: string): void => {
    const entries = read();
    const i = entries.findIndex((e) => e.req.requestId === requestId);
    if (i >= 0) entries.splice(i, 1);
    write(entries);
  };

  async function run(): Promise<void> {
    for (;;) {
      const head = read()[0];
      if (!head) return;
      try {
        await send(head.req);
      } catch (err) {
        if (err instanceof ApiError) {
          removeFirst(head.req.requestId);
          onRejected(head.req, err);
          continue;
        }
        return; // NetworkError (or unknown): keep it and retry later.
      }
      removeFirst(head.req.requestId);
    }
  }

  const outbox: Outbox = {
    enqueue(req) {
      write([...read(), { req, queuedAt: now() }]);
      void outbox.flush();
    },
    pending: () => read().map((e) => e.req),
    flush() {
      if (!inFlight) inFlight = run().finally(() => (inFlight = null));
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
    for (const l of [...rejectedListeners]) l(req, err);
  },
  now: () => Date.now(),
});
