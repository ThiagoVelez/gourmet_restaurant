import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { useRealtime } from '../realtime';
import { Header } from '../components/Header';
import { ReservationForm, type ReservationRow } from '../components/ReservationForm';
import type { FloorTable } from './FloorPlan';

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const DOW = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`; // m is 1-based
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Monday-first weekday index (0 = Lu) of the 1st of a month. */
const firstOffset = (y: number, m: number) => (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;

function localToday(): string {
  const n = new Date();
  return ymd(n.getFullYear(), n.getMonth() + 1, n.getDate());
}
const addDays = (date: string, delta: number) => {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + delta));
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
};
const addMonths = (y: number, m: number, delta: number): [number, number] => {
  const t = new Date(Date.UTC(y, m - 1 + delta, 1));
  return [t.getUTCFullYear(), t.getUTCMonth() + 1];
};
const dayTitle = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return `${DOW[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7]} ${d} de ${MONTHS[m - 1].toLowerCase()}`;
};

export function Reservations() {
  const today = localToday();
  const [view, setView] = useState<'day' | 'month'>('day');
  const [date, setDate] = useState(today);
  const [month, setMonth] = useState<[number, number]>([+today.slice(0, 4), +today.slice(5, 7)]);
  const [rows, setRows] = useState<ReservationRow[]>([]);
  const [tables, setTables] = useState<FloorTable[]>([]);
  const [editing, setEditing] = useState<ReservationRow | 'new' | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<number | null>(null);
  const [error, setError] = useState('');

  const [y, m] = month;
  const from = view === 'day' ? date : ymd(y, m, 1);
  const to = view === 'day' ? date : ymd(y, m, daysIn(y, m));

  const load = useCallback(() => {
    api<ReservationRow[]>('GET', `/api/reservations?from=${from}&to=${to}`).then(setRows, () => {});
  }, [from, to]);
  useEffect(load, [load]);
  useRealtime(['reservations'], load);
  useEffect(() => {
    api<FloorTable[]>('GET', '/api/floor').then((t) => setTables(t.filter((x) => x.active && !x.multiple && x.kind === 'normal')), () => {});
  }, []);

  const arrived = async (r: ReservationRow) => {
    setError('');
    try {
      await api('POST', `/api/reservations/${r.id}/arrived`);
      load();
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'TURNO_CERRADO'
          ? 'Abre el turno para marcar llegada'
          : 'No se pudo marcar la llegada. Intenta de nuevo.',
      );
    }
  };
  const cancel = async (r: ReservationRow) => {
    setError('');
    setConfirmCancel(null);
    try {
      await api('POST', `/api/reservations/${r.id}/cancel`);
      load();
    } catch {
      setError('No se pudo cancelar la reserva. Intenta de nuevo.');
    }
  };

  const dayRows = rows
    .filter((r) => r.startsAt.slice(0, 10) === date && r.status !== 'cancelada')
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (r.status === 'cancelada') continue;
    const d = r.startsAt.slice(0, 10);
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }

  const shift = (delta: number) => {
    if (view === 'day') setDate(addDays(date, delta));
    else setMonth(addMonths(y, m, delta));
  };

  return (
    <div className="floor">
      <Header printers={null} title="Reservas" />
      <div className="res-toolbar">
        <button type="button" className="btn" aria-label="Anterior" onClick={() => shift(-1)}>‹</button>
        <span className="grow">{view === 'day' ? dayTitle(date) : `${MONTHS[m - 1]} ${y}`}</span>
        <button type="button" className="btn" aria-label="Siguiente" onClick={() => shift(1)}>›</button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            if (view === 'day') setMonth([+date.slice(0, 4), +date.slice(5, 7)]);
            setView(view === 'day' ? 'month' : 'day');
          }}
        >
          {view === 'day' ? 'Mes' : 'Día'}
        </button>
      </div>
      <div className="res-body">
        <button type="button" className="btn primary" onClick={() => setEditing('new')}>+ Nueva reserva</button>
        {error && <div className="error" role="alert">{error}</div>}

        {view === 'month' ? (
          <div className="month-grid">
            {DOW.map((d) => <div key={d} className="dow">{d}</div>)}
            {Array.from({ length: firstOffset(y, m) }, (_, i) => <div key={`e${i}`} className="month-cell empty" />)}
            {Array.from({ length: daysIn(y, m) }, (_, i) => {
              const d = ymd(y, m, i + 1);
              const n = counts.get(d) ?? 0;
              return (
                <button
                  key={d}
                  type="button"
                  className={`month-cell${n ? ' has' : ''}${d === today ? ' today' : ''}`}
                  aria-label={`${i + 1} de ${MONTHS[m - 1].toLowerCase()}${n ? `, ${n} reservas` : ''}`}
                  onClick={() => {
                    setDate(d);
                    setView('day');
                  }}
                >
                  <span>{i + 1}</span>
                  {n > 0 && <span>{n}</span>}
                </button>
              );
            })}
          </div>
        ) : (
          <ul className="res-list" style={{ listStyle: 'none', padding: 0 }}>
            {dayRows.length === 0 && <li className="muted">No hay reservas para este día</li>}
            {dayRows.map((r) => {
              const here = r.status === 'llego';
              return (
                <li key={r.id} className={`res-item${here ? ' arrived' : ''}`}>
                  <div className="res-main">
                    <div>
                      <strong>{r.startsAt.slice(11, 16)}</strong>  {r.tableName.toUpperCase()}  {r.name} · {r.people}p
                    </div>
                    <a href={`tel:${r.phone}`}>{r.phone}</a>
                    {r.note && <div className="muted small">{r.note}</div>}
                  </div>
                  {here ? (
                    <span className="muted">Llegó</span>
                  ) : confirmCancel === r.id ? (
                    <>
                      <span>¿Cancelar reserva?</span>
                      <button type="button" className="btn danger" onClick={() => void cancel(r)}>Sí, cancelar</button>
                      <button type="button" className="btn" onClick={() => setConfirmCancel(null)}>No</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="btn" onClick={() => void arrived(r)}>Llegó</button>
                      <button type="button" className="btn" onClick={() => setEditing(r)}>Editar</button>
                      <button type="button" className="btn danger" onClick={() => setConfirmCancel(r.id)}>Cancelar</button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {editing && (
        <ReservationForm
          tables={tables}
          initial={editing === 'new' ? null : editing}
          defaultDate={date}
          onSaved={() => {
            setEditing(null);
            load();
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
