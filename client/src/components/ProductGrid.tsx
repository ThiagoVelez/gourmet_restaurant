import { useEffect, useRef } from 'react';
import { formatCOP } from '@resto/shared';
import type { MenuProduct } from '../state/search';

export const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE_PX = 10;

interface TileProps {
  product: MenuProduct;
  qty: number;
  onAdd: (p: MenuProduct) => void;
  onLongPress: (p: MenuProduct) => void;
}

function ProductTile({ product, qty, onAdd, onLongPress }: TileProps) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const fired = useRef(false);

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);

  return (
    <button
      type="button"
      className={`product-tile${product.available ? '' : ' agotado'}`}
      aria-label={product.name}
      disabled={!product.available}
      onPointerDown={(e) => {
        fired.current = false;
        origin.current = { x: e.clientX, y: e.clientY };
        cancel();
        timer.current = setTimeout(() => {
          timer.current = null;
          fired.current = true;
          onLongPress(product);
        }, LONG_PRESS_MS);
      }}
      onPointerMove={(e) => {
        if (Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > MOVE_TOLERANCE_PX) cancel();
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (fired.current) {
          fired.current = false; // the long-press already handled this touch
          return;
        }
        onAdd(product);
      }}
    >
      {product.photoUrl && <img className="product-photo" src={product.photoUrl} alt="" loading="lazy" />}
      <span className="product-name">{product.name}</span>
      <span className="product-price">{product.available ? formatCOP(product.price) : 'Agotado'}</span>
      {qty > 0 && <span className="qty-badge">{qty}</span>}
    </button>
  );
}

interface GridProps {
  products: MenuProduct[];
  qtyOf: (productId: number) => number;
  onAdd: (p: MenuProduct) => void;
  onLongPress: (p: MenuProduct) => void;
  className?: string;
  testId?: string;
}

export function ProductGrid({ products, qtyOf, onAdd, onLongPress, className = 'product-grid', testId }: GridProps) {
  return (
    <div className={className} data-testid={testId}>
      {products.map((p) => (
        <ProductTile key={p.id} product={p} qty={qtyOf(p.id)} onAdd={onAdd} onLongPress={onLongPress} />
      ))}
    </div>
  );
}
