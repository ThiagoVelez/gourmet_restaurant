import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSession } from '../state/session';
import { useConnection } from '../realtime';
import { outbox } from '../outbox';

export type PrinterStatus = Record<'cocina' | 'bar', 'ok' | 'sin_conexion' | 'sin_configurar'>;

export function Header({ printers, title = 'Mesas' }: { printers: PrinterStatus | null; title?: string }) {
  const { user, logout } = useSession();
  const connection = useConnection();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(() => outbox.pending().length);
  useEffect(() => {
    const update = () => setPending(outbox.pending().length);
    update();
    return outbox.subscribe(update);
  }, []);

  const admin = user?.role === 'dueno' || user?.role === 'admin';
  const close = () => setOpen(false);

  return (
    <header className="floor-header">
      <div className="topbar">
        <h1>{title}</h1>
        <span className="muted">{user?.name}</span>
        <button type="button" className="btn" aria-label="Menú" aria-expanded={open} onClick={() => setOpen(!open)}>
          ☰
        </button>
      </div>
      {open && (
        <nav className="menu">
          <Link to="/mesas" onClick={close}>Mesas</Link>
          <Link to="/reservas" onClick={close}>Reservas</Link>
          <Link to="/ventas" onClick={close}>{admin ? 'Dashboard' : 'Mis ventas'}</Link>
          {admin && <Link to="/caja" onClick={close}>Caja</Link>}
          {admin && <Link to="/admin" onClick={close}>Administración</Link>}
          <button type="button" className="link-btn" onClick={() => void logout()}>Salir</button>
        </nav>
      )}
      {printers?.cocina === 'sin_conexion' && <div className="banner danger">Impresora de cocina sin conexión</div>}
      {printers?.bar === 'sin_conexion' && <div className="banner danger">Impresora de bar sin conexión</div>}
      {connection === 'offline' && <div className="badge offline">Sin conexión con el servidor</div>}
      {pending > 0 && <div className="badge pending">{pending} pedidos pendientes de envío</div>}
    </header>
  );
}
