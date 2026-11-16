import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { FloorPlan } from '../src/screens/FloorPlan';

vi.mock('../src/realtime', async () => {
  const React = await import('react');
  const subs = new Set<{ types: string[]; cb: () => void }>();
  return {
    useRealtime: (types: string[], cb: () => void) => {
      const ref = React.useRef(cb);
      ref.current = cb;
      React.useEffect(() => {
        const s = { types, cb: () => ref.current() };
        subs.add(s);
        return () => void subs.delete(s);
      }, [types.join(',')]);
    },
    useConnection: () => 'online',
    subscribeRealtime: (types: string[], cb: () => void) => {
      const s = { types, cb };
      subs.add(s);
      return () => void subs.delete(s);
    },
    __emit: (t: string) => subs.forEach((s) => s.types.includes(t) && s.cb()),
  };
});
import * as rt from '../src/realtime';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const tables = [
  { id: 1, name: 'M1', x: 0, y: 0, multiple: false, kind: 'normal', active: true, state: 'ocupada', total: 202000,
    accounts: [{ id: 10, name: null, status: 'abierta', total: 202000, openedBy: 3 }], reservation: null },
  { id: 2, name: 'M2', x: 1, y: 0, multiple: false, kind: 'normal', active: true, state: 'reservada', total: 0,
    accounts: [], reservation: { name: 'Laura', startsAt: '2026-11-16T19:00' } },
  { id: 3, name: 'Barra', x: 0, y: 1, multiple: true, kind: 'normal', active: true, state: 'ocupada', total: 5000,
    accounts: [{ id: 30, name: 'Pedro', status: 'abierta', total: 5000, openedBy: 3 }], reservation: null },
];

function setup(printers: Record<string, string> = { cocina: 'ok', bar: 'ok' }) {
  localStorage.setItem('token', 't');
  localStorage.setItem('user', JSON.stringify({ id: 3, name: 'Ana', role: 'mesero' }));
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/floor') return json(tables);
    if (url === '/api/printers/status') return json(printers);
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  const Where = () => {
    const l = useLocation();
    return <div data-testid="where">{l.pathname + l.search}</div>;
  };
  render(
    <MemoryRouter initialEntries={['/mesas']}>
      <Routes>
        <Route path="/mesas" element={<FloorPlan />} />
        <Route path="/mesas/:id" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  return fetchMock;
}
const floorCalls = (f: ReturnType<typeof setup>) => f.mock.calls.filter(([u]) => u === '/api/floor').length;

describe('FloorPlan', () => {
  it('shows occupied tile with class and total, and reservation name · time', async () => {
    setup();
    const tile = await screen.findByRole('button', { name: /M1/ });
    expect(tile.className).toContain('estado-ocupada');
    expect(tile.textContent).toContain('$ 202.000');
    const res = await screen.findByRole('button', { name: /M2/ });
    expect(res.className).toContain('estado-reservada');
    expect(res.textContent).toContain('Laura · 19:00');
  });

  it('shows printer banner when sin_conexion', async () => {
    setup({ cocina: 'sin_conexion', bar: 'ok' });
    expect(await screen.findByText('Impresora de cocina sin conexión')).toBeTruthy();
    expect(screen.queryByText('Impresora de bar sin conexión')).toBeNull();
  });

  it('refetches the floor on a tables realtime event', async () => {
    const f = setup();
    await screen.findByRole('button', { name: /M1/ });
    const before = floorCalls(f);
    act(() => (rt as unknown as { __emit: (t: string) => void }).__emit('tables'));
    await waitFor(() => expect(floorCalls(f)).toBe(before + 1));
  });

  it('tapping a normal table navigates straight to it', async () => {
    setup();
    await userEvent.click(await screen.findByRole('button', { name: /M1/ }));
    expect((await screen.findByTestId('where')).textContent).toBe('/mesas/1');
  });

  it('multiple table shows picker with existing accounts and new account', async () => {
    setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Barra/ }));
    await user.click(await screen.findByRole('button', { name: /Pedro/ }));
    expect((await screen.findByTestId('where')).textContent).toBe('/mesas/3?cuenta=30');
  });

  it('multiple table: nueva cuenta asks for a name', async () => {
    setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Barra/ }));
    await user.type(await screen.findByLabelText('Nombre de la cuenta'), 'Ana María');
    await user.click(screen.getByRole('button', { name: 'Nueva cuenta' }));
    expect((await screen.findByTestId('where')).textContent).toBe(`/mesas/3?nueva=${encodeURIComponent('Ana María')}`);
  });

  it('menu shows role-appropriate items', async () => {
    setup();
    const user = userEvent.setup();
    await screen.findByRole('button', { name: /M1/ });
    await user.click(screen.getByRole('button', { name: 'Menú' }));
    expect(screen.getByText('Mis ventas')).toBeTruthy();
    expect(screen.queryByText('Caja')).toBeNull();
  });
});
