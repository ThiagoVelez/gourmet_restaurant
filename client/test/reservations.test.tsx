import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { Reservations } from '../src/screens/Reservations';

vi.mock('../src/realtime', () => ({
  useRealtime: () => {},
  useConnection: () => 'online',
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const tables = [
  { id: 5, name: 'Mesa 5', x: 0, y: 0, multiple: false, kind: 'normal', active: true, state: 'libre', total: 0, accounts: [], reservation: null },
  { id: 6, name: 'Mesa 6', x: 1, y: 0, multiple: false, kind: 'normal', active: true, state: 'libre', total: 0, accounts: [], reservation: null },
  { id: 7, name: 'Barra', x: 2, y: 0, multiple: true, kind: 'normal', active: true, state: 'libre', total: 0, accounts: [], reservation: null },
  { id: 8, name: 'Consumo personal', x: 3, y: 0, multiple: false, kind: 'consumo_personal', active: true, state: 'libre', total: 0, accounts: [], reservation: null },
  { id: 9, name: 'Domicilio', x: 4, y: 0, multiple: true, kind: 'domicilio_por_pagar', active: true, state: 'libre', total: 0, accounts: [], reservation: null },
];
const mk = (id: number, startsAt: string, status = 'activa') => ({
  id, name: 'Laura', phone: '3001112222', people: 4, tableId: 5, startsAt, note: '', status,
  createdBy: 1, updatedBy: 1, createdByName: 'Ana', tableName: 'Mesa 5',
});

let posts: { url: string; body: Record<string, unknown> }[];
let postResponses: Response[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 16, 12, 0));
  posts = [];
  postResponses = [];
  localStorage.setItem('token', 't');
  localStorage.setItem('user', JSON.stringify({ id: 3, name: 'Ana', role: 'mesero' }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.method === 'PUT') {
      posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : {} });
      return postResponses.shift() ?? json({ id: 99 }, 201);
    }
    if (url === '/api/floor') return json(tables);
    if (url.startsWith('/api/reservations')) {
      return json([mk(1, '2026-11-20T19:00'), mk(2, '2026-11-20T21:00'), mk(3, '2026-11-16T20:00', 'llego'), mk(4, '2026-11-16T18:00')]);
    }
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => vi.useRealTimers());

const renderIt = () => render(<MemoryRouter><Reservations /></MemoryRouter>);

describe('Reservations', () => {
  it('day view lists by time with tel link; arrived greyed', async () => {
    renderIt();
    const link = (await screen.findAllByRole('link', { name: '3001112222' }))[0];
    expect(link.getAttribute('href')).toBe('tel:3001112222');
    const items = screen.getAllByRole('listitem');
    expect(items[0].textContent).toContain('18:00');
    expect(items[0].textContent).toContain('MESA 5');
    expect(items[0].textContent).toContain('Laura · 4p');
    expect(items[1].textContent).toContain('Llegó');
  });

  it('month view shows the count on a day with two reservations', async () => {
    renderIt();
    await userEvent.click(await screen.findByRole('button', { name: 'Mes' }));
    const cell = await screen.findByRole('button', { name: /20 de noviembre/ });
    expect(within(cell).getByText('2')).toBeTruthy();
    expect(screen.getByText('Noviembre 2026')).toBeTruthy();
  });

  it('the table list only offers single normal tables', async () => {
    renderIt();
    await userEvent.click(await screen.findByRole('button', { name: '+ Nueva reserva' }));
    const select = screen.getByLabelText('Mesa') as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
    expect([...select.options].map((o) => o.textContent)).toEqual(['Elige una mesa', 'Mesa 5', 'Mesa 6']);
  });

  async function fill() {
    renderIt();
    await userEvent.click(await screen.findByRole('button', { name: '+ Nueva reserva' }));
    await userEvent.type(screen.getByLabelText('Nombre'), 'Laura');
    await userEvent.type(screen.getByLabelText('Teléfono'), '3001112222');
    await userEvent.clear(screen.getByLabelText('Personas'));
    await userEvent.type(screen.getByLabelText('Personas'), '4');
    await userEvent.selectOptions(screen.getByLabelText('Mesa'), '5');
    fireEvent.change(screen.getByLabelText('Fecha'), { target: { value: '2026-11-20' } });
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '19:00' } });
  }

  it('posts the form with startsAt', async () => {
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0].url).toBe('/api/reservations');
    expect(posts[0].body).toMatchObject({ name: 'Laura', phone: '3001112222', people: 4, tableId: 5, startsAt: '2026-11-20T19:00' });
    expect(posts[0].body.force).toBeUndefined();
  });

  it('CHOQUE shows warning and Reservar igual resends with force', async () => {
    postResponses.push(json({ error: 'CHOQUE', conflicts: [mk(1, '2026-11-20T19:00')] }, 409));
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('La Mesa 5 ya tiene reserva a las 19:00 (Laura)')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reservar igual' }));
    await waitFor(() => expect(posts.length).toBe(2));
    expect(posts[1].body.force).toBe(true);
  });

  it('maps DATOS_INVALIDOS fields to Spanish labels', async () => {
    postResponses.push(json({ error: 'DATOS_INVALIDOS', fields: ['phone'] }, 400));
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Teléfono no válido')).toBeTruthy();
  });

  it('Llegó on TURNO_CERRADO explains', async () => {
    postResponses.push(json({ error: 'TURNO_CERRADO' }, 409));
    renderIt();
    const btns = await screen.findAllByRole('button', { name: 'Llegó' });
    await userEvent.click(btns[0]);
    expect(await screen.findByText('Abre el turno para marcar llegada')).toBeTruthy();
  });
});
