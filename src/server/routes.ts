import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { and, asc, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import Papa from 'papaparse';
import { db } from '../db/index.ts';
import {
  absenteeResponses,
  attendanceAttempts,
  attendanceModifications,
  attendanceRecords,
  attendanceSessions,
  auditLogs,
  emailLogs,
  eventCertificates,
  eventEligibleStudents,
  eventFeedback,
  eventRegistrations,
  events,
  mailSettings,
  users,
} from '../db/schema.ts';
import {
  clearSessionCookie,
  ensureAdminElevation,
  hashPassword,
  isConfiguredAdminEmail,
  linkPendingRecordsToUser,
  requireAdmin,
  requireAuth,
  requireMainAdmin,
  setSessionCookie,
  signSessionToken,
  toAuthUser,
  verifyPassword,
  type AuthRequest,
} from './auth.ts';
import { encryptSecret, hasPersistentEncryptionKey } from './crypto.ts';
import { generateEmailDraftWithGemini } from './gemini.ts';
import {
  buildReferenceCode,
  buildStudentEmailActionLink,
  getPublicMailSettings,
  parseAndProcessInboundReply,
  processQueuedEmails,
  processScheduledReminders,
  retryEmailLog,
  sendPersonalizedEmailBatch,
  sendSmtpTestEmail,
  type OutboundEmailItem,
} from './email.ts';
import type { AdminAccountItem } from '../types/index.ts';
import { generateEventAttendanceWorkbook, parseSpreadsheetBuffer } from './excel.ts';
import { createHackathonRouter } from './hackathonRoutes.ts';
import {
  autoPrepareCertificateForPresentStudent,
  ensureEventSessions,
  ensureUnclaimedUsersForRoster,
  getStudentSignupPolicy,
  logAudit,
  parseCustomResponseJson,
  parsePositiveInt,
  resolveEventSchedule,
  resolveEventWindowWithSessions,
  sanitizeCustomQuestionsInput,
  sanitizeFeedbackQuestionsInput,
  serializeEventBase,
  serializeWindowForSession,
  validateCustomResponses,
  validatePaymentLinkUrl,
} from './hackathonHelpers.ts';
import { isValidCoordinate, validateAttendanceGeofence } from '../utils/geo.ts';
import {
  buildAttendanceExcelFilename,
  computeEventStats,
  getAttendanceWindowState,
  getEventLifecycleState,
  getRegistrationWindowState,
  resolveStudentAttendanceStatus,
  safeParseCustomQuestions,
  safeParseFeedbackQuestions,
  safeParseStringRecord,
} from '../utils/attendance.ts';
import {
  buildSafeGoogleSheetsCsvUrl,
  isValidEmail,
  parseAndValidateStudentRows,
  type RawSpreadsheetRow,
} from '../utils/spreadsheet.ts';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max upload
  fileFilter: (_req, file, cb) => {
    const lower = file.originalname.toLowerCase();
    if (lower.endsWith('.xlsx') || lower.endsWith('.csv')) {
      cb(null, true);
    } else {
      cb(new Error('Only .xlsx and .csv files are permitted.'));
    }
  },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please wait a few minutes.' },
});

const attendanceLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attendance check-in attempts. Please wait briefly and try again.' },
});

const emailLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Rate limit exceeded for email automation. Please wait shortly.' },
});

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function getAppUrl(req: Request): string {
  if (process.env['APP_URL']) return process.env['APP_URL'];
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function toAdminAccountItem(row: typeof users.$inferSelect): AdminAccountItem {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    isMainAdmin: row.isMainAdmin,
    isActive: row.isActive,
    mustChangePassword: row.mustChangePassword,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createApiRouter(): Router {
  const router = Router();

  // Prevent browser/proxy HTTP caching of dynamic authenticated JSON responses
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Vary', 'Cookie, Authorization');
    next();
  });

  router.use(createHackathonRouter());

  // ---------------------------------------------------------------------------
  // 1. AUTHENTICATION & ACCOUNT ROUTES
  // ---------------------------------------------------------------------------

  router.get('/auth/bootstrap-status', async (_req: Request, res: Response) => {
    try {
      const admins = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.role, 'admin'))
        .limit(1);
      const hasLocalAdmin = admins.length > 0;
      const studentSignupPolicy = await getStudentSignupPolicy();
      res.json({ hasLocalAdmin, studentSignupPolicy });
    } catch (error) {
      console.error('Bootstrap status failed:', error);
      res.status(500).json({ error: 'Failed to inspect initialization status.' });
    }
  });

  // One-time first-run Admin Claim (locks itself once any administrator account exists)
  router.post('/auth/claim-admin', authLimiter, async (req: Request, res: Response) => {
    try {
      const { name, email, password, setupSecret } = req.body as {
        name?: string;
        email?: string;
        password?: string;
        setupSecret?: string;
      };

      const requiredSecret = process.env['ADMIN_SETUP_SECRET']?.trim();
      if (requiredSecret) {
        const provided = Buffer.from(String(setupSecret || ''));
        const expected = Buffer.from(requiredSecret);
        if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
          res.status(403).json({ error: 'Valid administrator setup secret is required.' });
          return;
        }
      }

      const existingAdmins = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.role, 'admin'))
        .limit(1);

      if (existingAdmins.length > 0) {
        res.status(403).json({
          error: 'An institutional administrator account already exists. Please sign in.',
        });
        return;
      }

      const trimmedName = (name || '').trim();
      const normalizedEmail = (email || '').trim().toLowerCase();
      if (!trimmedName || !isValidEmail(normalizedEmail)) {
        res.status(400).json({ error: 'Please provide a valid administrator name and email.' });
        return;
      }
      if (!password || password.length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters long.' });
        return;
      }

      const existingEmailUser = await db
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      if (existingEmailUser[0]) {
        res.status(409).json({
          error: 'An account with this email already exists and cannot be overwritten via admin setup.',
        });
        return;
      }

      const passwordHash = hashPassword(password);
      const uid = `local:${crypto.randomUUID()}`;

      const [adminRow] = await db
        .insert(users)
        .values({
          uid,
          email: normalizedEmail,
          name: trimmedName,
          role: 'admin',
          isMainAdmin: true,
          isActive: true,
          mustChangePassword: false,
          passwordHash,
          emailVerified: true,
        })
        .returning();

      const authUser = toAuthUser(adminRow);
      const token = signSessionToken(authUser);
      setSessionCookie(req, res, token);
      await logAudit(
        { id: authUser.id, email: authUser.email },
        'ADMIN_ACCOUNT_CLAIMED',
        'user',
        authUser.id,
        'Initial administrator credentials configured.',
      );

      res.status(201).json({ token, user: authUser });
    } catch (error) {
      console.error('Admin claim failed:', error);
      res.status(500).json({ error: 'Unable to claim administrator account.' });
    }
  });

  // Student self-registration (strictly enforces role = 'student')
  router.post('/auth/register', authLimiter, async (req: Request, res: Response) => {
    try {
      const { name, email, password, registerNumber, department, year, section } = req.body as {
        name?: string;
        email?: string;
        password?: string;
        registerNumber?: string;
        department?: string;
        year?: string;
        section?: string;
      };

      const trimmedName = (name || '').trim();
      const normalizedEmail = (email || '').trim().toLowerCase();

      if (!trimmedName || trimmedName.length < 2) {
        res.status(400).json({ error: 'Please enter your full name.' });
        return;
      }
      if (!isValidEmail(normalizedEmail)) {
        res.status(400).json({ error: 'Please enter a valid college email address.' });
        return;
      }
      if (!password || password.length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters long.' });
        return;
      }

      const existing = await db
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      let registeredUser: typeof users.$inferSelect;

      if (existing[0]) {
        const isUnclaimedInvite =
          existing[0].uid.startsWith('invited:') &&
          !existing[0].passwordHash &&
          existing[0].role === 'student';

        if (!isUnclaimedInvite) {
          res.status(409).json({
            error: 'An account with this email already exists. Please sign in instead.',
          });
          return;
        }

        // Uploaded/pre-invited student claiming their account and setting their own password
        const [claimed] = await db
          .update(users)
          .set({
            uid: `local:${crypto.randomUUID()}`,
            name: trimmedName,
            passwordHash: hashPassword(password),
            registerNumber: registerNumber?.trim() || existing[0].registerNumber,
            department: department?.trim() || existing[0].department,
            year: year?.trim() || existing[0].year,
            section: section?.trim() || existing[0].section,
            emailVerified: true,
          })
          .where(eq(users.id, existing[0].id))
          .returning();

        registeredUser = claimed;
      } else {
        const signupPolicy = await getStudentSignupPolicy();
        if (signupPolicy === 'uploaded_only') {
          const [invitedOnRoster] = await db
            .select({ id: eventEligibleStudents.id })
            .from(eventEligibleStudents)
            .where(eq(eventEligibleStudents.email, normalizedEmail))
            .limit(1);
          if (!invitedOnRoster) {
            res.status(403).json({
              error:
                'Sign-up is currently restricted to students added by an event administrator. Please enter the college email uploaded by your coordinator.',
            });
            return;
          }
        }

        const [created] = await db
          .insert(users)
          .values({
            uid: `local:${crypto.randomUUID()}`,
            email: normalizedEmail,
            name: trimmedName,
            role: 'student',
            passwordHash: hashPassword(password),
            registerNumber: registerNumber?.trim() || null,
            department: department?.trim() || null,
            year: year?.trim() || null,
            section: section?.trim() || null,
            emailVerified: true,
          })
          .returning();
        registeredUser = created;
      }

      // Link any pre-imported eligible event rows, responses, registrations, feedback & certificates
      await linkPendingRecordsToUser(registeredUser.id, normalizedEmail);

      const authUser = toAuthUser(registeredUser);
      const token = signSessionToken(authUser);
      setSessionCookie(req, res, token);

      res.status(201).json({ token, user: authUser });
    } catch (error) {
      console.error('Student registration failed:', error);
      res.status(500).json({ error: 'Registration failed. Please try again.' });
    }
  });

  // College email + password sign in
  router.post('/auth/login', authLimiter, async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      const normalizedEmail = (email || '').trim().toLowerCase();
      if (!normalizedEmail || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }

      const rows = await db
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      const userRow = rows[0];
      if (!userRow || !userRow.passwordHash || !verifyPassword(password, userRow.passwordHash)) {
        res.status(401).json({ error: 'Invalid email address or password.' });
        return;
      }

      if (!userRow.isActive) {
        res.status(403).json({
          error: 'Your account has been deactivated by the Main Administrator.',
        });
        return;
      }

      const syncedUser = await ensureAdminElevation(userRow);
      const authUser = toAuthUser(syncedUser);
      const token = signSessionToken(authUser);
      setSessionCookie(req, res, token);
      res.json({ token, user: authUser });
    } catch (error) {
      console.error('Login failed:', error);
      res.status(500).json({ error: 'Sign in failed. Please try again.' });
    }
  });

  // Exchanges a verified Firebase SSO or active session into a persistent HttpOnly cp_session cookie
  router.post('/auth/session', requireAuth, async (req: AuthRequest, res: Response) => {
    const authUser = req.authUser!;
    const token = signSessionToken(authUser);
    setSessionCookie(req, res, token);
    res.json({ user: authUser });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, async (req: AuthRequest, res: Response) => {
    res.json({ user: req.authUser });
  });

  router.patch('/auth/profile', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const { name, registerNumber, department, year, section } = req.body as {
        name?: string;
        registerNumber?: string;
        department?: string;
        year?: string;
        section?: string;
      };
      if (name !== undefined && name.trim().length < 2) {
        res.status(400).json({ error: 'Name must be at least 2 characters.' });
        return;
      }
      const updatedName = name?.trim() || req.authUser!.name;

      const [updated] = await db
        .update(users)
        .set({
          name: updatedName,
          registerNumber: registerNumber?.trim() || null,
          department: department?.trim() || null,
          year: year?.trim() || null,
          section: section?.trim() || null,
        })
        .where(eq(users.id, req.authUser!.id))
        .returning();

      res.json({ user: toAuthUser(updated) });
    } catch (error) {
      console.error('Profile update failed:', error);
      res.status(500).json({ error: 'Could not update profile.' });
    }
  });

  router.post(
    '/auth/change-password',
    requireAuth,
    authLimiter,
    async (req: AuthRequest, res: Response) => {
      try {
        const { currentPassword, newPassword } = req.body as {
          currentPassword?: string;
          newPassword?: string;
        };

        if (!newPassword || newPassword.length < 8) {
          res.status(400).json({ error: 'New password must be at least 8 characters long.' });
          return;
        }

        const [userRow] = await db
          .select()
          .from(users)
          .where(eq(users.id, req.authUser!.id))
          .limit(1);

        if (!userRow) {
          res.status(404).json({ error: 'Account not found.' });
          return;
        }

        if (!userRow.passwordHash) {
          res.status(400).json({
            error: 'Password changes apply only to email/password accounts. Google sign-in passwords are managed in Google.',
          });
          return;
        }

        if (!currentPassword || !verifyPassword(currentPassword, userRow.passwordHash)) {
          res.status(401).json({ error: 'Current password is incorrect.' });
          return;
        }

        const [updated] = await db
          .update(users)
          .set({
            passwordHash: hashPassword(newPassword),
            mustChangePassword: false,
          })
          .where(eq(users.id, userRow.id))
          .returning();

        const authUser = toAuthUser(updated);
        const token = signSessionToken(authUser);
        setSessionCookie(req, res, token);
        await logAudit(
          { id: authUser.id, email: authUser.email },
          'PASSWORD_CHANGED',
          'user',
          authUser.id,
          'Updated account password.',
        );

        res.json({ token, user: authUser, message: 'Password updated successfully.' });
      } catch (error) {
        console.error('Password change failed:', error);
        res.status(500).json({ error: 'Failed to update password.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 1B. MAIN-ADMIN TEAM & CENTRALIZED INSTITUTIONAL MAIL SETTINGS
  // ---------------------------------------------------------------------------

  router.get(
    '/admin/admins',
    requireAuth,
    requireMainAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const rows = await db
          .select()
          .from(users)
          .where(eq(users.role, 'admin'))
          .orderBy(desc(users.isMainAdmin), users.createdAt);

        res.json({ admins: rows.map(toAdminAccountItem) });
      } catch (error) {
        console.error('List admins failed:', error);
        res.status(500).json({ error: 'Failed to load administrator accounts.' });
      }
    },
  );

  router.post(
    '/admin/admins',
    requireAuth,
    requireMainAdmin,
    authLimiter,
    async (req: AuthRequest, res: Response) => {
      try {
        const { name, email, password, mustChangePassword, grantMainAdmin } = req.body as {
          name?: string;
          email?: string;
          password?: string;
          mustChangePassword?: boolean;
          grantMainAdmin?: boolean;
        };

        const trimmedName = (name || '').trim();
        const normalizedEmail = (email || '').trim().toLowerCase();
        if (trimmedName.length < 2 || !isValidEmail(normalizedEmail)) {
          res.status(400).json({ error: 'Valid administrator name and email are required.' });
          return;
        }
        if (!password || password.length < 8) {
          res.status(400).json({ error: 'Initial password must be at least 8 characters long.' });
          return;
        }

        const existing = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, normalizedEmail))
          .limit(1);

        if (existing[0]) {
          res.status(409).json({ error: 'An account with this email already exists.' });
          return;
        }

        const asMainAdmin = Boolean(grantMainAdmin) || isConfiguredAdminEmail(normalizedEmail);
        const [created] = await db
          .insert(users)
          .values({
            uid: `local:${crypto.randomUUID()}`,
            email: normalizedEmail,
            name: trimmedName,
            role: 'admin',
            isMainAdmin: asMainAdmin,
            mainAdminDemoted: false,
            isActive: true,
            mustChangePassword: mustChangePassword !== false,
            createdByAdminId: req.authUser!.id,
            passwordHash: hashPassword(password),
            emailVerified: true,
          })
          .returning();

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          asMainAdmin ? 'MAIN_ADMIN_CREATED' : 'SUB_ADMIN_CREATED',
          'user',
          created.id,
          `Created ${asMainAdmin ? 'co-main admin' : 'sub-admin'} account for ${created.email}.`,
        );

        res.status(201).json({ admin: toAdminAccountItem(created) });
      } catch (error) {
        console.error('Create sub-admin failed:', error);
        res.status(500).json({ error: 'Failed to create sub-admin account.' });
      }
    },
  );

  router.patch(
    '/admin/admins/:id',
    requireAuth,
    requireMainAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const targetId = parsePositiveInt(req.params.id);
        if (!targetId) {
          res.status(400).json({ error: 'Invalid administrator ID.' });
          return;
        }

        const [target] = await db
          .select()
          .from(users)
          .where(and(eq(users.id, targetId), eq(users.role, 'admin')))
          .limit(1);

        if (!target) {
          res.status(404).json({ error: 'Administrator account not found.' });
          return;
        }

        if (target.isMainAdmin) {
          res.status(400).json({
            error:
              'Demote this Main Admin to Sub-Admin first (while keeping another active Main Admin) before modifying status or credentials here.',
          });
          return;
        }

        const { name, isActive, newPassword, mustChangePassword } = req.body as {
          name?: string;
          isActive?: boolean;
          newPassword?: string;
          mustChangePassword?: boolean;
        };

        const patch: Partial<typeof users.$inferInsert> = {};
        if (name !== undefined) {
          const trimmed = name.trim();
          if (trimmed.length < 2) {
            res.status(400).json({ error: 'Name must be at least 2 characters.' });
            return;
          }
          patch.name = trimmed;
        }
        if (typeof isActive === 'boolean') {
          patch.isActive = isActive;
        }
        if (newPassword !== undefined && newPassword !== '') {
          if (newPassword.length < 8) {
            res.status(400).json({ error: 'Reset password must be at least 8 characters long.' });
            return;
          }
          patch.passwordHash = hashPassword(newPassword);
          patch.mustChangePassword = mustChangePassword !== false;
        }

        if (Object.keys(patch).length === 0) {
          res.status(400).json({ error: 'No updates supplied.' });
          return;
        }

        const [updated] = await db
          .update(users)
          .set(patch)
          .where(eq(users.id, targetId))
          .returning();

        const actions: string[] = [];
        if (patch.name !== undefined) actions.push('renamed');
        if (patch.isActive !== undefined) actions.push(patch.isActive ? 'activated' : 'deactivated');
        if (patch.passwordHash !== undefined) actions.push('password reset');

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'SUB_ADMIN_UPDATED',
          'user',
          targetId,
          `Sub-admin ${updated.email}: ${actions.join(', ')}.`,
        );

        res.json({ admin: toAdminAccountItem(updated) });
      } catch (error) {
        console.error('Update sub-admin failed:', error);
        res.status(500).json({ error: 'Failed to update sub-admin account.' });
      }
    },
  );

  router.post(
    '/admin/admins/:id/main-admin',
    requireAuth,
    requireMainAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const targetId = parsePositiveInt(req.params.id);
        if (!targetId) {
          res.status(400).json({ error: 'Invalid administrator ID.' });
          return;
        }

        const { mode } = req.body as { mode?: 'grant' | 'transfer' | 'demote' };
        if (mode !== 'grant' && mode !== 'transfer' && mode !== 'demote') {
          res.status(400).json({ error: 'Mode must be grant, transfer, or demote.' });
          return;
        }

        const [target] = await db
          .select()
          .from(users)
          .where(and(eq(users.id, targetId), eq(users.role, 'admin')))
          .limit(1);

        if (!target) {
          res.status(404).json({ error: 'Administrator account not found.' });
          return;
        }

        if (mode === 'grant') {
          if (!target.isActive) {
            res.status(400).json({ error: 'Activate this administrator before granting Main Admin access.' });
            return;
          }
          if (target.isMainAdmin) {
            res.status(400).json({ error: 'This administrator already has Main Admin access.' });
            return;
          }

          const [updated] = await db
            .update(users)
            .set({ isMainAdmin: true, mainAdminDemoted: false })
            .where(eq(users.id, targetId))
            .returning();

          await logAudit(
            { id: req.authUser!.id, email: req.authUser!.email },
            'MAIN_ADMIN_GRANTED',
            'user',
            targetId,
            `Granted Co-Main Admin privileges to ${updated.email} while keeping ${req.authUser!.email} as Main Admin.`,
          );

          res.json({ admin: toAdminAccountItem(updated), currentUser: req.authUser });
          return;
        }

        if (mode === 'transfer') {
          if (target.id === req.authUser!.id) {
            res.status(400).json({ error: 'Select another active administrator to transfer Main Admin access to.' });
            return;
          }
          if (!target.isActive) {
            res.status(400).json({ error: 'Activate the target administrator before transferring Main Admin access.' });
            return;
          }

          const result = await db.transaction(async (tx) => {
            const [promoted] = await tx
              .update(users)
              .set({ isMainAdmin: true, mainAdminDemoted: false })
              .where(eq(users.id, targetId))
              .returning();

            const [steppedDown] = await tx
              .update(users)
              .set({ isMainAdmin: false, mainAdminDemoted: true })
              .where(eq(users.id, req.authUser!.id))
              .returning();

            return { promoted, steppedDown };
          });

          await logAudit(
            { id: req.authUser!.id, email: req.authUser!.email },
            'MAIN_ADMIN_TRANSFERRED',
            'user',
            targetId,
            `Transferred Main Admin access to ${result.promoted.email}; ${req.authUser!.email} stepped down to Sub-Admin.`,
          );

          res.json({
            admin: toAdminAccountItem(result.promoted),
            currentUser: toAuthUser(result.steppedDown),
          });
          return;
        }

        // mode === 'demote'
        if (!target.isMainAdmin) {
          res.status(400).json({ error: 'This administrator is already a Sub-Admin.' });
          return;
        }

        const remainingActiveMain = await db
          .select({ id: users.id })
          .from(users)
          .where(
            and(
              eq(users.role, 'admin'),
              eq(users.isMainAdmin, true),
              eq(users.isActive, true),
              ne(users.id, targetId),
            ),
          )
          .limit(1);

        if (remainingActiveMain.length === 0) {
          res.status(400).json({
            error:
              'At least one active Main Administrator must remain. Promote or transfer Main Admin access to another active admin first.',
          });
          return;
        }

        const [demoted] = await db
          .update(users)
          .set({ isMainAdmin: false, mainAdminDemoted: true })
          .where(eq(users.id, targetId))
          .returning();

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'MAIN_ADMIN_DEMOTED',
          'user',
          targetId,
          `Changed ${demoted.email} from Main Admin to Sub-Admin.`,
        );

        res.json({
          admin: toAdminAccountItem(demoted),
          currentUser: demoted.id === req.authUser!.id ? toAuthUser(demoted) : req.authUser,
        });
      } catch (error) {
        console.error('Update main admin privileges failed:', error);
        res.status(500).json({ error: 'Failed to update Main Admin privileges.' });
      }
    },
  );

  router.delete(
    '/admin/admins/:id',
    requireAuth,
    requireMainAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const targetId = parsePositiveInt(req.params.id);
        if (!targetId) {
          res.status(400).json({ error: 'Invalid administrator ID.' });
          return;
        }

        const [target] = await db
          .select()
          .from(users)
          .where(and(eq(users.id, targetId), eq(users.role, 'admin')))
          .limit(1);

        if (!target) {
          res.status(404).json({ error: 'Administrator account not found.' });
          return;
        }

        if (target.isMainAdmin || target.id === req.authUser!.id) {
          res.status(400).json({
            error:
              'Demote this Main Admin to Sub-Admin (while keeping another active Main Admin) before deleting.',
          });
          return;
        }

        await db.delete(users).where(eq(users.id, targetId));
        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'SUB_ADMIN_DELETED',
          'user',
          targetId,
          `Removed sub-admin account ${target.email}.`,
        );

        res.json({ deleted: true, id: targetId });
      } catch (error) {
        console.error('Delete sub-admin failed:', error);
        res.status(500).json({ error: 'Failed to delete sub-admin account.' });
      }
    },
  );

  router.get('/admin/mail-status', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
    try {
      const settings = await getPublicMailSettings();
      res.json({
        configured: settings.configured,
        source: settings.source,
        enabled: settings.enabled,
        smtpUserMasked: settings.smtpUserMasked,
      });
    } catch (error) {
      console.error('Mail status lookup failed:', error);
      res.status(500).json({ error: 'Failed to inspect institutional mail status.' });
    }
  });

  router.get(
    '/admin/mail-settings',
    requireAuth,
    requireMainAdmin,
    async (_req: AuthRequest, res: Response) => {
      try {
        const settings = await getPublicMailSettings();
        res.json({ settings });
      } catch (error) {
        console.error('Mail settings load failed:', error);
        res.status(500).json({ error: 'Failed to load institutional mail settings.' });
      }
    },
  );

  router.put(
    '/admin/mail-settings',
    requireAuth,
    requireMainAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const { smtpHost, smtpPort, smtpUser, smtpPass, smtpFrom, enabled } = req.body as {
          smtpHost?: string;
          smtpPort?: number;
          smtpUser?: string;
          smtpPass?: string;
          smtpFrom?: string;
          enabled?: boolean;
        };

        const existingRows = await db.select().from(mailSettings).limit(1);
        const existing = existingRows[0];

        const resolvedHost = (smtpHost ?? existing?.smtpHost ?? 'smtp.gmail.com').trim();
        if (!resolvedHost) {
          res.status(400).json({ error: 'SMTP host is required (e.g., smtp.gmail.com).' });
          return;
        }

        const resolvedPort = Number(smtpPort ?? existing?.smtpPort ?? 587);
        if (!Number.isInteger(resolvedPort) || resolvedPort < 1 || resolvedPort > 65535) {
          res.status(400).json({ error: 'SMTP port must be between 1 and 65535.' });
          return;
        }

        const resolvedUser = (smtpUser ?? existing?.smtpUser ?? '').trim().toLowerCase();
        if (!isValidEmail(resolvedUser)) {
          res.status(400).json({ error: 'Please provide a valid institutional sender Gmail address.' });
          return;
        }

        const rawPass = typeof smtpPass === 'string' ? smtpPass : '';
        const cleanedPass = resolvedHost.toLowerCase().includes('gmail')
          ? rawPass.replace(/\s+/g, '')
          : rawPass.trim();

        if (!cleanedPass && !existing?.smtpPassEncrypted) {
          res.status(400).json({
            error: 'Gmail App Password (or SMTP password) is required when configuring institutional mail.',
          });
          return;
        }

        if (cleanedPass && !hasPersistentEncryptionKey()) {
          res.status(400).json({
            error:
              'Configure a persistent SESSION_SECRET or MAIL_ENCRYPTION_KEY (16+ chars) in .env before saving encrypted SMTP credentials.',
          });
          return;
        }

        const encryptedPass = cleanedPass
          ? encryptSecret(cleanedPass)
          : existing!.smtpPassEncrypted;
        const resolvedFrom = smtpFrom !== undefined ? smtpFrom.trim() || null : existing?.smtpFrom ?? null;
        const resolvedEnabled = typeof enabled === 'boolean' ? enabled : existing?.enabled ?? true;
        const now = new Date();

        if (existing) {
          await db
            .update(mailSettings)
            .set({
              smtpHost: resolvedHost,
              smtpPort: resolvedPort,
              smtpUser: resolvedUser,
              smtpPassEncrypted: encryptedPass,
              smtpFrom: resolvedFrom,
              enabled: resolvedEnabled,
              updatedByUserId: req.authUser!.id,
              updatedAt: now,
            })
            .where(eq(mailSettings.id, existing.id));
        } else {
          await db.insert(mailSettings).values({
            smtpHost: resolvedHost,
            smtpPort: resolvedPort,
            smtpUser: resolvedUser,
            smtpPassEncrypted: encryptedPass,
            smtpFrom: resolvedFrom,
            enabled: resolvedEnabled,
            updatedByUserId: req.authUser!.id,
            updatedAt: now,
          });
        }

        const publicSettings = await getPublicMailSettings();
        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'MAIL_SETTINGS_UPDATED',
          'mail_settings',
          existing?.id ?? 1,
          `Institutional SMTP ${resolvedEnabled ? 'enabled' : 'disabled'} (${resolvedHost}:${resolvedPort}, ${publicSettings.smtpUserMasked}).`,
        );

        res.json({ settings: publicSettings });
      } catch (error) {
        console.error('Save mail settings failed:', error);
        res.status(500).json({ error: 'Failed to save institutional mail settings.' });
      }
    },
  );

  router.post(
    '/admin/mail-settings/test',
    requireAuth,
    requireMainAdmin,
    emailLimiter,
    async (req: AuthRequest, res: Response) => {
      try {
        const { recipientEmail } = req.body as { recipientEmail?: string };
        const targetEmail = (recipientEmail || req.authUser!.email).trim().toLowerCase();
        if (!isValidEmail(targetEmail)) {
          res.status(400).json({ error: 'Valid test recipient email address is required.' });
          return;
        }

        const result = await sendSmtpTestEmail(targetEmail, getAppUrl(req));
        if (!result.sent) {
          res.status(result.source === 'NONE' ? 400 : 502).json({
            ...result,
            error: result.message,
          });
          return;
        }

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'MAIL_SMTP_TESTED',
          'mail_settings',
          1,
          `Verified SMTP delivery to ${targetEmail} via ${result.source}.`,
        );

        res.json(result);
      } catch (error) {
        console.error('SMTP test failed:', error);
        res.status(500).json({ error: 'Failed to test institutional SMTP connection.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 2. ADMIN DASHBOARD, EVENTS & ANALYTICS ROUTES
  // ---------------------------------------------------------------------------

  router.get('/admin/dashboard', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
    try {
      // Opportunistically process any due reminders in the background
      void processScheduledReminders(getAppUrl(req)).catch((err) =>
        console.error('Scheduled reminder check error:', err),
      );

      const allEvents = await db.select().from(events).orderBy(desc(events.attendanceOpenAt));
      const allEligible = await db.select().from(eventEligibleStudents);
      const allAttendance = await db.select().from(attendanceRecords);
      const allSessions = await db.select().from(attendanceSessions);
      const allResponses = await db.select().from(absenteeResponses);
      const allRegistrations = await db.select().from(eventRegistrations);
      const recentAudit = await db
        .select()
        .from(auditLogs)
        .orderBy(desc(auditLogs.createdAt))
        .limit(15);

      const eligibleByEvent = new Map<number, number>();
      for (const s of allEligible) {
        eligibleByEvent.set(s.eventId, (eligibleByEvent.get(s.eventId) || 0) + 1);
      }

      const presentStudentSetByEvent = new Map<number, Set<number>>();
      for (const r of allAttendance) {
        if (r.status === 'PRESENT') {
          let set = presentStudentSetByEvent.get(r.eventId);
          if (!set) {
            set = new Set<number>();
            presentStudentSetByEvent.set(r.eventId, set);
          }
          set.add(r.eligibleStudentId);
        }
      }

      const sessionsByEvent = new Map<number, Array<typeof attendanceSessions.$inferSelect>>();
      for (const sess of allSessions) {
        const list = sessionsByEvent.get(sess.eventId) || [];
        list.push(sess);
        sessionsByEvent.set(sess.eventId, list);
      }

      const pendingPaymentsByEvent = new Map<number, number>();
      for (const reg of allRegistrations) {
        if (reg.paymentStatus === 'PENDING_VERIFICATION') {
          pendingPaymentsByEvent.set(reg.eventId, (pendingPaymentsByEvent.get(reg.eventId) || 0) + 1);
        }
      }

      const responsesByEvent = new Map<number, { total: number; pendingReview: number }>();
      for (const resp of allResponses) {
        const cur = responsesByEvent.get(resp.eventId) || { total: 0, pendingReview: 0 };
        cur.total += 1;
        if (resp.status === 'RESPONSE_RECEIVED') cur.pendingReview += 1;
        responsesByEvent.set(resp.eventId, cur);
      }

      let totalEligible = 0;
      let totalPresent = 0;
      let totalAbsent = 0;
      let totalPending = 0;

      const eventSummaries = allEvents.map((ev) => {
        const evSessions = sessionsByEvent.get(ev.id) || [];
        const windowState = resolveEventWindowWithSessions(ev, evSessions);
        const eligibleCount = eligibleByEvent.get(ev.id) || 0;
        const presentCount = presentStudentSetByEvent.get(ev.id)?.size || 0;
        const stats = computeEventStats(eligibleCount, presentCount, windowState);
        const respMeta = responsesByEvent.get(ev.id) || { total: 0, pendingReview: 0 };

        totalEligible += stats.totalEligible;
        totalPresent += stats.presentCount;
        totalAbsent += stats.absentCount;
        totalPending += stats.pendingCount;

        return {
          ...serializeEventBase(ev),
          windowState,
          sessionCount: evSessions.length || 1,
          pendingPaymentCount: pendingPaymentsByEvent.get(ev.id) || 0,
          ...stats,
          responseCount: respMeta.total,
          pendingResponseReviewCount: respMeta.pendingReview,
        };
      });

      const overallPercentage =
        totalEligible > 0 ? Math.round((totalPresent / totalEligible) * 1000) / 10 : 0;

      res.json({
        summary: {
          totalEvents: allEvents.length,
          totalEligible,
          totalPresent,
          totalAbsent,
          totalPending,
          attendancePercentage: overallPercentage,
          openEventsCount: eventSummaries.filter((e) => e.windowState === 'OPEN').length,
          pendingResponsesCount: allResponses.filter((r) => r.status === 'RESPONSE_RECEIVED').length,
        },
        events: eventSummaries,
        recentAudit,
      });
    } catch (error) {
      console.error('Admin dashboard failed:', error);
      res.status(500).json({ error: 'Failed to load admin dashboard.' });
    }
  });

  router.post('/admin/events', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const {
        title,
        description,
        eventType,
        locationName,
        latitude,
        longitude,
        radiusMeters,
        registrationMode,
        customQuestions,
        paymentRequired,
        paymentAmount,
        paymentLinkUrl,
        paymentWebhookSecret,
        feedbackEnabled,
        feedbackQuestions,
        reminderEnabled,
        reminderScheduleType,
        reminderSendAt,
      } = body;

      if (typeof title !== 'string' || title.trim().length < 3) {
        res.status(400).json({ error: 'Event name must be at least 3 characters.' });
        return;
      }
      if (typeof description !== 'string' || description.trim().length < 5) {
        res.status(400).json({ error: 'Please provide an event description.' });
        return;
      }
      if (typeof locationName !== 'string' || locationName.trim().length < 2) {
        res.status(400).json({ error: 'Event location name is required.' });
        return;
      }

      const lat = Number(latitude);
      const lng = Number(longitude);
      const radius = Number(radiusMeters);
      if (!isValidCoordinate(lat, lng)) {
        res.status(400).json({ error: 'Valid latitude (-90..90) and longitude (-180..180) are required.' });
        return;
      }
      if (!Number.isFinite(radius) || radius < 10 || radius > 5000) {
        res.status(400).json({ error: 'Attendance radius must be between 10 and 5000 meters.' });
        return;
      }

      const scheduleRes = resolveEventSchedule(body);
      if (scheduleRes.ok === false) {
        res.status(400).json({ error: scheduleRes.error });
        return;
      }
      const { schedule } = scheduleRes;

      const isPaymentRequired = Boolean(paymentRequired);
      let validatedPaymentLink: string | null = null;
      try {
        validatedPaymentLink = validatePaymentLinkUrl(paymentLinkUrl);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid payment link URL.',
        });
        return;
      }
      if (isPaymentRequired && !validatedPaymentLink) {
        res.status(400).json({
          error: 'Please enter a valid payment link URL when paid registration is enabled.',
        });
        return;
      }

      let computedReminderAt: Date | null = null;
      const enableRem = Boolean(reminderEnabled);
      const remType = typeof reminderScheduleType === 'string' ? reminderScheduleType : '1_hour';
      if (enableRem) {
        if (remType === '1_day') {
          computedReminderAt = new Date(schedule.attendanceOpenAt.getTime() - 24 * 60 * 60 * 1000);
        } else if (remType === '1_hour') {
          computedReminderAt = new Date(schedule.attendanceOpenAt.getTime() - 60 * 60 * 1000);
        } else {
          const customDt = reminderSendAt ? new Date(String(reminderSendAt)) : new Date(NaN);
          if (Number.isNaN(customDt.getTime())) {
            res.status(400).json({ error: 'Custom reminder schedule requires a valid reminder timestamp.' });
            return;
          }
          computedReminderAt = customDt;
        }
      }

      const sanitizedQuestions = sanitizeCustomQuestionsInput(customQuestions);
      const sanitizedFeedbackQuestions = sanitizeFeedbackQuestionsInput(feedbackQuestions);
      const webhookSecret =
        typeof paymentWebhookSecret === 'string' && paymentWebhookSecret.trim()
          ? paymentWebhookSecret.trim()
          : null;

      const [created] = await db
        .insert(events)
        .values({
          title: title.trim(),
          description: description.trim(),
          eventType: typeof eventType === 'string' && eventType.trim() ? eventType.trim() : 'Workshop',
          eventDate: schedule.eventDate,
          startTime: schedule.startTime,
          endTime: schedule.endTime,
          eventStartAt: schedule.eventStartAt,
          eventEndAt: schedule.eventEndAt,
          attendanceOpenAt: schedule.attendanceOpenAt,
          attendanceCloseAt: schedule.attendanceCloseAt,
          locationName: locationName.trim(),
          latitude: lat,
          longitude: lng,
          radiusMeters: Math.round(radius),
          registrationMode:
            registrationMode === 'open' || registrationMode === 'both' ? registrationMode : 'upload',
          registrationOpenAt: schedule.registrationOpenAt,
          registrationDeadline: schedule.registrationDeadline,
          customQuestionsJson: JSON.stringify(sanitizedQuestions),
          paymentRequired: isPaymentRequired,
          paymentAmount:
            typeof paymentAmount === 'string' && paymentAmount.trim() ? paymentAmount.trim() : null,
          paymentLinkUrl: validatedPaymentLink,
          paymentWebhookSecret: webhookSecret,
          feedbackEnabled: feedbackEnabled === undefined ? true : Boolean(feedbackEnabled),
          feedbackQuestionsJson: JSON.stringify(sanitizedFeedbackQuestions),
          reminderEnabled: enableRem,
          reminderScheduleType: remType,
          reminderSendAt: computedReminderAt,
          createdByUserId: req.authUser!.id,
        })
        .returning();

      await db.insert(attendanceSessions).values({
        eventId: created.id,
        label:
          typeof body.initialSessionLabel === 'string' && body.initialSessionLabel.trim()
            ? body.initialSessionLabel.trim().slice(0, 80)
            : 'Session 1',
        opensAt: schedule.attendanceOpenAt,
        closesAt: schedule.attendanceCloseAt,
        isRaisedLive: false,
        createdByUserId: req.authUser!.id,
      });

      await logAudit(
        { id: req.authUser!.id, email: req.authUser!.email },
        'EVENT_CREATED',
        'event',
        created.id,
        `Created ${created.eventType} "${created.title}" at ${created.locationName} (radius ${created.radiusMeters}m).`,
      );

      res.status(201).json({ event: serializeEventBase(created) });
    } catch (error) {
      console.error('Create event failed:', error);
      res.status(500).json({ error: 'Failed to create event.' });
    }
  });

  router.put('/admin/events/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
    try {
      const eventId = parsePositiveInt(req.params.id);
      if (!eventId) {
        res.status(400).json({ error: 'Invalid event ID.' });
        return;
      }

      const existing = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
      if (!existing[0]) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const lat = body.latitude !== undefined ? Number(body.latitude) : existing[0].latitude;
      const lng = body.longitude !== undefined ? Number(body.longitude) : existing[0].longitude;
      const radius =
        body.radiusMeters !== undefined ? Number(body.radiusMeters) : existing[0].radiusMeters;

      if (!isValidCoordinate(lat, lng) || !Number.isFinite(radius) || radius < 10 || radius > 5000) {
        res.status(400).json({ error: 'Invalid coordinates or radius (must be 10–5000m).' });
        return;
      }

      const scheduleRes = resolveEventSchedule(body, existing[0]);
      if (scheduleRes.ok === false) {
        res.status(400).json({ error: scheduleRes.error });
        return;
      }
      const { schedule } = scheduleRes;

      const isPaymentRequired =
        body.paymentRequired !== undefined
          ? Boolean(body.paymentRequired)
          : existing[0].paymentRequired;
      let validatedPaymentLink = existing[0].paymentLinkUrl;
      if (body.paymentLinkUrl !== undefined) {
        try {
          validatedPaymentLink = validatePaymentLinkUrl(body.paymentLinkUrl);
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid payment link URL.',
          });
          return;
        }
      }
      if (isPaymentRequired && !validatedPaymentLink) {
        res.status(400).json({
          error: 'Please enter a valid payment link URL when paid registration is enabled.',
        });
        return;
      }

      const enableRem =
        body.reminderEnabled !== undefined
          ? Boolean(body.reminderEnabled)
          : existing[0].reminderEnabled;
      const remType =
        typeof body.reminderScheduleType === 'string'
          ? body.reminderScheduleType
          : existing[0].reminderScheduleType || '1_hour';
      let computedReminderAt: Date | null = null;
      if (enableRem) {
        if (remType === '1_day') {
          computedReminderAt = new Date(schedule.attendanceOpenAt.getTime() - 24 * 60 * 60 * 1000);
        } else if (remType === '1_hour') {
          computedReminderAt = new Date(schedule.attendanceOpenAt.getTime() - 60 * 60 * 1000);
        } else {
          const customRaw = body.reminderSendAt ?? existing[0].reminderSendAt;
          const customDt = customRaw ? new Date(String(customRaw)) : new Date(NaN);
          if (Number.isNaN(customDt.getTime())) {
            res.status(400).json({ error: 'Custom reminder schedule requires a valid reminder timestamp.' });
            return;
          }
          computedReminderAt = customDt;
        }
      }

      const reminderChangedToFuture =
        computedReminderAt !== null &&
        computedReminderAt.getTime() > Date.now() &&
        existing[0].reminderSendAt?.getTime() !== computedReminderAt.getTime();
      const nextReminderSentAt = !enableRem || reminderChangedToFuture ? null : existing[0].reminderSentAt;

      const [updated] = await db
        .update(events)
        .set({
          title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : existing[0].title,
          description:
            typeof body.description === 'string' ? body.description.trim() : existing[0].description,
          eventType:
            typeof body.eventType === 'string' ? body.eventType.trim() : existing[0].eventType,
          eventDate: schedule.eventDate,
          startTime: schedule.startTime,
          endTime: schedule.endTime,
          eventStartAt: schedule.eventStartAt,
          eventEndAt: schedule.eventEndAt,
          attendanceOpenAt: schedule.attendanceOpenAt,
          attendanceCloseAt: schedule.attendanceCloseAt,
          locationName:
            typeof body.locationName === 'string'
              ? body.locationName.trim()
              : existing[0].locationName,
          latitude: lat,
          longitude: lng,
          radiusMeters: Math.round(radius),
          registrationMode:
            body.registrationMode === 'open' ||
            body.registrationMode === 'both' ||
            body.registrationMode === 'upload'
              ? body.registrationMode
              : existing[0].registrationMode,
          registrationOpenAt: schedule.registrationOpenAt,
          registrationDeadline: schedule.registrationDeadline,
          ...(body.customQuestions !== undefined
            ? { customQuestionsJson: JSON.stringify(sanitizeCustomQuestionsInput(body.customQuestions)) }
            : {}),
          paymentRequired: isPaymentRequired,
          ...(body.paymentAmount !== undefined
            ? {
                paymentAmount:
                  typeof body.paymentAmount === 'string' && body.paymentAmount.trim()
                    ? body.paymentAmount.trim()
                    : null,
              }
            : {}),
          paymentLinkUrl: validatedPaymentLink,
          ...(typeof body.paymentWebhookSecret === 'string' && body.paymentWebhookSecret.trim()
            ? { paymentWebhookSecret: body.paymentWebhookSecret.trim() }
            : {}),
          ...(body.feedbackEnabled !== undefined
            ? { feedbackEnabled: Boolean(body.feedbackEnabled) }
            : {}),
          ...(body.feedbackQuestions !== undefined
            ? {
                feedbackQuestionsJson: JSON.stringify(
                  sanitizeFeedbackQuestionsInput(body.feedbackQuestions),
                ),
              }
            : {}),
          reminderEnabled: enableRem,
          reminderScheduleType: remType,
          reminderSendAt: computedReminderAt,
          reminderSentAt: nextReminderSentAt,
          updatedAt: new Date(),
        })
        .where(eq(events.id, eventId))
        .returning();

      // Keep default Session 1 synced if it is the only non-live session
      const existingSessions = await db
        .select()
        .from(attendanceSessions)
        .where(eq(attendanceSessions.eventId, eventId));
      if (existingSessions.length === 1 && !existingSessions[0].isRaisedLive) {
        await db
          .update(attendanceSessions)
          .set({
            opensAt: schedule.attendanceOpenAt,
            closesAt: schedule.attendanceCloseAt,
          })
          .where(eq(attendanceSessions.id, existingSessions[0].id));
      }

      await logAudit(
        { id: req.authUser!.id, email: req.authUser!.email },
        'EVENT_UPDATED',
        'event',
        eventId,
        `Updated event "${updated.title}" (radius ${updated.radiusMeters}m).`,
      );

      res.json({ event: serializeEventBase(updated) });
    } catch (error) {
      console.error('Update event failed:', error);
      res.status(500).json({ error: 'Failed to update event.' });
    }
  });

  router.delete('/admin/events/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
    try {
      const eventId = parsePositiveInt(req.params.id);
      if (!eventId) {
        res.status(400).json({ error: 'Invalid event ID.' });
        return;
      }

      const deleted = await db.delete(events).where(eq(events.id, eventId)).returning();
      if (!deleted[0]) {
        res.status(404).json({ error: 'Event not found.' });
        return;
      }

      await logAudit(
        { id: req.authUser!.id, email: req.authUser!.email },
        'EVENT_DELETED',
        'event',
        eventId,
        `Deleted event "${deleted[0].title}".`,
      );

      res.json({ deletedId: eventId });
    } catch (error) {
      console.error('Delete event failed:', error);
      res.status(500).json({ error: 'Failed to delete event.' });
    }
  });

  // Event-specific live attendance dashboard
  router.get('/admin/events/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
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

      const eligible = await db
        .select()
        .from(eventEligibleStudents)
        .where(eq(eventEligibleStudents.eventId, eventId))
        .orderBy(eventEligibleStudents.studentName);

      const records = await db
        .select()
        .from(attendanceRecords)
        .where(eq(attendanceRecords.eventId, eventId));

      const attempts = await db
        .select()
        .from(attendanceAttempts)
        .where(eq(attendanceAttempts.eventId, eventId))
        .orderBy(desc(attendanceAttempts.createdAt))
        .limit(50);

      const logs = await db
        .select()
        .from(emailLogs)
        .where(eq(emailLogs.eventId, eventId))
        .orderBy(desc(emailLogs.createdAt));

      const responses = await db
        .select()
        .from(absenteeResponses)
        .where(eq(absenteeResponses.eventId, eventId))
        .orderBy(desc(absenteeResponses.createdAt));

      const modifications = await db
        .select()
        .from(attendanceModifications)
        .where(eq(attendanceModifications.eventId, eventId))
        .orderBy(desc(attendanceModifications.createdAt))
        .limit(50);

      const sessions = await ensureEventSessions(ev);
      const registrations = await db
        .select()
        .from(eventRegistrations)
        .where(eq(eventRegistrations.eventId, eventId))
        .orderBy(desc(eventRegistrations.updatedAt));
      const feedbackRows = await db
        .select()
        .from(eventFeedback)
        .where(eq(eventFeedback.eventId, eventId))
        .orderBy(desc(eventFeedback.submittedAt));
      const certificateRows = await db
        .select()
        .from(eventCertificates)
        .where(eq(eventCertificates.eventId, eventId))
        .orderBy(desc(eventCertificates.issuedAt));

      const windowState = resolveEventWindowWithSessions(ev, sessions);
      const eventLifecycleState = getEventLifecycleState(ev);

      const recordsByStudent = new Map<number, Array<typeof attendanceRecords.$inferSelect>>();
      const presentCountBySession = new Map<number, number>();
      for (const r of records) {
        const arr = recordsByStudent.get(r.eligibleStudentId) || [];
        arr.push(r);
        recordsByStudent.set(r.eligibleStudentId, arr);
        if (r.status === 'PRESENT' && r.sessionId) {
          presentCountBySession.set(r.sessionId, (presentCountBySession.get(r.sessionId) || 0) + 1);
        }
      }

      const responseByStudent = new Map(responses.map((r) => [r.eligibleStudentId, r]));
      const emailCountByStudent = new Map<number, number>();
      for (const l of logs) {
        if (l.eligibleStudentId && l.emailType === 'ABSENTEE_NOTIFICATION' && l.status === 'SENT') {
          emailCountByStudent.set(
            l.eligibleStudentId,
            (emailCountByStudent.get(l.eligibleStudentId) || 0) + 1,
          );
        }
      }

      const presentStudents: Array<Record<string, unknown>> = [];
      const absentStudents: Array<Record<string, unknown>> = [];

      for (const st of eligible) {
        const stRecords = (recordsByStudent.get(st.id) || []).filter((r) => r.status === 'PRESENT');
        const primaryRec = stRecords[stRecords.length - 1];
        const isPresent = stRecords.length > 0;
        const effectiveStatus = resolveStudentAttendanceStatus(isPresent, windowState);
        const resp = responseByStudent.get(st.id);

        if (effectiveStatus === 'PRESENT' && primaryRec) {
          presentStudents.push({
            eligibleStudentId: st.id,
            studentName: st.studentName,
            email: st.email,
            registerNumber: st.registerNumber,
            department: st.department,
            year: st.year,
            section: st.section,
            source: st.source,
            status: 'PRESENT',
            markedAt: primaryRec.markedAt,
            studentLatitude: primaryRec.studentLatitude,
            studentLongitude: primaryRec.studentLongitude,
            distanceMeters: primaryRec.distanceMeters,
            accuracyMeters: primaryRec.accuracyMeters,
            locationVerified: primaryRec.locationVerified,
            verificationNote: primaryRec.verificationNote,
            spoofRiskFlag: primaryRec.spoofRiskFlag,
            attendedSessionCount: stRecords.length,
            totalSessionCount: sessions.length,
            sessionIds: stRecords.map((r) => r.sessionId).filter((id): id is number => id != null),
          });
        } else {
          absentStudents.push({
            eligibleStudentId: st.id,
            studentName: st.studentName,
            email: st.email,
            registerNumber: st.registerNumber,
            department: st.department,
            year: st.year,
            section: st.section,
            source: st.source,
            status: effectiveStatus, // 'ABSENT' if closed, 'PENDING' if open/upcoming
            notifiedCount: emailCountByStudent.get(st.id) || 0,
            response: resp || null,
          });
        }
      }

      const stats = computeEventStats(eligible.length, presentStudents.length, windowState);
      const avgRating =
        feedbackRows.length > 0
          ? Math.round(
              (feedbackRows.reduce((acc, f) => acc + f.overallRating, 0) / feedbackRows.length) *
                10,
            ) / 10
          : 0;

      res.json({
        event: serializeEventBase(ev, { includeTemplateData: true }),
        windowState,
        eventLifecycleState,
        stats,
        sessions: sessions.map((s) => ({
          id: s.id,
          eventId: s.eventId,
          label: s.label,
          opensAt: s.opensAt.toISOString(),
          closesAt: s.closesAt.toISOString(),
          isRaisedLive: s.isRaisedLive,
          windowState: serializeWindowForSession(s),
          presentCount:
            sessions.length === 1 && !presentCountBySession.has(s.id)
              ? presentStudents.length
              : presentCountBySession.get(s.id) || 0,
          createdAt: s.createdAt.toISOString(),
        })),
        presentStudents,
        absentStudents,
        eligibleStudents: eligible.map((st) => ({
          ...st,
          customResponses: parseCustomResponseJson(st.customResponsesJson),
        })),
        registrations: registrations.map((r) => ({
          ...r,
          customResponses: parseCustomResponseJson(r.customResponsesJson),
          paymentLinkOpenedAt: r.paymentLinkOpenedAt ? r.paymentLinkOpenedAt.toISOString() : null,
          paymentSubmittedAt: r.paymentSubmittedAt ? r.paymentSubmittedAt.toISOString() : null,
          verifiedAt: r.verifiedAt ? r.verifiedAt.toISOString() : null,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        })),
        feedbackEntries: feedbackRows.map((f) => ({
          ...f,
          answers: safeParseStringRecord(f.answersJson),
          submittedAt: f.submittedAt.toISOString(),
        })),
        feedbackSummary: {
          count: feedbackRows.length,
          averageRating: avgRating,
        },
        certificates: certificateRows.map((c) => ({
          ...c,
          issuedAt: c.issuedAt.toISOString(),
          emailedAt: c.emailedAt ? c.emailedAt.toISOString() : null,
        })),
        recentAttempts: attempts,
        attendanceModifications: modifications,
        emailLogs: logs,
        absenteeResponses: responses,
      });
    } catch (error) {
      console.error('Event detail fetch failed:', error);
      res.status(500).json({ error: 'Failed to load event attendance details.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. ELIGIBLE STUDENTS: EXCEL / CSV / GOOGLE SHEETS IMPORT & CRUD
  // ---------------------------------------------------------------------------

  router.post(
    '/admin/events/:id/students/preview-upload',
    requireAuth,
    requireAdmin,
    (req, res, next) => {
      upload.single('file')(req, res, (err: unknown) => {
        if (err) {
          const msg = err instanceof Error ? err.message : 'File upload validation failed.';
          res.status(400).json({ error: msg });
          return;
        }
        next();
      });
    },
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }
        if (!req.file) {
          res.status(400).json({ error: 'Please select an .xlsx or .csv file to upload.' });
          return;
        }

        const existing = await db
          .select({ email: eventEligibleStudents.email })
          .from(eventEligibleStudents)
          .where(eq(eventEligibleStudents.eventId, eventId));

        const rawRows = await parseSpreadsheetBuffer(req.file.buffer, req.file.originalname);
        const preview = parseAndValidateStudentRows(
          rawRows,
          existing.map((e) => e.email),
        );

        res.json({ filename: req.file.originalname, preview });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Failed to parse uploaded file.';
        res.status(400).json({ error: msg });
      }
    },
  );

  router.post(
    '/admin/events/:id/students/preview-google-sheet',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }
        const { sheetUrl } = req.body as { sheetUrl?: string };
        if (!sheetUrl || typeof sheetUrl !== 'string') {
          res.status(400).json({ error: 'Google Sheet URL is required.' });
          return;
        }

        const safeCsvUrl = buildSafeGoogleSheetsCsvUrl(sheetUrl);
        if (!safeCsvUrl) {
          res.status(400).json({
            error:
              'Invalid Google Sheets URL. Please paste a valid https://docs.google.com/spreadsheets/d/... sharing link.',
          });
          return;
        }

        const response = await fetch(safeCsvUrl, {
          headers: { Accept: 'text/csv' },
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) {
          res.status(400).json({
            error:
              'Unable to read Google Sheet. Ensure the sheet sharing permission is set to "Anyone with the link can view".',
          });
          return;
        }

        const csvText = await response.text();
        if (csvText.trim().startsWith('<!DOCTYPE') || csvText.trim().startsWith('<html')) {
          res.status(400).json({
            error:
              'Google Sheet requires sign-in. Set sharing to "Anyone with the link can view" or export as CSV/XLSX.',
          });
          return;
        }

        const parsed = Papa.parse<RawSpreadsheetRow>(csvText, {
          header: true,
          skipEmptyLines: true,
          transformHeader: (h) => h.trim(),
        });

        const existing = await db
          .select({ email: eventEligibleStudents.email })
          .from(eventEligibleStudents)
          .where(eq(eventEligibleStudents.eventId, eventId));

        const preview = parseAndValidateStudentRows(
          parsed.data,
          existing.map((e) => e.email),
        );

        res.json({ filename: 'Google Sheet Import', preview });
      } catch (error) {
        console.error('Google sheet preview failed:', error);
        res.status(400).json({
          error: 'Could not import Google Sheet. Check the link and public view permissions.',
        });
      }
    },
  );

  router.post(
    '/admin/events/:id/students/import',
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

        const { students } = req.body as {
          students?: Array<{
            studentName: string;
            email: string;
            registerNumber?: string;
            department?: string;
            year?: string;
            section?: string;
          }>;
        };

        if (!Array.isArray(students) || students.length === 0) {
          res.status(400).json({ error: 'No student rows provided to import.' });
          return;
        }

        const existing = await db
          .select({ email: eventEligibleStudents.email })
          .from(eventEligibleStudents)
          .where(eq(eventEligibleStudents.eventId, eventId));
        const existingSet = new Set(existing.map((e) => e.email.toLowerCase()));

        const seen = new Set<string>();
        const toInsert: Array<{
          studentName: string;
          email: string;
          registerNumber: string | null;
          department: string | null;
          year: string | null;
          section: string | null;
        }> = [];
        const skipped: Array<{ email: string; reason: string }> = [];

        for (const row of students) {
          const name = (row.studentName || '').trim();
          const email = (row.email || '').trim().toLowerCase();
          if (!name || !isValidEmail(email)) {
            skipped.push({ email: email || '(blank)', reason: 'Invalid name or email format' });
            continue;
          }
          if (seen.has(email)) {
            skipped.push({ email, reason: 'Duplicate in batch' });
            continue;
          }
          if (existingSet.has(email)) {
            skipped.push({ email, reason: 'Already enrolled in event' });
            continue;
          }
          seen.add(email);
          toInsert.push({
            studentName: name,
            email,
            registerNumber: row.registerNumber?.trim() || null,
            department: row.department?.trim() || null,
            year: row.year?.trim() || null,
            section: row.section?.trim() || null,
          });
        }

        let importedCount = 0;
        if (toInsert.length > 0) {
          const userIdByEmail = await ensureUnclaimedUsersForRoster(toInsert);

          const inserted = await db
            .insert(eventEligibleStudents)
            .values(
              toInsert.map((s) => ({
                eventId,
                userId: userIdByEmail.get(s.email) ?? null,
                studentName: s.studentName,
                email: s.email,
                registerNumber: s.registerNumber,
                department: s.department,
                year: s.year,
                section: s.section,
                source: 'import',
              })),
            )
            .onConflictDoNothing()
            .returning();
          importedCount = inserted.length;
        }

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'STUDENTS_IMPORTED',
          'event',
          eventId,
          `Imported ${importedCount} eligible students (${skipped.length} skipped).`,
        );

        res.json({
          importedCount,
          skippedCount: skipped.length,
          skipped,
        });
      } catch (error) {
        console.error('Student import failed:', error);
        res.status(500).json({ error: 'Failed to save imported student list.' });
      }
    },
  );

  router.post(
    '/admin/events/:id/students',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }
        const { studentName, email, registerNumber, department, year, section } = req.body as {
          studentName?: string;
          email?: string;
          registerNumber?: string;
          department?: string;
          year?: string;
          section?: string;
        };

        const trimmedName = (studentName || '').trim();
        const normalizedEmail = (email || '').trim().toLowerCase();
        if (!trimmedName || !isValidEmail(normalizedEmail)) {
          res.status(400).json({ error: 'Valid student name and email address are required.' });
          return;
        }

        const existing = await db
          .select({ id: eventEligibleStudents.id })
          .from(eventEligibleStudents)
          .where(
            and(
              eq(eventEligibleStudents.eventId, eventId),
              eq(eventEligibleStudents.email, normalizedEmail),
            ),
          )
          .limit(1);

        if (existing[0]) {
          res.status(409).json({ error: 'This student email is already eligible for the event.' });
          return;
        }

        const provisioned = await ensureUnclaimedUsersForRoster([
          {
            email: normalizedEmail,
            studentName: trimmedName,
            registerNumber,
            department,
            year,
            section,
          },
        ]);

        const [created] = await db
          .insert(eventEligibleStudents)
          .values({
            eventId,
            userId: provisioned.get(normalizedEmail) ?? null,
            studentName: trimmedName,
            email: normalizedEmail,
            registerNumber: registerNumber?.trim() || null,
            department: department?.trim() || null,
            year: year?.trim() || null,
            section: section?.trim() || null,
            source: 'manual',
          })
          .returning();

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'STUDENT_ADDED',
          'event',
          eventId,
          `Added ${trimmedName} (${normalizedEmail}) manually.`,
        );

        res.status(201).json({ student: created });
      } catch (error) {
        console.error('Add eligible student failed:', error);
        res.status(500).json({ error: 'Failed to add eligible student.' });
      }
    },
  );

  router.put(
    '/admin/events/:id/students/:studentId',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        const studentId = parsePositiveInt(req.params.studentId);
        if (!eventId || !studentId) {
          res.status(400).json({ error: 'Invalid event or student ID.' });
          return;
        }

        const { studentName, email, registerNumber, department, year, section } = req.body as {
          studentName?: string;
          email?: string;
          registerNumber?: string;
          department?: string;
          year?: string;
          section?: string;
        };

        const normalizedEmail = email !== undefined ? email.trim().toLowerCase() : undefined;
        if (studentName !== undefined && !studentName.trim()) {
          res.status(400).json({ error: 'Student name cannot be empty.' });
          return;
        }
        if (normalizedEmail !== undefined && !isValidEmail(normalizedEmail)) {
          res.status(400).json({ error: 'Invalid email format.' });
          return;
        }

        let linkedUserId: number | null | undefined;
        if (normalizedEmail !== undefined) {
          const matchingUser = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.email, normalizedEmail))
            .limit(1);
          linkedUserId = matchingUser[0]?.id ?? null;
        }

        const [updated] = await db
          .update(eventEligibleStudents)
          .set({
            ...(studentName?.trim() ? { studentName: studentName.trim() } : {}),
            ...(normalizedEmail ? { email: normalizedEmail, userId: linkedUserId } : {}),
            registerNumber: registerNumber?.trim() || null,
            department: department?.trim() || null,
            year: year?.trim() || null,
            section: section?.trim() || null,
          })
          .where(
            and(
              eq(eventEligibleStudents.id, studentId),
              eq(eventEligibleStudents.eventId, eventId),
            ),
          )
          .returning();

        if (!updated) {
          res.status(404).json({ error: 'Eligible student record not found.' });
          return;
        }

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'STUDENT_UPDATED',
          'event',
          eventId,
          `Updated eligible student ${updated.studentName} (${updated.email}).`,
        );

        res.json({ student: updated });
      } catch (error: unknown) {
        const pgCode =
          typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code: unknown }).code)
            : '';
        if (pgCode === '23505') {
          res.status(409).json({
            error: 'Another eligible student in this event already uses that email address.',
          });
          return;
        }
        console.error('Update eligible student failed:', error);
        res.status(500).json({ error: 'Failed to update student record.' });
      }
    },
  );

  router.delete(
    '/admin/events/:id/students/:studentId',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        const studentId = parsePositiveInt(req.params.studentId);
        if (!eventId || !studentId) {
          res.status(400).json({ error: 'Invalid event or student ID.' });
          return;
        }

        const deleted = await db
          .delete(eventEligibleStudents)
          .where(
            and(
              eq(eventEligibleStudents.id, studentId),
              eq(eventEligibleStudents.eventId, eventId),
            ),
          )
          .returning();

        if (!deleted[0]) {
          res.status(404).json({ error: 'Eligible student not found.' });
          return;
        }

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'STUDENT_REMOVED',
          'event',
          eventId,
          `Removed ${deleted[0].studentName} (${deleted[0].email}) from eligible list.`,
        );

        res.json({ deletedId: studentId });
      } catch (error) {
        console.error('Remove eligible student failed:', error);
        res.status(500).json({ error: 'Failed to remove eligible student.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 4. EVENT-WISE EXCEL REPORT EXPORT (SINGLE-EVENT ISOLATED)
  // ---------------------------------------------------------------------------

  router.get(
    '/admin/events/:id/export-excel',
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

        const eligible = await db
          .select()
          .from(eventEligibleStudents)
          .where(eq(eventEligibleStudents.eventId, eventId))
          .orderBy(eventEligibleStudents.studentName);

        const sessions = await ensureEventSessions(ev);
        const records = await db
          .select()
          .from(attendanceRecords)
          .where(eq(attendanceRecords.eventId, eventId));
        const feedbackRows = await db
          .select()
          .from(eventFeedback)
          .where(eq(eventFeedback.eventId, eventId))
          .orderBy(desc(eventFeedback.submittedAt));
        const registrationRows = await db
          .select()
          .from(eventRegistrations)
          .where(eq(eventRegistrations.eventId, eventId))
          .orderBy(desc(eventRegistrations.updatedAt));

        const recordsByStudent = new Map<number, Array<typeof attendanceRecords.$inferSelect>>();
        for (const r of records) {
          const list = recordsByStudent.get(r.eligibleStudentId) || [];
          list.push(r);
          recordsByStudent.set(r.eligibleStudentId, list);
        }
        const windowState = resolveEventWindowWithSessions(ev, sessions);

        let presentCount = 0;
        const rows = eligible.map((st) => {
          const stPresent = (recordsByStudent.get(st.id) || []).filter((r) => r.status === 'PRESENT');
          const rec = stPresent[stPresent.length - 1];
          const isPresent = stPresent.length > 0;
          if (isPresent) presentCount++;
          const status = resolveStudentAttendanceStatus(isPresent, windowState);

          return {
            studentName: st.studentName,
            email: st.email,
            registerNumber: st.registerNumber,
            department: st.department,
            status,
            markedAt: isPresent && rec ? rec.markedAt : null,
            studentLatitude: isPresent && rec ? rec.studentLatitude : null,
            studentLongitude: isPresent && rec ? rec.studentLongitude : null,
            distanceMeters: isPresent && rec ? rec.distanceMeters : null,
            locationVerified: Boolean(isPresent && rec?.locationVerified),
            verificationNote: isPresent && rec ? rec.verificationNote : null,
            roundsSummary: sessions.length > 1 ? `${stPresent.length} / ${sessions.length}` : undefined,
            paymentStatus: ev.paymentRequired ? st.paymentStatus : undefined,
            paymentReference: ev.paymentRequired ? st.paymentReference : undefined,
            customResponses: parseCustomResponseJson(st.customResponsesJson),
          };
        });

        const stats = computeEventStats(eligible.length, presentCount, windowState);
        const workbookBuffer = await generateEventAttendanceWorkbook(
          {
            ...ev,
            customQuestions: safeParseCustomQuestions(ev.customQuestionsJson),
            feedbackEntries: feedbackRows,
            registrations: registrationRows.map((r) => ({
              studentName: r.studentName,
              email: r.email,
              paymentStatus: r.paymentStatus,
              paymentTransactionId: r.paymentTransactionId,
              status: r.status,
              submittedAt: r.paymentSubmittedAt,
            })),
          },
          rows,
          stats,
        );
        const filename = buildAttendanceExcelFilename(ev.title, ev.eventDate);

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'EXCEL_REPORT_EXPORTED',
          'event',
          eventId,
          `Downloaded ${filename} (${stats.totalEligible} students, ${stats.presentCount} present).`,
        );

        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(workbookBuffer);
      } catch (error) {
        console.error('Excel export failed:', error);
        res.status(500).json({ error: 'Failed to generate Excel attendance report.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 5. GEMINI EMAIL DRAFTING, SENDING, RETRY & REMINDERS
  // ---------------------------------------------------------------------------

  router.post(
    '/admin/events/:id/email/draft',
    requireAuth,
    requireAdmin,
    emailLimiter,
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

        const { purpose, eligibleStudentId, isBulkTemplate, tone } = req.body as {
          purpose?: 'REMINDER' | 'ABSENTEE_NOTIFICATION';
          eligibleStudentId?: number;
          isBulkTemplate?: boolean;
          tone?: 'polite_professional' | 'formal_strict' | 'friendly_supportive';
        };

        let studentName: string | undefined;
        let studentEmail: string | undefined;
        let referenceCode: string | undefined;

        if (!isBulkTemplate && eligibleStudentId) {
          const [st] = await db
            .select()
            .from(eventEligibleStudents)
            .where(
              and(
                eq(eventEligibleStudents.id, Number(eligibleStudentId)),
                eq(eventEligibleStudents.eventId, eventId),
              ),
            )
            .limit(1);
          if (st) {
            studentName = st.studentName;
            studentEmail = st.email;
            referenceCode = buildReferenceCode(eventId, st.id);
          }
        }

        const baseAppUrl = getAppUrl(req);
        const draftAppUrl = referenceCode
          ? buildStudentEmailActionLink(
              baseAppUrl,
              purpose === 'REMINDER' ? 'REMINDER' : 'ABSENTEE_NOTIFICATION',
              eventId,
              referenceCode,
            )
          : baseAppUrl;

        const draft = await generateEmailDraftWithGemini({
          purpose: (purpose === 'REMINDER' ? 'REMINDER' : 'ABSENTEE_NOTIFICATION') as
            | 'REMINDER'
            | 'ABSENTEE_NOTIFICATION',
          eventName: ev.title,
          eventType: ev.eventType,
          eventDate: ev.eventDate,
          startTime: ev.startTime,
          endTime: ev.endTime,
          locationName: ev.locationName,
          radiusMeters: ev.radiusMeters,
          eventDescription: ev.description,
          studentName,
          studentEmail,
          isBulkTemplate: Boolean(isBulkTemplate),
          tone: tone || 'polite_professional',
          appUrl: draftAppUrl,
          referenceCode,
        });

        res.json({ draft });
      } catch (error) {
        console.error('Gemini email drafting failed:', error);
        const message =
          error instanceof Error ? error.message : 'Failed to generate email draft via Gemini.';
        res.status(502).json({ error: message });
      }
    },
  );

  router.post(
    '/admin/events/:id/email/send',
    requireAuth,
    requireAdmin,
    emailLimiter,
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

        const { emailType, mode, eligibleStudentIds, subject, body, forceResend } = req.body as {
          emailType?: 'REMINDER' | 'ABSENTEE_NOTIFICATION';
          mode?: 'selected' | 'all_absentees' | 'all_eligible';
          eligibleStudentIds?: number[];
          subject?: string;
          body?: string;
          forceResend?: boolean;
        };

        if (!subject?.trim() || !body?.trim()) {
          res.status(400).json({ error: 'Email subject and body are required before sending.' });
          return;
        }

        const resolvedType = emailType === 'REMINDER' ? 'REMINDER' : 'ABSENTEE_NOTIFICATION';
        const eligible = await db
          .select()
          .from(eventEligibleStudents)
          .where(eq(eventEligibleStudents.eventId, eventId));

        let targets = eligible;

        if (mode === 'all_absentees') {
          const presentRows = await db
            .select({ eligibleStudentId: attendanceRecords.eligibleStudentId })
            .from(attendanceRecords)
            .where(
              and(
                eq(attendanceRecords.eventId, eventId),
                eq(attendanceRecords.status, 'PRESENT'),
              ),
            );
          const presentIds = new Set(presentRows.map((p) => p.eligibleStudentId));
          targets = eligible.filter((s) => !presentIds.has(s.id));
        } else if (mode === 'selected') {
          const idSet = new Set((eligibleStudentIds || []).map((n) => Number(n)));
          targets = eligible.filter((s) => idSet.has(s.id));
        }

        if (targets.length === 0) {
          res.status(400).json({ error: 'No matching recipients found for this email action.' });
          return;
        }

        const items: OutboundEmailItem[] = targets.map((student) => ({
          eventId,
          eligibleStudentId: student.id,
          recipientName: student.studentName,
          recipientEmail: student.email,
          emailType: resolvedType,
          subject: subject.trim(),
          body: body.trim(),
          createdByUserId: req.authUser!.id,
          forceResend: Boolean(forceResend),
        }));

        const summary = await sendPersonalizedEmailBatch(items, ev, getAppUrl(req));

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'EMAIL_BATCH_SENT',
          'event',
          eventId,
          `Processed ${summary.sentCount} sent, ${summary.queuedCount} queued ${resolvedType} email(s) (${summary.skippedDuplicates} duplicates skipped, ${summary.failedCount} failed).`,
        );

        res.json({ summary });
      } catch (error) {
        console.error('Email send failed:', error);
        res.status(500).json({ error: 'Failed to send emails.' });
      }
    },
  );

  router.post(
    '/admin/emails/:logId/retry',
    requireAuth,
    requireAdmin,
    emailLimiter,
    async (req: AuthRequest, res: Response) => {
      try {
        const logId = parsePositiveInt(req.params.logId);
        if (!logId) {
          res.status(400).json({ error: 'Invalid email log ID.' });
          return;
        }
        const updated = await retryEmailLog(logId);
        if (!updated) {
          res.status(404).json({ error: 'Email record not found.' });
          return;
        }
        res.json({ emailLog: updated });
      } catch (error) {
        console.error('Retry email failed:', error);
        res.status(500).json({ error: 'Retry attempt failed.' });
      }
    },
  );

  router.post(
    '/admin/reminders/run-due',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const sentCount = await processScheduledReminders(getAppUrl(req));
        const processedQueueCount = await processQueuedEmails();
        res.json({ sentCount, processedQueueCount });
      } catch (error) {
        console.error('Run reminders failed:', error);
        res.status(500).json({ error: 'Failed to process scheduled reminders.' });
      }
    },
  );

  // Explicit admin manual attendance override with mandatory reason and immutable audit trail
  router.post(
    '/admin/events/:id/students/:studentId/attendance-override',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        const studentId = parsePositiveInt(req.params.studentId);
        if (!eventId || !studentId) {
          res.status(400).json({ error: 'Invalid event or student ID.' });
          return;
        }

        const { status, reason, sessionId } = req.body as {
          status?: string;
          reason?: string;
          sessionId?: number;
        };
        const trimmedReason = (reason || '').trim();
        if (status !== 'PRESENT' && status !== 'ABSENT') {
          res.status(400).json({ error: 'Target status must be PRESENT or ABSENT.' });
          return;
        }
        if (trimmedReason.length < 5) {
          res.status(400).json({
            error: 'Please provide an administrative reason (at least 5 characters) for this attendance modification.',
          });
          return;
        }

        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }

        const [enrollment] = await db
          .select()
          .from(eventEligibleStudents)
          .where(
            and(
              eq(eventEligibleStudents.id, studentId),
              eq(eventEligibleStudents.eventId, eventId),
            ),
          )
          .limit(1);

        if (!enrollment) {
          res.status(404).json({ error: 'Eligible student not found for this event.' });
          return;
        }

        const sessions = await ensureEventSessions(ev);
        const targetSession =
          (sessionId ? sessions.find((s) => s.id === Number(sessionId)) : null) ||
          sessions.find((s) => serializeWindowForSession(s) === 'OPEN') ||
          sessions[0];

        const existingStudentRecords = await db
          .select()
          .from(attendanceRecords)
          .where(
            and(
              eq(attendanceRecords.eventId, eventId),
              eq(attendanceRecords.eligibleStudentId, enrollment.id),
            ),
          );

        const existingForTargetSession = existingStudentRecords.find(
          (r) => !targetSession || r.sessionId === targetSession.id || r.sessionId === null,
        );
        const anyPresent = existingStudentRecords.some((r) => r.status === 'PRESENT');

        const windowState = resolveEventWindowWithSessions(ev, sessions);
        const previousStatus = resolveStudentAttendanceStatus(anyPresent, windowState);

        let recordId: number | null = existingForTargetSession?.id ?? null;

        if (status === 'PRESENT') {
          if (existingForTargetSession) {
            const [updatedRec] = await db
              .update(attendanceRecords)
              .set({
                status: 'PRESENT',
                sessionId: targetSession?.id ?? existingForTargetSession.sessionId,
                verificationNote: `Admin manual override (${targetSession?.label || 'Session 1'}): ${trimmedReason}`,
              })
              .where(eq(attendanceRecords.id, existingForTargetSession.id))
              .returning();
            recordId = updatedRec?.id ?? existingForTargetSession.id;
          } else {
            const [insertedRec] = await db
              .insert(attendanceRecords)
              .values({
                eventId,
                sessionId: targetSession?.id ?? null,
                eligibleStudentId: enrollment.id,
                userId: enrollment.userId,
                status: 'PRESENT',
                markedAt: new Date(),
                locationVerified: false,
                verificationNote: `Admin manual override (${targetSession?.label || 'Session 1'}): ${trimmedReason}`,
                spoofRiskFlag: 'LOW',
              })
              .returning();
            recordId = insertedRec?.id ?? null;
          }
        } else if (existingStudentRecords.length > 0) {
          await db
            .update(attendanceRecords)
            .set({
              status: 'ABSENT',
              verificationNote: `Admin manual override to ABSENT: ${trimmedReason}`,
            })
            .where(
              and(
                eq(attendanceRecords.eventId, eventId),
                eq(attendanceRecords.eligibleStudentId, enrollment.id),
              ),
            );
        }

        await db.insert(attendanceModifications).values({
          eventId,
          eligibleStudentId: enrollment.id,
          attendanceRecordId: recordId,
          actorUserId: req.authUser!.id,
          actorEmail: req.authUser!.email,
          previousStatus,
          newStatus: status,
          changeSource: 'ADMIN_MANUAL_OVERRIDE',
          reason: trimmedReason,
        });

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'ATTENDANCE_MANUAL_OVERRIDE',
          'event',
          eventId,
          `Modified ${enrollment.studentName} (${enrollment.email}) from ${previousStatus} to ${status}: ${trimmedReason}`,
        );

        let certificateAutoPrepared = false;
        if (status === 'PRESENT') {
          try {
            const prep = await autoPrepareCertificateForPresentStudent({
              eventId,
              enrollment,
              actorUserId: req.authUser!.id,
              ev,
            });
            certificateAutoPrepared = prep.prepared;
          } catch (prepErr) {
            console.error('Auto-prepare certificate after override failed:', prepErr);
          }
        }

        res.json({
          updated: true,
          previousStatus,
          newStatus: status,
          certificateAutoPrepared,
        });
      } catch (error) {
        console.error('Attendance override failed:', error);
        res.status(500).json({ error: 'Failed to record attendance modification.' });
      }
    },
  );

  router.get('/admin/emails', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
    try {
      const logs = await db.select().from(emailLogs).orderBy(desc(emailLogs.createdAt)).limit(100);
      res.json({ emailLogs: logs });
    } catch (error) {
      console.error('Fetch email logs failed:', error);
      res.status(500).json({ error: 'Failed to load email history.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 6. ADMIN ABSENTEE RESPONSE REVIEW (NEVER CHANGES ABSENT -> PRESENT)
  // ---------------------------------------------------------------------------

  router.patch(
    '/admin/responses/:responseId',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
      try {
        const responseId = parsePositiveInt(req.params.responseId);
        if (!responseId) {
          res.status(400).json({ error: 'Invalid response ID.' });
          return;
        }
        const { status, adminRemarks } = req.body as {
          status?: string;
          adminRemarks?: string;
        };

        const allowedStatuses = ['AWAITING_RESPONSE', 'RESPONSE_RECEIVED', 'REVIEWED', 'RESOLVED'];
        if (!status || !allowedStatuses.includes(status)) {
          res.status(400).json({ error: 'Invalid response status.' });
          return;
        }

        const [updated] = await db
          .update(absenteeResponses)
          .set({
            status,
            adminRemarks: typeof adminRemarks === 'string' ? adminRemarks.trim() : null,
            reviewedAt: new Date(),
            reviewedByUserId: req.authUser!.id,
          })
          .where(eq(absenteeResponses.id, responseId))
          .returning();

        if (!updated) {
          res.status(404).json({ error: 'Absentee response not found.' });
          return;
        }

        await logAudit(
          { id: req.authUser!.id, email: req.authUser!.email },
          'ABSENTEE_RESPONSE_REVIEWED',
          'absentee_response',
          responseId,
          `Updated response status for ${updated.studentEmail} to ${status}. Attendance status remains ABSENT.`,
        );

        res.json({ response: updated });
      } catch (error) {
        console.error('Update absentee response failed:', error);
        res.status(500).json({ error: 'Failed to update response review status.' });
      }
    },
  );

  // ---------------------------------------------------------------------------
  // 7. STUDENT PORTAL, SELF-REGISTRATION, GEOFENCED CHECK-IN & RESPONSES
  // ---------------------------------------------------------------------------

  router.get('/student/events', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const studentEmail = req.authUser!.email.trim().toLowerCase();

      const allEvents = await db.select().from(events).orderBy(desc(events.attendanceOpenAt));
      const allSessions = await db
        .select()
        .from(attendanceSessions)
        .orderBy(asc(attendanceSessions.opensAt), asc(attendanceSessions.id));
      const sessionsByEventId = new Map<number, Array<typeof attendanceSessions.$inferSelect>>();
      for (const s of allSessions) {
        const list = sessionsByEventId.get(s.eventId) || [];
        list.push(s);
        sessionsByEventId.set(s.eventId, list);
      }

      const myEligibleRows = await db
        .select()
        .from(eventEligibleStudents)
        .where(sql`lower(${eventEligibleStudents.email}) = ${studentEmail}`);

      const myRegistrations = await db
        .select()
        .from(eventRegistrations)
        .where(sql`lower(${eventRegistrations.email}) = ${studentEmail}`);
      const registrationByEventId = new Map(myRegistrations.map((r) => [r.eventId, r]));

      const eligibleByEventId = new Map(myEligibleRows.map((r) => [r.eventId, r]));
      const eligibleIds = myEligibleRows.map((r) => r.id);

      const myAttendance =
        eligibleIds.length > 0
          ? await db
              .select()
              .from(attendanceRecords)
              .where(inArray(attendanceRecords.eligibleStudentId, eligibleIds))
          : [];
      const attendanceListByEventId = new Map<number, Array<typeof attendanceRecords.$inferSelect>>();
      for (const rec of myAttendance) {
        const list = attendanceListByEventId.get(rec.eventId) || [];
        list.push(rec);
        attendanceListByEventId.set(rec.eventId, list);
      }

      const myResponses =
        eligibleIds.length > 0
          ? await db
              .select()
              .from(absenteeResponses)
              .where(inArray(absenteeResponses.eligibleStudentId, eligibleIds))
          : [];
      const responseByEventId = new Map(myResponses.map((r) => [r.eventId, r]));

      const myFeedbackRows =
        eligibleIds.length > 0
          ? await db
              .select()
              .from(eventFeedback)
              .where(inArray(eventFeedback.eligibleStudentId, eligibleIds))
          : [];
      const feedbackByEventId = new Map(myFeedbackRows.map((f) => [f.eventId, f]));

      const myCertRows =
        eligibleIds.length > 0
          ? await db
              .select()
              .from(eventCertificates)
              .where(inArray(eventCertificates.eligibleStudentId, eligibleIds))
          : [];
      const certByEventId = new Map(myCertRows.map((c) => [c.eventId, c]));

      const myEmails = await db
        .select()
        .from(emailLogs)
        .where(sql`lower(${emailLogs.recipientEmail}) = ${studentEmail}`)
        .orderBy(desc(emailLogs.createdAt))
        .limit(50);

      const now = new Date();
      const eligibleEvents: Array<Record<string, unknown>> = [];
      const discoverableEvents: Array<Record<string, unknown>> = [];

      for (const ev of allEvents) {
        const evSessions = sessionsByEventId.get(ev.id) || [];
        const fallbackSession = {
          id: 0,
          eventId: ev.id,
          label: 'Session 1',
          opensAt: ev.attendanceOpenAt,
          closesAt: ev.attendanceCloseAt,
          isRaisedLive: false,
          createdByUserId: ev.createdByUserId,
          createdAt: ev.createdAt,
        };
        const effectiveSessions = evSessions.length > 0 ? evSessions : [fallbackSession];
        const windowState = resolveEventWindowWithSessions(ev, effectiveSessions);
        const eventLifecycleState = getEventLifecycleState({
          eventStartAt: ev.eventStartAt,
          eventEndAt: ev.eventEndAt,
          attendanceOpenAt: ev.attendanceOpenAt,
          attendanceCloseAt: ev.attendanceCloseAt,
          now,
        });
        const enrollment = eligibleByEventId.get(ev.id);

        if (enrollment) {
          const eventRecords = (attendanceListByEventId.get(ev.id) || []).filter(
            (r) => r.status === 'PRESENT',
          );
          const recordBySessionId = new Map(
            eventRecords
              .filter((r) => r.sessionId != null)
              .map((r) => [r.sessionId as number, r]),
          );
          const legacyRecord = eventRecords.find((r) => r.sessionId == null) || eventRecords[0];
          const primaryRecord = eventRecords[eventRecords.length - 1] || null;
          const isPresent = eventRecords.length > 0;
          const effectiveStatus = resolveStudentAttendanceStatus(isPresent, windowState);
          const response = responseByEventId.get(ev.id) || null;
          const fb = feedbackByEventId.get(ev.id) || null;
          const cert = certByEventId.get(ev.id) || null;

          const studentSessions = effectiveSessions.map((sess) => {
            const matched =
              recordBySessionId.get(sess.id) ||
              (effectiveSessions.length === 1 ? legacyRecord : undefined);
            return {
              id: sess.id,
              eventId: ev.id,
              label: sess.label,
              opensAt: sess.opensAt.toISOString(),
              closesAt: sess.closesAt.toISOString(),
              isRaisedLive: sess.isRaisedLive,
              windowState: getAttendanceWindowState({
                attendanceOpenAt: sess.opensAt,
                attendanceCloseAt: sess.closesAt,
                now,
              }),
              createdAt: sess.createdAt.toISOString(),
              attended: Boolean(matched),
              markedAt: matched ? matched.markedAt.toISOString() : null,
              distanceMeters: matched ? matched.distanceMeters : null,
            };
          });

          eligibleEvents.push({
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
            windowState,
            eventLifecycleState,
            eligibleStudentId: enrollment.id,
            enrollmentSource: enrollment.source,
            customResponses: parseCustomResponseJson(enrollment.customResponsesJson),
            paymentStatus: enrollment.paymentStatus,
            paymentReference: enrollment.paymentReference,
            attendanceStatus: effectiveStatus,
            sessions: studentSessions,
            attendedSessionsCount: studentSessions.filter((s) => s.attended).length,
            totalSessionsCount: studentSessions.length,
            attendanceRecord: primaryRecord,
            absenteeResponse: response,
            feedbackEnabled: ev.feedbackEnabled !== false,
            feedbackQuestions: safeParseFeedbackQuestions(ev.feedbackQuestionsJson),
            submittedFeedback: fb
              ? {
                  ...fb,
                  answers: safeParseStringRecord(fb.answersJson),
                  submittedAt: fb.submittedAt.toISOString(),
                }
              : null,
            // Enforce attended-only certificate visibility
            certificateIssued:
              effectiveStatus === 'PRESENT' && cert
                ? {
                    ...cert,
                    issuedAt: cert.issuedAt.toISOString(),
                    emailedAt: cert.emailedAt ? cert.emailedAt.toISOString() : null,
                  }
                : null,
            hasCertificateTemplate: Boolean(ev.certificateTemplateDataUrl),
          });
        } else if (ev.registrationMode === 'open' || ev.registrationMode === 'both') {
          const myReg = registrationByEventId.get(ev.id) || null;
          const regState = getRegistrationWindowState({
            registrationOpenAt: ev.registrationOpenAt,
            registrationDeadline: ev.registrationDeadline,
            eventEndAt: ev.eventEndAt,
            attendanceCloseAt: ev.attendanceCloseAt,
            now,
          });
          if (eventLifecycleState !== 'COMPLETED' || myReg) {
            discoverableEvents.push({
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
              radiusMeters: ev.radiusMeters,
              registrationMode: ev.registrationMode,
              registrationOpenAt: ev.registrationOpenAt ? ev.registrationOpenAt.toISOString() : null,
              registrationDeadline: ev.registrationDeadline
                ? ev.registrationDeadline.toISOString()
                : null,
              customQuestions: safeParseCustomQuestions(ev.customQuestionsJson),
              paymentRequired: Boolean(ev.paymentRequired),
              paymentAmount: ev.paymentAmount ?? null,
              paymentLinkUrl: ev.paymentLinkUrl ?? null,
              myRegistration: myReg
                ? {
                    ...myReg,
                    customResponses: parseCustomResponseJson(myReg.customResponsesJson),
                    paymentLinkOpenedAt: myReg.paymentLinkOpenedAt
                      ? myReg.paymentLinkOpenedAt.toISOString()
                      : null,
                    paymentSubmittedAt: myReg.paymentSubmittedAt
                      ? myReg.paymentSubmittedAt.toISOString()
                      : null,
                    verifiedAt: myReg.verifiedAt ? myReg.verifiedAt.toISOString() : null,
                    createdAt: myReg.createdAt.toISOString(),
                    updatedAt: myReg.updatedAt.toISOString(),
                  }
                : null,
              windowState,
              registrationOpen: regState === 'OPEN' && eventLifecycleState !== 'COMPLETED',
              registrationNotOpenYet: regState === 'NOT_OPEN_YET',
              deadlinePassed: regState === 'CLOSED' || eventLifecycleState === 'COMPLETED',
            });
          }
        }
      }

      res.json({
        eligibleEvents,
        discoverableEvents,
        myEmails,
      });
    } catch (error) {
      console.error('Student events fetch failed:', error);
      res.status(500).json({ error: 'Failed to load student events.' });
    }
  });

  router.post(
    '/student/events/:id/register',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }
        if (!req.authUser!.emailVerified) {
          res.status(403).json({
            error: 'Only verified student accounts may self-register for events.',
          });
          return;
        }

        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }

        if (ev.registrationMode !== 'open' && ev.registrationMode !== 'both') {
          res.status(403).json({
            error: 'Open self-registration is not enabled for this event. Contact your department admin.',
          });
          return;
        }

        const now = new Date();
        const regWindow = getRegistrationWindowState({
          registrationOpenAt: ev.registrationOpenAt,
          registrationDeadline: ev.registrationDeadline,
          eventEndAt: ev.eventEndAt,
          attendanceCloseAt: ev.attendanceCloseAt,
          now,
        });
        if (regWindow === 'NOT_OPEN_YET' && ev.registrationOpenAt) {
          res.status(400).json({
            error: `Registration opens on ${ev.registrationOpenAt.toLocaleString()}.`,
          });
          return;
        }
        if (regWindow === 'CLOSED') {
          res.status(400).json({ error: 'The registration deadline for this event has passed.' });
          return;
        }
        if (getEventLifecycleState({ ...ev, now }) === 'COMPLETED') {
          res.status(400).json({ error: 'This event has already ended.' });
          return;
        }

        const studentEmail = req.authUser!.email.toLowerCase();
        const existingEligible = await db
          .select({ id: eventEligibleStudents.id })
          .from(eventEligibleStudents)
          .where(
            and(
              eq(eventEligibleStudents.eventId, eventId),
              eq(eventEligibleStudents.email, studentEmail),
            ),
          )
          .limit(1);

        if (existingEligible[0]) {
          res.status(409).json({ error: 'You are already registered for this event.' });
          return;
        }

        const customFields = safeParseCustomQuestions(ev.customQuestionsJson);
        const body = (req.body || {}) as {
          customResponses?: Record<string, string>;
          paymentTransactionId?: string;
          paymentNote?: string;
        };
        const validation = validateCustomResponses(customFields, body.customResponses);
        if (validation.ok === false) {
          res.status(400).json({ error: validation.error });
          return;
        }

        const customResponsesJson = JSON.stringify(validation.responses);

        if (ev.paymentRequired) {
          const txId = (body.paymentTransactionId || '').trim();
          if (txId.length < 4) {
            res.status(400).json({
              error:
                'Payment verification is required for this event. Complete the payment link and submit your Transaction / UTR ID (at least 4 characters).',
            });
            return;
          }
          const paymentNote = typeof body.paymentNote === 'string' ? body.paymentNote.trim().slice(0, 500) : null;

          const [pendingReg] = await db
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
              customResponsesJson,
              paymentStatus: 'PENDING_VERIFICATION',
              paymentTransactionId: txId.slice(0, 120),
              paymentNote,
              paymentSubmittedAt: now,
              status: 'PENDING_PAYMENT_VERIFICATION',
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: [eventRegistrations.eventId, eventRegistrations.email],
              set: {
                userId: req.authUser!.id,
                studentName: req.authUser!.name,
                registerNumber: req.authUser!.registerNumber,
                department: req.authUser!.department,
                year: req.authUser!.year,
                section: req.authUser!.section,
                customResponsesJson,
                paymentStatus: 'PENDING_VERIFICATION',
                paymentTransactionId: txId.slice(0, 120),
                paymentNote,
                paymentSubmittedAt: now,
                status: 'PENDING_PAYMENT_VERIFICATION',
                adminRemarks: null,
                updatedAt: now,
              },
            })
            .returning();

          res.status(202).json({
            pendingVerification: true,
            registration: pendingReg,
            message:
              'Payment proof submitted. Your registration will be confirmed automatically once the administrator verifies payment success.',
          });
          return;
        }

        await db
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
            customResponsesJson,
            paymentStatus: 'NOT_REQUIRED',
            status: 'REGISTERED',
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [eventRegistrations.eventId, eventRegistrations.email],
            set: {
              customResponsesJson,
              status: 'REGISTERED',
              updatedAt: now,
            },
          });

        const [created] = await db
          .insert(eventEligibleStudents)
          .values({
            eventId,
            userId: req.authUser!.id,
            studentName: req.authUser!.name,
            email: studentEmail,
            registerNumber: req.authUser!.registerNumber,
            department: req.authUser!.department,
            year: req.authUser!.year,
            section: req.authUser!.section,
            source: 'self_registration',
            customResponsesJson,
            paymentStatus: 'NOT_REQUIRED',
          })
          .returning();

        res.status(201).json({ registration: created });
      } catch (error) {
        console.error('Student self-registration failed:', error);
        res.status(500).json({ error: 'Failed to register for event.' });
      }
    },
  );

  // Strict server-side geofenced attendance marking endpoint (supports multi-session rounds)
  router.post(
    '/student/events/:id/attendance',
    requireAuth,
    attendanceLimiter,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }
        if (!req.authUser!.emailVerified) {
          res.status(403).json({
            error: 'Please verify your student account email before marking attendance.',
          });
          return;
        }

        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
          return;
        }

        const studentEmail = req.authUser!.email.toLowerCase();
        const ipAddress = getClientIp(req);
        const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

        const body = req.body as Record<string, unknown>;
        const rawLat = Number(body.latitude);
        const rawLng = Number(body.longitude);
        const rawAcc =
          body.accuracyMeters !== undefined && body.accuracyMeters !== null
            ? Number(body.accuracyMeters)
            : null;
        const requestedSessionId =
          body.sessionId !== undefined && body.sessionId !== null ? Number(body.sessionId) : null;

        // 1. Validate event eligibility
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
          await db.insert(attendanceAttempts).values({
            eventId,
            userId: req.authUser!.id,
            email: studentEmail,
            latitude: Number.isFinite(rawLat) ? rawLat : null,
            longitude: Number.isFinite(rawLng) ? rawLng : null,
            accuracyMeters: rawAcc,
            outcome: 'REJECTED_NOT_ELIGIBLE',
            reason: 'Student is not enrolled or eligible for this event.',
            ipAddress,
          });
          res.status(403).json({
            error:
              'You are not on the eligible student list for this event. Please register or contact the event administrator.',
            code: 'NOT_ELIGIBLE',
          });
          return;
        }

        // 2. Resolve target attendance round / time window
        const now = new Date();
        const sessions = await ensureEventSessions(ev);
        let targetSession = requestedSessionId
          ? sessions.find((s) => s.id === requestedSessionId)
          : undefined;

        if (requestedSessionId && !targetSession) {
          res.status(404).json({ error: 'Selected attendance round not found for this event.' });
          return;
        }

        if (!targetSession) {
          const openSessions = sessions.filter(
            (s) =>
              getAttendanceWindowState({
                attendanceOpenAt: s.opensAt,
                attendanceCloseAt: s.closesAt,
                now,
              }) === 'OPEN',
          );
          targetSession = openSessions[openSessions.length - 1] ?? sessions[sessions.length - 1];
        }

        const windowState = targetSession
          ? getAttendanceWindowState({
              attendanceOpenAt: targetSession.opensAt,
              attendanceCloseAt: targetSession.closesAt,
              now,
            })
          : getAttendanceWindowState({
              attendanceOpenAt: ev.attendanceOpenAt,
              attendanceCloseAt: ev.attendanceCloseAt,
              now,
            });

        if (windowState !== 'OPEN') {
          const overallState = resolveEventWindowWithSessions(ev, sessions);
          const openTime = targetSession?.opensAt ?? ev.attendanceOpenAt;
          const reason =
            overallState === 'UPCOMING' || windowState === 'UPCOMING'
              ? `Attendance window has not opened yet. It opens at ${openTime.toLocaleString()}.`
              : 'Attendance window for this round has already closed.';
          await db.insert(attendanceAttempts).values({
            eventId,
            userId: req.authUser!.id,
            email: studentEmail,
            latitude: Number.isFinite(rawLat) ? rawLat : null,
            longitude: Number.isFinite(rawLng) ? rawLng : null,
            accuracyMeters: rawAcc,
            outcome: 'REJECTED_WINDOW_CLOSED',
            reason,
            ipAddress,
          });
          res.status(400).json({ error: reason, code: 'WINDOW_CLOSED' });
          return;
        }

        // 3. Prevent duplicate attendance submission for this session round
        const [existingRecord] = await db
          .select()
          .from(attendanceRecords)
          .where(
            and(
              eq(attendanceRecords.eventId, eventId),
              eq(attendanceRecords.eligibleStudentId, enrollment.id),
              ...(targetSession ? [eq(attendanceRecords.sessionId, targetSession.id)] : []),
            ),
          )
          .limit(1);

        if (existingRecord) {
          await db.insert(attendanceAttempts).values({
            eventId,
            userId: req.authUser!.id,
            email: studentEmail,
            latitude: Number.isFinite(rawLat) ? rawLat : null,
            longitude: Number.isFinite(rawLng) ? rawLng : null,
            accuracyMeters: rawAcc,
            outcome: 'REJECTED_DUPLICATE',
            reason: `Attendance already marked for ${targetSession?.label || 'this event'}.`,
            ipAddress,
          });
          res.status(409).json({
            error: `Your attendance has already been recorded as PRESENT for ${targetSession?.label || 'this event'}.`,
            code: 'DUPLICATE_ATTENDANCE',
          });
          return;
        }

        // 4. Fetch recent attempts by this student (last 10 min) for anti-spoofing velocity checks
        const tenMinAgo = new Date(now.getTime() - 10 * 60 * 1000);
        const recent = await db
          .select({
            latitude: attendanceAttempts.latitude,
            longitude: attendanceAttempts.longitude,
            createdAt: attendanceAttempts.createdAt,
          })
          .from(attendanceAttempts)
          .where(
            and(
              eq(attendanceAttempts.email, studentEmail),
              gte(attendanceAttempts.createdAt, tenMinAgo),
            ),
          )
          .orderBy(desc(attendanceAttempts.createdAt))
          .limit(10);

        // 5. Strict server-side Haversine + accuracy + anti-spoofing validation
        const validation = validateAttendanceGeofence({
          eventLocation: { latitude: ev.latitude, longitude: ev.longitude },
          radiusMeters: ev.radiusMeters,
          studentLocation: { latitude: rawLat, longitude: rawLng },
          accuracyMeters: rawAcc,
          recentAttempts: recent,
          now,
        });

        await db.insert(attendanceAttempts).values({
          eventId,
          userId: req.authUser!.id,
          email: studentEmail,
          latitude: Number.isFinite(rawLat) ? rawLat : null,
          longitude: Number.isFinite(rawLng) ? rawLng : null,
          accuracyMeters: rawAcc,
          distanceMeters: validation.distanceMeters >= 0 ? validation.distanceMeters : null,
          outcome: validation.outcome,
          reason: validation.reason,
          ipAddress,
        });

        if (!validation.valid) {
          res.status(400).json({
            error: validation.reason,
            code: validation.outcome,
            distanceMeters: validation.distanceMeters,
            maxAllowedMeters: validation.maxAllowedMeters,
          });
          return;
        }

        // 6. All validations passed -> persist PRESENT record + immutable modification history
        const [saved] = await db
          .insert(attendanceRecords)
          .values({
            eventId,
            sessionId: targetSession?.id ?? null,
            eligibleStudentId: enrollment.id,
            userId: req.authUser!.id,
            status: 'PRESENT',
            markedAt: now,
            studentLatitude: rawLat,
            studentLongitude: rawLng,
            accuracyMeters: rawAcc,
            distanceMeters: validation.distanceMeters,
            locationVerified: true,
            verificationNote: `${targetSession?.label || 'Session 1'}: ${validation.verificationNote}`,
            spoofRiskFlag: validation.spoofRiskFlag,
            ipAddress,
            userAgent,
          })
          .returning();

        await db.insert(attendanceModifications).values({
          eventId,
          eligibleStudentId: enrollment.id,
          attendanceRecordId: saved?.id ?? null,
          actorUserId: req.authUser!.id,
          actorEmail: studentEmail,
          previousStatus: 'PENDING',
          newStatus: 'PRESENT',
          changeSource: 'STUDENT_GEOFENCE_CHECKIN',
          reason: `${targetSession?.label || 'Session 1'}: ${validation.verificationNote}`,
        });

        let certificateAutoPrepared = false;
        try {
          const prep = await autoPrepareCertificateForPresentStudent({
            eventId,
            enrollment,
            actorUserId: ev.createdByUserId,
            ev,
          });
          certificateAutoPrepared = prep.prepared;
        } catch (prepErr) {
          console.error('Auto-prepare certificate after check-in failed:', prepErr);
        }

        res.status(201).json({
          record: saved,
          sessionId: targetSession?.id ?? null,
          distanceMeters: validation.distanceMeters,
          certificateAutoPrepared,
          message: `Attendance marked PRESENT for ${targetSession?.label || 'this session'} (${Math.round(validation.distanceMeters)}m from ${ev.locationName}).`,
        });
      } catch (error) {
        console.error('Mark attendance failed:', error);
        res.status(500).json({ error: 'Unable to record attendance. Please try again.' });
      }
    },
  );

  // Student submits absentee explanation (never modifies attendance status!)
  router.post(
    '/student/events/:id/absentee-response',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const eventId = parsePositiveInt(req.params.id);
        if (!eventId) {
          res.status(400).json({ error: 'Invalid event ID.' });
          return;
        }

        const { responseContent } = req.body as { responseContent?: string };
        const trimmed = (responseContent || '').trim();
        if (trimmed.length < 10) {
          res.status(400).json({
            error: 'Please provide a clear explanation of at least 10 characters.',
          });
          return;
        }

        const [ev] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
        if (!ev) {
          res.status(404).json({ error: 'Event not found.' });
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
          res.status(403).json({ error: 'You are not enrolled in this event.' });
          return;
        }

        const [presentRow] = await db
          .select()
          .from(attendanceRecords)
          .where(
            and(
              eq(attendanceRecords.eventId, eventId),
              eq(attendanceRecords.eligibleStudentId, enrollment.id),
              eq(attendanceRecords.status, 'PRESENT'),
            ),
          )
          .limit(1);

        if (presentRow) {
          res.status(400).json({
            error: 'You were marked PRESENT for this event; no absence explanation is needed.',
          });
          return;
        }

        if (getAttendanceWindowState(ev) !== 'CLOSED') {
          res.status(400).json({
            error: 'Absence explanations can only be submitted after the attendance window closes.',
          });
          return;
        }

        const refCode = buildReferenceCode(eventId, enrollment.id);
        const now = new Date();

        const [saved] = await db
          .insert(absenteeResponses)
          .values({
            eventId,
            eligibleStudentId: enrollment.id,
            userId: req.authUser!.id,
            studentName: enrollment.studentName,
            studentEmail,
            referenceCode: refCode,
            responseContent: trimmed,
            status: 'RESPONSE_RECEIVED',
            submittedAt: now,
          })
          .onConflictDoUpdate({
            target: [absenteeResponses.eventId, absenteeResponses.eligibleStudentId],
            set: {
              responseContent: trimmed,
              status: 'RESPONSE_RECEIVED',
              submittedAt: now,
              userId: req.authUser!.id,
            },
          })
          .returning();

        res.status(201).json({ response: saved });
      } catch (error) {
        console.error('Submit absentee response failed:', error);
        res.status(500).json({ error: 'Failed to submit absence explanation.' });
      }
    },
  );

  // Inbound email reply webhook for providers forwarding absentee replies
  router.post('/webhooks/inbound-email', async (req: Request, res: Response) => {
    try {
      const configuredSecret = process.env['INBOUND_EMAIL_WEBHOOK_SECRET']?.trim();
      if (!configuredSecret) {
        res.status(503).json({
          error: 'Inbound email webhook is not configured. Set INBOUND_EMAIL_WEBHOOK_SECRET in server environment.',
        });
        return;
      }

      const providedHeader =
        String(req.headers['x-webhook-secret'] || '').trim() ||
        String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();

      const providedBuf = Buffer.from(providedHeader);
      const expectedBuf = Buffer.from(configuredSecret);
      if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
        res.status(401).json({ error: 'Invalid webhook secret.' });
        return;
      }

      const body = req.body as { from?: string; subject?: string; text?: string };
      if (!body.from || !body.text) {
        res.status(400).json({ error: 'Inbound payload requires from and text fields.' });
        return;
      }

      const result = await parseAndProcessInboundReply({
        from: body.from,
        subject: body.subject || '',
        text: body.text,
      });

      if (!result.matched) {
        res.status(422).json(result);
        return;
      }

      res.json(result);
    } catch (error) {
      console.error('Inbound email webhook failed:', error);
      res.status(500).json({ error: 'Failed to process inbound email reply.' });
    }
  });

  // Secured scheduled reminder & queued email trigger (supports Vercel Cron or external scheduler)
  router.get('/cron/reminders', async (req: Request, res: Response) => {
    try {
      const configuredSecret = process.env['CRON_SECRET']?.trim();
      if (!configuredSecret) {
        res.status(503).json({
          error: 'CRON_SECRET is not configured in the server environment.',
        });
        return;
      }

      const providedHeader = String(req.headers.authorization || '')
        .replace(/^Bearer\s+/i, '')
        .trim();
      const providedBuf = Buffer.from(providedHeader);
      const expectedBuf = Buffer.from(configuredSecret);
      if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
        res.status(401).json({ error: 'Invalid cron authorization secret.' });
        return;
      }

      const remindersSent = await processScheduledReminders(getAppUrl(req));
      const queuedProcessed = await processQueuedEmails();
      res.json({ ok: true, remindersSent, queuedProcessed });
    } catch (error) {
      console.error('Cron reminders execution failed:', error);
      res.status(500).json({ error: 'Failed to process scheduled reminders.' });
    }
  });

  return router;
}
