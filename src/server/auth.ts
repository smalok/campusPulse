import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  absenteeResponses,
  eventCertificates,
  eventEligibleStudents,
  eventFeedback,
  eventRegistrations,
  users,
} from '../db/schema.ts';
import { verifyFirebaseIdToken } from '../lib/firebase-admin.ts';

const envSessionSecret = process.env['SESSION_SECRET']?.trim();
if (!envSessionSecret) {
  console.warn(
    process.env['VERCEL']
      ? '[CampusPulse] CRITICAL: SESSION_SECRET is not set in Vercel Environment Variables. Sessions and encrypted mail credentials will break across serverless invocations.'
      : '[CampusPulse] SESSION_SECRET is not set. Using an ephemeral secret; local email/password sessions will reset on server restart.',
  );
}
const SESSION_SECRET = envSessionSecret || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
export const SESSION_COOKIE_NAME = 'cp_session';

export function parseCookies(cookieHeader?: string): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const rawKey = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    if (!rawKey) continue;
    try {
      result[rawKey] = decodeURIComponent(rawVal);
    } catch {
      result[rawKey] = rawVal;
    }
  }
  return result;
}

function isSecureRequest(req: Request): boolean {
  const forwarded = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || forwarded.split(',')[0].trim() === 'https';
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export interface AuthenticatedUser {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: 'admin' | 'student';
  isMainAdmin: boolean;
  isActive: boolean;
  mustChangePassword: boolean;
  registerNumber: string | null;
  department: string | null;
  year: string | null;
  section: string | null;
  emailVerified: boolean;
}

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
}

export function isConfiguredAdminEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  const configured = (process.env['ADMIN_EMAILS'] || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return configured.includes(normalized);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

interface SessionPayload {
  sub: number;
  uid: string;
  email: string;
  role: 'admin' | 'student';
  exp: number;
}

export function signSessionToken(user: {
  id: number;
  uid: string;
  email: string;
  role: 'admin' | 'student';
}): string {
  const payload: SessionPayload = {
    sub: user.id,
    uid: user.uid,
    email: user.email,
    role: user.role,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `cp.${encoded}.${signature}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  if (!token.startsWith('cp.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export interface CertificateDownloadPayload {
  eventId: number;
  eligibleStudentId: number;
  email: string;
  certificateNumber: string;
  exp: number;
}

const CERTIFICATE_LINK_TTL_MS = 1000 * 60 * 60 * 24 * 180; // 180 days

export function signCertificateDownloadToken(input: {
  eventId: number;
  eligibleStudentId: number;
  email: string;
  certificateNumber: string;
}): string {
  const payload: CertificateDownloadPayload = {
    eventId: input.eventId,
    eligibleStudentId: input.eligibleStudentId,
    email: input.email.trim().toLowerCase(),
    certificateNumber: input.certificateNumber,
    exp: Date.now() + CERTIFICATE_LINK_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`cert-dl:${encoded}`)
    .digest('base64url');
  return `cpcert.${encoded}.${signature}`;
}

export function verifyCertificateDownloadToken(token: string): CertificateDownloadPayload | null {
  if (!token || !token.startsWith('cpcert.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`cert-dl:${encoded}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as CertificateDownloadPayload;
    if (
      !parsed.exp ||
      parsed.exp < Date.now() ||
      !Number.isInteger(parsed.eventId) ||
      !Number.isInteger(parsed.eligibleStudentId) ||
      !parsed.email
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function linkPendingRecordsToUser(
  userId: number,
  normalizedEmail: string,
): Promise<void> {
  await db
    .update(eventEligibleStudents)
    .set({ userId })
    .where(and(eq(eventEligibleStudents.email, normalizedEmail), isNull(eventEligibleStudents.userId)));

  await db
    .update(absenteeResponses)
    .set({ userId })
    .where(and(eq(absenteeResponses.studentEmail, normalizedEmail), isNull(absenteeResponses.userId)));

  await db
    .update(eventRegistrations)
    .set({ userId })
    .where(and(eq(eventRegistrations.email, normalizedEmail), isNull(eventRegistrations.userId)));

  await db
    .update(eventFeedback)
    .set({ userId })
    .where(and(eq(eventFeedback.studentEmail, normalizedEmail), isNull(eventFeedback.userId)));

  await db
    .update(eventCertificates)
    .set({ userId })
    .where(and(eq(eventCertificates.recipientEmail, normalizedEmail), isNull(eventCertificates.userId)));
}

async function hasAnyActiveMainAdmin(): Promise<boolean> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'admin'), eq(users.isMainAdmin, true), eq(users.isActive, true)))
    .limit(1);
  return rows.length > 0;
}

/**
 * Ensures emails listed in `.env` ADMIN_EMAILS / OWNER_ADMIN_EMAIL receive Main Admin
 * privileges automatically (unless explicitly demoted in-app), and backfills at least one
 * Main Admin for pre-migration admin accounts when zero active Main Admins exist.
 */
export async function ensureAdminElevation(
  userRow: typeof users.$inferSelect,
): Promise<typeof users.$inferSelect> {
  if (!userRow.isActive || userRow.mainAdminDemoted || userRow.isMainAdmin) {
    return userRow;
  }

  const isEnvAdmin = isConfiguredAdminEmail(userRow.email);
  const needsFallbackOwner = userRow.role === 'admin' && !(await hasAnyActiveMainAdmin());
  if (!isEnvAdmin && !needsFallbackOwner) {
    return userRow;
  }

  const [updated] = await db
    .update(users)
    .set({ role: 'admin', isMainAdmin: true })
    .where(eq(users.id, userRow.id))
    .returning();
  return updated || userRow;
}

