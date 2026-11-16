import { useSession } from '../state/session';

export function WaitingShift() {
  const { user, logout } = useSession();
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
