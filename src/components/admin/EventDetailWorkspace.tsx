import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Clock,
  Download,
  Edit3,
  Mail,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import { apiRequest, downloadEventExcelReport } from '../../lib/api.ts';
import type {
  AbsenteeResponseItem,
  AbsenteeResponseStatus,
  EventDetailData,
} from '../../types/index.ts';
import { buildAttendanceExcelFilename } from '../../utils/attendance.ts';
import { GeofenceMapPicker } from '../maps/GeofenceMapPicker.tsx';
import { CertificateManagerPanel } from './CertificateManagerPanel.tsx';
import { EmailAutomationPanel } from './EmailAutomationPanel.tsx';
import { EventWizardModal } from './EventWizardModal.tsx';
import { RegistrationsPaymentsPanel } from './RegistrationsPaymentsPanel.tsx';
import { StudentImportPanel } from './StudentImportPanel.tsx';

interface EventDetailWorkspaceProps {
  eventId: number;
  onBack: () => void;
  onEventDeleted: () => void;
}

type DetailTab =
  | 'attendance'
  | 'students'
  | 'payments'
  | 'email'
  | 'responses'
  | 'feedback'
  | 'certificates'
  | 'location';

const VALID_DETAIL_TABS: DetailTab[] = [
  'attendance',
  'students',
  'payments',
  'email',
  'responses',
  'feedback',
  'certificates',
  'location',
];
const PAGE_SIZE = 8;

