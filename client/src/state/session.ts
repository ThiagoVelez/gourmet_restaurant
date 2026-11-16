import { useSyncExternalStore } from 'react';
import type { Role, Shift } from '@resto/shared';
import { api, onUnauthorized, TOKEN_KEY } from '../api';
import { subscribeRealtime } from '../realtime';

export interface SessionUser {
  id: number;
  name: string;
  role: Role;
}

export type Credentials = { userId: number; pin: string } | { username: string; password: string };

export interface SessionState {
  user: SessionUser | null;
  /** undefined = not loaded yet; null = no open shift. */
  shift: Shift | null | undefined;
}

const USER_KEY = 'user';

function readCachedUser(): SessionUser | null {
  try {
    if (!localStorage.getItem(TOKEN_KEY)) return null;
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as SessionUser) : null;
  } catch {
    return null;
  }
}

let state: SessionState = { user: readCachedUser(), shift: undefined };
const listeners = new Set<() => void>();

function setState(patch: Partial<SessionState>): void {
  state = { ...state, ...patch };
  for (const l of [...listeners]) l();
}

function clearSession(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {
    /* ignore */
  }
  setState({ user: null, shift: undefined });
}

onUnauthorized(clearSession);

export async function refreshShift(): Promise<void> {
  if (!state.user) return;
  try {
    const { shift } = await api<{ shift: Shift | null }>('GET', '/api/shift');
    if (state.user) setState({ shift });
  } catch {
    /* offline: keep what we have; realtime reconnect refetches */
  }
}

export async function login(creds: Credentials): Promise<SessionUser> {
  const { token, user } = await api<{ token: string; user: SessionUser }>('POST', '/api/login', creds);
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
  setState({ user, shift: undefined });
  void refreshShift();
  return user;
}

export async function logout(): Promise<void> {
  try {
    await api('POST', '/api/logout');
  } catch {
    /* the local session is cleared regardless */
  }
  clearSession();
}

/** Validates the cached session in the background; a 401 clears it (via onUnauthorized). */
async function validate(): Promise<void> {
  try {
    const user = await api<SessionUser>('GET', '/api/me');
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    setState({ user });
  } catch {
    /* 401 is handled by onUnauthorized; offline keeps the cached user */
  }
}

let started = false;
/** Called once at boot: validates the cached session and keeps the shift in sync. */
export function startSession(): void {
  if (started) return;
  started = true;
  if (state.user) {
    void validate();
    void refreshShift();
  }
  subscribeRealtime(['shift'], () => void refreshShift());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}
const getState = () => state;

export function useSession(): SessionState & { login: typeof login; logout: typeof logout } {
  const s = useSyncExternalStore(subscribe, getState);
  return { ...s, login, logout };
}
