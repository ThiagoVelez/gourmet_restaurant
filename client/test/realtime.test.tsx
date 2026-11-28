import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWS {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWS[] = [];
  readyState = FakeWS.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string) {
    FakeWS.instances.push(this);
  }
  open() {
    this.readyState = FakeWS.OPEN;
    this.onopen?.();
  }
  close() {
    if (this.readyState === FakeWS.CLOSED) return;
    this.readyState = FakeWS.CLOSED;
    this.onclose?.();
  }
}

const setVisibility = (v: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  FakeWS.instances = [];
  vi.resetModules();
  vi.stubGlobal('WebSocket', FakeWS);
});
afterEach(() => {
  // Modules from earlier tests keep their window listeners: leave their sockets OPEN so they stay idle.
  for (const ws of FakeWS.instances) if (ws.readyState !== FakeWS.OPEN) ws.open();
  vi.useRealTimers();
});

describe('realtime wake-up', () => {
  it('becoming visible with a dead socket reconnects at once and makes everyone refetch', async () => {
    vi.useFakeTimers();
    const rt = await import('../src/realtime');
    const cb = vi.fn();
    rt.subscribeRealtime(['tables'], cb);
    expect(FakeWS.instances).toHaveLength(1);
    FakeWS.instances[0].open();
    FakeWS.instances[0].close(); // phone slept: socket dropped, reconnect scheduled with backoff
    setVisibility('hidden');
    expect(cb).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(FakeWS.instances).toHaveLength(2); // no wait for the backoff timer
    expect(cb).toHaveBeenCalled();
    // The pending backoff timer must not open a third socket.
    vi.advanceTimersByTime(10_000);
    expect(FakeWS.instances).toHaveLength(2);
  });

  it('"online" refetches; an OPEN socket is kept', async () => {
    const rt = await import('../src/realtime');
    const cb = vi.fn();
    rt.subscribeRealtime(['tables'], cb);
    FakeWS.instances[0].open();
    window.dispatchEvent(new Event('online'));
    expect(cb).toHaveBeenCalledTimes(1);
    expect(FakeWS.instances).toHaveLength(1);
  });

  it('a stuck CONNECTING socket is replaced on wake', async () => {
    const rt = await import('../src/realtime');
    rt.subscribeRealtime(['tables'], () => {});
    const stuck = FakeWS.instances[0];
    window.dispatchEvent(new Event('online'));
    expect(FakeWS.instances).toHaveLength(2);
    expect(stuck.readyState).toBe(FakeWS.CLOSED);
    // Late events from the replaced socket are ignored (no extra reconnect).
    stuck.onclose?.();
    FakeWS.instances[1].open();
    expect(FakeWS.instances).toHaveLength(2);
  });
});

describe('session shift recovery', () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  it('refetches the shift on wake even without a shift event', async () => {
    localStorage.setItem('token', 't');
    localStorage.setItem('user', JSON.stringify({ id: 3, name: 'Ana', role: 'mesero' }));
    let shift: unknown = null;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/me') return json({ id: 3, name: 'Ana', role: 'mesero' });
      if (url === '/api/shift') return json({ shift });
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    const session = await import('../src/state/session');
    session.startSession();
    await vi.waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => u === '/api/shift')).toHaveLength(1));
    shift = { id: 7, openedBy: 1, openedAt: '2026-11-16T12:00:00.000Z', closedAt: null, closedBy: null, cashBase: 0 };
    setVisibility('visible');
    await vi.waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => u === '/api/shift')).toHaveLength(2));
  });

  it('WaitingShift polls the shift while it is shown', async () => {
    vi.useFakeTimers();
    localStorage.setItem('token', 't');
    localStorage.setItem('user', JSON.stringify({ id: 3, name: 'Ana', role: 'mesero' }));
    const fetchMock = vi.fn(async (url: string) => (url === '/api/shift' ? json({ shift: null }) : json({})));
    vi.stubGlobal('fetch', fetchMock);
    const { render } = await import('@testing-library/react');
    const { WaitingShift } = await import('../src/screens/WaitingShift');
    render(<WaitingShift />);
    const shiftCalls = () => fetchMock.mock.calls.filter(([u]) => u === '/api/shift').length;
    const before = shiftCalls();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(shiftCalls()).toBeGreaterThan(before);
  });
});
