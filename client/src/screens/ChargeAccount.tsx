import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { formatCOP, lineTotal, type Account, type OrderLine, type PaymentMethod, type Totals } from '@resto/shared';
import { api, ApiError, NetworkError } from '../api';
import { useRealtime } from '../realtime';
import { useSession } from '../state/session';
import type { FloorTable } from './FloorPlan';
import { isAmount, METHOD_LABELS, parseAmount } from '../money';

interface Bill {
  lines: OrderLine[];
  totals: Totals;
  suggestedTip: number;
}
interface PaymentRow {
  method: PaymentMethod;
  amount: string;
}

/** Spanish message for a billing API error. `paid` is the sum sent, for PAGO_NO_CUADRA. */
export function billingError(err: unknown, paid = 0): string {
  if (err instanceof NetworkError) return 'Sin conexión con el servidor';
  if (!(err instanceof ApiError)) return 'Error inesperado';
  switch (err.code) {
    case 'PAGO_NO_CUADRA': {
      const diff = Number(err.details.expected ?? 0) - paid;
      return `El pago no cuadra: ${diff >= 0 ? 'faltan' : 'sobran'} ${formatCOP(Math.abs(diff))}`;
    }
    case 'CUENTA_CERRADA':
      return 'La cuenta ya fue cerrada';
    case 'CUENTA_VACIA':
      return 'La cuenta original no puede quedar vacía';
    case 'TURNO_CERRADO':
      return 'No hay turno abierto';
    default:
      return `Error: ${err.code}`;
  }
}

type Done = { kind: 'pagada' | 'cortesia' | 'cerrada'; receipt: boolean };

