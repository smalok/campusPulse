import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type express from 'express';
import ExcelJS from 'exceljs';
import { PGlite, types as pgliteTypes } from '@electric-sql/pglite';
import type { Pool } from 'pg';

const rawParsers: Record<number, (val: string) => string> = {
  [pgliteTypes.TIMESTAMP]: (val) => val,
  [pgliteTypes.TIMESTAMPTZ]: (val) => val,
  [pgliteTypes.INTERVAL]: (val) => val,
  [pgliteTypes.DATE]: (val) => val,
  1231: (val) => val,
  1115: (val) => val,
  1185: (val) => val,
  1187: (val) => val,
  1182: (val) => val,
};

let pglite: PGlite;
let baseUrl = '';
let server: ReturnType<express.Express['listen']>;

// Dynamic imports initialized after globalThis._postgresPool is mounted
let processScheduledRemindersFn: (appUrl: string) => Promise<number>;
let processQueuedEmailsFn: () => Promise<number>;
let retryEmailLogFn: (logId: number) => Promise<unknown>;
let syncFirebaseUserToDbFn: (
  uid: string,
  email: string,
  displayName?: string,
  emailVerified?: boolean,
) => Promise<{ id: number; role: string; isMainAdmin: boolean }>;

async function apiJson<T>(
  route: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  const data = text ? (JSON.parse(text) as T) : ({} as T);
  return { status: res.status, data };
}

