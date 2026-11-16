import type { RealtimeEvent } from '@resto/shared';

export interface HubSocket {
  readyState: number;
  send(data: string): void;
  ping?(): void;
  terminate?(): void;
  on?(event: 'pong', cb: () => void): unknown;
}

const OPEN = 1;
export const HEARTBEAT_INTERVAL_MS = 25_000;
export const HEARTBEAT_TIMEOUT_MS = 10_000;

export class Hub {
  /** socket → waiting for a pong to the last ping */
  private sockets = new Map<HubSocket, { awaitingPong: boolean }>();
  private heartbeat: NodeJS.Timeout | null = null;
  private timeouts = new Set<NodeJS.Timeout>();

  add(socket: HubSocket): void {
    const state = { awaitingPong: false };
    this.sockets.set(socket, state);
    socket.on?.('pong', () => {
      state.awaitingPong = false;
    });
  }

  remove(socket: HubSocket): void {
    this.sockets.delete(socket);
  }

  broadcast(type: RealtimeEvent): void {
    const msg = JSON.stringify({ type });
    for (const s of this.sockets.keys()) {
      if (s.readyState === OPEN) s.send(msg);
    }
  }

  /** Pings every socket periodically and drops the ones that stop answering (phones that slept, lost wifi...). */
  startHeartbeat(intervalMs = HEARTBEAT_INTERVAL_MS, timeoutMs = HEARTBEAT_TIMEOUT_MS): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      for (const [socket, state] of this.sockets) {
        if (!socket.ping) continue;
        state.awaitingPong = true;
        try {
          socket.ping();
        } catch {
          /* a broken socket is dropped by the timeout below */
        }
        const t = setTimeout(() => {
          this.timeouts.delete(t);
          if (!state.awaitingPong || !this.sockets.has(socket)) return;
          this.sockets.delete(socket);
          socket.terminate?.();
        }, timeoutMs);
        t.unref?.();
        this.timeouts.add(t);
      }
    }, intervalMs);
    this.heartbeat.unref?.();
  }

  stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    for (const t of this.timeouts) clearTimeout(t);
    this.timeouts.clear();
  }
}
