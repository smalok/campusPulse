import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Lock, ShieldCheck } from 'lucide-react';
import { apiRequest, setMemorySessionToken } from '../lib/api.ts';
import { signInWithGoogle, signOutFirebase } from '../lib/firebase.ts';
import type { AuthUser } from '../types/index.ts';

interface AdminLoginPageProps {
  onAuthenticated: (user: AuthUser) => void;
  currentStudentEmail?: string | null;
  onSignOutCurrent?: () => void;
}

export function AdminLoginPage({
  onAuthenticated,
  currentStudentEmail = null,
  onSignOutCurrent,
}: AdminLoginPageProps) {
  const [hasLocalAdmin, setHasLocalAdmin] = useState<boolean>(true);
  const [showBootstrapClaim, setShowBootstrapClaim] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One-time Main Admin bootstrap (hidden automatically once any admin exists in PostgreSQL)
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');

  useEffect(() => {
    let active = true;
    apiRequest<{ hasLocalAdmin: boolean }>('/api/auth/bootstrap-status', {}, false)
      .then((res) => {
        if (active) setHasLocalAdmin(res.hasLocalAdmin);
      })
      .catch(() => {
        // Keep safe default
      });
    return () => {
      active = false;
    };
  }, []);

  const rejectNonAdminSession = async (signedInEmail: string) => {
    setMemorySessionToken(null);
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // Ignore logout error
    }
    try {
      await signOutFirebase();
    } catch {
      // Ignore Firebase error
    }
    setError(
      `Account ${signedInEmail} is registered as a Student, not an Administrator. Use Student Sign In on the main portal.`,
    );
  };

  const handleGoogleAdminSignIn = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      setMemorySessionToken(null);
      const cred = await signInWithGoogle();
      const idToken = await cred.user.getIdToken();
      const { user } = await apiRequest<{ user: AuthUser }>('/api/auth/session', {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (user.role !== 'admin') {
        await rejectNonAdminSession(user.email);
        return;
      }
      onAuthenticated(user);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      if (!msg.includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleAdminLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await signOutFirebase().catch(() => undefined);
      const res = await apiRequest<{ token: string; user: AuthUser }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        },
        false,
      );
      if (res.user.role !== 'admin') {
        await rejectNonAdminSession(res.user.email);
        return;
      }
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Administrator sign in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleClaimAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await signOutFirebase().catch(() => undefined);
      const res = await apiRequest<{ token: string; user: AuthUser }>(
        '/api/auth/claim-admin',
        {
          method: 'POST',
          body: JSON.stringify({
            name: setupName,
            email: setupEmail,
            password: setupPassword,
          }),
        },
        false,
      );
      setMemorySessionToken(res.token);
      setHasLocalAdmin(true);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to initialize Main Admin.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            CampusPulse
          </Link>
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 rounded-lg transition-colors whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Back to Student Landing</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 max-w-md w-full space-y-6">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-50 text-blue-800 text-xs font-semibold border border-blue-200">
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Administrator Portal</span>
            </div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Administrator Sign In
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Sign in with credentials provisioned by your Main Administrator or an authorized
              institutional Google account. Public registration is disabled for admin accounts.
            </p>
          </div>

          {currentStudentEmail && (
            <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 space-y-2">
              <p>
                Signed in as student <strong>{currentStudentEmail}</strong>. Sign in with
                Administrator credentials below to switch accounts.
              </p>
              <div className="flex items-center gap-3">
                <Link
                  to="/student/events"
                  className="font-semibold text-amber-950 underline hover:text-amber-800"
                >
                  Return to Student Portal
                </Link>
                {onSignOutCurrent && (
                  <button
                    type="button"
                    onClick={onSignOutCurrent}
                    className="font-medium text-amber-900 underline hover:text-amber-950"
                  >
                    Sign out current session
                  </button>
                )}
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5"
            >
              {error}
            </div>
          )}

          {!showBootstrapClaim ? (
            <>
              <button
                type="button"
                onClick={handleGoogleAdminSignIn}
                disabled={googleLoading}
                className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors disabled:opacity-60"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.89c2.28-2.1 3.53-5.2 3.53-8.87Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.89-3c-1.07.72-2.44 1.15-4.05 1.15-3.12 0-5.76-2.11-6.7-4.95H1.29v3.1A12 12 0 0 0 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.29a12 12 0 0 0 0 10.8l4.01-3.1Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.6l4.01 3.1c.94-2.84 3.58-4.95 6.7-4.95Z"
                  />
                </svg>
                <span>
                  {googleLoading ? 'Verifying Google Admin...' : 'Continue with Google Admin Account'}
                </span>
              </button>

              <div className="relative flex items-center">
                <div className="flex-grow border-t border-slate-200" />
                <span className="shrink-0 mx-3 text-xs text-slate-400">or admin credentials</span>
                <div className="flex-grow border-t border-slate-200" />
              </div>

              <form onSubmit={handleAdminLoginSubmit} className="space-y-4">
                <div>
                  <label htmlFor="admin-login-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Administrator Email
                  </label>
                  <input
                    id="admin-login-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@college.edu"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="admin-login-password" className="block text-xs font-medium text-slate-700 mb-1">
                    Password
                  </label>
                  <input
                    id="admin-login-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your administrator password"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-60"
                >
                  <Lock className="w-4 h-4" aria-hidden="true" />
                  <span>{loading ? 'Signing in...' : 'Sign In as Administrator'}</span>
                </button>
              </form>

              {!hasLocalAdmin && (
                <div className="pt-2 border-t border-slate-100 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setShowBootstrapClaim(true);
                      setError(null);
                    }}
                    className="text-xs font-medium text-blue-700 hover:text-blue-800"
                  >
                    First-time deployment? Initialize Main Administrator
                  </button>
                </div>
              )}
            </>
          ) : (
            <form onSubmit={handleClaimAdminSubmit} className="space-y-4">
              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3">
                Initial institutional setup: create the first Main Administrator account. This locks
                permanently once claimed.
              </p>
              <div>
                <label htmlFor="claim-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Administrator Name
                </label>
                <input
                  id="claim-name"
                  type="text"
                  required
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  placeholder="Dr. Meera Subramanian"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="claim-email" className="block text-xs font-medium text-slate-700 mb-1">
                  Administrator Email
                </label>
                <input
                  id="claim-email"
                  type="email"
                  required
                  value={setupEmail}
                  onChange={(e) => setSetupEmail(e.target.value)}
                  placeholder="admin@college.edu"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="claim-password" className="block text-xs font-medium text-slate-700 mb-1">
                  Password (min. 8 chars)
                </label>
                <input
                  id="claim-password"
                  type="password"
                  required
                  minLength={8}
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  placeholder="Create a strong password"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowBootstrapClaim(false);
                    setError(null);
                  }}
                  className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                >
                  Back to Sign In
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-60"
                >
                  <span>{loading ? 'Setting up...' : 'Claim Main Admin'}</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
