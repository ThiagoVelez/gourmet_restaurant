import { useCallback, useEffect, useState } from 'react';
import { formatCOP, type Category, type Modifier, type PrinterTarget, type Product } from '@resto/shared';
import { api } from '../../api';
import { useRealtime } from '../../realtime';
import { AdminTopbar } from './AdminHome';
import { adminError, TARGET_LABELS } from './common';
import { PhotoField } from './PhotoField';
import { ProductForm } from './ProductForm';

export interface MenuData {
  categories: Category[];
  products: Product[];
  modifiers: Modifier[];
}

type Editing = { kind: 'product' | 'category'; id: number | null } | null;

export function MenuAdmin() {
  const [menu, setMenu] = useState<MenuData | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api<MenuData>('GET', '/api/menu').then(setMenu, (e) => setError(adminError(e)));
  }, []);
  useEffect(load, [load]);
  useRealtime(['menu'], load);

  const toggleAvailable = async (p: Product) => {
    setError('');
    try {
      await api('PUT', `/api/products/${p.id}`, { available: !p.available });
      load();
    } catch (e) {
      setError(adminError(e));
    }
  };

  const close = () => setEditing(null);

  return (
    <div className="screen admin-menu">
      <AdminTopbar title="Menú" />
      {error && <div className="error" role="alert">{error}</div>}
      <div className="order-actions">
        <button type="button" className="btn" onClick={() => setEditing({ kind: 'category', id: null })}>
          Nueva categoría
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!menu?.categories.length}
          onClick={() => setEditing({ kind: 'product', id: null })}
        >
          Nuevo producto
        </button>
      </div>
      {menu?.categories.length === 0 && <p className="muted">Crea una categoría para empezar</p>}

      {menu?.categories.map((c) => (
        <section key={c.id} className="admin-card" aria-label={c.name}>
          <div className="admin-card-head">
            {c.photoUrl && <img className="category-photo" src={c.photoUrl} alt="" />}
            <h2>{c.name}</h2>
            <span className="muted small">{TARGET_LABELS[c.target]}</span>
            <button
              type="button"
              className="btn"
              aria-label={`Editar categoría ${c.name}`}
              onClick={() => setEditing({ kind: 'category', id: c.id })}
            >
              Editar
            </button>
          </div>
          {menu.products
            .filter((p) => p.categoryId === c.id)
            .map((p) => (
              <div key={p.id} className={`admin-row${p.available ? '' : ' agotado'}`}>
                {p.photoUrl && <img className="category-photo" src={p.photoUrl} alt="" />}
                <span className="admin-row-main">
                  {p.favorite && '★ '}
                  {p.code && `${p.code} · `}
                  {p.name}
                  <span className="muted"> · {formatCOP(p.price)}</span>
                </span>
                <label className="check small">
                  <input
                    type="checkbox"
                    aria-label={`Disponible ${p.name}`}
                    checked={p.available}
                    onChange={() => void toggleAvailable(p)}
                  />
                  Disponible
                </label>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Editar ${p.name}`}
                  onClick={() => setEditing({ kind: 'product', id: p.id })}
                >
                  Editar
                </button>
              </div>
            ))}
        </section>
      ))}

      {menu && editing?.kind === 'product' && (
        <ProductForm menu={menu} productId={editing.id} onClose={close} reload={load} />
      )}
      {menu && editing?.kind === 'category' && (
        <CategoryForm category={menu.categories.find((c) => c.id === editing.id) ?? null} onClose={close} reload={load} />
      )}
    </div>
  );
}

function CategoryForm({ category, onClose, reload }: { category: Category | null; onClose: () => void; reload: () => void }) {
  const [name, setName] = useState(category?.name ?? '');
  const [sort, setSort] = useState(String(category?.sort ?? 0));
  const [target, setTarget] = useState<PrinterTarget>(category?.target ?? 'cocina');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      reload();
      onClose();
    } catch (e) {
      setError(adminError(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const body = { name: name.trim(), sort: Number.parseInt(sort, 10) || 0, target };
    return run(() =>
      category ? api('PUT', `/api/categories/${category.id}`, body) : api('POST', '/api/categories', body),
    );
  };

  const title = category ? category.name : 'Nueva categoría';
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        <label>
          Nombre
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Orden
          <input inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value)} />
        </label>
        <label>
          Destino
          <select value={target} onChange={(e) => setTarget(e.target.value as PrinterTarget)}>
            {(Object.keys(TARGET_LABELS) as PrinterTarget[]).map((t) => (
              <option key={t} value={t}>
                {TARGET_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        {category && (
          <PhotoField
            label="Foto"
            url={category.photoUrl}
            path={`/api/categories/${category.id}/photo`}
            field="photo"
            onUploaded={reload}
          />
        )}
        {error && <div className="error" role="alert">{error}</div>}
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          Guardar
        </button>
        {category && !confirmDelete && (
          <button type="button" className="btn danger" onClick={() => setConfirmDelete(true)}>
            Eliminar categoría
          </button>
        )}
        {category && confirmDelete && (
          <button
            type="button"
            className="btn danger"
            disabled={busy}
            onClick={() => void run(() => api('DELETE', `/api/categories/${category.id}`))}
          >
            Sí, eliminar {category.name}
          </button>
        )}
        <button type="button" className="link-btn" onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
