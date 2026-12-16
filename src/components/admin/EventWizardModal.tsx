import React, { useState } from 'react';
import { X } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { EventSummaryItem } from '../../types/index.ts';
import { GeofenceMapPicker } from '../maps/GeofenceMapPicker.tsx';

interface EventWizardModalProps {
  initialEvent?: EventSummaryItem | null;
  onClose: () => void;
  onSaved: (eventId?: number) => void;
}

function toDatetimeLocalValue(iso?: string | null, fallbackOffsetHours = 0): string {
  const date = iso ? new Date(iso) : new Date(Date.now() + fallbackOffsetHours * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function toLocalDateInputValue(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function EventWizardModal({ initialEvent, onClose, onSaved }: EventWizardModalProps) {
  const isEditing = Boolean(initialEvent);
  const today = toLocalDateInputValue();

  const [title, setTitle] = useState(initialEvent?.title || '');
  const [description, setDescription] = useState(initialEvent?.description || '');
  const [eventType, setEventType] = useState(initialEvent?.eventType || 'Workshop');
  const [eventDate, setEventDate] = useState(initialEvent?.eventDate || today);
  const [startTime, setStartTime] = useState(initialEvent?.startTime || '09:30');
  const [endTime, setEndTime] = useState(initialEvent?.endTime || '12:30');
  const [attendanceOpenAt, setAttendanceOpenAt] = useState(
    toDatetimeLocalValue(initialEvent?.attendanceOpenAt, 0),
  );
  const [attendanceCloseAt, setAttendanceCloseAt] = useState(
    toDatetimeLocalValue(initialEvent?.attendanceCloseAt, 2),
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
  const [registrationDeadline, setRegistrationDeadline] = useState(
    initialEvent?.registrationDeadline ? toDatetimeLocalValue(initialEvent.registrationDeadline) : '',
  );

  const [reminderEnabled, setReminderEnabled] = useState(initialEvent?.reminderEnabled ?? true);
  const [reminderScheduleType, setReminderScheduleType] = useState<'1_day' | '1_hour' | 'custom'>(
    initialEvent?.reminderScheduleType || '1_hour',
  );
  const [reminderSendAt, setReminderSendAt] = useState(
    initialEvent?.reminderSendAt ? toDatetimeLocalValue(initialEvent.reminderSendAt) : '',
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (endTime <= startTime) {
      setError('Event end time must be after the start time.');
      return;
    }
    if (new Date(attendanceCloseAt).getTime() <= new Date(attendanceOpenAt).getTime()) {
      setError('Attendance closing time must be after attendance opening time.');
      return;
    }
    if (reminderEnabled && reminderScheduleType === 'custom' && !reminderSendAt) {
      setError('Please select a custom date and time for the reminder email.');
      return;
    }

    setSaving(true);

    try {
      const payload = {
        title,
        description,
        eventType,
        eventDate,
        startTime,
        endTime,
        attendanceOpenAt: new Date(attendanceOpenAt).toISOString(),
        attendanceCloseAt: new Date(attendanceCloseAt).toISOString(),
        locationName,
        latitude,
        longitude,
        radiusMeters,
        registrationMode,
        registrationDeadline: registrationDeadline
          ? new Date(registrationDeadline).toISOString()
          : null,
        reminderEnabled,
        reminderScheduleType,
        reminderSendAt:
          reminderEnabled && reminderScheduleType === 'custom' && reminderSendAt
            ? new Date(reminderSendAt).toISOString()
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
              {isEditing ? 'Edit Academic Event & Geofence' : 'Create Academic Event'}
            </h2>
            <p className="text-xs text-slate-500">
              Configure event timing, attendance window, physical geofence boundary, and student
              eligibility.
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

          {/* Section 1: Event Details */}
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2">
              1. Event Information
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <label htmlFor="ev-title" className="block text-xs font-medium text-slate-700 mb-1">
                  Event Name
                </label>
                <input
                  id="ev-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Operating Systems Lab — Batch B"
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
                  <option value="Lab">Lab</option>
                  <option value="Workshop">Workshop</option>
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
                placeholder="Describe objectives, session topics, or required materials..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="ev-date" className="block text-xs font-medium text-slate-700 mb-1">
                  Event Date
                </label>
                <input
                  id="ev-date"
                  type="date"
                  required
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="ev-start" className="block text-xs font-medium text-slate-700 mb-1">
                  Start Time
                </label>
                <input
                  id="ev-start"
                  type="time"
                  required
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="ev-end" className="block text-xs font-medium text-slate-700 mb-1">
                  End Time
                </label>
                <input
                  id="ev-end"
                  type="time"
                  required
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="ev-open-at" className="block text-xs font-medium text-slate-700 mb-1">
                  Attendance Window Opens
                </label>
                <input
                  id="ev-open-at"
                  type="datetime-local"
                  required
                  value={attendanceOpenAt}
                  onChange={(e) => setAttendanceOpenAt(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="ev-close-at" className="block text-xs font-medium text-slate-700 mb-1">
                  Attendance Window Closes
                </label>
                <input
                  id="ev-close-at"
                  type="datetime-local"
                  required
                  value={attendanceCloseAt}
                  onChange={(e) => setAttendanceCloseAt(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          </div>

          {/* Section 2: Location & Geofence */}
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2">
              2. Permitted Location & Geofence Boundary
            </h3>
            <div>
              <label htmlFor="ev-loc-name" className="block text-xs font-medium text-slate-700 mb-1">
                Location / Room Name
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
                placeholder="e.g., College Computer Lab 302"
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

          {/* Section 3: Eligibility & Reminder Automation */}
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2">
              3. Student Eligibility & Reminder Automation
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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
                  <option value="both">Both Admin Upload & Open Self-Registration</option>
                </select>
              </div>
              {registrationMode !== 'upload' && (
                <div>
                  <label htmlFor="ev-reg-deadline" className="block text-xs font-medium text-slate-700 mb-1">
                    Self-Registration Deadline (optional)
                  </label>
                  <input
                    id="ev-reg-deadline"
                    type="datetime-local"
                    value={registrationDeadline}
                    onChange={(e) => setRegistrationDeadline(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              )}
            </div>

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
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pl-6">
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
                      <option value="custom">Custom reminder date & time</option>
                    </select>
                  </div>
                  {reminderScheduleType === 'custom' && (
                    <div>
                      <label htmlFor="ev-rem-custom" className="block text-xs font-medium text-slate-700 mb-1">
                        Custom Reminder Timestamp
                      </label>
                      <input
                        id="ev-rem-custom"
                        type="datetime-local"
                        value={reminderSendAt}
                        onChange={(e) => setReminderSendAt(e.target.value)}
                        className="w-full px-3 py-1.5 text-sm font-mono bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                  )}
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
