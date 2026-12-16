/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { onAuthStateChanged } from 'firebase/auth';
import { AdminLoginPage } from './components/AdminLoginPage.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { AdminDashboard } from './components/admin/AdminDashboard.tsx';
import { StudentPortal } from './components/student/StudentPortal.tsx';
import {
  apiRequest,
  clearCampusPulseViewCache,
  getMemorySessionToken,
  setMemorySessionToken,
} from './lib/api.ts';
import { auth, signOutFirebase } from './lib/firebase.ts';
import type { AuthUser } from './types/index.ts';

interface DeepLinkHint {
  action: string | null;
  eventId: number | null;
  ref: string | null;
}

function getSafeReturnPath(state: unknown): string | null {
  if (!state || typeof state !== 'object') return null;
  const rawFrom = (state as { from?: unknown }).from;
  if (typeof rawFrom !== 'string') return null;
  if (!rawFrom.startsWith('/') || rawFrom.startsWith('//')) return null;
  return rawFrom;
}

function readDeepLinkFromLocation(search: string, state?: unknown): DeepLinkHint | null {
  const params = new URLSearchParams(search);
  const rawEventId = params.get('eventId');
  let parsedEventId = rawEventId ? Number(rawEventId) : null;
  if ((!parsedEventId || !Number.isInteger(parsedEventId) || parsedEventId <= 0) && state) {
    const fromPath = getSafeReturnPath(state);
    const match = fromPath?.match(/^\/student\/events\/(\d+)/);
    if (match) {
      parsedEventId = Number(match[1]);
    }
  }
  const action = params.get('action');
  const ref = params.get('ref');
  if (!action && !parsedEventId && !ref) return null;
  return {
    action,
    eventId: parsedEventId && Number.isInteger(parsedEventId) && parsedEventId > 0 ? parsedEventId : null,
    ref,
  };
}

function getDefaultPathForUser(user: AuthUser): string {
  return user.role === 'admin' ? '/admin/events' : '/student/events';
}

function resolvePostLoginDestination(user: AuthUser, search: string, state: unknown): string {
  const deepLink = readDeepLinkFromLocation(search);
  if (user.role === 'student' && deepLink?.eventId) {
    return `/student/events/${deepLink.eventId}${search}`;
  }
  const returnPath = getSafeReturnPath(state);
  if (returnPath) {
    if (user.role === 'admin' && returnPath.startsWith('/admin') && returnPath !== '/admin/login') {
      if (
        (returnPath.startsWith('/admin/team') || returnPath.startsWith('/admin/mail-settings')) &&
        !user.isMainAdmin
      ) {
        return '/admin/events';
      }
      return returnPath;
    }
    if (user.role === 'student' && returnPath.startsWith('/student')) {
      return returnPath;
    }
  }
  return getDefaultPathForUser(user);
}

interface ProtectedRouteProps {
  user: AuthUser | null;
  allowedRoles: Array<'admin' | 'student'>;
  requireMainAdmin?: boolean;
  loginPath: string;
  children: React.ReactElement;
}

function ProtectedRoute({
  user,
  allowedRoles,
  requireMainAdmin = false,
  loginPath,
  children,
}: ProtectedRouteProps) {
  const location = useLocation();
  if (!user) {
    const from = `${location.pathname}${location.search}`;
    const loginSearch = loginPath === '/login' ? location.search : '';
    return <Navigate to={`${loginPath}${loginSearch}`} replace state={{ from }} />;
  }
  if (!allowedRoles.includes(user.role)) {
    return <Navigate to={getDefaultPathForUser(user)} replace />;
  }
  if (requireMainAdmin && !user.isMainAdmin) {
    return <Navigate to="/admin/events" replace />;
  }
  return children;
}

function PublicAuthRoute({
  user,
  initialTab,
  onAuthenticated,
}: {
  user: AuthUser | null;
  initialTab: 'login' | 'register';
  onAuthenticated: (user: AuthUser) => void;
}) {
  const location = useLocation();
  const deepLinkHint = readDeepLinkFromLocation(location.search, location.state);

  if (user) {
    return <Navigate to={resolvePostLoginDestination(user, location.search, location.state)} replace />;
  }

  return (
    <AuthScreen
      onAuthenticated={onAuthenticated}
      initialTab={initialTab}
      deepLinkHint={deepLinkHint}
    />
  );
}

function AdminLoginRoute({
  user,
  onAuthenticated,
  onSignOutStudent,
}: {
  user: AuthUser | null;
  onAuthenticated: (user: AuthUser) => void;
  onSignOutStudent: () => void;
}) {
  const location = useLocation();
  if (user?.role === 'admin') {
    return <Navigate to={resolvePostLoginDestination(user, location.search, location.state)} replace />;
  }
  return (
    <AdminLoginPage
      onAuthenticated={onAuthenticated}
      currentStudentEmail={user?.role === 'student' ? user.email : null}
      onSignOutCurrent={onSignOutStudent}
    />
  );
}

