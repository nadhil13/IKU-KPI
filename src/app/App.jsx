import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { AuthProvider } from '../features/auth/context/AuthContext';
import { useAuth } from '../features/auth/hooks/useAuth';
import PublicLayout from '../layouts/PublicLayout';
import InternalLayout from '../layouts/InternalLayout';
import ErrorBoundary from '../shared/components/ErrorBoundary';
import { startPwaAutoUpdateWatcher } from '../lib/pwaNotifications';

import Home from '../features/landing/pages/Home';
import Login from '../features/auth/pages/Login';

const Glossary = lazy(() => import('../features/landing/pages/Glossary'));
const FAQ = lazy(() => import('../features/landing/pages/FAQ'));

const Dashboard = lazy(() => import('../features/internal/pages/Dashboard'));
const UserManual = lazy(() => import('../features/internal/pages/UserManual'));
const Users = lazy(() => import('../features/internal/pages/Users'));
const TeamPIC = lazy(() => import('../features/internal/pages/TeamPIC'));
const Profile = lazy(() => import('../features/internal/pages/Profile'));
const AdminPRPDashboard = lazy(() => import('../features/internal/pages/AdminPRPDashboard'));
const PRPGovernance = lazy(() => import('../features/internal/pages/PRPGovernance'));

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        minHeight: '45vh',
        display: 'grid',
        placeItems: 'center',
        padding: '2rem',
        color: '#475569',
        fontFamily: 'var(--ent-mono, monospace)',
        fontSize: '0.78rem',
        letterSpacing: '0.08em',
      }}
    >
      Memuat modul ruang kerja KPI...
    </div>
  );
}

function AdminOnlyUsers() {
  const { currentUser } = useAuth();
  if (currentUser?.role === 'pimpinan') return <Navigate to="/internal/executive" replace />;
  return currentUser?.role === 'superadmin_prp' && currentUser?.status !== 'Nonaktif'
    ? <Users />
    : <Navigate to="/internal/profile" replace />;
}

function SuperadminOnly({ children }) {
  const { currentUser } = useAuth();
  if (currentUser?.role === 'pimpinan') return <Navigate to="/internal/executive" replace />;
  return currentUser?.role === 'superadmin_prp' && currentUser?.status !== 'Nonaktif'
    ? children
    : <Navigate to="/internal/profile" replace />;
}

function PimpinanOrAdmin({ children }) {
  const { currentUser } = useAuth();
  if (!currentUser || currentUser.status === 'Nonaktif') {
    return <Navigate to="/login" replace />;
  }
  return ['pimpinan', 'superadmin_prp'].includes(currentUser.role)
    ? children
    : <Navigate to="/internal" replace />;
}

function NoPimpinanRoute({ children }) {
  const { currentUser } = useAuth();
  if (currentUser?.role === 'pimpinan') {
    return <Navigate to="/internal/executive" replace />;
  }
  return children;
}

function SpiOnly({ children }) {
  const { currentUser } = useAuth();
  if (!currentUser || currentUser.status === 'Nonaktif') {
    return <Navigate to="/login" replace />;
  }
  if (currentUser.role === 'pimpinan') {
    return <Navigate to="/internal/executive" replace />;
  }
  return currentUser.role === 'spi'
    ? children
    : <Navigate to="/internal" replace />;
}

function SpiOrAdmin({ children }) {
  const { currentUser } = useAuth();
  if (!currentUser || currentUser.status === 'Nonaktif') {
    return <Navigate to="/login" replace />;
  }
  if (currentUser.role === 'pimpinan') {
    return <Navigate to="/internal/executive" replace />;
  }
  return ['spi', 'superadmin_prp'].includes(currentUser.role)
    ? children
    : <Navigate to="/internal/dashboard" replace />;
}

