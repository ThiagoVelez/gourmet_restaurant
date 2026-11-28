import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Table, TableKind } from '@resto/shared';
import { api } from '../../api';
import { useRealtime } from '../../realtime';
import { AdminTopbar } from './AdminHome';
import { adminError, KIND_LABELS } from './common';

type Pos = { x: number; y: number };

const ARROWS: { label: string; text: string; dx: number; dy: number }[] = [
  { label: 'Mover arriba', text: '↑', dx: 0, dy: -1 },
  { label: 'Mover abajo', text: '↓', dx: 0, dy: 1 },
  { label: 'Mover a la izquierda', text: '←', dx: -1, dy: 0 },
  { label: 'Mover a la derecha', text: '→', dx: 1, dy: 0 },
];

function KindSelect({ value, onChange, label }: { value: TableKind; onChange: (k: TableKind) => void; label: string }) {
  return (
    <label className="field">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value as TableKind)}>
        {(Object.keys(KIND_LABELS) as TableKind[]).map((k) => (
          <option key={k} value={k}>
            {KIND_LABELS[k]}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TablesAdmin() {
  const [tables, setTables] = useState<Table[] | null>(null);
  // Unsaved positions, by table id.
  const [moves, setMoves] = useState<Record<number, Pos>>({});
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const gridRef = useRef<HTMLDivElement>(null);
  const dragging = useRef<number | null>(null);

  const load = useCallback(() => {
    api<Table[]>('GET', '/api/floor').then(setTables, (e) => setError(adminError(e)));
  }, []);
  useEffect(load, [load]);
  useRealtime(['tables'], load);

  const placed = (tables ?? []).map((t) => ({ ...t, ...(moves[t.id] ?? {}) }));
  const cols = Math.max(6, ...placed.map((t) => t.x + 2));
  const rows = Math.max(4, ...placed.map((t) => t.y + 2));
  const occupied = (x: number, y: number, exceptId?: number) => placed.some((t) => t.id !== exceptId && t.x === x && t.y === y);
  const changed = placed.filter((t) => {
    const orig = tables?.find((o) => o.id === t.id);
    return orig && (orig.x !== t.x || orig.y !== t.y);
  });
  const selected = placed.find((t) => t.id === selectedId) ?? null;

  const moveTo = (id: number, x: number, y: number) => {
    if (x < 0 || y < 0 || occupied(x, y, id)) return;
    setInfo('');
    setMoves((m) => ({ ...m, [id]: { x, y } }));
  };

  const cellAt = (e: PointerEvent): Pos | null => {
    const rect = gridRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * cols);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * rows);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  };

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setError('');
    setInfo('');
    try {
      await fn();
      setInfo(done);
      load();
      return true;
    } catch (e) {
      setError(adminError(e));
      return false;
    }
  };

  const saveLayout = async () => {
    const ok = await run(
      () => api('PUT', '/api/tables/layout', changed.map(({ id, x, y }) => ({ id, x, y }))),
      'Posiciones guardadas',
    );
    if (ok) setMoves({});
  };

  return (
    <div className="screen admin-tables">
      <AdminTopbar title="Mesas" />
      <p className="muted small">Toca una mesa para editarla y arrástrala (o usa las flechas) para moverla.</p>
      {error && <div className="error" role="alert">{error}</div>}
      {info && <div className="info">{info}</div>}

      <div className="floor-scroll">
        <div
          ref={gridRef}
          className="floor-grid edit-grid"
          style={{ gridTemplateColumns: `repeat(${cols}, 72px)`, gridTemplateRows: `repeat(${rows}, 72px)` }}
        >
          {placed.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`tile estado-libre edit-tile${t.id === selectedId ? ' selected' : ''}`}
              style={{ gridColumn: t.x + 1, gridRow: t.y + 1 }}
              aria-pressed={t.id === selectedId}
              onClick={() => setSelectedId(t.id)}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture?.(e.pointerId);
                dragging.current = t.id;
                setSelectedId(t.id);
              }}
              onPointerMove={(e) => {
                if (dragging.current !== t.id) return;
                const cell = cellAt(e);
                if (cell && (cell.x !== t.x || cell.y !== t.y)) moveTo(t.id, cell.x, cell.y);
              }}
              onPointerUp={() => (dragging.current = null)}
              onPointerCancel={() => (dragging.current = null)}
            >
              <span className="tile-name">{t.name}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="order-actions">
        <button type="button" className="btn primary" disabled={changed.length === 0} onClick={() => void saveLayout()}>
          Guardar posiciones
        </button>
        {changed.length > 0 && (
          <button type="button" className="btn" onClick={() => setMoves({})}>
            Descartar cambios
          </button>
        )}
      </div>

      {selected && (
        <TableEditor
          key={selected.id}
          table={selected}
          onMove={(dx, dy) => moveTo(selected.id, selected.x + dx, selected.y + dy)}
          run={run}
          onDeleted={() => setSelectedId(null)}
        />
      )}

      <AddTable
        firstFree={() => {
          for (let y = 0; ; y++) for (let x = 0; x < cols; x++) if (!occupied(x, y)) return { x, y };
        }}
        run={run}
      />
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, done: string) => Promise<boolean>;

