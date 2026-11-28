import { useCallback, useEffect, useState } from 'react';
import { formatCOP, type PaymentMethod } from '@resto/shared';
import { api, ApiError } from '../api';
import { useRealtime } from '../realtime';
import { useSession } from '../state/session';
import { METHOD_LABELS } from '../money';
import { Header } from '../components/Header';

interface SalesReport {
  total: number;
  base: number;
  tax: number;
  tips: number;
  accounts: number;
  avgTicket: number;
  byWaiter: { waiterId: number; name: string; total: number; tips: number; accounts: number }[];
  byProduct: { name: string; qty: number; total: number }[];
  byCategory: { name: string; total: number }[];
  byMethod: Record<PaymentMethod, number>;
  courtesy: { accounts: number; total: number };
}

type Filter = 'turno' | 'hoy' | 'rango';

/** Today as YYYY-MM-DD from local date parts (never UTC). */
function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function Bars({ title, rows }: { title: string; rows: { label: string; value: number; text?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <section className="dash-section" aria-label={title}>
      <h2>{title}</h2>
      {rows.length === 0 && <p className="muted">Sin ventas</p>}
      {rows.map((r) => (
        <div key={r.label} className="bar-row">
          <div className="bar-text">{r.text ?? `${r.label} · ${formatCOP(r.value)}`}</div>
          <div className="bar-track" role="img" aria-label={`${r.label}: ${formatCOP(r.value)}`}>
            <div className="bar-fill" style={{ width: `${Math.round((r.value / max) * 100)}%` }} />
          </div>
        </div>
      ))}
    </section>
  );
}

export function Dashboard() {
  const { user } = useSession();
  const waiter = user?.role === 'mesero';
  const [filter, setFilter] = useState<Filter>('turno');
  const [from, setFrom] = useState(localDate());
  const [to, setTo] = useState(localDate());
  const [report, setReport] = useState<SalesReport | null>(null);
  const [noShift, setNoShift] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    let path = '/api/reports/sales?shift=current';
    if (filter === 'hoy') path = `/api/reports/sales?from=${localDate()}&to=${localDate()}`;
    else if (filter === 'rango') {
      if (!from || !to) return;
      path = `/api/reports/sales?from=${from}&to=${to}`;
    }
    api<SalesReport>('GET', path).then(
      (r) => {
        setReport(r);
        setNoShift(false);
        setError('');
      },
      (e) => {
        if (e instanceof ApiError && e.code === 'TURNO_CERRADO') {
          setReport(null);
          setNoShift(true);
          setError('');
        } else setError('No se pudo cargar el reporte');
      },
    );
  }, [filter, from, to]);
  useEffect(load, [load]);
  useRealtime(['tables', 'shift'], load);

  const chip = (f: Filter, label: string) => (
    <button type="button" className={`btn chip${filter === f ? ' active' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
      {label}
    </button>
  );

  return (
    <div className="screen dashboard">
      <Header printers={null} title={waiter ? 'Mis ventas' : 'Dashboard'} />
      <div className="chips">
        {chip('turno', 'Turno actual')}
        {chip('hoy', 'Hoy')}
        {chip('rango', 'Rango')}
      </div>
      {filter === 'rango' && (
        <div className="charge-row">
          <label className="field">
            Desde
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            Hasta
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
      )}
      {error && <div className="error" role="alert">{error}</div>}
      {noShift && <p className="muted">No hay turno abierto. Prueba con “Hoy”.</p>}
      {report && (
        <>
          <div className="stat-tiles">
            <div className="stat-tile">
              <span className="muted small">Ventas</span>
              <strong>{formatCOP(report.total)}</strong>
              <span className="muted small">Sin propinas</span>
            </div>
            <div className="stat-tile">
              <span className="muted small">Cuentas</span>
              <strong>{report.accounts}</strong>
            </div>
            <div className="stat-tile">
              <span className="muted small">Ticket promedio</span>
              <strong>{formatCOP(report.avgTicket)}</strong>
            </div>
            <div className="stat-tile">
              <span className="muted small">Propinas</span>
              <strong>{formatCOP(report.tips)}</strong>
            </div>
          </div>
          {!waiter && <Bars title="Por mesero" rows={report.byWaiter.map((w) => ({ label: w.name, value: w.total }))} />}
          <Bars
            title="Top productos"
            rows={report.byProduct.map((p) => ({ label: p.name, value: p.total, text: `${p.name} · ${p.qty} · ${formatCOP(p.total)}` }))}
          />
          <Bars title="Por categoría" rows={report.byCategory.map((c) => ({ label: c.name, value: c.total }))} />
          <Bars
            title="Por medio de pago"
            rows={(Object.keys(METHOD_LABELS) as PaymentMethod[]).map((m) => ({ label: METHOD_LABELS[m], value: report.byMethod[m] ?? 0 }))}
          />
          <p className="muted small">Por medio de pago incluye propinas</p>
          {report.courtesy.accounts > 0 && (
            <section className="dash-section" aria-label="Cortesías">
              <h2>Cortesías</h2>
              <p>
                {report.courtesy.accounts} {report.courtesy.accounts === 1 ? 'cuenta' : 'cuentas'} · {formatCOP(report.courtesy.total)}
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
