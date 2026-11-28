import { describe, it, expect, vi, afterEach } from 'vitest';
import { Hub } from '../src/realtime';

afterEach(() => vi.useRealTimers());

function fakeSocket() {
  const handlers: Record<string, () => void> = {};
  return {
    readyState: 1,
    send: vi.fn(),
    ping: vi.fn(),
    terminate: vi.fn(),
    on(ev: string, cb: () => void) {
      handlers[ev] = cb;
    },
    pong() {
      handlers.pong?.();
    },
  };
}

describe('Hub heartbeat', () => {
  it('pings every 25 s and terminates sockets with no pong within 10 s', async () => {
    vi.useFakeTimers();
    const hub = new Hub();
    const alive = fakeSocket();
    const dead = fakeSocket();
    hub.add(alive);
    hub.add(dead);
    hub.startHeartbeat();
    vi.advanceTimersByTime(24_999);
    expect(alive.ping).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(alive.ping).toHaveBeenCalledTimes(1);
    expect(dead.ping).toHaveBeenCalledTimes(1);
    alive.pong();
    vi.advanceTimersByTime(9_999);
    expect(dead.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(dead.terminate).toHaveBeenCalledTimes(1);
    expect(alive.terminate).not.toHaveBeenCalled();
    hub.broadcast('tables');
    expect(alive.send).toHaveBeenCalledTimes(1);
    expect(dead.send).not.toHaveBeenCalled();
    // The live socket keeps being pinged; answering keeps it alive.
    vi.advanceTimersByTime(15_000);
    expect(alive.ping).toHaveBeenCalledTimes(2);
    alive.pong();
    vi.advanceTimersByTime(10_000);
    expect(alive.terminate).not.toHaveBeenCalled();
    hub.stopHeartbeat();
    vi.advanceTimersByTime(100_000);
    expect(alive.ping).toHaveBeenCalledTimes(2);
  });
});
