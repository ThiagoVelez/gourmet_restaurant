export interface PrinterDriver {
  send(host: string, port: number, data: Buffer): Promise<void>;
}
