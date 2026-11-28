import { useCallback, useEffect, useState } from 'react';
import type { Printer, PrinterTarget } from '@resto/shared';
import { api } from '../../api';
import { useRealtime } from '../../realtime';
import type { PrinterStatus } from '../../components/Header';
import { AdminTopbar } from './AdminHome';
import { adminError, TARGET_LABELS } from './common';

type State = PrinterStatus[PrinterTarget];

const STATUS_LABELS: Record<State, string> = {
  ok: 'Conectada',
  sin_conexion: 'Sin conexión',
  sin_configurar: 'Sin configurar',
};

const TARGETS: PrinterTarget[] = ['cocina', 'bar'];

export function PrintersAdmin() {
  const [printers, setPrinters] = useState<Printer[] | null>(null);
  const [status, setStatus] = useState<PrinterStatus | null>(null);
  const [error, setError] = useState('');

  const loadStatus = useCallback(() => {
    api<PrinterStatus>('GET', '/api/printers/status').then(setStatus, () => {});
  }, []);
  const load = useCallback(() => {
    api<Printer[]>('GET', '/api/printers').then(setPrinters, (e) => setError(adminError(e)));
    loadStatus();
  }, [loadStatus]);
  useEffect(load, [load]);
  useRealtime(['printers'], loadStatus);

  return (
    <div className="screen admin-printers">
      <AdminTopbar title="Impresoras" />
      {error && <div className="error" role="alert">{error}</div>}
      {printers &&
        TARGETS.map((t) => (
          <PrinterCard
            key={t}
            target={t}
            printer={printers.find((p) => p.target === t) ?? null}
            status={status?.[t] ?? null}
            onChanged={load}
          />
        ))}
    </div>
  );
}

function PrinterCard({
  target,
  printer,
  status,
  onChanged,
}: {
  target: PrinterTarget;
  printer: Printer | null;
  status: State | null;
  onChanged: () => void;
}) {
  const label = TARGET_LABELS[target];
  const [host, setHost] = useState(printer?.host ?? '');
  const [port, setPort] = useState(String(printer?.port ?? 9100));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setError('');
    setInfo('');
    try {
      setInfo(await fn());
      onChanged();
    } catch (e) {
      setError(adminError(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const p = Number(port);
      await api('PUT', '/api/printers', {
        target,
        name: printer?.name ?? label,
        host: host.trim(),
        port: /^\d+$/.test(port.trim()) ? p : -1,
      });
      return 'Impresora guardada';
    });

  const test = () =>
    run(async () => {
      const r = await api<{ ok: boolean; status: State }>('POST', `/api/printers/${target}/test`);
      return r.status === 'ok' ? 'Prueba impresa' : `Prueba en cola: ${STATUS_LABELS[r.status].toLowerCase()}`;
    });

  return (
    <section className="admin-card" aria-label={label}>
      <div className="admin-card-head">
        <h2>{label}</h2>
        {status && <span className={`printer-status ${status}`}>{STATUS_LABELS[status]}</span>}
      </div>
      <label className="field">
        Dirección IP
        <input inputMode="decimal" placeholder="192.168.1.50" value={host} onChange={(e) => setHost(e.target.value)} />
      </label>
      <label className="field">
        Puerto
        <input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />
      </label>
      {error && <div className="error" role="alert">{error}</div>}
      {info && <div className="info">{info}</div>}
      <div className="order-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          Guardar
        </button>
        <button type="button" className="btn" disabled={busy || !printer} onClick={() => void test()}>
          Imprimir prueba
        </button>
      </div>
    </section>
  );
}
