import crypto from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  appSettings,
  attendanceRecords,
  attendanceSessions,
  auditLogs,
  eventCertificates,
  eventEligibleStudents,
  events,
  users,
} from '../db/schema.ts';
import { buildCertificateNumber, generateCertificatePdfBuffer } from './certificates.ts';
import type {
  CertificateNameLayout,
  CustomRegistrationField,
  FeedbackQuestionField,
  StudentSignupPolicy,
} from '../types/index.ts';
import {
  getAttendanceWindowState,
  getEventLifecycleState,
  resolveMultiSessionWindowState,
  safeParseCertificateLayout,
  safeParseCustomQuestions,
  safeParseFeedbackQuestions,
  safeParseStringRecord,
} from '../utils/attendance.ts';

export function parsePositiveInt(val: string): number | null {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

export async function logAudit(
  actor: { id: number | null; email: string },
  action: string,
  entityType: string,
  entityId: string | number | null,
  details: string,
): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action,
      entityType,
      entityId: entityId != null ? String(entityId) : null,
      details,
    });
  } catch (err) {
    console.error('Failed to write audit log:', err);
  }
}

export async function getStudentSignupPolicy(): Promise<StudentSignupPolicy> {
  const rows = await db.select().from(appSettings).limit(1);
  return rows[0]?.studentSignupPolicy === 'uploaded_only' ? 'uploaded_only' : 'open';
}

export function validatePaymentLinkUrl(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Payment link must be a valid URL (https:// or upi://).');
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:' && protocol !== 'upi:') {
    throw new Error('Payment link protocol must be https://, http://, or upi://.');
  }
  return trimmed;
}

export function sanitizeCustomQuestionsInput(raw: unknown): CustomRegistrationField[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set(['text', 'textarea', 'number', 'url', 'select']);
  const out: CustomRegistrationField[] = [];

  for (let idx = 0; idx < raw.length && out.length < 20; idx += 1) {
    const item = raw[idx];
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 120) : '';
    if (!label) continue;
    const idRaw = typeof rec.id === 'string' ? rec.id.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const fieldType = allowed.has(String(rec.type))
      ? (rec.type as CustomRegistrationField['type'])
      : 'text';
    const options =
      fieldType === 'select' && Array.isArray(rec.options)
        ? rec.options.map((o) => String(o).trim()).filter(Boolean).slice(0, 30)
        : undefined;

    out.push({
      id: idRaw || `q_${idx + 1}`,
      label,
      type: fieldType,
      required: Boolean(rec.required),
      placeholder:
        typeof rec.placeholder === 'string' && rec.placeholder.trim()
          ? rec.placeholder.trim().slice(0, 140)
          : undefined,
      ...(options ? { options } : {}),
    });
  }
  return out;
}

export function sanitizeFeedbackQuestionsInput(raw: unknown): FeedbackQuestionField[] {
  if (!Array.isArray(raw)) return [];
  const out: FeedbackQuestionField[] = [];
  for (let idx = 0; idx < raw.length && out.length < 15; idx += 1) {
    const item = raw[idx];
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 160) : '';
    if (!label) continue;
    const idRaw = typeof rec.id === 'string' ? rec.id.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
    out.push({
      id: idRaw || `fb_${idx + 1}`,
      label,
      type: rec.type === 'rating' ? 'rating' : 'text',
      required: Boolean(rec.required),
    });
  }
  return out;
}

