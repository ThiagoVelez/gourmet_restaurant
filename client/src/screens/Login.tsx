import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { useSession, type Credentials } from '../state/session';

interface RestaurantInfo {
  name: string;
  logoUrl: string | null;
}
interface Waiter {
  id: number;
  name: string;
}

const PIN_LENGTH = 4;
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

function errorMessage(err: unknown, wrongCreds: string): string {
  if (err instanceof ApiError && err.status === 401) return wrongCreds;
  if (err instanceof ApiError && err.code === 'DEMASIADOS_INTENTOS') return 'Demasiados intentos. Espera unos minutos.';
  if (err instanceof ApiError) return 'No se pudo iniciar sesión';
  return 'Sin conexión con el servidor';
}

export function Login() {
  const { login } = useSession();
  const [info, setInfo] = useState<RestaurantInfo | null>(null);
  const [waiters, setWaiters] = useState<Waiter[] | null>(null);
  const [mode, setMode] = useState<'waiters' | 'admin'>('waiters');
  const [waiter, setWaiter] = useState<Waiter | null>(null);

  useEffect(() => {
    api<RestaurantInfo>('GET', '/api/restaurant').then(setInfo, () => {});
    api<Waiter[]>('GET', '/api/login/waiters').then(setWaiters, () => setWaiters([]));
  }, []);

  return (
    <div className="screen login">
      <header className="login-header">
        {info?.logoUrl && <img className="login-logo" src={info.logoUrl} alt="" />}
        <h1>{info?.name ?? ''}</h1>
      </header>
      {mode === 'admin' ? (
        <AdminForm onBack={() => setMode('waiters')} login={login} />
      ) : waiter ? (
        <PinPad waiter={waiter} onBack={() => setWaiter(null)} login={login} />
      ) : (
        <section>
          <h2>¿Quién eres?</h2>
          <div className="waiter-grid">
            {waiters?.map((w) => (
              <button key={w.id} type="button" className="btn waiter-btn" onClick={() => setWaiter(w)}>
                {w.name}
              </button>
            ))}
          </div>
          {waiters?.length === 0 && <p className="muted">No hay meseros activos</p>}
          <button type="button" className="link-btn" onClick={() => setMode('admin')}>
            Administrador
          </button>
        </section>
      )}
    </div>
  );
}

function PinPad({
  waiter,
  onBack,
  login,
}: {
  waiter: Waiter;
  onBack: () => void;
  login: (c: Credentials) => Promise<unknown>;
}) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (full: string) => {
    setBusy(true);
    try {
      await login({ userId: waiter.id, pin: full });
    } catch (err) {
      setError(errorMessage(err, 'PIN incorrecto'));
      setPin('');
      setBusy(false);
    }
  };

  const press = (d: string) => {
    if (busy || pin.length >= PIN_LENGTH) return;
    const next = pin + d;
    setError('');
    setPin(next);
    if (next.length === PIN_LENGTH) void submit(next);
  };

  return (
    <section className="pinpad">
      <h2>{waiter.name}</h2>
      <div className="pin-dots" data-testid="pin-dots" aria-label="PIN">
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span key={i} className={i < pin.length ? 'dot filled' : 'dot'} />
        ))}
      </div>
      <p className="error" role="alert">
        {error}
      </p>
      <div className="keypad">
        {KEYS.map((k) => (
          <button key={k} type="button" className="btn key" onClick={() => press(k)} disabled={busy}>
            {k}
          </button>
        ))}
        <button type="button" className="btn key" onClick={onBack} disabled={busy}>
          volver
        </button>
        <button type="button" className="btn key" onClick={() => press('0')} disabled={busy}>
          0
        </button>
        <button type="button" className="btn key" onClick={() => setPin((p) => p.slice(0, -1))} disabled={busy}>
          borrar
        </button>
      </div>
    </section>
  );
}

function AdminForm({ onBack, login }: { onBack: () => void; login: (c: Credentials) => Promise<unknown> }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login({ username: username.trim(), password });
    } catch (err) {
      setError(errorMessage(err, 'Usuario o contraseña incorrectos'));
      setBusy(false);
    }
  };

  return (
    <form className="admin-form" onSubmit={onSubmit}>
      <h2>Administrador / Cajero o Dueño</h2>
      <label>
        Usuario
        <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
      </label>
      <label>
        Contraseña
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />
      </label>
      <p className="error" role="alert">
        {error}
      </p>
      <button type="submit" className="btn primary" disabled={busy}>
        Entrar
      </button>
      <button type="button" className="link-btn" onClick={onBack}>
        Volver
      </button>
    </form>
  );
}
