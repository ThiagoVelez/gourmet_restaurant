import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  formatCOP,
  lineTotal,
  type Account,
  type DraftLine,
  type OrderLine,
  type Totals,
} from '@resto/shared';
import { api, ApiError } from '../api';
import { outbox } from '../outbox';
import { useRealtime } from '../realtime';
import { ProductGrid } from '../components/ProductGrid';
import { LineEditor } from '../components/LineEditor';
import { searchProducts, type Menu, type MenuProduct } from '../state/search';
import {
  accountKeyOf,
  addProduct,
  clearNotices,
  dismissNotice,
  draftKey,
  mergeLines,
  newRequestId,
  replaceLine,
  useDraft,
  useNotices,
  readDraft,
  writeDraft,
  type QueuedRequest,
} from '../state/draft';
import type { FloorTable } from './FloorPlan';

type AccountDetail = Account & { lines: OrderLine[]; totals: Totals };

const MENU_CACHE_KEY = 'menu.cache';
const FLOOR_CACHE_KEY = 'floor.cache';
const SAVE_ERROR = 'No se pudo guardar el pedido en este dispositivo. Intenta de nuevo.';

/** Last menu/floor seen, so the screen still works (and Enviar queues) while offline. */
function readCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function writeCache(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* cache is best effort */
  }
}

interface Editing {
  product: MenuProduct;
  line: DraftLine;
  /** Index in the draft, or null for a new line (long-press on a product). */
  index: number | null;
}