export default function App() {
  const navigate = useNavigate();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  // Google Maps Platform Demo Key Quota Defense listener
  useEffect(() => {
    const onQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  // Hydrate persistent HttpOnly cookie or Firebase Auth session on load/refresh
  useEffect(() => {
    let mounted = true;

    const bootstrapSession = async () => {
      try {
        await auth.authStateReady();
        const res = await apiRequest<{ user: AuthUser }>('/api/auth/me', {}, true, false);
        if (mounted) {
          setUser(res.user);
        }
      } catch {
        if (mounted && !getMemorySessionToken()) {
          setUser(null);
        }
      } finally {
        if (mounted) {
          setInitializing(false);
        }
      }
    };

    void bootstrapSession();

    const onSessionExpired = () => {
      if (mounted) {
        clearCampusPulseViewCache();
        setUser(null);
      }
    };
    window.addEventListener('cp-session-expired', onSessionExpired);

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser || getMemorySessionToken()) return;
      try {
        const res = await apiRequest<{ user: AuthUser }>('/api/auth/me', {}, true, false);
        if (mounted) setUser(res.user);
      } catch {
        // Ignore transient checks handled during bootstrap
      }
    });

    return () => {
      mounted = false;
      window.removeEventListener('cp-session-expired', onSessionExpired);
      unsubscribe();
    };
  }, []);

  const handleSignOut = async (redirectTo?: string) => {
    const nextRoute = redirectTo || (user?.role === 'admin' ? '/admin/login' : '/login');
    setMemorySessionToken(null);
    clearCampusPulseViewCache();
    setUser(null);
    navigate(nextRoute, { replace: true });
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // Ignore network error during logout cleanup
    }
    try {
      await signOutFirebase();
    } catch {
      // Ignore if not using Firebase session
    }
  };

  const renderAdminDashboard = (section: 'overview' | 'emails' | 'audit' | 'admins' | 'mail', requireMainAdmin = false) => (
    <ProtectedRoute
      user={user}
      allowedRoles={['admin']}
      requireMainAdmin={requireMainAdmin}
      loginPath="/admin/login"
    >
      <AdminDashboard
        user={user!}
        section={section}
        onUserUpdated={setUser}
        onSignOut={() => void handleSignOut('/admin/login')}
      />
    </ProtectedRoute>
  );

  const renderStudentPortal = (tab: 'my_events' | 'discover' | 'history' | 'inbox' | 'profile') => (
    <ProtectedRoute user={user} allowedRoles={['student']} loginPath="/login">
      <StudentPortal
        user={user!}
        tab={tab}
        onUserUpdated={setUser}
        onSignOut={() => void handleSignOut('/login')}
      />
    </ProtectedRoute>
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {initializing ? (
        <div className="min-h-screen flex items-center justify-center">
          <div className="text-sm text-slate-500">Loading CampusPulse...</div>
        </div>
      ) : (
        <Routes>
          <Route
            path="/"
            element={<PublicAuthRoute user={user} initialTab="login" onAuthenticated={setUser} />}
          />
          <Route
            path="/login"
            element={<PublicAuthRoute user={user} initialTab="login" onAuthenticated={setUser} />}
          />
          <Route
            path="/register"
            element={<PublicAuthRoute user={user} initialTab="register" onAuthenticated={setUser} />}
          />
          <Route
            path="/admin/login"
            element={
              <AdminLoginRoute
                user={user}
                onAuthenticated={setUser}
                onSignOutStudent={() => void handleSignOut('/admin/login')}
              />
            }
          />

          <Route
            path="/admin"
            element={
              <ProtectedRoute user={user} allowedRoles={['admin']} loginPath="/admin/login">
                <Navigate to="/admin/events" replace />
              </ProtectedRoute>
            }
          />
          <Route path="/admin/events" element={renderAdminDashboard('overview')} />
          <Route path="/admin/events/:eventId/:detailTab?" element={renderAdminDashboard('overview')} />
          <Route path="/admin/emails" element={renderAdminDashboard('emails')} />
          <Route path="/admin/audit" element={renderAdminDashboard('audit')} />
          <Route path="/admin/team" element={renderAdminDashboard('admins', true)} />
          <Route path="/admin/mail-settings" element={renderAdminDashboard('mail', true)} />
          <Route
            path="/admin/*"
            element={
              <ProtectedRoute user={user} allowedRoles={['admin']} loginPath="/admin/login">
                <Navigate to="/admin/events" replace />
              </ProtectedRoute>
            }
          />

          <Route
            path="/student"
            element={
              <ProtectedRoute user={user} allowedRoles={['student']} loginPath="/login">
                <Navigate to="/student/events" replace />
              </ProtectedRoute>
            }
          />
          <Route path="/student/events" element={renderStudentPortal('my_events')} />
          <Route path="/student/events/:eventId" element={renderStudentPortal('my_events')} />
          <Route path="/student/discover" element={renderStudentPortal('discover')} />
          <Route path="/student/history" element={renderStudentPortal('history')} />
          <Route path="/student/inbox" element={renderStudentPortal('inbox')} />
          <Route path="/student/profile" element={renderStudentPortal('profile')} />
          <Route
            path="/student/*"
            element={
              <ProtectedRoute user={user} allowedRoles={['student']} loginPath="/login">
                <Navigate to="/student/events" replace />
              </ProtectedRoute>
            }
          />

          <Route
            path="*"
            element={<Navigate to={user ? getDefaultPathForUser(user) : '/login'} replace />}
          />
        </Routes>
      )}
    </div>
  );
}
