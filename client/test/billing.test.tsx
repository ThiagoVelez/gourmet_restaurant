import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { SplitBill } from '../src/screens/SplitBill';
import { Caja } from '../src/screens/Caja';
import { ChargeAccount } from '../src/screens/ChargeAccount';
import { isAmount, parseAmount } from '../src/money';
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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const table = (id: number, name: string, extra: Record<string, unknown>) => ({
  id, name, x: id, y: 0, multiple: false, kind: 'normal', active: true, state: 'ocupada', total: 0,
  accounts: [], reservation: null, ...extra,
});

const floor = [
  table(1, 'MESA 1', { total: 90000, accounts: [{ id: 10, name: null, status: 'abierta', total: 90000, openedBy: 3 }] }),
  table(2, 'MESA 2', { state: 'libre' }),
  table(3, 'Barra', {
    multiple: true,
    state: 'precuenta',
    total: 72000,
    accounts: [{ id: 30, name: 'Pedro', status: 'precuenta', total: 72000, openedBy: 3 }],
  }),
  table(9, 'Consumo personal', {
    kind: 'consumo_personal',
    total: 9000,
    accounts: [{ id: 90, name: null, status: 'abierta', total: 9000, openedBy: 3 }],
  }),
  table(5, 'MESA 5', { total: 0, accounts: [{ id: 50, name: null, status: 'abierta', total: 0, openedBy: 3 }] }),
];

const line = (id: number, accountId: number, name: string, unitPrice: number, qty: number, voided = false) => ({
  id, accountId, productId: id, name, unitPrice, taxKind: 'impoconsumo', qty, note: '', modifiers: [], target: 'cocina',
  addedBy: 3, sentAt: '2026-11-16T12:00:00.000Z', voided,
});
const account = (id: number, tableId: number, name: string | null, lines: ReturnType<typeof line>[], total: number, status = 'abierta') => ({
  id, tableId, name, openedBy: 3, openedAt: '2026-11-16T12:00:00.000Z', status, parentAccountId: null, shiftId: 1,
  lines, totals: { total, base: Math.round(total / 1.08), tax: total - Math.round(total / 1.08) },
});

const accounts: Record<number, ReturnType<typeof account>> = {
  10: account(10, 1, null, [line(1, 10, 'Churrasco', 45000, 2)], 90000),
  30: account(30, 3, 'Pedro', [line(31, 30, 'Cerveza', 9000, 3), line(32, 30, 'Churrasco', 45000, 1)], 72000, 'precuenta'),
  90: account(90, 9, null, [line(91, 90, 'Cerveza', 9000, 1)], 9000),
  50: account(50, 5, null, [line(51, 50, 'Cerveza', 9000, 1, true)], 0),
};
const bill = (id: number) => {
  const a = accounts[id];
  const totals = a.totals;
  return { lines: a.lines.filter((l) => !l.voided), totals, suggestedTip: Math.round(totals.base * 0.1) };
};

const paid = [
  { id: 77, tableName: 'MESA 4', accountName: null, total: 50000, tip: 4630, paidAt: '2026-11-16T15:30:00.000Z' },
];

type Handler = (method: string, url: string, body: unknown) => Response | undefined;

function mockFetch(extra: Handler = () => undefined) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const custom = extra(method, url, body);
    if (custom) return custom;
    if (url === '/api/floor') return json(floor);
    if (url === '/api/printers/status') return json({ cocina: 'ok', bar: 'ok' });
    if (url === '/api/accounts/paid?shift=current') return json(paid);
    let m = /^\/api\/accounts\/(\d+)$/.exec(url);
    if (m && method === 'GET') return json(accounts[Number(m[1])]);
    m = /^\/api\/accounts\/(\d+)\/bill$/.exec(url);
    if (m) return json(bill(Number(m[1])));
    if (/\/split$/.test(url)) return json({ newAccountId: 99 });
    if (/\/charge$/.test(url)) return json({ receiptJobId: body?.payments?.length ? 500 : null });
    if (/\/receipt\/reprint$/.test(url)) return json({ receiptJobId: 501 });
    if (/\/comandas\/reprint$/.test(url)) return json({ jobIds: [601, 602] });
    if (/\/prebill$/.test(url)) return json({ ...accounts[10], status: 'precuenta' });
    if (/^\/api\/lines\/\d+\/void$/.test(url)) return json({});
    return json({ error: 'NO' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const calls = (f: ReturnType<typeof mockFetch>, method: string, url: string) =>
  f.mock.calls
    .filter(([u, init]) => u === url && (init?.method ?? 'GET') === method)
    .map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : undefined));

