import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  appSettings,
  attendanceRecords,
  attendanceSessions,
  eventCertificates,
  eventEligibleStudents,
  eventFeedback,
  eventRegistrations,
  events,
} from '../db/schema.ts';
import type { CertificateNameLayout } from '../types/index.ts';
import {
  getEventLifecycleState,
  normalizeCertificateLayout,
  safeParseCertificateLayout,
  safeParseFeedbackQuestions,
} from '../utils/attendance.ts';
import { isValidEmail } from '../utils/spreadsheet.ts';
import {
  requireAdmin,
  requireAuth,
  requireMainAdmin,
  verifyCertificateDownloadToken,
  type AuthRequest,
} from './auth.ts';
import {
  buildCertificateNumber,
  generateCertificatePdfBuffer,
  parseCertificateTemplateDataUrl,
} from './certificates.ts';
import { resolveMailer, sendCertificateEmail } from './email.ts';
import { detectCertificateNameSlotWithGemini } from './gemini.ts';
import {
  autoPrepareCertificatesForEvent,
  logAudit,
  parsePositiveInt,
} from './hackathonHelpers.ts';

function getAppUrl(req: Request): string {
  const configured = process.env['APP_URL']?.trim().replace(/\/+$/, '');
  if (configured) {
    return /^https?:\/\//i.test(configured) ? configured : `https://${configured}`;
  }
  const rawProto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const proto = rawProto.split(',')[0].trim() || 'http';
  const rawHost = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  const host = rawHost.split(',')[0].trim();
  return `${proto}://${host}`;
}