export function OrderScreen() {
  const navigate = useNavigate();
  const tableId = Number(useParams().tableId);
  const [params] = useSearchParams();
  const cuenta = params.get('cuenta');
  const accountId = cuenta !== null && Number.isInteger(Number(cuenta)) ? Number(cuenta) : undefined;
  const accountName = accountId === undefined ? params.get('nueva')?.trim() || undefined : undefined;
  const key = draftKey(tableId, accountKeyOf({ accountId, accountName }));

  const [lines, updateLines] = useDraft(key);
  const notices = useNotices().filter((n) => n.tableId === tableId);
  const [menu, setMenu] = useState<Menu | null>(() => readCache<Menu>(MENU_CACHE_KEY));
  const [floor, setFloor] = useState<FloorTable[] | null>(() => readCache<FloorTable[]>(FLOOR_CACHE_KEY));
  const [account, setAccount] = useState<AccountDetail | null>(null);
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const table = floor?.find((t) => t.id === tableId);
  const tableName = table?.name ?? `Mesa ${tableId}`;
  // A normal table (no ?cuenta / ?nueva) shows its open account, if any.
  const shownAccountId = accountId ?? (accountName === undefined ? table?.accounts[0]?.id : undefined);
  // A multiple table needs an account chosen or named from the floor plan.
  const needsAccount = !!table?.multiple && accountId === undefined && accountName === undefined;

  const loadMenu = useCallback(() => {
    api<Menu>('GET', '/api/menu').then((m) => {
      setMenu(m);
      writeCache(MENU_CACHE_KEY, m);
    }, () => {});
  }, []);
  const loadFloor = useCallback(() => {
    api<FloorTable[]>('GET', '/api/floor').then((f) => {
      setFloor(f);
      writeCache(FLOOR_CACHE_KEY, f);
    }, () => {});
  }, []);
  const loadAccount = useCallback(() => {
    if (shownAccountId === undefined) return setAccount(null);
    api<AccountDetail>('GET', `/api/accounts/${shownAccountId}`).then(setAccount, () => {});
  }, [shownAccountId]);

  useEffect(loadMenu, [loadMenu]);
  useEffect(loadFloor, [loadFloor]);
  useEffect(loadAccount, [loadAccount]);
  useRealtime(['menu'], loadMenu);
  useRealtime(['tables'], () => {
    loadFloor();
    loadAccount();
  });

  const products = useMemo(() => new Map((menu?.products ?? []).map((p) => [p.id, p])), [menu]);
  const qtyOf = (productId: number) => lines.reduce((s, l) => (l.productId === productId ? s + l.qty : s), 0);
  const count = lines.reduce((s, l) => s + l.qty, 0);
  const modifiersOf = (productId: number) => (menu?.modifiers ?? []).filter((m) => m.productId === productId);
  const draftLineTotal = (l: DraftLine) => {
    const p = products.get(l.productId);
    if (!p) return 0;
    const mods = modifiersOf(l.productId).filter((m) => l.modifierIds.includes(m.id));
    return lineTotal({ unitPrice: p.price, qty: l.qty, taxKind: p.taxKind, modifiers: mods });
  };

  const activeCategory = categoryId ?? menu?.categories[0]?.id ?? null;
  const searching = query.trim() !== '';
  const shown = menu
    ? searching
      ? searchProducts(menu, query)
      : menu.products.filter((p) => p.categoryId === activeCategory)
    : [];
  const favorites = menu?.products.filter((p) => p.favorite) ?? [];

  const add = (p: MenuProduct) => updateLines((ls) => addProduct(ls, p.id));
  const openNew = (p: MenuProduct) =>
    setEditing({ product: p, index: null, line: { productId: p.id, qty: 1, note: '', modifierIds: [] } });
  const openLine = (index: number) => {
    const line = lines[index];
    const product = products.get(line.productId);
    if (product) setEditing({ product, index, line });
  };
  const saveEdit = (line: DraftLine) => {
    if (!editing) return;
    const { index } = editing;
    updateLines((ls) => (index === null ? mergeLines(ls, [line]) : replaceLine(ls, index, line)));
    setEditing(null);
  };
  const removeEdit = () => {
    if (editing?.index != null) {
      const { index } = editing;
      updateLines((ls) => replaceLine(ls, index, null));
    }
    setEditing(null);
  };

  const sending = useRef(false);
  const send = () => {
    // Re-read the stored draft: a second tap before re-render must not queue the same lines again.
    const current = readDraft(key);
    if (sending.current || !table || current.length === 0) return;
    sending.current = true;
    const req: QueuedRequest = {
      requestId: newRequestId(),
      tableId,
      tableName: table.name,
      lines: current,
      restore: {
        multiple: table.multiple,
        accountName: accountName ?? table.accounts.find((a) => a.id === accountId)?.name ?? account?.name ?? null,
      },
    };
    if (accountId !== undefined) req.accountId = accountId;
    else if (accountName !== undefined) req.accountName = accountName;
    try {
      outbox.enqueue(req);
    } catch {
      sending.current = false;
      setError(SAVE_ERROR); // OutboxStorageError: the order is NOT queued; keep the draft.
      return;
    }
    writeDraft(key, []);
    clearNotices(tableId);
    navigate('/mesas');
  };

  const prebill = async () => {
    if (!account) return;
    setError('');
    try {
      await api('POST', `/api/accounts/${account.id}/prebill`);
      setInfo('Precuenta enviada a caja');
      loadAccount();
    } catch {
      setError('No se pudo enviar la precuenta');
    }
  };

  const moveTo = async (to: FloorTable) => {
    if (!account) return;
    try {
      await api('POST', `/api/accounts/${account.id}/move`, { toTableId: to.id });
      navigate('/mesas');
    } catch (err) {
      setMoving(false);
      setError(err instanceof ApiError && err.code === 'MESA_OCUPADA' ? 'La mesa ya está ocupada' : 'No se pudo mover la cuenta');
    }
  };
  const moveTargets = (floor ?? []).filter((t) => t.id !== tableId && (t.state === 'libre' || t.multiple));

  const accountLabel = accountName ?? account?.name ?? null;

  return (
    <div className="order">
      <header className="order-header">
        <button type="button" className="btn" aria-label="Volver" onClick={() => navigate('/mesas')}>
          ←
        </button>
        <h1>
          {tableName}
          {accountLabel ? ` · ${accountLabel}` : ''}
        </h1>
        <span className="order-total">{formatCOP(account?.totals.total ?? 0)}</span>
        <button type="button" className="btn primary" disabled={count === 0 || !table || needsAccount} onClick={send}>
          Enviar ({count})
        </button>
      </header>

      <div className="order-search">
        <input
          type="search"
          aria-label="Buscar producto"
          placeholder="Buscar producto (nombre, categoría, código)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button type="button" className="btn" aria-label="Borrar búsqueda" onClick={() => setQuery('')}>
            ✕
          </button>
        )}
      </div>

      <div className="order-body">
        {notices.map((n) => (
          <div key={n.id} className="banner danger notice">
            <span>{n.message}</span>
            {n.where && <span className="small">{n.where}</span>}
            <button type="button" className="btn" aria-label="Cerrar aviso" onClick={() => dismissNotice(n.id)}>
              ✕
            </button>
          </div>
        ))}
        {needsAccount && <div className="error">Elige o crea una cuenta desde el plano de mesas.</div>}
        {error && <div className="error" role="alert">{error}</div>}
        {info && <div className="info">{info}</div>}

        {!searching && favorites.length > 0 && (
          <section>
            <h2>★ Favoritos</h2>
            <ProductGrid
              className="product-row"
              testId="favorites"
              products={favorites}
              qtyOf={qtyOf}
              onAdd={add}
              onLongPress={openNew}
            />
          </section>
        )}

        {!searching && (
          <div className="category-tabs" role="tablist">
            {menu?.categories.map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={c.id === activeCategory}
                className={`category-tab${c.id === activeCategory ? ' active' : ''}`}
                onClick={() => setCategoryId(c.id)}
              >
                {c.photoUrl && <img className="category-photo" src={c.photoUrl} alt="" loading="lazy" />}
                <span>{c.name}</span>
              </button>
            ))}
          </div>
        )}

        <ProductGrid testId="product-grid" products={shown} qtyOf={qtyOf} onAdd={add} onLongPress={openNew} />
        {searching && shown.length === 0 && <p className="muted">Sin resultados</p>}

        {lines.length > 0 && (
          <section className="draft">
            <h2>Por enviar</h2>
            {lines.map((l, i) => {
              const name = products.get(l.productId)?.name ?? `Producto ${l.productId}`;
              const mods = modifiersOf(l.productId).filter((m) => l.modifierIds.includes(m.id));
              return (
                <div key={i} className="draft-line">
                  <button type="button" className="draft-line-main" onClick={() => openLine(i)}>
                    <span>
                      {l.qty} × {name}
                    </span>
                    {mods.length > 0 && <span className="muted small">{mods.map((m) => m.name).join(', ')}</span>}
                    {l.note && <span className="muted small">{l.note}</span>}
                    <span>{formatCOP(draftLineTotal(l))}</span>
                  </button>
                  {products.has(l.productId) ? (
                    <button type="button" className="btn" aria-label={`Editar ${name}`} onClick={() => openLine(i)}>
                      ⋯
                    </button>
                  ) : (
                    // The product no longer exists in the menu: the line can only be removed.
                    <button
                      type="button"
                      className="btn danger"
                      aria-label={`Quitar ${name}`}
                      onClick={() => updateLines((ls) => replaceLine(ls, i, null))}
                    >
                      ✕
                    </button>
                  )}
                </div>
              );
            })}
          </section>
        )}

        {account && (
          <section className="sent" data-testid="sent-lines">
            <h2>Enviado</h2>
            {account.lines.map((l) => (
              <div key={l.id} className={`sent-line${l.voided ? ' voided' : ''}`}>
                <span>
                  {l.qty} × {l.name}
                  {l.modifiers.length > 0 && ` (${l.modifiers.map((m) => m.name).join(', ')})`}
                  {l.note && ` — ${l.note}`}
                  {l.voided && ' (anulado)'}
                </span>
                <span>{formatCOP(lineTotal(l))}</span>
              </div>
            ))}
            <div className="sent-line total">
              <span>Total</span>
              <span>{formatCOP(account.totals.total)}</span>
            </div>
            <div className="order-actions">
              <button type="button" className="btn" onClick={() => void prebill()}>
                Precuenta
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => navigate(`/mesas/${tableId}/dividir?cuenta=${account.id}`)}
              >
                Dividir cuenta
              </button>
              <button type="button" className="btn" onClick={() => setMoving(true)}>
                Mover
              </button>
            </div>
          </section>
        )}
      </div>

      {editing && (
        <LineEditor
          product={editing.product}
          modifiers={modifiersOf(editing.product.id)}
          line={editing.line}
          existing={editing.index !== null}
          onSave={saveEdit}
          onRemove={removeEdit}
          onClose={() => setEditing(null)}
        />
      )}

      {moving && (
        <div className="sheet-backdrop" onClick={() => setMoving(false)}>
          <div className="sheet" role="dialog" aria-label="Mover a" onClick={(e) => e.stopPropagation()}>
            <h2>Mover a</h2>
            {moveTargets.length === 0 && <p className="muted">No hay mesas libres</p>}
            {moveTargets.map((t) => (
              <button key={t.id} type="button" className="btn" onClick={() => void moveTo(t)}>
                {t.name}
              </button>
            ))}
            <button type="button" className="link-btn" onClick={() => setMoving(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
