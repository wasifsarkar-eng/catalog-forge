import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { AppShell } from './components/AppShell';
import { Spinner } from './components/ui';
import { LoginPage, RegisterPage } from './pages/Auth';
import { DashboardPage } from './pages/Dashboard';

const Workspace = lazy(() => import('./pages/project/Workspace'));
const TemplatesPage = lazy(() => import('./pages/Templates'));
const ExportProfilesPage = lazy(() => import('./pages/ExportProfiles'));
const NotificationsPage = lazy(() => import('./pages/Notifications'));
const AccountPage = lazy(() => import('./pages/Account'));
const AdminPages = lazy(() => import('./pages/admin/Admin'));

function Loading() {
  return (
    <div className="h-full flex items-center justify-center">
      <Spinner className="size-5" />
    </div>
  );
}

function RequireAuth({ children, staff }: { children: ReactNode; staff?: boolean }) {
  const { user, loading, isStaff } = useAuth();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (staff && !isStaff) return <Navigate to="/" replace />;
  return <>{children}</>;
}

export function App() {
  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="projects/:projectId/*" element={<Workspace />} />
          <Route path="templates" element={<TemplatesPage />} />
          <Route path="export-profiles" element={<ExportProfilesPage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="account" element={<AccountPage />} />
          <Route
            path="admin/*"
            element={
              <RequireAuth staff>
                <AdminPages />
              </RequireAuth>
            }
          />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
