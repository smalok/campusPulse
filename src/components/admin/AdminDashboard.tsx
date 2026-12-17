import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CalendarDays,
  ClipboardList,
  Download,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Plus,
  Search,
  ServerCog,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiRequest, downloadEventExcelReport } from '../../lib/api.ts';
import type { AdminDashboardData, AuthUser, EmailLogItem } from '../../types/index.ts';
import { buildAttendanceExcelFilename } from '../../utils/attendance.ts';
import { AdminTeamPanel } from './AdminTeamPanel.tsx';
import { ChangePasswordModal } from './ChangePasswordModal.tsx';
import { EventDetailWorkspace } from './EventDetailWorkspace.tsx';
import { EventWizardModal } from './EventWizardModal.tsx';
import { MailSettingsPanel } from './MailSettingsPanel.tsx';

interface AdminDashboardProps {
  user: AuthUser;
  section: SidebarSection;
  onUserUpdated?: (user: AuthUser) => void;
  onSignOut: () => void;
}

export type SidebarSection = 'overview' | 'emails' | 'audit' | 'admins' | 'mail';

const ADMIN_SECTION_PATHS: Record<SidebarSection, string> = {
  overview: '/admin/events',
  emails: '/admin/emails',
  audit: '/admin/audit',
  admins: '/admin/team',
  mail: '/admin/mail-settings',
};

