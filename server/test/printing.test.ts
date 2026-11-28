import { describe, it, expect, afterEach, vi } from 'vitest';
import net from 'node:net';
import { formatCOP } from '@resto/shared';
import { makeTestApp } from './helpers';
import { decode } from '../src/printing/escpos';
import {
  renderComanda,
  renderPrebill,
  renderReceipt,
  renderShiftSummary,
  type BillInput,
} from '../src/printing/tickets';
import { enqueuePrint, createPrintWorker } from '../src/printing/queue';
import { TcpDriver } from '../src/printing/tcpDriver';
import { hashSecret } from '../src/users/service';

const at = new Date('2026-01-01T19:05:00');

describe('renderComanda', () => {
  const buf = renderComanda({
    kind: 'pedido',
    table: 'MESA 5',
    account: null,
    waiter: 'Ana',
    at,
    items: [
      { qty: 2, name: 'Churrasco', note: 'sin cebolla', modifiers: ['queso'] },
      { qty: 1, name: 'Piña colada', note: '', modifiers: [] },
    ],
  });
  const txt = decode(buf);
  it('contains key lines', () => {
    expect(txt).toContain('PEDIDO');
    expect(txt).toContain('MESA 5');
    expect(txt).not.toContain('MESA MESA');
    expect(txt).toContain('Ana');
    expect(txt).toContain('19:05');
    expect(txt).toContain('2 x Churrasco');
    expect(txt).toContain('  + queso');
    expect(txt).toContain('  >> sin cebolla');
    expect(txt).toContain('Piña colada');
  });
  it('selects PC858 at start and ends with cut', () => {
    expect([...buf.subarray(0, 5)]).toEqual([0x1b, 0x40, 0x1b, 0x74, 19]);
    expect([...buf.subarray(buf.length - 4)]).toEqual([0x1d, 0x56, 66, 0]);
  });
  it('copy flag prints COPIA', () => {
    const base = { kind: 'pedido' as const, table: '5', account: null, waiter: 'Ana', at, items: [] };
    expect(decode(renderComanda({ ...base, copy: true }))).toContain('COPIA');
    expect(decode(renderComanda(base))).not.toContain('COPIA');
  });
  it('anulacion header', () => {
    const a = decode(renderComanda({ kind: 'anulacion', table: '5', account: null, waiter: 'Ana', at, items: [] }));
    expect(a).toContain('*** ANULACION ***');
  });
});

describe('bill tickets', () => {
  const bill: BillInput = {
    tableName: '3',
    accountName: 'Juan',
    waiter: 'Ana',
    at,
    lines: [{ qty: 2, name: 'Churrasco', modifiers: ['queso'], lineTotal: 90000 }],
    totals: { total: 90000, base: 83333, tax: 6667 },
    suggestedTip: 8333,
    tip: 9000,
    payments: [{ method: 'efectivo', amount: 99000 }],
  };
  it('prebill', () => {
    const t = decode(renderPrebill(bill));
    for (const n of [90000, 83333, 6667, 8333, 98333]) expect(t).toContain(formatCOP(n));
    expect(t).toContain('PRECUENTA');
  });
  it('receipt with copy header', () => {
    const t = decode(renderReceipt({ ...bill, copy: true }));
    for (const n of [90000, 83333, 6667, 9000, 99000]) expect(t).toContain(formatCOP(n));
    expect(t).toContain('COPIA');
    expect(decode(renderReceipt(bill))).not.toContain('COPIA');
  });
  it('shift summary', () => {
    const t = decode(
      renderShiftSummary({
        openedAt: at,
        closedAt: at,
        openedBy: 'Dueño',
        totalSales: 500000,
        totalTips: 50000,
        byMethod: [{ method: 'tarjeta', amount: 550000 }],
        byWaiter: [{ waiter: 'Ana', sales: 500000, tips: 50000 }],
      }),
    );
    for (const n of [500000, 50000, 550000]) expect(t).toContain(formatCOP(n));
    expect(t).not.toContain('Cortesías');
  });
  it('shift summary lists cortesías when there are any', () => {
    const base = {
      openedAt: at, closedAt: at, openedBy: 'Dueño', totalSales: 0, totalTips: 0, byMethod: [], byWaiter: [],
    };
    expect(decode(renderShiftSummary({ ...base, courtesy: { accounts: 2, total: 30000 } }))).toContain(
      'Cortesías: 2 · $ 30.000',
    );
    expect(decode(renderShiftSummary({ ...base, courtesy: { accounts: 0, total: 0 } }))).not.toContain('Cortesías');
  });
});