export async function syncFirebaseUserToDb(
  uid: string,
  email: string,
  displayName?: string,
  emailVerified = true,
): Promise<AuthenticatedUser> {
  const normalizedEmail = email.trim().toLowerCase();
  const fallbackName = displayName?.trim() || normalizedEmail.split('@')[0] || 'Campus User';

  try {
    const existingByUid = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    if (existingByUid[0]) {
      let u = existingByUid[0];
      const nextName = displayName?.trim() || u.name;
      const needsProfileSync =
        (emailVerified && !u.emailVerified) || (nextName !== u.name);
      if (needsProfileSync) {
        const [updated] = await db
          .update(users)
          .set({
            name: nextName,
            emailVerified: u.emailVerified || emailVerified,
          })
          .where(eq(users.id, u.id))
          .returning();
        if (updated) u = updated;
      }
      u = await ensureAdminElevation(u);
      await linkPendingRecordsToUser(u.id, normalizedEmail);
      return toAuthUser(u);
    }

    const existingByEmail = await db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (existingByEmail[0]) {
      let u = existingByEmail[0];
      const [updated] = await db
        .update(users)
        .set({
          uid,
          name: displayName?.trim() || u.name,
          emailVerified: u.emailVerified || emailVerified,
        })
        .where(eq(users.id, u.id))
        .returning();
      if (updated) u = updated;
      u = await ensureAdminElevation(u);
      await linkPendingRecordsToUser(u.id, normalizedEmail);
      return toAuthUser(u);
    }

    const isEnvAdmin = isConfiguredAdminEmail(normalizedEmail);
    const assignedRole: 'admin' | 'student' = isEnvAdmin ? 'admin' : 'student';

    const inserted = await db
      .insert(users)
      .values({
        uid,
        email: normalizedEmail,
        name: fallbackName,
        role: assignedRole,
        isMainAdmin: isEnvAdmin,
        mainAdminDemoted: false,
        isActive: true,
        mustChangePassword: false,
        emailVerified,
      })
      .onConflictDoUpdate({
        target: users.email,
        set: { uid, name: fallbackName, emailVerified },
      })
      .returning();

    const finalUser = await ensureAdminElevation(inserted[0]);
    await linkPendingRecordsToUser(finalUser.id, normalizedEmail);
    return toAuthUser(finalUser);
  } catch (error) {
    console.error('Database user sync failed:', error);
    throw new Error('Authentication synchronization failed. Please try again.', { cause: error });
  }
}

export function toAuthUser(row: typeof users.$inferSelect): AuthenticatedUser {
  return {
    id: row.id,
    uid: row.uid,
    email: row.email,
    name: row.name,
    role: row.role === 'admin' ? 'admin' : 'student',
    isMainAdmin: Boolean(row.isMainAdmin),
    isActive: row.isActive !== false,
    mustChangePassword: Boolean(row.mustChangePassword),
    registerNumber: row.registerNumber ?? null,
    department: row.department ?? null,
    year: row.year ?? null,
    section: row.section ?? null,
    emailVerified: row.emailVerified,
  };
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  let token = '';
  let fromCookie = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME].trim();
      fromCookie = true;
    }
  }

  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  // Path 1: College email/password signed session token
  if (token.startsWith('cp.')) {
    const payload = verifySessionToken(token);
    if (!payload) {
      if (fromCookie) clearSessionCookie(req, res);
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }
    try {
      const rows = await db.select().from(users).where(eq(users.id, payload.sub)).limit(1);
      if (!rows[0]) {
        if (fromCookie) clearSessionCookie(req, res);
        res.status(401).json({ error: 'Account not found.' });
        return;
      }
      if (!rows[0].isActive) {
        if (fromCookie) clearSessionCookie(req, res);
        res.status(403).json({
          error: 'This account has been deactivated by the Main Administrator.',
        });
        return;
      }
      const syncedRow = await ensureAdminElevation(rows[0]);
      req.authUser = toAuthUser(syncedRow);
      next();
      return;
    } catch (error) {
      console.error('Session lookup failed:', error);
      res.status(500).json({ error: 'Authentication verification failed.' });
      return;
    }
  }

  // Path 2: Firebase Auth ID token
  try {
    const decoded = await verifyFirebaseIdToken(token);
    if (!decoded.email) {
      res.status(401).json({ error: 'Verified email address is required.' });
      return;
    }
    if (decoded.email_verified === false) {
      res.status(401).json({ error: 'Please verify your email address before signing in.' });
      return;
    }
    const syncedUser = await syncFirebaseUserToDb(
      decoded.uid,
      decoded.email,
      typeof decoded.name === 'string' ? decoded.name : undefined,
      Boolean(decoded.email_verified ?? true),
    );
    if (!syncedUser.isActive) {
      res.status(403).json({
        error: 'This account has been deactivated by the Main Administrator.',
      });
      return;
    }
    req.authUser = syncedUser;
    next();
  } catch (error) {
    console.error('Firebase token verification failed:', error);
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
};

export const requireAdmin = (req: AuthRequest, res: Response, next: NextFunction): void => {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges are required for this action.' });
    return;
  }
  next();
};

export const requireMainAdmin = (req: AuthRequest, res: Response, next: NextFunction): void => {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.role !== 'admin' || !req.authUser.isMainAdmin) {
    res.status(403).json({
      error: 'Only the Main Administrator is authorized to manage admins or institutional mail settings.',
    });
    return;
  }
  next();
};
