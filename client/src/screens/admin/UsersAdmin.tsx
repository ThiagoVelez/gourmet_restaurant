import { useCallback, useEffect, useState } from 'react';
import type { User } from '@resto/shared';
import { api } from '../../api';
import { useSession } from '../../state/session';
import { AdminTopbar } from './AdminHome';
import { adminError, ROLE_LABELS } from './common';

type Shown = { id: number; name: string; pin: string };
type Form = 'mesero' | 'admin' | null;

export function UsersAdmin() {
  const { user: me } = useSession();
  const isOwner = me?.role === 'dueno';
  const [users, setUsers] = useState<User[] | null>(null);
  const [form, setForm] = useState<Form>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [resetting, setResetting] = useState<User | null>(null);
  const [deactivating, setDeactivating] = useState<User | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api<User[]>('GET', '/api/users').then(setUsers, (e) => setError(adminError(e)));
  }, []);
  useEffect(load, [load]);

  const run = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    setError('');
    try {
      const r = await fn();
      load();
      return r;
    } catch (e) {
      setError(adminError(e));
      return null;
    }
  };

  const resetPin = async (u: User) => {
    setResetting(null);
    const r = await run(() => api<{ pin: string }>('POST', `/api/users/${u.id}/reset-pin`));
    if (r) setShown({ id: u.id, name: u.name, pin: r.pin });
  };

  // Admins can manage waiters; only the dueño manages admins. Nobody deactivates themselves.
  const canManage = (u: User) => u.id !== me?.id && (u.role === 'mesero' || isOwner);

  if (shown) return <PinShown shown={shown} onDone={() => setShown(null)} />;

  return (
    <div className="screen admin-users">
      <AdminTopbar title="Usuarios" />
      {error && <div className="error" role="alert">{error}</div>}
      <div className="order-actions">
        <button type="button" className="btn primary" onClick={() => setForm('mesero')}>
          Registrar mesero
        </button>
        {isOwner && (
          <button type="button" className="btn" onClick={() => setForm('admin')}>
            Nuevo administrador
          </button>
        )}
      </div>

      {form === 'mesero' && (
        <WaiterForm
          onCancel={() => setForm(null)}
          onCreate={async (name) => {
            const r = await run(() => api<User & { pin: string }>('POST', '/api/users', { name, role: 'mesero' }));
            if (r) {
              setForm(null);
              setShown({ id: r.id, name: r.name, pin: r.pin });
            }
          }}
        />
      )}
      {form === 'admin' && (
        <AdminForm
          onCancel={() => setForm(null)}
          onCreate={async (body) => {
            if (await run(() => api('POST', '/api/users', { ...body, role: 'admin' }))) setForm(null);
          }}
        />
      )}

      <section className="caja-list" aria-label="Usuarios">
        {users?.map((u) => (
          <div key={u.id} className={`admin-row${u.active ? '' : ' agotado'}`}>
            <span className="admin-row-main">
              {u.name}
              {u.username && <span className="muted small"> ({u.username})</span>}
              <br />
              <span className="muted small">
                {ROLE_LABELS[u.role]}
                {!u.active && ' · Inactivo'}
              </span>
            </span>
            {u.role === 'mesero' && u.active && (
              <button type="button" className="btn" aria-label={`Nuevo PIN para ${u.name}`} onClick={() => setResetting(u)}>
                Nuevo PIN
              </button>
            )}
            {canManage(u) && (
              <button
                type="button"
                className={u.active ? 'btn danger' : 'btn'}
                aria-label={`${u.active ? 'Desactivar' : 'Activar'} ${u.name}`}
                onClick={() =>
                  u.active ? setDeactivating(u) : void run(() => api('PUT', `/api/users/${u.id}`, { active: true }))
                }
              >
                {u.active ? 'Desactivar' : 'Activar'}
              </button>
            )}
          </div>
        ))}
      </section>

      {deactivating && (
        <div className="sheet-backdrop" onClick={() => setDeactivating(null)}>
          <div
            className="sheet"
            role="dialog"
            aria-label={`¿Desactivar a ${deactivating.name}? Ya no podrá entrar.`}
            onClick={(e) => e.stopPropagation()}
          >
            <h2>¿Desactivar a {deactivating.name}? Ya no podrá entrar.</h2>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                const u = deactivating;
                setDeactivating(null);
                void run(() => api('PUT', `/api/users/${u.id}`, { active: false }));
              }}
            >
              Desactivar
            </button>
            <button type="button" className="link-btn" onClick={() => setDeactivating(null)}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {resetting && (
        <div className="sheet-backdrop" onClick={() => setResetting(null)}>
          <div
            className="sheet"
            role="dialog"
            aria-label={`¿Generar un PIN nuevo para ${resetting.name}? El anterior dejará de funcionar.`}
            onClick={(e) => e.stopPropagation()}
          >
            <h2>¿Generar un PIN nuevo para {resetting.name}? El anterior dejará de funcionar.</h2>
            <button type="button" className="btn primary" onClick={() => void resetPin(resetting)}>
              Generar PIN
            </button>
            <button type="button" className="link-btn" onClick={() => setResetting(null)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The PIN is shown only here, once: the server keeps just its hash. */
function PinShown({ shown, onDone }: { shown: Shown; onDone: () => void }) {
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const print = async () => {
    setError('');
    setInfo('');
    try {
      await api('POST', `/api/users/${shown.id}/print-pin`, { pin: shown.pin });
      setInfo('PIN enviado a la impresora de caja');
    } catch (e) {
      setError(adminError(e));
    }
  };
  return (
    <div className="screen centered">
      <p className="pin-show" data-testid="pin-show">
        Entrégale este PIN a {shown.name}: <strong className="pin-big">{shown.pin}</strong>
      </p>
      <p className="muted">No se volverá a mostrar.</p>
      {error && <div className="error" role="alert">{error}</div>}
      {info && <div className="info">{info}</div>}
      <button type="button" className="btn" onClick={() => void print()}>
        Imprimir
      </button>
      <button type="button" className="btn primary" onClick={onDone}>
        Listo
      </button>
    </div>
  );
}

function WaiterForm({ onCreate, onCancel }: { onCreate: (name: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <section className="admin-card" aria-label="Registrar mesero">
      <label className="field">
        Nombre del mesero
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="order-actions">
        <button
          type="button"
          className="btn primary"
          disabled={busy || !name.trim()}
          onClick={() => {
            setBusy(true);
            void onCreate(name.trim()).finally(() => setBusy(false));
          }}
        >
          Registrar
        </button>
        <button type="button" className="link-btn" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </section>
  );
}

type AdminBody = { name: string; username: string; password: string };

function AdminForm({ onCreate, onCancel }: { onCreate: (b: AdminBody) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = name.trim() && username.trim() && password;
  return (
    <section className="admin-card" aria-label="Nuevo administrador">
      <label className="field">
        Nombre del administrador
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        Usuario
        <input autoCapitalize="none" value={username} onChange={(e) => setUsername(e.target.value)} />
      </label>
      <label className="field">
        Contraseña
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <div className="order-actions">
        <button
          type="button"
          className="btn primary"
          disabled={busy || !ready}
          onClick={() => {
            setBusy(true);
            void onCreate({ name: name.trim(), username: username.trim(), password }).finally(() => setBusy(false));
          }}
        >
          Crear administrador
        </button>
        <button type="button" className="link-btn" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </section>
  );
}