describe('print queue', () => {
  async function setup() {
    const ctx = await makeTestApp();
    ctx.db.prepare("INSERT INTO printers (name, target, host, port) VALUES ('Cocina','cocina','10.0.0.1',9100)").run();
    return ctx;
  }
  const job = (db: any, id: number) => db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id);

  it('retries after failure, prints once on recovery', async () => {
    const { app, db, driver } = await setup();
    driver.failFor('10.0.0.1');
    const id = enqueuePrint(db, 'cocina', Buffer.from('a'));
    await app.printWorker.tick();
    expect(job(db, id)).toMatchObject({ status: 'pendiente', attempts: 1 });
    expect(app.printWorker.printerStatus().cocina).toBe('sin_conexion');
    driver.recover('10.0.0.1');
    await app.printWorker.tick();
    await app.printWorker.tick();
    expect(driver.sent).toHaveLength(1);
    expect(job(db, id).status).toBe('impreso');
    expect(app.printWorker.printerStatus().cocina).toBe('ok');
  });

  it('prints in enqueue order, and keeps order during an outage', async () => {
    const { app, db, driver } = await setup();
    enqueuePrint(db, 'cocina', Buffer.from('1'));
    enqueuePrint(db, 'cocina', Buffer.from('2'));
    await app.printWorker.tick();
    expect(driver.sent.map((s) => s.data.toString())).toEqual(['1', '2']);
    driver.failFor('10.0.0.1');
    const a = enqueuePrint(db, 'cocina', Buffer.from('3'));
    const b = enqueuePrint(db, 'cocina', Buffer.from('4'));
    await app.printWorker.tick();
    expect(job(db, a).attempts).toBe(1);
    expect(job(db, b).attempts).toBe(0);
  });

  it('unconfigured target stays pending', async () => {
    const { app, db } = await setup();
    const id = enqueuePrint(db, 'bar', Buffer.from('x'));
    await app.printWorker.tick();
    expect(job(db, id).status).toBe('pendiente');
    expect(app.printWorker.printerStatus()).toEqual({ cocina: 'ok', bar: 'sin_configurar' });
  });
});

