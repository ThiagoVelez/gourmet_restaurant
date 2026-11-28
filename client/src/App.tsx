import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { useSession } from './state/session';
import { Login } from './screens/Login';
import { WaitingShift } from './screens/WaitingShift';
import { FloorPlan } from './screens/FloorPlan';
import { OrderScreen } from './screens/OrderScreen';
import { SplitBill } from './screens/SplitBill';
import { Caja } from './screens/Caja';
import { Dashboard } from './screens/Dashboard';
import { Reservations } from './screens/Reservations';
import { ChargeAccount } from './screens/ChargeAccount';
import { AdminHome } from './screens/admin/AdminHome';
import { MenuAdmin } from './screens/admin/MenuAdmin';
import { TablesAdmin } from './screens/admin/TablesAdmin';
import { PrintersAdmin } from './screens/admin/PrintersAdmin';
import { UsersAdmin } from './screens/admin/UsersAdmin';
import { ShiftAdmin } from './screens/admin/ShiftAdmin';
import { DatosRestaurante } from './screens/admin/DatosRestaurante';

/** Logged-in area: waiters need an open shift; dueño/admin always enter (they open it). */
function RequireSession() {
  const { user, shift } = useSession();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'mesero') {
    if (shift === undefined) return <div className="screen centered muted">Cargando…</div>;
    if (!shift) return <WaitingShift />;
  }
  return <Outlet />;
}

/** Caja and administration are for dueño/admin only; waiters go back to the floor plan. */
function RequireAdmin() {
  const { user } = useSession();
  if (user?.role !== 'dueno' && user?.role !== 'admin') return <Navigate to="/mesas" replace />;
  return <Outlet />;
}

export function App() {
  const { user } = useSession();
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/mesas" replace /> : <Login />} />
      <Route element={<RequireSession />}>
        <Route path="/mesas" element={<FloorPlan />} />
        <Route path="/mesas/:tableId" element={<OrderScreen />} />
        <Route path="/mesas/:tableId/dividir" element={<SplitBill />} />
        <Route path="/ventas" element={<Dashboard />} />
        <Route path="/reservas" element={<Reservations />} />
        <Route element={<RequireAdmin />}>
          <Route path="/caja" element={<Caja />} />
          <Route path="/caja/:accountId" element={<ChargeAccount />} />
          <Route path="/admin" element={<AdminHome />} />
          <Route path="/admin/menu" element={<MenuAdmin />} />
          <Route path="/admin/mesas" element={<TablesAdmin />} />
          <Route path="/admin/impresoras" element={<PrintersAdmin />} />
          <Route path="/admin/usuarios" element={<UsersAdmin />} />
          <Route path="/admin/turno" element={<ShiftAdmin />} />
          <Route path="/admin/restaurante" element={<DatosRestaurante />} />
        </Route>
        <Route path="*" element={<Navigate to="/mesas" replace />} />
      </Route>
    </Routes>
  );
}
