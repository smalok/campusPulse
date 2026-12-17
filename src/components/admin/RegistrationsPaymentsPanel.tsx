import React, { useMemo, useState } from 'react';
import { CheckCircle2, CreditCard, ExternalLink, Search, XCircle } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { EventRegistrationItem, EventSummaryItem } from '../../types/index.ts';

interface RegistrationsPaymentsPanelProps {
  event: EventSummaryItem;
  registrations: EventRegistrationItem[];
  onUpdated: () => void;
}

export function RegistrationsPaymentsPanel({
  event,
  registrations,
  onUpdated,
}: RegistrationsPaymentsPanelProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<
    'ALL' | 'PENDING_VERIFICATION' | 'LINK_OPENED' | 'PAID' | 'REJECTED'
  >('ALL');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [remarksById, setRemarksById] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const labelByFieldId = useMemo(
    () => new Map(event.customQuestions.map((q) => [q.id, q.label])),
    [event.customQuestions],
  );

  const counts = useMemo(() => {
    let paid = 0;
    let pending = 0;
    let opened = 0;
    let rejected = 0;
    for (const r of registrations) {
      if (r.paymentStatus === 'PAID' || r.status === 'REGISTERED') paid++;
      else if (r.paymentStatus === 'PENDING_VERIFICATION') pending++;
      else if (r.paymentStatus === 'LINK_OPENED') opened++;
      else if (r.paymentStatus === 'REJECTED') rejected++;
    }
    return { paid, pending, opened, rejected };
  }, [registrations]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return registrations.filter((r) => {
      if (filter !== 'ALL' && r.paymentStatus !== filter) return false;
      if (!q) return true;
      return (
        r.studentName.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        (r.paymentTransactionId || '').toLowerCase().includes(q)
      );
    });
  }, [registrations, search, filter]);

  const handleVerify = async (reg: EventRegistrationItem, action: 'APPROVE' | 'REJECT') => {
    setBusyId(reg.id);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/admin/events/${event.id}/registrations/${reg.id}/verify-payment`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          remarks: remarksById[reg.id] || undefined,
        }),
      });
      setNotice(
        action === 'APPROVE'
          ? `Approved payment and enrolled ${reg.studentName} (${reg.email}).`
          : `Rejected payment submission for ${reg.email}.`,
      );
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update payment status.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-blue-700" aria-hidden="true" />
              <span>Registrations &amp; Payment Verification Tracker</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {event.paymentRequired
                ? 'Students opening the payment link are tracked live. Only verified payments are admitted as registered participants.'
                : 'Self-registration applications and extra hackathon responses submitted for this event.'}
            </p>
          </div>
          {event.paymentRequired && event.paymentLinkUrl && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {event.paymentAmount && (
                <span className="font-mono font-semibold text-slate-800 bg-slate-100 px-2.5 py-1 rounded">
                  Fee: {event.paymentAmount}
                </span>
              )}
              <a
                href={event.paymentLinkUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
              >
                <span>Open Payment Link</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
          <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded-lg">
            <div className="text-[11px] font-medium text-emerald-800">Paid / Registered</div>
            <div className="text-xl font-bold font-mono text-emerald-900 mt-0.5">{counts.paid}</div>
          </div>
          <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-lg">
            <div className="text-[11px] font-medium text-amber-800">Pending Verification</div>
            <div className="text-xl font-bold font-mono text-amber-900 mt-0.5">{counts.pending}</div>
          </div>
          <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-lg">
            <div className="text-[11px] font-medium text-blue-800">Link Opened (Unpaid)</div>
            <div className="text-xl font-bold font-mono text-blue-900 mt-0.5">{counts.opened}</div>
          </div>
          <div className="p-3 bg-red-50/70 border border-red-200 rounded-lg">
            <div className="text-[11px] font-medium text-red-800">Rejected</div>
            <div className="text-xl font-bold font-mono text-red-900 mt-0.5">{counts.rejected}</div>
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {error}
        </div>
      )}
      {notice && (
        <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5">
          {notice}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Registration &amp; Payment Ledger ({filtered.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                aria-label="Search registrations or UTR"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search student or UTR..."
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg w-48"
              />
            </div>
            <select
              aria-label="Filter payment status"
              value={filter}
              onChange={(e) =>
                setFilter(
                  e.target.value as
                    | 'ALL'
                    | 'PENDING_VERIFICATION'
                    | 'LINK_OPENED'
                    | 'PAID'
                    | 'REJECTED',
                )
              }
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING_VERIFICATION">Pending Verification</option>
              <option value="LINK_OPENED">Link Opened Only</option>
              <option value="PAID">Paid / Verified</option>
              <option value="REJECTED">Rejected</option>
            </select>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No self-registration or payment entries recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {filtered.map((reg) => {
              const entries = Object.entries(reg.customResponses || {});
              return (
                <div key={reg.id} className="p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-slate-900">
                        {reg.studentName}{' '}
                        <span className="font-normal text-slate-500 text-xs">({reg.email})</span>
                      </div>
                      <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5 flex flex-wrap gap-2">
                        {reg.registerNumber && <span>{reg.registerNumber}</span>}
                        {reg.paymentTransactionId && (
                          <span className="text-slate-800 font-semibold">
                            Tx/UTR: {reg.paymentTransactionId}
                          </span>
                        )}
                        {reg.paymentLinkOpenedAt && (
                          <span>
                            Link Opened: {new Date(reg.paymentLinkOpenedAt).toLocaleString()}
                          </span>
                        )}
                        {reg.paymentSubmittedAt && (
                          <span>
                            Submitted: {new Date(reg.paymentSubmittedAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                    </div>

                    <span
                      className={`text-xs font-semibold px-2.5 py-1 rounded-full ${
                        reg.paymentStatus === 'PAID' || reg.status === 'REGISTERED'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : reg.paymentStatus === 'PENDING_VERIFICATION'
                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                            : reg.paymentStatus === 'REJECTED'
                              ? 'bg-red-50 text-red-700 border border-red-200'
                              : 'bg-blue-50 text-blue-700 border border-blue-200'
                      }`}
                    >
                      {reg.paymentStatus.replace(/_/g, ' ')}
                    </span>
                  </div>

                  {entries.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs">
                      {entries.map(([key, val]) => (
                        <div key={key}>
                          <span className="font-medium text-slate-500">
                            {labelByFieldId.get(key) || key}:{' '}
                          </span>
                          <span className="text-slate-900 break-all">{val}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {reg.paymentNote && (
                    <p className="text-xs text-slate-600">
                      <strong>Student Note:</strong> {reg.paymentNote}
                    </p>
                  )}
                  {reg.adminRemarks && (
                    <p className="text-xs text-slate-600">
                      <strong>Admin Remarks:</strong> {reg.adminRemarks}
                    </p>
                  )}

                  {event.paymentRequired &&
                    reg.paymentStatus !== 'PAID' &&
                    reg.status !== 'REGISTERED' && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          type="text"
                          placeholder="Optional verification note..."
                          value={remarksById[reg.id] || ''}
                          onChange={(e) =>
                            setRemarksById((prev) => ({ ...prev, [reg.id]: e.target.value }))
                          }
                          className="flex-1 min-w-[200px] px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                        />
                        <button
                          type="button"
                          disabled={busyId === reg.id}
                          onClick={() => void handleVerify(reg, 'APPROVE')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Approve Payment &amp; Enroll</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyId === reg.id}
                          onClick={() => void handleVerify(reg, 'REJECT')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Reject</span>
                        </button>
                      </div>
                    )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
