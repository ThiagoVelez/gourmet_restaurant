import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import type { FloorTable } from '../screens/FloorPlan';

export interface ReservationRow {
  id: number;
  name: string;
  phone: string;
  people: number;
  tableId: number;
  startsAt: string;
  note: string;
  status: 'activa' | 'cancelada' | 'llego';
  tableName: string;
}

const FIELD_LABELS: Record<string, string> = {
  name: 'Nombre no válido',
  phone: 'Teléfono no válido',
  people: 'Personas no válido',
  tableId: 'Mesa no válida',
  startsAt: 'Fecha u hora no válida',
  note: 'Nota no válida',
};
const FIELD_KEY: Record<string, string> = { startsAt: 'startsAt', tableId: 'tableId' };

interface Props {
  tables: FloorTable[];
  initial: ReservationRow | null;
  defaultDate: string;
  onSaved: () => void;
  onClose: () => void;
}

export function ReservationForm({ tables, initial, defaultDate, onSaved, onClose }: Props) {
  const [name, setName] = useState(initial?.name ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [people, setPeople] = useState(String(initial?.people ?? 2));
  const [tableId, setTableId] = useState(initial ? String(initial.tableId) : '');
  const [date, setDate] = useState(initial ? initial.startsAt.slice(0, 10) : defaultDate);
  const [time, setTime] = useState(initial ? initial.startsAt.slice(11, 16) : '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [invalid, setInvalid] = useState<string[]>([]);
  const [conflict, setConflict] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const tableRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    if (!tableId && tables.length === 1) setTableId(String(tables[0].id));
  }, [tables, tableId]);

  const submit = async (force: boolean) => {
    setInvalid([]);
    setConflict('');
    setError('');
    setBusy(true);
    const body: Record<string, unknown> = {
      name: name.trim(),
      phone: phone.trim(),
      people: Number(people),
      tableId: tableId === '' ? null : Number(tableId),
      startsAt: `${date}T${time}`,
      note: note.trim(),
    };
    if (force) body.force = true;
    try {
      if (initial) await api('PUT', `/api/reservations/${initial.id}`, body);
      else await api('POST', '/api/reservations', body);
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CHOQUE') {
        const c = (e.details.conflicts as { tableName: string; startsAt: string; name: string }[] | undefined)?.[0];
        setConflict(c ? `La ${c.tableName} ya tiene reserva a las ${c.startsAt.slice(11, 16)} (${c.name})` : 'La mesa ya tiene una reserva');
      } else if (e instanceof ApiError && e.code === 'DATOS_INVALIDOS') {
        setInvalid(((e.details.fields as string[] | undefined) ?? []).map((f) => FIELD_KEY[f] ?? f));
      } else if (e instanceof ApiError && e.code === 'RESERVA_NO_ENCONTRADA') {
        setError('La reserva ya no existe');
      } else {
        setError('No se pudo guardar la reserva. Intenta de nuevo.');
      }
    } finally {
      setBusy(false);
    }
  };

  const err = (f: string) =>
    invalid.includes(f) ? <span className="field-error" role="alert">{FIELD_LABELS[f]}</span> : null;

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form
        className="sheet res-form"
        role="dialog"
        aria-label={initial ? 'Editar reserva' : 'Nueva reserva'}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(false);
        }}
      >
        <h2>{initial ? 'Editar reserva' : 'Nueva reserva'}</h2>
        <label>
          Nombre
          <input value={name} onChange={(e) => setName(e.target.value)} />
          {err('name')}
        </label>
        <label>
          Teléfono
          <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          {err('phone')}
        </label>
        <label>
          Personas
          <input type="number" min={1} value={people} onChange={(e) => setPeople(e.target.value)} />
          {err('people')}
        </label>
        <label>
          Mesa
          <select ref={tableRef} value={tableId} onChange={(e) => setTableId(e.target.value)}>
            <option value="">Elige una mesa</option>
            {tables.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
          {err('tableId')}
        </label>
        <label>
          Fecha
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Hora
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          {err('startsAt')}
        </label>
        <label>
          Nota
          <input value={note} onChange={(e) => setNote(e.target.value)} />
          {err('note')}
        </label>
        {error && <div className="error" role="alert">{error}</div>}
        {conflict && (
          <div className="res-conflict" role="alert">
            <span>{conflict}</span>
            <button type="button" className="btn" disabled={busy} onClick={() => void submit(true)}>
              Reservar igual
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setConflict('');
                tableRef.current?.focus();
              }}
            >
              Cambiar mesa
            </button>
          </div>
        )}
        <button type="submit" className="btn primary" disabled={busy}>Guardar</button>
        <button type="button" className="link-btn" onClick={onClose}>Cerrar</button>
      </form>
    </div>
  );
}
