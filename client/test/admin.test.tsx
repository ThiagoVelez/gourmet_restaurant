import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { App } from '../src/App';

const session = vi.hoisted(() => ({ role: 'admin' as 'admin' | 'dueno' | 'mesero' }));
vi.mock('../src/state/session', () => ({
  useSession: () => ({
    user: { id: 1, name: 'Admin', role: session.role },
    shift: { id: 1, openedBy: 1, openedAt: '2026-11-16T12:00:00.000Z', closedAt: null, closedBy: null, cashBase: 0 },
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('../src/realtime', () => ({
  useRealtime: () => {},
  useConnection: () => 'online',
  subscribeRealtime: () => () => {},
  onReconnect: () => () => {},
}));

vi.mock('qrcode', () => ({ toDataURL: async (text: string) => `data:image/png;base64,${btoa(text)}` }));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const menu = {
  categories: [
    { id: 1, name: 'Platos fuertes', sort: 0, target: 'cocina', photoUrl: null },
    { id: 2, name: 'Bebidas', sort: 1, target: 'bar', photoUrl: null },
  ],
  products: [
    {
      id: 11, categoryId: 2, code: null, name: 'Cerveza', description: '', price: 9000, taxKind: 'impoconsumo',
      photoUrl: null, available: true, favorite: false, targetOverride: null, sort: 0, effectiveTarget: 'bar',
    },
  ],
  modifiers: [{ id: 5, productId: 11, name: 'Michelada', price: 2000 }],
};

const floorTable = (id: number, name: string, x: number, y: number) => ({
  id, name, x, y, multiple: false, kind: 'normal', active: true, state: 'libre', total: 0, accounts: [], reservation: null,
});

const users = [
  { id: 1, name: 'Admin', role: 'admin', username: 'admin', active: true },
  { id: 2, name: 'Dueña', role: 'dueno', username: 'duena', active: true },
  { id: 3, name: 'Ana', role: 'mesero', active: true },
];

const summary = {
  total: 250000, base: 231481, tax: 18519, tips: 20000, accounts: 3, avgTicket: 83333,
  byWaiter: [{ waiterId: 3, name: 'Ana', total: 250000, tips: 20000, accounts: 3 }],
  byProduct: [], byCategory: [],
  byMethod: { efectivo: 150000, tarjeta: 120000, transferencia: 0 },
  courtesy: { accounts: 0, total: 0 },
  cashBase: 100000, expectedCash: 250000,
  pendingDomicilios: [{ name: 'Domicilio Pedro', total: 35000 }],
};

type Handler = (method: string, url: string, body: unknown) => Response | undefined;

function mockFetch(extra: Handler = () => undefined) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    const custom = extra(method, url, body);
    if (custom) return custom;
    if (url === '/api/menu') return json(menu);
    if (url === '/api/floor') return json([floorTable(1, 'MESA 1', 0, 0), floorTable(2, 'MESA 2', 1, 0)]);
    if (url === '/api/printers/status') return json({ cocina: 'ok', bar: 'sin_conexion' });
    if (url === '/api/printers') {
      if (method === 'PUT') return json({ id: 1, ...(body as object) });
      return json([{ id: 1, name: 'Cocina', target: 'cocina', host: '192.168.1.50', port: 9100 }]);
    }
    if (url === '/api/users') {
      if (method === 'POST') return json({ id: 7, name: 'Santiago', role: 'mesero', active: true, pin: '4821' }, 201);
      return json(users);
    }
    if (/^\/api\/users\/\d+\/reset-pin$/.test(url)) return json({ pin: '1357' });
    if (/^\/api\/users\/\d+\/print-pin$/.test(url)) return json({ ok: true });
    if (url === '/api/shift') return json({ shift: { id: 1, openedBy: 1, openedAt: '2026-11-16T12:00:00.000Z', closedAt: null, closedBy: null, cashBase: 100000 } });
    if (url === '/api/server-info') return json({ urls: ['http://192.168.1.10'] });
    if (url === '/api/restaurant') {
      const info = { name: 'Gourmet', nit: '900.123.456-7', address: 'Calle 10 # 5-20', phone: '3001234567', footer: '¡Gracias!', logoUrl: null };
      return json(method === 'PUT' ? { ...info, ...(body as object) } : info);
    }
    if (method === 'POST' && url === '/api/products') return json({ ...menu.products[0], id: 12, ...(body as object) }, 201);
    if (/\/photo$/.test(url)) return json({ ...menu.products[0], photoUrl: '/photos/p11.jpg' });
    if (url === '/api/tables/layout') return json({ ok: true });
    if (url === '/api/tables' && method === 'POST') return json({ id: 3, ...(body as object), active: true }, 201);
    return json({ error: 'NO' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const calls = (f: ReturnType<typeof mockFetch>, method: string, url: string) =>
  f.mock.calls
    .filter(([u, init]) => u === url && (init?.method ?? 'GET') === method)
    .map(([, init]) => (typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body));

function setup(path: string, extra?: Handler, role: typeof session.role = 'admin') {
  session.role = role;
  localStorage.setItem('token', 't');
  const fetchMock = mockFetch(extra);
  const Where = () => {
    const l = useLocation();
    return <div data-testid="where">{l.pathname}</div>;
  };
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/mesas" element={<Where />} />
        <Route path="*" element={<App />} />
      </Routes>
    </MemoryRouter>,
  );
  return fetchMock;
}

const user = () => userEvent.setup();

describe('Admin access', () => {
  it('a mesero navigating to /admin is redirected to /mesas', async () => {
    setup('/admin', undefined, 'mesero');
    expect((await screen.findByTestId('where')).textContent).toBe('/mesas');
  });

  it('the admin home lists every section', async () => {
    setup('/admin');
    for (const name of ['Menú', 'Mesas', 'Impresoras', 'Usuarios', 'Turno', 'Datos del restaurante']) {
      expect(await screen.findByRole('link', { name })).toBeTruthy();
    }
  });
});

describe('MenuAdmin', () => {
  it('creating a product posts the price as an integer from "45.000"', async () => {
    const u = user();
    const f = setup('/admin/menu');
    await screen.findByText('Platos fuertes');
    await u.click(screen.getByRole('button', { name: 'Nuevo producto' }));
    const dialog = screen.getByRole('dialog', { name: 'Nuevo producto' });
    await u.type(within(dialog).getByLabelText('Nombre'), 'Churrasco');
    await u.type(within(dialog).getByLabelText('Precio'), '45.000');
    await u.selectOptions(within(dialog).getByLabelText('Impuesto'), 'iva');
    await u.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/products')).toHaveLength(1));
    expect(calls(f, 'POST', '/api/products')[0]).toEqual({
      categoryId: 1, code: null, name: 'Churrasco', description: '', price: 45000, taxKind: 'iva',
      available: true, favorite: false, targetOverride: null,
    });
  });

  it('sends the product code when creating and editing, and shows it in the list', async () => {
    const u = user();
    const f = setup('/admin/menu', (m, url) => (m === 'PUT' && url === '/api/products/11' ? json({ ...menu.products[0], code: '205' }) : undefined));
    await u.click(await screen.findByRole('button', { name: 'Nuevo producto' }));
    let dialog = screen.getByRole('dialog', { name: 'Nuevo producto' });
    await u.type(within(dialog).getByLabelText('Código'), ' 205 ');
    await u.type(within(dialog).getByLabelText('Nombre'), 'Churrasco');
    await u.type(within(dialog).getByLabelText('Precio'), '45000');
    await u.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/products')[0]).toMatchObject({ code: '205', price: 45000 }));
    await u.click(within(dialog).getByRole('button', { name: 'Cerrar' }));

    await u.click(screen.getByRole('button', { name: 'Editar Cerveza' }));
    dialog = screen.getByRole('dialog', { name: 'Cerveza' });
    await u.type(within(dialog).getByLabelText('Código'), '205');
    await u.click(within(dialog).getAllByRole('button', { name: 'Guardar' })[0]);
    await waitFor(() => expect(calls(f, 'PUT', '/api/products/11')[0]).toMatchObject({ code: '205' }));
  });

  it('shows the code before the name in the product row', async () => {
    setup('/admin/menu', (m, url) =>
      url === '/api/menu' ? json({ ...menu, products: [{ ...menu.products[0], code: '205' }] }) : undefined,
    );
    expect(await screen.findByText(/205 · Cerveza/)).toBeTruthy();
  });

  it('a repeated code shows CODIGO_REPETIDO in Spanish', async () => {
    const u = user();
    setup('/admin/menu', (m, url) =>
      m === 'POST' && url === '/api/products' ? json({ error: 'CODIGO_REPETIDO' }, 409) : undefined,
    );
    await u.click(await screen.findByRole('button', { name: 'Nuevo producto' }));
    const dialog = screen.getByRole('dialog', { name: 'Nuevo producto' });
    await u.type(within(dialog).getByLabelText('Código'), '205');
    await u.type(within(dialog).getByLabelText('Nombre'), 'Churrasco');
    await u.type(within(dialog).getByLabelText('Precio'), '45000');
    await u.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Ya existe un producto con ese código');
  });

  it('labels taxes and destinations in Spanish', async () => {
    const u = user();
    setup('/admin/menu');
    await u.click(await screen.findByRole('button', { name: 'Nuevo producto' }));
    const dialog = screen.getByRole('dialog', { name: 'Nuevo producto' });
    const taxes = within(within(dialog).getByLabelText('Impuesto')).getAllByRole('option').map((o) => o.textContent);
    expect(taxes).toEqual(['Impoconsumo 8 %', 'IVA 19 %', 'Exento']);
    const dest = within(within(dialog).getByLabelText('Destino')).getAllByRole('option').map((o) => o.textContent);
    expect(dest).toEqual(['Según la categoría', 'Cocina', 'Bar / Caja']);
  });

  it('uploads a product photo as multipart field "photo"', async () => {
    const f = setup('/admin/menu');
    fireEvent.click(await screen.findByRole('button', { name: 'Editar Cerveza' }));
    const dialog = screen.getByRole('dialog', { name: 'Cerveza' });
    const input = within(dialog).getByLabelText('Foto') as HTMLInputElement;
    expect(input.getAttribute('accept')).toBe('image/*');
    expect(input.getAttribute('capture')).toBe('environment');
    const file = new File(['x'], 'foto.jpg', { type: 'image/jpeg' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(calls(f, 'POST', '/api/products/11/photo')).toHaveLength(1));
    const [, init] = f.mock.calls.find(([u]) => u === '/api/products/11/photo')!;
    expect((init!.body as FormData).get('photo')).toBe(file);
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer t');
  });

  it('adds a modifier to an existing product', async () => {
    const u = user();
    const f = setup('/admin/menu', (m, url) => (m === 'POST' && url === '/api/products/11/modifiers' ? json({ id: 6 }, 201) : undefined));
    await u.click(await screen.findByRole('button', { name: 'Editar Cerveza' }));
    const dialog = screen.getByRole('dialog', { name: 'Cerveza' });
    expect(within(dialog).getByDisplayValue('Michelada')).toBeTruthy();
    await u.type(within(dialog).getByLabelText('Nuevo modificador'), 'Limón');
    await u.type(within(dialog).getByLabelText('Precio del modificador'), '1.000');
    await u.click(within(dialog).getByRole('button', { name: 'Agregar modificador' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/products/11/modifiers')).toEqual([{ name: 'Limón', price: 1000 }]));
  });
});

describe('TablesAdmin', () => {
  it('moving a table with the arrows saves only the moved table', async () => {
    const u = user();
    const f = setup('/admin/mesas');
    await u.click(await screen.findByRole('button', { name: 'MESA 2' }));
    await u.click(screen.getByRole('button', { name: 'Mover abajo' }));
    await u.click(screen.getByRole('button', { name: 'Guardar posiciones' }));
    await waitFor(() => expect(calls(f, 'PUT', '/api/tables/layout')).toEqual([[{ id: 2, x: 1, y: 1 }]]));
  });

  it('dragging a table snaps it to the grid cell under the pointer', async () => {
    const u = user();
    const f = setup('/admin/mesas');
    const tile = await screen.findByRole('button', { name: 'MESA 1' });
    // jsdom has no PointerEvent: without it fireEvent drops clientX/clientY.
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    });
    const grid = tile.parentElement!;
    // 6 columns x 4 rows of 80px.
    grid.getBoundingClientRect = () => ({ left: 0, top: 0, width: 480, height: 320, right: 480, bottom: 320, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(tile, { pointerId: 1, clientX: 40, clientY: 40 });
    fireEvent.pointerMove(tile, { pointerId: 1, clientX: 250, clientY: 170 });
    fireEvent.pointerUp(tile, { pointerId: 1 });
    await u.click(screen.getByRole('button', { name: 'Guardar posiciones' }));
    await waitFor(() => expect(calls(f, 'PUT', '/api/tables/layout')).toEqual([[{ id: 1, x: 3, y: 2 }]]));
  });

  it('adds a table in the first free cell', async () => {
    const u = user();
    const f = setup('/admin/mesas');
    await screen.findByRole('button', { name: 'MESA 1' });
    await u.type(screen.getByLabelText('Nombre de la mesa'), 'Domicilios');
    await u.selectOptions(screen.getByLabelText('Tipo'), 'domicilio_por_pagar');
    await u.click(screen.getByLabelText('Múltiple'));
    await u.click(screen.getByRole('button', { name: 'Agregar mesa' }));
    await waitFor(() =>
      expect(calls(f, 'POST', '/api/tables')).toEqual([
        { name: 'Domicilios', x: 2, y: 0, multiple: true, kind: 'domicilio_por_pagar' },
      ]),
    );
  });
});

describe('PrintersAdmin', () => {
  it('saves the kitchen printer and shows live status', async () => {
    const u = user();
    const f = setup('/admin/impresoras');
    const cocina = await screen.findByRole('region', { name: 'Cocina' });
    const bar = screen.getByRole('region', { name: 'Bar / Caja' });
    expect(await within(bar).findByText('Sin conexión')).toBeTruthy();
    const host = within(cocina).getByLabelText('Dirección IP');
    await waitFor(() => expect((host as HTMLInputElement).value).toBe('192.168.1.50'));
    await u.clear(host);
    await u.type(host, '192.168.1.60');
    await u.click(within(cocina).getByRole('button', { name: 'Guardar' }));
    await waitFor(() =>
      expect(calls(f, 'PUT', '/api/printers')).toEqual([{ target: 'cocina', name: 'Cocina', host: '192.168.1.60', port: 9100 }]),
    );
  });
});

describe('UsersAdmin', () => {
  it('registering waiter "Santiago" posts only the name and shows the PIN once', async () => {
    const u = user();
    const f = setup('/admin/usuarios');
    await screen.findByText('Ana');
    expect(screen.getAllByText('Administrador / Cajero').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Nuevo administrador' })).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Registrar mesero' }));
    await u.type(screen.getByLabelText('Nombre del mesero'), 'Santiago');
    await u.click(screen.getByRole('button', { name: 'Registrar' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/users')).toEqual([{ name: 'Santiago', role: 'mesero' }]));
    expect((await screen.findByTestId('pin-show')).textContent).toBe('Entrégale este PIN a Santiago: 4821');
    await u.click(screen.getByRole('button', { name: 'Imprimir' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/users/7/print-pin')).toEqual([{ pin: '4821' }]));
    await u.click(screen.getByRole('button', { name: 'Listo' }));
    expect(screen.queryByTestId('pin-show')).toBeNull();
  });

  it('Nuevo PIN asks for confirmation and shows the new PIN', async () => {
    const u = user();
    const f = setup('/admin/usuarios');
    await u.click(await screen.findByRole('button', { name: 'Nuevo PIN para Ana' }));
    const dialog = screen.getByRole('dialog', { name: '¿Generar un PIN nuevo para Ana? El anterior dejará de funcionar.' });
    await u.click(within(dialog).getByRole('button', { name: 'Generar PIN' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/users/3/reset-pin')).toHaveLength(1));
    expect((await screen.findByTestId('pin-show')).textContent).toBe('Entrégale este PIN a Ana: 1357');
  });

  it('Desactivar asks for confirmation before deactivating', async () => {
    const u = user();
    const f = setup('/admin/usuarios', (m, url) => (m === 'PUT' && url === '/api/users/3' ? json({ ...users[2], active: false }) : undefined));
    await u.click(await screen.findByRole('button', { name: 'Desactivar Ana' }));
    const dialog = screen.getByRole('dialog', { name: '¿Desactivar a Ana? Ya no podrá entrar.' });
    expect(calls(f, 'PUT', '/api/users/3')).toHaveLength(0);
    await u.click(within(dialog).getByRole('button', { name: 'Desactivar' }));
    await waitFor(() => expect(calls(f, 'PUT', '/api/users/3')).toEqual([{ active: false }]));
  });

  it('only the dueño can create administrators', async () => {
    const u = user();
    const f = setup('/admin/usuarios', (m, url) =>
      m === 'POST' && url === '/api/users' ? json({ id: 8, name: 'Luis', role: 'admin', username: 'luis', active: true }, 201) : undefined,
    'dueno');
    await u.click(await screen.findByRole('button', { name: 'Nuevo administrador' }));
    await u.type(screen.getByLabelText('Nombre del administrador'), 'Luis');
    await u.type(screen.getByLabelText('Usuario'), 'luis');
    await u.type(screen.getByLabelText('Contraseña'), 'secreta');
    await u.click(screen.getByRole('button', { name: 'Crear administrador' }));
    await waitFor(() =>
      expect(calls(f, 'POST', '/api/users')).toEqual([{ name: 'Luis', role: 'admin', username: 'luis', password: 'secreta' }]),
    );
  });
});

describe('ShiftAdmin', () => {
  it('close shift rejected with MESAS_ABIERTAS lists the open tables', async () => {
    const u = user();
    setup('/admin/turno', (m, url) =>
      m === 'POST' && url === '/api/shift/close' ? json({ error: 'MESAS_ABIERTAS', tables: ['MESA 5', 'Barra'] }, 409) : undefined,
    );
    await u.click(await screen.findByRole('button', { name: 'Cerrar turno' }));
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cerrar turno' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Mesas abiertas: MESA 5, Barra');
  });

  it('a successful close shows the summary', async () => {
    const u = user();
    setup('/admin/turno', (m, url) =>
      m === 'POST' && url === '/api/shift/close' ? json({ shift: {}, summary }) : undefined,
    );
    await u.click(await screen.findByRole('button', { name: 'Cerrar turno' }));
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cerrar turno' }));
    const s = await screen.findByRole('region', { name: 'Resumen del turno' });
    expect(within(s).getByText('Ventas').nextSibling?.textContent).toBe('$ 250.000');
    expect(within(s).getByText('Efectivo esperado').nextSibling?.textContent).toBe('$ 250.000');
    expect(within(s).getByText('Tarjeta').nextSibling?.textContent).toBe('$ 120.000');
    expect(within(s).getByText(/Domicilio Pedro/)).toBeTruthy();
    expect(within(s).getByText(/^Ana/)).toBeTruthy();
    expect(within(s).queryByText(/Cortesías/)).toBeNull();
  });

  it('the summary shows cortesías when there are any', async () => {
    const u = user();
    setup('/admin/turno', (m, url) =>
      m === 'POST' && url === '/api/shift/close'
        ? json({ shift: {}, summary: { ...summary, courtesy: { accounts: 2, total: 30000 } } })
        : undefined,
    );
    await u.click(await screen.findByRole('button', { name: 'Cerrar turno' }));
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cerrar turno' }));
    const s = await screen.findByRole('region', { name: 'Resumen del turno' });
    expect(within(s).getByText('Cortesías: 2 · $ 30.000')).toBeTruthy();
  });

  it('opens a shift with the cash base and shows the server QR', async () => {
    const u = user();
    const f = setup('/admin/turno', (m, url) => {
      if (url === '/api/shift' && m === 'GET') return json({ shift: null });
      if (url === '/api/shift/open') return json({ id: 2 }, 201);
      return undefined;
    });
    expect(await screen.findByText('Conecta los celulares de los meseros')).toBeTruthy();
    const qr = await screen.findByAltText('Código QR de http://192.168.1.10');
    expect(qr.getAttribute('src')).toBe(`data:image/png;base64,${btoa('http://192.168.1.10')}`);
    expect(screen.getByText('http://192.168.1.10')).toBeTruthy();
    await u.type(await screen.findByLabelText('Base de caja'), '100.000');
    await u.click(screen.getByRole('button', { name: 'Abrir turno' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/shift/open')).toEqual([{ cashBase: 100000 }]));
  });
});

describe('DatosRestaurante', () => {
  it('saves the restaurant data and previews the ticket header', async () => {
    const u = user();
    const f = setup('/admin/restaurante');
    const nit = await screen.findByLabelText('NIT');
    await waitFor(() => expect((nit as HTMLInputElement).value).toBe('900.123.456-7'));
    const preview = screen.getByRole('region', { name: 'Vista previa del recibo' });
    expect(within(preview).getByText('NIT 900.123.456-7')).toBeTruthy();
    const name = screen.getByLabelText('Nombre');
    await u.clear(name);
    await u.type(name, 'Gourmet Express');
    expect(within(preview).getByText('Gourmet Express')).toBeTruthy();
    await u.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() =>
      expect(calls(f, 'PUT', '/api/restaurant')).toEqual([
        { name: 'Gourmet Express', nit: '900.123.456-7', address: 'Calle 10 # 5-20', phone: '3001234567', footer: '¡Gracias!' },
      ]),
    );
  });
});
