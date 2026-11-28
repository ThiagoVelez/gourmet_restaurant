import { useState } from 'react';
import { formatCOP, lineTotal, type DraftLine, type Modifier } from '@resto/shared';
import type { MenuProduct } from '../state/search';

interface Props {
  product: MenuProduct;
  modifiers: Modifier[];
  line: DraftLine;
  /** True when editing a line already in the draft (shows "Quitar"). */
  existing: boolean;
  onSave: (line: DraftLine) => void;
  onRemove: () => void;
  onClose: () => void;
}

export function LineEditor({ product, modifiers, line, existing, onSave, onRemove, onClose }: Props) {
  const [qty, setQty] = useState(line.qty);
  const [note, setNote] = useState(line.note);
  const [ids, setIds] = useState<number[]>(() =>
    // Drop modifiers that were deleted from the menu (a restored order may still carry them).
    line.modifierIds.filter((id) => modifiers.some((m) => m.id === id)),
  );

  const toggle = (id: number) => setIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const total = lineTotal({
    unitPrice: product.price,
    qty,
    taxKind: product.taxKind,
    modifiers: modifiers.filter((m) => ids.includes(m.id)),
  });

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={product.name} onClick={(e) => e.stopPropagation()}>
        <h2>{product.name}</h2>
        <div className="qty-row">
          <button type="button" className="btn" aria-label="−" disabled={qty <= 1} onClick={() => setQty(qty - 1)}>
            −
          </button>
          <span className="qty-value" aria-label="Cantidad">{qty}</span>
          <button type="button" className="btn" aria-label="+" onClick={() => setQty(qty + 1)}>
            +
          </button>
        </div>
        <label>
          Nota
          <textarea value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </label>
        {modifiers.length > 0 && (
          <fieldset className="modifier-list">
            <legend>Modificadores</legend>
            {modifiers.map((m) => (
              <label key={m.id} className="check">
                <input type="checkbox" checked={ids.includes(m.id)} onChange={() => toggle(m.id)} />
                {m.price > 0 ? `${m.name} (+${formatCOP(m.price)})` : m.name}
              </label>
            ))}
          </fieldset>
        )}
        <div className="line-total">Total: {formatCOP(total)}</div>
        <button
          type="button"
          className="btn primary"
          onClick={() => onSave({ productId: product.id, qty, note: note.trim(), modifierIds: ids })}
        >
          Listo
        </button>
        {existing && (
          <button type="button" className="btn danger" onClick={onRemove}>
            Quitar
          </button>
        )}
        <button type="button" className="link-btn" onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
