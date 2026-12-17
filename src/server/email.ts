import crypto from 'node:crypto';
import type { Transporter } from 'nodemailer';
import { and, asc, eq, isNull, lte } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  absenteeResponses,
  auditLogs,
  emailLogs,
  eventCertificates,
  eventEligibleStudents,
  events,
  mailSettings,
} from '../db/schema.ts';
import type { MailSettingsPublic } from '../types/index.ts';
import { safeParseCertificateLayout, sanitizeEmailTemplateVariables } from '../utils/attendance.ts';
import { signCertificateDownloadToken } from './auth.ts';
import { buildCertificateNumber, generateCertificatePdfBuffer } from './certificates.ts';
import { decryptSecret, hasPersistentEncryptionKey, maskEmailAddress } from './crypto.ts';

export interface OutboundEmailItem {
  eventId: number;
  eligibleStudentId: number;
  recipientName: string;
  recipientEmail: string;
  emailType: 'REMINDER' | 'ABSENTEE_NOTIFICATION';
  subject: string;
  body: string;
  createdByUserId: number | null;
  forceResend?: boolean;
}

export interface BatchSendSummary {
  batchId: string;
  totalRequested: number;
  sentCount: number;
  queuedCount: number;
  failedCount: number;
  skippedDuplicates: number;
  deliveryMode: 'SMTP' | 'INTERNAL_OUTBOX';
  logs: Array<typeof emailLogs.$inferSelect>;
}

export interface ResolvedMailer {
  source: 'DB' | 'ENV';
  host: string;
  port: number;
  user: string;
  from: string;
  transporter: Transporter;
}

function buildSmtpTransportOptions(pool?: boolean) {
  const isVercel = Boolean(process.env['VERCEL']);
  return {
    connectionTimeout: isVercel ? 4000 : 8000,
    greetingTimeout: isVercel ? 4000 : 8000,
    socketTimeout: isVercel ? 5000 : 10000,
    ...(pool && !isVercel ? { pool: true, maxConnections: 3, maxMessages: 100 } : {}),
  };
}

export async function resolveMailer(options: { pool?: boolean } = {}): Promise<ResolvedMailer | null> {
  try {
    const dbRows = await db.select().from(mailSettings).limit(1);
    const row = dbRows[0];
    if (row && row.enabled && row.smtpHost && row.smtpUser && row.smtpPassEncrypted) {
      const pass = decryptSecret(row.smtpPassEncrypted);
      const port = Number(row.smtpPort || 587);
      const from = row.smtpFrom?.trim() || `CampusPulse Attendance <${row.smtpUser}>`;
      const nodemailer = (await import('nodemailer')).default;
      return {
        source: 'DB',
        host: row.smtpHost,
        port,
        user: row.smtpUser,
        from,
        transporter: nodemailer.createTransport({
          host: row.smtpHost,
          port,
          secure: port === 465,
          ...buildSmtpTransportOptions(options.pool),
          auth: { user: row.smtpUser, pass },
        }),
      };
    }
  } catch (err) {
    console.error('Failed to load encrypted DB mail settings:', err);
  }

  const host = process.env['SMTP_HOST']?.trim();
  const user = process.env['SMTP_USER']?.trim();
  const pass = process.env['SMTP_PASS']?.trim();
  if (!host || !user || !pass) return null;

  const port = Number(process.env['SMTP_PORT'] || 587);
  const from = process.env['SMTP_FROM']?.trim() || `CampusPulse Attendance <${user}>`;
  const nodemailer = (await import('nodemailer')).default;
  return {
    source: 'ENV',
    host,
    port,
    user,
    from,
    transporter: nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      ...buildSmtpTransportOptions(options.pool),
      auth: { user, pass },
    }),
  };
}