function TableEditor({
  table,
  onMove,
  run,
  onDeleted,
}: {
  table: Table;
  onMove: (dx: number, dy: number) => void;
  run: Run;
  onDeleted: () => void;
}) {
  const [name, setName] = useState(table.name);
  const [multiple, setMultiple] = useState(table.multiple);
  const [kind, setKind] = useState<TableKind>(table.kind);
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <section className="admin-card" aria-label={`Editar ${table.name}`}>
      <h2>{table.name}</h2>
      <div className="order-actions">
        {ARROWS.map((a) => (
          <button key={a.label} type="button" className="btn" aria-label={a.label} onClick={() => onMove(a.dx, a.dy)}>
            {a.text}
          </button>
        ))}
      </div>
      <label className="field">
        Nombre
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} />
        Múltiple (varias cuentas)
      </label>
      <KindSelect label="Tipo de mesa" value={kind} onChange={setKind} />
      <div className="order-actions">
        <button
          type="button"
          className="btn primary"
          onClick={() => void run(() => api('PUT', `/api/tables/${table.id}`, { name: name.trim(), multiple, kind }), 'Mesa guardada')}
        >
          Guardar cambios
        </button>
        {confirmDelete ? (
          <button
            type="button"
            className="btn danger"
            onClick={() =>
              void run(() => api('DELETE', `/api/tables/${table.id}`), `${table.name} eliminada`).then((ok) => {
                if (ok) onDeleted();
                else setConfirmDelete(false);
              })
            }
          >
            Sí, eliminar {table.name}
          </button>
        ) : (
          <button type="button" className="btn danger" onClick={() => setConfirmDelete(true)}>
            Eliminar mesa
          </button>
        )}
      </div>
    </section>
  );
}

function AddTable({ firstFree, run }: { firstFree: () => Pos; run: Run }) {
  const [name, setName] = useState('');
  const [multiple, setMultiple] = useState(false);
  const [kind, setKind] = useState<TableKind>('normal');

  const add = async () => {
    const { x, y } = firstFree();
    const ok = await run(() => api('POST', '/api/tables', { name: name.trim(), x, y, multiple, kind }), 'Mesa agregada');
    if (ok) {
      setName('');
      setMultiple(false);
      setKind('normal');
    }
  };

  return (
    <section className="admin-card" aria-label="Agregar mesa">
      <h2>Agregar mesa</h2>
      <label className="field">
        Nombre de la mesa
        <input value={name} placeholder="MESA 7" onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} />
        Múltiple
      </label>
      <KindSelect label="Tipo" value={kind} onChange={setKind} />
      <button type="button" className="btn primary" disabled={!name.trim()} onClick={() => void add()}>
        Agregar mesa
      </button>
    </section>
  );
}
