import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../src/App';

const session = vi.hoisted(() => ({ role: 'admin' as 'admin' | 'dueno' | 'mesero' }));
vi.mock('../src/state/session', () => ({
  useSession: () => ({
    user: { id: 1, name: 'Usuario', role: session.role },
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

const report = {
  total: 140000, base: 129630, tax: 10370, tips: 9000, accounts: 4, avgTicket: 35000,
  byWaiter: [
    { waiterId: 3, name: 'Ana', total: 90000, tips: 5000, accounts: 2 },
    { waiterId: 4, name: 'Luis', total: 50000, tips: 4000, accounts: 2 },
  ],
  byProduct: [{ name: 'Bandeja paisa', qty: 5, total: 100000 }],
  byCategory: [{ name: 'Platos fuertes', total: 100000 }],
  byMethod: { efectivo: 100000, tarjeta: 40000, transferencia: 0 },
  courtesy: { accounts: 1, total: 12000 },
};

function mockFetch(handler: (url: string) => Response) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    return handler(url);
  }));
  return calls;
}

const renderDash = () =>
  render(
    <MemoryRouter initialEntries={['/ventas']}>
      <App />
    </MemoryRouter>,
  );

afterEach(() => {
  vi.unstubAllGlobals();
  session.role = 'admin';
});

describe('Dashboard', () => {
  it('shows the total and one row per waiter', async () => {
    const calls = mockFetch(() => json(report));
    renderDash();
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy();
    expect(await screen.findByText('$ 140.000')).toBeTruthy();
    expect(screen.getByLabelText('Ana: $ 90.000')).toBeTruthy();
    expect(screen.getByLabelText('Luis: $ 50.000')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Cortesías' }).textContent).toContain('1 cuenta · $ 12.000');
    expect(calls[0]).toBe('/api/reports/sales?shift=current');
  });

  it('titles the screen "Mis ventas" for a waiter and hides the waiter breakdown', async () => {
    session.role = 'mesero';
    mockFetch(() => json(report));
    renderDash();
    expect(await screen.findByRole('heading', { name: 'Mis ventas' })).toBeTruthy();
    await screen.findByText('$ 140.000');
    expect(screen.queryByText('Por mesero')).toBeNull();
  });

  it('without an open shift says so and "Hoy" queries today by local date', async () => {
    const calls = mockFetch((url) => (url.includes('shift=current') ? json({ error: 'TURNO_CERRADO' }, 409) : json(report)));
    renderDash();
    expect(await screen.findByText(/No hay turno abierto/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Hoy' }));
    await screen.findByText('$ 140.000');
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await waitFor(() => expect(calls.at(-1)).toBe(`/api/reports/sales?from=${today}&to=${today}`));
  });
});
