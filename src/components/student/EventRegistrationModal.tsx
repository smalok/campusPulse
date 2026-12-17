import React, { useState } from 'react';
import { CreditCard, ExternalLink, X } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { StudentDiscoverableEvent } from '../../types/index.ts';

interface EventRegistrationModalProps {
  event: StudentDiscoverableEvent;
  onClose: () => void;
  onCompleted: (message: string, enrolledImmediately: boolean) => void;
}

export function EventRegistrationModal({
  event,
  onClose,
  onCompleted,
}: EventRegistrationModalProps) {
  const [answers, setAnswers] = useState<Record<string, string>>(
    () => event.myRegistration?.customResponses || {},
  );
  const [txId, setTxId] = useState(event.myRegistration?.paymentTransactionId || '');
  const [paymentNote, setPaymentNote] = useState(event.myRegistration?.paymentNote || '');
  const [linkOpened, setLinkOpened] = useState(Boolean(event.myRegistration?.paymentLinkOpenedAt));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleOpenPaymentLink = async () => {
    if (!event.paymentLinkUrl) return;
    window.open(event.paymentLinkUrl, '_blank', 'noopener,noreferrer');
    setLinkOpened(true);
    try {
      await apiRequest(`/api/student/events/${event.id}/payment-opened`, { method: 'POST' });
    } catch {
      // Non-blocking tracking call
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ pendingVerification?: boolean; message?: string }>(
        `/api/student/events/${event.id}/register`,
        {
          method: 'POST',
          body: JSON.stringify({
            customResponses: answers,
            ...(event.paymentRequired
              ? {
                  paymentTransactionId: txId.trim(),
                  paymentNote: paymentNote.trim(),
                }
              : {}),
          }),
        },
      );
      if (res.pendingVerification) {
        onCompleted(
          res.message ||
            'Payment proof submitted. Enrollment unlocks once the administrator verifies payment success.',
          false,
        );
      } else {
        onCompleted('Registration confirmed. This event now appears under My Events.', true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit registration.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Register for ${event.title}`}
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">{event.title}</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {event.paymentRequired
                ? 'Complete event details and submit payment verification to register.'
                : 'Complete the requested participant details to confirm registration.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close registration modal"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
              {error}
            </div>
          )}

          {event.myRegistration?.paymentStatus === 'REJECTED' && (
            <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-3">
              <strong>Previous verification rejected:</strong>{' '}
              {event.myRegistration.adminRemarks || 'Please recheck your transaction ID and resubmit.'}
            </div>
          )}

          {event.customQuestions.length > 0 && (
            <div className="space-y-3">
              <div className="text-xs font-semibold text-slate-800 border-b border-slate-100 pb-1">
                Participant / Hackathon Details
              </div>
              {event.customQuestions.map((field) => (
                <div key={field.id}>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {field.label}
                    {field.required && <span className="text-red-600 ml-0.5">*</span>}
                  </label>
                  {field.type === 'textarea' ? (
                    <textarea
                      required={field.required}
                      rows={2}
                      placeholder={field.placeholder || ''}
                      value={answers[field.id] || ''}
                      onChange={(e) => setAnswers({ ...answers, [field.id]: e.target.value })}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                  ) : field.type === 'select' ? (
                    <select
                      required={field.required}
                      value={answers[field.id] || ''}
                      onChange={(e) => setAnswers({ ...answers, [field.id]: e.target.value })}
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                    >
                      <option value="">Select an option...</option>
                      {(field.options || []).map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={field.type === 'url' ? 'url' : field.type === 'number' ? 'number' : 'text'}
                      required={field.required}
                      placeholder={field.placeholder || ''}
                      value={answers[field.id] || ''}
                      onChange={(e) => setAnswers({ ...answers, [field.id]: e.target.value })}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                  )}
                </div>
              ))}
            </div>
          )}

          {event.paymentRequired && (
            <div className="bg-blue-50/60 border border-blue-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-blue-950 flex items-center gap-1.5">
                  <CreditCard className="w-4 h-4 text-blue-700" aria-hidden="true" />
                  <span>Step 1: Complete Registration Payment</span>
                </div>
                {event.paymentAmount && (
                  <span className="text-xs font-mono font-semibold text-blue-900 bg-white border border-blue-200 px-2 py-0.5 rounded">
                    {event.paymentAmount}
                  </span>
                )}
              </div>

              {event.paymentLinkUrl && (
                <button
                  type="button"
                  onClick={() => void handleOpenPaymentLink()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
                >
                  <span>{linkOpened ? 'Re-open Payment Link' : 'Pay via Official Payment Link'}</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-800 mb-1">
                  Step 2: Enter Payment Transaction ID / UTR Reference <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  minLength={4}
                  value={txId}
                  onChange={(e) => setTxId(e.target.value)}
                  placeholder="e.g., UTR32198475612 or pay_Oab1234"
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Payment Note (optional)
                </label>
                <input
                  type="text"
                  value={paymentNote}
                  onChange={(e) => setPaymentNote(e.target.value)}
                  placeholder="e.g., Paid via UPI / Team lead name"
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-60"
            >
              {submitting
                ? 'Submitting...'
                : event.paymentRequired
                  ? 'Submit Payment Proof & Apply'
                  : 'Confirm Registration'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