function InternalIndex() {
  const { currentUser } = useAuth();
  const { search } = useLocation();
  if (currentUser?.role === 'superadmin_prp') {
    return <Navigate to={`/internal/admin${search}`} replace />;
  }
  if (currentUser?.role === 'pimpinan') {
    return <Navigate to={`/internal/executive${search}`} replace />;
  }
  if (currentUser?.role === 'spi') {
    return <Navigate to={`/internal/spi-rekap${search}`} replace />;
  }
  return <Navigate to={`/internal/dashboard${search}`} replace />;
}

function KpiUnitInputRoute() {
  const { currentUser } = useAuth();
  const { search } = useLocation();
  if (currentUser?.role === 'pimpinan') {
    return <Navigate to={`/internal/executive${search}`} replace />;
  }
  if (currentUser?.role === 'spi') {
    return <Navigate to={`/internal/spi-kpi${search}`} replace />;
  }
  if (currentUser?.role === 'superadmin_prp') {
    const params = new URLSearchParams(search);
    if (!params.has('tab')) params.set('tab', 'submissions');
    return <Navigate to={`/internal/admin/governance?${params.toString()}`} replace />;
  }
  return <Dashboard mode="unit-input" />;
}

function KpiUnitDashboardRoute() {
  const { currentUser } = useAuth();
  const { search } = useLocation();
  if (currentUser?.role === 'pimpinan') {
    return <Navigate to={`/internal/executive${search}`} replace />;
  }
  if (currentUser?.role === 'spi') {
    return <Navigate to={`/internal/spi-rekap${search}`} replace />;
  }
  if (currentUser?.role === 'superadmin_prp') {
    return <Navigate to={`/internal/admin${search}`} replace />;
  }
  return <Dashboard mode="unit-dashboard" />;
}

function PwaAutoUpdateBridge() {
  useEffect(() => startPwaAutoUpdateWatcher(), []);
  return null;
}

function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AuthProvider>
        <BrowserRouter>
          <PwaAutoUpdateBridge />
          <ErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <Routes>
                {/* Public Routes (Khusus KPI) */}
                <Route path="/" element={<PublicLayout />}>
                  <Route index element={<Home />} />
                  <Route path="about" element={<Navigate to="/" replace />} />
                  <Route path="framework" element={<Navigate to="/" replace />} />
                  <Route path="guide" element={<Navigate to="/" replace />} />
                  <Route path="documents" element={<Navigate to="/" replace />} />
                  <Route path="glossary" element={<Glossary />} />
                  <Route path="faq" element={<FAQ />} />
                </Route>

                <Route path="/login" element={<Login />} />

                {/* Internal Routes (Khusus KPI) */}
                <Route path="/internal" element={<InternalLayout />}>
                  <Route index element={<InternalIndex />} />
                  <Route path="executive" element={<PimpinanOrAdmin><AdminPRPDashboard executiveOnly /></PimpinanOrAdmin>} />
                  <Route path="guide" element={<NoPimpinanRoute><UserManual /></NoPimpinanRoute>} />
                  <Route path="dashboard" element={<KpiUnitDashboardRoute />} />
                  <Route path="kpi" element={<KpiUnitInputRoute />} />
                  <Route path="spi-kpi" element={<SpiOnly><Dashboard mode="spi-input" /></SpiOnly>} />
                  <Route path="spi-rekap" element={<SpiOrAdmin><Dashboard mode="spi-rekap" /></SpiOrAdmin>} />
                  <Route path="admin" element={<SuperadminOnly><AdminPRPDashboard /></SuperadminOnly>} />
                  <Route path="admin/governance" element={<SuperadminOnly><PRPGovernance /></SuperadminOnly>} />
                  <Route path="users" element={<AdminOnlyUsers />} />
                  <Route path="team" element={<NoPimpinanRoute><TeamPIC /></NoPimpinanRoute>} />
                  <Route path="documents" element={<NoPimpinanRoute><Navigate to="/internal/guide" replace /></NoPimpinanRoute>} />
                  <Route path="profile" element={<Profile />} />
                </Route>

                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </BrowserRouter>
      </AuthProvider>
    </MotionConfig>
  );
}

export default App;
