import net from 'node:net';
import type { PrinterDriver } from './driver';

export class TcpDriver implements PrinterDriver {
  constructor(private timeoutMs = 3000) {}

  send(host: string, port: number, data: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error('timeout')), this.timeoutMs);
      socket.on('error', (e) => finish(e));
      socket.on('timeout', () => finish(new Error('timeout')));
      socket.connect(port, host, () => {
        socket.end(data, () => finish());
      });
    });
  }
}