function setup(path: string, extra?: Handler) {
  localStorage.setItem('token', 't');
  const fetchMock = mockFetch(extra);
  const Where = () => {
    const l = useLocation();
    return <div data-testid="where">{l.pathname + l.search}</div>;
  };
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/mesas" element={<Where />} />
        <Route path="/mesas/:tableId" element={<Where />} />
        <Route path="/mesas/:tableId/dividir" element={<SplitBill />} />
        <Route path="/caja" element={<Caja />} />
        <Route path="/caja/:accountId" element={<ChargeAccount />} />
      </Routes>
    </MemoryRouter>,
  );
  return fetchMock;
}

const user = () => userEvent.setup();
const where = () => screen.findByTestId('where');

describe('SplitBill', () => {
  it('moving 1 of 3 cervezas calls split with that move and returns to the account', async () => {
    const u = user();
    const f = setup('/mesas/3/dividir?cuenta=30');
    const original = await screen.findByRole('region', { name: 'Cuenta original' });
    const nueva = screen.getByRole('region', { name: 'Cuenta nueva' });
    const confirm = screen.getByRole('button', { name: 'Confirmar división' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    await u.click(await within(original).findByRole('button', { name: /^3 × Cerveza/ }));
    expect(within(original).getByRole('button', { name: /^2 × Cerveza/ })).toBeTruthy();
    expect(within(nueva).getByRole('button', { name: /^1 × Cerveza/ })).toBeTruthy();
    expect((confirm as HTMLButtonElement).disabled).toBe(false);

    await u.click(confirm);
    await waitFor(() =>
      expect(calls(f, 'POST', '/api/accounts/30/split')).toEqual([{ moves: [{ lineId: 31, qty: 1 }] }]),
    );
    expect((await where()).textContent).toBe('/mesas/3?cuenta=30');
  });

  it('tap on the new side moves back; Mover todo; moving everything disables confirm; name is sent', async () => {
    const u = user();
    const f = setup('/mesas/3/dividir?cuenta=30');
    const original = await screen.findByRole('region', { name: 'Cuenta original' });
    const nueva = screen.getByRole('region', { name: 'Cuenta nueva' });
    const confirm = screen.getByRole('button', { name: 'Confirmar división' }) as HTMLButtonElement;

    await u.click(await within(original).findByRole('button', { name: 'Mover todo Cerveza' }));
    expect(within(nueva).getByRole('button', { name: /^3 × Cerveza/ })).toBeTruthy();
    expect(within(original).queryByRole('button', { name: /Cerveza/ })).toBeNull();
    await u.click(within(original).getByRole('button', { name: 'Mover todo Churrasco' }));
    expect(confirm.disabled).toBe(true);
    await u.click(within(nueva).getByRole('button', { name: /^1 × Churrasco/ }));
    expect(within(original).getByRole('button', { name: /^1 × Churrasco/ })).toBeTruthy();
    expect(confirm.disabled).toBe(false);

    await u.type(screen.getByLabelText('Nombre de la cuenta nueva (opcional)'), 'Juan');
    await u.click(confirm);
    await waitFor(() =>
      expect(calls(f, 'POST', '/api/accounts/30/split')).toEqual([{ moves: [{ lineId: 31, qty: 3 }], name: 'Juan' }]),
    );
  });

  it('normal table returns to /mesas/:tableId', async () => {
    const u = user();
    setup('/mesas/1/dividir?cuenta=10');
    const original = await screen.findByRole('region', { name: 'Cuenta original' });
    await u.click(await within(original).findByRole('button', { name: /^2 × Churrasco/ }));
    await u.click(screen.getByRole('button', { name: 'Confirmar división' }));
    expect((await where()).textContent).toBe('/mesas/1');
  });
});

describe('ChargeAccount', () => {
  it('total 90000 prefills tip 8333; Cobrar enabled only when payments sum 98333; then reprint', async () => {
    const u = user();
    const f = setup('/caja/10');
    const tip = (await screen.findByLabelText('Propina')) as HTMLInputElement;
    await waitFor(() => expect(tip.value).toBe('8333'));
    expect(screen.getByText('$ 90.000', { selector: '.charge-total' })).toBeTruthy();
    const cobrar = screen.getByRole('button', { name: 'Cobrar' }) as HTMLButtonElement;
    expect(cobrar.disabled).toBe(true);

    await u.type(screen.getByLabelText('Monto 1'), '90.000');
    expect(cobrar.disabled).toBe(true);
    await u.click(screen.getByRole('button', { name: 'Agregar pago' }));
    await u.selectOptions(screen.getByLabelText('Método 2'), 'tarjeta');
    await u.click(screen.getByRole('button', { name: 'Resto 2' }));
    expect((screen.getByLabelText('Monto 2') as HTMLInputElement).value).toBe('8333');
    expect(cobrar.disabled).toBe(false);

    await u.click(cobrar);
    await waitFor(() =>
      expect(calls(f, 'POST', '/api/accounts/10/charge')).toEqual([
        {
          payments: [
            { method: 'efectivo', amount: 90000 },
            { method: 'tarjeta', amount: 8333 },
          ],
          tip: 8333,
        },
      ]),
    );
    await u.click(await screen.findByRole('button', { name: 'Reimprimir recibo' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/accounts/10/receipt/reprint')).toHaveLength(1));
    await u.click(screen.getByRole('button', { name: 'Volver a caja' }));
    expect(await screen.findByRole('heading', { name: 'Caja' })).toBeTruthy();
  });

  it('0 % and 10 % buttons set the tip', async () => {
    const u = user();
    setup('/caja/10');
    const tip = (await screen.findByLabelText('Propina')) as HTMLInputElement;
    await waitFor(() => expect(tip.value).toBe('8333'));
    await u.click(screen.getByRole('button', { name: '0 %' }));
    expect(tip.value).toBe('0');
    await u.type(screen.getByLabelText('Monto 1'), '90000');
    expect((screen.getByRole('button', { name: 'Cobrar' }) as HTMLButtonElement).disabled).toBe(false);
    await u.click(screen.getByRole('button', { name: '10 %' }));
    expect(tip.value).toBe('8333');
    expect((screen.getByRole('button', { name: 'Cobrar' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('"Reimprimir comandas" asks for confirmation, then calls the reprint endpoint', async () => {
    const u = user();
    const f = setup('/caja/10');
    await u.click(await screen.findByRole('button', { name: 'Reimprimir comandas' }));
    const dialog = screen.getByRole('dialog', { name: '¿Reimprimir las comandas?' });
    await u.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls(f, 'POST', '/api/accounts/10/comandas/reprint')).toHaveLength(0);
    await u.click(screen.getByRole('button', { name: 'Reimprimir comandas' }));
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reimprimir' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/accounts/10/comandas/reprint')).toHaveLength(1));
    expect(await screen.findByText('Comandas enviadas a imprimir')).toBeTruthy();
  });

  it('"Imprimir cuenta" calls prebill', async () => {
    const u = user();
    const f = setup('/caja/10');
    await u.click(await screen.findByRole('button', { name: 'Imprimir cuenta' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/accounts/10/prebill')).toHaveLength(1));
  });

  it('consumo personal shows "Registrar cortesía" (no Cobrar) and charges with no payments', async () => {
    const u = user();
    const f = setup('/caja/90');
    await u.click(await screen.findByRole('button', { name: 'Registrar cortesía' }));
    expect(screen.queryByRole('button', { name: 'Cobrar' })).toBeNull();
    await waitFor(() => expect(calls(f, 'POST', '/api/accounts/90/charge')).toEqual([{ payments: [], tip: 0 }]));
    expect(await screen.findByRole('button', { name: 'Volver a caja' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reimprimir recibo' })).toBeNull();
  });

  it('zero-total account shows "Cerrar cuenta en $ 0"', async () => {
    const u = user();
    const f = setup('/caja/50');
    await u.click(await screen.findByRole('button', { name: 'Cerrar cuenta en $ 0' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/accounts/50/charge')).toEqual([{ payments: [], tip: 0 }]));
    expect(await screen.findByRole('button', { name: 'Volver a caja' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reimprimir recibo' })).toBeNull();
  });

  it('PAGO_NO_CUADRA shows the difference', async () => {
    const u = user();
    setup('/caja/10', (method, url) =>
      method === 'POST' && url === '/api/accounts/10/charge' ? json({ error: 'PAGO_NO_CUADRA', expected: 100000 }, 400) : undefined,
    );
    const tip = (await screen.findByLabelText('Propina')) as HTMLInputElement;
    await waitFor(() => expect(tip.value).toBe('8333'));
    await u.click(screen.getByRole('button', { name: 'Resto 1' }));
    await u.click(screen.getByRole('button', { name: 'Cobrar' }));
    expect((await screen.findByRole('alert')).textContent).toBe('El pago no cuadra: faltan $ 1.667');
  });

  it('Anular asks for confirmation and voids the line', async () => {
    const u = user();
    const f = setup('/caja/10');
    await u.click(await screen.findByRole('button', { name: 'Anular Churrasco' }));
    const dialog = screen.getByRole('dialog', { name: '¿Anular 2 x Churrasco?' });
    await u.click(within(dialog).getByRole('button', { name: 'Anular' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/lines/1/void')).toHaveLength(1));
  });

  it('parseAmount accepts dots as thousands separators', () => {
    expect(parseAmount('45.000')).toBe(45000);
    expect(parseAmount('45000')).toBe(45000);
    expect(parseAmount('')).toBe(0);
    expect(parseAmount('4a')).toBe(0);
  });

  it('dots are only accepted as proper thousands groups', () => {
    for (const ok of ['0', '8333', '45.000', '1.234.567', '999.000']) expect(isAmount(ok)).toBe(true);
    for (const bad of ['8.5', '8,333', '45.00', '.500', '1..000', '1.0000', '12.34.567', '4a', '', ' ']) {
      expect(isAmount(bad)).toBe(false);
    }
    expect(parseAmount('8.5')).toBe(0);
    expect(parseAmount('8,333')).toBe(0);
    expect(parseAmount('1.234.567')).toBe(1234567);
  });

  it('invalid tip shows "Propina inválida" and disables Cobrar; empty tip means 0', async () => {
    const u = user();
    setup('/caja/10');
    const tip = (await screen.findByLabelText('Propina')) as HTMLInputElement;
    await waitFor(() => expect(tip.value).toBe('8333'));
    await u.clear(tip);
    await u.type(tip, '8.5');
    await u.type(screen.getByLabelText('Monto 1'), '90000');
    const cobrar = screen.getByRole('button', { name: 'Cobrar' }) as HTMLButtonElement;
    expect(screen.getByText('Propina inválida')).toBeTruthy();
    expect(cobrar.disabled).toBe(true);
    await u.clear(tip);
    expect(screen.queryByText('Propina inválida')).toBeNull();
    expect(cobrar.disabled).toBe(false);
  });
});

describe('Caja', () => {
  it('lists open accounts (precuenta first) and opens the charge screen', async () => {
    const u = user();
    setup('/caja');
    const open = await screen.findByRole('region', { name: 'Cuentas abiertas' });
    const items = await within(open).findAllByRole('button');
    expect(items[0].textContent).toContain('Barra · Pedro');
    expect(items[0].textContent).toContain('Precuenta');
    expect(items.map((b) => b.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('MESA 1'), expect.stringContaining('Consumo personal')]),
    );
    await u.click(items[0]);
    expect(await screen.findByLabelText('Propina')).toBeTruthy();
  });

  it("today's paid accounts can reprint their receipt", async () => {
    const u = user();
    const f = setup('/caja');
    const paidList = await screen.findByRole('region', { name: 'Pagadas hoy' });
    expect(await within(paidList).findByText(/MESA 4/)).toBeTruthy();
    await u.click(within(paidList).getByRole('button', { name: 'Reimprimir recibo' }));
    await waitFor(() => expect(calls(f, 'POST', '/api/accounts/77/receipt/reprint')).toHaveLength(1));
  });
});

describe('routes', () => {
  it('a mesero is redirected from /caja to /mesas; admin sees Caja', async () => {
    mockFetch();
    session.role = 'mesero';
    const { unmount } = render(
      <MemoryRouter initialEntries={['/caja/10']}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Mesas' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Caja' })).toBeNull();
    unmount();
    session.role = 'dueno';
    render(
      <MemoryRouter initialEntries={['/caja']}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Caja' })).toBeTruthy();
    session.role = 'admin';
  });
});