export function ChargeAccount() {
  const navigate = useNavigate();
  const accountId = Number(useParams().accountId);
  const { user } = useSession();
  const canVoid = user?.role === 'dueno' || user?.role === 'admin';
  const [account, setAccount] = useState<Account | null>(null);
  const [bill, setBill] = useState<Bill | null>(null);
  const [floor, setFloor] = useState<FloorTable[] | null>(null);
  const [tipText, setTipText] = useState<string | null>(null);
  // Until the cashier touches the tip it follows the suggested tip (which changes after a void).
  const tipTouched = useRef(false);
  const [rows, setRows] = useState<PaymentRow[]>([{ method: 'efectivo', amount: '' }]);
  const [voiding, setVoiding] = useState<OrderLine | null>(null);
  const [confirmComandas, setConfirmComandas] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const load = useCallback(() => {
    api<Account>('GET', `/api/accounts/${accountId}`).then(setAccount, (e) => setError(billingError(e)));
    api<Bill>('GET', `/api/accounts/${accountId}/bill`).then((b) => {
      setBill(b);
      if (!tipTouched.current) setTipText(String(b.suggestedTip));
    }, () => {});
    api<FloorTable[]>('GET', '/api/floor').then(setFloor, () => {});
  }, [accountId]);
  useEffect(load, [load]);
  useRealtime(['tables'], () => {
    if (!done) load();
  });

  const table = floor?.find((t) => t.id === account?.tableId);
  const cortesia = table?.kind === 'consumo_personal';
  const total = bill?.totals.total ?? 0;
  const tipInvalid = (tipText ?? '').trim() !== '' && !isAmount(tipText ?? '');
  const tip = parseAmount(tipText ?? '');
  const due = total + tip;
  const amounts = rows.map((r) => parseAmount(r.amount));
  const paid = amounts.reduce((s, a) => s + a, 0);
  const canCharge = !!bill && !busy && !tipInvalid && rows.length > 0 && amounts.every((a) => a > 0) && paid === due;

  const setRow = (i: number, patch: Partial<PaymentRow>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const fillRest = (i: number) => {
    const others = amounts.reduce((s, a, j) => (j === i ? s : s + a), 0);
    setRow(i, { amount: String(Math.max(0, due - others)) });
  };

  const charge = async (payments: { method: PaymentMethod; amount: number }[], chargeTip: number, kind: Done['kind']) => {
    setBusy(true);
    setError('');
    try {
      const { receiptJobId } = await api<{ receiptJobId: number | null }>('POST', `/api/accounts/${accountId}/charge`, {
        payments,
        tip: chargeTip,
      });
      setDone({ kind, receipt: receiptJobId !== null });
    } catch (e) {
      setError(billingError(e, payments.reduce((s, p) => s + p.amount, 0)));
    } finally {
      setBusy(false);
    }
  };

  const prebill = async () => {
    setError('');
    setInfo('');
    try {
      await api('POST', `/api/accounts/${accountId}/prebill`);
      setInfo('Cuenta enviada a imprimir');
      load();
    } catch (e) {
      setError(billingError(e));
    }
  };

  const reprint = async () => {
    setError('');
    setInfo('');
    try {
      await api('POST', `/api/accounts/${accountId}/receipt/reprint`);
      setInfo('Recibo enviado a imprimir');
    } catch (e) {
      setError(billingError(e));
    }
  };

  const reprintComandas = async () => {
    setConfirmComandas(false);
    setError('');
    setInfo('');
    try {
      await api('POST', `/api/accounts/${accountId}/comandas/reprint`);
      setInfo('Comandas enviadas a imprimir');
    } catch (e) {
      setError(billingError(e));
    }
  };

  const voidLine = async (l: OrderLine) => {
    setVoiding(null);
    setError('');
    try {
      await api('POST', `/api/lines/${l.id}/void`);
      load();
    } catch (e) {
      setError(billingError(e));
    }
  };

  const title = `${table?.name ?? 'Cuenta'}${account?.name ? ` · ${account.name}` : ''}`;
  // Opened on an account that was already closed (e.g. from another device).
  const closed: Done | null =
    done ??
    (account?.status === 'pagada'
      ? { kind: 'pagada', receipt: true }
      : account?.status === 'cortesia'
        ? { kind: 'cortesia', receipt: false }
        : null);

  if (closed) {
    const message =
      closed.kind === 'cortesia' ? 'Cortesía registrada' : closed.kind === 'cerrada' ? 'Cuenta cerrada' : 'Cuenta cobrada';
    return (
      <div className="screen centered charge-done">
        <h1>{title}</h1>
        <p className="info">{message}</p>
        {error && <div className="error" role="alert">{error}</div>}
        {info && <div className="info">{info}</div>}
        {closed.receipt && (
          <button type="button" className="btn" onClick={() => void reprint()}>
            Reimprimir recibo
          </button>
        )}
        <button type="button" className="btn primary" onClick={() => navigate('/caja')}>
          Volver a caja
        </button>
      </div>
    );
  }

  return (
    <div className="screen charge">
      <div className="topbar">
        <button type="button" className="btn" aria-label="Volver" onClick={() => navigate('/caja')}>
          ←
        </button>
        <h1>{title}</h1>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {info && <div className="info">{info}</div>}

      {bill && (
        <section className="sent">
          {bill.lines.map((l) => (
            <div key={l.id} className="sent-line">
              <span>
                {l.qty} × {l.name}
                {l.modifiers.length > 0 && ` (${l.modifiers.map((m) => m.name).join(', ')})`}
              </span>
              <span className="charge-line-end">
                {formatCOP(lineTotal(l))}
                {canVoid && (
                  <button
                    type="button"
                    className="btn danger"
                    aria-label={`Anular ${l.name}`}
                    onClick={() => setVoiding(l)}
                  >
                    Anular
                  </button>
                )}
              </span>
            </div>
          ))}
          <div className="sent-line">
            <span>Base</span>
            <span>{formatCOP(bill.totals.base)}</span>
          </div>
          <div className="sent-line">
            <span>Impuesto</span>
            <span>{formatCOP(bill.totals.tax)}</span>
          </div>
          <div className="sent-line total">
            <span>Total</span>
            <span className="charge-total">{formatCOP(total)}</span>
          </div>
          <div className="order-actions">
            <button type="button" className="btn" onClick={() => void prebill()}>
              Imprimir cuenta
            </button>
            {canVoid && (
              <button type="button" className="btn" onClick={() => setConfirmComandas(true)}>
                Reimprimir comandas
              </button>
            )}
          </div>
        </section>
      )}

      {bill && cortesia && (
        <button type="button" className="btn primary charge-main" disabled={busy} onClick={() => void charge([], 0, 'cortesia')}>
          Registrar cortesía
        </button>
      )}

      {bill && !cortesia && total === 0 && (
        <button type="button" className="btn primary charge-main" disabled={busy} onClick={() => void charge([], 0, 'cerrada')}>
          Cerrar cuenta en {formatCOP(0)}
        </button>
      )}

      {bill && !cortesia && total > 0 && (
        <section className="charge-form">
          <div className="charge-row">
            <label className="field">
              Propina
              <input
                inputMode="numeric"
                value={tipText ?? ''}
                onChange={(e) => {
                  tipTouched.current = true;
                  setTipText(e.target.value);
                }}
              />
            </label>
            <button type="button" className="btn" onClick={() => {
                tipTouched.current = true;
                setTipText(String(bill.suggestedTip));
              }}>
              10 %
            </button>
            <button type="button" className="btn" onClick={() => {
                tipTouched.current = true;
                setTipText('0');
              }}>
              0 %
            </button>
          </div>
          {tipInvalid && <p className="error">Propina inválida</p>}
          <div className="sent-line total">
            <span>Total a pagar</span>
            <span>{formatCOP(due)}</span>
          </div>
          {rows.map((r, i) => (
            <div key={i} className="charge-row">
              <select aria-label={`Método ${i + 1}`} value={r.method} onChange={(e) => setRow(i, { method: e.target.value as PaymentMethod })}>
                {(Object.keys(METHOD_LABELS) as PaymentMethod[]).map((m) => (
                  <option key={m} value={m}>
                    {METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
              <input
                aria-label={`Monto ${i + 1}`}
                inputMode="numeric"
                placeholder="0"
                value={r.amount}
                onChange={(e) => setRow(i, { amount: e.target.value })}
              />
              <button type="button" className="btn" aria-label={`Resto ${i + 1}`} onClick={() => fillRest(i)}>
                Resto
              </button>
              {rows.length > 1 && (
                <button
                  type="button"
                  className="btn danger"
                  aria-label={`Quitar pago ${i + 1}`}
                  onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            className="btn"
            onClick={() => setRows((rs) => [...rs, { method: 'efectivo', amount: '' }])}
          >
            Agregar pago
          </button>
          {paid !== due && (
            <p className="muted">
              {paid < due ? `Faltan ${formatCOP(due - paid)}` : `Sobran ${formatCOP(paid - due)}`}
            </p>
          )}
          <button
            type="button"
            className="btn primary charge-main"
            disabled={!canCharge}
            onClick={() =>
              void charge(
                rows.map((r, i) => ({ method: r.method, amount: amounts[i] })),
                tip,
                'pagada',
              )
            }
          >
            Cobrar
          </button>
        </section>
      )}

      {confirmComandas && (
        <div className="sheet-backdrop" onClick={() => setConfirmComandas(false)}>
          <div
            className="sheet"
            role="dialog"
            aria-label="¿Reimprimir las comandas?"
            onClick={(e) => e.stopPropagation()}
          >
            <h2>¿Reimprimir las comandas?</h2>
            <p className="muted">Cocina y barra recibirán una COPIA de todo lo pedido en esta cuenta.</p>
            <button type="button" className="btn primary" onClick={() => void reprintComandas()}>
              Reimprimir
            </button>
            <button type="button" className="link-btn" onClick={() => setConfirmComandas(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {voiding && (
        <div className="sheet-backdrop" onClick={() => setVoiding(null)}>
          <div
            className="sheet"
            role="dialog"
            aria-label={`¿Anular ${voiding.qty} x ${voiding.name}?`}
            onClick={(e) => e.stopPropagation()}
          >
            <h2>
              ¿Anular {voiding.qty} x {voiding.name}?
            </h2>
            <button type="button" className="btn danger" onClick={() => void voidLine(voiding)}>
              Anular
            </button>
            <button type="button" className="link-btn" onClick={() => setVoiding(null)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
