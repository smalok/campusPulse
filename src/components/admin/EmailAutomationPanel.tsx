import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Mail,
  RefreshCw,
  Send,
  Sparkles,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type {
  AbsentStudentRow,
  EligibleStudentItem,
  EmailLogItem,
  EventSummaryItem,
} from '../../types/index.ts';
import { sanitizeEmailTemplateVariables } from '../../utils/attendance.ts';

interface EmailAutomationPanelProps {
  event: EventSummaryItem;
  absentStudents: AbsentStudentRow[];
  eligibleStudents?: EligibleStudentItem[];
  emailLogs: EmailLogItem[];
  preselectedStudentId?: number | null;
  onUpdated: () => void;
}

export function EmailAutomationPanel({
  event,
  absentStudents,
  eligibleStudents = [],
  emailLogs,
  preselectedStudentId = null,
  onUpdated,
}: EmailAutomationPanelProps) {
  const [purpose, setPurpose] = useState<'ABSENTEE_NOTIFICATION' | 'REMINDER'>(
    'ABSENTEE_NOTIFICATION',
  );
  const [sendScope, setSendScope] = useState<'all_absentees' | 'selected' | 'all_eligible'>(
    preselectedStudentId ? 'selected' : 'all_absentees',
  );
  const [selectedStudentId, setSelectedStudentId] = useState<number>(
    preselectedStudentId || absentStudents[0]?.eligibleStudentId || 0,
  );
  const [tone, setTone] = useState<'polite_professional' | 'formal_strict' | 'friendly_supportive'>(
    'polite_professional',
  );
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [forceResend, setForceResend] = useState(false);

  useEffect(() => {
    if (preselectedStudentId) {
      setPurpose('ABSENTEE_NOTIFICATION');
      setSendScope('selected');
      setSelectedStudentId(preselectedStudentId);
    }
  }, [preselectedStudentId, event]);

  useEffect(() => {
    if (
      sendScope === 'selected' &&
      absentStudents.length > 0 &&
      !absentStudents.some((s) => s.eligibleStudentId === selectedStudentId)
    ) {
      setSelectedStudentId(absentStudents[0].eligibleStudentId);
    }
  }, [absentStudents, sendScope, selectedStudentId]);

  const [drafting, setDrafting] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [runningReminders, setRunningReminders] = useState(false);
  const [mailStatus, setMailStatus] = useState<{
    configured: boolean;
    source: 'DB' | 'ENV' | 'NONE';
    enabled: boolean;
    smtpUserMasked: string;
  } | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<{
      configured: boolean;
      source: 'DB' | 'ENV' | 'NONE';
      enabled: boolean;
      smtpUserMasked: string;
    }>('/api/admin/mail-status')
      .then((res) => {
        if (active) setMailStatus(res);
      })
      .catch(() => {
        // Non-fatal status indicator
      });
    return () => {
      active = false;
    };
  }, []);

  const recipientCount = useMemo(() => {
    if (purpose === 'REMINDER') return event.totalEligible;
    if (sendScope === 'all_absentees') return absentStudents.length;
    return selectedStudentId ? 1 : 0;
  }, [purpose, sendScope, absentStudents.length, selectedStudentId, event.totalEligible]);

  const sampleRecipient = useMemo(() => {
    if (purpose === 'REMINDER') {
      const firstEligible = eligibleStudents[0];
      if (firstEligible) {
        return { studentName: firstEligible.studentName, email: firstEligible.email };
      }
    }
    if (purpose === 'ABSENTEE_NOTIFICATION' && sendScope === 'selected') {
      return absentStudents.find((s) => s.eligibleStudentId === selectedStudentId) || absentStudents[0];
    }
    return (
      absentStudents[0] ||
      (eligibleStudents[0]
        ? { studentName: eligibleStudents[0].studentName, email: eligibleStudents[0].email }
        : { studentName: '{{student_name}}', email: '{{student_email}}' })
    );
  }, [purpose, sendScope, selectedStudentId, absentStudents, eligibleStudents]);

  const previewRendered = useMemo(() => {
    const sampleRef = `EVT${event.id}-REF`;
    const sampleAppLink =
      purpose === 'ABSENTEE_NOTIFICATION'
        ? `${window.location.origin}/?action=respond&eventId=${event.id}&ref=${sampleRef}`
        : `${window.location.origin}/?eventId=${event.id}`;
    const vars = {
      student_name: sampleRecipient?.studentName || '{{student_name}}',
      student_email: sampleRecipient?.email || '{{student_email}}',
      event_name: event.title,
      event_date: event.eventDate,
      start_time: event.startTime,
      end_time: event.endTime,
      location_name: event.locationName,
      radius_meters: String(event.radiusMeters),
      reference_code: sampleRef,
      app_link: sampleAppLink,
    };
    return {
      subject: sanitizeEmailTemplateVariables(subject, vars),
      body: sanitizeEmailTemplateVariables(body, vars),
    };
  }, [subject, body, sampleRecipient, event, purpose]);

  const handleGenerateDraft = async () => {
    setFeedback(null);
    setDrafting(true);
    try {
      const isBulkTemplate = purpose === 'REMINDER' || sendScope !== 'selected';
      const res = await apiRequest<{
        draft: {
          subject: string;
          body: string;
          modelUsed: string;
        };
      }>(`/api/admin/events/${event.id}/email/draft`, {
        method: 'POST',
        body: JSON.stringify({
          purpose,
          eligibleStudentId: !isBulkTemplate ? selectedStudentId : undefined,
          isBulkTemplate,
          tone,
        }),
      });
      setSubject(res.draft.subject);
      setBody(res.draft.body);
      setFeedback({
        type: 'success',
        text: `Context-aware email draft generated with Gemini (${res.draft.modelUsed}). Review and edit before approving delivery.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to generate email draft.',
      });
    } finally {
      setDrafting(false);
    }
  };

  const handleConfirmSend = async () => {
    setConfirmOpen(false);
    setFeedback(null);
    setSending(true);
    try {
      const mode =
        purpose === 'REMINDER'
          ? 'all_eligible'
          : sendScope === 'selected'
            ? 'selected'
            : 'all_absentees';

      const res = await apiRequest<{
        summary: {
          sentCount: number;
          queuedCount?: number;
          failedCount: number;
          skippedDuplicates: number;
          deliveryMode: string;
        };
      }>(`/api/admin/events/${event.id}/email/send`, {
        method: 'POST',
        body: JSON.stringify({
          emailType: purpose,
          mode,
          eligibleStudentIds: mode === 'selected' ? [selectedStudentId] : undefined,
          subject,
          body,
          forceResend,
        }),
      });

      const s = res.summary;
      const queuedPart = s.queuedCount ? `, ${s.queuedCount} queued for background delivery` : '';
      setFeedback({
        type: s.failedCount > 0 ? 'error' : 'success',
        text: `Processed individually personalized emails: ${s.sentCount} sent${queuedPart}, ${s.skippedDuplicates} duplicate(s) prevented, ${s.failedCount} failed.`,
      });
      onUpdated();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to send emails.',
      });
    } finally {
      setSending(false);
    }
  };

  const handleRetryEmail = async (logId: number) => {
    setRetryingId(logId);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/emails/${logId}/retry`, { method: 'POST' });
      setFeedback({ type: 'success', text: 'Email retry attempt completed.' });
      onUpdated();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Retry failed.',
      });
    } finally {
      setRetryingId(null);
    }
  };

  const handleRunDueReminders = async () => {
    setRunningReminders(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ sentCount: number }>('/api/admin/reminders/run-due', {
        method: 'POST',
      });
      setFeedback({
        type: 'success',
        text:
          res.sentCount > 0
            ? `Dispatched ${res.sentCount} scheduled reminder email(s).`
            : 'No due event reminders pending at this time.',
      });
      onUpdated();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to run scheduled reminders.',
      });
    } finally {
      setRunningReminders(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Centralized Institutional Mail Status */}
      {mailStatus && (
        <div
          className={`rounded-xl border px-4 py-3 flex items-start gap-3 text-xs ${
            mailStatus.configured
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <Mail className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5">
            {mailStatus.configured ? (
              <>
                <p className="font-semibold">
                  Institutional Gmail SMTP Active ({mailStatus.smtpUserMasked})
                </p>
                <p className="opacity-90">
                  Configured via {mailStatus.source === 'DB' ? 'Main Admin Mail Settings' : 'server .env'}. Absentee links route students straight to the web response page after login.
                </p>
              </>
            ) : (
              <>
                <p className="font-semibold">Recorded Internal Outbox Mode (Gmail SMTP Not Configured)</p>
                <p className="opacity-90">
                  Emails are logged in CampusPulse only. The Main Administrator can configure institutional Gmail SMTP in Mail Settings so all admins send live emails without sharing passwords.
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {/* Scheduled Reminder Summary Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Clock className="w-4 h-4 text-blue-700" aria-hidden="true" />
            <span>Automated Event Reminder Schedule</span>
          </div>
          <p className="text-xs text-slate-600">
            {event.reminderEnabled ? (
              event.reminderSentAt ? (
                <>
                  Sent to eligible students on{' '}
                  <span className="font-mono tabular-nums">
                    {new Date(event.reminderSentAt).toLocaleString()}
                  </span>
                </>
              ) : event.reminderSendAt ? (
                <>
                  Scheduled for{' '}
                  <span className="font-mono tabular-nums">
                    {new Date(event.reminderSendAt).toLocaleString()}
                  </span>{' '}
                  ({event.reminderScheduleType?.replace('_', ' ')})
                </>
              ) : (
                'Reminder enabled — configure timing in Edit Event.'
              )
            ) : (
              'Automated reminder is disabled for this event. You can still send a manual reminder below.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={handleRunDueReminders}
          disabled={runningReminders}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${runningReminders ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{runningReminders ? 'Checking...' : 'Check Due Reminders'}</span>
        </button>
      </div>

      {/* Composer + Live Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Email Composer & Gemini Drafting
              </h3>
              <p className="text-xs text-slate-500">
                Gemini generates the draft only; your backend dispatches individual personalized
                emails without CCing students.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleGenerateDraft()}
              disabled={drafting}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{drafting ? 'Drafting with Gemini...' : 'Draft with Gemini'}</span>
            </button>
          </div>

          {feedback && (
            <div
              role="alert"
              className={`text-xs rounded-lg px-3.5 py-2.5 flex items-center gap-2 border ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="email-purpose" className="block text-xs font-medium text-slate-700 mb-1">
                Email Purpose
              </label>
              <select
                id="email-purpose"
                value={purpose}
                onChange={(e) => {
                  const next = e.target.value as 'ABSENTEE_NOTIFICATION' | 'REMINDER';
                  setPurpose(next);
                  setFeedback(null);
                }}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="ABSENTEE_NOTIFICATION">Absentee Notification</option>
                <option value="REMINDER">Event Reminder</option>
              </select>
            </div>

            {purpose === 'ABSENTEE_NOTIFICATION' && (
              <div>
                <label htmlFor="email-scope" className="block text-xs font-medium text-slate-700 mb-1">
                  Recipient Selection
                </label>
                <select
                  id="email-scope"
                  value={sendScope}
                  onChange={(e) =>
                    setSendScope(e.target.value as 'all_absentees' | 'selected')
                  }
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="all_absentees">
                    Bulk — All Absentees ({absentStudents.length})
                  </option>
                  <option value="selected">Individual Absent Student</option>
                </select>
              </div>
            )}

            <div>
              <label htmlFor="email-tone" className="block text-xs font-medium text-slate-700 mb-1">
                Gemini Draft Tone
              </label>
              <select
                id="email-tone"
                value={tone}
                onChange={(e) =>
                  setTone(
                    e.target.value as
                      | 'polite_professional'
                      | 'formal_strict'
                      | 'friendly_supportive',
                  )
                }
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="polite_professional">Polite & Professional</option>
                <option value="formal_strict">Formal Compliance</option>
                <option value="friendly_supportive">Supportive Advisor</option>
              </select>
            </div>
          </div>

          {purpose === 'ABSENTEE_NOTIFICATION' && sendScope === 'selected' && (
            <div>
              <label htmlFor="select-absent-student" className="block text-xs font-medium text-slate-700 mb-1">
                Select Absent Student
              </label>
              <select
                id="select-absent-student"
                value={selectedStudentId}
                onChange={(e) => setSelectedStudentId(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                {absentStudents.length === 0 ? (
                  <option value={0}>No absent students found</option>
                ) : (
                  absentStudents.map((st) => (
                    <option key={st.eligibleStudentId} value={st.eligibleStudentId}>
                      {st.studentName} ({st.email}) — {st.status}
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="email-subject" className="block text-xs font-medium text-slate-700 mb-1">
              Subject Line
            </label>
            <input
              id="email-subject"
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={`Click "Draft with Gemini" or enter subject for ${event.title}...`}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="email-body" className="text-xs font-medium text-slate-700">
                Email Body (editable before approval)
              </label>
              <span className="text-[11px] font-mono text-slate-500">
                Variables: {'{{student_name}}'}, {'{{reference_code}}'}, {'{{app_link}}'}
              </span>
            </div>
            <textarea
              id="email-body"
              rows={9}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder='Click "Draft with Gemini" to generate an individualized email draft via Google Gemini, or compose your message manually...'
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-sans leading-relaxed"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={forceResend}
                onChange={(e) => setForceResend(e.target.checked)}
                className="rounded accent-blue-700"
              />
              <span>Allow resending to students already notified for this event</span>
            </label>

            <button
              type="button"
              disabled={sending || recipientCount === 0 || !subject.trim() || !body.trim()}
              onClick={() => setConfirmOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {sending
                  ? 'Sending Batch...'
                  : `Approve & Send to ${recipientCount} Recipient${recipientCount === 1 ? '' : 's'}`}
              </span>
            </button>
          </div>
        </div>

        {/* Live Personalized Preview */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
          <div className="border-b border-slate-100 pb-3 mb-4">
            <h3 className="text-sm font-semibold text-slate-900">Personalized Email Preview</h3>
            <p className="text-xs text-slate-500">
              Sample output for {sampleRecipient?.studentName || 'Student'} (each recipient receives
              an individual message).
            </p>
          </div>

          <div className="space-y-3 text-sm flex-1">
            <div className="text-xs space-y-1 pb-3 border-b border-slate-100">
              <div className="flex gap-2">
                <span className="text-slate-500 w-16 shrink-0">To:</span>
                <span className="text-slate-900 font-medium">
                  {sampleRecipient?.studentName} &lt;{sampleRecipient?.email}&gt;
                </span>
              </div>
              <div className="flex gap-2">
                <span className="text-slate-500 w-16 shrink-0">Subject:</span>
                <span className="text-slate-900 font-medium">{previewRendered.subject}</span>
              </div>
              <div className="flex gap-2">
                <span className="text-slate-500 w-16 shrink-0">Privacy:</span>
                <span className="text-slate-600">Individual delivery (no CC/BCC leak)</span>
              </div>
            </div>

            <pre className="whitespace-pre-wrap font-sans text-sm text-slate-700 leading-relaxed bg-slate-50 border border-slate-200/80 rounded-lg p-4">
              {previewRendered.body}
            </pre>
          </div>
        </div>
      </div>

      {/* Email Sending History */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="text-base font-semibold text-slate-900">
            Email Sending History ({emailLogs.length})
          </h3>
          <p className="text-xs text-slate-500">
            Tracks delivery status, timestamps, batch IDs, and retry attempts for this event.
          </p>
        </div>

        {emailLogs.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No emails have been sent for this event yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="py-3 px-4 font-medium">Recipient</th>
                  <th className="py-3 px-4 font-medium">Type</th>
                  <th className="py-3 px-4 font-medium">Subject</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium">Timestamp</th>
                  <th className="py-3 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {emailLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900">{log.recipientName}</div>
                      <div className="text-xs text-slate-500">{log.recipientEmail}</div>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-600">
                      {log.emailType === 'REMINDER'
                        ? 'Reminder'
                        : log.emailType === 'CERTIFICATE'
                          ? 'Certificate PDF'
                          : 'Absentee Notice'}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-700 max-w-xs truncate">
                      {log.subject}
                    </td>
                    <td className="py-2.5 px-4 text-xs">
                      <span
                        className={
                          log.status === 'SENT'
                            ? 'text-emerald-700 font-medium'
                            : log.status === 'FAILED'
                              ? 'text-red-700 font-medium'
                              : 'text-amber-700 font-medium'
                        }
                      >
                        {log.status}
                      </span>
                      <span className="text-slate-400"> · </span>
                      <span className="text-slate-500">
                        {log.deliveryMode === 'SMTP' ? 'SMTP' : 'Recorded Outbox'}
                      </span>
                      {log.errorMessage && (
                        <div className="text-[11px] text-red-600 mt-0.5">{log.errorMessage}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {new Date(log.sentAt || log.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      {log.status === 'FAILED' ? (
                        <button
                          type="button"
                          disabled={retryingId === log.id}
                          onClick={() => void handleRetryEmail(log.id)}
                          className="text-xs font-medium text-blue-700 hover:underline disabled:opacity-50"
                        >
                          {retryingId === log.id ? 'Retrying...' : 'Retry'}
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Approval Confirmation Dialog */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-send-title"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 id="confirm-send-title" className="text-base font-bold text-slate-900">
              Approve Personalized Email Dispatch
            </h3>
            <p className="text-sm text-slate-600">
              You are about to dispatch{' '}
              <strong>
                {recipientCount} individual {purpose === 'REMINDER' ? 'reminder' : 'absentee notification'}{' '}
                email{recipientCount === 1 ? '' : 's'}
              </strong>{' '}
              for <strong>{event.title}</strong>. Each student receives a separate personalized email.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmSend()}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
              >
                Confirm & Send Now
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