export async function getPublicMailSettings(): Promise<MailSettingsPublic> {
  const encryptionKeyConfigured = hasPersistentEncryptionKey();
  const dbRows = await db.select().from(mailSettings).limit(1);
  const row = dbRows[0];
  if (row) {
    return {
      source: 'DB',
      configured: Boolean(row.enabled && row.smtpHost && row.smtpUser && row.smtpPassEncrypted),
      enabled: row.enabled,
      smtpHost: row.smtpHost,
      smtpPort: row.smtpPort,
      smtpUserMasked: maskEmailAddress(row.smtpUser),
      smtpFrom: row.smtpFrom || '',
      hasPasswordSaved: Boolean(row.smtpPassEncrypted),
      encryptionKeyConfigured,
      updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
    };
  }

  const envHost = process.env['SMTP_HOST']?.trim() || '';
  const envUser = process.env['SMTP_USER']?.trim() || '';
  const envPass = process.env['SMTP_PASS']?.trim() || '';
  const envConfigured = Boolean(envHost && envUser && envPass);

  return {
    source: envConfigured ? 'ENV' : 'NONE',
    configured: envConfigured,
    enabled: envConfigured,
    smtpHost: envHost || 'smtp.gmail.com',
    smtpPort: Number(process.env['SMTP_PORT'] || 587),
    smtpUserMasked: envUser ? maskEmailAddress(envUser) : '',
    smtpFrom: process.env['SMTP_FROM']?.trim() || '',
    hasPasswordSaved: envConfigured,
    encryptionKeyConfigured,
    updatedAt: null,
  };
}

export async function sendSmtpTestEmail(
  recipientEmail: string,
  appUrl: string,
): Promise<{ sent: boolean; source: 'DB' | 'ENV' | 'NONE'; message: string }> {
  const mailer = await resolveMailer();
  if (!mailer) {
    return {
      sent: false,
      source: 'NONE',
      message:
        'No active institutional SMTP configuration found. Save Gmail SMTP credentials below or configure SMTP_* in .env.',
    };
  }

  try {
    await mailer.transporter.verify();
    await mailer.transporter.sendMail({
      from: mailer.from,
      to: recipientEmail,
      subject: 'CampusPulse Institutional Gmail SMTP Verification',
      text: `This is a verification email confirming that CampusPulse (${appUrl}) is connected to ${mailer.host}:${mailer.port} using ${mailer.source} credentials.\n\nAll admins can now dispatch automated reminders and web-link absentee notices through this centralized institutional sender.`,
    });
    return {
      sent: true,
      source: mailer.source,
      message: `Test email sent successfully to ${recipientEmail} via ${mailer.host} (${mailer.source}).`,
    };
  } catch (err) {
    return {
      sent: false,
      source: mailer.source,
      message: err instanceof Error ? err.message : 'SMTP verification failed.',
    };
  }
}

export function buildReferenceCode(eventId: number, eligibleStudentId: number): string {
  const shortHash = crypto
    .createHash('sha256')
    .update(`${eventId}:${eligibleStudentId}`)
    .digest('hex')
    .slice(0, 6)
    .toUpperCase();
  return `EVT${eventId}-STU${eligibleStudentId}-${shortHash}`;
}

