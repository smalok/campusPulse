import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  Copy,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  ShieldMinus,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { AdminAccountItem, AuthUser, StudentSignupPolicy } from '../../types/index.ts';

interface AdminTeamPanelProps {
  currentUserId: number;
  onCurrentUserUpdated?: (user: AuthUser) => void;
}

function generateRandomPassword(length = 14): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$%';
  const bytes = new Uint8Array(length);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

export function AdminTeamPanel({ currentUserId, onCurrentUserUpdated }: AdminTeamPanelProps) {
  const [admins, setAdmins] = useState<AdminAccountItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mustChangePassword, setMustChangePassword] = useState(true);
  const [grantMainAdmin, setGrantMainAdmin] = useState(false);
  const [creating, setCreating] = useState(false);

  const [createdCredentials, setCreatedCredentials] = useState<{
    name: string;
    email: string;
    password: string;
  } | null>(null);
  const [copiedCredentials, setCopiedCredentials] = useState(false);

  const [resetTarget, setResetTarget] = useState<AdminAccountItem | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [promoteTarget, setPromoteTarget] = useState<AdminAccountItem | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [signupPolicy, setSignupPolicy] = useState<StudentSignupPolicy>('open');
  const [savingPolicy, setSavingPolicy] = useState(false);

  const activeMainAdminCount = admins.filter((a) => a.isMainAdmin && a.isActive).length;

  const loadAdmins = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [adminsRes, policyRes] = await Promise.all([
        apiRequest<{ admins: AdminAccountItem[] }>('/api/admin/admins'),
        apiRequest<{ studentSignupPolicy: StudentSignupPolicy }>(
          '/api/admin/settings/registration-policy',
        ).catch(() => ({ studentSignupPolicy: 'open' as StudentSignupPolicy })),
      ]);
      setAdmins(adminsRes.admins);
      setSignupPolicy(policyRes.studentSignupPolicy);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load administrators.');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleUpdateSignupPolicy = async (nextPolicy: StudentSignupPolicy) => {
    setSavingPolicy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ studentSignupPolicy: StudentSignupPolicy }>(
        '/api/admin/settings/registration-policy',
        {
          method: 'PUT',
          body: JSON.stringify({ studentSignupPolicy: nextPolicy }),
        },
      );
      setSignupPolicy(res.studentSignupPolicy);
      setFeedback(
        res.studentSignupPolicy === 'open'
          ? 'Student registration policy set to Open for All Students.'
          : 'Student registration policy restricted to Pre-Uploaded / Invited Students Only.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update registration policy.');
    } finally {
      setSavingPolicy(false);
    }
  };

  useEffect(() => {
    void loadAdmins();
  }, [loadAdmins]);

  const handleCreateSubAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setCreating(true);
    try {
      const submittedEmail = email.trim().toLowerCase();
      const submittedName = name.trim();
      const submittedPassword = password;

      const created = await apiRequest<{ admin: AdminAccountItem }>('/api/admin/admins', {
        method: 'POST',
        body: JSON.stringify({
          name: submittedName,
          email: submittedEmail,
          password: submittedPassword,
          mustChangePassword,
          grantMainAdmin,
        }),
      });

      setCreatedCredentials({
        name: submittedName,
        email: submittedEmail,
        password: submittedPassword,
      });
      setCopiedCredentials(false);
      setName('');
      setEmail('');
      setPassword('');
      setGrantMainAdmin(false);
      setFeedback(
        `${created.admin.isMainAdmin ? 'Co-Main Admin' : 'Sub-admin'} account created for ${submittedEmail}.`,
      );
      await loadAdmins();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create sub-admin account.');
    } finally {
      setCreating(false);
    }
  };

  const handleCopyCredentials = async () => {
    if (!createdCredentials) return;
    const text = `CampusPulse Administrator Access\nName: ${createdCredentials.name}\nEmail: ${createdCredentials.email}\nTemporary Password: ${createdCredentials.password}\nPortal: ${window.location.origin}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCredentials(true);
    } catch {
      setError('Unable to copy to clipboard automatically. Please copy the credentials manually.');
    }
  };

  const handleToggleActive = async (admin: AdminAccountItem) => {
    setError(null);
    setFeedback(null);
    setBusyId(admin.id);
    try {
      await apiRequest<{ admin: AdminAccountItem }>(`/api/admin/admins/${admin.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !admin.isActive }),
      });
      setFeedback(
        admin.isActive
          ? `Deactivated ${admin.email}. Active sessions will be blocked immediately.`
          : `Reactivated ${admin.email}.`,
      );
      await loadAdmins();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update administrator status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setError(null);
    setFeedback(null);
    setBusyId(resetTarget.id);
    try {
      await apiRequest<{ admin: AdminAccountItem }>(`/api/admin/admins/${resetTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ newPassword: resetPassword, mustChangePassword: true }),
      });
      setCreatedCredentials({
        name: resetTarget.name,
        email: resetTarget.email,
        password: resetPassword,
      });
      setCopiedCredentials(false);
      setFeedback(`Password reset for ${resetTarget.email}.`);
      setResetTarget(null);
      setResetPassword('');
      await loadAdmins();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset sub-admin password.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteSubAdmin = async (admin: AdminAccountItem) => {
    if (
      !window.confirm(
        `Remove sub-admin account for ${admin.email}? Past audit logs and events remain intact.`,
      )
    ) {
      return;
    }
    setError(null);
    setFeedback(null);
    setBusyId(admin.id);
    try {
      await apiRequest(`/api/admin/admins/${admin.id}`, { method: 'DELETE' });
      setFeedback(`Removed sub-admin account ${admin.email}.`);
      await loadAdmins();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete sub-admin.');
    } finally {
      setBusyId(null);
    }
  };

  const handleMainAdminChange = async (
    target: AdminAccountItem,
    mode: 'grant' | 'transfer' | 'demote',
  ) => {
    if (
      mode === 'demote' &&
      !window.confirm(
        target.id === currentUserId
          ? 'Step down to Sub-Admin? You will lose access to Admin Team and Mail Settings immediately.'
          : `Demote ${target.email} from Main Admin to Sub-Admin?`,
      )
    ) {
      return;
    }

    setError(null);
    setFeedback(null);
    setBusyId(target.id);
    try {
      const res = await apiRequest<{ admin: AdminAccountItem; currentUser?: AuthUser }>(
        `/api/admin/admins/${target.id}/main-admin`,
        {
          method: 'POST',
          body: JSON.stringify({ mode }),
        },
      );
      setPromoteTarget(null);
      if (mode === 'transfer') {
        setFeedback(`Transferred Main Admin privileges to ${target.email}.`);
        if (res.currentUser) onCurrentUserUpdated?.(res.currentUser);
        return;
      }
      if (mode === 'grant') {
        setFeedback(
          `Granted Co-Main Admin access to ${target.email}. Both of you now hold Main Admin privileges.`,
        );
      } else {
        setFeedback(`Changed ${target.email} from Main Admin to Sub-Admin.`);
        if (target.id === currentUserId && res.currentUser) {
          onCurrentUserUpdated?.(res.currentUser);
          return;
        }
      }
      await loadAdmins();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update Main Admin privileges.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Administrator Team Access
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Main Administrators can add or delete admins, assign initial passwords, grant Co-Main Admin access while keeping their own role, or transfer Main Admin ownership to an existing sub-admin. Emails in <code className="font-mono text-xs">ADMIN_EMAILS</code> (.env) automatically receive Main Admin privileges.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3"
        >
          {error}
        </div>
      )}

      {feedback && (
        <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {createdCredentials && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-blue-950">
                Share Login Credentials with {createdCredentials.name}
              </h2>
              <p className="text-xs text-blue-800">
                Passwords are stored as salted scrypt hashes and cannot be viewed again once
                dismissed.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyCredentials}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-blue-700 hover:bg-blue-800 text-white rounded-lg"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{copiedCredentials ? 'Copied' : 'Copy Details'}</span>
              </button>
              <button
                type="button"
                onClick={() => setCreatedCredentials(null)}
                className="px-2.5 py-1.5 text-xs font-medium text-blue-900 border border-blue-300 rounded-lg hover:bg-blue-100"
              >
                Dismiss
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono bg-white border border-blue-200 rounded-lg p-3 text-slate-800">
            <div>Email: {createdCredentials.email}</div>
            <div>Password: {createdCredentials.password}</div>
          </div>
        </div>
      )}

      {/* Student Sign-Up Access Policy (Main Admin) */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Student Sign-Up Access Policy
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Choose whether anyone can register for a student account (open by default) or only emails
            pre-added to an event roster via Excel/manual upload can complete password registration.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={savingPolicy}
            onClick={() => void handleUpdateSignupPolicy('open')}
            className={`text-left p-3.5 rounded-lg border transition-colors ${
              signupPolicy === 'open'
                ? 'border-blue-600 bg-blue-50/70'
                : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <div className="text-xs font-semibold text-slate-900">
              Open for All Students (Default)
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Anyone can self-register for Open Events, and pre-uploaded students can claim their
              account with their password.
            </p>
          </button>
          <button
            type="button"
            disabled={savingPolicy}
            onClick={() => void handleUpdateSignupPolicy('uploaded_only')}
            className={`text-left p-3.5 rounded-lg border transition-colors ${
              signupPolicy === 'uploaded_only'
                ? 'border-blue-600 bg-blue-50/70'
                : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <div className="text-xs font-semibold text-slate-900">
              Pre-Uploaded Roster Emails Only
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Blocks unknown email sign-ups on Student Sign Up unless added by an Admin on an event
              sheet.
            </p>
          </button>
        </div>
      </div>

      {/* Create Sub-Admin Form */}
      <form
        onSubmit={handleCreateSubAdmin}
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        <div className="flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-blue-700" aria-hidden="true" />
          <h2 className="text-base font-semibold text-slate-900">Add Administrator</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="subadmin-name" className="block text-xs font-medium text-slate-700 mb-1">
              Full Name
            </label>
            <input
              id="subadmin-name"
              type="text"
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Prof. Ananya Rao"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label htmlFor="subadmin-email" className="block text-xs font-medium text-slate-700 mb-1">
              Admin Email
            </label>
            <input
              id="subadmin-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ananya.cse@college.edu"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="subadmin-password" className="text-xs font-medium text-slate-700">
                Initial Password
              </label>
              <button
                type="button"
                onClick={() => setPassword(generateRandomPassword())}
                className="text-xs font-medium text-blue-700 hover:text-blue-800 inline-flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" aria-hidden="true" />
                <span>Generate</span>
              </button>
            </div>
            <input
              id="subadmin-password"
              type="text"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Min. 8 characters"
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pt-1">
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={mustChangePassword}
                onChange={(e) => setMustChangePassword(e.target.checked)}
                className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>Prompt admin to set a personal password on first sign-in</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={grantMainAdmin}
                onChange={(e) => setGrantMainAdmin(e.target.checked)}
                className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>Grant Co-Main Admin access immediately (can add/delete admins &amp; configure Mail Settings)</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0"
          >
            <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{creating ? 'Creating...' : grantMainAdmin ? 'Create Main Admin' : 'Create Sub-Admin'}</span>
          </button>
        </div>
      </form>

      {/* Admin Directory Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            Configured Administrators ({admins.length})
          </h2>
        </div>

        {loading ? (
          <div className="p-6 text-sm text-slate-500">Loading administrator accounts...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-600">
                  <th className="py-2.5 px-4">Administrator</th>
                  <th className="py-2.5 px-4">Privilege</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Created</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {admins.map((admin) => (
                  <tr key={admin.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">
                        {admin.name}
                        {admin.id === currentUserId && (
                          <span className="ml-2 text-[11px] font-medium text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded">
                            You
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 font-mono">{admin.email}</div>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      {admin.isMainAdmin ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-800 font-semibold border border-blue-200">
                          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Main Admin</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium">
                          Sub-Admin
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <div className="flex flex-col gap-0.5">
                        <span
                          className={`font-semibold ${
                            admin.isActive ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {admin.isActive ? 'Active' : 'Disabled'}
                        </span>
                        {admin.mustChangePassword && (
                          <span className="text-amber-700">Temp password active</span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 font-mono tabular-nums whitespace-nowrap">
                      {new Date(admin.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {admin.isMainAdmin ? (
                        activeMainAdminCount > 1 ? (
                          <button
                            type="button"
                            disabled={busyId === admin.id}
                            onClick={() => void handleMainAdminChange(admin, 'demote')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-100"
                          >
                            <ShieldMinus className="w-3 h-3" aria-hidden="true" />
                            <span>
                              {admin.id === currentUserId
                                ? 'Step Down to Sub-Admin'
                                : 'Demote to Sub-Admin'}
                            </span>
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">
                            Sole Active Main Admin
                          </span>
                        )
                      ) : (
                        <div className="inline-flex flex-wrap justify-end items-center gap-2">
                          {admin.isActive && (
                            <button
                              type="button"
                              disabled={busyId === admin.id}
                              onClick={() => setPromoteTarget(admin)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-800 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100"
                            >
                              <ArrowLeftRight className="w-3 h-3" aria-hidden="true" />
                              <span>Main Admin Access</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyId === admin.id}
                            onClick={() => {
                              setResetTarget(admin);
                              setResetPassword(generateRandomPassword());
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-100"
                          >
                            <KeyRound className="w-3 h-3" aria-hidden="true" />
                            <span>Reset Password</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === admin.id}
                            onClick={() => handleToggleActive(admin)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium border rounded-md ${
                              admin.isActive
                                ? 'text-amber-800 border-amber-300 hover:bg-amber-50'
                                : 'text-emerald-800 border-emerald-300 hover:bg-emerald-50'
                            }`}
                          >
                            {admin.isActive ? (
                              <>
                                <UserX className="w-3 h-3" aria-hidden="true" />
                                <span>Disable</span>
                              </>
                            ) : (
                              <>
                                <UserCheck className="w-3 h-3" aria-hidden="true" />
                                <span>Activate</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={busyId === admin.id}
                            onClick={() => handleDeleteSubAdmin(admin)}
                            aria-label={`Delete sub-admin ${admin.email}`}
                            className="p-1.5 text-red-700 hover:bg-red-50 rounded-md border border-transparent hover:border-red-200"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Main Admin Promotion / Transfer Modal */}
      {promoteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Manage Main Admin access"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-5 space-y-4 shadow-lg">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Assign Main Admin Access to {promoteTarget.name}
              </h3>
              <p className="text-xs text-slate-600 mt-0.5 font-mono">{promoteTarget.email}</p>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                disabled={busyId === promoteTarget.id}
                onClick={() => void handleMainAdminChange(promoteTarget, 'grant')}
                className="w-full text-left p-3.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 transition-colors space-y-1"
              >
                <div className="text-xs font-semibold text-blue-950">
                  Keep Me as Main Admin (Add Co-Main Admin)
                </div>
                <p className="text-xs text-blue-900">
                  Grants {promoteTarget.name} full access to add/delete admins and manage Mail
                  Settings while you retain your Main Admin privileges.
                </p>
              </button>

              <button
                type="button"
                disabled={busyId === promoteTarget.id}
                onClick={() => void handleMainAdminChange(promoteTarget, 'transfer')}
                className="w-full text-left p-3.5 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 transition-colors space-y-1"
              >
                <div className="text-xs font-semibold text-amber-950">
                  Transfer Main Admin &amp; Step Down to Sub-Admin
                </div>
                <p className="text-xs text-amber-900">
                  Makes {promoteTarget.name} a Main Admin and immediately converts your own account
                  into a Sub-Admin.
                </p>
              </button>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setPromoteTarget(null)}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline Password Reset Dialog */}
      {resetTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reset sub-admin password"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleResetPassword}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 space-y-4 shadow-lg"
          >
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Reset Password for {resetTarget.name}
              </h3>
              <p className="text-xs text-slate-600 mt-0.5 font-mono">{resetTarget.email}</p>
            </div>
            <div>
              <label htmlFor="reset-subadmin-pwd" className="block text-xs font-medium text-slate-700 mb-1">
                New Temporary Password (min. 8 chars)
              </label>
              <input
                id="reset-subadmin-pwd"
                type="text"
                required
                minLength={8}
                value={resetPassword}
                onChange={(e) => setResetPassword(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setResetTarget(null);
                  setResetPassword('');
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyId === resetTarget.id}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
              >
                Save New Password
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