export function validateCustomResponses(
  fields: CustomRegistrationField[],
  rawResponses: unknown,
): { ok: true; responses: Record<string, string> } | { ok: false; error: string } {
  const incoming =
    typeof rawResponses === 'object' && rawResponses !== null && !Array.isArray(rawResponses)
      ? (rawResponses as Record<string, unknown>)
      : {};
  const cleaned: Record<string, string> = {};

  for (const field of fields) {
    const rawVal = incoming[field.id];
    const val = rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : '';

    if (field.required && !val) {
      return { ok: false, error: `Please fill in required field: "${field.label}".` };
    }
    if (!val) continue;

    if (field.type === 'url') {
      try {
        const parsed = new URL(val);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { ok: false, error: `"${field.label}" must start with http:// or https://.` };
        }
      } catch {
        return { ok: false, error: `"${field.label}" must be a valid URL.` };
      }
    } else if (field.type === 'number' && !Number.isFinite(Number(val))) {
      return { ok: false, error: `"${field.label}" must be a valid number.` };
    } else if (field.type === 'select' && field.options && field.options.length > 0) {
      if (!field.options.includes(val)) {
        return { ok: false, error: `Please select a valid option for "${field.label}".` };
      }
    }
    cleaned[field.id] = val.slice(0, 1000);
  }

  return { ok: true, responses: cleaned };
}

function formatLocalYmd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatLocalHm(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface ResolvedEventSchedule {
  eventDate: string;
  startTime: string;
  endTime: string;
  eventStartAt: Date;
  eventEndAt: Date;
  attendanceOpenAt: Date;
  attendanceCloseAt: Date;
  registrationOpenAt: Date | null;
  registrationDeadline: Date | null;
}

export function resolveEventSchedule(
  body: Record<string, unknown>,
  existing?: typeof events.$inferSelect,
): { ok: true; schedule: ResolvedEventSchedule } | { ok: false; error: string } {
  const openRaw = body.attendanceOpenAt ?? existing?.attendanceOpenAt;
  const closeRaw = body.attendanceCloseAt ?? existing?.attendanceCloseAt;
  const openDate = new Date(String(openRaw));
  const closeDate = new Date(String(closeRaw));

  if (Number.isNaN(openDate.getTime()) || Number.isNaN(closeDate.getTime())) {
    return { ok: false, error: 'Valid attendance open and close timestamps are required.' };
  }
  if (closeDate.getTime() <= openDate.getTime()) {
    return { ok: false, error: 'Attendance closing time must be after opening time.' };
  }

  const hasExplicitEventSpan = body.eventStartAt !== undefined || body.eventEndAt !== undefined;
  let eventStartAt: Date;
  let eventEndAt: Date;
  let eventDate: string;
  let startTime: string;
  let endTime: string;

  if (hasExplicitEventSpan) {
    eventStartAt = new Date(String(body.eventStartAt ?? existing?.eventStartAt ?? openDate));
    eventEndAt = new Date(String(body.eventEndAt ?? existing?.eventEndAt ?? closeDate));
    if (Number.isNaN(eventStartAt.getTime()) || Number.isNaN(eventEndAt.getTime())) {
      return { ok: false, error: 'Valid event opening and closing date & time are required.' };
    }
    if (eventEndAt.getTime() <= eventStartAt.getTime()) {
      return { ok: false, error: 'Event closing date & time must be after event opening date & time.' };
    }
    eventDate =
      typeof body.eventDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.eventDate)
        ? body.eventDate
        : formatLocalYmd(eventStartAt);
    startTime =
      typeof body.startTime === 'string' && /^\d{2}:\d{2}$/.test(body.startTime)
        ? body.startTime
        : formatLocalHm(eventStartAt);
    endTime =
      typeof body.endTime === 'string' && /^\d{2}:\d{2}$/.test(body.endTime)
        ? body.endTime
        : formatLocalHm(eventEndAt);
  } else {
    const rawDate = body.eventDate ?? existing?.eventDate;
    if (typeof rawDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      return { ok: false, error: 'Valid event date (YYYY-MM-DD) is required.' };
    }
    const rawStart = body.startTime ?? existing?.startTime;
    const rawEnd = body.endTime ?? existing?.endTime;
    if (
      typeof rawStart !== 'string' ||
      typeof rawEnd !== 'string' ||
      !/^\d{2}:\d{2}$/.test(rawStart) ||
      !/^\d{2}:\d{2}$/.test(rawEnd) ||
      rawEnd <= rawStart
    ) {
      return {
        ok: false,
        error: 'Valid start time and end time (HH:mm, end after start) are required.',
      };
    }
    eventDate = rawDate;
    startTime = rawStart;
    endTime = rawEnd;
    eventStartAt = existing?.eventStartAt ?? openDate;
    eventEndAt = existing?.eventEndAt ?? closeDate;
  }

  let registrationOpenAt: Date | null = existing?.registrationOpenAt ?? null;
  if (body.registrationOpenAt !== undefined) {
    if (body.registrationOpenAt === null || body.registrationOpenAt === '') {
      registrationOpenAt = null;
    } else {
      const parsed = new Date(String(body.registrationOpenAt));
      if (Number.isNaN(parsed.getTime())) {
        return { ok: false, error: 'Invalid registration opening date & time.' };
      }
      registrationOpenAt = parsed;
    }
  }

  let registrationDeadline: Date | null = existing?.registrationDeadline ?? null;
  if (body.registrationDeadline !== undefined) {
    if (body.registrationDeadline === null || body.registrationDeadline === '') {
      registrationDeadline = null;
    } else {
      const parsed = new Date(String(body.registrationDeadline));
      if (Number.isNaN(parsed.getTime())) {
        return { ok: false, error: 'Invalid registration closing date & time.' };
      }
      registrationDeadline = parsed;
    }
  }

  if (
    registrationOpenAt &&
    registrationDeadline &&
    registrationDeadline.getTime() <= registrationOpenAt.getTime()
  ) {
    return {
      ok: false,
      error: 'Registration closing date & time must be after registration opening date & time.',
    };
  }

  return {
    ok: true,
    schedule: {
      eventDate,
      startTime,
      endTime,
      eventStartAt,
      eventEndAt,
      attendanceOpenAt: openDate,
      attendanceCloseAt: closeDate,
      registrationOpenAt,
      registrationDeadline,
    },
  };
}

