import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatCOP } from '@resto/shared';
import { api, ApiError } from '../api';
import { useRealtime } from '../realtime';
import type { FloorAccount, FloorTable } from './FloorPlan';
import { billingError } from './ChargeAccount';

interface PaidAccount {
  id: number;
  tableName: string;
  accountName: string | null;
  total: number;
  tip: number;
  paidAt: string;
}
type OpenAccount = FloorAccount & { tableName: string };

const label = (tableName: string, accountName: string | null) =>
  accountName ? `${tableName} · ${accountName}` : tableName;

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });

export function Caja() {
  const navigate = useNavigate();
  const [open, setOpen] = useState<OpenAccount[] | null>(null);
  const [paid, setPaid] = useState<PaidAccount[] | null>(null);
  const [noShift, setNoShift] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const load = useCallback(() => {
    api<FloorTable[]>('GET', '/api/floor').then((tables) => {
      const list = tables.flatMap((t) => t.accounts.map((a) => ({ ...a, tableName: t.name })));
      // Precuenta first: those customers are waiting to pay.
      list.sort((a, b) => Number(b.status === 'precuenta') - Number(a.status === 'precuenta') || a.id - b.id);
      setOpen(list);
    }, () => {});
    api<PaidAccount[]>('GET', '/api/accounts/paid?shift=current').then(
      (p) => {
        setNoShift(false);
        setPaid(p);
      },
      (e) => {
        if (e instanceof ApiError && e.code === 'TURNO_CERRADO') {
          setNoShift(true);
          setPaid([]);
        }
      },
    );
  }, []);
  useEffect(load, [load]);
  useRealtime(['tables', 'shift'], load);

  const reprint = async (p: PaidAccount) => {
    setError('');
    setInfo('');
    try {
      await api('POST', `/api/accounts/${p.id}/receipt/reprint`);
      setInfo(`Recibo de ${label(p.tableName, p.accountName)} enviado a imprimir`);
    } catch (e) {
      setError(billingError(e));
    }
  };

  return (
    <div className="screen caja">
      <div className="topbar">
        <button type="button" className="btn" aria-label="Volver" onClick={() => navigate('/mesas')}>
          ←
        </button>
        <h1>Caja</h1>
      </div>
      {noShift && <div className="error">No hay turno abierto</div>}
      {error && <div className="error" role="alert">{error}</div>}
      {info && <div className="info">{info}</div>}

      <section className="caja-list" aria-label="Cuentas abiertas">
        <h2>Cuentas abiertas</h2>
        {open?.length === 0 && <p className="muted">No hay cuentas abiertas</p>}
        {open?.map((a) => (
          <button
            key={a.id}
            type="button"
            className={`caja-item${a.status === 'precuenta' ? ' precuenta' : ''}`}
            onClick={() => navigate(`/caja/${a.id}`)}
          >
            <span>{label(a.tableName, a.name)}</span>
            {a.status === 'precuenta' && <span className="caja-badge">Precuenta</span>}
            <span>{formatCOP(a.total)}</span>
          </button>
        ))}
      </section>

      <section className="caja-list" aria-label="Pagadas hoy">
        <h2>Pagadas hoy</h2>
        {paid?.length === 0 && <p className="muted">Aún no hay cuentas pagadas</p>}
        {paid?.map((p) => (
          <div key={p.id} className="caja-paid">
            <span>
              {time(p.paidAt)} · {label(p.tableName, p.accountName)}
            </span>
            <span>
              {formatCOP(p.total + p.tip)}
              {p.tip > 0 && <span className="muted small"> (propina {formatCOP(p.tip)})</span>}
            </span>
            <button type="button" className="btn" onClick={() => void reprint(p)}>
              Reimprimir recibo
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
