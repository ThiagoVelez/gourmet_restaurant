import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Header } from '../../components/Header';

const SECTIONS = [
  { path: 'menu', label: 'Menú' },
  { path: 'mesas', label: 'Mesas' },
  { path: 'impresoras', label: 'Impresoras' },
  { path: 'usuarios', label: 'Usuarios' },
  { path: 'turno', label: 'Turno' },
  { path: 'restaurante', label: 'Datos del restaurante' },
];

export function AdminHome() {
  return (
    <div className="admin">
      <Header printers={null} title="Administración" />
      <nav className="admin-sections">
        {SECTIONS.map((s) => (
          <Link key={s.path} className="admin-section-link" to={`/admin/${s.path}`}>
            {s.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

/** Title bar of an admin section, with a back button to the sections menu. */
export function AdminTopbar({ title, children }: { title: string; children?: ReactNode }) {
  const navigate = useNavigate();
  return (
    <div className="topbar">
      <button type="button" className="btn" aria-label="Volver" onClick={() => navigate('/admin')}>
        ←
      </button>
      <h1>{title}</h1>
      {children}
    </div>
  );
}