async function ensureAbsenteeResponseRow(
  eventId: number,
  eligibleStudentId: number,
  userId: number | null,
  studentName: string,
  studentEmail: string,
): Promise<string> {
  const referenceCode = buildReferenceCode(eventId, eligibleStudentId);
  const existing = await db
    .select()
    .from(absenteeResponses)
    .where(
      and(
        eq(absenteeResponses.eventId, eventId),
        eq(absenteeResponses.eligibleStudentId, eligibleStudentId),
      ),
    )
    .limit(1);

  if (existing[0]) {
    return existing[0].referenceCode;
  }

  await db
    .insert(absenteeResponses)
    .values({
      eventId,
      eligibleStudentId,
      userId,
      studentName,
      studentEmail,
      referenceCode,
      responseContent: '',
      status: 'AWAITING_RESPONSE',
    })
    .onConflictDoNothing();

  return referenceCode;
}

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function dispatchSingleEmail(
  mailer: ResolvedMailer | null,
  to: string,
  subject: string,
  body: string,
  attachments?: EmailAttachment[],
  html?: string,
): Promise<{ status: 'SENT' | 'FAILED'; deliveryMode: 'SMTP' | 'INTERNAL_OUTBOX'; errorMessage: string | null }> {
  if (!mailer) {
    return {
      status: 'SENT',
      deliveryMode: 'INTERNAL_OUTBOX',
      errorMessage: null,
    };
  }

  try {
    await mailer.transporter.sendMail({
      from: mailer.from,
      to,
      subject,
      text: body,
      ...(html ? { html } : {}),
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    });
    return { status: 'SENT', deliveryMode: 'SMTP', errorMessage: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'SMTP delivery failed';
    return { status: 'FAILED', deliveryMode: 'SMTP', errorMessage: message };
  }
}

export function buildCertificateEmailContent(input: {
  eventId: number;
  eligibleStudentId: number;
  recipientName: string;
  recipientEmail: string;
  eventTitle: string;
  certificateNumber: string;
  appUrl: string;
}) {
  const baseUrl = input.appUrl.replace(/\/+$/, '');
  const normalizedEmail = input.recipientEmail.trim().toLowerCase();
  const dlToken = signCertificateDownloadToken({
    eventId: input.eventId,
    eligibleStudentId: input.eligibleStudentId,
    email: normalizedEmail,
    certificateNumber: input.certificateNumber,
  });
  const downloadUrl = `${baseUrl}/api/certificates/download?token=${encodeURIComponent(dlToken)}`;
  const portalUrl = `${baseUrl}/student/events/${input.eventId}?action=certificate`;

  const subject = `Certificate of Participation — ${input.eventTitle} (${input.certificateNumber})`;
  const body = `Dear ${input.recipientName},\n\nThank you for attending "${input.eventTitle}". Your participation has been verified, and your official certificate (ID: ${input.certificateNumber}) is attached to this email as a PDF.\n\nDownload your PDF certificate directly:\n${downloadUrl}\n\nOr open it inside your CampusPulse student portal:\n${portalUrl}\n\nRegards,\nCollege Administration`;

  const html = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
  <div style="font-size: 12px; font-weight: 600; color: #1d4ed8; letter-spacing: 0.04em; text-transform: uppercase;">CampusPulse · Certificate of Participation</div>
  <h2 style="margin: 8px 0 12px; font-size: 20px; color: #0f172a;">${escapeHtml(input.eventTitle)}</h2>
  <p style="margin: 0 0 12px; font-size: 14px; line-height: 1.6; color: #334155;">Dear <strong>${escapeHtml(input.recipientName)}</strong>,</p>
  <p style="margin: 0 0 16px; font-size: 14px; line-height: 1.6; color: #334155;">Thank you for attending <strong>${escapeHtml(input.eventTitle)}</strong>. Your verified attendance certificate is attached to this email as a PDF, and you can also download it directly below or inside the CampusPulse portal.</p>
  <div style="padding: 12px 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 18px; font-size: 13px; color: #475569;">
    Certificate ID: <strong style="font-family: monospace; color: #0f172a;">${escapeHtml(input.certificateNumber)}</strong>
  </div>
  <div style="margin: 20px 0;">
    <a href="${escapeHtml(downloadUrl)}" style="display: inline-block; background: #047857; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; padding: 11px 20px; border-radius: 8px; margin-right: 10px;">Download Certificate (PDF)</a>
    <a href="${escapeHtml(portalUrl)}" style="display: inline-block; background: #f1f5f9; color: #1e293b; text-decoration: none; font-weight: 600; font-size: 14px; padding: 11px 18px; border-radius: 8px; border: 1px solid #cbd5e1;">Open in CampusPulse</a>
  </div>
  <p style="margin: 16px 0 0; font-size: 12px; color: #64748b;">Regards,<br/>College Administration</p>
</div>`.trim();

  return { subject, body, html, downloadUrl, portalUrl };
}

export async function sendCertificateEmail(input: {
  eventId: number;
  eligibleStudentId: number;
  recipientName: string;
  recipientEmail: string;
  eventTitle: string;
  certificateNumber: string;
  pdfBuffer: Buffer;
  appUrl: string;
  createdByUserId: number | null;
  mailer?: ResolvedMailer | null;
}): Promise<{ status: 'SENT' | 'FAILED'; deliveryMode: 'SMTP' | 'INTERNAL_OUTBOX'; errorMessage: string | null }> {
  const normalizedEmail = input.recipientEmail.trim().toLowerCase();
  const resolved = input.mailer !== undefined ? input.mailer : await resolveMailer();
  const safeSlug =
    input.recipientName
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 40) || 'Participant';

  const { subject, body, html } = buildCertificateEmailContent({
    eventId: input.eventId,
    eligibleStudentId: input.eligibleStudentId,
    recipientName: input.recipientName,
    recipientEmail: normalizedEmail,
    eventTitle: input.eventTitle,
    certificateNumber: input.certificateNumber,
    appUrl: input.appUrl,
  });

  const delivery = await dispatchSingleEmail(
    resolved,
    normalizedEmail,
    subject,
    body,
    [
      {
        filename: `${safeSlug}_Certificate_${input.certificateNumber}.pdf`,
        content: input.pdfBuffer,
        contentType: 'application/pdf',
      },
    ],
    html,
  );

  await db.insert(emailLogs).values({
    eventId: input.eventId,
    eligibleStudentId: input.eligibleStudentId,
    recipientName: input.recipientName,
    recipientEmail: normalizedEmail,
    emailType: 'CERTIFICATE',
    subject,
    body,
    status: delivery.status,
    deliveryMode: delivery.deliveryMode,
    errorMessage: delivery.errorMessage,
    batchId: `cert_${Date.now()}`,
    dedupeKey: `${input.eventId}:${input.eligibleStudentId}:CERTIFICATE:${Date.now()}:${crypto.randomBytes(2).toString('hex')}`,
    retryCount: 0,
    sentAt: delivery.status === 'SENT' ? new Date() : null,
    createdByUserId: input.createdByUserId,
  });

  return delivery;
}

/**
 * Builds an action-specific deep link so students clicking from an email land directly
 * on the target event or absentee explanation page after authenticating.
 */
export function buildStudentEmailActionLink(
  appUrl: string,
  emailType: 'REMINDER' | 'ABSENTEE_NOTIFICATION',
  eventId: number,
  referenceCode?: string,
): string {
  const baseUrl = appUrl.replace(/\/+$/, '');
  if (emailType === 'ABSENTEE_NOTIFICATION' && referenceCode) {
    return `${baseUrl}/?action=respond&eventId=${eventId}&ref=${encodeURIComponent(referenceCode)}`;
  }
  return `${baseUrl}/?eventId=${eventId}`;
}

let queueWorkerPromise: Promise<number> | null = null;

/**
 * Processes QUEUED email rows in controlled batches in the background.
 */
export async function processQueuedEmails(): Promise<number> {
  if (queueWorkerPromise) return queueWorkerPromise;
  queueWorkerPromise = (async () => {
    const mailer = await resolveMailer();
    let processed = 0;

    while (true) {
      const queuedRows = await db
        .select()
        .from(emailLogs)
        .where(eq(emailLogs.status, 'QUEUED'))
        .orderBy(asc(emailLogs.id))
        .limit(10);

      if (queuedRows.length === 0) break;

      for (const row of queuedRows) {
        const delivery = await dispatchSingleEmail(
          mailer,
          row.recipientEmail,
          row.subject,
          row.body,
        );
        await db
          .update(emailLogs)
          .set({
            status: delivery.status,
            deliveryMode: delivery.deliveryMode,
            errorMessage: delivery.errorMessage,
            sentAt: delivery.status === 'SENT' ? new Date() : null,
          })
          .where(and(eq(emailLogs.id, row.id), eq(emailLogs.status, 'QUEUED')));
        processed++;
      }
    }

    return processed;
  })().finally(() => {
    queueWorkerPromise = null;
  });
  return queueWorkerPromise;
}

/**
 * Sends personalized individual emails in controlled batches (never CCing multiple recipients).
 * Larger bulk sends (> 5 recipients) are persisted as QUEUED and dispatched via background worker.
 * Enforces duplicate-send protection via dedupeKey unless forceResend is explicitly approved.
 */
export async function sendPersonalizedEmailBatch(
  items: OutboundEmailItem[],
  eventMeta: {
    id: number;
    title: string;
    eventDate: string;
    startTime: string;
    endTime: string;
    locationName: string;
    radiusMeters: number;
  },
  appUrl: string,
): Promise<BatchSendSummary> {
  const batchId = `batch_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const mailer = await resolveMailer();
  const deliveryMode: 'SMTP' | 'INTERNAL_OUTBOX' = mailer ? 'SMTP' : 'INTERNAL_OUTBOX';
  const useBackgroundQueue = items.length > 5 && !process.env['VERCEL'];

  let sentCount = 0;
  let queuedCount = 0;
  let failedCount = 0;
  let skippedDuplicates = 0;
  const createdLogs: Array<typeof emailLogs.$inferSelect> = [];

  const BATCH_SIZE = 5;
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const chunk = items.slice(i, i + BATCH_SIZE);

    for (const item of chunk) {
      const dedupeKey = `${item.eventId}:${item.eligibleStudentId}:${item.emailType}`;

      if (!item.forceResend) {
        const existingActiveOrSent = await db
          .select()
          .from(emailLogs)
          .where(eq(emailLogs.dedupeKey, dedupeKey))
          .limit(10);
        if (existingActiveOrSent.some((row) => row.status === 'SENT' || row.status === 'QUEUED')) {
          skippedDuplicates++;
          continue;
        }
      }

      // Ensure absentee response tracking row & reference code exist for absentee notifications
      let referenceCode = buildReferenceCode(item.eventId, item.eligibleStudentId);
      if (item.emailType === 'ABSENTEE_NOTIFICATION') {
        const studentRow = await db
          .select()
          .from(eventEligibleStudents)
          .where(eq(eventEligibleStudents.id, item.eligibleStudentId))
          .limit(1);
        referenceCode = await ensureAbsenteeResponseRow(
          item.eventId,
          item.eligibleStudentId,
          studentRow[0]?.userId ?? null,
          item.recipientName,
          item.recipientEmail,
        );
      }

      const actionLink = buildStudentEmailActionLink(
        appUrl,
        item.emailType,
        item.eventId,
        referenceCode,
      );

      const templateVars = {
        student_name: item.recipientName,
        student_email: item.recipientEmail,
        event_name: eventMeta.title,
        event_date: eventMeta.eventDate,
        start_time: eventMeta.startTime,
        end_time: eventMeta.endTime,
        location_name: eventMeta.locationName,
        radius_meters: String(eventMeta.radiusMeters),
        reference_code: referenceCode,
        app_link: actionLink,
      };

      const personalizedSubject = sanitizeEmailTemplateVariables(item.subject, templateVars);
      const personalizedBody = sanitizeEmailTemplateVariables(item.body, templateVars);

      // Include reference tag in absentee subject if missing so replies are easily matched
      const finalSubject =
        item.emailType === 'ABSENTEE_NOTIFICATION' && !personalizedSubject.includes(referenceCode)
          ? `${personalizedSubject} [${referenceCode}]`
          : personalizedSubject;

      if (useBackgroundQueue) {
        const [queued] = await db
          .insert(emailLogs)
          .values({
            eventId: item.eventId,
            eligibleStudentId: item.eligibleStudentId,
            recipientName: item.recipientName,
            recipientEmail: item.recipientEmail,
            emailType: item.emailType,
            subject: finalSubject,
            body: personalizedBody,
            status: 'QUEUED',
            deliveryMode,
            errorMessage: null,
            batchId,
            dedupeKey,
            retryCount: 0,
            sentAt: null,
            createdByUserId: item.createdByUserId,
          })
          .returning();
        if (queued) createdLogs.push(queued);
        queuedCount++;
      } else {
        const delivery = await dispatchSingleEmail(
          mailer,
          item.recipientEmail,
          finalSubject,
          personalizedBody,
        );

        const inserted = await db
          .insert(emailLogs)
          .values({
            eventId: item.eventId,
            eligibleStudentId: item.eligibleStudentId,
            recipientName: item.recipientName,
            recipientEmail: item.recipientEmail,
            emailType: item.emailType,
            subject: finalSubject,
            body: personalizedBody,
            status: delivery.status,
            deliveryMode: delivery.deliveryMode,
            errorMessage: delivery.errorMessage,
            batchId,
            dedupeKey,
            retryCount: 0,
            sentAt: delivery.status === 'SENT' ? new Date() : null,
            createdByUserId: item.createdByUserId,
          })
          .returning();

        if (inserted[0]) {
          createdLogs.push(inserted[0]);
        }
        if (delivery.status === 'SENT') sentCount++;
        else failedCount++;
      }
    }
  }

  if (useBackgroundQueue && queuedCount > 0) {
    setImmediate(() => {
      void processQueuedEmails().catch((err) => {
        console.error('Background email queue processing failed:', err);
      });
    });
  }

  return {
    batchId,
    totalRequested: items.length,
    sentCount,
    queuedCount,
    failedCount,
    skippedDuplicates,
    deliveryMode,
    logs: createdLogs,
  };
}