describe('print queue resilience', () => {
  it('never reprints when marking done fails after a successful send', async () => {
    const { app, db, driver } = await makeTestApp();
    db.prepare("INSERT INTO printers (name, target, host, port) VALUES ('Cocina','cocina','10.0.0.1',9100)").run();
    const id = enqueuePrint(db, 'cocina', Buffer.from('a'));
    db.exec(
      "CREATE TRIGGER block_done BEFORE UPDATE ON print_jobs WHEN NEW.status = 'impreso' BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    await app.printWorker.tick();
    expect(driver.sent).toHaveLength(1);
    expect(app.printWorker.printerStatus().cocina).toBe('ok');
    db.exec('DROP TRIGGER block_done');
    await app.printWorker.tick();
    expect(driver.sent).toHaveLength(1);
    expect((db.prepare('SELECT status FROM print_jobs WHERE id = ?').get(id) as any).status).toBe('impreso');
  });

  it('start() swallows tick failures without unhandled rejections', async () => {
    vi.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    const log = vi.fn();
    const db = { prepare: () => { throw new Error('db down'); } } as any;
    const w = createPrintWorker({ db, now: () => new Date(), printerDriver: { send: async () => {} } }, { broadcast() {} }, { intervalMs: 10, log });
    w.start();
    await vi.advanceTimersByTimeAsync(35);
    w.stop();
    vi.useRealTimers();
    await new Promise((r) => setImmediate(r));
    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
    expect(log).toHaveBeenCalled();
  });
});

describe('printer routes', () => {
  it('configure, status, test print', async () => {
    const { as, driver } = await makeTestApp();
    const owner = await as('dueno');
    const waiter = await as('mesero');
    expect((await waiter.put('/api/printers', {})).statusCode).toBe(403);
    expect((await owner.put('/api/printers', { target: 'x', name: 'a', host: 'h' })).statusCode).toBe(400);
    const put = await owner.put('/api/printers', { target: 'cocina', name: 'Cocina', host: '10.0.0.9', port: 9100 });
    expect(put.statusCode).toBe(200);
    expect((await owner.get('/api/printers')).json()).toHaveLength(1);
    expect((await waiter.get('/api/printers/status')).json()).toEqual({ cocina: 'ok', bar: 'sin_configurar' });
    const test = await owner.post('/api/printers/cocina/test');
    expect(test.json()).toEqual({ ok: true, status: 'ok' });
    expect(driver.sent).toHaveLength(1);
  });

  it('print-pin', async () => {
    const { as, driver, db } = await makeTestApp();
    const owner = await as('dueno');
    await owner.put('/api/printers', { target: 'bar', name: 'Bar', host: '10.0.0.2' });
    const w = db
      .prepare("INSERT INTO users (name, role, pin_hash) VALUES ('Luisa','mesero',?)")
      .run(await hashSecret('1234'));
    const id = Number(w.lastInsertRowid);
    expect((await owner.post(`/api/users/${id}/print-pin`, { pin: '12' })).json().error).toBe('PIN_INVALIDO');
    expect((await owner.post('/api/users/9999/print-pin', { pin: '1234' })).json().error).toBe('USUARIO_NO_ENCONTRADO');
    expect((await owner.post(`/api/users/${id}/print-pin`, { pin: '1234' })).statusCode).toBe(200);
    const txt = decode(driver.sent[0].data);
    expect(txt).toContain('Luisa');
    expect(txt).toContain('1234');
    expect(driver.sent[0].host).toBe('10.0.0.2');
  });
});

describe('TcpDriver', () => {
  let server: net.Server | undefined;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  it('delivers bytes to a TCP server', async () => {
    const received = new Promise<Buffer>((resolve) => {
      server = net.createServer((s) => {
        const chunks: Buffer[] = [];
        s.on('data', (c) => chunks.push(c));
        s.on('end', () => resolve(Buffer.concat(chunks)));
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const port = (server!.address() as net.AddressInfo).port;
    await new TcpDriver().send('127.0.0.1', port, Buffer.from('hola'));
    expect((await received).toString()).toBe('hola');
  });

  it('rejects on a closed port', async () => {
    const tmp = net.createServer();
    await new Promise<void>((r) => tmp.listen(0, '127.0.0.1', r));
    const port = (tmp.address() as net.AddressInfo).port;
    await new Promise<void>((r) => tmp.close(() => r()));
    await expect(new TcpDriver().send('127.0.0.1', port, Buffer.from('x'))).rejects.toThrow();
  });
});

describe('print queue atomic claims', () => {
  async function setup() {
    const ctx = await makeTestApp();
    ctx.db.prepare("INSERT INTO printers (name, target, host, port) VALUES ('Cocina','cocina','10.0.0.1',9100)").run();
    return ctx;
  }
  const status = (db: any, id: number) => (db.prepare('SELECT status FROM print_jobs WHERE id = ?').get(id) as any).status;

  it('two workers on the same DB print each job exactly once', async () => {
    const { app, db, driver } = await setup();
    const other = createPrintWorker({ db, now: () => new Date(), printerDriver: driver }, { broadcast() {} });
    const ids = [enqueuePrint(db, 'cocina', Buffer.from('1')), enqueuePrint(db, 'cocina', Buffer.from('2'))];
    await Promise.all([app.printWorker.tick(), other.tick()]);
    await Promise.all([app.printWorker.tick(), other.tick()]);
    expect(driver.sent.map((s) => s.data.toString()).sort()).toEqual(['1', '2']);
    for (const id of ids) expect(status(db, id)).toBe('impreso');
  });

  it('marks the job enviando while sending and skips jobs another worker claimed', async () => {
    const { app, db, driver } = await setup();
    const id = enqueuePrint(db, 'cocina', Buffer.from('a'));
    const seen: string[] = [];
    const orig = driver.send.bind(driver);
    driver.send = async (h, p, d) => {
      seen.push(status(db, id));
      return orig(h, p, d);
    };
    await app.printWorker.tick();
    expect(seen).toEqual(['enviando']);
    const claimed = enqueuePrint(db, 'cocina', Buffer.from('b'));
    db.prepare("UPDATE print_jobs SET status = 'enviando' WHERE id = ?").run(claimed);
    await app.printWorker.tick();
    expect(driver.sent).toHaveLength(1);
  });

  it('send failure puts the job back to pendiente with attempts+1', async () => {
    const { app, db, driver } = await setup();
    driver.failFor('10.0.0.1');
    const id = enqueuePrint(db, 'cocina', Buffer.from('a'));
    await app.printWorker.tick();
    expect(db.prepare('SELECT status, attempts FROM print_jobs WHERE id = ?').get(id)).toEqual({
      status: 'pendiente',
      attempts: 1,
    });
  });

  it('start() resets jobs left enviando by a crash', async () => {
    const { db, driver } = await setup();
    const id = enqueuePrint(db, 'cocina', Buffer.from('a'));
    db.prepare("UPDATE print_jobs SET status = 'enviando' WHERE id = ?").run(id);
    const w = createPrintWorker({ db, now: () => new Date(), printerDriver: driver }, { broadcast() {} }, { intervalMs: 60_000 });
    w.start();
    w.stop();
    expect(status(db, id)).toBe('pendiente');
    await w.tick();
    expect(status(db, id)).toBe('impreso');
  });
});