export function createHackathonRouter(): Router {
  const router = Router();

  // ---------------------------------------------------------------------------
  // A. MAIN ADMIN INSTITUTIONAL SIGNUP POLICY SETTINGS
  // ---------------------------------------------------------------------------

  router.get(
    '/admin/settings/registration-policy',
    requireAuth,
    requireMainAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const rows = await db.select().from(appSettings).limit(1);
        res.json({
          studentSignupPolicy:
            rows[0]?.studentSignupPolicy === 'uploaded_only' ? 'uploaded_only' : 'open',
          updatedAt: rows[0]?.updatedAt ? rows[0].updatedAt.toISOString() : null,
        });
      } catch (error) {
        console.error('Fetch registration policy failed:', error);
        res.status(500).json({ error: 'Failed to load student signup policy.' });
      }
    },
  );

  router.put(
    '/admin/settings/registration-policy',
    requireAuth,
    requireMainAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const { studentSignupPolicy } = req.body as { studentSignupPolicy?: string };
        if (studentSignupPolicy !== 'open' && studentSignupPolicy !== 'uploaded_only') {
          res.status(400).json({
            error: 'Student signup policy must be either "open" or "uploaded_only".',
          });
          return;
        }

        const existing = await db.select().from(appSettings).limit(1);
        if (existing[0]) {
          const [updated] = await db
            .update(appSettings)
            .set({
              studentSignupPolicy,
              updatedByUserId: req.authUser!.id,
              updatedAt: new Date(),
            })
            .where(eq(appSettings.id, existing[0].id))
            .returning();

          await logAudit(
            { id: req.authUser!.id, email: req.authUser!.email },
            'SIGNUP_POLICY_UPDATED',
            'app_settings',
            updated.id,
            `Changed student signup policy to "${studentSignupPolicy}".`,
          );

          res.json({
            studentSignupPolicy: updated.studentSignupPolicy,
            updatedAt: updated.updatedAt.toISOString(),
          });
          return;
        }

        const [created] = await db
          .insert(appSettings)
          .values({
            studentSignupPolicy,
            updatedByUserId: req.authUser!.id,
            updatedAt: new Date(),
          })
          .returning();

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'SIGNUP_POLICY_UPDATED',
          'app_settings',
          created.id,
          `Set student signup policy to "${studentSignupPolicy}".`,
        );

        res.json({
          studentSignupPolicy: created.studentSignupPolicy,
          updatedAt: created.updatedAt.toISOString(),
        });
      } catch (error) {
        console.error('Update registration policy failed:', error);
        res.status(500).json({ error: 'Failed to update student signup policy.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // B. MULTI-DAY / ONGOING ATTENDANCE SESSIONS ("RAISE ATTENDANCE")
  // ---------------------------------------------------------------------------

  router.post(
    '/admin/events/:id/attendance-sessions',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }

        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }

        const { label, durationMinutes, opensAt, closesAt } = req.body as {
          label?: string;
          durationMinutes?: number;
          opensAt?: string;
          closesAt?: string;
        };

        const existingSessions = await db
          .select()
          .from(attendanceSessions)
          .where(eq(attendanceSessions.eventId, eventId))
          .orderBy(asc(attendanceSessions.opensAt));

        const resolvedLabel =
          typeof label === 'string' && label.trim()
            ? label.trim().slice(0, 80)
            : `Attendance Round ${existingSessions.length + 1}`;

        const now = new Date();
        let openDate: Date;
        let closeDate: Date;
        let isRaisedLive = false;

        if (opensAt && closesAt) {
          openDate = new Date(opensAt);
          closeDate = new Date(closesAt);
          if (Number.isNaN(openDate.getTime()) || Number.isNaN(closeDate.getTime())) {
            res.status(400).json({ error: 'Valid opening and closing timestamps are required.' });
            return;
          }
          if (closeDate.getTime() <= openDate.getTime()) {
            res.status(400).json({ error: 'Session closing time must be after opening time.' });
            return;
          }
        } else {
          const mins = Number(durationMinutes || 30);
          if (!Number.isFinite(mins) || mins < 5 || mins > 720) {
            res.status(400).json({ error: 'Duration must be between 5 and 720 minutes.' });
            return;
          }
          openDate = now;
          closeDate = new Date(now.getTime() + Math.round(mins) * 60 * 1000);
          isRaisedLive = true;
        }

        const [created] = await db
          .insert(attendanceSessions)
          .values({
            eventId,
            label: resolvedLabel,
            opensAt: openDate,
            closesAt: closeDate,
            isRaisedLive,
            createdByUserId: req.authUser!.id,
          })
          .returning();

        // Keep event's outer attendanceCloseAt expanded if the new round extends later
        if (closeDate.getTime() > ev.attendanceCloseAt.getTime()) {
          await db
            .update(events)
            .set({ attendanceCloseAt: closeDate, updatedAt: new Date() })
            .where(eq(events.id, eventId));
        }

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'ATTENDANCE_SESSION_RAISED',
          'event',
          eventId,
          `Raised attendance session "${resolvedLabel}" (${openDate.toISOString()} -> ${closeDate.toISOString()}).`,
        );

        res.status(201).json({ session: created });
      } catch (error) {
        console.error('Raise attendance session failed:', error);
        res.status(500).json({ error: 'Failed to create attendance session.' });
      }
    },
  );

  router.patch(
    '/admin/events/:id/attendance-sessions/:sessionId/close',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        const sessionId = parsePositiveInt(req.params.sessionId);
        if (!eventId || !sessionId) {
          res.status(400).json({ error: 'Invalid event or session ID.' });
          return;
        }

        const [updated] = await db
          .update(attendanceSessions)
          .set({ closesAt: new Date() })
          .where(
            and(eq(attendanceSessions.id, sessionId), eq(attendanceSessions.eventId, eventId)),
          )
          .returning();

        if (!updated) {
          res.status(404).json({ error: 'Attendance session not found.' });
          return;
        }

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'ATTENDANCE_SESSION_CLOSED',
          'event',
          eventId,
          `Closed attendance round "${updated.label}" early.`,
        );

        res.json({ session: updated });
      } catch (error) {
        console.error('Close attendance session failed:', error);
        res.status(500).json({ error: 'Failed to close attendance session.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // C. PAYMENT LINK TRACKING, VERIFICATION & OPTIONAL WEBHOOK
  // ---------------------------------------------------------------------------

  router.post(
    '/student/events/:id/payment-opened',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }

        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }

        const studentEmail = req.authUser!.email.toLowerCase();
        const existing = await db
          .select()
          .from(eventRegistrations)
          .where(
            and(
              eq(eventRegistrations.eventId, eventId),
              eq(eventRegistrations.email, studentEmail),
            ),
          )
          .limit(1);

        const now = new Date();
        if (existing[0]) {
          if (
            existing[0].paymentStatus === 'PAID' ||
            existing[0].paymentStatus === 'PENDING_VERIFICATION'
          ) {
            res.json({ registration: existing[0] });
            return;
          }
          const [updated] = await db
            .update(eventRegistrations)
            .set({
              paymentStatus: 'LINK_OPENED',
              paymentLinkOpenedAt: existing[0].paymentLinkOpenedAt ?? now,
              updatedAt: now,
            })
            .where(eq(eventRegistrations.id, existing[0].id))
            .returning();
          res.json({ registration: updated });
          return;
        }

        const [created] = await db
          .insert(eventRegistrations)
          .values({
            eventId,
            userId: req.authUser!.id,
            studentName: req.authUser!.name,
            email: studentEmail,
            registerNumber: req.authUser!.registerNumber,
            department: req.authUser!.department,
            year: req.authUser!.year,
            section: req.authUser!.section,
            paymentStatus: 'LINK_OPENED',
            paymentLinkOpenedAt: now,
            status: 'PAYMENT_REQUIRED',
          })
          .returning();

        res.json({ registration: created });
      } catch (error) {
        console.error('Track payment link open failed:', error);
        res.status(500).json({ error: 'Unable to track payment status.' });
      }
    },
  );

  router.post(
    '/admin/events/:id/registrations/:regId/verify-payment',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        const regId = parsePositiveInt(req.params.regId);
        if (!eventId || !regId) {
          res.status(400).json({ error: 'Invalid event or registration ID.' });
          return;
        }

        const { action, remarks } = req.body as { action?: string; remarks?: string };
        if (action !== 'APPROVE' && action !== 'REJECT') {
          res.status(400).json({ error: 'Action must be APPROVE or REJECT.' });
          return;
        }

        const [reg] = await db
          .select()
          .from(eventRegistrations)
          .where(and(eq(eventRegistrations.id, regId), eq(eventRegistrations.eventId, eventId)))
          .limit(1);

        if (!reg) {
          res.status(404).json({ error: 'Registration application not found.' });
          return;
        }

        const now = new Date();
        const trimmedRemarks = typeof remarks === 'string' && remarks.trim() ? remarks.trim() : null;

        if (action === 'APPROVE') {
          const [updated] = await db
            .update(eventRegistrations)
            .set({
              paymentStatus: 'PAID',
              status: 'REGISTERED',
              verifiedByUserId: req.authUser!.id,
              verifiedAt: now,
              adminRemarks: trimmedRemarks,
              updatedAt: now,
            })
            .where(eq(eventRegistrations.id, reg.id))
            .returning();

          await db
            .insert(eventEligibleStudents)
            .values({
              eventId,
              userId: reg.userId,
              studentName: reg.studentName,
              email: reg.email.toLowerCase(),
              registerNumber: reg.registerNumber,
              department: reg.department,
              year: reg.year,
              section: reg.section,
              source: 'self_registration',
              customResponsesJson: reg.customResponsesJson || '{}',
              paymentStatus: 'PAID',
              paymentReference: reg.paymentTransactionId,
            })
            .onConflictDoUpdate({
              target: [eventEligibleStudents.eventId, eventEligibleStudents.email],
              set: {
                paymentStatus: 'PAID',
                paymentReference: reg.paymentTransactionId,
                customResponsesJson: reg.customResponsesJson || '{}',
              },
            });

          await logAudit(
            { id: req.authUser!.id, email: req.authUser!.email },
            'PAYMENT_VERIFIED_APPROVED',
            'event',
            eventId,
            `Verified payment (ref: ${reg.paymentTransactionId || 'manual'}) and enrolled ${reg.email}.`,
          );

          res.json({ registration: updated });
          return;
        }

        const [rejected] = await db
          .update(eventRegistrations)
          .set({
            paymentStatus: 'REJECTED',
            status: 'REJECTED',
            verifiedByUserId: req.authUser!.id,
            verifiedAt: now,
            adminRemarks: trimmedRemarks || 'Payment verification failed. Please verify transaction ID.',
            updatedAt: now,
          })
          .where(eq(eventRegistrations.id, reg.id))
          .returning();

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'PAYMENT_VERIFIED_REJECTED',
          'event',
          eventId,
          `Rejected payment verification for ${reg.email}: ${trimmedRemarks || 'Invalid proof'}.`,
        );

        res.json({ registration: rejected });
      } catch (error) {
        console.error('Payment verification failed:', error);
        res.status(500).json({ error: 'Failed to update payment verification status.' });
      }
    },
  );

  // Optional automated payment gateway webhook for instant success verification
  router.post('/webhooks/payment/:eventId', async (req: Request, res: Response) => {
    try {
      const eventId = parsePositiveInt(req.params.eventId);
      if (!eventId) {
        res.status(400).json({ error: 'Invalid event ID.' });
        return;
      }

      const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
      if (!ev || !ev.paymentWebhookSecret) {
        res.status(503).json({ error: 'Automated payment webhook is not configured for this event.' });
        return;
      }

      const provided = String(
        req.headers['x-payment-secret'] || req.headers.authorization?.replace(/^Bearer\s+/i, '') || '',
      ).trim();
      const providedBuf = Buffer.from(provided);
      const expectedBuf = Buffer.from(ev.paymentWebhookSecret);
      if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
        res.status(401).json({ error: 'Invalid payment webhook secret.' });
        return;
      }

      const { email, transactionId, status } = req.body as {
        email?: string;
        transactionId?: string;
        status?: string;
      };
      const normalizedEmail = (email || '').trim().toLowerCase();
      if (!isValidEmail(normalizedEmail)) {
        res.status(400).json({ error: 'Valid payer email is required.' });
        return;
      }

      const normalizedStatus = String(status || '').trim().toLowerCase();
      const isPaid =
        normalizedStatus === 'paid' ||
        normalizedStatus === 'success' ||
        normalizedStatus === 'captured';
      if (!isPaid) {
        res.json({ ok: true, ignored: true });
        return;
      }

      const [reg] = await db
        .select()
        .from(eventRegistrations)
        .where(
          and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.email, normalizedEmail)),
        )
        .limit(1);

      const now = new Date();
      const refId = (transactionId || '').trim() || `WEBHOOK_${Date.now()}`;

      if (reg) {
        await db
          .update(eventRegistrations)
          .set({
            paymentStatus: 'PAID',
            paymentTransactionId: refId,
            status: 'REGISTERED',
            verifiedAt: now,
            adminRemarks: 'Auto-verified via payment webhook.',
            updatedAt: now,
          })
          .where(eq(eventRegistrations.id, reg.id));

        await db
          .insert(eventEligibleStudents)
          .values({
            eventId,
            userId: reg.userId,
            studentName: reg.studentName,
            email: normalizedEmail,
            registerNumber: reg.registerNumber,
            department: reg.department,
            year: reg.year,
            section: reg.section,
            source: 'self_registration',
            customResponsesJson: reg.customResponsesJson || '{}',
            paymentStatus: 'PAID',
            paymentReference: refId,
          })
          .onConflictDoUpdate({
            target: [eventEligibleStudents.eventId, eventEligibleStudents.email],
            set: { paymentStatus: 'PAID', paymentReference: refId },
          });
      }

      await logAudit(
        { id: null, email: normalizedEmail },
        'PAYMENT_WEBHOOK_VERIFIED',
        'event',
        eventId,
        `Automated payment webhook marked ${normalizedEmail} as PAID (ref: ${refId}).`,
      );

      res.json({ ok: true, email: normalizedEmail, paymentStatus: 'PAID' });
    } catch (error) {
      console.error('Payment webhook failed:', error);
      res.status(500).json({ error: 'Payment webhook processing failed.' });
    }
  });

  // ---------------------------------------------------------------------------
  // D. POST-EVENT PARTICIPANT FEEDBACK
  // ---------------------------------------------------------------------------

  router.post(
    '/student/events/:id/feedback',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }

        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }
        if (ev.feedbackEnabled === false) {
          res.status(400).json({ error: 'Feedback collection is disabled for this event.' });
          return;
        }

        const lifecycle = getEventLifecycleState(ev);
        if (lifecycle !== 'COMPLETED') {
          res.status(400).json({
            error: 'Event feedback opens once the event finishes.',
          });
          return;
        }

        const studentEmail = req.authUser!.email.toLowerCase();
        const [enrollment] = await db
          .select()
          .from(eventEligibleStudents)
          .where(
            and(
              eq(eventEligibleStudents.eventId, eventId),
              eq(eventEligibleStudents.email, studentEmail),
            ),
          )
          .limit(1);

        if (!enrollment) {
          res.status(403).json({ error: 'Only enrolled event participants can submit feedback.' });
          return;
        }

        const { overallRating, comments, answers } = req.body as {
          overallRating?: number;
          comments?: string;
          answers?: Record<string, string>;
        };
        const rating = Number(overallRating);
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
          res.status(400).json({ error: 'Please choose an overall rating from 1 to 5.' });
          return;
        }

        const fbQuestions = safeParseFeedbackQuestions(ev.feedbackQuestionsJson);
        const rawAnswers =
          typeof answers === 'object' && answers !== null && !Array.isArray(answers) ? answers : {};
        const cleanAnswers: Record<string, string> = {};
        for (const q of fbQuestions) {
          const val = rawAnswers[q.id] !== undefined ? String(rawAnswers[q.id]).trim() : '';
          if (q.required && !val) {
            res.status(400).json({ error: `Please answer required feedback question: "${q.label}".` });
            return;
          }
          if (val) cleanAnswers[q.id] = val.slice(0, 1000);
        }

        const trimmedComment = typeof comments === 'string' ? comments.trim().slice(0, 2000) : '';
        const [saved] = await db
          .insert(eventFeedback)
          .values({
            eventId,
            eligibleStudentId: enrollment.id,
            userId: req.authUser!.id,
            studentEmail,
            studentName: enrollment.studentName,
            overallRating: rating,
            comments: trimmedComment,
            answersJson: JSON.stringify(cleanAnswers),
            submittedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [eventFeedback.eventId, eventFeedback.eligibleStudentId],
            set: {
              overallRating: rating,
              comments: trimmedComment,
              answersJson: JSON.stringify(cleanAnswers),
              submittedAt: new Date(),
            },
          })
          .returning();

        res.status(201).json({ feedback: saved });
      } catch (error) {
        console.error('Submit feedback failed:', error);
        res.status(500).json({ error: 'Failed to submit event feedback.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // E. CERTIFICATES (TEMPLATE UPLOAD, GEMINI/MANUAL PLACEMENT, PRESENT-ONLY ISSUE)
  // ---------------------------------------------------------------------------

  router.put(
    '/admin/events/:id/certificate/template',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }
        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }

        const { templateDataUrl, layout } = req.body as {
          templateDataUrl?: string;
          layout?: Partial<CertificateNameLayout>;
        };
        if (typeof templateDataUrl !== 'string' || !templateDataUrl.trim()) {
          res.status(400).json({ error: 'Certificate template PNG or JPG upload is required.' });
          return;
        }

        const parsed = parseCertificateTemplateDataUrl(templateDataUrl);
        const normalizedLayout = normalizeCertificateLayout(
          layout ?? safeParseCertificateLayout(ev.certificateNameLayoutJson),
        );

        await db
          .update(events)
          .set({
            certificateTemplateDataUrl: `data:${parsed.mime};base64,${parsed.base64}`,
            certificateTemplateMime: parsed.mime,
            certificateNameLayoutJson: JSON.stringify(normalizedLayout),
            updatedAt: new Date(),
          })
          .where(eq(events.id, eventId));

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'CERTIFICATE_TEMPLATE_UPLOADED',
          'event',
          eventId,
          `Uploaded ${parsed.mime} certificate template (${Math.round(parsed.buffer.length / 1024)} KB).`,
        );

        try {
          await autoPrepareCertificatesForEvent(eventId, req.authUser!.id);
        } catch (prepErr) {
          console.error('Auto-prepare certificates after template upload failed:', prepErr);
        }

        res.json({
          saved: true,
          mime: parsed.mime,
          layout: normalizedLayout,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Unable to save certificate template.';
        res.status(400).json({ error: msg });
      }
    },
  );

  router.put(
    '/admin/events/:id/certificate/layout',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }
        const body = req.body as Partial<CertificateNameLayout>;
        const normalized = normalizeCertificateLayout({
          ...body,
          detectedBy: body?.detectedBy === 'gemini' ? 'gemini' : 'manual',
        });

        const [updated] = await db
          .update(events)
          .set({
            certificateNameLayoutJson: JSON.stringify(normalized),
            updatedAt: new Date(),
          })
          .where(eq(events.id, eventId))
          .returning({ id: events.id });

        if (!updated) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }

        try {
          await autoPrepareCertificatesForEvent(eventId, req.authUser!.id);
        } catch (prepErr) {
          console.error('Auto-prepare certificates after layout save failed:', prepErr);
        }

        res.json({ layout: normalized });
      } catch (error) {
        console.error('Save certificate layout failed:', error);
        res.status(500).json({ error: 'Failed to save certificate name placement.' });
      }
    },
  );

  router.post(
    '/admin/events/:id/certificate/detect-slot',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }
        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }
        const bodyUrl = (req.body as { templateDataUrl?: string }).templateDataUrl;
        const sourceUrl = bodyUrl || ev.certificateTemplateDataUrl;
        if (!sourceUrl) {
          res.status(400).json({ error: 'Upload a certificate template image first.' });
          return;
        }

        const parsed = parseCertificateTemplateDataUrl(sourceUrl);
        const result = await detectCertificateNameSlotWithGemini({
          base64Data: parsed.base64,
          mimeType: parsed.mime,
        });

        await db
          .update(events)
          .set({
            certificateNameLayoutJson: JSON.stringify(result.layout),
            updatedAt: new Date(),
          })
          .where(eq(events.id, eventId));

        try {
          await autoPrepareCertificatesForEvent(eventId, req.authUser!.id);
        } catch (prepErr) {
          console.error('Auto-prepare certificates after slot detection failed:', prepErr);
        }

        res.json(result);
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : 'Unable to auto-detect certificate name box.';
        res.status(502).json({ error: msg });
      }
    },
  );

  router.post(
    '/admin/events/:id/certificate/preview',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }
        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev || !ev.certificateTemplateDataUrl) {
          res.status(400).json({ error: 'Upload a certificate template image first.' });
          return;
        }

        const { recipientName, layout } = req.body as {
          recipientName?: string;
          layout?: Partial<CertificateNameLayout>;
        };
        const pdf = await generateCertificatePdfBuffer({
          templateDataUrl: ev.certificateTemplateDataUrl,
          recipientName: recipientName?.trim() || 'Rahul Sharma',
          certificateNumber: `PREVIEW-EVT${eventId}`,
          layout: layout ?? safeParseCertificateLayout(ev.certificateNameLayoutJson),
        });

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="Certificate_Preview_Event_${eventId}.pdf"`);
        res.send(pdf);
      } catch (error) {
        console.error('Certificate preview failed:', error);
        res.status(500).json({ error: 'Failed to generate certificate preview.' });
      }
    },
  );

  router.post(
    '/admin/events/:id/certificate/issue',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }

        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }
        if (!ev.certificateTemplateDataUrl) {
          res.status(400).json({
            error: 'Please upload a certificate template image before issuing certificates.',
          });
          return;
        }

        const {
          eligibleStudentIds,
          sendEmail = true,
          onlyUnsent,
          allowResend = false,
          layout: submittedLayout,
        } = (req.body || {}) as {
          eligibleStudentIds?: number[];
          sendEmail?: boolean;
          onlyUnsent?: boolean;
          allowResend?: boolean;
          layout?: Partial<CertificateNameLayout>;
        };

        const eligible = await db
          .select()
          .from(eventEligibleStudents)
          .where(eq(eventEligibleStudents.eventId, eventId));
        const presentRecords = await db
          .select({ eligibleStudentId: attendanceRecords.eligibleStudentId })
          .from(attendanceRecords)
          .where(
            and(eq(attendanceRecords.eventId, eventId), eq(attendanceRecords.status, 'PRESENT')),
          );
        const presentStudentIds = new Set(presentRecords.map((r) => r.eligibleStudentId));

        const targetSet =
          Array.isArray(eligibleStudentIds) && eligibleStudentIds.length > 0
            ? new Set(eligibleStudentIds.map(Number))
            : null;

        const requested = targetSet ? eligible.filter((s) => targetSet.has(s.id)) : eligible;
        const attendedTargets = requested.filter((s) => presentStudentIds.has(s.id));
        const skippedNonAttended = requested.length - attendedTargets.length;

        if (attendedTargets.length === 0) {
          res.status(400).json({
            error:
              'No attended (PRESENT) participants matched. Certificates can only be issued to students who attended.',
          });
          return;
        }

        const existingCerts = await db
          .select()
          .from(eventCertificates)
          .where(eq(eventCertificates.eventId, eventId));
        const existingByStudentId = new Map(existingCerts.map((c) => [c.eligibleStudentId, c]));

        // "Send to All" (no explicit IDs) skips already-sent recipients by default unless allowResend=true
        const shouldSkipAlreadySent =
          Boolean(sendEmail) &&
          !allowResend &&
          (onlyUnsent === true || targetSet === null);

        const targetsToProcess = shouldSkipAlreadySent
          ? attendedTargets.filter((s) => !existingByStudentId.get(s.id)?.emailedAt)
          : attendedTargets;
        const skippedAlreadySent = attendedTargets.length - targetsToProcess.length;

        const layout = submittedLayout
          ? normalizeCertificateLayout(submittedLayout)
          : safeParseCertificateLayout(ev.certificateNameLayoutJson);

        if (submittedLayout) {
          await db
            .update(events)
            .set({
              certificateNameLayoutJson: JSON.stringify(layout),
              updatedAt: new Date(),
            })
            .where(eq(events.id, eventId));
        }

        if (targetsToProcess.length === 0) {
          res.json({
            issuedCount: 0,
            skippedNonAttended,
            skippedAlreadySent,
            emailedCount: 0,
            emailFailedCount: 0,
            emailErrorSample: null,
            certificates: [],
          });
          return;
        }

        const appUrl = getAppUrl(req);
        const issuedMap = new Map<number, typeof eventCertificates.$inferSelect>();
        const pdfJobs: Array<{
          student: (typeof attendedTargets)[number];
          certificateNumber: string;
          normalizedEmail: string;
          pdfBuffer: Buffer;
        }> = [];

        // Step 1: Render personalized PDFs and persist all Portal certificates (marking active sends as 'SENDING')
        // before attempting SMTP delivery so network/SMTP hiccups can never block portal issuance.
        for (const student of targetsToProcess) {
          const certificateNumber = buildCertificateNumber(eventId, student.id);
          const normalizedEmail = student.email.trim().toLowerCase();
          const pdfBuffer = await generateCertificatePdfBuffer({
            templateDataUrl: ev.certificateTemplateDataUrl,
            recipientName: student.studentName,
            certificateNumber,
            layout,
          });

          const [saved] = await db
            .insert(eventCertificates)
            .values({
              eventId,
              eligibleStudentId: student.id,
              userId: student.userId,
              recipientName: student.studentName,
              recipientEmail: normalizedEmail,
              certificateNumber,
              issuedByUserId: req.authUser!.id,
              issuedAt: new Date(),
              deliveryMode: sendEmail ? 'SENDING' : 'PORTAL_ONLY',
            })
            .onConflictDoUpdate({
              target: [eventCertificates.eventId, eventCertificates.eligibleStudentId],
              set: {
                userId: student.userId,
                recipientName: student.studentName,
                recipientEmail: normalizedEmail,
                issuedByUserId: req.authUser!.id,
                issuedAt: new Date(),
                ...(sendEmail ? { deliveryMode: 'SENDING', emailError: null } : {}),
              },
            })
            .returning();

          if (saved) issuedMap.set(student.id, saved);
          pdfJobs.push({ student, certificateNumber, normalizedEmail, pdfBuffer });
        }

        let emailedCount = 0;
        let emailFailedCount = 0;
        let emailErrorSample: string | null = null;

        // Step 2: Dispatch individual emails + notices (bounded concurrency, timeout-protected)
        if (sendEmail && pdfJobs.length > 0) {
          const sharedMailer = await resolveMailer({
            pool: pdfJobs.length > 1 && !process.env['VERCEL'],
          });
          try {
            const CHUNK_SIZE = 4;
            for (let i = 0; i < pdfJobs.length; i += CHUNK_SIZE) {
              const chunk = pdfJobs.slice(i, i + CHUNK_SIZE);
              await Promise.all(
                chunk.map(async (job) => {
                  const prevCert = existingByStudentId.get(job.student.id);
                  let deliveryMode: 'SMTP' | 'INTERNAL_OUTBOX' = 'INTERNAL_OUTBOX';
                  let emailedAt: Date | null = prevCert?.emailedAt ?? null;
                  let emailError: string | null = null;

                  try {
                    const mailResult = await sendCertificateEmail({
                      eventId,
                      eligibleStudentId: job.student.id,
                      recipientName: job.student.studentName,
                      recipientEmail: job.normalizedEmail,
                      eventTitle: ev.title,
                      certificateNumber: job.certificateNumber,
                      pdfBuffer: job.pdfBuffer,
                      appUrl,
                      createdByUserId: req.authUser!.id,
                      mailer: sharedMailer,
                    });
                    deliveryMode = mailResult.deliveryMode;
                    if (mailResult.status === 'SENT') {
                      emailedAt = new Date();
                      emailedCount++;
                    } else {
                      emailError = mailResult.errorMessage || 'SMTP delivery failed.';
                      if (!emailErrorSample) emailErrorSample = emailError;
                      emailFailedCount++;
                    }
                  } catch (err) {
                    emailError = err instanceof Error ? err.message : 'Email delivery error.';
                    if (!emailErrorSample) emailErrorSample = emailError;
                    emailFailedCount++;
                  }

                  const [updatedCert] = await db
                    .update(eventCertificates)
                    .set({
                      deliveryMode,
                      emailedAt,
                      emailError,
                    })
                    .where(
                      and(
                        eq(eventCertificates.eventId, eventId),
                        eq(eventCertificates.eligibleStudentId, job.student.id),
                      ),
                    )
                    .returning();

                  if (updatedCert) {
                    issuedMap.set(job.student.id, updatedCert);
                  }
                }),
              );
            }
          } finally {
            if (sharedMailer) {
              try {
                sharedMailer.transporter.close();
              } catch {
                // Ignore transport close errors
              }
            }
          }
        }

        const issuedRows = Array.from(issuedMap.values());

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'CERTIFICATES_ISSUED',
          'event',
          eventId,
          `Issued ${issuedRows.length} certificates to attended participants (skipped ${skippedNonAttended} non-attended, ${skippedAlreadySent} already sent). Emailed: ${emailedCount}.`,
        );

        res.json({
          issuedCount: issuedRows.length,
          skippedNonAttended,
          skippedAlreadySent,
          emailedCount,
          emailFailedCount,
          emailErrorSample,
          certificates: issuedRows,
        });
      } catch (error) {
        console.error('Issue certificates failed:', error);
        res.status(500).json({ error: 'Failed to generate and issue certificates.' });
      }
    },
  );

  // Direct signed certificate PDF download endpoint for email links (verifies HMAC + PRESENT attendance)
  router.get('/certificates/download', async (req: Request, res: Response) => {
    try {
      const token = String(req.query.token || '').trim();
      const claims = verifyCertificateDownloadToken(token);
      if (!claims) {
        res.status(403).json({
          error:
            'Invalid or expired certificate download link. Please sign in to CampusPulse to download your certificate.',
        });
        return;
      }

      const [ev] = await db
        .select()
        .from(events)
        .where(eq(events.id, claims.eventId))
        .limit(1);
      if (!ev || !ev.certificateTemplateDataUrl) {
        res.status(404).json({ error: 'Certificate template is not configured for this event.' });
        return;
      }

      const [enrollment] = await db
        .select()
        .from(eventEligibleStudents)
        .where(
          and(
            eq(eventEligibleStudents.id, claims.eligibleStudentId),
            eq(eventEligibleStudents.eventId, claims.eventId),
            sql`lower(${eventEligibleStudents.email}) = ${claims.email}`,
          ),
        )
        .limit(1);

      if (!enrollment) {
        res.status(403).json({ error: 'Certificate recipient record not found.' });
        return;
      }

      const [presentRec] = await db
        .select({ id: attendanceRecords.id })
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.eventId, claims.eventId),
            eq(attendanceRecords.eligibleStudentId, enrollment.id),
            eq(attendanceRecords.status, 'PRESENT'),
          ),
        )
        .limit(1);

      if (!presentRec) {
        res.status(403).json({
          error: 'Certificates are available only to participants who attended the event.',
        });
        return;
      }

      const [cert] = await db
        .select()
        .from(eventCertificates)
        .where(
          and(
            eq(eventCertificates.eventId, claims.eventId),
            eq(eventCertificates.eligibleStudentId, enrollment.id),
          ),
        )
        .limit(1);

      if (!cert) {
        res.status(404).json({
          error: 'This certificate has not been issued by the event administrator yet.',
        });
        return;
      }

      const pdfBuffer = await generateCertificatePdfBuffer({
        templateDataUrl: ev.certificateTemplateDataUrl,
        recipientName: cert.recipientName || enrollment.studentName,
        certificateNumber: cert.certificateNumber,
        layout: safeParseCertificateLayout(ev.certificateNameLayoutJson),
      });

      const safeSlug =
        (cert.recipientName || enrollment.studentName)
          .trim()
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .slice(0, 40) || 'Participant';

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeSlug}_Certificate_${cert.certificateNumber}.pdf"`,
      );
      res.send(pdfBuffer);
    } catch (error) {
      console.error('Signed certificate download failed:', error);
      res.status(500).json({ error: 'Failed to generate certificate download.' });
    }
  });

  router.get(
    '/student/events/:id/certificate',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }

        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev || !ev.certificateTemplateDataUrl) {
          res.status(404).json({ error: 'Certificate template is not configured for this event.' });
          return;
        }

        const studentEmail = req.authUser!.email.trim().toLowerCase();
        const [enrollment] = await db
          .select()
          .from(eventEligibleStudents)
          .where(
            and(
              eq(eventEligibleStudents.eventId, eventId),
              sql`lower(${eventEligibleStudents.email}) = ${studentEmail}`,
            ),
          )
          .limit(1);

        if (!enrollment) {
          res.status(403).json({ error: 'You are not enrolled in this event.' });
          return;
        }

        // Strict verification: only attended participants can download certificates
        const [presentRec] = await db
          .select({ id: attendanceRecords.id })
          .from(attendanceRecords)
          .where(
            and(
              eq(attendanceRecords.eventId, eventId),
              eq(attendanceRecords.eligibleStudentId, enrollment.id),
              eq(attendanceRecords.status, 'PRESENT'),
            ),
          )
          .limit(1);

        if (!presentRec) {
          res.status(403).json({
            error: 'Certificates are available only to participants who attended the event.',
          });
          return;
        }

        const [cert] = await db
          .select()
          .from(eventCertificates)
          .where(
            and(
              eq(eventCertificates.eventId, eventId),
              eq(eventCertificates.eligibleStudentId, enrollment.id),
            ),
          )
          .limit(1);

        if (!cert) {
          res.status(404).json({
            error: 'Your certificate has not been issued by the event administrator yet.',
          });
          return;
        }

        const pdfBuffer = await generateCertificatePdfBuffer({
          templateDataUrl: ev.certificateTemplateDataUrl,
          recipientName: cert.recipientName || enrollment.studentName,
          certificateNumber: cert.certificateNumber,
          layout: safeParseCertificateLayout(ev.certificateNameLayoutJson),
        });

        const safeSlug =
          enrollment.studentName
            .trim()
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .slice(0, 40) || 'Participant';

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeSlug}_Certificate_${cert.certificateNumber}.pdf"`,
        );
        res.send(pdfBuffer);
      } catch (error) {
        console.error('Download certificate failed:', error);
        res.status(500).json({ error: 'Failed to generate certificate download.' });
      }
    },
  );

  return router;
}
