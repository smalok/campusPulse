import type {
  CertificateNameLayout,
  CustomRegistrationField,
  FeedbackQuestionField,
} from '../types/index.ts';

export type AttendanceWindowState = 'UPCOMING' | 'OPEN' | 'CLOSED';
export type EffectiveAttendanceStatus = 'PRESENT' | 'PENDING' | 'ABSENT';
export type EventLifecycleState = 'UPCOMING' | 'ONGOING' | 'COMPLETED';
export type RegistrationWindowState = 'OPEN' | 'NOT_OPEN_YET' | 'CLOSED';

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

export function resolveMultiSessionWindowState(
  sessions: Array<{ opensAt: Date | string; closesAt: Date | string }>,
  fallback: AttendanceWindowInput,
): AttendanceWindowState {
  if (!sessions.length) {
    return getAttendanceWindowState(fallback);
  }
  const now = fallback.now ?? new Date();
  let hasUpcoming = false;
  for (const session of sessions) {
    const state = getAttendanceWindowState({
      attendanceOpenAt: session.opensAt,
      attendanceCloseAt: session.closesAt,
      now,
    });
    if (state === 'OPEN') return 'OPEN';
    if (state === 'UPCOMING') hasUpcoming = true;
  }
  return hasUpcoming ? 'UPCOMING' : 'CLOSED';
}

export function getEventLifecycleState(input: {
  eventStartAt?: Date | string | null;
  eventEndAt?: Date | string | null;
  attendanceOpenAt: Date | string;
  attendanceCloseAt: Date | string;
  now?: Date;
}): EventLifecycleState {
  const now = (input.now ?? new Date()).getTime();
  const start = new Date(input.eventStartAt || input.attendanceOpenAt).getTime();
  const end = new Date(input.eventEndAt || input.attendanceCloseAt).getTime();
  if (now < start) return 'UPCOMING';
  if (now > end) return 'COMPLETED';
  return 'ONGOING';
}

export function getRegistrationWindowState(input: {
  registrationOpenAt?: Date | string | null;
  registrationDeadline?: Date | string | null;
  eventEndAt?: Date | string | null;
  attendanceCloseAt: Date | string;
  now?: Date;
}): RegistrationWindowState {
  const now = (input.now ?? new Date()).getTime();
  const openAt = input.registrationOpenAt ? new Date(input.registrationOpenAt).getTime() : null;
  const closeAt = input.registrationDeadline
    ? new Date(input.registrationDeadline).getTime()
    : new Date(input.eventEndAt || input.attendanceCloseAt).getTime();

  if (openAt !== null && Number.isFinite(openAt) && now < openAt) {
    return 'NOT_OPEN_YET';
  }
  if (Number.isFinite(closeAt) && now > closeAt) {
    return 'CLOSED';
  }
  return 'OPEN';
}

export const DEFAULT_CERTIFICATE_LAYOUT: CertificateNameLayout = {
  xPct: 20,
  yPct: 44,
  widthPct: 60,
  heightPct: 10,
  fontSize: 40,
  colorHex: '#0F172A',
  align: 'center',
  detectedBy: 'manual',
};

export function safeParseCustomQuestions(raw?: string | null): CustomRegistrationField[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const allowedTypes = new Set(['text', 'textarea', 'number', 'url', 'select']);
    return parsed
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item, idx) => ({
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `field_${idx + 1}`,
        label: typeof item.label === 'string' ? item.label.trim() : `Field ${idx + 1}`,
        type: allowedTypes.has(String(item.type))
          ? (item.type as CustomRegistrationField['type'])
          : 'text',
        required: Boolean(item.required),
        placeholder: typeof item.placeholder === 'string' ? item.placeholder.trim() : undefined,
        options: Array.isArray(item.options)
          ? item.options.map((o) => String(o).trim()).filter(Boolean)
          : undefined,
      }))
      .filter((item) => item.label.length > 0);
  } catch {
    return [];
  }
}

export function safeParseFeedbackQuestions(raw?: string | null): FeedbackQuestionField[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item, idx) => ({
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `fb_${idx + 1}`,
        label: typeof item.label === 'string' ? item.label.trim() : `Question ${idx + 1}`,
        type: item.type === 'rating' ? ('rating' as const) : ('text' as const),
        required: Boolean(item.required),
      }))
      .filter((item) => item.label.length > 0);
  } catch {
    return [];
  }
}

