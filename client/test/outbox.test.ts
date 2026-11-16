import { describe, expect, it, vi } from 'vitest';
import type { SendRequest } from '@resto/shared';
import { ApiError, NetworkError } from '../src/api';
import { createOutbox, OUTBOX_CORRUPT_KEY, OUTBOX_KEY, OutboxStorageError } from '../src/outbox';

const req = (n: number): SendRequest => ({
  requestId: `00000000-0000-4000-8000-00000000000${n}`,
  tableId: n,
  tableName: `Mesa ${n}`,
  lines: [{ productId: 1, qty: 1, note: '', modifierIds: [] }],
});

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

const setup = (
  send: (r: SendRequest) => Promise<unknown>,
  storage = memoryStorage(),
  canSend?: () => boolean,
) => {
  const onRejected = vi.fn();
  const outbox = createOutbox({ storage, send, onRejected, now: () => 1000, canSend });
  return { outbox, onRejected, storage };
};

describe('outbox', () => {
  it('keeps the item with the same requestId after a NetworkError and sends it on the next flush', async () => {
    const send = vi
      .fn<(r: SendRequest) => Promise<unknown>>()
      .mockRejectedValueOnce(new NetworkError())
      .mockResolvedValueOnce({ ok: true });
    const { outbox, onRejected } = setup(send);
    outbox.enqueue(req(1));
    await outbox.flush();
    expect(outbox.pending()).toEqual([req(1)]);
    await outbox.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].requestId).toBe(req(1).requestId);
    expect(send.mock.calls[1][0].requestId).toBe(req(1).requestId);
    expect(outbox.pending()).toEqual([]);
    expect(onRejected).not.toHaveBeenCalled();
  });

  it('sends FIFO and stops at the first NetworkError', async () => {
    const send = vi
      .fn<(r: SendRequest) => Promise<unknown>>()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new NetworkError());
    const { outbox } = setup(send);
    outbox.enqueue(req(1));
    outbox.enqueue(req(2));
    outbox.enqueue(req(3));
    await outbox.flush();
    expect(send.mock.calls.map((c) => c[0].tableId)).toEqual([1, 2]);
    expect(outbox.pending().map((r) => r.tableId)).toEqual([2, 3]);
  });

  it('removes the item on ApiError, reports it via onRejected and continues', async () => {
    const err = new ApiError(409, 'TURNO_CERRADO', {});
    const send = vi.fn<(r: SendRequest) => Promise<unknown>>().mockRejectedValueOnce(err).mockResolvedValueOnce({});
    const { outbox, onRejected } = setup(send);
    outbox.enqueue(req(1));
    outbox.enqueue(req(2));
    await outbox.flush();
    expect(onRejected).toHaveBeenCalledWith(req(1), err);
    expect(outbox.pending()).toEqual([]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not run two flushes at the same time', async () => {
    let resolve!: () => void;
    const send = vi.fn(() => new Promise<unknown>((r) => (resolve = () => r({}))));
    const { outbox } = setup(send);
    outbox.enqueue(req(1));
    const a = outbox.flush();
    const b = outbox.flush();
    resolve();
    await Promise.all([a, b]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(outbox.pending()).toEqual([]);
  });

  it('notifies subscribers of the pending count', async () => {
    const send = vi.fn<(r: SendRequest) => Promise<unknown>>().mockRejectedValue(new NetworkError());
    const { outbox } = setup(send);
    const counts: number[] = [];
    outbox.subscribe(() => counts.push(outbox.pending().length));
    outbox.enqueue(req(1));
    await outbox.flush();
    expect(counts[0]).toBe(1);
  });

  it('items survive a reload with the same storage', async () => {
    const storage = memoryStorage();
    const send = vi.fn<(r: SendRequest) => Promise<unknown>>().mockRejectedValue(new NetworkError());
    setup(send, storage).outbox.enqueue(req(1));
    const reloaded = setup(send, storage).outbox;
    expect(reloaded.pending()).toEqual([req(1)]);
  });

  it('the default outbox survives re-importing the module with the same localStorage', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    vi.resetModules();
    const first = await import('../src/outbox');
    first.outbox.enqueue(req(4));
    await first.outbox.flush();
    vi.resetModules();
    const second = await import('../src/outbox');
    expect(second.outbox.pending()).toEqual([req(4)]);
    expect(second.outbox).not.toBe(first.outbox);
  });

  it('does not send anything while there is no session', async () => {
    const send = vi.fn<(r: SendRequest) => Promise<unknown>>().mockResolvedValue({});
    const { outbox } = setup(send, memoryStorage(), () => false);
    outbox.enqueue(req(1));
    outbox.enqueue(req(2));
    await outbox.flush();
    expect(send).not.toHaveBeenCalled();
    expect(outbox.pending()).toEqual([req(1), req(2)]);
  });

  it('a 401 stops the flush without removing anything; the next flush drains the queue', async () => {
    const send = vi
      .fn<(r: SendRequest) => Promise<unknown>>()
      .mockRejectedValueOnce(new ApiError(401, 'NO_AUTENTICADO'))
      .mockResolvedValue({});
    let allowed = false;
    const { outbox, onRejected } = setup(send, memoryStorage(), () => allowed);
    outbox.enqueue(req(1));
    outbox.enqueue(req(2));
    await outbox.flush(); // no session yet: nothing sent
    allowed = true;
    await outbox.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(outbox.pending()).toEqual([req(1), req(2)]);
    expect(onRejected).not.toHaveBeenCalled();
    await outbox.flush();
    expect(send.mock.calls.map((c) => c[0].requestId)).toEqual([req(1), req(1), req(2)].map((r) => r.requestId));
    expect(outbox.pending()).toEqual([]);
  });

  it('enqueue throws OutboxStorageError when the order cannot be persisted', () => {
    const storage = memoryStorage();
    storage.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    const send = vi.fn<(r: SendRequest) => Promise<unknown>>().mockResolvedValue({});
    const { outbox } = setup(send, storage);
    expect(() => outbox.enqueue(req(1))).toThrow(OutboxStorageError);
    expect(send).not.toHaveBeenCalled();
  });

  it('moves an unreadable stored value aside (appending) instead of destroying it', async () => {
    const storage = memoryStorage();
    storage.setItem(OUTBOX_CORRUPT_KEY, 'older');
    storage.setItem(OUTBOX_KEY, '{not json');
    const send = vi.fn<(r: SendRequest) => Promise<unknown>>().mockRejectedValue(new NetworkError());
    const { outbox } = setup(send, storage);
    expect(outbox.pending()).toEqual([]);
    outbox.enqueue(req(1));
    await outbox.flush();
    expect(storage.getItem(OUTBOX_CORRUPT_KEY)).toBe('older\n{not json');
    expect(outbox.pending()).toEqual([req(1)]);
  });

  it('a throwing onRejected does not break the queue', async () => {
    const send = vi
      .fn<(r: SendRequest) => Promise<unknown>>()
      .mockRejectedValueOnce(new ApiError(409, 'TURNO_CERRADO'))
      .mockResolvedValue({});
    const outbox = createOutbox({
      storage: memoryStorage(),
      send,
      onRejected: () => {
        throw new Error('boom');
      },
      now: () => 0,
    });
    outbox.enqueue(req(1));
    outbox.enqueue(req(2));
    await outbox.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(outbox.pending()).toEqual([]);
  });
});