before(async () => {
  process.env['SESSION_SECRET'] = 'test-session-secret-campuspulse-2026';
  process.env['INBOUND_EMAIL_WEBHOOK_SECRET'] = 'test-webhook-secret-2026';

  pglite = new PGlite();

  const drizzleDir = path.resolve(import.meta.dirname, '../../drizzle');
  const migrationFiles = fs
    .readdirSync(drizzleDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  for (const fileName of migrationFiles) {
    const sqlText = fs.readFileSync(path.join(drizzleDir, fileName), 'utf8');
    for (const stmt of sqlText.split('--> statement-breakpoint')) {
      const trimmed = stmt.trim();
      if (trimmed) {
        await pglite.exec(trimmed);
      }
    }
  }

  const poolShim = {
    query: async (queryOrText: string | { text: string; rowMode?: 'array' | 'object' }, params?: unknown[]) => {
      if (typeof queryOrText === 'string') {
        return pglite.query(queryOrText, params, { rowMode: 'object', parsers: rawParsers });
      }
      return pglite.query(queryOrText.text, params, {
        rowMode: queryOrText.rowMode === 'array' ? 'array' : 'object',
        parsers: rawParsers,
      });
    },
    on: () => poolShim,
    end: async () => pglite.close(),
  };

  (globalThis as unknown as { _postgresPool?: Pool })._postgresPool = poolShim as unknown as Pool;

  const [{ createExpressApp }, emailMod, authMod] = await Promise.all([
    import('./app.ts'),
    import('./email.ts'),
    import('./auth.ts'),
  ]);
  processScheduledRemindersFn = emailMod.processScheduledReminders;
  processQueuedEmailsFn = emailMod.processQueuedEmails;
  retryEmailLogFn = emailMod.retryEmailLog;
  syncFirebaseUserToDbFn = authMod.syncFirebaseUserToDb;

  const app = createExpressApp();

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (pglite) {
    await pglite.close();
  }
});

test('End-to-end RBAC, geofenced attendance, spreadsheet import, Excel isolation, emails, and absentee responses', async () => {
  // 1. Unauthenticated requests must be rejected (401)
  const unauthAdmin = await apiJson('/api/admin/dashboard');
  assert.equal(unauthAdmin.status, 401);
  const unauthStudent = await apiJson('/api/student/events');
  assert.equal(unauthStudent.status, 401);

  // 2. Bootstrap Admin Claim works once, then locks itself
  const bootstrap0 = await apiJson<{ hasLocalAdmin: boolean }>('/api/auth/bootstrap-status');
  assert.equal(bootstrap0.status, 200);
  assert.equal(bootstrap0.data.hasLocalAdmin, false);

  const claimRes = await apiJson<{
    token: string;
    user: { id: number; role: string; email: string; isMainAdmin: boolean; isActive: boolean };
  }>(
    '/api/auth/claim-admin',
    {
      method: 'POST',
      body: {
        name: 'Dr. Meera Admin',
        email: 'admin@college.edu',
        password: 'AdminPassword123',
      },
    },
  );
  assert.equal(claimRes.status, 201);
  assert.equal(claimRes.data.user.role, 'admin');
  assert.equal(claimRes.data.user.isMainAdmin, true);
  assert.equal(claimRes.data.user.isActive, true);
  const adminToken = claimRes.data.token;

  const secondClaim = await apiJson('/api/auth/claim-admin', {
    method: 'POST',
    body: {
      name: 'Attacker',
      email: 'attacker@college.edu',
      password: 'AttackerPassword123',
    },
  });
  assert.equal(secondClaim.status, 403);

  // 3. Register two student accounts (always student role)
  const stu1Reg = await apiJson<{ token: string; user: { role: string; id: number } }>(
    '/api/auth/register',
    {
      method: 'POST',
      body: {
        name: 'Aarav Nair',
        email: 'aarav@college.edu',
        password: 'StudentPassword123',
        registerNumber: 'CS22B1001',
        department: 'Computer Science',
        year: '3rd Year',
        section: 'A',
      },
    },
  );
  assert.equal(stu1Reg.status, 201);
  assert.equal(stu1Reg.data.user.role, 'student');
  const aaravToken = stu1Reg.data.token;

  const stu2Reg = await apiJson<{ token: string }>(
    '/api/auth/register',
    {
      method: 'POST',
      body: {
        name: 'Rahul Sharma',
        email: 'rahul@college.edu',
        password: 'StudentPassword123',
        registerNumber: 'CS22B1012',
        department: 'Computer Science',
        year: '3rd Year',
        section: 'A',
      },
    },
  );
  assert.equal(stu2Reg.status, 201);
  const rahulToken = stu2Reg.data.token;

  // 4. Students are strictly blocked from all admin endpoints (403)
  const studentAdminDash = await apiJson('/api/admin/dashboard', { token: aaravToken });
  assert.equal(studentAdminDash.status, 403);
  const studentCreateEv = await apiJson('/api/admin/events', {
    method: 'POST',
    token: aaravToken,
    body: { title: 'Unauthorized' },
  });
  assert.equal(studentCreateEv.status, 403);

  // 5. Admin creates an OPEN Lab event, a CLOSED Workshop event, and an UPCOMING Open-Registration event
  const now = Date.now();
  const openLabRes = await apiJson<{ event: { id: number } }>('/api/admin/events', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Distributed Systems Lab',
      description: 'Hands-on geofenced lab session.',
      eventType: 'Lab',
      eventDate: '2026-12-15',
      startTime: '09:00',
      endTime: '17:00',
      attendanceOpenAt: new Date(now - 60 * 60 * 1000).toISOString(),
      attendanceCloseAt: new Date(now + 2 * 60 * 60 * 1000).toISOString(),
      locationName: 'Lab 302',
      latitude: 13.0108,
      longitude: 80.2354,
      radiusMeters: 50,
      registrationMode: 'upload',
      reminderEnabled: true,
      reminderScheduleType: 'custom',
      reminderSendAt: new Date(now - 5 * 60 * 1000).toISOString(),
    },
  });
  assert.equal(openLabRes.status, 201);
  const openLabId = openLabRes.data.event.id;

  const closedWorkshopRes = await apiJson<{ event: { id: number } }>('/api/admin/events', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Systems Architecture Workshop',
      description: 'Closed event for absentee & Excel isolation verification.',
      eventType: 'Workshop',
      eventDate: '2026-12-15',
      startTime: '08:00',
      endTime: '10:00',
      attendanceOpenAt: new Date(now - 5 * 60 * 60 * 1000).toISOString(),
      attendanceCloseAt: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      locationName: 'Main Auditorium',
      latitude: 13.012,
      longitude: 80.237,
      radiusMeters: 60,
      registrationMode: 'upload',
      reminderEnabled: false,
    },
  });
  assert.equal(closedWorkshopRes.status, 201);
  const closedWorkshopId = closedWorkshopRes.data.event.id;

  const openRegSeminarRes = await apiJson<{ event: { id: number } }>('/api/admin/events', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Robotics Seminar',
      description: 'Open registration seminar.',
      eventType: 'Seminar',
      eventDate: '2026-12-16',
      startTime: '10:00',
      endTime: '12:00',
      attendanceOpenAt: new Date(now + 12 * 60 * 60 * 1000).toISOString(),
      attendanceCloseAt: new Date(now + 14 * 60 * 60 * 1000).toISOString(),
      locationName: 'Seminar Hall',
      latitude: 13.013,
      longitude: 80.238,
      radiusMeters: 80,
      registrationMode: 'open',
      registrationDeadline: new Date(now + 10 * 60 * 60 * 1000).toISOString(),
      reminderEnabled: false,
    },
  });
  assert.equal(openRegSeminarRes.status, 201);
  const openRegSeminarId = openRegSeminarRes.data.event.id;

  // 6. Upload XLSX roster with valid + invalid + duplicate rows -> preview & import
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Students');
  ws.addRow(['Student Name', 'Email', 'Register Number', 'Department', 'Year', 'Section']);
  ws.addRow(['Aarav Nair', 'aarav@college.edu', 'CS22B1001', 'Computer Science', '3rd Year', 'A']);
  ws.addRow(['Duplicate Aarav', 'aarav@college.edu', 'CS22B1001', 'Computer Science', '3rd Year', 'A']);
  ws.addRow(['Bad Email', 'invalid-email', 'CS22B9999', 'CSE', '3rd Year', 'B']);
  ws.addRow(['Priya Krishnan', 'priya@college.edu', 'CS22B1004', 'Computer Science', '3rd Year', 'A']);
  const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());

  const form = new FormData();
  form.append(
    'file',
    new Blob([xlsxBuf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    'lab_roster.xlsx',
  );

  const previewFetch = await fetch(`${baseUrl}/api/admin/events/${openLabId}/students/preview-upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: form,
  });
  assert.equal(previewFetch.status, 200);
  const previewJson = (await previewFetch.json()) as {
    preview: { validCount: number; duplicateInFileCount: number; invalidCount: number; rows: Array<{ status: string; studentName: string; email: string; registerNumber: string; department: string; year: string; section: string }> };
  };
  assert.equal(previewJson.preview.validCount, 2);
  assert.equal(previewJson.preview.duplicateInFileCount, 1);
  assert.equal(previewJson.preview.invalidCount, 1);

  const validStudents = previewJson.preview.rows.filter((r) => r.status === 'valid');
  const importRes = await apiJson<{ importedCount: number }>(
    `/api/admin/events/${openLabId}/students/import`,
    {
      method: 'POST',
      token: adminToken,
      body: { students: validStudents },
    },
  );
  assert.equal(importRes.status, 200);
  assert.equal(importRes.data.importedCount, 2);

  // Enroll ONLY Rahul & Divya into Closed Workshop (Aarav is NOT in Closed Workshop -> tests event isolation!)
  const addRahul = await apiJson<{ student: { id: number } }>(
    `/api/admin/events/${closedWorkshopId}/students`,
    {
      method: 'POST',
      token: adminToken,
      body: {
        studentName: 'Rahul Sharma',
        email: 'rahul@college.edu',
        registerNumber: 'CS22B1012',
        department: 'Computer Science',
      },
    },
  );
  assert.equal(addRahul.status, 201);
  const rahulEligibleId = addRahul.data.student.id;

  const addDivya = await apiJson<{ student: { id: number } }>(
    `/api/admin/events/${closedWorkshopId}/students`,
    {
      method: 'POST',
      token: adminToken,
      body: {
        studentName: 'Divya Menon',
        email: 'divya@college.edu',
        registerNumber: 'IT22B3015',
        department: 'Information Tech.',
      },
    },
  );
  assert.equal(addDivya.status, 201);

  // 7. Geofenced attendance rules
  // 7a. Unregistered student (Rahul) cannot mark attendance on Open Lab
  const unregCheckin = await apiJson<{ code: string }>(
    `/api/student/events/${openLabId}/attendance`,
    {
      method: 'POST',
      token: rahulToken,
      body: { latitude: 13.0108, longitude: 80.2354, accuracyMeters: 10 },
    },
  );
  assert.equal(unregCheckin.status, 403);
  assert.equal(unregCheckin.data.code, 'NOT_ELIGIBLE');

  // 7b. Student outside permitted radius cannot mark attendance
  const outsideCheckin = await apiJson<{ code: string }>(
    `/api/student/events/${openLabId}/attendance`,
    {
      method: 'POST',
      token: aaravToken,
      body: { latitude: 13.015, longitude: 80.2354, accuracyMeters: 10 },
    },
  );
  assert.equal(outsideCheckin.status, 400);
  assert.equal(outsideCheckin.data.code, 'REJECTED_OUT_OF_RADIUS');

  // 7c. Student inside radius marks attendance PRESENT
  const insideCheckin = await apiJson<{ distanceMeters: number }>(
    `/api/student/events/${openLabId}/attendance`,
    {
      method: 'POST',
      token: aaravToken,
      body: { latitude: 13.01085, longitude: 80.23542, accuracyMeters: 12 },
    },
  );
  assert.equal(insideCheckin.status, 201);
  assert.ok(insideCheckin.data.distanceMeters <= 50);

  // 7d. Duplicate attendance blocked
  const dupCheckin = await apiJson<{ code: string }>(
    `/api/student/events/${openLabId}/attendance`,
    {
      method: 'POST',
      token: aaravToken,
      body: { latitude: 13.01085, longitude: 80.23542, accuracyMeters: 12 },
    },
  );
  assert.equal(dupCheckin.status, 409);
  assert.equal(dupCheckin.data.code, 'DUPLICATE_ATTENDANCE');

  // 7e. Closed window rejects check-in
  const closedCheckin = await apiJson<{ code: string }>(
    `/api/student/events/${closedWorkshopId}/attendance`,
    {
      method: 'POST',
      token: rahulToken,
      body: { latitude: 13.012, longitude: 80.237, accuracyMeters: 10 },
    },
  );
  assert.equal(closedCheckin.status, 400);
  assert.equal(closedCheckin.data.code, 'WINDOW_CLOSED');

  // 8. Student self-registration (discoverable event) + duplicate prevention + closed-mode rejection
  const stuDiscover = await apiJson<{ discoverableEvents: Array<{ id: number }> }>(
    '/api/student/events',
    { token: aaravToken },
  );
  assert.equal(stuDiscover.status, 200);
  assert.ok(stuDiscover.data.discoverableEvents.some((e) => e.id === openRegSeminarId));

  const selfRegOk = await apiJson(`/api/student/events/${openRegSeminarId}/register`, {
    method: 'POST',
    token: aaravToken,
  });
  assert.equal(selfRegOk.status, 201);

  const selfRegDup = await apiJson(`/api/student/events/${openRegSeminarId}/register`, {
    method: 'POST',
    token: aaravToken,
  });
  assert.equal(selfRegDup.status, 409);

  // Open Lab has registrationMode 'upload' -> self-registration denied
  const selfRegDenied = await apiJson(`/api/student/events/${openLabId}/register`, {
    method: 'POST',
    token: rahulToken,
  });
  assert.equal(selfRegDenied.status, 403);

  // 9. Absentee identification only after close + Event-wise Excel export isolation
  const openLabDetail = await apiJson<{
    stats: { presentCount: number; absentCount: number; pendingCount: number };
    absentStudents: Array<{ status: string }>;
    attendanceModifications: Array<{ changeSource: string; newStatus: string }>;
  }>(`/api/admin/events/${openLabId}`, { token: adminToken });
  assert.equal(openLabDetail.status, 200);
  assert.equal(openLabDetail.data.stats.presentCount, 1);
  assert.equal(openLabDetail.data.stats.absentCount, 0);
  assert.equal(openLabDetail.data.stats.pendingCount, 1);
  assert.equal(openLabDetail.data.absentStudents[0].status, 'PENDING');
  assert.equal(openLabDetail.data.attendanceModifications[0].changeSource, 'STUDENT_GEOFENCE_CHECKIN');

  // Export Excel for Closed Workshop -> must include Rahul & Divya as ABSENT, and ZERO students from Open Lab
  const excelRes = await fetch(`${baseUrl}/api/admin/events/${closedWorkshopId}/export-excel`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(excelRes.status, 200);
  const excelBuf = Buffer.from(await excelRes.arrayBuffer());
  const exportedWb = new ExcelJS.Workbook();
  await exportedWb.xlsx.load(excelBuf as unknown as ArrayBuffer);
  const sheet = exportedWb.getWorksheet('Attendance Report');
  assert.ok(sheet);
  assert.equal(sheet.getCell('A1').value, 'ATTENDANCE REPORT — Systems Architecture Workshop');
  const exportedEmails = [sheet.getCell('B11').value, sheet.getCell('B12').value];
  assert.deepEqual(exportedEmails, ['divya@college.edu', 'rahul@college.edu']);
  assert.equal(sheet.getCell('G11').value, 'ABSENT');
  assert.equal(sheet.getCell('G12').value, 'ABSENT');
  assert.equal(sheet.getCell('A13').value, null);

  // 10. Automated reminder scheduler & personalized absentee emails + dedupe + retry
  const remSent1 = await processScheduledRemindersFn(baseUrl);
  assert.equal(remSent1, 2); // Open Lab had 2 eligible students & due custom reminder
  const remSent2 = await processScheduledRemindersFn(baseUrl);
  assert.equal(remSent2, 0); // Must not double-send on subsequent tick

  const sendAbs = await apiJson<{
    summary: {
      sentCount: number;
      skippedDuplicates: number;
      logs: Array<{ id: number; recipientEmail: string; recipientName: string; body: string; subject: string }>;
    };
  }>(`/api/admin/events/${closedWorkshopId}/email/send`, {
    method: 'POST',
    token: adminToken,
    body: {
      emailType: 'ABSENTEE_NOTIFICATION',
      mode: 'all_absentees',
      subject: 'Absence Notice – {{event_name}}',
      body: 'Hello {{student_name}}, ref {{reference_code}} link {{app_link}}',
    },
  });
  assert.equal(sendAbs.status, 200);
  assert.equal(sendAbs.data.summary.sentCount, 2);
  for (const log of sendAbs.data.summary.logs) {
    assert.ok(log.body.includes(log.recipientName));
    assert.ok(log.body.includes('?action=respond&eventId='));
    assert.match(log.subject, /\[EVT\d+-STU\d+-[A-Z0-9]{6}\]/);
  }

  // Re-sending without forceResend must skip duplicates
  const sendAbsDup = await apiJson<{ summary: { sentCount: number; skippedDuplicates: number } }>(
    `/api/admin/events/${closedWorkshopId}/email/send`,
    {
      method: 'POST',
      token: adminToken,
      body: {
        emailType: 'ABSENTEE_NOTIFICATION',
        mode: 'all_absentees',
        subject: 'Absence Notice – {{event_name}}',
        body: 'Hello {{student_name}}',
      },
    },
  );
  assert.equal(sendAbsDup.status, 200);
  assert.equal(sendAbsDup.data.summary.sentCount, 0);
  assert.equal(sendAbsDup.data.summary.skippedDuplicates, 2);

  // Retry failed log safely increments retryCount
  const firstLogId = sendAbs.data.summary.logs[0].id;
  await pglite.query(`UPDATE email_logs SET status = 'FAILED' WHERE id = $1`, [firstLogId]);
  const retryRes = await apiJson<{ emailLog: { status: string; retryCount: number } }>(
    `/api/admin/emails/${firstLogId}/retry`,
    { method: 'POST', token: adminToken },
  );
  assert.equal(retryRes.status, 200);
  assert.equal(retryRes.data.emailLog.status, 'SENT');
  assert.equal(retryRes.data.emailLog.retryCount, 1);

  // Ensure queue worker handles empty queue cleanly
  const processedQ = await processQueuedEmailsFn();
  assert.equal(processedQ, 0);
  assert.equal(typeof retryEmailLogFn, 'function');

  // 11. Student response submission, inbound email reply webhook & admin review (never flips ABSENT -> PRESENT)
  const stuResp = await apiJson<{ response: { id: number; referenceCode: string; status: string } }>(
    `/api/student/events/${closedWorkshopId}/absentee-response`,
    {
      method: 'POST',
      token: rahulToken,
      body: { responseContent: 'I had a scheduled medical checkup at the campus clinic.' },
    },
  );
  assert.equal(stuResp.status, 201);
  assert.equal(stuResp.data.response.status, 'RESPONSE_RECEIVED');

  // Inbound webhook rejects unauthorized secret and accepts valid secret + reference code
  const badWebhook = await fetch(`${baseUrl}/api/webhooks/inbound-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'wrong-secret' },
    body: JSON.stringify({ from: 'rahul@college.edu', subject: 'Re: Absence', text: 'Update' }),
  });
  assert.equal(badWebhook.status, 401);

  const okWebhook = await fetch(`${baseUrl}/api/webhooks/inbound-email`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-secret': 'test-webhook-secret-2026',
    },
    body: JSON.stringify({
      from: 'Rahul Sharma <rahul@college.edu>',
      subject: `Re: Absence [${stuResp.data.response.referenceCode}]`,
      text: 'Attaching follow-up clinic certificate number 4421.',
    }),
  });
  assert.equal(okWebhook.status, 200);

  // Admin marks response RESOLVED -> Rahul's attendance MUST remain ABSENT
  const reviewRes = await apiJson<{ response: { status: string } }>(
    `/api/admin/responses/${stuResp.data.response.id}`,
    {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'RESOLVED', adminRemarks: 'Verified clinic slip.' },
    },
  );
  assert.equal(reviewRes.status, 200);
  assert.equal(reviewRes.data.response.status, 'RESOLVED');

  const closedDetailAfter = await apiJson<{
    presentStudents: Array<{ eligibleStudentId: number }>;
    absentStudents: Array<{ eligibleStudentId: number; status: string }>;
  }>(`/api/admin/events/${closedWorkshopId}`, { token: adminToken });
  assert.equal(closedDetailAfter.data.presentStudents.length, 0);
  const rahulRow = closedDetailAfter.data.absentStudents.find(
    (s) => s.eligibleStudentId === rahulEligibleId,
  );
  assert.ok(rahulRow);
  assert.equal(rahulRow.status, 'ABSENT');

  // 12. Student profile update works for own profile
  const profilePatch = await apiJson<{ user: { section: string; registerNumber: string } }>(
    '/api/auth/profile',
    {
      method: 'PATCH',
      token: rahulToken,
      body: {
        name: 'Rahul Sharma',
        registerNumber: 'CS22B1012',
        department: 'Computer Science',
        year: '4th Year',
        section: 'B',
      },
    },
  );
  assert.equal(profilePatch.status, 200);
  assert.equal(profilePatch.data.user.section, 'B');

  // 13. Admin manual attendance override requires reason and records immutable modification history
  const badOverride = await apiJson(
    `/api/admin/events/${closedWorkshopId}/students/${rahulEligibleId}/attendance-override`,
    {
      method: 'POST',
      token: adminToken,
      body: { status: 'PRESENT', reason: 'ok' },
    },
  );
  assert.equal(badOverride.status, 400);

  const okOverride = await apiJson<{ updated: boolean; previousStatus: string; newStatus: string }>(
    `/api/admin/events/${closedWorkshopId}/students/${rahulEligibleId}/attendance-override`,
    {
      method: 'POST',
      token: adminToken,
      body: { status: 'PRESENT', reason: 'Verified signed physical attendance sheet.' },
    },
  );
  assert.equal(okOverride.status, 200);
  assert.equal(okOverride.data.previousStatus, 'ABSENT');
  assert.equal(okOverride.data.newStatus, 'PRESENT');

  const detailWithMod = await apiJson<{
    attendanceModifications: Array<{ changeSource: string; previousStatus: string; newStatus: string }>;
  }>(`/api/admin/events/${closedWorkshopId}`, { token: adminToken });
  assert.equal(detailWithMod.data.attendanceModifications[0].changeSource, 'ADMIN_MANUAL_OVERRIDE');

  // 14. Bulk email (> 5 recipients) queues asynchronously and background worker processes all QUEUED rows
  const bulkEventRes = await apiJson<{ event: { id: number } }>('/api/admin/events', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Bulk Queue Verification Workshop',
      description: 'Tests queued background email batching.',
      eventType: 'Workshop',
      eventDate: '2026-12-15',
      startTime: '08:00',
      endTime: '10:00',
      attendanceOpenAt: new Date(now - 5 * 60 * 60 * 1000).toISOString(),
      attendanceCloseAt: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      locationName: 'Auditorium',
      latitude: 13.012,
      longitude: 80.237,
      radiusMeters: 60,
      registrationMode: 'upload',
      reminderEnabled: false,
    },
  });
  const bulkEventId = bulkEventRes.data.event.id;
  await apiJson(`/api/admin/events/${bulkEventId}/students/import`, {
    method: 'POST',
    token: adminToken,
    body: {
      students: Array.from({ length: 7 }, (_, i) => ({
        studentName: `Student ${i + 1}`,
        email: `student${i + 1}@college.edu`,
      })),
    },
  });

  const queuedSend = await apiJson<{ summary: { queuedCount: number; sentCount: number } }>(
    `/api/admin/events/${bulkEventId}/email/send`,
    {
      method: 'POST',
      token: adminToken,
      body: {
        emailType: 'ABSENTEE_NOTIFICATION',
        mode: 'all_absentees',
        subject: 'Bulk Notice – {{event_name}}',
        body: 'Hi {{student_name}}, ref {{reference_code}}',
      },
    },
  );
  assert.equal(queuedSend.status, 200);
  assert.equal(queuedSend.data.summary.queuedCount, 7);

  // Background setImmediate worker drains QUEUED emails; calling processQueuedEmailsFn ensures completion
  await processQueuedEmailsFn();
  const bulkDetail = await apiJson<{ emailLogs: Array<{ status: string }> }>(
    `/api/admin/events/${bulkEventId}`,
    { token: adminToken },
  );
  assert.equal(bulkDetail.data.emailLogs.length, 7);
  assert.equal(
    bulkDetail.data.emailLogs.every((l) => l.status === 'SENT'),
    true,
  );

  // 15. Verify PostgreSQL RLS policy isolates student queries when executed as a non-owner DB role
  await pglite.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rls_student_role') THEN
        CREATE ROLE rls_student_role NOLOGIN;
      END IF;
    END
    $$;
    GRANT USAGE ON SCHEMA public TO rls_student_role;
    GRANT SELECT ON public.absentee_responses, public.email_logs, public.events, public.event_eligible_students, public.users TO rls_student_role;
  `);
  await pglite.exec('BEGIN');
  await pglite.exec(`SET LOCAL ROLE rls_student_role`);
  await pglite.exec(`SET LOCAL app.current_user_email = 'aarav@college.edu'`);
  await pglite.exec(`SET LOCAL app.current_user_role = 'student'`);
  const rlsResponses = await pglite.query<{ student_email: string }>(
    `SELECT student_email FROM public.absentee_responses`,
  );
  const rlsEmails = await pglite.query<{ recipient_email: string }>(
    `SELECT recipient_email FROM public.email_logs`,
  );
  await pglite.exec('ROLLBACK');

  assert.equal(
    rlsResponses.rows.some((r) => r.student_email === 'rahul@college.edu'),
    false,
  );
  assert.equal(
    rlsEmails.rows.every((r) => r.recipient_email === 'aarav@college.edu'),
    true,
  );
});

test('Multi-Main-Admin hierarchy, ADMIN_EMAILS elevation, grant/transfer/demote, encrypted SMTP settings, and mail_settings RLS', async () => {
  // 1. Sign in as the Main Admin claimed earlier
  const mainLogin = await apiJson<{
    token: string;
    user: { id: number; isMainAdmin: boolean; isActive: boolean };
  }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@college.edu', password: 'AdminPassword123' },
  });
  assert.equal(mainLogin.status, 200);
  assert.equal(mainLogin.data.user.isMainAdmin, true);
  const mainToken = mainLogin.data.token;
  const mainAdminId = mainLogin.data.user.id;

  // 2. Emails listed in ADMIN_EMAILS (.env) receive Main Admin automatically, respecting explicit demotion
  const prevAdminEmails = process.env['ADMIN_EMAILS'];
  process.env['ADMIN_EMAILS'] = 'dean.main@college.edu';
  let deanUserId = 0;
  try {
    const syncedDean = await syncFirebaseUserToDbFn(
      'firebase:dean-main',
      'dean.main@college.edu',
      'Dr. Dean Main',
      true,
    );
    assert.equal(syncedDean.role, 'admin');
    assert.equal(syncedDean.isMainAdmin, true);
    deanUserId = syncedDean.id;

    // Demoting an ADMIN_EMAILS co-main admin sticks across subsequent syncs
    const demoteDean = await apiJson<{ admin: { isMainAdmin: boolean } }>(
      `/api/admin/admins/${deanUserId}/main-admin`,
      { method: 'POST', token: mainToken, body: { mode: 'demote' } },
    );
    assert.equal(demoteDean.status, 200);
    assert.equal(demoteDean.data.admin.isMainAdmin, false);

    const reSyncedDean = await syncFirebaseUserToDbFn(
      'firebase:dean-main',
      'dean.main@college.edu',
      'Dr. Dean Main',
      true,
    );
    assert.equal(reSyncedDean.isMainAdmin, false);

    await apiJson(`/api/admin/admins/${deanUserId}`, { method: 'DELETE', token: mainToken });
  } finally {
    if (prevAdminEmails === undefined) {
      delete process.env['ADMIN_EMAILS'];
    } else {
      process.env['ADMIN_EMAILS'] = prevAdminEmails;
    }
  }

  // 3. Main Admin provisions a Sub-Admin account with a temporary password
  const createSub = await apiJson<{
    admin: {
      id: number;
      email: string;
      isMainAdmin: boolean;
      isActive: boolean;
      mustChangePassword: boolean;
    };
  }>('/api/admin/admins', {
    method: 'POST',
    token: mainToken,
    body: {
      name: 'Prof. Kiran SubAdmin',
      email: 'kiran.admin@college.edu',
      password: 'TempSubPassword123',
      mustChangePassword: true,
    },
  });
  assert.equal(createSub.status, 201);
  assert.equal(createSub.data.admin.isMainAdmin, false);
  assert.equal(createSub.data.admin.isActive, true);
  assert.equal(createSub.data.admin.mustChangePassword, true);
  const subAdminId = createSub.data.admin.id;

  // 4. Sub-Admin signs in, can access operational admin routes, but is blocked from Main-Admin-only routes
  const subLogin = await apiJson<{
    token: string;
    user: { isMainAdmin: boolean; mustChangePassword: boolean };
  }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'kiran.admin@college.edu', password: 'TempSubPassword123' },
  });
  assert.equal(subLogin.status, 200);
  assert.equal(subLogin.data.user.isMainAdmin, false);
  assert.equal(subLogin.data.user.mustChangePassword, true);
  let subToken = subLogin.data.token;

  const subDash = await apiJson('/api/admin/dashboard', { token: subToken });
  assert.equal(subDash.status, 200);

  const subBlockedAdmins = await apiJson('/api/admin/admins', { token: subToken });
  assert.equal(subBlockedAdmins.status, 403);
  const subBlockedMailGet = await apiJson('/api/admin/mail-settings', { token: subToken });
  assert.equal(subBlockedMailGet.status, 403);
  const subBlockedMailPut = await apiJson('/api/admin/mail-settings', {
    method: 'PUT',
    token: subToken,
    body: { smtpHost: 'smtp.gmail.com', smtpPort: 587, smtpUser: 'x@gmail.com', smtpPass: '12345678' },
  });
  assert.equal(subBlockedMailPut.status, 403);

  // 5. Sub-Admin updates their own password -> mustChangePassword clears and old password is invalidated
  const pwdChange = await apiJson<{
    token: string;
    user: { mustChangePassword: boolean };
  }>('/api/auth/change-password', {
    method: 'POST',
    token: subToken,
    body: {
      currentPassword: 'TempSubPassword123',
      newPassword: 'PersonalSubPassword#2026',
    },
  });
  assert.equal(pwdChange.status, 200);
  assert.equal(pwdChange.data.user.mustChangePassword, false);
  subToken = pwdChange.data.token;

  const oldPwdLogin = await apiJson('/api/auth/login', {
    method: 'POST',
    body: { email: 'kiran.admin@college.edu', password: 'TempSubPassword123' },
  });
  assert.equal(oldPwdLogin.status, 401);

  // 6. Main Admin saves centralized Gmail SMTP credentials; password is encrypted with AES-256-GCM and never returned
  const saveMail = await apiJson<{
    settings: {
      source: string;
      configured: boolean;
      enabled: boolean;
      smtpUserMasked: string;
      hasPasswordSaved: boolean;
      smtpPass?: string;
      smtpPassEncrypted?: string;
    };
  }>('/api/admin/mail-settings', {
    method: 'PUT',
    token: mainToken,
    body: {
      smtpHost: 'smtp.gmail.com',
      smtpPort: 587,
      smtpUser: 'college.attendance@gmail.com',
      smtpPass: 'abcd efgh ijkl mnop',
      smtpFrom: 'CampusPulse Admin <college.attendance@gmail.com>',
      enabled: true,
    },
  });
  assert.equal(saveMail.status, 200);
  assert.equal(saveMail.data.settings.source, 'DB');
  assert.equal(saveMail.data.settings.configured, true);
  assert.equal(saveMail.data.settings.hasPasswordSaved, true);
  assert.equal(saveMail.data.settings.smtpUserMasked, 'co****************@gmail.com');
  assert.equal(saveMail.data.settings.smtpPass, undefined);
  assert.equal(saveMail.data.settings.smtpPassEncrypted, undefined);

  const dbMailRows = await pglite.query<{ smtp_pass_encrypted: string }>(
    'SELECT smtp_pass_encrypted FROM public.mail_settings LIMIT 1',
  );
  assert.match(dbMailRows.rows[0].smtp_pass_encrypted, /^v1:/);
  assert.equal(dbMailRows.rows[0].smtp_pass_encrypted.includes('abcdefghijklmnop'), false);

  // Sub-Admin can view masked delivery readiness only
  const subMailStatus = await apiJson<{
    configured: boolean;
    smtpUserMasked: string;
    smtpPass?: string;
  }>('/api/admin/mail-status', { token: subToken });
  assert.equal(subMailStatus.status, 200);
  assert.equal(subMailStatus.data.configured, true);
  assert.equal(subMailStatus.data.smtpUserMasked, 'co****************@gmail.com');
  assert.equal(subMailStatus.data.smtpPass, undefined);

  // Disable SMTP after encryption verification so offline tests log to INTERNAL_OUTBOX deterministically
  const disableMail = await apiJson<{ settings: { enabled: boolean; configured: boolean } }>(
    '/api/admin/mail-settings',
    {
      method: 'PUT',
      token: mainToken,
      body: { enabled: false },
    },
  );
  assert.equal(disableMail.status, 200);
  assert.equal(disableMail.data.settings.enabled, false);
  assert.equal(disableMail.data.settings.configured, false);

  // 7. Sub-Admin sends a web-link absentee notice; verify delivery uses web link without "reply to this email"
  const subEvent = await apiJson<{ event: { id: number } }>('/api/admin/events', {
    method: 'POST',
    token: subToken,
    body: {
      title: 'Cloud Architecture Lab',
      description: 'Sub-admin managed absentee notification test.',
      eventType: 'Lab',
      eventDate: '2026-12-16',
      startTime: '09:00',
      endTime: '11:00',
      attendanceOpenAt: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
      attendanceCloseAt: new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString(),
      locationName: 'Cloud Lab',
      latitude: 13.011,
      longitude: 80.236,
      radiusMeters: 50,
      registrationMode: 'upload',
      reminderEnabled: false,
    },
  });
  assert.equal(subEvent.status, 201);
  const subEventId = subEvent.data.event.id;

  await apiJson(`/api/admin/events/${subEventId}/students/import`, {
    method: 'POST',
    token: subToken,
    body: {
      students: [{ studentName: 'Aarav Nair', email: 'aarav@college.edu' }],
    },
  });

  const subSend = await apiJson<{ summary: { sentCount: number } }>(
    `/api/admin/events/${subEventId}/email/send`,
    {
      method: 'POST',
      token: subToken,
      body: {
        emailType: 'ABSENTEE_NOTIFICATION',
        mode: 'all_absentees',
        subject: 'Absent Notice – {{event_name}}',
        body: 'Dear {{student_name}}, submit your response via {{app_link}} (Ref: {{reference_code}}).',
      },
    },
  );
  assert.equal(subSend.status, 200);
  assert.equal(subSend.data.summary.sentCount, 1);

  const sentDetails = await apiJson<{ emailLogs: Array<{ body: string }> }>(
    `/api/admin/events/${subEventId}`,
    { token: subToken },
  );
  assert.match(
    sentDetails.data.emailLogs[0].body,
    new RegExp(`\\?action=respond&eventId=${subEventId}&ref=EVT${subEventId}-STU`),
  );

  // 8. PostgreSQL RLS hides mail_settings even from an active sub-admin DB session
  await pglite.exec(`
    GRANT SELECT ON public.mail_settings TO rls_student_role;
  `);
  await pglite.exec('BEGIN');
  await pglite.exec(`SET LOCAL ROLE rls_student_role`);
  await pglite.exec(`SET LOCAL app.current_user_email = 'kiran.admin@college.edu'`);
  await pglite.exec(`SET LOCAL app.current_user_role = 'admin'`);
  const rlsSubMail = await pglite.query('SELECT id FROM public.mail_settings');
  await pglite.exec('ROLLBACK');
  assert.equal(rlsSubMail.rows.length, 0);

  // 9. Main Admin deactivates Sub-Admin -> existing token and login are immediately rejected (403)
  const deactivateRes = await apiJson<{ admin: { isActive: boolean } }>(
    `/api/admin/admins/${subAdminId}`,
    {
      method: 'PATCH',
      token: mainToken,
      body: { isActive: false },
    },
  );
  assert.equal(deactivateRes.status, 200);
  assert.equal(deactivateRes.data.admin.isActive, false);

  const deactivatedSessionUse = await apiJson('/api/admin/dashboard', { token: subToken });
  assert.equal(deactivatedSessionUse.status, 403);

  const deactivatedLogin = await apiJson('/api/auth/login', {
    method: 'POST',
    body: { email: 'kiran.admin@college.edu', password: 'PersonalSubPassword#2026' },
  });
  assert.equal(deactivatedLogin.status, 403);

  // 10. Sole active Main Admin cannot be disabled, deleted, or self-demoted
  const cannotDisableMain = await apiJson(`/api/admin/admins/${mainAdminId}`, {
    method: 'PATCH',
    token: mainToken,
    body: { isActive: false },
  });
  assert.equal(cannotDisableMain.status, 400);

  const cannotDeleteMain = await apiJson(`/api/admin/admins/${mainAdminId}`, {
    method: 'DELETE',
    token: mainToken,
  });
  assert.equal(cannotDeleteMain.status, 400);

  const cannotDemoteLastMain = await apiJson(`/api/admin/admins/${mainAdminId}/main-admin`, {
    method: 'POST',
    token: mainToken,
    body: { mode: 'demote' },
  });
  assert.equal(cannotDemoteLastMain.status, 400);

  // 11. Reactivate Sub-Admin, grant Co-Main Admin (staying Main Admin), demote, then Transfer Main Admin
  const reactivateSub = await apiJson<{ admin: { isActive: boolean } }>(
    `/api/admin/admins/${subAdminId}`,
    {
      method: 'PATCH',
      token: mainToken,
      body: { isActive: true },
    },
  );
  assert.equal(reactivateSub.status, 200);
  assert.equal(reactivateSub.data.admin.isActive, true);

  // Re-authenticate active sub-admin
  const reSubLogin = await apiJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'kiran.admin@college.edu', password: 'PersonalSubPassword#2026' },
  });
  assert.equal(reSubLogin.status, 200);
  const activeSubToken = reSubLogin.data.token;

  // Grant Co-Main Admin -> both remain Main Admins with access to /api/admin/admins and /api/admin/mail-settings
  const grantCoMain = await apiJson<{
    admin: { isMainAdmin: boolean };
    currentUser: { isMainAdmin: boolean };
  }>(`/api/admin/admins/${subAdminId}/main-admin`, {
    method: 'POST',
    token: mainToken,
    body: { mode: 'grant' },
  });
  assert.equal(grantCoMain.status, 200);
  assert.equal(grantCoMain.data.admin.isMainAdmin, true);
  assert.equal(grantCoMain.data.currentUser.isMainAdmin, true);

  const coMainAccessAdmins = await apiJson('/api/admin/admins', { token: activeSubToken });
  assert.equal(coMainAccessAdmins.status, 200);
  const originalMainStillAdmins = await apiJson('/api/admin/admins', { token: mainToken });
  assert.equal(originalMainStillAdmins.status, 200);

  // Demote Co-Main back to Sub-Admin
  const demoteSub = await apiJson<{ admin: { isMainAdmin: boolean } }>(
    `/api/admin/admins/${subAdminId}/main-admin`,
    {
      method: 'POST',
      token: mainToken,
      body: { mode: 'demote' },
    },
  );
  assert.equal(demoteSub.status, 200);
  assert.equal(demoteSub.data.admin.isMainAdmin, false);

  const revokedAdminsCheck = await apiJson('/api/admin/admins', { token: activeSubToken });
  assert.equal(revokedAdminsCheck.status, 403);

  // Transfer Main Admin -> target becomes Main Admin, original Main Admin steps down to Sub-Admin immediately
  const transferRes = await apiJson<{
    admin: { isMainAdmin: boolean };
    currentUser: { isMainAdmin: boolean };
  }>(`/api/admin/admins/${subAdminId}/main-admin`, {
    method: 'POST',
    token: mainToken,
    body: { mode: 'transfer' },
  });
  assert.equal(transferRes.status, 200);
  assert.equal(transferRes.data.admin.isMainAdmin, true);
  assert.equal(transferRes.data.currentUser.isMainAdmin, false);

  const oldMainNowBlocked = await apiJson('/api/admin/admins', { token: mainToken });
  assert.equal(oldMainNowBlocked.status, 403);
  const newMainNowAllowed = await apiJson('/api/admin/admins', { token: activeSubToken });
  assert.equal(newMainNowAllowed.status, 200);

  // Transfer back to original Main Admin, then delete the Sub-Admin cleanly
  const transferBack = await apiJson<{ admin: { isMainAdmin: boolean } }>(
    `/api/admin/admins/${mainAdminId}/main-admin`,
    {
      method: 'POST',
      token: activeSubToken,
      body: { mode: 'transfer' },
    },
  );
  assert.equal(transferBack.status, 200);
  assert.equal(transferBack.data.admin.isMainAdmin, true);

  const deleteSub = await apiJson<{ deleted: boolean }>(`/api/admin/admins/${subAdminId}`, {
    method: 'DELETE',
    token: mainToken,
  });
  assert.equal(deleteSub.status, 200);
  assert.equal(deleteSub.data.deleted, true);

  const listAfterDelete = await apiJson<{ admins: Array<{ id: number }> }>('/api/admin/admins', {
    token: mainToken,
  });
  assert.equal(listAfterDelete.data.admins.some((a) => a.id === subAdminId), false);
});

test('HttpOnly session cookies persist across refreshes, Cache-Control disables API caching, logout clears cookie, and email/draft requires live Gemini', async () => {
  // 1. Login issues an HttpOnly SameSite=Lax cp_session cookie and Cache-Control: no-store
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@college.edu', password: 'AdminPassword123' }),
  });
  assert.equal(loginRes.status, 200);
  assert.match(loginRes.headers.get('cache-control') || '', /no-store/);
  const setCookie = loginRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /cp_session=cp\./);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);

  const cookiePair = setCookie.split(';')[0];

  // 2. Subsequent requests using ONLY the cookie (simulating browser page refresh without JS RAM token) succeed
  const meWithCookie = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Cookie: cookiePair },
  });
  assert.equal(meWithCookie.status, 200);
  const mePayload = (await meWithCookie.json()) as { user: { email: string; isMainAdmin: boolean } };
  assert.equal(mePayload.user.email, 'admin@college.edu');
  assert.equal(mePayload.user.isMainAdmin, true);

  const dashWithCookie = await fetch(`${baseUrl}/api/admin/dashboard`, {
    headers: { Cookie: cookiePair },
  });
  assert.equal(dashWithCookie.status, 200);
  const dashPayload = (await dashWithCookie.json()) as { events: Array<{ id: number }> };
  const targetEventId = dashPayload.events[0]?.id;
  assert.ok(targetEventId);

  // 3. POST /api/admin/events/:id/email/draft returns 502 with an explicit error (no tailored template fallback) when GEMINI_API_KEY is absent
  const prevGemini = process.env['GEMINI_API_KEY'];
  delete process.env['GEMINI_API_KEY'];
  try {
    const draftRes = await fetch(`${baseUrl}/api/admin/events/${targetEventId}/email/draft`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        purpose: 'ABSENTEE_NOTIFICATION',
        isBulkTemplate: true,
        tone: 'polite_professional',
      }),
    });
    assert.equal(draftRes.status, 502);
    const draftErr = (await draftRes.json()) as { error?: string };
    assert.match(draftErr.error || '', /GEMINI_API_KEY/i);
  } finally {
    if (prevGemini !== undefined) {
      process.env['GEMINI_API_KEY'] = prevGemini;
    }
  }

  // 4. Logout clears the cp_session cookie
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: cookiePair },
  });
  assert.equal(logoutRes.status, 200);
  const clearCookieHeader = logoutRes.headers.get('set-cookie') || '';
  assert.match(clearCookieHeader, /cp_session=;/);
  assert.match(clearCookieHeader, /Max-Age=0/i);

  const unauthAfterLogout = await fetch(`${baseUrl}/api/auth/me`);
  assert.equal(unauthAfterLogout.status, 401);
});

test('Security headers, cross-origin CSRF rejection, and cron secret enforcement harden Vercel deployment', async () => {
  // 1. Security headers and X-Powered-By suppression
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(healthRes.headers.get('permissions-policy') || '', /geolocation=\(self\)/);
  assert.equal(healthRes.headers.get('x-powered-by'), null);

  // 2. Cross-origin state-changing requests to /api are blocked (403)
  const crossOriginPost = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil-attacker.example',
    },
    body: JSON.stringify({ email: 'admin@college.edu', password: 'AdminPassword123' }),
  });
  assert.equal(crossOriginPost.status, 403);

  // 3. /api/cron/reminders enforces CRON_SECRET cleanly (503 when unset, 401 on wrong token, 200 on valid Bearer secret)
  const prevCron = process.env['CRON_SECRET'];
  delete process.env['CRON_SECRET'];
  try {
    const unconfiguredCron = await fetch(`${baseUrl}/api/cron/reminders`);
    assert.equal(unconfiguredCron.status, 503);

    process.env['CRON_SECRET'] = 'test-cron-secret-2026';
    const badCron = await fetch(`${baseUrl}/api/cron/reminders`, {
      headers: { Authorization: 'Bearer wrong-secret' },
    });
    assert.equal(badCron.status, 401);

    const okCron = await fetch(`${baseUrl}/api/cron/reminders`, {
      headers: { Authorization: 'Bearer test-cron-secret-2026' },
    });
    assert.equal(okCron.status, 200);
    const okJson = (await okCron.json()) as { ok: boolean };
    assert.equal(okJson.ok, true);
  } finally {
    if (prevCron === undefined) {
      delete process.env['CRON_SECRET'];
    } else {
      process.env['CRON_SECRET'] = prevCron;
    }
  }
});

test('Hackathon workflows: pre-uploaded signup claim, signup policy toggle, custom questions, payment gate & webhook, raise attendance rounds, present-only certificates, and post-event feedback', async () => {
  // Login as Main Admin, Student 1 (Aarav), and Student 2 (Rahul)
  const adminLogin = await apiJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@college.edu', password: 'AdminPassword123' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  const aaravLogin = await apiJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'aarav@college.edu', password: 'StudentPassword123' },
  });
  assert.equal(aaravLogin.status, 200);
  const aaravToken = aaravLogin.data.token;

  const rahulLogin = await apiJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'rahul@college.edu', password: 'StudentPassword123' },
  });
  assert.equal(rahulLogin.status, 200);
  const rahulToken = rahulLogin.data.token;

  // 1. Create a 2-day Hackathon event with custom questions, payment link + webhook, and post-event feedback
  const now = Date.now();
  const createHackRes = await apiJson<{
    event: {
      id: number;
      paymentWebhookConfigured: boolean;
      eventLifecycleState: string;
    };
  }>('/api/admin/events', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'HackPulse 2026',
      description: '48-hour collegiate innovation hackathon across Main Auditorium.',
      eventType: 'Hackathon',
      eventStartAt: new Date(now - 60 * 60 * 1000).toISOString(),
      eventEndAt: new Date(now + 47 * 60 * 60 * 1000).toISOString(),
      attendanceOpenAt: new Date(now - 30 * 60 * 1000).toISOString(),
      attendanceCloseAt: new Date(now + 2 * 60 * 60 * 1000).toISOString(),
      registrationMode: 'both',
      registrationOpenAt: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      registrationDeadline: new Date(now + 12 * 60 * 60 * 1000).toISOString(),
      locationName: 'Main Auditorium',
      latitude: 13.0108,
      longitude: 80.2354,
      radiusMeters: 80,
      customQuestions: [
        { id: 'team_name', label: 'Team Name', type: 'text', required: true },
        { id: 'track', label: 'Track', type: 'select', options: ['AI/ML', 'FinTech'], required: true },
      ],
      paymentRequired: true,
      paymentAmount: 'INR 350',
      paymentLinkUrl: 'https://payments.example.edu/hackpulse2026',
      paymentWebhookSecret: 'hack-webhook-secret-2026',
      feedbackEnabled: true,
      feedbackQuestions: [
        { id: 'mentorship', label: 'Mentor Support', type: 'text', required: false },
      ],
    },
  });
  assert.equal(createHackRes.status, 201);
  assert.equal(createHackRes.data.event.paymentWebhookConfigured, true);
  assert.equal(createHackRes.data.event.eventLifecycleState, 'ONGOING');
  const hackId = createHackRes.data.event.id;

  // 2. Pre-uploaded roster student (not yet signed up) gets an unclaimed account & claims password cleanly via /api/auth/register
  const importRes = await apiJson<{ importedCount: number }>(
    `/api/admin/events/${hackId}/students/import`,
    {
      method: 'POST',
      token: adminToken,
      body: {
        students: [
          {
            studentName: 'Meena Invited',
            email: 'invited.hacker@college.edu',
            registerNumber: 'CS22B9901',
            department: 'CSE',
            year: '3rd Year',
            section: 'B',
          },
          {
            studentName: 'Second Invited',
            email: 'second.invited@college.edu',
            registerNumber: 'CS22B9902',
            department: 'IT',
          },
        ],
      },
    },
  );
  assert.equal(importRes.status, 200);
  assert.equal(importRes.data.importedCount, 2);

  // Under default 'open' policy, invited.hacker@college.edu sets their own password without 409 rejection
  const invitedClaim = await apiJson<{ token: string; user: { email: string; role: string } }>(
    '/api/auth/register',
    {
      method: 'POST',
      body: {
        name: 'Meena Invited',
        email: 'invited.hacker@college.edu',
        password: 'MeenaOwnPassword123',
        registerNumber: 'CS22B9901',
      },
    },
  );
  assert.equal(invitedClaim.status, 201);
  assert.equal(invitedClaim.data.user.email, 'invited.hacker@college.edu');
  assert.equal(invitedClaim.data.user.role, 'student');

  // Verify Main Admin can toggle studentSignupPolicy ('uploaded_only' blocks outsiders while allowing pre-uploaded emails)
  const policyInit = await apiJson<{ studentSignupPolicy: string }>(
    '/api/admin/settings/registration-policy',
    { token: adminToken },
  );
  assert.equal(policyInit.status, 200);
  assert.equal(policyInit.data.studentSignupPolicy, 'open');

  const setRestricted = await apiJson<{ studentSignupPolicy: string }>(
    '/api/admin/settings/registration-policy',
    {
      method: 'PUT',
      token: adminToken,
      body: { studentSignupPolicy: 'uploaded_only' },
    },
  );
  assert.equal(setRestricted.status, 200);
  assert.equal(setRestricted.data.studentSignupPolicy, 'uploaded_only');

  const bootstrapRestricted = await apiJson<{ studentSignupPolicy: string }>('/api/auth/bootstrap-status');
  assert.equal(bootstrapRestricted.status, 200);
  assert.equal(bootstrapRestricted.data.studentSignupPolicy, 'uploaded_only');

  const outsiderBlocked = await apiJson('/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Random Outsider',
      email: 'outsider.notinvited@college.edu',
      password: 'OutsiderPassword123',
    },
  });
  assert.equal(outsiderBlocked.status, 403);

  const secondInvitedClaim = await apiJson<{ user: { email: string } }>('/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Second Invited',
      email: 'second.invited@college.edu',
      password: 'SecondPassword123',
    },
  });
  assert.equal(secondInvitedClaim.status, 201);

  // Restore default 'open' signup policy
  const restoreOpen = await apiJson<{ studentSignupPolicy: string }>(
    '/api/admin/settings/registration-policy',
    {
      method: 'PUT',
      token: adminToken,
      body: { studentSignupPolicy: 'open' },
    },
  );
  assert.equal(restoreOpen.status, 200);
  assert.equal(restoreOpen.data.studentSignupPolicy, 'open');

  // 3. Payment Link Click Tracking + Proof Gate + Admin Approve + Automated Webhook
  const openedRes = await apiJson<{ registration: { paymentStatus: string } }>(
    `/api/student/events/${hackId}/payment-opened`,
    { method: 'POST', token: aaravToken },
  );
  assert.equal(openedRes.status, 200);
  assert.equal(openedRes.data.registration.paymentStatus, 'LINK_OPENED');

  // Missing custom question -> 400
  const missingCustomRes = await apiJson(`/api/student/events/${hackId}/register`, {
    method: 'POST',
    token: aaravToken,
    body: {
      customResponses: { team_name: 'ByteForce' },
      paymentTransactionId: 'UTR99887766',
    },
  });
  assert.equal(missingCustomRes.status, 400);

  // Missing UTR -> 400
  const missingUtrRes = await apiJson(`/api/student/events/${hackId}/register`, {
    method: 'POST',
    token: aaravToken,
    body: {
      customResponses: { team_name: 'ByteForce', track: 'AI/ML' },
    },
  });
  assert.equal(missingUtrRes.status, 400);

  // Valid custom responses + UTR -> 202 pending verification (not yet eligible!)
  const aaravSubmit = await apiJson<{
    pendingVerification: boolean;
    registration: { id: number; paymentStatus: string };
  }>(`/api/student/events/${hackId}/register`, {
    method: 'POST',
    token: aaravToken,
    body: {
      customResponses: { team_name: 'ByteForce', track: 'AI/ML' },
      paymentTransactionId: 'UTR99887766',
      paymentNote: 'Paid via college UPI portal',
    },
  });
  assert.equal(aaravSubmit.status, 202);
  assert.equal(aaravSubmit.data.pendingVerification, true);
  assert.equal(aaravSubmit.data.registration.paymentStatus, 'PENDING_VERIFICATION');

  // Blocked from marking attendance while payment is unverified
  const blockedCheckin = await apiJson<{ code: string }>(`/api/student/events/${hackId}/attendance`, {
    method: 'POST',
    token: aaravToken,
    body: { latitude: 13.0108, longitude: 80.2354, accuracyMeters: 10 },
  });
  assert.equal(blockedCheckin.status, 403);
  assert.equal(blockedCheckin.data.code, 'NOT_ELIGIBLE');

  // Admin approves Aarav's payment & enrolls him
  const approveRes = await apiJson<{ registration: { paymentStatus: string; status: string } }>(
    `/api/admin/events/${hackId}/registrations/${aaravSubmit.data.registration.id}/verify-payment`,
    {
      method: 'POST',
      token: adminToken,
      body: { action: 'APPROVE', remarks: 'Verified against UPI ledger' },
    },
  );
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.data.registration.paymentStatus, 'PAID');
  assert.equal(approveRes.data.registration.status, 'REGISTERED');

  // Rahul submits payment proof, then automated payment webhook confirms & enrolls him
  const rahulSubmit = await apiJson(`/api/student/events/${hackId}/register`, {
    method: 'POST',
    token: rahulToken,
    body: {
      customResponses: { team_name: 'FinGrid', track: 'FinTech' },
      paymentTransactionId: 'UTR11223344',
    },
  });
  assert.equal(rahulSubmit.status, 202);

  const badWebhook = await fetch(`${baseUrl}/api/webhooks/payment/${hackId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-payment-secret': 'wrong-secret' },
    body: JSON.stringify({ email: 'rahul@college.edu', status: 'captured' }),
  });
  assert.equal(badWebhook.status, 401);

  const okWebhook = await fetch(`${baseUrl}/api/webhooks/payment/${hackId}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-payment-secret': 'hack-webhook-secret-2026',
    },
    body: JSON.stringify({
      email: 'rahul@college.edu',
      transactionId: 'RAZOR_PAY_5566',
      status: 'captured',
    }),
  });
  assert.equal(okWebhook.status, 200);

  // 4. Multi-Session Attendance: Round 1 + Raise Round 2 + Early Close
  const round1Checkin = await apiJson<{ record: { status: string; sessionId: number } }>(
    `/api/student/events/${hackId}/attendance`,
    {
      method: 'POST',
      token: aaravToken,
      body: { latitude: 13.0108, longitude: 80.2354, accuracyMeters: 12 },
    },
  );
  assert.equal(round1Checkin.status, 201);
  assert.equal(round1Checkin.data.record.status, 'PRESENT');

  const raiseRound2 = await apiJson<{ session: { id: number; label: string } }>(
    `/api/admin/events/${hackId}/attendance-sessions`,
    {
      method: 'POST',
      token: adminToken,
      body: { label: 'Day 2 Morning Check-in', durationMinutes: 45 },
    },
  );
  assert.equal(raiseRound2.status, 201);
  assert.equal(raiseRound2.data.session.label, 'Day 2 Morning Check-in');
  const round2Id = raiseRound2.data.session.id;

  // Aarav checks into Round 2 as well (Rahul & invited students do NOT attend)
  const round2Checkin = await apiJson<{ record: { sessionId: number } }>(
    `/api/student/events/${hackId}/attendance`,
    {
      method: 'POST',
      token: aaravToken,
      body: { sessionId: round2Id, latitude: 13.0108, longitude: 80.2354, accuracyMeters: 15 },
    },
  );
  assert.equal(round2Checkin.status, 201);
  assert.equal(round2Checkin.data.record.sessionId, round2Id);

  const closeRound2 = await apiJson(
    `/api/admin/events/${hackId}/attendance-sessions/${round2Id}/close`,
    { method: 'PATCH', token: adminToken },
  );
  assert.equal(closeRound2.status, 200);

  // 5. Certificates: Upload PNG template -> adjust layout -> preview PDF -> issue strictly to PRESENT students
  const pngTemplate =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const uploadTpl = await apiJson<{ saved: boolean; mime: string }>(
    `/api/admin/events/${hackId}/certificate/template`,
    {
      method: 'PUT',
      token: adminToken,
      body: { templateDataUrl: pngTemplate },
    },
  );
  assert.equal(uploadTpl.status, 200);
  assert.equal(uploadTpl.data.saved, true);
  assert.equal(uploadTpl.data.mime, 'image/png');

  const saveLayout = await apiJson<{ layout: { yPct: number; align: string } }>(
    `/api/admin/events/${hackId}/certificate/layout`,
    {
      method: 'PUT',
      token: adminToken,
      body: { xPct: 15, yPct: 48, widthPct: 70, fontSize: 30, colorHex: '#1E293B', align: 'center' },
    },
  );
  assert.equal(saveLayout.status, 200);
  assert.equal(saveLayout.data.layout.yPct, 48);

  const previewPdfRes = await fetch(`${baseUrl}/api/admin/events/${hackId}/certificate/preview`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ recipientName: 'Sample Participant' }),
  });
  assert.equal(previewPdfRes.status, 200);
  assert.match(previewPdfRes.headers.get('content-type') || '', /application\/pdf/);
  const previewBuf = Buffer.from(await previewPdfRes.arrayBuffer());
  assert.equal(previewBuf.subarray(0, 5).toString('utf8'), '%PDF-');

  // Issue certificates (only Aarav is PRESENT; Rahul + Meena + Second Invited are skipped!)
  // Sending email (INTERNAL_OUTBOX when SMTP unset) creates a NOTICE email log containing direct PDF download URL
  const issueRes = await apiJson<{
    issuedCount: number;
    skippedNonAttended: number;
    emailedCount: number;
    certificates: Array<{ recipientEmail: string; certificateNumber: string }>;
  }>(`/api/admin/events/${hackId}/certificate/issue`, {
    method: 'POST',
    token: adminToken,
    body: { sendEmail: true },
  });
  assert.equal(issueRes.status, 200);
  assert.equal(issueRes.data.issuedCount, 1);
  assert.equal(issueRes.data.skippedNonAttended, 3);
  assert.equal(issueRes.data.emailedCount, 1);
  assert.equal(issueRes.data.certificates[0].recipientEmail, 'aarav@college.edu');

  // Verify Aarav immediately receives certificate inside /api/student/events (even before window closes)
  // AND inside myEmails notice inbox with a working signed /api/certificates/download?token=... link
  const aaravPortal = await apiJson<{
    eligibleEvents: Array<{
      id: number;
      certificateIssued: { certificateNumber: string } | null;
    }>;
    myEmails: Array<{ emailType: string; eventId: number | null; body: string }>;
  }>('/api/student/events', { token: aaravToken });
  assert.equal(aaravPortal.status, 200);
  const aaravHackEvent = aaravPortal.data.eligibleEvents.find((e) => e.id === hackId);
  assert.ok(aaravHackEvent);
  assert.ok(aaravHackEvent.certificateIssued);
  const certNotice = aaravPortal.data.myEmails.find(
    (m) => m.emailType === 'CERTIFICATE' && m.eventId === hackId,
  );
  assert.ok(certNotice);
  const signedLinkMatch = certNotice.body.match(/\/api\/certificates\/download\?token=[^\s]+/);
  assert.ok(signedLinkMatch, 'Expected direct PDF download link inside certification notice mail');

  // Clicking the direct PDF download link inside the notice email works without extra login cookies
  const signedPdfRes = await fetch(`${baseUrl}${signedLinkMatch[0]}`);
  assert.equal(signedPdfRes.status, 200);
  assert.match(signedPdfRes.headers.get('content-type') || '', /application\/pdf/);
  const signedPdfBuf = Buffer.from(await signedPdfRes.arrayBuffer());
  assert.equal(signedPdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');

  const tamperedSignedRes = await fetch(`${baseUrl}/api/certificates/download?token=cpcert.fake.sig`);
  assert.equal(tamperedSignedRes.status, 403);

  // Attended Aarav downloads certificate PDF via student endpoint; non-attended Rahul is rejected (403)
  const aaravCertRes = await fetch(`${baseUrl}/api/student/events/${hackId}/certificate`, {
    headers: { Authorization: `Bearer ${aaravToken}` },
  });
  assert.equal(aaravCertRes.status, 200);
  assert.match(aaravCertRes.headers.get('content-type') || '', /application\/pdf/);
  const aaravCertBuf = Buffer.from(await aaravCertRes.arrayBuffer());
  assert.equal(aaravCertBuf.subarray(0, 5).toString('utf8'), '%PDF-');

  const rahulCertRes = await fetch(`${baseUrl}/api/student/events/${hackId}/certificate`, {
    headers: { Authorization: `Bearer ${rahulToken}` },
  });
  assert.equal(rahulCertRes.status, 403);

  // 6. Post-event feedback blocked while ONGOING, allowed once COMPLETED, and exported in Excel
  const earlyFeedback = await apiJson(`/api/student/events/${hackId}/feedback`, {
    method: 'POST',
    token: aaravToken,
    body: { overallRating: 5, comments: 'Too early!' },
  });
  assert.equal(earlyFeedback.status, 400);

  const completeHackRes = await apiJson(`/api/admin/events/${hackId}`, {
    method: 'PUT',
    token: adminToken,
    body: {
      eventStartAt: new Date(now - 5 * 60 * 60 * 1000).toISOString(),
      eventEndAt: new Date(now - 30 * 60 * 1000).toISOString(),
      attendanceOpenAt: new Date(now - 4 * 60 * 60 * 1000).toISOString(),
      attendanceCloseAt: new Date(now - 30 * 60 * 1000).toISOString(),
    },
  });
  assert.equal(completeHackRes.status, 200);

  const submitFeedback = await apiJson<{ feedback: { overallRating: number } }>(
    `/api/student/events/${hackId}/feedback`,
    {
      method: 'POST',
      token: aaravToken,
      body: {
        overallRating: 5,
        comments: 'Best multi-day hackathon experience!',
        answers: { mentorship: 'Mentors were super helpful' },
      },
    },
  );
  assert.equal(submitFeedback.status, 201);
  assert.equal(submitFeedback.data.feedback.overallRating, 5);

  const detailRes = await apiJson<{
    event: { certificateNameLayout: { yPct: number; fontSize: number } | null };
    feedbackSummary: { count: number; averageRating: number };
    feedbackEntries: Array<{ comments: string }>;
    eligibleStudents: Array<{ id: number; email: string }>;
    registrations: Array<{ email: string }>;
    certificates: Array<{ recipientEmail: string }>;
    sessions: Array<{ id: number }>;
  }>(`/api/admin/events/${hackId}`, { token: adminToken });
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.data.feedbackSummary.count, 1);
  assert.equal(detailRes.data.feedbackSummary.averageRating, 5);
  assert.equal(detailRes.data.feedbackEntries[0].comments, 'Best multi-day hackathon experience!');
  assert.equal(detailRes.data.certificates.length, 1);
  assert.ok(detailRes.data.sessions.length >= 2);
  assert.ok(detailRes.data.registrations.length >= 2);

  // Verify Excel workbook includes Attendance Report, Registrations & Payments, and Feedback tabs
  const excelRes = await fetch(`${baseUrl}/api/admin/events/${hackId}/export-excel`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(excelRes.status, 200);
  const excelBuf = Buffer.from(await excelRes.arrayBuffer());
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(excelBuf as unknown as ArrayBuffer);
  assert.ok(wb.getWorksheet('Attendance Report'));
  assert.ok(wb.getWorksheet('Registrations & Payments'));
  assert.ok(wb.getWorksheet('Feedback'));

  // 7. Regression checks: >2 MB certificate upload (under 6 MB cap), clean 413 JSON, inline layout + multi-attendee batch
  const largeJpegPayload = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
    Buffer.alloc(1_900_000, 0xab),
    Buffer.from([0xff, 0xd9]),
  ]);
  const largeTemplateUrl = `data:image/jpeg;base64,${largeJpegPayload.toString('base64')}`;
  const largeUploadRes = await apiJson<{ saved: boolean; mime: string }>(
    `/api/admin/events/${hackId}/certificate/template`,
    {
      method: 'PUT',
      token: adminToken,
      body: { templateDataUrl: largeTemplateUrl },
    },
  );
  assert.equal(largeUploadRes.status, 200);
  assert.equal(largeUploadRes.data.saved, true);
  assert.equal(largeUploadRes.data.mime, 'image/jpeg');

  const hugeUploadRes = await fetch(`${baseUrl}/api/admin/events/${hackId}/certificate/template`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ templateDataUrl: `data:image/jpeg;base64,${'A'.repeat(6_500_000)}` }),
  });
  assert.equal(hugeUploadRes.status, 413);
  const hugeUploadJson = (await hugeUploadRes.json()) as { error?: string };
  assert.match(hugeUploadJson.error || '', /too large|3 MB/i);

  const restorePngRes = await apiJson<{ saved: boolean }>(
    `/api/admin/events/${hackId}/certificate/template`,
    {
      method: 'PUT',
      token: adminToken,
      body: { templateDataUrl: pngTemplate },
    },
  );
  assert.equal(restorePngRes.status, 200);

  const aaravStudent = detailRes.data.eligibleStudents.find((s) => s.email === 'aarav@college.edu');
  const rahulStudent = detailRes.data.eligibleStudents.find((s) => s.email === 'rahul@college.edu');
  assert.ok(aaravStudent && rahulStudent);

  // Atomic inline layout update + single-participant re-issue works cleanly without conflict errors
  const singleReissueRes = await apiJson<{
    issuedCount: number;
    skippedNonAttended: number;
    emailedCount: number;
  }>(`/api/admin/events/${hackId}/certificate/issue`, {
    method: 'POST',
    token: adminToken,
    body: {
      eligibleStudentIds: [aaravStudent.id],
      sendEmail: false,
      layout: {
        xPct: 12,
        yPct: 52,
        widthPct: 76,
        fontSize: 32,
        colorHex: '#1E293B',
        align: 'center',
      },
    },
  });
  assert.equal(singleReissueRes.status, 200);
  assert.equal(singleReissueRes.data.issuedCount, 1);
  assert.equal(singleReissueRes.data.emailedCount, 0);

  const afterInlineLayout = await apiJson<{
    event: { certificateNameLayout: { yPct: number; fontSize: number } | null };
  }>(`/api/admin/events/${hackId}`, { token: adminToken });
  assert.equal(afterInlineLayout.status, 200);
  assert.equal(afterInlineLayout.data.event.certificateNameLayout?.yPct, 52);
  assert.equal(afterInlineLayout.data.event.certificateNameLayout?.fontSize, 32);

  // Override Rahul to PRESENT -> automatically prepares his certificate using saved placement without sending email yet
  const overrideRahulRes = await apiJson<{
    updated: boolean;
    newStatus: string;
    certificateAutoPrepared: boolean;
  }>(`/api/admin/events/${hackId}/students/${rahulStudent.id}/attendance-override`, {
    method: 'POST',
    token: adminToken,
    body: {
      status: 'PRESENT',
      reason: 'Verified hackathon attendance offline',
    },
  });
  assert.equal(overrideRahulRes.status, 200);
  assert.equal(overrideRahulRes.data.updated, true);
  assert.equal(overrideRahulRes.data.newStatus, 'PRESENT');
  assert.equal(overrideRahulRes.data.certificateAutoPrepared, true);

  // Wait-free check: Rahul already has an auto-prepared PORTAL_ONLY certificate before Send to All runs
  const rahulPreBulkPortal = await apiJson<{
    eligibleEvents: Array<{
      id: number;
      certificateIssued: { certificateNumber: string; emailedAt: string | null } | null;
    }>;
  }>('/api/student/events', { token: rahulToken });
  assert.equal(rahulPreBulkPortal.status, 200);
  const rahulPreCert = rahulPreBulkPortal.data.eligibleEvents.find((e) => e.id === hackId)?.certificateIssued;
  assert.ok(rahulPreCert);
  assert.equal(rahulPreCert.emailedAt, null);

  // "Send to All" skips Aarav (already emailed earlier) and emails ONLY Rahul
  const batchIssueRes = await apiJson<{
    issuedCount: number;
    skippedNonAttended: number;
    skippedAlreadySent: number;
    emailedCount: number;
    certificates: Array<{ recipientEmail: string }>;
  }>(`/api/admin/events/${hackId}/certificate/issue`, {
    method: 'POST',
    token: adminToken,
    body: { sendEmail: true, onlyUnsent: true },
  });
  assert.equal(batchIssueRes.status, 200);
  assert.equal(batchIssueRes.data.issuedCount, 1);
  assert.equal(batchIssueRes.data.skippedAlreadySent, 1);
  assert.equal(batchIssueRes.data.emailedCount, 1);
  assert.equal(batchIssueRes.data.certificates[0].recipientEmail, 'rahul@college.edu');

  // Repeating "Send to All" skips everyone cleanly when all PRESENT attendees already received certificates
  const repeatAllRes = await apiJson<{
    issuedCount: number;
    skippedAlreadySent: number;
    emailedCount: number;
  }>(`/api/admin/events/${hackId}/certificate/issue`, {
    method: 'POST',
    token: adminToken,
    body: { sendEmail: true, onlyUnsent: true },
  });
  assert.equal(repeatAllRes.status, 200);
  assert.equal(repeatAllRes.data.issuedCount, 0);
  assert.equal(repeatAllRes.data.skippedAlreadySent, 2);
  assert.equal(repeatAllRes.data.emailedCount, 0);

  // Individual resend explicitly sends to Aarav again when requested
  const individualResendRes = await apiJson<{
    issuedCount: number;
    emailedCount: number;
  }>(`/api/admin/events/${hackId}/certificate/issue`, {
    method: 'POST',
    token: adminToken,
    body: { eligibleStudentIds: [aaravStudent.id], sendEmail: true, allowResend: true },
  });
  assert.equal(individualResendRes.status, 200);
  assert.equal(individualResendRes.data.issuedCount, 1);
  assert.equal(individualResendRes.data.emailedCount, 1);

  // Slot attendance check-in by Meena in a newly raised round auto-prepares ONLY her certificate without resending others
  const raiseRound3 = await apiJson<{ session: { id: number } }>(
    `/api/admin/events/${hackId}/attendance-sessions`,
    {
      method: 'POST',
      token: adminToken,
      body: { label: 'Round 3 Live Check', durationMinutes: 20 },
    },
  );
  assert.equal(raiseRound3.status, 201);
  const meenaCheckinRes = await apiJson<{
    record: { status: string };
    certificateAutoPrepared: boolean;
  }>(`/api/student/events/${hackId}/attendance`, {
    method: 'POST',
    token: invitedClaim.data.token,
    body: {
      sessionId: raiseRound3.data.session.id,
      latitude: 13.0108,
      longitude: 80.2354,
      accuracyMeters: 10,
    },
  });
  assert.equal(meenaCheckinRes.status, 201);
  assert.equal(meenaCheckinRes.data.record.status, 'PRESENT');
  assert.equal(meenaCheckinRes.data.certificateAutoPrepared, true);

  const meenaBulkSend = await apiJson<{
    issuedCount: number;
    skippedAlreadySent: number;
    emailedCount: number;
    certificates: Array<{ recipientEmail: string }>;
  }>(`/api/admin/events/${hackId}/certificate/issue`, {
    method: 'POST',
    token: adminToken,
    body: { sendEmail: true },
  });
  assert.equal(meenaBulkSend.status, 200);
  assert.equal(meenaBulkSend.data.issuedCount, 1);
  assert.equal(meenaBulkSend.data.skippedAlreadySent, 2);
  assert.equal(meenaBulkSend.data.emailedCount, 1);
  assert.equal(meenaBulkSend.data.certificates[0].recipientEmail, 'invited.hacker@college.edu');

  const rahulUnlockedCertRes = await fetch(`${baseUrl}/api/student/events/${hackId}/certificate`, {
    headers: { Authorization: `Bearer ${rahulToken}` },
  });
  assert.equal(rahulUnlockedCertRes.status, 200);
  const rahulUnlockedPdf = Buffer.from(await rahulUnlockedCertRes.arrayBuffer());
  assert.equal(rahulUnlockedPdf.subarray(0, 5).toString('utf8'), '%PDF-');

  const rahulPortalAfterIssue = await apiJson<{
    eligibleEvents: Array<{
      id: number;
      certificateIssued: { certificateNumber: string } | null;
    }>;
    myEmails: Array<{ emailType: string; eventId: number | null }>;
  }>('/api/student/events', { token: rahulToken });
  assert.equal(rahulPortalAfterIssue.status, 200);
  assert.ok(rahulPortalAfterIssue.data.eligibleEvents.find((e) => e.id === hackId)?.certificateIssued);
  assert.ok(
    rahulPortalAfterIssue.data.myEmails.some(
      (m) => m.emailType === 'CERTIFICATE' && m.eventId === hackId,
    ),
  );
});
