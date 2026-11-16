import type { RealtimeEvent } from '@resto/shared';

export interface HubSocket {
  readyState: number;
  send(data: string): void;
}

const OPEN = 1;

export class Hub {
  private sockets = new Set<HubSocket>();

  add(socket: HubSocket): void {
    this.sockets.add(socket);
  }

  remove(socket: HubSocket): void {
    this.sockets.delete(socket);
  }

  broadcast(type: RealtimeEvent): void {
    const msg = JSON.stringify({ type });
    for (const s of this.sockets) {
      if (s.readyState === OPEN) s.send(msg);
    }
  }
}
