import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Lock, Mail, MapPin, ShieldCheck, UserPlus } from 'lucide-react';
import { apiRequest, setMemorySessionToken } from '../lib/api.ts';
import { signInWithGoogle, signOutFirebase } from '../lib/firebase.ts';
import type { AuthUser, StudentSignupPolicy } from '../types/index.ts';

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
  initialTab?: 'login' | 'register';
  deepLinkHint?: {
    action: string | null;
    eventId: number | null;
    ref: string | null;
  } | null;
}

type AuthTab = 'login' | 'register';

export function AuthScreen({
  onAuthenticated,
  initialTab = 'login',
  deepLinkHint = null,
}: AuthScreenProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [tab, setTab] = useState<AuthTab>(initialTab);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Login fields
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Student registration fields
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regNumber, setRegNumber] = useState('');
  const [regDepartment, setRegDepartment] = useState('Computer Science');
  const [regYear, setRegYear] = useState('3rd Year');
  const [regSection, setRegSection] = useState('A');
  const [signupPolicy, setSignupPolicy] = useState<StudentSignupPolicy>('open');

  useEffect(() => {
    let active = true;
    apiRequest<{ studentSignupPolicy?: StudentSignupPolicy }>(
      '/api/auth/bootstrap-status',
      {},
      false,
    )
      .then((res) => {
        if (active && res.studentSignupPolicy) {
          setSignupPolicy(res.studentSignupPolicy);
        }
      })
      .catch(() => {
        // Keep safe default
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setTab(initialTab);
    setError(null);
  }, [initialTab]);

  const switchTab = (nextTab: AuthTab) => {
    setTab(nextTab);
    setError(null);
    const targetPath = nextTab === 'register' ? '/register' : '/login';
    if (location.pathname !== targetPath) {
      navigate(`${targetPath}${location.search}`, {
        state: location.state,
        replace: true,
      });
    }
  };

  const handleGoogleSignIn = async () => {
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

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await signOutFirebase().catch(() => undefined);
      const res = await apiRequest<{ token: string; user: AuthUser }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email: loginEmail, password: loginPassword }),
        },
        false,
      );
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await signOutFirebase().catch(() => undefined);
      const res = await apiRequest<{ token: string; user: AuthUser }>(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify({
            name: regName,
            email: regEmail,
            password: regPassword,
            registerNumber: regNumber,
            department: regDepartment,
            year: regYear,
            section: regSection,
          }),
        },
        false,
      );
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            CampusPulse
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#workflow" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Geofencing
            </a>
            <a href="#workflow" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Student Rosters
            </a>
            <a href="#workflow" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Excel Reports
            </a>
            <a href="#workflow" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Email Automation
            </a>
          </nav>
          <div className="flex items-center gap-3 shrink-0">
            <Link
              to="/admin/login"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
              <span>Admin Login</span>
            </Link>
            <button
              type="button"
              onClick={() => switchTab('register')}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Student Registration
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-10 lg:py-16 grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
        <section id="workflow" className="lg:col-span-6 space-y-8 pt-2">
          <div className="space-y-4">
            <p className="text-xs font-medium text-blue-700">
              College Attendance Monitoring Platform · Role-Based Access
            </p>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 leading-tight">
              Verified location-based attendance for campus labs, workshops, and seminars.
            </h1>
            <p className="text-base text-slate-600 leading-relaxed max-w-xl">
              Administrators define circular campus geofences, import student rosters from Excel,
              CSV, or Google Sheets, monitor live check-ins, draft personalized absentee notices
              with Gemini, and export event-isolated Excel attendance reports.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-2 border-t border-slate-200">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <MapPin className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <span>Server-Verified Geofencing</span>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed">
                Haversine distance, GPS accuracy thresholds, and impossible-travel checks run on the
                backend for every check-in attempt.
              </p>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <CheckCircle2 className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <span>Event-Wise Excel Reporting</span>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed">
                Download formatted single-event .xlsx workbooks with summary metrics, timestamps,
                coordinates, and automatic absentee detection.
              </p>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Mail className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <span>Personalized Absentee Workflows</span>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed">
                Generate context-aware reminders and absentee notices individually per student, then
                review submitted student explanations in one place.
              </p>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <span>Strict Admin & Student Isolation</span>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed">
                Students can only view their own attendance status, register for open events, and
                submit explanations—never access administrative data.
              </p>
            </div>
          </div>
        </section>

        <section className="lg:col-span-6 lg:max-w-lg lg:ml-auto w-full">
          <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
            <div className="space-y-1">
              <h2 className="text-xl font-bold text-slate-900">Access CampusPulse</h2>
              <p className="text-sm text-slate-600">
                Sign in with your institutional Google account or college credentials.
              </p>
            </div>

            {deepLinkHint?.eventId && (
              <div className="bg-blue-50 border border-blue-200 rounded-lg px-3.5 py-2.5 text-xs text-blue-950 space-y-0.5">
                <p className="font-semibold">
                  {deepLinkHint.action === 'respond'
                    ? `Direct Link: Event #${deepLinkHint.eventId} Absence Explanation`
                    : `Direct Link: Event #${deepLinkHint.eventId}`}
                  {deepLinkHint.ref ? ` (${deepLinkHint.ref})` : ''}
                </p>
                <p className="text-blue-900">
                  Sign in with your registered student email and CampusPulse will open that event&apos;s{' '}
                  {deepLinkHint.action === 'respond' ? 'response form' : 'attendance view'} immediately.
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogleSignIn}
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
              <span>{googleLoading ? 'Connecting to Google...' : 'Continue with Google Account'}</span>
            </button>

            <div className="relative flex items-center py-1">
              <div className="flex-grow border-t border-slate-200" />
              <span className="shrink-0 mx-3 text-xs text-slate-400">or college email credentials</span>
              <div className="flex-grow border-t border-slate-200" />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => switchTab('login')}
                className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  tab === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => switchTab('register')}
                className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  tab === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Student Sign Up
              </button>
            </div>

            {error && (
              <div
                role="alert"
                className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5"
              >
                {error}
              </div>
            )}

            {tab === 'login' && (
              <form onSubmit={handleLoginSubmit} className="space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-medium text-slate-700 mb-1">
                    College Email Address
                  </label>
                  <input
                    id="login-email"
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="student@college.edu"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="login-password" className="block text-xs font-medium text-slate-700 mb-1">
                    Password
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors disabled:opacity-60"
                >
                  <Lock className="w-4 h-4" aria-hidden="true" />
                  <span>{loading ? 'Signing in...' : 'Sign In'}</span>
                </button>
              </form>
            )}

            {tab === 'register' && (
              <form onSubmit={handleRegisterSubmit} className="space-y-3.5">
                <div
                  className={`text-xs rounded-lg px-3 py-2 border ${
                    signupPolicy === 'uploaded_only'
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-slate-50 border-slate-200 text-slate-600'
                  }`}
                >
                  {signupPolicy === 'uploaded_only'
                    ? 'Restricted enrollment active: register using the exact college email uploaded by your administrator to activate your account and set your password.'
                    : 'Open registration: create a student account, or use the exact college email uploaded by your administrator for an event to activate your roster access and set your password.'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="reg-name" className="block text-xs font-medium text-slate-700 mb-1">
                      Full Name
                    </label>
                    <input
                      id="reg-name"
                      type="text"
                      required
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      placeholder="Rahul Sharma"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label htmlFor="reg-number" className="block text-xs font-medium text-slate-700 mb-1">
                      Register Number
                    </label>
                    <input
                      id="reg-number"
                      type="text"
                      value={regNumber}
                      onChange={(e) => setRegNumber(e.target.value)}
                      placeholder="CS22B1012"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="reg-email" className="block text-xs font-medium text-slate-700 mb-1">
                    College Email Address
                  </label>
                  <input
                    id="reg-email"
                    type="email"
                    required
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    placeholder="rahul.sharma@college.edu"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label htmlFor="reg-dept" className="block text-xs font-medium text-slate-700 mb-1">
                      Department
                    </label>
                    <input
                      id="reg-dept"
                      type="text"
                      value={regDepartment}
                      onChange={(e) => setRegDepartment(e.target.value)}
                      className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label htmlFor="reg-year" className="block text-xs font-medium text-slate-700 mb-1">
                      Year
                    </label>
                    <select
                      id="reg-year"
                      value={regYear}
                      onChange={(e) => setRegYear(e.target.value)}
                      className="w-full px-2 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                    >
                      <option>1st Year</option>
                      <option>2nd Year</option>
                      <option>3rd Year</option>
                      <option>4th Year</option>
                      <option>PG</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="reg-sec" className="block text-xs font-medium text-slate-700 mb-1">
                      Section
                    </label>
                    <input
                      id="reg-sec"
                      type="text"
                      value={regSection}
                      onChange={(e) => setRegSection(e.target.value)}
                      className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="reg-password" className="block text-xs font-medium text-slate-700 mb-1">
                    Password (minimum 8 characters)
                  </label>
                  <input
                    id="reg-password"
                    type="password"
                    required
                    minLength={8}
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    placeholder="Create a secure password"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors disabled:opacity-60"
                >
                  <UserPlus className="w-4 h-4" aria-hidden="true" />
                  <span>{loading ? 'Creating account...' : 'Create Student Account'}</span>
                </button>
              </form>
            )}

            <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>Event coordinator or department admin?</span>
              <Link
                to="/admin/login"
                className="font-medium text-blue-700 hover:text-blue-800 hover:underline inline-flex items-center gap-1 whitespace-nowrap"
              >
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Admin Login</span>
              </Link>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