export async function retryEmailLog(logId: number): Promise<typeof emailLogs.$inferSelect | null> {
  const rows = await db.select().from(emailLogs).where(eq(emailLogs.id, logId)).limit(1);
  const existing = rows[0];
  if (!existing) return null;

  const mailer = await resolveMailer();
  let attachments: EmailAttachment[] | undefined;

  if (existing.emailType === 'CERTIFICATE' && existing.eventId && existing.eligibleStudentId) {
    const [ev] = await db.select().from(events).where(eq(events.id, existing.eventId)).limit(1);
    const [cert] = await db
      .select()
      .from(eventCertificates)
      .where(
        and(
          eq(eventCertificates.eventId, existing.eventId),
          eq(eventCertificates.eligibleStudentId, existing.eligibleStudentId),
        ),
      )
      .limit(1);

    if (ev?.certificateTemplateDataUrl) {
      const certNum =
        cert?.certificateNumber ||
        buildCertificateNumber(existing.eventId, existing.eligibleStudentId);
      const recipientName = cert?.recipientName || existing.recipientName;
      const pdfBuffer = await generateCertificatePdfBuffer({
        templateDataUrl: ev.certificateTemplateDataUrl,
        recipientName,
        certificateNumber: certNum,
        layout: safeParseCertificateLayout(ev.certificateNameLayoutJson),
      });
      const safeSlug =
        recipientName
          .trim()
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .slice(0, 40) || 'Participant';
      attachments = [
        {
          filename: `${safeSlug}_Certificate_${certNum}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf',
        },
      ];
    }
  }

  const delivery = await dispatchSingleEmail(
    mailer,
    existing.recipientEmail,
    existing.subject,
    existing.body,
    attachments,
  );

  const updated = await db
    .update(emailLogs)
    .set({
      status: delivery.status,
      deliveryMode: delivery.deliveryMode,
      errorMessage: delivery.errorMessage,
      retryCount: existing.retryCount + 1,
      sentAt: delivery.status === 'SENT' ? new Date() : existing.sentAt,
    })
    .where(eq(emailLogs.id, logId))
    .returning();

  return updated[0] ?? null;
}

let reminderSweepPromise: Promise<number> | null = null;

/**
 * Background scheduler helper: dispatches automated reminder emails for events
 * whose reminderSendAt timestamp has arrived and haven't been sent yet.
 */
export async function processScheduledReminders(appUrl: string): Promise<number> {
  if (reminderSweepPromise) return reminderSweepPromise;

  reminderSweepPromise = (async () => {
    const now = new Date();
    const dueEvents = await db
      .select()
      .from(events)
      .where(
        and(
          eq(events.reminderEnabled, true),
          isNull(events.reminderSentAt),
          lte(events.reminderSendAt, now),
        ),
      );

    let totalEmailsSent = 0;

    for (const ev of dueEvents) {
      // Claim event atomically before dispatching to prevent duplicate sweeps
      const claimed = await db
        .update(events)
        .set({ reminderSentAt: now })
        .where(and(eq(events.id, ev.id), isNull(events.reminderSentAt)))
        .returning();

      if (!claimed[0]) continue;

      const eligible = await db
        .select()
        .from(eventEligibleStudents)
        .where(eq(eventEligibleStudents.eventId, ev.id));

      if (eligible.length > 0) {
        const items: OutboundEmailItem[] = eligible.map((student) => ({
          eventId: ev.id,
          eligibleStudentId: student.id,
          recipientName: student.studentName,
          recipientEmail: student.email,
          emailType: 'REMINDER',
          subject: `Event Reminder: ${ev.title} (${ev.eventDate})`,
          body: `Dear {{student_name}},\n\nThis is a reminder for your upcoming ${ev.eventType.toLowerCase()}, "${ev.title}".\n\nDate: ${ev.eventDate}\nTime: ${ev.startTime} – ${ev.endTime}\nVenue: ${ev.locationName}\n\n${ev.description}\n\nAttendance Instructions: Please be physically present within ${ev.radiusMeters} meters of ${ev.locationName} during the attendance window and mark your attendance via CampusPulse:\n{{app_link}}\n\nRegards,\nCollege Administration`,
          createdByUserId: ev.createdByUserId ?? null,
        }));

        const summary = await sendPersonalizedEmailBatch(items, ev, appUrl);
        totalEmailsSent += summary.sentCount + summary.queuedCount;
      }
    }

    return totalEmailsSent;
  })().finally(() => {
    reminderSweepPromise = null;
  });

  return reminderSweepPromise;
}

function extractSenderEmail(rawFrom: string): string {
  const angleMatch = rawFrom.match(/<([^>]+)>/);
  return (angleMatch ? angleMatch[1] : rawFrom).trim().toLowerCase();
}

export function extractReferenceCode(text: string): string | null {
  const match = text.toUpperCase().match(/\bEVT\d+-STU\d+-[A-Z0-9]{6}\b/);
  return match ? match[0] : null;
}

/**
 * Processes an inbound email reply from an email webhook provider by matching
 * the EVT-STU reference code and sender email to an absentee response thread.
 * Never alters attendance status from ABSENT to PRESENT.
 */
export async function parseAndProcessInboundReply(input: {
  from: string;
  subject: string;
  text: string;
}): Promise<{ matched: boolean; referenceCode: string | null; reason?: string }> {
  const senderEmail = extractSenderEmail(input.from);
  const referenceCode =
    extractReferenceCode(input.subject) || extractReferenceCode(input.text);

  if (!referenceCode) {
    return { matched: false, referenceCode: null, reason: 'No CampusPulse reference code found.' };
  }

  const [existing] = await db
    .select()
    .from(absenteeResponses)
    .where(eq(absenteeResponses.referenceCode, referenceCode))
    .limit(1);

  if (!existing) {
    return { matched: false, referenceCode, reason: 'Reference code does not match any record.' };
  }

  if (existing.studentEmail.toLowerCase() !== senderEmail) {
    return {
      matched: false,
      referenceCode,
      reason: 'Sender email does not match the student assigned to this reference code.',
    };
  }

  const cleanedBody = input.text.trim().slice(0, 4000);
  if (cleanedBody.length < 3) {
    return { matched: false, referenceCode, reason: 'Reply body is empty.' };
  }

  await db
    .update(absenteeResponses)
    .set({
      responseContent: cleanedBody,
      status: 'RESPONSE_RECEIVED',
      submittedAt: new Date(),
    })
    .where(eq(absenteeResponses.id, existing.id));

  await db.insert(auditLogs).values({
    actorUserId: existing.userId,
    actorEmail: senderEmail,
    action: 'ABSENTEE_EMAIL_REPLY_RECEIVED',
    entityType: 'absentee_response',
    entityId: String(existing.id),
    details: `Recorded email reply for ${referenceCode}. Attendance status remains ABSENT.`,
  });

  return { matched: true, referenceCode };
}
