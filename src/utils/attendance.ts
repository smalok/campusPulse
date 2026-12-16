export type AttendanceWindowState = 'UPCOMING' | 'OPEN' | 'CLOSED';
export type EffectiveAttendanceStatus = 'PRESENT' | 'PENDING' | 'ABSENT';

export interface AttendanceWindowInput {
  attendanceOpenAt: Date | string;
  attendanceCloseAt: Date | string;
  now?: Date;
}

export function getAttendanceWindowState(input: AttendanceWindowInput): AttendanceWindowState {
  const now = input.now ?? new Date();
  const openAt =
    input.attendanceOpenAt instanceof Date
      ? input.attendanceOpenAt
      : new Date(input.attendanceOpenAt);
  const closeAt =
    input.attendanceCloseAt instanceof Date
      ? input.attendanceCloseAt
      : new Date(input.attendanceCloseAt);

  if (now.getTime() < openAt.getTime()) return 'UPCOMING';
  if (now.getTime() > closeAt.getTime()) return 'CLOSED';
  return 'OPEN';
}

export function resolveStudentAttendanceStatus(
  hasPresentRecord: boolean,
  windowState: AttendanceWindowState,
): EffectiveAttendanceStatus {
  if (hasPresentRecord) return 'PRESENT';
  if (windowState === 'CLOSED') return 'ABSENT';
  return 'PENDING';
}

export interface EventAttendanceStats {
  totalEligible: number;
  presentCount: number;
  absentCount: number;
  pendingCount: number;
  attendancePercentage: number;
}

export function computeEventStats(
  eligibleCount: number,
  presentCount: number,
  windowState: AttendanceWindowState,
): EventAttendanceStats {
  const clampedPresent = Math.min(Math.max(0, presentCount), Math.max(0, eligibleCount));
  const remaining = Math.max(0, eligibleCount - clampedPresent);
  const absentCount = windowState === 'CLOSED' ? remaining : 0;
  const pendingCount = windowState === 'CLOSED' ? 0 : remaining;
  const attendancePercentage =
    eligibleCount > 0 ? Math.round((clampedPresent / eligibleCount) * 1000) / 10 : 0;

  return {
    totalEligible: eligibleCount,
    presentCount: clampedPresent,
    absentCount,
    pendingCount,
    attendancePercentage,
  };
}

/**
 * Generates a meaningful sanitized filename like Workshop_Event_Attendance_15-12-2026.xlsx
 */
export function buildAttendanceExcelFilename(eventTitle: string, eventDate: string): string {
  const safeTitle = eventTitle
    .trim()
    .replace(/[^a-zA-Z0-9\s-]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'Event';

  // Convert YYYY-MM-DD to DD-MM-YYYY for readability
  const dateParts = eventDate.split('-');
  const formattedDate =
    dateParts.length === 3 ? `${dateParts[2]}-${dateParts[1]}-${dateParts[0]}` : eventDate;

  return `${safeTitle}_Attendance_${formattedDate}.xlsx`;
}

export function sanitizeEmailTemplateVariables(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : '';
  });
}
