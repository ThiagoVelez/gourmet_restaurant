import { useCallback, useEffect, useState } from 'react';
import { toDataURL } from 'qrcode';
import { formatCOP, type PaymentMethod, type Shift } from '@resto/shared';
import { api, ApiError } from '../../api';
import { useRealtime } from '../../realtime';
import { isAmount, METHOD_LABELS, parseAmount } from '../../money';
import { AdminTopbar } from './AdminHome';
import { adminError } from './common';

export interface ShiftSummary {
  total: number;
  tips: number;
  accounts: number;
  byWaiter: { waiterId: number; name: string; total: number; tips: number; accounts: number }[];
  byMethod: Record<PaymentMethod, number>;
  courtesy: { accounts: number; total: number };
  cashBase: number;
  expectedCash: number;
  pendingDomicilios: { name: string; total: number }[];
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('es-CO', { weekday: 'short', hour: '2-digit', minute: '2-digit' });

export function ShiftAdmin() {
  const [shift, setShift] = useState<Shift | null | undefined>(undefined);
  const [cashBase, setCashBase] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [summary, setSummary] = useState<ShiftSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api<{ shift: Shift | null }>('GET', '/api/shift').then((r) => setShift(r.shift), (e) => setError(adminError(e)));
  }, []);
  useEffect(load, [load]);
  useRealtime(['shift'], load);

  const open = async () => {
    setError('');
    if (cashBase.trim() && !isAmount(cashBase)) {
      setError('Base de caja inválida');
      return;
    }
    setBusy(true);
    try {
      await api('POST', '/api/shift/open', { cashBase: parseAmount(cashBase) });
      setSummary(null);
      setCashBase('');
      load();
    } catch (e) {
      setError(adminError(e));
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    setConfirming(false);
    setError('');
    setBusy(true);
    try {
      const r = await api<{ shift: Shift; summary: ShiftSummary }>('POST', '/api/shift/close');
      setSummary(r.summary);
      load();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'MESAS_ABIERTAS') {
        const tables = Array.isArray(e.details.tables) ? (e.details.tables as string[]) : [];
        setError(`Mesas abiertas: ${tables.join(', ')}`);
      } else setError(adminError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen admin-shift">
      <AdminTopbar title="Turno" />
      {error && <div className="error" role="alert">{error}</div>}
      {shift === undefined && <p className="muted">Cargando…</p>}

      {shift === null && (
        <section className="admin-card" aria-label="Abrir turno">
          <h2>No hay turno abierto</h2>
          <label className="field">
            Base de caja
            <input inputMode="numeric" placeholder="0" value={cashBase} onChange={(e) => setCashBase(e.target.value)} />
          </label>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void open()}>
            Abrir turno
          </button>
        </section>
      )}

      {shift && (
        <section className="admin-card" aria-label="Turno abierto">
          <h2>Turno abierto</h2>
          <p>
            Desde {when(shift.openedAt)} · base de caja {formatCOP(shift.cashBase)}
          </p>
          <button type="button" className="btn danger" disabled={busy} onClick={() => setConfirming(true)}>
            Cerrar turno
          </button>
        </section>
      )}

      {summary && <SummaryView summary={summary} />}
      <ServerQr />

      {confirming && (
        <div className="sheet-backdrop" onClick={() => setConfirming(false)}>
          <div className="sheet" role="dialog" aria-label="¿Cerrar el turno?" onClick={(e) => e.stopPropagation()}>
            <h2>¿Cerrar el turno?</h2>
            <p className="muted">Se imprimirá el resumen en la impresora de caja.</p>
            <button type="button" className="btn danger" onClick={() => void close()}>
              Cerrar turno
            </button>
            <button type="button" className="link-btn" onClick={() => setConfirming(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <div className="sent-line">
      <span>{label}</span>
      <span>{formatCOP(value)}</span>
    </div>
  );
}

function SummaryView({ summary: s }: { summary: ShiftSummary }) {
  return (
    <section className="sent" aria-label="Resumen del turno">
      <h2>Resumen del turno</h2>
      <Row label="Ventas" value={s.total} />
      <Row label="Propinas" value={s.tips} />
      {s.courtesy?.accounts > 0 && (
        <div className="sent-line">
          <span>
            Cortesías: {s.courtesy.accounts} · {formatCOP(s.courtesy.total)}
          </span>
        </div>
      )}
      <h3>Por mesero</h3>
      {s.byWaiter.length === 0 && <p className="muted">Sin ventas</p>}
      {s.byWaiter.map((w) => (
        <div key={w.waiterId} className="sent-line">
          <span>
            {w.name} · {w.accounts} {w.accounts === 1 ? 'cuenta' : 'cuentas'}
          </span>
          <span>
            {formatCOP(w.total)}
            {w.tips > 0 && <span className="muted small"> (propinas {formatCOP(w.tips)})</span>}
          </span>
        </div>
      ))}
      <h3>Por medio de pago</h3>
      {(Object.keys(METHOD_LABELS) as PaymentMethod[]).map((m) => (
        <Row key={m} label={METHOD_LABELS[m]} value={s.byMethod[m] ?? 0} />
      ))}
      <Row label="Base de caja" value={s.cashBase} />
      <div className="sent-line total">
        <span>Efectivo esperado</span>
        <span>{formatCOP(s.expectedCash)}</span>
      </div>
      <h3>Domicilios pendientes</h3>
      {s.pendingDomicilios.length === 0 && <p className="muted">Ninguno</p>}
      {s.pendingDomicilios.map((d, i) => (
        <Row key={i} label={d.name} value={d.total} />
      ))}
    </section>
  );
}

/** QR codes of the server's LAN addresses, so waiters open the app by scanning. */
function ServerQr() {
  const [codes, setCodes] = useState<{ url: string; src: string }[] | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ urls: string[] }>('GET', '/api/server-info')
      .then(({ urls }) => Promise.all(urls.map(async (url) => ({ url, src: await toDataURL(url, { margin: 1, width: 240 }) }))))
      .then(
        (c) => alive && setCodes(c),
        () => alive && setCodes([]),
      );
    return () => {
      alive = false;
    };
  }, []);

  return (
    <section className="admin-card qr" aria-label="Conecta los celulares de los meseros">
      <h2>Conecta los celulares de los meseros</h2>
      <p className="muted small">Con el celular conectado al wifi del restaurante, escanea el código o escribe la dirección.</p>
      {codes?.length === 0 && <p className="muted">No se encontró la dirección del servidor en la red</p>}
      {codes?.map((c) => (
        <figure key={c.url} className="qr-code">
          <img src={c.src} alt={`Código QR de ${c.url}`} width={240} height={240} />
          <figcaption>{c.url}</figcaption>
        </figure>
      ))}
    </section>
  );
}
