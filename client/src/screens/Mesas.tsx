import { useSession } from '../state/session';

/** Placeholder until the floor screen is built. */
export function Mesas() {
  const { user, logout } = useSession();
  return (
    <div className="screen">
      <header className="topbar">
        <h1>Mesas</h1>
        <span className="muted">{user?.name}</span>
        <button type="button" className="btn" onClick={() => void logout()}>
          Salir
        </button>
      </header>
    </div>
  );
}
