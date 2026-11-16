import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { SendRequest } from '@resto/shared';
import { OrderScreen } from '../src/screens/OrderScreen';
import { FloorPlan } from '../src/screens/FloorPlan';
import { outbox, OutboxStorageError } from '../src/outbox';
import { installRejectionHandler, newRequestId } from '../src/state/draft';
import { searchProducts, type Menu } from '../src/state/search';

vi.mock('../src/state/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/state/session')>()),
  refreshShift: vi.fn(async () => {}),
}));
import { refreshShift } from '../src/state/session';

vi.mock('../src/realtime', () => ({
  useRealtime: () => {},
  useConnection: () => 'online',
  subscribeRealtime: () => () => {},
  onReconnect: () => () => {},
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const product = (id: number, categoryId: number, code: string | null, name: string, price: number, extra = {}) => ({
  id, categoryId, code, name, description: '', price, taxKind: 'impoconsumo', photoUrl: null, available: true,
  favorite: false, targetOverride: null, sort: 0, effectiveTarget: 'cocina', ...extra,
});

const menu = {
  categories: [
    { id: 1, name: 'Bebidas', sort: 0, target: 'bar', photoUrl: null },
    { id: 2, name: 'Asados al carbón', sort: 1, target: 'cocina', photoUrl: '/photos/asados.jpg' },
  ],
  products: [
    product(10, 1, '301', 'Piña colada', 18000),
    product(11, 1, '302', 'Limonada', 8000, { favorite: true }),
    product(12, 1, '303', 'Combo 205', 25000),
    product(13, 1, '304', 'Mojito', 20000, { available: false }),
    product(1, 2, '101', 'Churrasco', 38000),
    product(2, 2, '102', 'Churrasco término medio', 40000),
    product(3, 2, '205', 'Picada mixta', 45000),
  ],
  modifiers: [{ id: 7, productId: 1, name: 'queso', price: 3000 }],
};

const tables = [
  { id: 1, name: 'M1', x: 0, y: 0, multiple: false, kind: 'normal', active: true, state: 'libre', total: 0,
    accounts: [], reservation: null },
  { id: 2, name: 'M2', x: 1, y: 0, multiple: false, kind: 'normal', active: true, state: 'ocupada', total: 76000,
    accounts: [{ id: 20, name: null, status: 'abierta', total: 76000, openedBy: 3 }], reservation: null },
  { id: 3, name: 'Barra', x: 2, y: 0, multiple: true, kind: 'normal', active: true, state: 'ocupada', total: 0,
    accounts: [{ id: 30, name: 'Pedro', status: 'abierta', total: 0, openedBy: 3 }], reservation: null },
  { id: 4, name: 'M4', x: 3, y: 0, multiple: false, kind: 'normal', active: true, state: 'ocupada', total: 1000,
    accounts: [{ id: 40, name: null, status: 'abierta', total: 1000, openedBy: 3 }], reservation: null },
];

const account20 = {
  id: 20, tableId: 2, name: null, openedBy: 3, openedAt: '2026-11-16T12:00:00.000Z', status: 'abierta',
  parentAccountId: null, shiftId: 1, totals: { total: 76000, base: 70370, tax: 5630 },
  lines: [
    { id: 1, accountId: 20, productId: 1, name: 'Churrasco', unitPrice: 38000, taxKind: 'impoconsumo', qty: 2,
      note: 'bien asado', modifiers: [], target: 'cocina', addedBy: 3, sentAt: '2026-11-16T12:00:00.000Z', voided: false },
  ],
};

type Handler = (method: string, url: string, body: unknown) => Response | Promise<Response> | undefined;

function setup(path = '/mesas/1', extra: Handler = () => undefined) {
  localStorage.setItem('token', 't');
  localStorage.setItem('user', JSON.stringify({ id: 3, name: 'Ana', role: 'mesero' }));
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const custom = extra(method, url, body);
    if (custom) return custom;
    if (url === '/api/menu') return json(menu);
    if (url === '/api/floor') return json(tables);
    if (url === '/api/printers/status') return json({ cocina: 'ok', bar: 'ok' });
    if (url === '/api/accounts/20') return json(account20);
    return json({ error: 'NO' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  const Where = () => {
    const l = useLocation();
    return <div data-testid="where">{l.pathname + l.search}</div>;
  };
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/mesas" element={<Where />} />
        <Route path="/mesas/:tableId" element={<OrderScreen />} />
        <Route path="/mesas/:tableId/dividir" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  return fetchMock;
}

const user = () => userEvent.setup();
const tile = (name: string) => screen.findByRole('button', { name });
const search = () => screen.getByPlaceholderText('Buscar producto (nombre, categoría, código)');
const gridNames = () =>
  within(screen.getByTestId('product-grid'))
    .getAllByRole('button')
    .map((b) => b.getAttribute('aria-label'));

async function openAsados(u: ReturnType<typeof user>) {
  await u.click(await screen.findByRole('tab', { name: /Asados al carbón/ }));
}

function captureEnqueue() {
  const sent: SendRequest[] = [];
  vi.spyOn(outbox, 'enqueue').mockImplementation((r) => void sent.push(r));
  return sent;
}

describe('OrderScreen', () => {
  afterEach(() => vi.restoreAllMocks());

  it('tapping "Churrasco" twice → Enviar (2)', async () => {
    setup();
    const u = user();
    await openAsados(u);
    await u.click(await tile('Churrasco'));
    await u.click(await tile('Churrasco'));
    expect(screen.getByRole('button', { name: 'Enviar (2)' })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('draft:1:main')!)).toEqual([
      { productId: 1, qty: 2, note: '', modifierIds: [] },
    ]);
  });

  it('shows table name, favorites row and one category at a time; unavailable is not tappable', async () => {
    setup();
    expect(await screen.findByRole('heading', { name: /M1/ })).toBeTruthy();
    const favs = await screen.findByTestId('favorites');
    expect(within(favs).getByRole('button', { name: 'Limonada' })).toBeTruthy();
    expect(gridNames()).toEqual(['Piña colada', 'Limonada', 'Combo 205', 'Mojito']);
    expect((screen.getAllByRole('button', { name: 'Mojito' })[0] as HTMLButtonElement).disabled).toBe(true);
  });

  it('search "pina" finds "Piña colada"', async () => {
    setup();
    const u = user();
    await tile('Piña colada');
    await u.type(search(), 'pina');
    expect(gridNames()).toEqual(['Piña colada']);
  });

  it('search "asados" lists the products of category "Asados al carbón"', async () => {
    setup();
    const u = user();
    await tile('Piña colada');
    await u.type(search(), 'asados');
    expect(gridNames().sort()).toEqual(['Churrasco', 'Churrasco término medio', 'Picada mixta']);
  });

  it('search "205" puts the product with code 205 first', async () => {
    setup();
    const u = user();
    await tile('Piña colada');
    await u.type(search(), '205');
    expect(gridNames()).toEqual(['Picada mixta', 'Combo 205']);
  });

  it('search "chur term" matches "Churrasco término medio" (multi-word)', async () => {
    setup();
    const u = user();
    await tile('Piña colada');
    await u.type(search(), 'chur term');
    expect(gridNames()).toEqual(['Churrasco término medio']);
  });

  it('tapping a search result twice → Enviar (2) and the query stays; ✕ clears it', async () => {
    setup();
    const u = user();
    await tile('Piña colada');
    await u.type(search(), 'pina');
    await u.click(await tile('Piña colada'));
    await u.click(await tile('Piña colada'));
    expect(screen.getByRole('button', { name: 'Enviar (2)' })).toBeTruthy();
    expect((search() as HTMLInputElement).value).toBe('pina');
    await u.click(screen.getByRole('button', { name: 'Borrar búsqueda' }));
    expect((search() as HTMLInputElement).value).toBe('');
  });

  it('tapping Enviar enqueues one request and navigates to /mesas', async () => {
    const sent = captureEnqueue();
    setup();
    const u = user();
    await openAsados(u);
    await u.click(await tile('Churrasco'));
    await u.click(await tile('Churrasco'));
    await u.click(screen.getByRole('button', { name: 'Enviar (2)' }));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      tableId: 1,
      tableName: 'M1',
      lines: [{ productId: 1, qty: 2, note: '', modifierIds: [] }],
      restore: { multiple: false, accountName: null },
    });
    expect((await screen.findByTestId('where')).textContent).toBe('/mesas');
    expect(localStorage.getItem('draft:1:main')).toBeNull();
  });

  it('adding modifier "queso" in LineEditor sends its id', async () => {
    const sent = captureEnqueue();
    setup();
    const u = user();
    await openAsados(u);
    await u.click(await tile('Churrasco'));
    await u.click(screen.getByRole('button', { name: 'Editar Churrasco' }));
    const dialog = screen.getByRole('dialog', { name: 'Churrasco' });
    await u.click(within(dialog).getByRole('checkbox', { name: /queso/ }));
    await u.type(within(dialog).getByLabelText('Nota'), 'sin sal');
    await u.click(within(dialog).getByRole('button', { name: '+' }));
    await u.click(within(dialog).getByRole('button', { name: 'Listo' }));
    await u.click(screen.getByRole('button', { name: 'Enviar (2)' }));
    expect(sent[0].lines).toEqual([{ productId: 1, qty: 2, note: 'sin sal', modifierIds: [7] }]);
  });

  it('long-press on a product opens the LineEditor without adding', async () => {
    setup();
    await openAsados(user());
    const t = await tile('Churrasco');
    vi.useFakeTimers();
    try {
      t.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 }));
      vi.advanceTimersByTime(500);
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByRole('dialog', { name: 'Churrasco' })).toBeTruthy();
    await user().click(screen.getByRole('button', { name: 'Listo' }));
    expect(screen.getByRole('button', { name: 'Enviar (1)' })).toBeTruthy();
  });

  it('lines with a note are separate rows; a tap increments the plain line', async () => {
    const sent = captureEnqueue();
    setup();
    const u = user();
    await openAsados(u);
    await u.click(await tile('Churrasco'));
    await u.click(screen.getByRole('button', { name: 'Editar Churrasco' }));
    await u.type(screen.getByLabelText('Nota'), 'jugoso');
    await u.click(screen.getByRole('button', { name: 'Listo' }));
    await u.click(await tile('Churrasco'));
    await u.click(screen.getByRole('button', { name: 'Enviar (2)' }));
    expect(sent[0].lines).toEqual([
      { productId: 1, qty: 1, note: 'jugoso', modifierIds: [] },
      { productId: 1, qty: 1, note: '', modifierIds: [] },
    ]);
  });

  it('keeps the draft and stays when the order cannot be saved on the device', async () => {
    vi.spyOn(outbox, 'enqueue').mockImplementation(() => {
      throw new OutboxStorageError();
    });
    setup();
    const u = user();
    await openAsados(u);
    await u.click(await tile('Churrasco'));
    await u.click(screen.getByRole('button', { name: 'Enviar (1)' }));
    expect(await screen.findByText('No se pudo guardar el pedido en este dispositivo. Intenta de nuevo.')).toBeTruthy();
    expect(screen.queryByTestId('where')).toBeNull();
    expect(screen.getByRole('button', { name: 'Enviar (1)' })).toBeTruthy();
  });

  it('?nueva=<name> sends accountName and uses its own draft key', async () => {
    const sent = captureEnqueue();
    setup(`/mesas/3?nueva=${encodeURIComponent('Ana María')}`);
    const u = user();
    await u.click(await tile('Piña colada'));
    expect(localStorage.getItem('draft:3:new:Ana María')).not.toBeNull();
    await u.click(screen.getByRole('button', { name: 'Enviar (1)' }));
    expect(sent[0]).toMatchObject({ tableId: 3, tableName: 'Barra', accountName: 'Ana María' });
    expect(sent[0].accountId).toBeUndefined();
  });

  it('?cuenta=<id> shows sent lines and total, sends accountId', async () => {
    const sent = captureEnqueue();
    setup('/mesas/2?cuenta=20');
    const u = user();
    const sentBox = await screen.findByTestId('sent-lines');
    expect(await within(sentBox).findByText(/bien asado/)).toBeTruthy();
    expect(screen.getAllByText('$ 76.000').length).toBeGreaterThan(0);
    await u.click(await tile('Piña colada'));
    await u.click(screen.getByRole('button', { name: 'Enviar (1)' }));
    expect(sent[0]).toMatchObject({ tableId: 2, accountId: 20 });
  });

  it('a normal table loads its open account from the floor', async () => {
    setup('/mesas/2');
    expect(await within(await screen.findByTestId('sent-lines')).findByText(/bien asado/)).toBeTruthy();
  });

  it('Precuenta calls prebill and shows confirmation', async () => {
    const f = setup('/mesas/2', (m, url) => (m === 'POST' && url === '/api/accounts/20/prebill' ? json(account20) : undefined));
    const u = user();
    await u.click(await screen.findByRole('button', { name: 'Precuenta' }));
    expect(await screen.findByText('Precuenta enviada a caja')).toBeTruthy();
    expect(f.mock.calls.some(([url, init]) => url === '/api/accounts/20/prebill' && init?.method === 'POST')).toBe(true);
  });

  it('Dividir cuenta navigates to the split screen', async () => {
    setup('/mesas/2');
    const u = user();
    await u.click(await screen.findByRole('button', { name: 'Dividir cuenta' }));
    expect((await screen.findByTestId('where')).textContent).toBe('/mesas/2/dividir?cuenta=20');
  });

  it('Mover lists free and multiple tables and moves the account', async () => {
    let moved: unknown;
    setup('/mesas/2', (m, url, body) => {
      if (m === 'POST' && url === '/api/accounts/20/move') {
        moved = body;
        return json(account20);
      }
      return undefined;
    });
    const u = user();
    await u.click(await screen.findByRole('button', { name: 'Mover' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mover a' });
    expect(within(dialog).queryByRole('button', { name: 'M4' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Barra' })).toBeTruthy();
    await u.click(within(dialog).getByRole('button', { name: 'M1' }));
    expect((await screen.findByTestId('where')).textContent).toBe('/mesas');
    expect(moved).toEqual({ toTableId: 1 });
  });

  it('keeps draft on AGOTADO', async () => {
    flow('/mesas/1', json({ error: 'AGOTADO', products: ['Churrasco'] }, 409));
    const u = user();
    await openAsados(u);
    await u.click(await tile('Churrasco'));
    await u.click(await tile('Churrasco'));
    await u.click(screen.getByRole('button', { name: 'Enviar (2)' }));
    // Floor: the notice appears once the server refuses the order.
    expect(await screen.findByText('Agotado: Churrasco')).toBeTruthy();
    await waitFor(() => expect(outbox.pending()).toHaveLength(0));
    await u.click(await screen.findByRole('button', { name: /^M1/ }));
    expect(await screen.findByRole('button', { name: 'Enviar (2)' })).toBeTruthy();
    expect(screen.getByText('Agotado: Churrasco')).toBeTruthy();
  });

  it('any other rejection also restores the draft and says so', async () => {
    flow('/mesas/1', json({ error: 'DATOS_INVALIDOS' }, 400));
    const u = user();
    await openAsados(u);
    await u.click(await tile('Churrasco'));
    await u.click(screen.getByRole('button', { name: 'Enviar (1)' }));
    expect(await screen.findByText('Pedido rechazado (DATOS_INVALIDOS)')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('draft:1:main')!)).toEqual([
      { productId: 1, qty: 1, note: '', modifierIds: [] },
    ]);
  });

  it('CUENTA_CERRADA on a multiple-table account restores under new:<name>, reachable from the notice', async () => {
    flow('/mesas/3?cuenta=30', json({ error: 'CUENTA_CERRADA' }, 409));
    const u = user();
    await u.click(await tile('Piña colada'));
    await u.click(await screen.findByRole('button', { name: 'Enviar (1)' }));
    expect(await screen.findByText('Cuenta cerrada')).toBeTruthy();
    expect(screen.getByText('Pedido devuelto a Barra · Pedro')).toBeTruthy();
    expect(localStorage.getItem('draft:3:30')).toBeNull();
    expect(JSON.parse(localStorage.getItem('draft:3:new:Pedro')!)).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: 'Abrir Barra: Cuenta cerrada' }));
    expect(await screen.findByRole('button', { name: 'Enviar (1)' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Barra · Pedro' })).toBeTruthy();
  });

  it('CUENTA_CERRADA on a normal table restores under main', async () => {
    flow('/mesas/2?cuenta=20', json({ error: 'CUENTA_CERRADA' }, 409));
    const u = user();
    await u.click(await tile('Piña colada'));
    await u.click(await screen.findByRole('button', { name: 'Enviar (1)' }));
    expect(await screen.findByText('Pedido devuelto a M2')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('draft:2:main')!)).toHaveLength(1);
  });

  it('the multiple-table picker lists restored drafts', async () => {
    localStorage.setItem('draft:3:new:Pedro', JSON.stringify([{ productId: 10, qty: 1, note: '', modifierIds: [] }]));
    flow('/mesas', json({}));
    const u = user();
    await u.click(await screen.findByRole('button', { name: /^Barra/ }));
    await u.click(await screen.findByRole('button', { name: 'Pedro · borrador' }));
    expect(await screen.findByRole('button', { name: 'Enviar (1)' })).toBeTruthy();
  });

  it('TURNO_CERRADO restores the draft and refetches the shift', async () => {
    vi.mocked(refreshShift).mockClear();
    flow('/mesas/1', json({ error: 'TURNO_CERRADO' }, 409));
    const u = user();
    await u.click(await tile('Piña colada'));
    await u.click(await screen.findByRole('button', { name: 'Enviar (1)' }));
    expect(await screen.findByText('Turno cerrado')).toBeTruthy();
    expect(refreshShift).toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('draft:1:main')!)).toHaveLength(1);
  });

  it('a double tap on Enviar enqueues once', async () => {
    const sent = captureEnqueue();
    setup();
    const u = user();
    await u.click(await tile('Piña colada'));
    const b = await screen.findByRole('button', { name: 'Enviar (1)' });
    await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false));
    act(() => {
      b.click();
      b.click();
    });
    expect(sent).toHaveLength(1);
  });

  it('Enviar stays disabled until the table is known', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    setup('/mesas/1', (_m, url) => (url === '/api/floor' ? gate.then(() => json(tables)) : undefined));
    const u = user();
    await u.click(await tile('Piña colada'));
    const b = screen.getByRole('button', { name: 'Enviar (1)' }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    release();
    await waitFor(() => expect(b.disabled).toBe(false));
  });
});