export function safeParseStringRecord(raw?: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v !== undefined && v !== null) {
        out[k] = String(v).trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function normalizeCertificateLayout(
  input?: Partial<CertificateNameLayout> | null,
): CertificateNameLayout {
  const clamp = (val: unknown, min: number, max: number, fallback: number) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n * 10) / 10));
  };

  // Vision models occasionally emit 0..1000 spatial units despite asking for percentages
  const rawNums = [input?.xPct, input?.yPct, input?.widthPct, input?.heightPct]
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n));
  const looksLikeThousandScale =
    rawNums.some((n) => n > 100) && rawNums.every((n) => n >= 0 && n <= 1000);
  const scale = looksLikeThousandScale ? 0.1 : 1;

  const rawHex = typeof input?.colorHex === 'string' ? input.colorHex.trim() : '';
  const colorHex = /^#[0-9a-fA-F]{6}$/.test(rawHex) ? rawHex.toUpperCase() : '#0F172A';
  const align = input?.align === 'left' || input?.align === 'right' ? input.align : 'center';

  const scaledX = input?.xPct !== undefined ? Number(input.xPct) * scale : undefined;
  const scaledY = input?.yPct !== undefined ? Number(input.yPct) * scale : undefined;
  const scaledW = input?.widthPct !== undefined ? Number(input.widthPct) * scale : undefined;
  const scaledH = input?.heightPct !== undefined ? Number(input.heightPct) * scale : undefined;

  return {
    xPct: clamp(scaledX, 0, 90, DEFAULT_CERTIFICATE_LAYOUT.xPct),
    yPct: clamp(scaledY, 0, 92, DEFAULT_CERTIFICATE_LAYOUT.yPct),
    widthPct: clamp(scaledW, 10, 100, DEFAULT_CERTIFICATE_LAYOUT.widthPct),
    heightPct: clamp(scaledH, 3, 40, DEFAULT_CERTIFICATE_LAYOUT.heightPct),
    fontSize: clamp(input?.fontSize, 14, 120, DEFAULT_CERTIFICATE_LAYOUT.fontSize),
    colorHex,
    align,
    detectedBy: input?.detectedBy === 'gemini' ? 'gemini' : 'manual',
  };
}

export function certificateLayoutFromGeminiBox(input: {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  fontSize?: number;
  colorHex?: string;
  align?: string;
}): CertificateNameLayout {
  const vals = [input.ymin, input.xmin, input.ymax, input.xmax].map((v) => Number(v));
  const useThousandScale = vals.every((v) => Number.isFinite(v)) && vals.some((v) => v > 100);
  const divisor = useThousandScale ? 10 : 1;

  const topPct = Math.max(2, Math.min(90, vals[0] / divisor));
  const leftPct = Math.max(0, Math.min(90, vals[1] / divisor));
  const bottomPct = Math.max(topPct + 4, Math.min(96, vals[2] / divisor));
  const rightPct = Math.max(leftPct + 10, Math.min(100, vals[3] / divisor));

  const rawWidth = rightPct - leftPct;
  const heightPct = Math.max(5, Math.min(25, bottomPct - topPct));
  const align: 'left' | 'center' | 'right' =
    input.align === 'left' || input.align === 'right' ? input.align : 'center';

  // Widen centered name boxes slightly so longer student names fit comfortably on one line
  const centerX = leftPct + rawWidth / 2;
  const widthPct =
    align === 'center' ? Math.min(84, Math.max(54, rawWidth + 16)) : Math.max(40, rawWidth);
  const xPct =
    align === 'center' ? Math.max(2, Math.min(100 - widthPct, centerX - widthPct / 2)) : leftPct;

  const estimatedFontSize = Math.round(Math.min(64, Math.max(26, heightPct * 5.6)));
  const rawFont = Number(input.fontSize);
  const fontSize =
    Number.isFinite(rawFont) && rawFont >= 18 && rawFont <= 80 ? rawFont : estimatedFontSize;

  return normalizeCertificateLayout({
    xPct,
    yPct: topPct,
    widthPct,
    heightPct,
    fontSize,
    colorHex: input.colorHex,
    align,
    detectedBy: 'gemini',
  });
}

export function safeParseCertificateLayout(raw?: string | null): CertificateNameLayout {
  if (!raw) return { ...DEFAULT_CERTIFICATE_LAYOUT };
  try {
    return normalizeCertificateLayout(JSON.parse(raw) as Partial<CertificateNameLayout>);
  } catch {
    return { ...DEFAULT_CERTIFICATE_LAYOUT };
  }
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
