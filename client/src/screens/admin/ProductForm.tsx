import { useState } from 'react';
import type { Modifier, PrinterTarget, Product, TaxKind } from '@resto/shared';
import { api } from '../../api';
import { isAmount, parseAmount } from '../../money';
import { adminError, TARGET_LABELS, TAX_LABELS } from './common';
import { PhotoField } from './PhotoField';
import type { MenuData } from './MenuAdmin';

/** Create/edit sheet for a product; once created it stays open to add a photo and modifiers. */
export function ProductForm({
  menu,
  productId,
  onClose,
  reload,
}: {
  menu: MenuData;
  productId: number | null;
  onClose: () => void;
  reload: () => void;
}) {
  const [id, setId] = useState(productId);
  const initial = menu.products.find((p) => p.id === productId);
  const product = menu.products.find((p) => p.id === id);
  const [name, setName] = useState(initial?.name ?? '');
  const [code, setCode] = useState(initial?.code ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [price, setPrice] = useState(initial ? String(initial.price) : '');
  const [taxKind, setTaxKind] = useState<TaxKind>(initial?.taxKind ?? 'impoconsumo');
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? menu.categories[0]?.id ?? 0);
  const [override, setOverride] = useState<PrinterTarget | ''>(initial?.targetOverride ?? '');
  const [available, setAvailable] = useState(initial?.available ?? true);
  const [favorite, setFavorite] = useState(initial?.favorite ?? false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const save = async () => {
    setError('');
    setInfo('');
    if (!isAmount(price)) {
      setError('Precio inválido');
      return;
    }
    const body = {
      categoryId,
      code: code.trim() || null,
      name: name.trim(),
      description,
      price: parseAmount(price),
      taxKind,
      available,
      favorite,
      targetOverride: override || null,
    };
    setBusy(true);
    try {
      if (id === null) {
        const created = await api<Product>('POST', '/api/products', body);
        setId(created.id);
        setInfo('Producto creado: ahora puedes agregar foto y modificadores');
        reload();
      } else {
        await api('PUT', `/api/products/${id}`, body);
        reload();
        onClose();
      }
    } catch (e) {
      setError(adminError(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      await api('DELETE', `/api/products/${id}`);
      reload();
      onClose();
    } catch (e) {
      setError(adminError(e));
      setConfirmDelete(false);
    } finally {
      setBusy(false);
    }
  };

  const title = id === null ? 'Nuevo producto' : (product?.name ?? name);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {info && <div className="info">{info}</div>}
        <label>
          Nombre
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Código (opcional)
          <input aria-label="Código" inputMode="numeric" placeholder="205" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        <label>
          Descripción
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label>
          Precio
          <input inputMode="numeric" placeholder="45.000" value={price} onChange={(e) => setPrice(e.target.value)} />
        </label>
        <label>
          Impuesto
          <select value={taxKind} onChange={(e) => setTaxKind(e.target.value as TaxKind)}>
            {(Object.keys(TAX_LABELS) as TaxKind[]).map((t) => (
              <option key={t} value={t}>
                {TAX_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Categoría
          <select value={categoryId} onChange={(e) => setCategoryId(Number(e.target.value))}>
            {menu.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Destino
          <select value={override} onChange={(e) => setOverride(e.target.value as PrinterTarget | '')}>
            <option value="">Según la categoría</option>
            {(Object.keys(TARGET_LABELS) as PrinterTarget[]).map((t) => (
              <option key={t} value={t}>
                {TARGET_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={available} onChange={(e) => setAvailable(e.target.checked)} />
          Disponible
        </label>
        <label className="check">
          <input type="checkbox" checked={favorite} onChange={(e) => setFavorite(e.target.checked)} />
          Favorito
        </label>
        {error && <div className="error" role="alert">{error}</div>}
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          Guardar
        </button>

        {id !== null && (
          <>
            <PhotoField
              label="Foto"
              url={product?.photoUrl ?? null}
              path={`/api/products/${id}/photo`}
              field="photo"
              onUploaded={reload}
            />
            <ModifierEditor
              productId={id}
              modifiers={menu.modifiers.filter((m) => m.productId === id)}
              reload={reload}
            />
            {confirmDelete ? (
              <button type="button" className="btn danger" disabled={busy} onClick={() => void remove()}>
                Sí, eliminar {product?.name ?? name}
              </button>
            ) : (
              <button type="button" className="btn danger" onClick={() => setConfirmDelete(true)}>
                Eliminar producto
              </button>
            )}
          </>
        )}
        <button type="button" className="link-btn" onClick={onClose}>
          Cerrar
        </button>
      </div>
    </div>
  );
}

function ModifierEditor({ productId, modifiers, reload }: { productId: number; modifiers: Modifier[]; reload: () => void }) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [error, setError] = useState('');

  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      reload();
      return true;
    } catch (e) {
      setError(adminError(e));
      return false;
    }
  };

  const add = async () => {
    if (price.trim() && !isAmount(price)) {
      setError('Precio inválido');
      return;
    }
    const ok = await run(() =>
      api('POST', `/api/products/${productId}/modifiers`, { name: name.trim(), price: parseAmount(price) }),
    );
    if (ok) {
      setName('');
      setPrice('');
    }
  };

  return (
    <fieldset className="modifier-list admin-modifiers">
      <legend>Modificadores</legend>
      {modifiers.map((m) => (
        <ModifierRow key={m.id} modifier={m} run={run} />
      ))}
      <div className="charge-row">
        <input aria-label="Nuevo modificador" placeholder="Ej: Sin cebolla" value={name} onChange={(e) => setName(e.target.value)} />
        <input
          aria-label="Precio del modificador"
          inputMode="numeric"
          placeholder="0"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        />
        <button type="button" className="btn" disabled={!name.trim()} onClick={() => void add()}>
          Agregar modificador
        </button>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
    </fieldset>
  );
}

function ModifierRow({ modifier: m, run }: { modifier: Modifier; run: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const [name, setName] = useState(m.name);
  const [price, setPrice] = useState(String(m.price));
  const path = `/api/products/${m.productId}/modifiers/${m.id}`;
  const changed = name !== m.name || price !== String(m.price);
  return (
    <div className="charge-row">
      <input aria-label={`Nombre de ${m.name}`} value={name} onChange={(e) => setName(e.target.value)} />
      <input
        aria-label={`Precio de ${m.name}`}
        inputMode="numeric"
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      {changed && (
        <button
          type="button"
          className="btn"
          disabled={!isAmount(price)}
          onClick={() => void run(() => api('PUT', path, { name: name.trim(), price: parseAmount(price) }))}
        >
          Guardar
        </button>
      )}
      <button type="button" className="btn danger" aria-label={`Quitar ${m.name}`} onClick={() => void run(() => api('DELETE', path))}>
        ✕
      </button>
    </div>
  );
}