export function AdminDashboard({
  user,
  section,
  onUserUpdated,
  onSignOut,
}: AdminDashboardProps) {
  const navigate = useNavigate();
  const { eventId: routeEventIdParam } = useParams<{ eventId?: string }>();

  const selectedEventId = useMemo(() => {
    if (!routeEventIdParam) return null;
    const parsed = Number(routeEventIdParam);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, [routeEventIdParam]);

  useEffect(() => {
    if (routeEventIdParam !== undefined && selectedEventId === null) {
      navigate('/admin/events', { replace: true });
    }
  }, [routeEventIdParam, selectedEventId, navigate]);
  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null);
  const [globalEmails, setGlobalEmails] = useState<EmailLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [eventSearch, setEventSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'UPCOMING' | 'CLOSED'>('ALL');
  const [eventsPage, setEventsPage] = useState(1);
  const [emailsPage, setEmailsPage] = useState(1);
  const [downloadingEventId, setDownloadingEventId] = useState<number | null>(null);
  const TABLE_PAGE_SIZE = 10;

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<AdminDashboardData>('/api/admin/dashboard');
      setDashboard(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadGlobalEmails = useCallback(async () => {
    try {
      const res = await apiRequest<{ emailLogs: EmailLogItem[] }>('/api/admin/emails');
      setGlobalEmails(res.emailLogs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load email history.');
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (section === 'emails') {
      void loadGlobalEmails();
    }
  }, [section, loadGlobalEmails]);

  useEffect(() => {
    if (!user.isMainAdmin && (section === 'admins' || section === 'mail')) {
      navigate('/admin/events', { replace: true });
    }
  }, [user.isMainAdmin, section, navigate]);

  const filteredEvents = useMemo(() => {
    if (!dashboard) return [];
    const q = eventSearch.trim().toLowerCase();
    return dashboard.events.filter((ev) => {
      if (statusFilter !== 'ALL' && ev.windowState !== statusFilter) return false;
      if (!q) return true;
      return (
        ev.title.toLowerCase().includes(q) ||
        ev.eventType.toLowerCase().includes(q) ||
        ev.locationName.toLowerCase().includes(q)
      );
    });
  }, [dashboard, eventSearch, statusFilter]);

  const eventsTotalPages = Math.max(1, Math.ceil(filteredEvents.length / TABLE_PAGE_SIZE));
  const pagedEvents = filteredEvents.slice(
    (eventsPage - 1) * TABLE_PAGE_SIZE,
    eventsPage * TABLE_PAGE_SIZE,
  );

  const emailsTotalPages = Math.max(1, Math.ceil(globalEmails.length / TABLE_PAGE_SIZE));
  const pagedGlobalEmails = globalEmails.slice(
    (emailsPage - 1) * TABLE_PAGE_SIZE,
    emailsPage * TABLE_PAGE_SIZE,
  );

  const chartData = useMemo(() => {
    if (!dashboard) return [];
    return dashboard.events
      .slice(0, 6)
      .reverse()
      .map((ev) => ({
        name: ev.title.length > 22 ? `${ev.title.slice(0, 20)}…` : ev.title,
        Present: ev.presentCount,
        Absent: ev.absentCount,
        Pending: ev.pendingCount,
      }));
  }, [dashboard]);

  const handleQuickExport = async (eventId: number, title: string, date: string) => {
    setDownloadingEventId(eventId);
    setError(null);
    try {
      await downloadEventExcelReport(eventId, buildAttendanceExcelFilename(title, date));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Excel export failed.');
    } finally {
      setDownloadingEventId(null);
    }
  };

  const isPasswordAccount = user.uid.startsWith('local:');

  const navItems: Array<{ id: SidebarSection; label: string; icon: React.ReactNode }> = [
    {
      id: 'overview',
      label: 'Events & Overview',
      icon: <LayoutDashboard className="w-4 h-4" aria-hidden="true" />,
    },
    {
      id: 'emails',
      label: 'Email History',
      icon: <Mail className="w-4 h-4" aria-hidden="true" />,
    },
    {
      id: 'audit',
      label: 'Audit Activity',
      icon: <ClipboardList className="w-4 h-4" aria-hidden="true" />,
    },
    ...(user.isMainAdmin
      ? [
          {
            id: 'admins' as const,
            label: 'Admin Team',
            icon: <ShieldCheck className="w-4 h-4" aria-hidden="true" />,
          },
          {
            id: 'mail' as const,
            label: 'Mail Settings',
            icon: <ServerCog className="w-4 h-4" aria-hidden="true" />,
          },
        ]
      : []),
  ];

  const breadcrumbText = selectedEventId
    ? `Admin / Events / #${selectedEventId}`
    : section === 'overview'
      ? 'Admin / Events & Overview'
      : section === 'emails'
        ? 'Admin / Email History'
        : section === 'admins'
          ? 'Main Admin / Team Access'
          : section === 'mail'
            ? 'Main Admin / Mail Settings'
            : 'Admin / Audit Activity';

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 bg-white border-r border-slate-200 shrink-0 sticky top-0 h-screen">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            CampusPulse
          </span>
        </div>

        <nav className="flex-1 p-4 space-y-1" aria-label="Administrator navigation">
          {navItems.map((item) => {
            const active = section === item.id && selectedEventId === null;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(ADMIN_SECTION_PATHS[item.id])}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2.5">
          <div className="px-2">
            <div className="text-sm font-semibold text-slate-900 truncate">{user.name}</div>
            <div className="text-xs text-slate-500 truncate">{user.email}</div>
            <div className="text-xs text-blue-700 font-medium mt-0.5">
              {user.isMainAdmin ? 'Main Administrator' : 'Sub-Administrator'}
            </div>
          </div>
          {isPasswordAccount && (
            <button
              type="button"
              onClick={() => setChangePasswordOpen(true)}
              className="w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors"
            >
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Change Password</span>
            </button>
          )}
          <button
            type="button"
            onClick={onSignOut}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileNavOpen(false)} />
          <div className="relative w-64 bg-white h-full flex flex-col z-10 border-r border-slate-200">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-lg font-bold text-slate-900">CampusPulse</span>
              <button
                type="button"
                aria-label="Close navigation"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 text-slate-500"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <nav className="flex-1 p-4 space-y-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    navigate(ADMIN_SECTION_PATHS[item.id]);
                    setMobileNavOpen(false);
                  }}
                  className="w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg text-slate-700 hover:bg-slate-100"
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
            <div className="p-4 border-t border-slate-200 space-y-2">
              {isPasswordAccount && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    setChangePasswordOpen(true);
                  }}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Change Password</span>
                </button>
              )}
              <button
                type="button"
                onClick={onSignOut}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open menu"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 text-slate-600 hover:bg-slate-100 rounded-lg"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <span className="text-sm font-medium text-slate-600 truncate">{breadcrumbText}</span>
          </div>

          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Create Event</span>
          </button>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {user.mustChangePassword && isPasswordAccount && (
            <div className="mb-6 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
              <div>
                <p className="font-semibold">Temporary Password Active</p>
                <p className="opacity-90 mt-0.5">
                  Please replace the initial password created for your administrator account with a personal password.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setChangePasswordOpen(true)}
                className="px-3 py-1.5 font-medium bg-amber-700 hover:bg-amber-800 text-white rounded-lg whitespace-nowrap shrink-0"
              >
                Change Password
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-6 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3"
            >
              {error}
            </div>
          )}

          {selectedEventId !== null ? (
            <EventDetailWorkspace
              eventId={selectedEventId}
              onBack={() => {
                navigate('/admin/events');
                void loadDashboard();
              }}
              onEventDeleted={() => {
                navigate('/admin/events', { replace: true });
                void loadDashboard();
              }}
            />
          ) : section === 'overview' ? (
            <div className="space-y-8">
              <div>
                <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
                  Attendance Administration Overview
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Monitor active labs, workshops, and seminars, manage geofenced sessions, and export
                  event-isolated Excel reports.
                </p>
              </div>

              {/* 5-Column KPI Strip */}
              <div className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">Total Events</div>
                  <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                    {loading ? '—' : dashboard?.summary.totalEvents ?? 0}
                  </div>
                </div>
                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">Eligible Students</div>
                  <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                    {loading ? '—' : dashboard?.summary.totalEligible ?? 0}
                  </div>
                </div>
                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">Total Present</div>
                  <div className="text-2xl font-bold text-emerald-700 font-mono tabular-nums mt-1">
                    {loading ? '—' : dashboard?.summary.totalPresent ?? 0}
                  </div>
                </div>
                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">Total Absent</div>
                  <div className="text-2xl font-bold text-red-700 font-mono tabular-nums mt-1">
                    {loading ? '—' : dashboard?.summary.totalAbsent ?? 0}
                  </div>
                </div>
                <div className="p-5 col-span-2 lg:col-span-1">
                  <div className="text-xs font-medium text-slate-500">Attendance Rate</div>
                  <div className="text-2xl font-bold text-blue-700 font-mono tabular-nums mt-1">
                    {loading ? '—' : `${(dashboard?.summary.attendancePercentage ?? 0).toFixed(1)}%`}
                  </div>
                </div>
              </div>

              {/* Attendance Chart */}
              {chartData.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      Event Attendance Comparison
                    </h2>
                    <p className="text-xs text-slate-500">
                      Present, Absent, and Pending student counts across recent events.
                    </p>
                  </div>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={chartData} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                        <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#475569' }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} />
                        <Tooltip
                          contentStyle={{
                            borderRadius: '8px',
                            border: '1px solid #e2e8f0',
                            fontSize: '12px',
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: '12px' }} />
                        <Bar dataKey="Present" fill="#15803d" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="Absent" fill="#b91c1c" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="Pending" fill="#d97706" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Events Table */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">Academic Events</h2>
                    <p className="text-xs text-slate-500">
                      Open an event to monitor live attendance, import rosters, send emails, or
                      download an event-specific Excel report.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search
                        className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
                        aria-hidden="true"
                      />
                      <input
                        aria-label="Search events"
                        type="text"
                        value={eventSearch}
                        onChange={(e) => {
                          setEventSearch(e.target.value);
                          setEventsPage(1);
                        }}
                        placeholder="Search events..."
                        className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg w-48"
                      />
                    </div>
                    <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                      {(['ALL', 'OPEN', 'UPCOMING', 'CLOSED'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => {
                            setStatusFilter(st);
                            setEventsPage(1);
                          }}
                          className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                            statusFilter === st
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {st === 'ALL' ? 'All' : st.charAt(0) + st.slice(1).toLowerCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {loading ? (
                  <div className="p-8 text-center text-sm text-slate-500">Loading events...</div>
                ) : filteredEvents.length === 0 ? (
                  <div className="p-10 text-center space-y-3">
                    <CalendarDays className="w-8 h-8 text-slate-300 mx-auto" aria-hidden="true" />
                    <p className="text-sm text-slate-600">No events match your current filter.</p>
                    <button
                      type="button"
                      onClick={() => setCreateOpen(true)}
                      className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
                    >
                      Create First Event
                    </button>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                        <tr>
                          <th className="py-3 px-4 font-medium">Event & Venue</th>
                          <th className="py-3 px-4 font-medium">Schedule</th>
                          <th className="py-3 px-4 font-medium">Status</th>
                          <th className="py-3 px-4 font-medium text-right">Eligible</th>
                          <th className="py-3 px-4 font-medium text-right">Present</th>
                          <th className="py-3 px-4 font-medium text-right">Absent / Pending</th>
                          <th className="py-3 px-4 font-medium text-right">Rate</th>
                          <th className="py-3 px-4 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pagedEvents.map((ev) => (
                          <tr key={ev.id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4">
                              <button
                                type="button"
                                onClick={() => navigate(`/admin/events/${ev.id}/attendance`)}
                                className="text-left font-semibold text-slate-900 hover:text-blue-700 transition-colors"
                              >
                                {ev.title}
                              </button>
                              <div className="text-xs text-slate-500 mt-0.5">
                                {ev.eventType} · {ev.locationName} · {ev.radiusMeters}m
                                {(ev.pendingPaymentCount ?? 0) > 0 && (
                                  <span className="ml-2 font-semibold text-amber-700">
                                    · {ev.pendingPaymentCount} payment pending
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                              {ev.eventStartAt && ev.eventEndAt ? (
                                <>
                                  <div>{new Date(ev.eventStartAt).toLocaleDateString()}</div>
                                  <div className="text-slate-500">
                                    → {new Date(ev.eventEndAt).toLocaleDateString()}
                                  </div>
                                </>
                              ) : (
                                <>
                                  <div>{ev.eventDate}</div>
                                  <div className="text-slate-500">
                                    {ev.startTime} – {ev.endTime}
                                  </div>
                                </>
                              )}
                            </td>
                            <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                              <span
                                className={
                                  ev.windowState === 'OPEN'
                                    ? 'text-emerald-700'
                                    : ev.windowState === 'CLOSED'
                                      ? 'text-slate-600'
                                      : 'text-amber-700'
                                }
                              >
                                {ev.windowState === 'OPEN'
                                  ? 'Open Now'
                                  : ev.windowState === 'CLOSED'
                                    ? 'Closed'
                                    : 'Upcoming'}
                              </span>
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-slate-900 tabular-nums text-right">
                              {ev.totalEligible}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-emerald-700 font-semibold tabular-nums text-right">
                              {ev.presentCount}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs tabular-nums text-right">
                              {ev.windowState === 'CLOSED' ? (
                                <span className="text-red-700 font-semibold">{ev.absentCount}</span>
                              ) : (
                                <span className="text-amber-700">{ev.pendingCount} pending</span>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-slate-900 tabular-nums text-right">
                              {ev.attendancePercentage.toFixed(1)}%
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => navigate(`/admin/events/${ev.id}/attendance`)}
                                  className="px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 rounded-md transition-colors"
                                >
                                  Manage
                                </button>
                                <button
                                  type="button"
                                  disabled={downloadingEventId === ev.id}
                                  onClick={() =>
                                    void handleQuickExport(ev.id, ev.title, ev.eventDate)
                                  }
                                  aria-label={`Download Excel report for ${ev.title}`}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors disabled:opacity-50"
                                >
                                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Excel</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {eventsTotalPages > 1 && (
                  <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                    <span className="tabular-nums">
                      Page {eventsPage} of {eventsTotalPages}
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={eventsPage <= 1}
                        onClick={() => setEventsPage((p) => p - 1)}
                        className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={eventsPage >= eventsTotalPages}
                        onClick={() => setEventsPage((p) => p + 1)}
                        className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : section === 'emails' ? (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
                  Global Email Delivery History
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  All automated reminders and personalized absentee notifications across events.
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                {globalEmails.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500">
                    No emails have been sent yet.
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
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pagedGlobalEmails.map((log) => (
                          <tr key={log.id}>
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
                            <td className="py-2.5 px-4 text-xs text-slate-700 max-w-md truncate">
                              {log.subject}
                            </td>
                            <td className="py-2.5 px-4 text-xs">
                              <span
                                className={
                                  log.status === 'SENT'
                                    ? 'text-emerald-700 font-semibold'
                                    : 'text-red-700 font-semibold'
                                }
                              >
                                {log.status}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                              {new Date(log.sentAt || log.createdAt).toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {emailsTotalPages > 1 && (
                  <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                    <span className="tabular-nums">
                      Page {emailsPage} of {emailsTotalPages}
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={emailsPage <= 1}
                        onClick={() => setEmailsPage((p) => p - 1)}
                        className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={emailsPage >= emailsTotalPages}
                        onClick={() => setEmailsPage((p) => p + 1)}
                        className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : section === 'admins' && user.isMainAdmin ? (
            <AdminTeamPanel currentUserId={user.id} onCurrentUserUpdated={onUserUpdated} />
          ) : section === 'mail' && user.isMainAdmin ? (
            <MailSettingsPanel defaultTestEmail={user.email} />
          ) : (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
                  Administrative Audit Activity
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Immutable log of event edits, student imports, Excel downloads, email batches, and
                  response reviews.
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="divide-y divide-slate-100">
                  {(dashboard?.recentAudit || []).map((entry) => (
                    <div
                      key={entry.id}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-sm font-medium text-slate-900">
                          {entry.action.replace(/_/g, ' ')}
                        </div>
                        <div className="text-xs text-slate-600 mt-0.5">{entry.details}</div>
                      </div>
                      <div className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
                        {entry.actorEmail} · {new Date(entry.createdAt).toLocaleString()}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {createOpen && (
        <EventWizardModal
          onClose={() => setCreateOpen(false)}
          onSaved={(newId) => {
            setCreateOpen(false);
            void loadDashboard();
            if (newId) navigate(`/admin/events/${newId}/attendance`);
          }}
        />
      )}

      {changePasswordOpen && (
        <ChangePasswordModal
          onClose={() => setChangePasswordOpen(false)}
          onPasswordUpdated={(updated) => {
            onUserUpdated?.(updated);
          }}
        />
      )}
    </div>
  );
}
