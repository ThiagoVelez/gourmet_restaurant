import type { FloorTable } from '../screens/FloorPlan';
import { formatCOP } from '@resto/shared';

/** startsAt is a local wall-clock "YYYY-MM-DDTHH:mm": show the time part as is. */
const timeOf = (startsAt: string) => startsAt.slice(11, 16);

export function TableTile({ table, onSelect }: { table: FloorTable; onSelect: (t: FloorTable) => void }) {
  const r = table.reservation;
  return (
    <button
      type="button"
      className={`tile estado-${table.state}`}
      style={{ gridColumn: table.x + 1, gridRow: table.y + 1 }}
      onClick={() => onSelect(table)}
    >
      <span className="tile-name">{table.name}</span>
      {table.total > 0 && <span className="tile-total">{formatCOP(table.total)}</span>}
      {r && (
        <span className={table.state === 'reservada' ? 'tile-res' : 'tile-res small'}>
          {r.name} · {timeOf(r.startsAt)}
        </span>
      )}
    </button>
  );
}
