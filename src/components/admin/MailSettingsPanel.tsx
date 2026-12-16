import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Lock, Mail, Send } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { MailSettingsPublic } from '../../types/index.ts';

interface MailSettingsPanelProps {
  defaultTestEmail: string;
}

export function MailSettingsPanel({ defaultTestEmail }: MailSettingsPanelProps) {
  const [settings, setSettings] = useState<MailSettingsPublic | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [smtpHost, setSmtpHost] = useState('smtp.gmail.com');
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');
  const [smtpFrom, setSmtpFrom] = useState('');
  const [testRecipient, setTestRecipient] = useState(defaultTestEmail);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ settings: MailSettingsPublic }>('/api/admin/mail-settings');
      setSettings(res.settings);
      setEnabled(res.settings.enabled);
      setSmtpHost(res.settings.smtpHost || 'smtp.gmail.com');
      setSmtpPort(res.settings.smtpPort || 587);
      setSmtpFrom(res.settings.smtpFrom || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load institutional mail settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setSaving(true);
    try {
      const res = await apiRequest<{ settings: MailSettingsPublic }>('/api/admin/mail-settings', {
        method: 'PUT',
        body: JSON.stringify({
          enabled,
          smtpHost: smtpHost.trim(),
          smtpPort: Number(smtpPort),
          smtpUser: smtpUser.trim() || undefined,
          smtpPass: smtpPass.trim() || undefined,
          smtpFrom: smtpFrom.trim() || undefined,
        }),
      });
      setSettings(res.settings);
      setSmtpPass('');
      setSmtpUser('');
      setFeedback(
        'Encrypted institutional Gmail SMTP settings saved. All authorized admins can now dispatch emails without sharing passwords.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save institutional mail settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setTesting(true);
    try {
      const res = await apiRequest<{ sent: boolean; message: string }>(
        '/api/admin/mail-settings/test',
        {
          method: 'POST',
          body: JSON.stringify({ recipientEmail: testRecipient.trim() }),
        },
      );
      setFeedback(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SMTP verification email failed.');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Centralized Institutional Gmail SMTP
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Configure one institutional Gmail sender account using a Google App Password. Credentials
          are encrypted at rest with AES-256-GCM and shared cleanly across the entire admin team so
          sub-admins never supply personal Gmail passwords.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-500">
          Loading mail configuration...
        </div>
      ) : (
        <>
          {settings && !settings.encryptionKeyConfigured && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900 flex items-start gap-2.5">
              <Lock className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <p className="font-semibold">Server Encryption Key Missing in .env</p>
                <p className="mt-0.5">
                  Add a persistent <code className="font-mono">SESSION_SECRET</code> or{' '}
                  <code className="font-mono">MAIL_ENCRYPTION_KEY</code> (16+ characters) to{' '}
                  <code className="font-mono">.env</code> before saving encrypted SMTP passwords in
                  PostgreSQL.
                </p>
              </div>
            </div>
          )}

          {settings && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-slate-700">
                <Mail className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                <span>
                  Current Dispatcher:{' '}
                  <strong className="text-slate-900">
                    {settings.configured
                      ? `${settings.smtpUserMasked} (${settings.source === 'DB' ? 'Encrypted DB Config' : 'Environment .env'})`
                      : 'Recorded Internal Outbox (Not Connected)'}
                  </strong>
                </span>
              </div>
              {settings.updatedAt && (
                <span className="text-slate-500 font-mono">
                  Updated {new Date(settings.updatedAt).toLocaleString()}
                </span>
              )}
            </div>
          )}

          <form
            onSubmit={handleSave}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Gmail SMTP Configuration</h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  In your institutional Gmail account: Google Account &rarr; Security &rarr;
                  2-Step Verification &rarr; App passwords &rarr; generate a 16-character password.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>SMTP Enabled</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="smtp-host" className="block text-xs font-medium text-slate-700 mb-1">
                  SMTP Host
                </label>
                <input
                  id="smtp-host"
                  type="text"
                  required
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label htmlFor="smtp-port" className="block text-xs font-medium text-slate-700 mb-1">
                  SMTP Port (587 TLS / 465 SSL)
                </label>
                <input
                  id="smtp-port"
                  type="number"
                  required
                  min={1}
                  max={65535}
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label htmlFor="smtp-user" className="block text-xs font-medium text-slate-700 mb-1">
                  Institutional Gmail Address
                </label>
                <input
                  id="smtp-user"
                  type="email"
                  required={!settings?.smtpUserMasked}
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  placeholder={
                    settings?.smtpUserMasked
                      ? `Current: ${settings.smtpUserMasked} (leave blank to keep)`
                      : 'campus.attendance@gmail.com'
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label htmlFor="smtp-pass" className="block text-xs font-medium text-slate-700 mb-1">
                  Gmail App Password
                </label>
                <input
                  id="smtp-pass"
                  type="password"
                  required={!settings?.hasPasswordSaved}
                  value={smtpPass}
                  onChange={(e) => setSmtpPass(e.target.value)}
                  placeholder={
                    settings?.hasPasswordSaved
                      ? 'Saved & encrypted (enter only to rotate)'
                      : '16-character App Password (spaces auto-stripped)'
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label htmlFor="smtp-from" className="block text-xs font-medium text-slate-700 mb-1">
                Optional Display Sender Header
              </label>
              <input
                id="smtp-from"
                type="text"
                value={smtpFrom}
                onChange={(e) => setSmtpFrom(e.target.value)}
                placeholder="CampusPulse Attendance <campus.attendance@gmail.com>"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg"
              >
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{saving ? 'Encrypting & Saving...' : 'Save Encrypted Mail Settings'}</span>
              </button>
            </div>
          </form>

          {/* Test Connection Card */}
          <form
            onSubmit={handleSendTest}
            className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-end gap-3"
          >
            <div className="flex-1">
              <label htmlFor="smtp-test-to" className="block text-xs font-medium text-slate-700 mb-1">
                Verify Live Delivery (Send Test Email To)
              </label>
              <input
                id="smtp-test-to"
                type="email"
                required
                value={testRecipient}
                onChange={(e) => setTestRecipient(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="submit"
              disabled={testing}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{testing ? 'Sending Test...' : 'Send Test Email'}</span>
            </button>
          </form>
        </>
      )}
    </div>
  );
}
