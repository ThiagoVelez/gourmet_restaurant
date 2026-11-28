import type { PrinterDriver } from './driver';

export class FakeDriver implements PrinterDriver {
  sent: { host: string; port: number; data: Buffer }[] = [];
  private failing = new Set<string>();

  failFor(host: string): void {
    this.failing.add(host);
  }
  recover(host: string): void {
    this.failing.delete(host);
  }
  async send(host: string, port: number, data: Buffer): Promise<void> {
    if (this.failing.has(host)) throw new Error(`sin conexion: ${host}`);
    this.sent.push({ host, port, data });
  }
}
