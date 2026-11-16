import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { formatCOP, lineTotal, type Account, type OrderLine } from '@resto/shared';
import { api } from '../api';
import { useRealtime } from '../realtime';
import type { FloorTable } from './FloorPlan';
import { billingError } from './ChargeAccount';

type AccountDetail = Account & { lines: OrderLine[] };

function lineLabel(l: OrderLine, qty: number): string {
  const mods = l.modifiers.length > 0 ? ` (${l.modifiers.map((m) => m.name).join(', ')})` : '';
  return `${qty} × ${l.name}${mods} ${formatCOP(lineTotal({ ...l, qty }))}`;
}

export function SplitBill() {
  const navigate = useNavigate();
  const tableId = Number(useParams().tableId);
  const sourceId = Number(useSearchParams()[0].get('cuenta'));
  const [account, setAccount] = useState<AccountDetail | null>(null);
  const [floor, setFloor] = useState<FloorTable[] | null>(null);
  /** lineId → units moved to the new account. */
  const [moved, setMoved] = useState<Map<number, number>>(new Map());
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<AccountDetail>('GET', `/api/accounts/${sourceId}`).then(setAccount, (e) => setError(billingError(e)));
    api<FloorTable[]>('GET', '/api/floor').then(setFloor, () => {});
  }, [sourceId]);
  useEffect(load, [load]);
  useRealtime(['tables'], load);

  const table = floor?.find((t) => t.id === tableId);
  const lines = (account?.lines ?? []).filter((l) => !l.voided);
  const movedOf = (l: OrderLine) => Math.min(moved.get(l.id) ?? 0, l.qty);
  const setQty = (l: OrderLine, qty: number) =>
    setMoved((m) => {
      const next = new Map(m);
      if (qty <= 0) next.delete(l.id);
      else next.set(l.id, Math.min(qty, l.qty));
      return next;
    });

  const movedUnits = lines.reduce((s, l) => s + movedOf(l), 0);
  const allMoved = lines.length > 0 && lines.every((l) => movedOf(l) === l.qty);
  const canConfirm = movedUnits > 0 && !allMoved && !busy;

  const back = () => navigate(table?.multiple ? `/mesas/${tableId}?cuenta=${sourceId}` : `/mesas/${tableId}`);

  const confirm = async () => {
    if (!canConfirm) return;
    setBusy(true);
    setError('');
    const moves = lines.filter((l) => movedOf(l) > 0).map((l) => ({ lineId: l.id, qty: movedOf(l) }));
    const body: { moves: typeof moves; name?: string } = { moves };
    if (name.trim()) body.name = name.trim();
    try {
      await api('POST', `/api/accounts/${sourceId}/split`, body);
      back();
    } catch (e) {
      setBusy(false);
      setError(billingError(e));
    }
  };

  const totalOf = (qtyOf: (l: OrderLine) => number) =>
    lines.reduce((s, l) => s + lineTotal({ ...l, qty: qtyOf(l) }), 0);

  return (
    <div className="screen split">
      <div className="topbar">
        <button type="button" className="btn" aria-label="Volver" onClick={back}>
          ←
        </button>
        <h1>
          Dividir cuenta · {table?.name ?? `Mesa ${tableId}`}
          {account?.name ? ` · ${account.name}` : ''}
        </h1>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="split-columns">
        <section className="split-column" aria-label="Cuenta original">
          <h2>Cuenta original</h2>
          {lines
            .filter((l) => l.qty - movedOf(l) > 0)
            .map((l) => (
              <div key={l.id} className="split-line">
                <button type="button" className="split-line-main" onClick={() => setQty(l, movedOf(l) + 1)}>
                  {lineLabel(l, l.qty - movedOf(l))}
                </button>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Mover todo ${l.name}`}
                  onClick={() => setQty(l, l.qty)}
                >
                  Mover todo
                </button>
              </div>
            ))}
          <div className="sent-line total">
            <span>Total</span>
            <span>{formatCOP(totalOf((l) => l.qty - movedOf(l)))}</span>
          </div>
        </section>
        <section className="split-column" aria-label="Cuenta nueva">
          <h2>Cuenta nueva</h2>
          {lines
            .filter((l) => movedOf(l) > 0)
            .map((l) => (
              <div key={l.id} className="split-line">
                <button type="button" className="split-line-main" onClick={() => setQty(l, movedOf(l) - 1)}>
                  {lineLabel(l, movedOf(l))}
                </button>
              </div>
            ))}
          {movedUnits === 0 && <p className="muted small">Toca un producto para pasarlo aquí</p>}
          <div className="sent-line total">
            <span>Total</span>
            <span>{formatCOP(totalOf(movedOf))}</span>
          </div>
        </section>
      </div>
      <label className="field">
        Nombre de la cuenta nueva (opcional)
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="button" className="btn primary" disabled={!canConfirm} onClick={() => void confirm()}>
        Confirmar división
      </button>
    </div>
  );
}
