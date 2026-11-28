import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatCOP, type Table, type TableState } from '@resto/shared';
import { api } from '../api';
import { useRealtime } from '../realtime';
import { Header, type PrinterStatus } from '../components/Header';
import { TableTile } from '../components/TableTile';
import { dismissNotice, newAccountDrafts, useNotices } from '../state/draft';

export interface FloorAccount { id: number; name: string | null; status: string; total: number; openedBy: number }
export type FloorTable = Table & {
  state: TableState;
  total: number;
  accounts: FloorAccount[];
  reservation: { name: string; startsAt: string } | null;
};

const REFRESH_MS = 60_000;

export function FloorPlan() {
  const navigate = useNavigate();
  const [tables, setTables] = useState<FloorTable[] | null>(null);
  const [printers, setPrinters] = useState<PrinterStatus | null>(null);
  const [picking, setPicking] = useState<FloorTable | null>(null);
  const [newName, setNewName] = useState('');
  const notices = useNotices();

  const loadFloor = useCallback(() => {
    api<FloorTable[]>('GET', '/api/floor').then(setTables, () => {});
  }, []);
  const loadPrinters = useCallback(() => {
    api<PrinterStatus>('GET', '/api/printers/status').then(setPrinters, () => {});
  }, []);

  useEffect(() => {
    loadFloor();
    loadPrinters();
    const timer = setInterval(loadFloor, REFRESH_MS);
    return () => clearInterval(timer);
  }, [loadFloor, loadPrinters]);
  useRealtime(['tables', 'reservations'], loadFloor);
  useRealtime(['printers'], loadPrinters);

  const select = (t: FloorTable) => {
    if (t.multiple) {
      setNewName('');
      setPicking(t);
    } else navigate(`/mesas/${t.id}`);
  };

  const columns = tables && tables.length ? Math.max(...tables.map((t) => t.x)) + 1 : 1;

  return (
    <div className="floor">
      <Header printers={printers} />
      {notices.map((n) => (
        <div key={n.id} className="banner danger notice">
          <button
            type="button"
            className="notice-open"
            aria-label={`Abrir ${n.tableName}: ${n.message}`}
            onClick={() => navigate(n.path ?? `/mesas/${n.tableId}`)}
          >
            <span>{n.tableName}</span>
            <span>{n.message}</span>
            {n.where && <span className="small">{n.where}</span>}
          </button>
          <button type="button" className="btn" aria-label="Cerrar aviso" onClick={() => dismissNotice(n.id)}>
            ✕
          </button>
        </div>
      ))}
      <div className="floor-scroll">
        <div className="floor-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(72px, 1fr))` }}>
          {tables?.map((t) => <TableTile key={t.id} table={t} onSelect={select} />)}
        </div>
      </div>
      {picking && (
        <div className="sheet-backdrop" onClick={() => setPicking(null)}>
          <div className="sheet" role="dialog" aria-label={picking.name} onClick={(e) => e.stopPropagation()}>
            <h2>{picking.name}</h2>
            {picking.accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                className="btn"
                onClick={() => navigate(`/mesas/${picking.id}?cuenta=${a.id}`)}
              >
                {a.name ?? `Cuenta ${a.id}`} · {formatCOP(a.total)}
              </button>
            ))}
            {newAccountDrafts(picking.id).map((name) => (
              <button
                key={`draft-${name}`}
                type="button"
                className="btn"
                onClick={() => navigate(`/mesas/${picking.id}?nueva=${encodeURIComponent(name)}`)}
              >
                {name} · borrador
              </button>
            ))}
            <label>
              Nombre de la cuenta
              <input value={newName} onChange={(e) => setNewName(e.target.value)} />
            </label>
            <button
              type="button"
              className="btn primary"
              disabled={!newName.trim()}
              onClick={() => navigate(`/mesas/${picking.id}?nueva=${encodeURIComponent(newName.trim())}`)}
            >
              Nueva cuenta
            </button>
            <button type="button" className="link-btn" onClick={() => setPicking(null)}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}
