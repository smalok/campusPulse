import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  Award,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Crosshair,
  Download,
  LogOut,
  Mail,
  MapPin,
  Send,
  Star,
  User,
} from 'lucide-react';
import { apiRequest, getMemorySessionToken } from '../../lib/api.ts';
import { auth } from '../../lib/firebase.ts';
import type {
  AuthUser,
  StudentDiscoverableEvent,
  StudentEligibleEvent,
  StudentPortalData,
} from '../../types/index.ts';
import { calculateDistanceMeters } from '../../utils/geo.ts';
import { GeofenceMapPicker } from '../maps/GeofenceMapPicker.tsx';
import { EventRegistrationModal } from './EventRegistrationModal.tsx';

export type StudentTab = 'my_events' | 'discover' | 'history' | 'inbox' | 'profile';

interface StudentPortalProps {
  user: AuthUser;
  tab: StudentTab;
  onUserUpdated?: (user: AuthUser) => void;
  onSignOut: () => void;
}

const STUDENT_TAB_PATHS: Record<StudentTab, string> = {
  my_events: '/student/events',
  discover: '/student/discover',
  history: '/student/history',
  inbox: '/student/inbox',
  profile: '/student/profile',
};

export function StudentPortal({
  user,
  tab,
  onUserUpdated,
  onSignOut,
}: StudentPortalProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { eventId: routeEventIdParam } = useParams<{ eventId?: string }>();

  const routeEventId = useMemo(() => {
    if (!routeEventIdParam) return null;
    const parsed = Number(routeEventIdParam);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, [routeEventIdParam]);

  useEffect(() => {
    if (routeEventIdParam !== undefined && routeEventId === null) {
      navigate('/student/events', { replace: true });
    }
  }, [routeEventIdParam, routeEventId, navigate]);

  const [data, setData] = useState<StudentPortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeEventId, setActiveEventId] = useState<number | null>(routeEventId);
  const handledDeepLinkRef = React.useRef<string | null>(null);
  const handledDeepLinkEventIdRef = React.useRef<number | null>(null);

  useEffect(() => {
    setActiveEventId(routeEventId);
  }, [routeEventId]);

  // Live geolocation & check-in state
  const [geoBusy, setGeoBusy] = useState(false);
  const [submittingAttendance, setSubmittingAttendance] = useState(false);
  const [detectedCoords, setDetectedCoords] = useState<{
    latitude: number;
    longitude: number;
    accuracyMeters: number;
  } | null>(null);
  const [checkInFeedback, setCheckInFeedback] = useState<{
    eventId: number;
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Registration & absentee explanation state
  const [registeringId, setRegisteringId] = useState<number | null>(null);
  const [registrationModalEvent, setRegistrationModalEvent] =
    useState<StudentDiscoverableEvent | null>(null);
  const [explanationText, setExplanationText] = useState<Record<number, string>>({});
  const [submittingResponseId, setSubmittingResponseId] = useState<number | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Feedback & certificate state
  const [feedbackRatings, setFeedbackRatings] = useState<Record<number, number>>({});
  const [feedbackComments, setFeedbackComments] = useState<Record<number, string>>({});
  const [feedbackAnswers, setFeedbackAnswers] = useState<Record<number, Record<string, string>>>({});
  const [submittingFeedbackId, setSubmittingFeedbackId] = useState<number | null>(null);
  const [downloadingCertId, setDownloadingCertId] = useState<number | null>(null);

  // Profile editor state
  const [profileName, setProfileName] = useState(user.name);
  const [profileReg, setProfileReg] = useState(user.registerNumber || '');
  const [profileDept, setProfileDept] = useState(user.department || '');
  const [profileYear, setProfileYear] = useState(user.year || '');
  const [profileSection, setProfileSection] = useState(user.section || '');
  const [savingProfile, setSavingProfile] = useState(false);

  useEffect(() => {
    setProfileName(user.name);
    setProfileReg(user.registerNumber || '');
    setProfileDept(user.department || '');
    setProfileYear(user.year || '');
    setProfileSection(user.section || '');
  }, [user]);

  const loadStudentData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<StudentPortalData>('/api/student/events');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your events.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStudentData();
  }, [loadStudentData]);

  useEffect(() => {
    if (!data) return;
    const params = new URLSearchParams(location.search);
    const rawParamEventId = params.get('eventId');
    const parsedParamEventId = rawParamEventId ? Number(rawParamEventId) : null;
    const queryEventId =
      parsedParamEventId && Number.isInteger(parsedParamEventId) && parsedParamEventId > 0
        ? parsedParamEventId
        : null;
    const targetId = routeEventId ?? queryEventId;
    const action = params.get('action');
    const refCode = params.get('ref');
    const hasDeepLinkQuery = Boolean(action || queryEventId || refCode);

    if (!hasDeepLinkQuery && routeEventId === handledDeepLinkEventIdRef.current) {
      return;
    }
    if (!targetId && !action && !refCode) return;

    const key = `${targetId ?? ''}|${action ?? ''}|${refCode ?? ''}`;
    if (handledDeepLinkRef.current === key) return;
    handledDeepLinkRef.current = key;

    if (action && !targetId) {
      if (location.search) {
        navigate(location.pathname, { replace: true });
      }
      return;
    }

    if (targetId) {
      const matchedEligible = data.eligibleEvents.find((e) => e.id === targetId);
      const inDiscover = data.discoverableEvents.some((e) => e.id === targetId);
      if (matchedEligible) {
        handledDeepLinkEventIdRef.current = targetId;
        setActiveEventId(targetId);
        if (hasDeepLinkQuery) {
          if (location.pathname !== `/student/events/${targetId}` || location.search) {
            navigate(`/student/events/${targetId}`, { replace: true });
          }
          if (action === 'respond') {
            if (matchedEligible.attendanceStatus === 'ABSENT') {
              setActionNotice(
                refCode
                  ? `Signed in and redirected to Event #${targetId} (${matchedEligible.title}) · Reference ${refCode}. Submit your absence explanation below.`
                  : `Signed in and redirected to Event #${targetId} (${matchedEligible.title}). Submit your absence explanation below.`,
              );
              window.setTimeout(() => {
                const inputEl = document.getElementById(`explain-${targetId}`);
                const cardEl = document.getElementById(`event-card-${targetId}`);
                (inputEl || cardEl)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                if (inputEl instanceof HTMLTextAreaElement) {
                  inputEl.focus();
                }
              }, 120);
            } else if (matchedEligible.attendanceStatus === 'PRESENT') {
              setActionNotice(
                `You were marked PRESENT for "${matchedEligible.title}" — no absence explanation is needed.`,
              );
            } else {
              setActionNotice(
                `"${matchedEligible.title}" is currently ${matchedEligible.windowState}. Absence explanations become available after the attendance window closes.`,
              );
            }
          } else if (action === 'certificate') {
            if (matchedEligible.certificateIssued) {
              setActionNotice(
                `Your verified certificate (${matchedEligible.certificateIssued.certificateNumber}) for "${matchedEligible.title}" is ready to download below.`,
              );
            }
            window.setTimeout(() => {
              const el = document.getElementById(`event-card-${targetId}`);
              el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 120);
          } else {
            window.setTimeout(() => {
              const el = document.getElementById(`event-card-${targetId}`);
              el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 120);
          }
        }
      } else if (inDiscover && hasDeepLinkQuery) {
        navigate('/student/discover', { replace: true });
      } else if (hasDeepLinkQuery) {
        if (location.search) {
          navigate('/student/events', { replace: true });
        }
        setError(
          `Event #${targetId} is not linked to ${user.email}. If you clicked an absence link sent to a different college email, please sign out and sign in with that account.`,
        );
      }
    }
  }, [data, routeEventId, location.search, location.pathname, navigate, user.email]);

  const handleOpenRegistration = async (ev: StudentDiscoverableEvent) => {
    if (ev.paymentRequired || ev.customQuestions.length > 0) {
      setRegistrationModalEvent(ev);
      return;
    }
    setRegisteringId(ev.id);
    setError(null);
    setActionNotice(null);
    try {
      await apiRequest(`/api/student/events/${ev.id}/register`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setActionNotice('Registration confirmed. This event now appears under My Events.');
      await loadStudentData();
      navigate('/student/events');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register for event.');
    } finally {
      setRegisteringId(null);
    }
  };

  const handleSubmitFeedback = async (ev: StudentEligibleEvent) => {
    const rating = feedbackRatings[ev.id] || 5;
    setSubmittingFeedbackId(ev.id);
    setError(null);
    setActionNotice(null);
    try {
      await apiRequest(`/api/student/events/${ev.id}/feedback`, {
        method: 'POST',
        body: JSON.stringify({
          overallRating: rating,
          comments: feedbackComments[ev.id] || '',
          answers: feedbackAnswers[ev.id] || {},
        }),
      });
      setActionNotice(`Thank you! Feedback submitted for "${ev.title}".`);
      await loadStudentData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit feedback.');
    } finally {
      setSubmittingFeedbackId(null);
    }
  };

  const handleDownloadCertificateByEvent = async (eventId: number, titleSlug = 'Event') => {
    setDownloadingCertId(eventId);
    setError(null);
    try {
      let token = getMemorySessionToken();
      if (!token) {
        await auth.authStateReady();
        token = auth.currentUser ? await auth.currentUser.getIdToken() : null;
      }
      const res = await fetch(`/api/student/events/${eventId}/certificate`, {
        method: 'GET',
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Certificate download failed.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${titleSlug.replace(/[^a-zA-Z0-9_-]+/g, '_')}_Certificate.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download certificate.');
    } finally {
      setDownloadingCertId(null);
    }
  };

  const handleDownloadCertificate = (ev: StudentEligibleEvent) =>
    handleDownloadCertificateByEvent(ev.id, ev.title);

  const renderCertificateCard = (ev: StudentEligibleEvent) => {
    if (ev.attendanceStatus !== 'PRESENT' || (!ev.certificateIssued && !ev.hasCertificateTemplate)) {
      return null;
    }
    return (
      <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 text-emerald-900">
          <Award className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
          {ev.certificateIssued ? (
            <span>
              Certificate Ready ·{' '}
              <span className="font-mono font-semibold">
                {ev.certificateIssued.certificateNumber}
              </span>
            </span>
          ) : (
            <span>
              Attendance verified. Your certificate will unlock here once issued by the event administrator.
            </span>
          )}
        </div>
        {ev.certificateIssued && (
          <button
            type="button"
            disabled={downloadingCertId === ev.id}
            onClick={() => void handleDownloadCertificate(ev)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              {downloadingCertId === ev.id ? 'Downloading...' : 'Download Certificate (PDF)'}
            </span>
          </button>
        )}
      </div>
    );
  };

  const requestLocationAndMarkAttendance = (ev: StudentEligibleEvent, sessionId?: number) => {
    setCheckInFeedback(null);
    setActiveEventId(ev.id);

    if (!navigator.geolocation) {
      setCheckInFeedback({
        eventId: ev.id,
        type: 'error',
        text: 'Your browser does not support GPS geolocation. Please use a mobile phone or modern browser with location enabled.',
      });
      return;
    }

    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setGeoBusy(false);
        const coords = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyMeters: pos.coords.accuracy,
        };
        setDetectedCoords(coords);
        setSubmittingAttendance(true);
        try {
          const res = await apiRequest<{ message: string }>(
            `/api/student/events/${ev.id}/attendance`,
            {
              method: 'POST',
              body: JSON.stringify({
                ...coords,
                ...(sessionId ? { sessionId } : {}),
              }),
            },
          );
          setCheckInFeedback({ eventId: ev.id, type: 'success', text: res.message });
          await loadStudentData();
        } catch (err) {
          setCheckInFeedback({
            eventId: ev.id,
            type: 'error',
            text: err instanceof Error ? err.message : 'Attendance verification failed.',
          });
        } finally {
          setSubmittingAttendance(false);
        }
      },
      (err) => {
        setGeoBusy(false);
        if (err.code === err.PERMISSION_DENIED) {
          setCheckInFeedback({
            eventId: ev.id,
            type: 'error',
            text: 'Location permission was denied. Click the lock icon in your browser address bar, allow Location access, and try again.',
          });
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setCheckInFeedback({
            eventId: ev.id,
            type: 'error',
            text: 'Unable to determine your GPS position. Ensure device Location Services / GPS are turned on and retry.',
          });
        } else {
          setCheckInFeedback({
            eventId: ev.id,
            type: 'error',
            text: 'Location lookup timed out. Step near an open area or window and try again.',
          });
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };

  const handleSubmitExplanation = async (eventId: number) => {
    const content = (explanationText[eventId] || '').trim();
    if (content.length < 10) {
      setError('Please enter an explanation of at least 10 characters.');
      return;
    }
    setSubmittingResponseId(eventId);
    setError(null);
    setActionNotice(null);
    try {
      await apiRequest(`/api/student/events/${eventId}/absentee-response`, {
        method: 'POST',
        body: JSON.stringify({ responseContent: content }),
      });
      setActionNotice('Your absence explanation has been submitted for administrative review.');
      await loadStudentData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit explanation.');
    } finally {
      setSubmittingResponseId(null);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setError(null);
    setActionNotice(null);
    try {
      const res = await apiRequest<{ user: AuthUser }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          name: profileName,
          registerNumber: profileReg,
          department: profileDept,
          year: profileYear,
          section: profileSection,
        }),
      });
      onUserUpdated?.(res.user);
      setActionNotice('Student profile updated successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const eligibleEvents = data?.eligibleEvents ?? [];
  const discoverableEvents = data?.discoverableEvents ?? [];
  const myEmails = data?.myEmails ?? [];

  const activeOrUpcoming = eligibleEvents.filter(
    (e) => e.windowState === 'OPEN' || e.windowState === 'UPCOMING',
  );
  const pastEvents = eligibleEvents.filter((e) => e.windowState === 'CLOSED');

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            CampusPulse
          </span>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            {(
              [
                { id: 'my_events', label: 'My Events' },
                { id: 'discover', label: 'Open Events' },
                { id: 'history', label: 'Attendance History' },
                { id: 'inbox', label: myEmails.length > 0 ? `Notices (${myEmails.length})` : 'Notices' },
                { id: 'profile', label: 'Profile' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(STUDENT_TAB_PATHS[item.id])}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  tab === item.id
                    ? 'text-blue-700 border-blue-700'
                    : 'border-transparent hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign Out</span>
          </button>
        </div>

        {/* Mobile Tab Bar */}
        <div className="md:hidden border-t border-slate-100 px-3 py-1.5 flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'my_events', label: 'My Events' },
              { id: 'discover', label: 'Open Events' },
              { id: 'history', label: 'History' },
              { id: 'inbox', label: myEmails.length > 0 ? `Notices (${myEmails.length})` : 'Notices' },
              { id: 'profile', label: 'Profile' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(STUDENT_TAB_PATHS[item.id])}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                tab === item.id ? 'bg-blue-50 text-blue-800' : 'text-slate-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              Welcome, {user.name}
            </h1>
            <p className="text-xs text-slate-600 mt-0.5">
              {user.email}
              {user.registerNumber ? ` · ${user.registerNumber}` : ''}
              {user.department ? ` · ${user.department}` : ''}
            </p>
          </div>
          <div className="text-xs text-slate-500 font-mono tabular-nums">
            Eligible: {eligibleEvents.length} · Present:{' '}
            {eligibleEvents.filter((e) => e.attendanceStatus === 'PRESENT').length} · Absent:{' '}
            {eligibleEvents.filter((e) => e.attendanceStatus === 'ABSENT').length}
          </div>
        </div>

        {error && (
          <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {actionNotice && (
          <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{actionNotice}</span>
          </div>
        )}

        {/* TAB: MY EVENTS (Active & Upcoming Check-In) */}
        {tab === 'my_events' && (
          <div className="space-y-6">
            {loading ? (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                Loading your events...
              </div>
            ) : eligibleEvents.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
                <p className="text-sm font-medium text-slate-800">
                  You are not enrolled in any events yet.
                </p>
                <p className="text-xs text-slate-500">
                  Browse open events to self-register or wait for your department administrator to
                  upload the student list.
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/student/discover')}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
                >
                  Browse Open Events
                </button>
              </div>
            ) : (
              <>
                {activeOrUpcoming.length > 0 && (
                  <section className="space-y-4">
                    <h2 className="text-base font-semibold text-slate-900">
                      Active & Upcoming Eligible Events
                    </h2>
                    {activeOrUpcoming.map((ev) => {
                      const isPresent = ev.attendanceStatus === 'PRESENT';
                      const isOpen = ev.windowState === 'OPEN';
                      const isExpanded = activeEventId === ev.id;
                      const liveDist =
                        detectedCoords && isExpanded
                          ? calculateDistanceMeters(
                              { latitude: ev.latitude, longitude: ev.longitude },
                              {
                                latitude: detectedCoords.latitude,
                                longitude: detectedCoords.longitude,
                              },
                            )
                          : null;

                      return (
                        <article
                          id={`event-card-${ev.id}`}
                          key={ev.id}
                          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                            <div className="space-y-1">
                              <h3 className="text-lg font-bold text-slate-900">{ev.title}</h3>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                                <span>{ev.eventType}</span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">
                                  {ev.eventStartAt && ev.eventEndAt
                                    ? `${new Date(ev.eventStartAt).toLocaleString()} → ${new Date(ev.eventEndAt).toLocaleString()}`
                                    : `${ev.eventDate} · ${ev.startTime} – ${ev.endTime}`}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>{ev.locationName}</span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">
                                  Allowed Radius {ev.radiusMeters}m
                                </span>
                              </div>
                              <p className="text-sm text-slate-600 pt-1">{ev.description}</p>
                            </div>

                            <div className="flex flex-col items-start sm:items-end gap-2 shrink-0">
                              <span
                                className={`text-xs font-semibold ${
                                  isPresent
                                    ? 'text-emerald-700'
                                    : isOpen
                                      ? 'text-blue-700'
                                      : 'text-amber-700'
                                }`}
                              >
                                {isPresent
                                  ? `Attended (${ev.attendedSessionsCount}/${ev.totalSessionsCount} rounds)`
                                  : isOpen
                                    ? 'Attendance Window Open'
                                    : 'Upcoming Session'}
                              </span>

                              {ev.sessions?.find((s) => s.windowState === 'OPEN' && !s.attended) && (
                                <button
                                  type="button"
                                  disabled={geoBusy || submittingAttendance}
                                  onClick={() => {
                                    const openSess = ev.sessions.find(
                                      (s) => s.windowState === 'OPEN' && !s.attended,
                                    );
                                    requestLocationAndMarkAttendance(ev, openSess?.id);
                                  }}
                                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
                                >
                                  <Crosshair className="w-4 h-4" aria-hidden="true" />
                                  <span>
                                    {geoBusy && isExpanded
                                      ? 'Acquiring GPS...'
                                      : submittingAttendance && isExpanded
                                        ? 'Verifying Location...'
                                        : ev.sessions.length > 1
                                          ? `Mark: ${ev.sessions.find((s) => s.windowState === 'OPEN' && !s.attended)?.label}`
                                          : 'Mark Attendance'}
                                  </span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  if (isExpanded) {
                                    setActiveEventId(null);
                                    if (routeEventId !== null) {
                                      navigate('/student/events', { replace: true });
                                    }
                                  } else {
                                    setActiveEventId(ev.id);
                                    navigate(`/student/events/${ev.id}`);
                                  }
                                }}
                                className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
                              >
                                {isExpanded ? 'Hide Geofence Map' : 'View Permitted Area Map'}
                              </button>
                            </div>
                          </div>

                          {ev.sessions && ev.sessions.length > 1 && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-1">
                              {ev.sessions.map((sess) => (
                                <div
                                  key={sess.id}
                                  className={`border rounded-lg p-3 text-xs space-y-1.5 ${
                                    sess.attended
                                      ? 'border-emerald-200 bg-emerald-50/50'
                                      : sess.windowState === 'OPEN'
                                        ? 'border-blue-300 bg-blue-50/50'
                                        : 'border-slate-200 bg-slate-50/60'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold text-slate-900">{sess.label}</span>
                                    <span
                                      className={`font-semibold ${
                                        sess.attended
                                          ? 'text-emerald-700'
                                          : sess.windowState === 'OPEN'
                                            ? 'text-blue-700'
                                            : 'text-slate-500'
                                      }`}
                                    >
                                      {sess.attended
                                        ? 'Present'
                                        : sess.windowState === 'OPEN'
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
                                  {sess.windowState === 'OPEN' && !sess.attended && (
                                    <button
                                      type="button"
                                      disabled={geoBusy || submittingAttendance}
                                      onClick={() => requestLocationAndMarkAttendance(ev, sess.id)}
                                      className="w-full py-1.5 px-2.5 text-[11px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded"
                                    >
                                      Check In ({sess.label})
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}

                          {isPresent && ev.attendanceRecord && (
                            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                              <span>
                                Verified PRESENT at{' '}
                                <span className="font-mono tabular-nums">
                                  {new Date(ev.attendanceRecord.markedAt).toLocaleString()}
                                </span>
                              </span>
                              {ev.attendanceRecord.distanceMeters != null && (
                                <span className="font-mono tabular-nums">
                                  Recorded distance: {ev.attendanceRecord.distanceMeters.toFixed(1)}m
                                </span>
                              )}
                            </div>
                          )}

                          {renderCertificateCard(ev)}

                          {isExpanded && checkInFeedback && checkInFeedback.eventId === ev.id && (
                            <div
                              role="alert"
                              className={`text-xs rounded-lg px-4 py-3 border flex items-start gap-2 ${
                                checkInFeedback.type === 'success'
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                  : 'bg-red-50 border-red-200 text-red-700'
                              }`}
                            >
                              {checkInFeedback.type === 'success' ? (
                                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                              ) : (
                                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                              )}
                              <div>
                                <div>{checkInFeedback.text}</div>
                                {liveDist != null && (
                                  <div className="font-mono tabular-nums mt-1">
                                    Measured distance from center: {Math.round(liveDist)}m (permitted:{' '}
                                    {ev.radiusMeters}m)
                                  </div>
                                )}
                              </div>
                            </div>
                          )}

                          {isExpanded && (
                            <div className="space-y-3 pt-2 border-t border-slate-100">
                              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-600 space-y-1">
                                <div className="font-medium text-slate-800 flex items-center gap-1.5">
                                  <MapPin className="w-3.5 h-3.5 text-blue-700 shrink-0" aria-hidden="true" />
                                  <span>
                                    Permitted Area: within {ev.radiusMeters}m of {ev.locationName}
                                  </span>
                                </div>
                                <p>
                                  How to check in: Enable device GPS / High Accuracy Location, click{' '}
                                  <strong>Mark Attendance</strong>, and select <strong>Allow</strong> when
                                  your browser asks for location permission. Location checks verify
                                  approximate GPS proximity alongside server-side audit rules.
                                </p>
                              </div>
                              <GeofenceMapPicker
                                latitude={ev.latitude}
                                longitude={ev.longitude}
                                radiusMeters={ev.radiusMeters}
                                locationName={ev.locationName}
                                studentLocation={detectedCoords}
                                readOnly
                                heightClass="h-64"
                              />
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </section>
                )}

                {pastEvents.length > 0 && (
                  <section className="space-y-4">
                    <h2 className="text-base font-semibold text-slate-900">
                      Completed Events, Certificates &amp; Feedback
                    </h2>
                    {pastEvents.map((ev) => {
                      const isAbsent = ev.attendanceStatus === 'ABSENT';
                      const existingResp = ev.absenteeResponse;
                      return (
                        <article
                          id={`event-card-${ev.id}`}
                          key={ev.id}
                          className={`bg-white border rounded-xl p-5 space-y-3 ${
                            activeEventId === ev.id ? 'border-blue-400 ring-2 ring-blue-100' : 'border-slate-200'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <h3 className="text-base font-semibold text-slate-900">{ev.title}</h3>
                              <div className="text-xs text-slate-500 mt-0.5">
                                {ev.eventType} · {ev.eventDate} · {ev.locationName}
                              </div>
                            </div>
                            <span
                              className={`text-xs font-semibold ${
                                isAbsent ? 'text-red-700' : 'text-emerald-700'
                              }`}
                            >
                              {ev.attendanceStatus}
                            </span>
                          </div>

                          {renderCertificateCard(ev)}

                          {ev.feedbackEnabled && ev.eventLifecycleState === 'COMPLETED' && (
                            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                                  <Star className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
                                  <span>Event Feedback</span>
                                </span>
                                {ev.submittedFeedback && (
                                  <span className="font-semibold text-emerald-700">
                                    Submitted ★ {ev.submittedFeedback.overallRating} / 5
                                  </span>
                                )}
                              </div>

                              {ev.submittedFeedback ? (
                                <div className="text-slate-700 space-y-1">
                                  {ev.submittedFeedback.comments && (
                                    <p>{ev.submittedFeedback.comments}</p>
                                  )}
                                  <div className="text-[11px] font-mono text-slate-500">
                                    Submitted {new Date(ev.submittedFeedback.submittedAt).toLocaleString()}
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-2.5">
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-slate-600 mr-1">Overall Rating:</span>
                                    {[1, 2, 3, 4, 5].map((num) => {
                                      const selected = (feedbackRatings[ev.id] || 5) >= num;
                                      return (
                                        <button
                                          key={num}
                                          type="button"
                                          onClick={() =>
                                            setFeedbackRatings((prev) => ({ ...prev, [ev.id]: num }))
                                          }
                                          className={`px-2 py-1 rounded border text-xs font-semibold ${
                                            selected
                                              ? 'bg-amber-50 border-amber-300 text-amber-700'
                                              : 'bg-white border-slate-200 text-slate-500'
                                          }`}
                                        >
                                          ★ {num}
                                        </button>
                                      );
                                    })}
                                  </div>
                                  {(ev.feedbackQuestions || []).map((fq) => (
                                    <div key={fq.id}>
                                      <label className="block text-slate-700 mb-1">
                                        {fq.label}
                                        {fq.required && <span className="text-red-600 ml-0.5">*</span>}
                                      </label>
                                      <input
                                        type="text"
                                        value={feedbackAnswers[ev.id]?.[fq.id] || ''}
                                        onChange={(e) =>
                                          setFeedbackAnswers((prev) => ({
                                            ...prev,
                                            [ev.id]: {
                                              ...(prev[ev.id] || {}),
                                              [fq.id]: e.target.value,
                                            },
                                          }))
                                        }
                                        className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-md"
                                      />
                                    </div>
                                  ))}
                                  <textarea
                                    rows={2}
                                    placeholder="Share your feedback about this event or hackathon..."
                                    value={feedbackComments[ev.id] || ''}
                                    onChange={(e) =>
                                      setFeedbackComments((prev) => ({
                                        ...prev,
                                        [ev.id]: e.target.value,
                                      }))
                                    }
                                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg"
                                  />
                                  <button
                                    type="button"
                                    disabled={submittingFeedbackId === ev.id}
                                    onClick={() => void handleSubmitFeedback(ev)}
                                    className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50"
                                  >
                                    {submittingFeedbackId === ev.id
                                      ? 'Submitting...'
                                      : 'Submit Feedback'}
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {isAbsent && (
                            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="font-semibold text-slate-800">
                                  Absence Clarification
                                  {existingResp ? ` · Ref ${existingResp.referenceCode}` : ''}
                                </span>
                                {existingResp && (
                                  <span className="font-medium text-blue-700">
                                    Status: {existingResp.status.replace(/_/g, ' ')}
                                  </span>
                                )}
                              </div>

                              {existingResp?.responseContent ? (
                                <div className="space-y-2 text-xs text-slate-700">
                                  <p className="bg-white border border-slate-200 rounded-md p-3">
                                    {existingResp.responseContent}
                                  </p>
                                  {existingResp.adminRemarks && (
                                    <p className="text-slate-600">
                                      <strong>Admin Remarks:</strong> {existingResp.adminRemarks}
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <div className="space-y-2">
                                  <label
                                    htmlFor={`explain-${ev.id}`}
                                    className="block text-xs text-slate-600"
                                  >
                                    Submit your explanation for missing this session (admin review
                                    only; does not automatically alter attendance):
                                  </label>
                                  <textarea
                                    id={`explain-${ev.id}`}
                                    rows={3}
                                    value={explanationText[ev.id] || ''}
                                    onChange={(e) =>
                                      setExplanationText((prev) => ({
                                        ...prev,
                                        [ev.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="Explain the reason for your absence..."
                                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                                  />
                                  <button
                                    type="button"
                                    disabled={submittingResponseId === ev.id}
                                    onClick={() => void handleSubmitExplanation(ev.id)}
                                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
                                  >
                                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>
                                      {submittingResponseId === ev.id
                                        ? 'Submitting...'
                                        : 'Submit Explanation'}
                                    </span>
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </section>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB: OPEN REGISTRATION */}
        {tab === 'discover' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Available Events for Self-Registration ({discoverableEvents.length})
              </h2>
              <p className="text-xs text-slate-500">
                Register using your verified college account to become eligible for attendance.
              </p>
            </div>

            {discoverableEvents.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                No additional open-registration events are currently available.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {discoverableEvents.map((ev) => (
                  <article
                    key={ev.id}
                    className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-1.5">
                      <div className="text-xs text-slate-500">
                        {ev.eventType} ·{' '}
                        {ev.eventStartAt && ev.eventEndAt
                          ? `${new Date(ev.eventStartAt).toLocaleString()} → ${new Date(ev.eventEndAt).toLocaleString()}`
                          : `${ev.eventDate} · ${ev.startTime} – ${ev.endTime}`}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-slate-900">{ev.title}</h3>
                        {ev.paymentRequired && (
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200">
                            {ev.paymentAmount ? `Fee: ${ev.paymentAmount}` : 'Paid Registration'}
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-slate-600">{ev.description}</p>
                      <div className="text-xs text-slate-500 pt-1">
                        Venue: {ev.locationName} (Radius {ev.radiusMeters}m)
                      </div>
                      {ev.registrationOpenAt && (
                        <div className="text-xs text-slate-500 flex items-center gap-1 font-mono tabular-nums">
                          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            Registration Opens: {new Date(ev.registrationOpenAt).toLocaleString()}
                          </span>
                        </div>
                      )}
                      {ev.registrationDeadline && (
                        <div className="text-xs text-slate-500 flex items-center gap-1 font-mono tabular-nums">
                          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            Registration Closes: {new Date(ev.registrationDeadline).toLocaleString()}
                          </span>
                        </div>
                      )}
                      {ev.customQuestions.length > 0 && (
                        <div className="text-[11px] text-slate-600">
                          Requires {ev.customQuestions.length} extra participant detail(s).
                        </div>
                      )}
                      {ev.myRegistration && (
                        <div
                          className={`text-xs rounded-lg p-2.5 border mt-2 ${
                            ev.myRegistration.paymentStatus === 'REJECTED'
                              ? 'bg-red-50 border-red-200 text-red-800'
                              : 'bg-amber-50 border-amber-200 text-amber-900'
                          }`}
                        >
                          {ev.myRegistration.paymentStatus === 'PENDING_VERIFICATION'
                            ? `Payment verification pending (Tx/UTR: ${ev.myRegistration.paymentTransactionId}). Enrollment activates once verified.`
                            : ev.myRegistration.paymentStatus === 'REJECTED'
                              ? `Payment rejected: ${ev.myRegistration.adminRemarks || 'Please resubmit valid transaction ID.'}`
                              : 'Payment link opened — enter your Transaction ID to complete registration.'}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={!ev.registrationOpen || registeringId === ev.id}
                      onClick={() => void handleOpenRegistration(ev)}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors disabled:opacity-50"
                    >
                      <CalendarPlus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {ev.registrationNotOpenYet
                          ? 'Registration Not Open Yet'
                          : ev.deadlinePassed
                            ? 'Registration Closed'
                            : registeringId === ev.id
                              ? 'Registering...'
                              : ev.myRegistration?.paymentStatus === 'PENDING_VERIFICATION'
                                ? 'Update Payment / Registration Details'
                                : ev.paymentRequired
                                  ? 'Pay & Register'
                                  : ev.customQuestions.length > 0
                                    ? 'Fill Details & Register'
                                    : 'Register for Event'}
                      </span>
                    </button>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB: ATTENDANCE HISTORY */}
        {tab === 'history' && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">My Attendance History</h2>
            </div>
            {eligibleEvents.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">No attendance history yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="py-3 px-4 font-medium">Event</th>
                      <th className="py-3 px-4 font-medium">Date</th>
                      <th className="py-3 px-4 font-medium">Venue</th>
                      <th className="py-3 px-4 font-medium">Status</th>
                      <th className="py-3 px-4 font-medium">Marked At</th>
                      <th className="py-3 px-4 font-medium text-right">Distance</th>
                      <th className="py-3 px-4 font-medium text-right">Certificate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {eligibleEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2.5 px-4 font-medium text-slate-900">{ev.title}</td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums">
                          {ev.eventDate}
                        </td>
                        <td className="py-2.5 px-4 text-xs text-slate-600">{ev.locationName}</td>
                        <td className="py-2.5 px-4 text-xs font-semibold">
                          <span
                            className={
                              ev.attendanceStatus === 'PRESENT'
                                ? 'text-emerald-700'
                                : ev.attendanceStatus === 'ABSENT'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                            }
                          >
                            {ev.attendanceStatus}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-600 tabular-nums">
                          {ev.attendanceRecord
                            ? new Date(ev.attendanceRecord.markedAt).toLocaleString()
                            : '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-700 tabular-nums text-right">
                          {ev.attendanceRecord?.distanceMeters != null
                            ? `${ev.attendanceRecord.distanceMeters.toFixed(1)}m`
                            : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-xs text-right whitespace-nowrap">
                          {ev.certificateIssued ? (
                            <button
                              type="button"
                              disabled={downloadingCertId === ev.id}
                              onClick={() => void handleDownloadCertificate(ev)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded disabled:opacity-50"
                            >
                              <Download className="w-3 h-3" aria-hidden="true" />
                              <span>{downloadingCertId === ev.id ? 'Downloading...' : 'PDF'}</span>
                            </button>
                          ) : ev.attendanceStatus === 'PRESENT' ? (
                            <span className="text-slate-500">Pending issue</span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB: STUDENT NOTICES / EMAILS */}
        {tab === 'inbox' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Event Reminders & Attendance Notices ({myEmails.length})
              </h2>
              <p className="text-xs text-slate-500">
                Personalized messages sent to {user.email}.
              </p>
            </div>
            {myEmails.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                No notices or reminder emails received yet.
              </div>
            ) : (
              <div className="space-y-3">
                {myEmails.map((msg) => {
                  const matchedEvent = eligibleEvents.find((e) => e.id === msg.eventId);
                  const isCertMail = msg.emailType === 'CERTIFICATE';
                  return (
                    <article
                      key={msg.id}
                      className={`bg-white border rounded-xl p-5 space-y-3 ${
                        isCertMail ? 'border-emerald-200 ring-1 ring-emerald-100' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                          {isCertMail ? (
                            <Award className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                          ) : (
                            <Mail className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
                          )}
                          <span>{msg.subject}</span>
                        </div>
                        <span className="text-xs font-mono tabular-nums text-slate-500">
                          {new Date(msg.sentAt || msg.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <pre className="whitespace-pre-wrap font-sans text-sm text-slate-700 leading-relaxed pt-1">
                        {msg.body}
                      </pre>
                      {isCertMail && msg.eventId && (
                        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                          <div className="text-xs text-emerald-900 space-y-0.5">
                            <div className="font-semibold">
                              Attached PDF Certificate
                              {matchedEvent?.certificateIssued
                                ? ` · ${matchedEvent.certificateIssued.certificateNumber}`
                                : ''}
                            </div>
                            <div className="text-emerald-700">
                              Click below to download your personalized certificate PDF directly from this notice.
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => navigate(`/student/events/${msg.eventId}`)}
                              className="px-3 py-1.5 text-xs font-medium text-emerald-900 bg-white border border-emerald-300 hover:bg-emerald-100 rounded-lg"
                            >
                              View Event
                            </button>
                            <button
                              type="button"
                              disabled={downloadingCertId === msg.eventId}
                              onClick={() =>
                                void handleDownloadCertificateByEvent(
                                  msg.eventId!,
                                  matchedEvent?.title || msg.subject,
                                )
                              }
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-50"
                            >
                              <Download className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>
                                {downloadingCertId === msg.eventId
                                  ? 'Downloading...'
                                  : 'Download Certificate (PDF)'}
                              </span>
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB: STUDENT PROFILE */}
        {tab === 'profile' && (
          <form
            onSubmit={handleSaveProfile}
            className="bg-white border border-slate-200 rounded-xl p-6 max-w-2xl space-y-4"
          >
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <User className="w-4 h-4 text-blue-700" aria-hidden="true" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">My Student Profile</h2>
                <p className="text-xs text-slate-500">
                  Keep your academic details current so self-registrations and attendance reports
                  include your register number and department.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="prof-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Full Name
                </label>
                <input
                  id="prof-name"
                  type="text"
                  required
                  minLength={2}
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="prof-email" className="block text-xs font-medium text-slate-700 mb-1">
                  Verified College Email
                </label>
                <input
                  id="prof-email"
                  type="email"
                  disabled
                  value={user.email}
                  className="w-full px-3 py-2 text-sm bg-slate-50 text-slate-500 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="prof-reg" className="block text-xs font-medium text-slate-700 mb-1">
                  Register Number
                </label>
                <input
                  id="prof-reg"
                  type="text"
                  value={profileReg}
                  onChange={(e) => setProfileReg(e.target.value)}
                  placeholder="e.g., CS22B1012"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="prof-dept" className="block text-xs font-medium text-slate-700 mb-1">
                  Department
                </label>
                <input
                  id="prof-dept"
                  type="text"
                  value={profileDept}
                  onChange={(e) => setProfileDept(e.target.value)}
                  placeholder="e.g., Computer Science"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="prof-year" className="block text-xs font-medium text-slate-700 mb-1">
                  Year
                </label>
                <input
                  id="prof-year"
                  type="text"
                  value={profileYear}
                  onChange={(e) => setProfileYear(e.target.value)}
                  placeholder="e.g., 3rd Year"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="prof-sec" className="block text-xs font-medium text-slate-700 mb-1">
                  Section
                </label>
                <input
                  id="prof-sec"
                  type="text"
                  value={profileSection}
                  onChange={(e) => setProfileSection(e.target.value)}
                  placeholder="e.g., A"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={savingProfile}
                className="px-5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-60"
              >
                {savingProfile ? 'Saving Profile...' : 'Save Profile'}
              </button>
            </div>
          </form>
        )}
      </main>

      {registrationModalEvent && (
        <EventRegistrationModal
          event={registrationModalEvent}
          onClose={() => setRegistrationModalEvent(null)}
          onCompleted={(msg, enrolledImmediately) => {
            setRegistrationModalEvent(null);
            setActionNotice(msg);
            void loadStudentData().then(() => {
              if (enrolledImmediately) navigate('/student/events');
            });
          }}
        />
      )}
    </div>
  );
}
