import React, { useState } from 'react';
import { CalendarClock, CreditCard, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type {
  CustomFieldType,
  CustomRegistrationField,
  EventSummaryItem,
  FeedbackQuestionField,
} from '../../types/index.ts';
import { GeofenceMapPicker } from '../maps/GeofenceMapPicker.tsx';

interface EventWizardModalProps {
  initialEvent?: EventSummaryItem | null;
  onClose: () => void;
  onSaved: (eventId?: number) => void;
}

interface DateTimeParts {
  date: string; // YYYY-MM-DD or ''
  time: string; // HH:mm or ''
}

function splitIsoToDateTimeParts(iso?: string | null, fallbackOffsetHours = 0): DateTimeParts {
  const date = iso ? new Date(iso) : new Date(Date.now() + fallbackOffsetHours * 3600 * 1000);
  if (Number.isNaN(date.getTime())) {
    return { date: '', time: '' };
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

function splitOptionalIso(iso?: string | null): DateTimeParts {
  if (!iso) return { date: '', time: '' };
  return splitIsoToDateTimeParts(iso, 0);
}

function combineDateTimeParts(parts: DateTimeParts): Date | null {
  if (!parts.date) return null;
  const resolvedTime = parts.time || '00:00';
  const dt = new Date(`${parts.date}T${resolvedTime}`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function addHoursToParts(parts: DateTimeParts, hours: number): DateTimeParts {
  const base = combineDateTimeParts(parts) ?? new Date();
  return splitIsoToDateTimeParts(new Date(base.getTime() + hours * 3600 * 1000).toISOString());
}

function formatReadableParts(parts: DateTimeParts): string {
  const dt = combineDateTimeParts(parts);
  if (!dt) return 'Not set (optional)';
  return dt.toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function DateTimeFieldCard({
  idPrefix,
  label,
  required = false,
  value,
  onChange,
  helperText,
}: {
  idPrefix: string;
  label: string;
  required?: boolean;
  value: DateTimeParts;
  onChange: (next: DateTimeParts) => void;
  helperText?: string;
}) {
  return (
    <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/60 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`${idPrefix}-date`} className="text-xs font-semibold text-slate-800">
          {label}
        </label>
        {!required && (value.date || value.time) && (
          <button
            type="button"
            onClick={() => onChange({ date: '', time: '' })}
            className="text-[11px] font-medium text-slate-500 hover:text-slate-800 underline"
          >
            Clear
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <input
          id={`${idPrefix}-date`}
          type="date"
          required={required}
          value={value.date}
          onChange={(e) =>
            onChange({
              date: e.target.value,
              time: value.time || '09:00',
            })
          }
          className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
        />
        <input
          id={`${idPrefix}-time`}
          aria-label={`${label} time`}
          type="time"
          required={required && Boolean(value.date)}
          value={value.time}
          onChange={(e) =>
            onChange({
              date: value.date,
              time: e.target.value,
            })
          }
          className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
        />
      </div>
      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
        {helperText || formatReadableParts(value)}
      </div>
    </div>
  );
}

export function EventWizardModal({ initialEvent, onClose, onSaved }: EventWizardModalProps) {
  const isEditing = Boolean(initialEvent);

  const [title, setTitle] = useState(initialEvent?.title || '');
  const [description, setDescription] = useState(initialEvent?.description || '');
  const [eventType, setEventType] = useState(initialEvent?.eventType || 'Workshop');

  const [eventStartParts, setEventStartParts] = useState<DateTimeParts>(() =>
    splitIsoToDateTimeParts(initialEvent?.eventStartAt || initialEvent?.attendanceOpenAt, 0),
  );
  const [eventEndParts, setEventEndParts] = useState<DateTimeParts>(() =>
    splitIsoToDateTimeParts(initialEvent?.eventEndAt || initialEvent?.attendanceCloseAt, 3),
  );

  const [initialSessionLabel, setInitialSessionLabel] = useState('Session 1');
  const [attendanceOpenParts, setAttendanceOpenParts] = useState<DateTimeParts>(() =>
    splitIsoToDateTimeParts(initialEvent?.attendanceOpenAt, 0),
  );
  const [attendanceCloseParts, setAttendanceCloseParts] = useState<DateTimeParts>(() =>
    splitIsoToDateTimeParts(initialEvent?.attendanceCloseAt, 2),
  );

  const [locationName, setLocationName] = useState(
    initialEvent?.locationName || 'Engineering Block — Computer Lab 302',
  );
  const [locationNameDirty, setLocationNameDirty] = useState(Boolean(initialEvent?.locationName));
  const [latitude, setLatitude] = useState(initialEvent?.latitude ?? 13.0108);
  const [longitude, setLongitude] = useState(initialEvent?.longitude ?? 80.2354);
  const [radiusMeters, setRadiusMeters] = useState(initialEvent?.radiusMeters ?? 50);

  const [registrationMode, setRegistrationMode] = useState<'upload' | 'open' | 'both'>(
    initialEvent?.registrationMode || 'both',
  );
  const [regOpenParts, setRegOpenParts] = useState<DateTimeParts>(() =>
    splitOptionalIso(initialEvent?.registrationOpenAt),
  );
  const [regCloseParts, setRegCloseParts] = useState<DateTimeParts>(() =>
    splitOptionalIso(initialEvent?.registrationDeadline),
  );

  const [customQuestions, setCustomQuestions] = useState<CustomRegistrationField[]>(
    () => initialEvent?.customQuestions || [],
  );

  const [paymentRequired, setPaymentRequired] = useState(
    Boolean(initialEvent?.paymentRequired),
  );
  const [paymentAmount, setPaymentAmount] = useState(initialEvent?.paymentAmount || '');
  const [paymentLinkUrl, setPaymentLinkUrl] = useState(initialEvent?.paymentLinkUrl || '');
  const [paymentWebhookSecret, setPaymentWebhookSecret] = useState('');

  const [feedbackEnabled, setFeedbackEnabled] = useState(
    initialEvent?.feedbackEnabled !== false,
  );
  const [feedbackQuestions, setFeedbackQuestions] = useState<FeedbackQuestionField[]>(
    () => initialEvent?.feedbackQuestions || [],
  );

  const [reminderEnabled, setReminderEnabled] = useState(initialEvent?.reminderEnabled ?? true);
  const [reminderScheduleType, setReminderScheduleType] = useState<'1_day' | '1_hour' | 'custom'>(
    initialEvent?.reminderScheduleType || '1_hour',
  );
  const [reminderSendParts, setReminderSendParts] = useState<DateTimeParts>(() =>
    splitOptionalIso(initialEvent?.reminderSendAt),
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyEventPreset = (hoursDuration: number, nextType?: string) => {
    if (nextType) setEventType(nextType);
    const nextEnd = addHoursToParts(eventStartParts, hoursDuration);
    const nextAttClose = addHoursToParts(eventStartParts, Math.min(2, hoursDuration));
    setEventEndParts(nextEnd);
    setAttendanceOpenParts(eventStartParts);
    setAttendanceCloseParts(nextAttClose);
    if (hoursDuration >= 24) {
      setInitialSessionLabel('Day 1 Check-In');
    }
  };

  const applyRegistrationPreset = (preset: 'now_to_start' | 'day_before_to_start' | 'now_to_end') => {
    const nowParts = splitIsoToDateTimeParts(null, 0);
    if (preset === 'now_to_start') {
      setRegOpenParts(nowParts);
      setRegCloseParts(eventStartParts);
    } else if (preset === 'day_before_to_start') {
      setRegOpenParts(addHoursToParts(eventStartParts, -24));
      setRegCloseParts(eventStartParts);
    } else {
      setRegOpenParts(nowParts);
      setRegCloseParts(eventEndParts);
    }
  };

  const addHackathonQuestionPreset = () => {
    const presets: CustomRegistrationField[] = [
      { id: 'team_name', label: 'Team Name', type: 'text', required: true, placeholder: 'CodeCrafters' },
      { id: 'track', label: 'Hackathon Track', type: 'select', required: true, options: ['AI & ML', 'FinTech', 'HealthTech', 'Open Innovation'] },
      { id: 'github_url', label: 'GitHub / Portfolio Link', type: 'url', required: false, placeholder: 'https://github.com/...' },
      { id: 'tshirt_size', label: 'T-Shirt Size', type: 'select', required: false, options: ['S', 'M', 'L', 'XL'] },
    ];
    const existingIds = new Set(customQuestions.map((q) => q.id));
    setCustomQuestions([
      ...customQuestions,
      ...presets.filter((p) => !existingIds.has(p.id)),
    ]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const startDt = combineDateTimeParts(eventStartParts);
    const endDt = combineDateTimeParts(eventEndParts);
    if (!startDt || !endDt) {
      setError('Please enter valid opening and closing dates and times for the event.');
      return;
    }
    if (endDt.getTime() <= startDt.getTime()) {
      setError('Event closing date & time must be after opening date & time.');
      return;
    }

    const attOpenDt = combineDateTimeParts(attendanceOpenParts);
    const attCloseDt = combineDateTimeParts(attendanceCloseParts);
    if (!attOpenDt || !attCloseDt) {
      setError('Please enter valid opening and closing times for attendance.');
      return;
    }
    if (attCloseDt.getTime() <= attOpenDt.getTime()) {
      setError('Attendance closing time must be after attendance opening time.');
      return;
    }

    const regOpenDt = regOpenParts.date ? combineDateTimeParts(regOpenParts) : null;
    const regCloseDt = regCloseParts.date ? combineDateTimeParts(regCloseParts) : null;
    if (regOpenDt && regCloseDt && regCloseDt.getTime() <= regOpenDt.getTime()) {
      setError('Registration closing date & time must be after registration opening date & time.');
      return;
    }

    const reminderDt = reminderSendParts.date ? combineDateTimeParts(reminderSendParts) : null;
    if (reminderEnabled && reminderScheduleType === 'custom' && !reminderDt) {
      setError('Please select a valid custom date and time for the reminder email.');
      return;
    }

    if (paymentRequired && !paymentLinkUrl.trim()) {
      setError('Please enter a valid payment link URL when paid registration is enabled.');
      return;
    }

    setSaving(true);

    try {
      const payload = {
        title,
        description,
        eventType,
        eventDate: eventStartParts.date,
        startTime: eventStartParts.time || '09:00',
        endTime: eventEndParts.time || '18:00',
        eventStartAt: startDt.toISOString(),
        eventEndAt: endDt.toISOString(),
        initialSessionLabel,
        attendanceOpenAt: attOpenDt.toISOString(),
        attendanceCloseAt: attCloseDt.toISOString(),
        locationName,
        latitude,
        longitude,
        radiusMeters,
        registrationMode,
        registrationOpenAt: regOpenDt ? regOpenDt.toISOString() : null,
        registrationDeadline: regCloseDt ? regCloseDt.toISOString() : null,
        customQuestions: customQuestions.filter((q) => q.label.trim().length > 0),
        paymentRequired,
        paymentAmount: paymentRequired ? paymentAmount.trim() || null : null,
        paymentLinkUrl: paymentRequired ? paymentLinkUrl.trim() : null,
        ...(paymentWebhookSecret.trim()
          ? { paymentWebhookSecret: paymentWebhookSecret.trim() }
          : {}),
        feedbackEnabled,
        feedbackQuestions: feedbackQuestions.filter((q) => q.label.trim().length > 0),
        reminderEnabled,
        reminderScheduleType,
        reminderSendAt:
          reminderEnabled && reminderScheduleType === 'custom' && reminderDt
            ? reminderDt.toISOString()
            : null,
      };

      if (isEditing && initialEvent) {
        await apiRequest(`/api/admin/events/${initialEvent.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onSaved(initialEvent.id);
      } else {
        const created = await apiRequest<{ event: { id: number } }>('/api/admin/events', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onSaved(created.event.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save event.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="event-wizard-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 id="event-wizard-title" className="text-lg font-bold text-slate-900">
              {isEditing ? 'Edit Academic / Hackathon Event' : 'Create Event or Hackathon'}
            </h2>
            <p className="text-xs text-slate-500">
              Configure multi-day event schedule, registration window, extra questions, payment
              link, attendance window, and feedback.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close event dialog"
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {error && (
            <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
              {error}
            </div>
          )}

          {/* Section 1: Event Information & Multi-Day Date/Time */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <CalendarClock className="w-4 h-4 text-blue-700" aria-hidden="true" />
                <span>1. Event Details &amp; Opening / Closing Schedule</span>
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => applyEventPreset(3)}
                  className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded"
                >
                  Same-Day (3 hrs)
                </button>
                <button
                  type="button"
                  onClick={() => applyEventPreset(36, 'Hackathon')}
                  className="px-2.5 py-1 text-[11px] font-medium text-blue-800 bg-blue-50 hover:bg-blue-100 rounded border border-blue-200"
                >
                  2-Day Hackathon Preset
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <label htmlFor="ev-title" className="block text-xs font-medium text-slate-700 mb-1">
                  Event / Hackathon Name
                </label>
                <input
                  id="ev-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., CampusHack 2026 — 36-Hour Innovation Sprint"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="ev-type" className="block text-xs font-medium text-slate-700 mb-1">
                  Event Type
                </label>
                <select
                  id="ev-type"
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  <option value="Hackathon">Hackathon</option>
                  <option value="Workshop">Workshop</option>
                  <option value="Lab">Lab</option>
                  <option value="Seminar">Seminar</option>
                  <option value="Technical Event">Technical Event</option>
                  <option value="Academic Lecture">Academic Lecture</option>
                  <option value="Other">Other</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="ev-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Event Description
              </label>
              <textarea
                id="ev-desc"
                required
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe tracks, schedule, prizes, or required materials..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <DateTimeFieldCard
                idPrefix="ev-start"
                label="Event Opens (Date & Time)"
                required
                value={eventStartParts}
                onChange={setEventStartParts}
              />
              <DateTimeFieldCard
                idPrefix="ev-end"
                label="Event Closes (Date & Time — supports multi-day)"
                required
                value={eventEndParts}
                onChange={setEventEndParts}
              />
            </div>
          </div>

          {/* Section 2: Location & Geofence */}
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2">
              2. Permitted Location &amp; Geofence Boundary
            </h3>
            <div>
              <label htmlFor="ev-loc-name" className="block text-xs font-medium text-slate-700 mb-1">
                Location / Venue Name
              </label>
              <input
                id="ev-loc-name"
                type="text"
                required
                value={locationName}
                onChange={(e) => {
                  setLocationName(e.target.value);
                  setLocationNameDirty(true);
                }}
                placeholder="e.g., Main Auditorium / Innovation Hall"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <GeofenceMapPicker
              latitude={latitude}
              longitude={longitude}
              radiusMeters={radiusMeters}
              locationName={locationName}
              onLocationChange={({ latitude: lat, longitude: lng, locationName: foundName }) => {
                setLatitude(lat);
                setLongitude(lng);
                if (foundName && (!locationNameDirty || !locationName.trim())) {
                  setLocationName(foundName);
                }
              }}
              onRadiusChange={setRadiusMeters}
            />
          </div>

          {/* Section 3: Registration Period, Custom Questions & Payment Gate */}
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2">
              3. Registration Window, Hackathon Details &amp; Payment Link
            </h3>

            <div>
              <label htmlFor="ev-reg-mode" className="block text-xs font-medium text-slate-700 mb-1">
                Eligible Student Method
              </label>
              <select
                id="ev-reg-mode"
                value={registrationMode}
                onChange={(e) => setRegistrationMode(e.target.value as 'upload' | 'open' | 'both')}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="upload">Admin List Upload Only (Excel / CSV / Google Sheets)</option>
                <option value="open">Open Student Self-Registration Only</option>
                <option value="both">Both Admin Upload &amp; Open Self-Registration</option>
              </select>
            </div>

            {registrationMode !== 'upload' && (
              <div className="space-y-3 border border-slate-200 rounded-lg p-4 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    Registration Period (Open Date to Deadline)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => applyRegistrationPreset('now_to_start')}
                      className="px-2 py-1 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded"
                    >
                      Open Now → Event Start
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRegistrationPreset('day_before_to_start')}
                      className="px-2 py-1 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded"
                    >
                      1 Day Before → Event Start
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRegistrationPreset('now_to_end')}
                      className="px-2 py-1 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded"
                    >
                      Open Now → Event End
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <DateTimeFieldCard
                    idPrefix="reg-open"
                    label="Registration Opens (optional)"
                    value={regOpenParts}
                    onChange={setRegOpenParts}
                  />
                  <DateTimeFieldCard
                    idPrefix="reg-close"
                    label="Registration Closes / Deadline (optional)"
                    value={regCloseParts}
                    onChange={setRegCloseParts}
                  />
                </div>
              </div>
            )}

            {/* Extra Hackathon / Event Details Builder */}
            <div className="border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-semibold text-slate-900">
                    Extra Registration Details Asked to Students ({customQuestions.length})
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    Collect hackathon fields like Team Name, Track, GitHub Repo, or T-Shirt size during
                    self-registration.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={addHackathonQuestionPreset}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-800 bg-blue-50 hover:bg-blue-100 rounded-md border border-blue-200"
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>+ Hackathon Preset</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setCustomQuestions((prev) => [
                        ...prev,
                        {
                          id: `custom_${Date.now()}_${prev.length + 1}`,
                          label: '',
                          type: 'text',
                          required: true,
                          placeholder: '',
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Add Question</span>
                  </button>
                </div>
              </div>

              {customQuestions.length > 0 && (
                <div className="space-y-2">
                  {customQuestions.map((q, idx) => (
                    <div
                      key={q.id}
                      className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center bg-slate-50 border border-slate-200 rounded-lg p-2.5"
                    >
                      <input
                        type="text"
                        aria-label={`Question ${idx + 1} label`}
                        placeholder="Field label (e.g., Team Name)"
                        value={q.label}
                        onChange={(e) => {
                          const next = [...customQuestions];
                          next[idx] = { ...q, label: e.target.value };
                          setCustomQuestions(next);
                        }}
                        className="md:col-span-4 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded"
                      />
                      <select
                        aria-label={`Question ${idx + 1} type`}
                        value={q.type}
                        onChange={(e) => {
                          const next = [...customQuestions];
                          next[idx] = { ...q, type: e.target.value as CustomFieldType };
                          setCustomQuestions(next);
                        }}
                        className="md:col-span-2 px-2 py-1.5 text-xs bg-white border border-slate-300 rounded"
                      >
                        <option value="text">Short Text</option>
                        <option value="textarea">Long Text</option>
                        <option value="url">URL</option>
                        <option value="number">Number</option>
                        <option value="select">Dropdown</option>
                      </select>
                      {q.type === 'select' ? (
                        <input
                          type="text"
                          aria-label={`Question ${idx + 1} dropdown options`}
                          placeholder="Options comma-separated (AI, Web, IoT)"
                          value={(q.options || []).join(', ')}
                          onChange={(e) => {
                            const next = [...customQuestions];
                            next[idx] = {
                              ...q,
                              options: e.target.value
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean),
                            };
                            setCustomQuestions(next);
                          }}
                          className="md:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded"
                        />
                      ) : (
                        <input
                          type="text"
                          aria-label={`Question ${idx + 1} placeholder`}
                          placeholder="Optional hint..."
                          value={q.placeholder || ''}
                          onChange={(e) => {
                            const next = [...customQuestions];
                            next[idx] = { ...q, placeholder: e.target.value };
                            setCustomQuestions(next);
                          }}
                          className="md:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded"
                        />
                      )}
                      <label className="md:col-span-2 flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={q.required}
                          onChange={(e) => {
                            const next = [...customQuestions];
                            next[idx] = { ...q, required: e.target.checked };
                            setCustomQuestions(next);
                          }}
                          className="rounded accent-blue-700"
                        />
                        <span>Required</span>
                      </label>
                      <button
                        type="button"
                        aria-label={`Remove question ${idx + 1}`}
                        onClick={() =>
                          setCustomQuestions(customQuestions.filter((_, i) => i !== idx))
                        }
                        className="md:col-span-1 justify-self-end p-1.5 text-slate-400 hover:text-red-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Payment Link Gate */}
            <div className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50/50">
              <label className="flex items-center gap-2.5 text-sm font-medium text-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={paymentRequired}
                  onChange={(e) => setPaymentRequired(e.target.checked)}
                  className="w-4 h-4 rounded accent-blue-700"
                />
                <CreditCard className="w-4 h-4 text-blue-700" aria-hidden="true" />
                <span>Require registration payment link verification before confirming entry</span>
              </label>

              {paymentRequired && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pl-6">
                  <div>
                    <label htmlFor="ev-pay-amt" className="block text-xs font-medium text-slate-700 mb-1">
                      Registration Fee (display)
                    </label>
                    <input
                      id="ev-pay-amt"
                      type="text"
                      value={paymentAmount}
                      onChange={(e) => setPaymentAmount(e.target.value)}
                      placeholder="e.g., INR 250 / Team"
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor="ev-pay-url" className="block text-xs font-medium text-slate-700 mb-1">
                      Payment Link URL (https:// or upi://)
                    </label>
                    <input
                      id="ev-pay-url"
                      type="url"
                      required={paymentRequired}
                      value={paymentLinkUrl}
                      onChange={(e) => setPaymentLinkUrl(e.target.value)}
                      placeholder="https://rzp.io/l/campushack-2026"
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label htmlFor="ev-pay-sec" className="block text-xs font-medium text-slate-600 mb-1">
                      Optional Gateway Webhook Secret (leave empty for Admin Transaction ID verification)
                    </label>
                    <input
                      id="ev-pay-sec"
                      type="password"
                      value={paymentWebhookSecret}
                      onChange={(e) => setPaymentWebhookSecret(e.target.value)}
                      placeholder={
                        initialEvent?.paymentWebhookConfigured
                          ? 'Webhook secret already saved (enter new value to rotate)'
                          : 'Optional secret for /api/webhooks/payment/:eventId'
                      }
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Section 4: Attendance Window, Reminders & Post-Event Feedback */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <h3 className="text-sm font-semibold text-slate-900">
                4. Attendance Window, Reminders &amp; Post-Event Feedback
              </h3>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAttendanceOpenParts(eventStartParts);
                    setAttendanceCloseParts(addHoursToParts(eventStartParts, 2));
                  }}
                  className="px-2 py-1 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded"
                >
                  Match Start (+2 hrs)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAttendanceOpenParts(eventStartParts);
                    setAttendanceCloseParts(eventEndParts);
                  }}
                  className="px-2 py-1 text-[11px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded"
                >
                  Match Full Event Window
                </button>
              </div>
            </div>

            {!isEditing && (
              <div>
                <label htmlFor="ev-sess-label" className="block text-xs font-medium text-slate-700 mb-1">
                  First Attendance Round Name
                </label>
                <input
                  id="ev-sess-label"
                  type="text"
                  value={initialSessionLabel}
                  onChange={(e) => setInitialSessionLabel(e.target.value)}
                  placeholder="Session 1 / Day 1 Morning Check-In"
                  className="w-full sm:w-80 px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <DateTimeFieldCard
                idPrefix="att-open"
                label="Attendance Window Opens"
                required
                value={attendanceOpenParts}
                onChange={setAttendanceOpenParts}
              />
              <DateTimeFieldCard
                idPrefix="att-close"
                label="Attendance Window Closes"
                required
                value={attendanceCloseParts}
                onChange={setAttendanceCloseParts}
              />
            </div>
            <p className="text-[11px] text-slate-500">
              Multi-day hackathons: after saving, use <strong>Raise Attendance Round</strong> inside
              Live Attendance to open additional check-in rounds anytime during the event.
            </p>

            {/* Reminder Automation */}
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
              <label className="flex items-center gap-2.5 text-sm font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reminderEnabled}
                  onChange={(e) => setReminderEnabled(e.target.checked)}
                  className="w-4 h-4 rounded accent-blue-700"
                />
                <span>Schedule automated event reminder emails to eligible students</span>
              </label>

              {reminderEnabled && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pl-6">
                  <div>
                    <label htmlFor="ev-rem-type" className="block text-xs font-medium text-slate-700 mb-1">
                      Reminder Timing
                    </label>
                    <select
                      id="ev-rem-type"
                      value={reminderScheduleType}
                      onChange={(e) =>
                        setReminderScheduleType(e.target.value as '1_day' | '1_hour' | 'custom')
                      }
                      className="w-full px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
                    >
                      <option value="1_day">One day before attendance opens</option>
                      <option value="1_hour">One hour before attendance opens</option>
                      <option value="custom">Custom reminder date &amp; time</option>
                    </select>
                  </div>
                  {reminderScheduleType === 'custom' && (
                    <DateTimeFieldCard
                      idPrefix="rem-custom"
                      label="Custom Reminder Date & Time"
                      required
                      value={reminderSendParts}
                      onChange={setReminderSendParts}
                    />
                  )}
                </div>
              )}
            </div>

            {/* Post-Event Feedback Toggle & Questions */}
            <div className="border border-slate-200 rounded-lg p-4 space-y-3">
              <label className="flex items-center gap-2.5 text-sm font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={feedbackEnabled}
                  onChange={(e) => setFeedbackEnabled(e.target.checked)}
                  className="w-4 h-4 rounded accent-blue-700"
                />
                <span>Collect participant feedback once this event completes</span>
              </label>

              {feedbackEnabled && (
                <div className="pl-6 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-600">
                      Students always provide a 1–5 Star Rating + Comments; add extra prompts if needed:
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setFeedbackQuestions((prev) => [
                          ...prev,
                          {
                            id: `fb_${Date.now()}_${prev.length + 1}`,
                            label: '',
                            type: 'text',
                            required: false,
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                    >
                      <Plus className="w-3 h-3" aria-hidden="true" />
                      <span>Add Prompt</span>
                    </button>
                  </div>
                  {feedbackQuestions.map((fq, idx) => (
                    <div key={fq.id} className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="e.g., How helpful were mentors during the hackathon?"
                        value={fq.label}
                        onChange={(e) => {
                          const next = [...feedbackQuestions];
                          next[idx] = { ...fq, label: e.target.value };
                          setFeedbackQuestions(next);
                        }}
                        className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded"
                      />
                      <button
                        type="button"
                        aria-label={`Remove feedback prompt ${idx + 1}`}
                        onClick={() =>
                          setFeedbackQuestions(feedbackQuestions.filter((_, i) => i !== idx))
                        }
                        className="p-1.5 text-slate-400 hover:text-red-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors disabled:opacity-60"
            >
              {saving ? 'Saving Event...' : isEditing ? 'Save Changes' : 'Create Event'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