/** Floor + order screen with the real outbox; POST /api/orders/send answers `sendResponse`. */
function flow(path: string, sendResponse: Response) {
  installRejectionHandler();
  localStorage.setItem('token', 't');
  localStorage.setItem('user', JSON.stringify({ id: 3, name: 'Ana', role: 'mesero' }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/orders/send' && init?.method === 'POST') return sendResponse.clone();
      if (url === '/api/menu') return json(menu);
      if (url === '/api/floor') return json(tables);
      if (url === '/api/printers/status') return json({ cocina: 'ok', bar: 'ok' });
      if (url === '/api/accounts/20') return json(account20);
      return json({ error: 'NO' }, 404);
    }),
  );
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/mesas" element={<FloorPlan />} />
        <Route path="/mesas/:tableId" element={<OrderScreen />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('searchProducts', () => {
  it('is accent-insensitive on both sides and empty for a blank query', () => {
    const m = menu as unknown as Menu;
    expect(searchProducts(m, 'PIÑA').map((p) => p.name)).toEqual(['Piña colada']);
    expect(searchProducts(m, 'carbon').length).toBe(3);
    expect(searchProducts(m, '   ')).toEqual([]);
  });
});

describe('newRequestId', () => {
  it('builds a v4 UUID without crypto.randomUUID (plain HTTP is not a secure context)', () => {
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => a.fill(0xab) });
    expect(newRequestId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