export async function ensureEventSessions(ev: typeof events.$inferSelect) {
  const existing = await db
    .select()
    .from(attendanceSessions)
    .where(eq(attendanceSessions.eventId, ev.id))
    .orderBy(asc(attendanceSessions.opensAt), asc(attendanceSessions.id));

  if (existing.length > 0) return existing;

  const [created] = await db
    .insert(attendanceSessions)
    .values({
      eventId: ev.id,
      label: 'Session 1',
      opensAt: ev.attendanceOpenAt,
      closesAt: ev.attendanceCloseAt,
      isRaisedLive: false,
      createdByUserId: ev.createdByUserId ?? null,
    })
    .returning();

  return created ? [created] : [];
}

export function serializeEventBase(
  ev: typeof events.$inferSelect,
  options: { includeTemplateData?: boolean } = {},
) {
  const customQuestions = safeParseCustomQuestions(ev.customQuestionsJson);
  const feedbackQuestions = safeParseFeedbackQuestions(ev.feedbackQuestionsJson);
  const certificateNameLayout: CertificateNameLayout | null = ev.certificateNameLayoutJson
    ? safeParseCertificateLayout(ev.certificateNameLayoutJson)
    : null;

  return {
    id: ev.id,
    title: ev.title,
    description: ev.description,
    eventType: ev.eventType,
    eventDate: ev.eventDate,
    startTime: ev.startTime,
    endTime: ev.endTime,
    eventStartAt: (ev.eventStartAt ?? ev.attendanceOpenAt).toISOString(),
    eventEndAt: (ev.eventEndAt ?? ev.attendanceCloseAt).toISOString(),
    attendanceOpenAt: ev.attendanceOpenAt.toISOString(),
    attendanceCloseAt: ev.attendanceCloseAt.toISOString(),
    locationName: ev.locationName,
    latitude: ev.latitude,
    longitude: ev.longitude,
    radiusMeters: ev.radiusMeters,
    registrationMode: ev.registrationMode as 'upload' | 'open' | 'both',
    registrationOpenAt: ev.registrationOpenAt ? ev.registrationOpenAt.toISOString() : null,
    registrationDeadline: ev.registrationDeadline ? ev.registrationDeadline.toISOString() : null,
    customQuestions,
    paymentRequired: Boolean(ev.paymentRequired),
    paymentAmount: ev.paymentAmount ?? null,
    paymentLinkUrl: ev.paymentLinkUrl ?? null,
    paymentWebhookConfigured: Boolean(ev.paymentWebhookSecret),
    feedbackEnabled: ev.feedbackEnabled !== false,
    feedbackQuestions,
    hasCertificateTemplate: Boolean(ev.certificateTemplateDataUrl),
    certificateNameLayout,
    ...(options.includeTemplateData
      ? {
          certificateTemplateDataUrl: ev.certificateTemplateDataUrl ?? null,
          certificateTemplateMime: ev.certificateTemplateMime ?? null,
        }
      : {}),
    reminderEnabled: Boolean(ev.reminderEnabled),
    reminderScheduleType: (ev.reminderScheduleType as '1_day' | '1_hour' | 'custom' | null) ?? null,
    reminderSendAt: ev.reminderSendAt ? ev.reminderSendAt.toISOString() : null,
    reminderSentAt: ev.reminderSentAt ? ev.reminderSentAt.toISOString() : null,
    eventLifecycleState: getEventLifecycleState(ev),
  };
}

