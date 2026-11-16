import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { RealtimeEvent } from '@resto/shared';

export type ConnectionStatus = 'online' | 'offline';

const MIN_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 5000;

interface Subscriber {
  types: ReadonlySet<RealtimeEvent>;
  cb: () => void;
}

const subscribers = new Set<Subscriber>();
const reconnectListeners = new Set<() => void>();
const statusListeners = new Set<() => void>();

let status: ConnectionStatus = 'offline';
let started = false;
let backoff = MIN_BACKOFF_MS;
let hadFailure = false;

function wsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

function setStatus(next: ConnectionStatus): void {
  if (next === status) return;
  status = next;
  for (const l of statusListeners) l();
}

function connect(): void {
  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl());
  } catch {
    hadFailure = true;
    scheduleReconnect();
    return;
  }
  let closed = false;
  ws.onopen = () => {
    backoff = MIN_BACKOFF_MS;
    setStatus('online');
    if (hadFailure) {
      // We may have missed events while disconnected: everyone refetches.
      for (const s of [...subscribers]) s.cb();
      for (const l of [...reconnectListeners]) l();
    }
  };
  ws.onmessage = (e: MessageEvent) => {
    let type: unknown;
    try {
      type = (JSON.parse(String(e.data)) as { type?: unknown }).type;
    } catch {
      return;
    }
    for (const s of [...subscribers]) if (s.types.has(type as RealtimeEvent)) s.cb();
  };
  ws.onerror = () => ws.close();
  ws.onclose = () => {
    if (closed) return;
    closed = true;
    hadFailure = true;
    setStatus('offline');
    scheduleReconnect();
  };
}

function scheduleReconnect(): void {
  const delay = backoff;
  backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
  setTimeout(connect, delay);
}

/** Opens the single shared socket the first time anyone needs it; it then stays open (reconnecting) forever. */
function ensureStarted(): void {
  if (started || typeof WebSocket === 'undefined') return;
  started = true;
  connect();
}

export function subscribeRealtime(types: RealtimeEvent[], cb: () => void): () => void {
  const sub: Subscriber = { types: new Set(types), cb };
  subscribers.add(sub);
  ensureStarted();
  return () => void subscribers.delete(sub);
}

export function onReconnect(cb: () => void): () => void {
  reconnectListeners.add(cb);
  ensureStarted();
  return () => void reconnectListeners.delete(cb);
}

export function getConnectionStatus(): ConnectionStatus {
  return status;
}

function subscribeStatus(cb: () => void): () => void {
  statusListeners.add(cb);
  ensureStarted();
  return () => void statusListeners.delete(cb);
}

/** Calls onEvent when any of `types` is broadcast, and after every reconnect (to refetch). */
export function useRealtime(types: RealtimeEvent[], onEvent: () => void): void {
  const ref = useRef(onEvent);
  ref.current = onEvent;
  const key = [...types].sort().join(',');
  useEffect(() => {
    const list = key ? (key.split(',') as RealtimeEvent[]) : [];
    return subscribeRealtime(list, () => ref.current());
  }, [key]);
}

export function useConnection(): ConnectionStatus {
  return useSyncExternalStore(subscribeStatus, getConnectionStatus);
}
