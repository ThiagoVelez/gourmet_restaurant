import { useEffect } from 'react';
import { refreshShift, useSession } from '../state/session';

/** Safety net when the "shift" realtime event is missed (socket dropped while the phone slept). */
const POLL_MS = 15_000;

export function WaitingShift() {
  const { user, logout } = useSession();
  useEffect(() => {
    const timer = setInterval(() => void refreshShift(), POLL_MS);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="screen centered">
      <h1>Esperando apertura del turno</h1>
      <p className="muted">
        {user?.name ? `Hola, ${user.name}. ` : ''}Cuando el administrador abra el turno podrás empezar.
      </p>
      <button type="button" className="btn" onClick={() => void logout()}>
        Salir
      </button>
    </div>
  );
}