export function EventDetailWorkspace({
  eventId,
  onBack,
  onEventDeleted,
}: EventDetailWorkspaceProps) {
  const navigate = useNavigate();
  const { detailTab: routeDetailTab } = useParams<{ detailTab?: string }>();
  const [data, setData] = useState<EventDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const activeTab: DetailTab = VALID_DETAIL_TABS.includes(routeDetailTab as DetailTab)
    ? (routeDetailTab as DetailTab)
    : 'attendance';

  useEffect(() => {
    if (routeDetailTab !== undefined && !VALID_DETAIL_TABS.includes(routeDetailTab as DetailTab)) {
      navigate(`/admin/events/${eventId}/attendance`, { replace: true });
    }
  }, [routeDetailTab, eventId, navigate]);

  const handleTabChange = (nextTab: DetailTab) => {
    navigate(`/admin/events/${eventId}/${nextTab}`);
  };

  // Search, sort, filter, pagination for Present & Absent tables
  const [presentSearch, setPresentSearch] = useState('');
  const [presentSort, setPresentSort] = useState<'name' | 'time' | 'distance'>('time');
  const [presentPage, setPresentPage] = useState(1);

  const [absentSearch, setAbsentSearch] = useState('');
  const [absentFilter, setAbsentFilter] = useState<'all' | 'responded' | 'awaiting'>('all');
  const [absentSort, setAbsentSort] = useState<'name' | 'status' | 'response'>('name');
  const [absentPage, setAbsentPage] = useState(1);

  // Manual attendance override modal state
  const [overrideTarget, setOverrideTarget] = useState<{
    eligibleStudentId: number;
    studentName: string;
    currentStatus: string;
    nextStatus: 'PRESENT' | 'ABSENT';
  } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideSaving, setOverrideSaving] = useState(false);

  // Action states
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [preselectedEmailStudentId, setPreselectedEmailStudentId] = useState<number | null>(null);

  // Response review editing state
  const [reviewDrafts, setReviewDrafts] = useState<
    Record<number, { status: AbsenteeResponseStatus; remarks: string }>
  >({});
  const [savingResponseId, setSavingResponseId] = useState<number | null>(null);

  // Multi-day attendance round raising state
  const [raiseRoundOpen, setRaiseRoundOpen] = useState(false);
  const [roundLabel, setRoundLabel] = useState('');
  const [roundDurationMins, setRoundDurationMins] = useState(30);
  const [raisingRound, setRaisingRound] = useState(false);
  const [closingSessionId, setClosingSessionId] = useState<number | null>(null);

  const fetchEventDetail = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await apiRequest<EventDetailData>(`/api/admin/events/${eventId}`);
        setData(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load event details.');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [eventId],
  );

  useEffect(() => {
    void fetchEventDetail();
  }, [fetchEventDetail]);

  // Real-time polling while event dashboard is open
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void fetchEventDetail(true);
    }, 10000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, fetchEventDetail]);

  const filteredPresent = useMemo(() => {
    if (!data) return [];
    const q = presentSearch.trim().toLowerCase();
    const list = data.presentStudents.filter(
      (s) =>
        !q ||
        s.studentName.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        (s.registerNumber || '').toLowerCase().includes(q),
    );
    return [...list].sort((a, b) => {
      if (presentSort === 'name') return a.studentName.localeCompare(b.studentName);
      if (presentSort === 'distance') return (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0);
      return new Date(b.markedAt).getTime() - new Date(a.markedAt).getTime();
    });
  }, [data, presentSearch, presentSort]);

  const presentTotalPages = Math.max(1, Math.ceil(filteredPresent.length / PAGE_SIZE));
  const pagedPresent = filteredPresent.slice(
    (presentPage - 1) * PAGE_SIZE,
    presentPage * PAGE_SIZE,
  );

  const filteredAbsent = useMemo(() => {
    if (!data) return [];
    const q = absentSearch.trim().toLowerCase();
    const list = data.absentStudents.filter((s) => {
      const matchesQuery =
        !q ||
        s.studentName.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        (s.registerNumber || '').toLowerCase().includes(q);
      if (!matchesQuery) return false;
      if (absentFilter === 'responded') {
        return Boolean(s.response && s.response.responseContent.trim().length > 0);
      }
      if (absentFilter === 'awaiting') {
        return !s.response || s.response.status === 'AWAITING_RESPONSE';
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (absentSort === 'status') return a.status.localeCompare(b.status);
      if (absentSort === 'response') {
        const ra = a.response?.status || 'ZZZ';
        const rb = b.response?.status || 'ZZZ';
        return ra.localeCompare(rb);
      }
      return a.studentName.localeCompare(b.studentName);
    });
  }, [data, absentSearch, absentFilter, absentSort]);

  const absentTotalPages = Math.max(1, Math.ceil(filteredAbsent.length / PAGE_SIZE));
  const pagedAbsent = filteredAbsent.slice((absentPage - 1) * PAGE_SIZE, absentPage * PAGE_SIZE);

  const handleDownloadExcel = async () => {
    if (!data) return;
    setExporting(true);
    setExportNotice(null);
    try {
      const fallback = buildAttendanceExcelFilename(data.event.title, data.event.eventDate);
      const savedName = await downloadEventExcelReport(data.event.id, fallback);
      setExportNotice(`Downloaded ${savedName}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Excel export failed.');
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteEvent = async () => {
    setDeleting(true);
    try {
      await apiRequest(`/api/admin/events/${eventId}`, { method: 'DELETE' });
      onEventDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete event.');
      setDeleting(false);
      setDeleteConfirmOpen(false);
    }
  };

  const handleSaveResponseReview = async (resp: AbsenteeResponseItem) => {
    const draft = reviewDrafts[resp.id] || {
      status: resp.status,
      remarks: resp.adminRemarks || '',
    };
    setSavingResponseId(resp.id);
    try {
      await apiRequest(`/api/admin/responses/${resp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: draft.status,
          adminRemarks: draft.remarks,
        }),
      });
      await fetchEventDetail(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update response status.');
    } finally {
      setSavingResponseId(null);
    }
  };

  const handleSaveAttendanceOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideTarget) return;
    setOverrideSaving(true);
    setError(null);
    try {
      await apiRequest(
        `/api/admin/events/${eventId}/students/${overrideTarget.eligibleStudentId}/attendance-override`,
        {
          method: 'POST',
          body: JSON.stringify({
            status: overrideTarget.nextStatus,
            reason: overrideReason,
          }),
        },
      );
      setOverrideTarget(null);
      setOverrideReason('');
      await fetchEventDetail(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save attendance modification.');
    } finally {
      setOverrideSaving(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
        <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
        <p className="text-sm text-red-700">{error || 'Event not found.'}</p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
        >
          Back to Events
        </button>
      </div>
    );
  }

  const { event, windowState, stats } = data;

  return (
    <div className="space-y-6">
      {/* Header Summary */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 mb-1"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>All Events</span>
            </button>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">{event.title}</h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="font-medium text-slate-800">{event.eventType}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {event.eventStartAt && event.eventEndAt
                  ? `${new Date(event.eventStartAt).toLocaleString()} → ${new Date(event.eventEndAt).toLocaleString()}`
                  : `${event.eventDate} · ${event.startTime} – ${event.endTime}`}
              </span>
              <span aria-hidden="true">·</span>
              <span>{event.locationName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">Radius {event.radiusMeters}m</span>
              <span aria-hidden="true">·</span>
              <span
                className={`font-semibold ${
                  windowState === 'OPEN'
                    ? 'text-emerald-700'
                    : windowState === 'CLOSED'
                      ? 'text-slate-700'
                      : 'text-amber-700'
                }`}
              >
                Attendance {windowState === 'OPEN' ? 'Open' : windowState === 'CLOSED' ? 'Closed' : 'Upcoming'}
              </span>
            </div>
            <p className="text-sm text-slate-600 max-w-3xl pt-1">{event.description}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleDownloadExcel()}
              disabled={exporting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{exporting ? 'Generating .xlsx...' : 'Download Excel'}</span>
            </button>
            <button
              type="button"
              onClick={() => setEditModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Edit Event</span>
            </button>
            <button
              type="button"
              onClick={() => setDeleteConfirmOpen(true)}
              aria-label="Delete event"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delete</span>
            </button>
          </div>
        </div>

        {exportNotice && (
          <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2">
            {exportNotice}
          </div>
        )}
        {error && (
          <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2">
            {error}
          </div>
        )}

        {/* Event KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-100">
          <div>
            <div className="text-xs text-slate-500">Eligible Students</div>
            <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-0.5">
              {stats.totalEligible}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Present (Verified)</div>
            <div className="text-2xl font-bold text-emerald-700 font-mono tabular-nums mt-0.5">
              {stats.presentCount}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">
              {windowState === 'CLOSED' ? 'Absent' : 'Pending Check-In'}
            </div>
            <div
              className={`text-2xl font-bold font-mono tabular-nums mt-0.5 ${
                windowState === 'CLOSED' ? 'text-red-700' : 'text-amber-700'
              }`}
            >
              {windowState === 'CLOSED' ? stats.absentCount : stats.pendingCount}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Attendance Rate</div>
            <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-0.5">
              {stats.attendancePercentage.toFixed(1)}%
            </div>
          </div>
        </div>
      </div>

      {/* Sub-Navigation Tabs + Refresh Control */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {(
            [
              { id: 'attendance', label: 'Live Attendance' },
              { id: 'students', label: `Eligible Students (${data.eligibleStudents.length})` },
              {
                id: 'payments',
                label: event.paymentRequired
                  ? `Payments (${data.registrations.filter((r) => r.paymentStatus === 'PENDING_VERIFICATION').length})`
                  : `Registrations (${data.registrations.length})`,
              },
              { id: 'email', label: 'Email Automation' },
              { id: 'responses', label: `Absentee Responses (${data.absenteeResponses.length})` },
              { id: 'feedback', label: `Feedback (${data.feedbackEntries.length})` },
              { id: 'certificates', label: `Certificates (${data.certificates.length})` },
              { id: 'location', label: 'Geofence & Audit' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => handleTabChange(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === t.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer whitespace-nowrap">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="rounded accent-blue-700"
            />
            <span>Live refresh (10s)</span>
          </label>
          <button
            type="button"
            onClick={() => void fetchEventDetail(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* TAB 1: LIVE ATTENDANCE (Multi-Round Sessions + Present & Absent Tables) */}
      {activeTab === 'attendance' && (
        <div className="space-y-6">
          {/* Multi-Session Attendance Rounds & Raise Attendance Action */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-blue-700" aria-hidden="true" />
                  <span>Attendance Check-In Rounds ({data.sessions.length})</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Raise additional live attendance rounds during ongoing multi-day hackathons or
                  workshops.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRoundLabel(`Day ${Math.max(1, data.sessions.length + 1)} Round`);
                  setRaiseRoundOpen((v) => !v);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Raise Attendance Round</span>
              </button>
            </div>

            {raiseRoundOpen && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setRaisingRound(true);
                  setError(null);
                  try {
                    await apiRequest(`/api/admin/events/${event.id}/attendance-sessions`, {
                      method: 'POST',
                      body: JSON.stringify({
                        label: roundLabel.trim() || `Round ${data.sessions.length + 1}`,
                        durationMinutes: roundDurationMins,
                      }),
                    });
                    setRaiseRoundOpen(false);
                    setRoundLabel('');
                    await fetchEventDetail(true);
                  } catch (err) {
                    setError(
                      err instanceof Error ? err.message : 'Unable to open new attendance round.',
                    );
                  } finally {
                    setRaisingRound(false);
                  }
                }}
                className="bg-blue-50/60 border border-blue-200 rounded-lg p-4 flex flex-wrap items-end gap-3"
              >
                <div className="flex-1 min-w-[200px]">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Round Name
                  </label>
                  <input
                    type="text"
                    required
                    value={roundLabel}
                    onChange={(e) => setRoundLabel(e.target.value)}
                    placeholder="e.g., Day 2 Morning Check-In"
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Open Duration
                  </label>
                  <select
                    value={roundDurationMins}
                    onChange={(e) => setRoundDurationMins(Number(e.target.value))}
                    className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  >
                    <option value={15}>15 minutes</option>
                    <option value={30}>30 minutes</option>
                    <option value={60}>1 hour</option>
                    <option value={120}>2 hours</option>
                    <option value={240}>4 hours</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={raisingRound}
                  className="px-4 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md disabled:opacity-50"
                >
                  {raisingRound ? 'Opening...' : 'Start Round Now'}
                </button>
                <button
                  type="button"
                  onClick={() => setRaiseRoundOpen(false)}
                  className="px-3 py-1.5 text-xs text-slate-600 hover:underline"
                >
                  Cancel
                </button>
              </form>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {data.sessions.map((sess) => (
                <div
                  key={sess.id}
                  className={`border rounded-lg p-3 space-y-1.5 ${
                    sess.windowState === 'OPEN'
                      ? 'border-emerald-300 bg-emerald-50/40'
                      : 'border-slate-200 bg-slate-50/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">{sess.label}</span>
                    <span
                      className={`text-[11px] font-semibold ${
                        sess.windowState === 'OPEN'
                          ? 'text-emerald-700'
                          : sess.windowState === 'UPCOMING'
                            ? 'text-amber-700'
                            : 'text-slate-600'
                      }`}
                    >
                      {sess.windowState === 'OPEN'
                        ? 'Open Now'
                        : sess.windowState === 'UPCOMING'
                          ? 'Upcoming'
                          : 'Closed'}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">
                    {new Date(sess.opensAt).toLocaleString()} →{' '}
                    {new Date(sess.closesAt).toLocaleString()}
                  </div>
                  <div className="flex items-center justify-between pt-1 text-[11px]">
                    <span className="font-mono text-slate-700">
                      Present: {sess.presentCount ?? 0}
                    </span>
                    {sess.windowState === 'OPEN' && (
                      <button
                        type="button"
                        disabled={closingSessionId === sess.id}
                        onClick={async () => {
                          setClosingSessionId(sess.id);
                          setError(null);
                          try {
                            await apiRequest(
                              `/api/admin/events/${event.id}/attendance-sessions/${sess.id}/close`,
                              { method: 'PATCH' },
                            );
                            await fetchEventDetail(true);
                          } catch (err) {
                            setError(
                              err instanceof Error ? err.message : 'Unable to close attendance round.',
                            );
                          } finally {
                            setClosingSessionId(null);
                          }
                        }}
                        className="text-red-700 font-medium hover:underline disabled:opacity-50"
                      >
                        {closingSessionId === sess.id ? 'Closing...' : 'Close Round'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Present Students Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Present Students ({filteredPresent.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Students whose physical coordinates passed backend geofence validation.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                  <input
                    aria-label="Search present students"
                    type="text"
                    value={presentSearch}
                    onChange={(e) => {
                      setPresentSearch(e.target.value);
                      setPresentPage(1);
                    }}
                    placeholder="Search present..."
                    className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg w-44"
                  />
                </div>
                <select
                  aria-label="Sort present students"
                  value={presentSort}
                  onChange={(e) => setPresentSort(e.target.value as 'name' | 'time' | 'distance')}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="time">Sort: Latest</option>
                  <option value="name">Sort: Name</option>
                  <option value="distance">Sort: Distance</option>
                </select>
              </div>
            </div>

            {pagedPresent.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No students have marked attendance yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="py-3 px-4 font-medium">Student Name</th>
                      <th className="py-3 px-4 font-medium">Email</th>
                      <th className="py-3 px-4 font-medium">Reg. No</th>
                      <th className="py-3 px-4 font-medium">Timestamp</th>
                      <th className="py-3 px-4 font-medium text-right">Distance</th>
                      <th className="py-3 px-4 font-medium">Verification</th>
                      <th className="py-3 px-4 font-medium text-right">Adjust</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pagedPresent.map((st) => (
                      <tr key={st.eligibleStudentId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-medium text-slate-900">{st.studentName}</td>
                        <td className="py-2.5 px-4 text-slate-600 text-xs">{st.email}</td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums">
                          {st.registerNumber || '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {new Date(st.markedAt).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-900 tabular-nums text-right">
                          {st.distanceMeters != null ? `${st.distanceMeters.toFixed(1)} m` : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-xs text-emerald-700 font-medium">
                          {st.locationVerified ? 'Verified Inside Radius' : st.verificationNote || 'Manual Override'}
                          {data.sessions.length > 1 && st.attendedSessionCount != null && (
                            <span className="block text-[11px] font-mono text-slate-500 mt-0.5">
                              {st.attendedSessionCount} / {st.totalSessionCount ?? data.sessions.length} rounds
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setOverrideReason('');
                              setOverrideTarget({
                                eligibleStudentId: st.eligibleStudentId,
                                studentName: st.studentName,
                                currentStatus: 'PRESENT',
                                nextStatus: 'ABSENT',
                              });
                            }}
                            className="text-xs font-medium text-slate-600 hover:text-red-700 hover:underline"
                          >
                            Mark Absent
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {presentTotalPages > 1 && (
              <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">
                  Page {presentPage} of {presentTotalPages}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={presentPage <= 1}
                    onClick={() => setPresentPage((p) => p - 1)}
                    className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={presentPage >= presentTotalPages}
                    onClick={() => setPresentPage((p) => p + 1)}
                    className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Absent / Pending Students Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {windowState === 'CLOSED' ? 'Absent Students' : 'Pending Students'} (
                  {filteredAbsent.length})
                </h2>
                <p className="text-xs text-slate-500">
                  {windowState === 'CLOSED'
                    ? 'Automatically identified after the attendance window closed.'
                    : 'Students who have not marked attendance yet while the window is still open or upcoming.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                  <input
                    aria-label="Search absent students"
                    type="text"
                    value={absentSearch}
                    onChange={(e) => {
                      setAbsentSearch(e.target.value);
                      setAbsentPage(1);
                    }}
                    placeholder="Search students..."
                    className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg w-44"
                  />
                </div>
                <select
                  aria-label="Filter absent responses"
                  value={absentFilter}
                  onChange={(e) => {
                    setAbsentFilter(e.target.value as 'all' | 'responded' | 'awaiting');
                    setAbsentPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="all">All</option>
                  <option value="responded">Response Submitted</option>
                  <option value="awaiting">Awaiting Response</option>
                </select>
                <select
                  aria-label="Sort absent students"
                  value={absentSort}
                  onChange={(e) => setAbsentSort(e.target.value as 'name' | 'status' | 'response')}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="name">Sort: Name</option>
                  <option value="status">Sort: Status</option>
                  <option value="response">Sort: Explanation</option>
                </select>
                {filteredAbsent.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setPreselectedEmailStudentId(null);
                      handleTabChange('email');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap"
                  >
                    <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Notify All Absentees</span>
                  </button>
                )}
              </div>
            </div>

            {pagedAbsent.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Every eligible student is accounted for as Present.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="py-3 px-4 font-medium">Student Name</th>
                      <th className="py-3 px-4 font-medium">Email</th>
                      <th className="py-3 px-4 font-medium">Reg. No</th>
                      <th className="py-3 px-4 font-medium">Attendance Status</th>
                      <th className="py-3 px-4 font-medium">Explanation Status</th>
                      <th className="py-3 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pagedAbsent.map((st) => (
                      <tr key={st.eligibleStudentId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-medium text-slate-900">{st.studentName}</td>
                        <td className="py-2.5 px-4 text-slate-600 text-xs">{st.email}</td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums">
                          {st.registerNumber || '—'}
                        </td>
                        <td className="py-2.5 px-4 text-xs font-semibold">
                          <span
                            className={
                              st.status === 'ABSENT' ? 'text-red-700' : 'text-amber-700'
                            }
                          >
                            {st.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-xs text-slate-600">
                          {st.response ? st.response.status.replace(/_/g, ' ') : 'Not Requested'}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => {
                                setOverrideReason('');
                                setOverrideTarget({
                                  eligibleStudentId: st.eligibleStudentId,
                                  studentName: st.studentName,
                                  currentStatus: st.status,
                                  nextStatus: 'PRESENT',
                                });
                              }}
                              className="text-xs font-medium text-slate-600 hover:text-emerald-700 hover:underline"
                            >
                              Mark Present
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setPreselectedEmailStudentId(st.eligibleStudentId);
                                handleTabChange('email');
                              }}
                              className="text-xs font-medium text-blue-700 hover:underline"
                            >
                              Send Email
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {absentTotalPages > 1 && (
              <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">
                  Page {absentPage} of {absentTotalPages}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={absentPage <= 1}
                    onClick={() => setAbsentPage((p) => p - 1)}
                    className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={absentPage >= absentTotalPages}
                    onClick={() => setAbsentPage((p) => p + 1)}
                    className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: ELIGIBLE STUDENTS & SPREADSHEET IMPORT */}
      {activeTab === 'students' && (
        <StudentImportPanel
          eventId={event.id}
          eligibleStudents={data.eligibleStudents}
          onUpdated={() => void fetchEventDetail(true)}
        />
      )}

      {/* TAB 3: REGISTRATIONS & PAYMENT VERIFICATION */}
      {activeTab === 'payments' && (
        <RegistrationsPaymentsPanel
          event={event}
          registrations={data.registrations}
          onUpdated={() => void fetchEventDetail(true)}
        />
      )}

      {/* TAB 4: EMAIL AUTOMATION & GEMINI DRAFTING */}
      {activeTab === 'email' && (
        <EmailAutomationPanel
          event={event}
          absentStudents={data.absentStudents}
          eligibleStudents={data.eligibleStudents}
          emailLogs={data.emailLogs}
          preselectedStudentId={preselectedEmailStudentId}
          onUpdated={() => void fetchEventDetail(true)}
        />
      )}

      {/* TAB 5: ABSENTEE RESPONSE MANAGEMENT */}
      {activeTab === 'responses' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Student Absentee Explanations ({data.absenteeResponses.length})
            </h2>
            <p className="text-xs text-slate-500">
              Review explanations submitted by absent students. Updating response status to Reviewed
              or Resolved records administrative follow-up and never automatically alters attendance
              from ABSENT to PRESENT.
            </p>
          </div>

          {data.absenteeResponses.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No absentee notification threads or student explanations have been created for this
              event yet. Send absentee notifications from the Email Automation tab to initiate
              follow-up.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {data.absenteeResponses.map((resp) => {
                const draft = reviewDrafts[resp.id] || {
                  status: resp.status,
                  remarks: resp.adminRemarks || '',
                };
                return (
                  <div key={resp.id} className="p-5 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="text-sm font-semibold text-slate-900">
                          {resp.studentName}{' '}
                          <span className="font-normal text-slate-500">({resp.studentEmail})</span>
                        </div>
                        <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                          Ref: {resp.referenceCode}
                          {resp.submittedAt
                            ? ` · Submitted ${new Date(resp.submittedAt).toLocaleString()}`
                            : ' · Awaiting student reply'}
                        </div>
                      </div>
                      <span
                        className={`text-xs font-semibold ${
                          resp.status === 'RESOLVED'
                            ? 'text-emerald-700'
                            : resp.status === 'REVIEWED'
                              ? 'text-blue-700'
                              : resp.status === 'RESPONSE_RECEIVED'
                                ? 'text-amber-700'
                                : 'text-slate-500'
                        }`}
                      >
                        {resp.status.replace(/_/g, ' ')}
                      </span>
                    </div>

                    <div className="text-sm text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                      {resp.responseContent ? (
                        resp.responseContent
                      ) : (
                        <span className="text-slate-400 italic">
                          No explanation submitted by the student yet.
                        </span>
                      )}
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
                      <select
                        aria-label={`Review status for ${resp.studentName}`}
                        value={draft.status}
                        onChange={(e) =>
                          setReviewDrafts((prev) => ({
                            ...prev,
                            [resp.id]: {
                              ...draft,
                              status: e.target.value as AbsenteeResponseStatus,
                            },
                          }))
                        }
                        className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                      >
                        <option value="AWAITING_RESPONSE">Awaiting Response</option>
                        <option value="RESPONSE_RECEIVED">Response Received</option>
                        <option value="REVIEWED">Reviewed</option>
                        <option value="RESOLVED">Resolved</option>
                      </select>

                      <input
                        aria-label={`Admin remarks for ${resp.studentName}`}
                        type="text"
                        placeholder="Add administrative review remarks..."
                        value={draft.remarks}
                        onChange={(e) =>
                          setReviewDrafts((prev) => ({
                            ...prev,
                            [resp.id]: { ...draft, remarks: e.target.value },
                          }))
                        }
                        className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                      />

                      <button
                        type="button"
                        disabled={savingResponseId === resp.id}
                        onClick={() => void handleSaveResponseReview(resp)}
                        className="px-4 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap disabled:opacity-50"
                      >
                        {savingResponseId === resp.id ? 'Saving...' : 'Update Status'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 6: POST-EVENT PARTICIPANT FEEDBACK */}
      {activeTab === 'feedback' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <Star className="w-4 h-4 text-amber-500" aria-hidden="true" />
                <span>Participant Feedback ({data.feedbackSummary.count})</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {event.feedbackEnabled
                  ? 'Participants can submit feedback once the event closes. Responses also appear in Excel exports.'
                  : 'Feedback collection is disabled for this event.'}
              </p>
            </div>
            <div className="px-4 py-2 bg-slate-50 border border-slate-200 rounded-lg text-right">
              <div className="text-[11px] text-slate-500">Average Rating</div>
              <div className="text-xl font-bold font-mono text-slate-900">
                {data.feedbackSummary.count > 0 ? `${data.feedbackSummary.averageRating} / 5` : '—'}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {data.feedbackEntries.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No feedback responses submitted yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {data.feedbackEntries.map((fb) => (
                  <div key={fb.id} className="p-5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-semibold text-slate-900">
                          {fb.studentName}
                        </span>{' '}
                        <span className="text-xs text-slate-500">({fb.studentEmail})</span>
                      </div>
                      <div className="flex items-center gap-3 text-xs">
                        <span className="font-mono font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full">
                          ★ {fb.overallRating} / 5
                        </span>
                        <span className="text-slate-500 font-mono">
                          {new Date(fb.submittedAt).toLocaleString()}
                        </span>
                      </div>
                    </div>
                    {fb.comments && <p className="text-sm text-slate-700">{fb.comments}</p>}
                    {Object.entries(fb.answers || {}).length > 0 && (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                        {Object.entries(fb.answers).map(([qid, ans]) => {
                          const q = event.feedbackQuestions.find((x) => x.id === qid);
                          return (
                            <div key={qid}>
                              <span className="font-medium text-slate-600">
                                {q?.label || qid}:{' '}
                              </span>
                              <span className="text-slate-900">{ans}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 7: CERTIFICATES (ATTENDED PARTICIPANTS ONLY) */}
      {activeTab === 'certificates' && (
        <CertificateManagerPanel
          eventId={event.id}
          eventTitle={event.title}
          templateDataUrl={event.certificateTemplateDataUrl}
          savedLayout={event.certificateNameLayout}
          presentStudents={data.presentStudents}
          totalEligibleCount={data.eligibleStudents.length}
          certificates={data.certificates}
          onUpdated={() => void fetchEventDetail(true)}
        />
      )}

      {/* TAB 8: GEOFENCE MAP & CHECK-IN ATTEMPT AUDIT */}
      {activeTab === 'location' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-blue-700" aria-hidden="true" />
                  <span>Configured Attendance Geofence</span>
                </h2>
                <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                  {event.locationName} · {event.latitude.toFixed(6)}, {event.longitude.toFixed(6)} ·
                  Permitted Radius: {event.radiusMeters}m
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditModalOpen(true)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
              >
                Adjust Geofence
              </button>
            </div>
            <GeofenceMapPicker
              latitude={event.latitude}
              longitude={event.longitude}
              radiusMeters={event.radiusMeters}
              locationName={event.locationName}
              readOnly
              heightClass="h-80"
            />
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-base font-semibold text-slate-900">
                Location Validation & Anti-Spoofing Attempt Log ({data.recentAttempts.length})
              </h3>
              <p className="text-xs text-slate-500">
                Audit trail of accepted and rejected check-in attempts (outside radius, closed
                window, low GPS accuracy, or velocity anomalies).
              </p>
            </div>
            {data.recentAttempts.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No check-in attempts recorded yet for this event.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">Student Email</th>
                      <th className="py-2.5 px-4 font-medium">Outcome</th>
                      <th className="py-2.5 px-4 font-medium text-right">Distance</th>
                      <th className="py-2.5 px-4 font-medium">Coordinates</th>
                      <th className="py-2.5 px-4 font-medium">Details</th>
                      <th className="py-2.5 px-4 font-medium">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.recentAttempts.map((att) => (
                      <tr key={att.id}>
                        <td className="py-2.5 px-4 font-medium text-slate-800">{att.email}</td>
                        <td className="py-2.5 px-4 font-semibold">
                          <span
                            className={
                              att.outcome === 'ACCEPTED' ? 'text-emerald-700' : 'text-red-700'
                            }
                          >
                            {att.outcome.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-right text-slate-700">
                          {att.distanceMeters != null ? `${Math.round(att.distanceMeters)} m` : '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                          {att.latitude != null && att.longitude != null
                            ? `${att.latitude.toFixed(5)}, ${att.longitude.toFixed(5)}`
                            : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600 max-w-xs truncate">
                          {att.reason}
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {new Date(att.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-base font-semibold text-slate-900">
                Attendance Modification History ({(data.attendanceModifications || []).length})
              </h3>
              <p className="text-xs text-slate-500">
                Immutable audit trail of verified student check-ins and explicit administrative status
                adjustments.
              </p>
            </div>
            {(data.attendanceModifications || []).length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No attendance status transitions recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">Actor</th>
                      <th className="py-2.5 px-4 font-medium">Transition</th>
                      <th className="py-2.5 px-4 font-medium">Source</th>
                      <th className="py-2.5 px-4 font-medium">Reason / Note</th>
                      <th className="py-2.5 px-4 font-medium">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(data.attendanceModifications || []).map((mod) => (
                      <tr key={mod.id}>
                        <td className="py-2.5 px-4 font-medium text-slate-800">{mod.actorEmail}</td>
                        <td className="py-2.5 px-4 font-mono tabular-nums">
                          {mod.previousStatus} → <strong>{mod.newStatus}</strong>
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">
                          {mod.changeSource.replace(/_/g, ' ')}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600 max-w-sm truncate">{mod.reason}</td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {new Date(mod.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {editModalOpen && (
        <EventWizardModal
          initialEvent={event}
          onClose={() => setEditModalOpen(false)}
          onSaved={() => {
            setEditModalOpen(false);
            void fetchEventDetail();
          }}
        />
      )}

      {deleteConfirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-event-title"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 id="delete-event-title" className="text-base font-bold text-slate-900">
              Delete Event Permanently?
            </h3>
            <p className="text-sm text-slate-600">
              Deleting <strong>{event.title}</strong> removes its eligible student roster,
              attendance records, and email logs. Download the Excel report first if you need an
              archive.
            </p>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDeleteEvent()}
                className="px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-lg disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete Event'}
              </button>
            </div>
          </div>
        </div>
      )}

      {overrideTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="override-title"
        >
          <form
            onSubmit={handleSaveAttendanceOverride}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <h3 id="override-title" className="text-base font-bold text-slate-900">
              Confirm Manual Attendance Adjustment
            </h3>
            <p className="text-sm text-slate-600">
              Change <strong>{overrideTarget.studentName}</strong> from{' '}
              <strong>{overrideTarget.currentStatus}</strong> to{' '}
              <strong>{overrideTarget.nextStatus}</strong>. This action is logged permanently in the
              attendance modification history.
            </p>
            <div>
              <label htmlFor="override-reason" className="block text-xs font-medium text-slate-700 mb-1">
                Administrative Reason (required, min 5 chars)
              </label>
              <textarea
                id="override-reason"
                required
                minLength={5}
                rows={3}
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="e.g., Verified biometric/physical sign-in sheet at Lab 302..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={overrideSaving}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
              >
                {overrideSaving ? 'Recording...' : 'Save Adjustment'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