export function resolveEventWindowWithSessions(
  ev: typeof events.$inferSelect,
  sessions: Array<typeof attendanceSessions.$inferSelect>,
) {
  return resolveMultiSessionWindowState(sessions, {
    attendanceOpenAt: ev.attendanceOpenAt,
    attendanceCloseAt: ev.attendanceCloseAt,
  });
}

export function parseCustomResponseJson(raw?: string | null): Record<string, string> {
  return safeParseStringRecord(raw);
}

/**
 * Ensures pre-imported / manually added roster students have an unclaimed pending user row
 * (`uid: invited:...`, `passwordHash: null`) if they do not exist in `users` yet, so they can
 * register via `/register` with their uploaded email and set their own password cleanly.
 */
export async function ensureUnclaimedUsersForRoster(
  students: Array<{
    email: string;
    studentName: string;
    registerNumber?: string | null;
    department?: string | null;
    year?: string | null;
    section?: string | null;
  }>,
): Promise<Map<string, number>> {
  const emails = Array.from(new Set(students.map((s) => s.email.trim().toLowerCase()).filter(Boolean)));
  if (emails.length === 0) return new Map();

  const existing = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.email, emails));
  const map = new Map<string, number>(existing.map((u) => [u.email.toLowerCase(), u.id]));

  const missing = students.filter((s) => !map.has(s.email.trim().toLowerCase()));
  if (missing.length > 0) {
    const uniqueMissing = new Map<string, (typeof missing)[number]>();
    for (const row of missing) {
      const em = row.email.trim().toLowerCase();
      if (!uniqueMissing.has(em)) uniqueMissing.set(em, row);
    }
    const inserted = await db
      .insert(users)
      .values(
        Array.from(uniqueMissing.values()).map((s) => ({
          uid: `invited:${crypto.randomUUID()}`,
          email: s.email.trim().toLowerCase(),
          name: s.studentName.trim() || s.email.trim().toLowerCase(),
          role: 'student' as const,
          isMainAdmin: false,
          mainAdminDemoted: false,
          isActive: true,
          mustChangePassword: false,
          passwordHash: null,
          registerNumber: s.registerNumber?.trim() || null,
          department: s.department?.trim() || null,
          year: s.year?.trim() || null,
          section: s.section?.trim() || null,
          emailVerified: false,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: users.id, email: users.email });

    for (const row of inserted) {
      map.set(row.email.toLowerCase(), row.id);
    }

    if (inserted.length < uniqueMissing.size) {
      const refetched = await db
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(inArray(users.email, Array.from(uniqueMissing.keys())));
      for (const row of refetched) {
        map.set(row.email.toLowerCase(), row.id);
      }
    }
  }

  return map;
}

export function serializeWindowForSession(session: typeof attendanceSessions.$inferSelect) {
  return getAttendanceWindowState({
    attendanceOpenAt: session.opensAt,
    attendanceCloseAt: session.closesAt,
  });
}

/**
 * Automatically replaces the participant's name at the saved sample-name placement and stores
 * their personalized portal certificate when marked PRESENT in any attendance slot.
 * Never re-sends or overwrites delivery metadata if already emailed by an admin.
 */
export async function autoPrepareCertificateForPresentStudent(input: {
  eventId: number;
  enrollment: {
    id: number;
    userId: number | null;
    studentName: string;
    email: string;
  };
  actorUserId?: number | null;
  ev?: typeof events.$inferSelect | null;
}): Promise<{
  prepared: boolean;
  alreadySent: boolean;
  certificate: typeof eventCertificates.$inferSelect | null;
}> {
  const ev =
    input.ev ??
    (await db.select().from(events).where(eq(events.id, input.eventId)).limit(1))[0];
  if (!ev || !ev.certificateTemplateDataUrl) {
    return { prepared: false, alreadySent: false, certificate: null };
  }

  const [existing] = await db
    .select()
    .from(eventCertificates)
    .where(
      and(
        eq(eventCertificates.eventId, input.eventId),
        eq(eventCertificates.eligibleStudentId, input.enrollment.id),
      ),
    )
    .limit(1);

  // If the admin has already sent it, preserve sent state and do not trigger again
  if (existing?.emailedAt) {
    return { prepared: false, alreadySent: true, certificate: existing };
  }

  const layout = safeParseCertificateLayout(ev.certificateNameLayoutJson);
  const certificateNumber = buildCertificateNumber(input.eventId, input.enrollment.id);
  const normalizedEmail = input.enrollment.email.trim().toLowerCase();

  await generateCertificatePdfBuffer({
    templateDataUrl: ev.certificateTemplateDataUrl,
    recipientName: input.enrollment.studentName,
    certificateNumber,
    layout,
  });

  const [saved] = await db
    .insert(eventCertificates)
    .values({
      eventId: input.eventId,
      eligibleStudentId: input.enrollment.id,
      userId: input.enrollment.userId,
      recipientName: input.enrollment.studentName,
      recipientEmail: normalizedEmail,
      certificateNumber,
      issuedByUserId: input.actorUserId ?? ev.createdByUserId ?? null,
      issuedAt: new Date(),
      deliveryMode: 'PORTAL_ONLY',
      emailedAt: null,
      emailError: null,
    })
    .onConflictDoUpdate({
      target: [eventCertificates.eventId, eventCertificates.eligibleStudentId],
      set: {
        userId: input.enrollment.userId,
        recipientName: input.enrollment.studentName,
        recipientEmail: normalizedEmail,
        issuedAt: new Date(),
      },
    })
    .returning();

  return { prepared: true, alreadySent: false, certificate: saved ?? null };
}

/**
 * Prepares personalized portal certificates for any PRESENT participant who has not been sent yet
 * whenever the event template or placement coordinates are saved/updated.
 */
export async function autoPrepareCertificatesForEvent(
  eventId: number,
  actorUserId?: number | null,
): Promise<number> {
  const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!ev || !ev.certificateTemplateDataUrl) {
    return 0;
  }

  const presentRows = await db
    .select({ eligibleStudentId: attendanceRecords.eligibleStudentId })
    .from(attendanceRecords)
    .where(and(eq(attendanceRecords.eventId, eventId), eq(attendanceRecords.status, 'PRESENT')));
  const presentIds = Array.from(new Set(presentRows.map((r) => r.eligibleStudentId)));
  if (presentIds.length === 0) return 0;

  const eligiblePresent = await db
    .select()
    .from(eventEligibleStudents)
    .where(
      and(
        eq(eventEligibleStudents.eventId, eventId),
        inArray(eventEligibleStudents.id, presentIds),
      ),
    );

  let preparedCount = 0;
  for (const st of eligiblePresent) {
    const res = await autoPrepareCertificateForPresentStudent({
      eventId,
      enrollment: st,
      actorUserId,
      ev,
    });
    if (res.prepared) preparedCount++;
  }
  return preparedCount;
}
