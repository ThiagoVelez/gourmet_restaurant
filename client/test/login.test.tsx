import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Login } from '../src/screens/Login';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('Login', () => {
  it('logs a waiter in with userId and a 4-digit PIN; a wrong PIN shows "PIN incorrecto" and clears the keypad', async () => {
    let loginAttempts = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/restaurant') return json(200, { name: 'Gourmet', logoUrl: null });
      if (url === '/api/login/waiters') return json(200, [{ id: 3, name: 'Ana' }, { id: 4, name: 'Luis' }]);
      if (url === '/api/login' && init?.method === 'POST') {
        loginAttempts++;
        if (loginAttempts === 1) return json(401, { error: 'CREDENCIALES' });
        return json(200, { token: 'tok', user: { id: 3, name: 'Ana', role: 'mesero' } });
      }
      if (url === '/api/shift') return json(200, { shift: null });
      return json(404, { error: 'NO_ENCONTRADO' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<Login />);

    expect(await screen.findByText('Gourmet')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Ana' }));
    for (const d of ['9', '9', '9', '9']) await user.click(screen.getByRole('button', { name: d }));

    expect(await screen.findByText('PIN incorrecto')).toBeTruthy();
    expect(screen.getByTestId('pin-dots').querySelectorAll('.filled')).toHaveLength(0);

    for (const d of ['1', '2', '3', '4']) await user.click(screen.getByRole('button', { name: d }));
    await waitFor(() => expect(localStorage.getItem('token')).toBe('tok'));

    const loginCalls = fetchMock.mock.calls.filter(([url]) => url === '/api/login');
    expect(loginCalls).toHaveLength(2);
    expect(JSON.parse(loginCalls[0][1]!.body as string)).toEqual({ userId: 3, pin: '9999' });
    expect(JSON.parse(loginCalls[1][1]!.body as string)).toEqual({ userId: 3, pin: '1234' });
  });

  it('the "Administrador" link opens the username/password form', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/restaurant') return json(200, { name: 'Gourmet', logoUrl: null });
      if (url === '/api/login/waiters') return json(200, []);
      if (url === '/api/login') return json(401, { error: 'CREDENCIALES' });
      return json(404, { error: 'NO_ENCONTRADO' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<Login />);
    await user.click(screen.getByRole('button', { name: 'Administrador' }));
    await user.type(screen.getByLabelText('Usuario'), 'dueno');
    await user.type(screen.getByLabelText('Contraseña'), 'secreto');
    await user.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('Usuario o contraseña incorrectos')).toBeTruthy();
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/login')! as unknown as [string, RequestInit];
    expect(JSON.parse(call[1].body as string)).toEqual({ username: 'dueno', password: 'secreto' });
  });

  it('429 DEMASIADOS_INTENTOS shows "Demasiados intentos. Espera unos minutos." on PIN and password logins', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/restaurant') return json(200, { name: 'Gourmet', logoUrl: null });
      if (url === '/api/login/waiters') return json(200, [{ id: 3, name: 'Ana' }]);
      if (url === '/api/login') return json(429, { error: 'DEMASIADOS_INTENTOS' });
      return json(404, { error: 'NO_ENCONTRADO' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<Login />);
    await user.click(await screen.findByRole('button', { name: 'Ana' }));
    for (const d of ['1', '2', '3', '4']) await user.click(screen.getByRole('button', { name: d }));
    expect(await screen.findByText('Demasiados intentos. Espera unos minutos.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'volver' }));
    await user.click(screen.getByRole('button', { name: 'Administrador' }));
    await user.type(screen.getByLabelText('Usuario'), 'dueno');
    await user.type(screen.getByLabelText('Contraseña'), 'secreto');
    await user.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('Demasiados intentos. Espera unos minutos.')).toBeTruthy();
  });
});
