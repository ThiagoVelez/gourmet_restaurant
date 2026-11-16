import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { useSession } from './state/session';
import { Login } from './screens/Login';
import { WaitingShift } from './screens/WaitingShift';
import { FloorPlan } from './screens/FloorPlan';
import { OrderScreen } from './screens/OrderScreen';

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

export function App() {
  const { user } = useSession();
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/mesas" replace /> : <Login />} />
      <Route element={<RequireSession />}>
        <Route path="/mesas" element={<FloorPlan />} />
        <Route path="/mesas/:tableId" element={<OrderScreen />} />
        <Route path="*" element={<Navigate to="/mesas" replace />} />
      </Route>
    </Routes>
  );
}
