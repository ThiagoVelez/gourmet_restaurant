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
let current: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function wsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

function setStatus(next: ConnectionStatus): void {
  if (next === status) return;
  status = next;
  for (const l of statusListeners) l();
}

function refetchAll(): void {
  for (const s of [...subscribers]) s.cb();
  for (const l of [...reconnectListeners]) l();
}

function connect(): void {
  reconnectTimer = null;
  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl());
  } catch {
    current = null;
    hadFailure = true;
    scheduleReconnect();
    return;
  }
  current = ws;
  let closed = false;
  ws.onopen = () => {
    if (ws !== current) return;
    backoff = MIN_BACKOFF_MS;
    setStatus('online');
    if (hadFailure) {
      // We may have missed events while disconnected: everyone refetches.
      refetchAll();
    }
  };
  ws.onmessage = (e: MessageEvent) => {
    if (ws !== current) return;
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
    if (closed || ws !== current) return;
    closed = true;
    current = null;
    hadFailure = true;
    setStatus('offline');
    scheduleReconnect();
  };
}

function scheduleReconnect(): void {
  const delay = backoff;
  backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
  reconnectTimer = setTimeout(connect, delay);
}

/**
 * The phone woke up (tab visible again) or got its network back: events may have been missed, so everyone
 * refetches, and a socket that is not OPEN is replaced right away instead of waiting for the backoff.
 */
function wake(): void {
  refetchAll();
  if (current && current.readyState === WebSocket.OPEN) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  const old = current;
  current = null;
  if (old) {
    try {
      old.close();
    } catch {
      /* already closing */
    }
  }
  hadFailure = true;
  backoff = MIN_BACKOFF_MS;
  connect();
}

/** Opens the single shared socket the first time anyone needs it; it then stays open (reconnecting) forever. */
function ensureStarted(): void {
  if (started || typeof WebSocket === 'undefined') return;
  started = true;
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') wake();
    });
  }
  if (typeof window !== 'undefined') window.addEventListener('online', wake);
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
