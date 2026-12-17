import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { calculateDistanceMeters, validateAttendanceGeofence } from './geo';
import {
  buildAttendanceExcelFilename,
  certificateLayoutFromGeminiBox,
  computeEventStats,
  getAttendanceWindowState,
  getEventLifecycleState,
  getRegistrationWindowState,
  normalizeCertificateLayout,
  resolveMultiSessionWindowState,
  resolveStudentAttendanceStatus,
  safeParseCertificateLayout,
  safeParseCustomQuestions,
  safeParseFeedbackQuestions,
} from './attendance';
import {
  buildSafeGoogleSheetsCsvUrl,
  detectColumnMapping,
  parseAndValidateStudentRows,
} from './spreadsheet';
import { generateEventAttendanceWorkbook, parseSpreadsheetBuffer } from '../server/excel';
import {
  hashPassword,
  isConfiguredAdminEmail,
  parseCookies,
  signCertificateDownloadToken,
  signSessionToken,
  verifyCertificateDownloadToken,
  verifyPassword,
  verifySessionToken,
} from '../server/auth';
import {
  buildReferenceCode,
  buildStudentEmailActionLink,
  extractReferenceCode,
} from '../server/email';
import {
  decryptSecret,
  encryptSecret,
  hasPersistentEncryptionKey,
  maskEmailAddress,
} from '../server/crypto';
import {
  buildCertificateNumber,
  generateCertificatePdfBuffer,
  parseCertificateTemplateDataUrl,
  sanitizeCertificateText,
} from '../server/certificates';

test('Haversine distance calculates near-zero for identical coordinates and accurate offset', () => {
  const lab = { latitude: 13.0827, longitude: 80.2707 };
  assert.equal(calculateDistanceMeters(lab, lab), 0);

  // ~111 meters per 0.001 deg latitude
  const offset = { latitude: 13.0837, longitude: 80.2707 };
  const dist = calculateDistanceMeters(lab, offset);
  assert.ok(dist > 105 && dist < 116, `Expected ~111m, got ${dist}m`);
});

test('Geofence accepts student inside radius and rejects student outside radius', () => {
  const eventLocation = { latitude: 13.0108, longitude: 80.2354 };

  const inside = validateAttendanceGeofence({
    eventLocation,
    radiusMeters: 50,
    studentLocation: { latitude: 13.01095, longitude: 80.2355 },
    accuracyMeters: 15,
  });
  assert.equal(inside.valid, true);
  assert.equal(inside.outcome, 'ACCEPTED');
  assert.ok(inside.distanceMeters <= 50);

  const outside = validateAttendanceGeofence({
    eventLocation,
    radiusMeters: 50,
    studentLocation: { latitude: 13.012, longitude: 80.2354 },
    accuracyMeters: 12,
  });
  assert.equal(outside.valid, false);
  assert.equal(outside.outcome, 'REJECTED_OUT_OF_RADIUS');
  assert.ok(outside.distanceMeters > 50);
});

test('Geofence blocks null-island, low accuracy, and teleportation spoofing attempts', () => {
  const eventLocation = { latitude: 13.0108, longitude: 80.2354 };

  const nullIsland = validateAttendanceGeofence({
    eventLocation,
    radiusMeters: 100,
    studentLocation: { latitude: 0, longitude: 0 },
  });
  assert.equal(nullIsland.valid, false);
  assert.equal(nullIsland.outcome, 'REJECTED_SUSPICIOUS');

  const lowAccuracy = validateAttendanceGeofence({
    eventLocation,
    radiusMeters: 50,
    studentLocation: eventLocation,
    accuracyMeters: 600,
  });
  assert.equal(lowAccuracy.valid, false);
  assert.equal(lowAccuracy.outcome, 'REJECTED_LOW_ACCURACY');

  const now = new Date('2026-12-15T10:05:00Z');
  const teleport = validateAttendanceGeofence({
    eventLocation,
    radiusMeters: 100,
    studentLocation: eventLocation,
    accuracyMeters: 10,
    now,
    recentAttempts: [
      {
        latitude: 13.0827, // ~8km away just 30 seconds earlier
        longitude: 80.2707,
        createdAt: new Date('2026-12-15T10:04:30Z'),
      },
    ],
  });
  assert.equal(teleport.valid, false);
  assert.equal(teleport.outcome, 'REJECTED_SUSPICIOUS');
  assert.equal(teleport.spoofRiskFlag, 'HIGH');
});

test('Attendance window state and automatic absentee identification after close', () => {
  const openAt = new Date('2026-12-15T09:00:00Z');
  const closeAt = new Date('2026-12-15T10:00:00Z');

  assert.equal(
    getAttendanceWindowState({ attendanceOpenAt: openAt, attendanceCloseAt: closeAt, now: new Date('2026-12-15T08:59:00Z') }),
    'UPCOMING',
  );
  assert.equal(
    getAttendanceWindowState({ attendanceOpenAt: openAt, attendanceCloseAt: closeAt, now: new Date('2026-12-15T09:30:00Z') }),
    'OPEN',
  );
  assert.equal(
    getAttendanceWindowState({ attendanceOpenAt: openAt, attendanceCloseAt: closeAt, now: new Date('2026-12-15T10:01:00Z') }),
    'CLOSED',
  );

  assert.equal(resolveStudentAttendanceStatus(true, 'CLOSED'), 'PRESENT');
  assert.equal(resolveStudentAttendanceStatus(false, 'OPEN'), 'PENDING');
  assert.equal(resolveStudentAttendanceStatus(false, 'CLOSED'), 'ABSENT');

  const openStats = computeEventStats(10, 6, 'OPEN');
  assert.equal(openStats.absentCount, 0);
  assert.equal(openStats.pendingCount, 4);
  assert.equal(openStats.attendancePercentage, 60);

  const closedStats = computeEventStats(10, 6, 'CLOSED');
  assert.equal(closedStats.absentCount, 4);
  assert.equal(closedStats.pendingCount, 0);
});

test('Spreadsheet mapper detects columns, invalid emails, duplicates, and safe Google Sheets URLs', () => {
  const mapping = detectColumnMapping(['Full Name', 'Email Address', 'Reg No', 'Dept', 'Year', 'Sec']);
  assert.equal(mapping.studentName, 'Full Name');
  assert.equal(mapping.email, 'Email Address');
  assert.equal(mapping.registerNumber, 'Reg No');
  assert.equal(mapping.department, 'Dept');

  const preview = parseAndValidateStudentRows(
    [
      { 'Student Name': 'Aarav Nair', Email: 'aarav@college.edu', 'Register Number': 'CS2101' },
      { 'Student Name': 'Dup Aarav', Email: 'AARAV@college.edu', 'Register Number': 'CS2101' },
      { 'Student Name': 'Bad Email', Email: 'not-an-email', 'Register Number': 'CS2102' },
      { 'Student Name': 'Already Here', Email: 'existing@college.edu', 'Register Number': 'CS2103' },
    ],
    ['existing@college.edu'],
  );

  assert.equal(preview.validCount, 1);
  assert.equal(preview.duplicateInFileCount, 1);
  assert.equal(preview.invalidCount, 1);
  assert.equal(preview.alreadyEnrolledCount, 1);

  assert.equal(
    buildSafeGoogleSheetsCsvUrl('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=12345'),
    'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/export?format=csv&gid=12345',
  );
  // SSRF blocked
  assert.equal(buildSafeGoogleSheetsCsvUrl('http://169.254.169.254/latest/meta-data/'), null);
  assert.equal(buildSafeGoogleSheetsCsvUrl('https://evil.example.com/spreadsheets/d/1234567890123'), null);
});

test('Excel attendance filename formatting matches convention', () => {
  assert.equal(
    buildAttendanceExcelFilename('Computer Science Workshop!', '2026-12-15'),
    'Computer_Science_Workshop_Attendance_15-12-2026.xlsx',
  );
});

test('Geofence rejects negative GPS accuracy and ignores (0,0) in velocity check', () => {
  const eventLocation = { latitude: 13.0108, longitude: 80.2354 };

  const negAcc = validateAttendanceGeofence({
    eventLocation,
    radiusMeters: 50,
    studentLocation: eventLocation,
    accuracyMeters: -5,
  });
  assert.equal(negAcc.valid, false);
  assert.equal(negAcc.outcome, 'REJECTED_SUSPICIOUS');

  const afterNullIsland = validateAttendanceGeofence({
    eventLocation,
    radiusMeters: 50,
    studentLocation: eventLocation,
    accuracyMeters: 12,
    now: new Date('2026-12-15T10:05:00Z'),
    recentAttempts: [
      { latitude: 0, longitude: 0, createdAt: new Date('2026-12-15T10:04:45Z') },
    ],
  });
  assert.equal(afterNullIsland.valid, true);
  assert.equal(afterNullIsland.outcome, 'ACCEPTED');
});

test('Spreadsheet mapper handles sparse first rows and ExcelJS roundtrip parsing/export', async () => {
  // Sparse first row missing optional trailing column 'Section' that appears on row 2
  const sparse = parseAndValidateStudentRows([
    { 'Student Name': 'Alice', Email: 'alice@college.edu' },
    { 'Student Name': 'Bob', Email: 'bob@college.edu', Section: 'B' },
  ]);
  assert.equal(sparse.validCount, 2);
  assert.equal(sparse.rows[1].section, 'B');

  // Build real XLSX upload buffer and parse it back
  const uploadWb = new ExcelJS.Workbook();
  const ws = uploadWb.addWorksheet('Roster');
  ws.addRow(['Full Name', 'Mail ID', 'Reg No', 'Department', 'Year', 'Section']);
  ws.addRow(['Meera Raj', 'meera@college.edu', 'CS2201', 'CSE', '3rd Year', 'A']);
  ws.addRow(['Bad Row', 'invalid-email', 'CS2202', 'CSE', '3rd Year', 'A']);
  const uploadBuf = Buffer.from(await uploadWb.xlsx.writeBuffer());

  const parsedRows = await parseSpreadsheetBuffer(uploadBuf, 'students.xlsx');
  const preview = parseAndValidateStudentRows(parsedRows);
  assert.equal(preview.validCount, 1);
  assert.equal(preview.invalidCount, 1);
  assert.equal(preview.rows[0].email, 'meera@college.edu');

  // Generate single-event attendance report and inspect cells directly
  const reportBuf = await generateEventAttendanceWorkbook(
    {
      title: 'Systems Lab 1',
      eventType: 'Lab',
      eventDate: '2026-12-15',
      startTime: '09:00',
      endTime: '11:00',
      locationName: 'Lab 302',
      latitude: 13.0108,
      longitude: 80.2354,
      radiusMeters: 50,
    },
    [
      {
        studentName: 'Meera Raj',
        email: 'meera@college.edu',
        registerNumber: 'CS2201',
        department: 'CSE',
        status: 'PRESENT',
        markedAt: new Date(2026, 11, 15, 9, 15, 30),
        studentLatitude: 13.01081,
        studentLongitude: 80.23541,
        distanceMeters: 4.2,
        locationVerified: true,
        verificationNote: 'Verified',
      },
      {
        studentName: 'Vikram Rao',
        email: 'vikram@college.edu',
        registerNumber: 'CS2205',
        department: 'CSE',
        status: 'ABSENT',
        markedAt: null,
        studentLatitude: null,
        studentLongitude: null,
        distanceMeters: null,
        locationVerified: false,
        verificationNote: null,
      },
    ],
    {
      totalEligible: 2,
      presentCount: 1,
      absentCount: 1,
      pendingCount: 0,
      attendancePercentage: 50,
    },
  );

  const parsedReport = new ExcelJS.Workbook();
  await parsedReport.xlsx.load(reportBuf as unknown as ArrayBuffer);
  const sheet = parsedReport.getWorksheet('Attendance Report');
  assert.ok(sheet);
  assert.equal(sheet.getCell('A1').value, 'ATTENDANCE REPORT — Systems Lab 1');
  assert.equal(sheet.getCell('A10').value, 'Student Name');
  assert.equal(sheet.getCell('G11').value, 'PRESENT');
  assert.equal(sheet.getCell('H11').value, '2026-12-15');
  assert.equal(sheet.getCell('I11').value, '09:15:30');
  assert.equal(sheet.getCell('A12').value, 'Vikram Rao');
  assert.equal(sheet.getCell('G12').value, 'ABSENT');
});

test('Auth password hashing, session signing, and email reference deep-links work securely', () => {
  const hash = hashPassword('CampusPass#2026');
  assert.equal(verifyPassword('CampusPass#2026', hash), true);
  assert.equal(verifyPassword('WrongPass', hash), false);

  const token = signSessionToken({
    id: 42,
    uid: 'local:42',
    email: 'student@college.edu',
    role: 'student',
  });
  const payload = verifySessionToken(token);
  assert.ok(payload);
  assert.equal(payload.sub, 42);
  assert.equal(payload.role, 'student');
  assert.equal(verifySessionToken(`${token}tampered`), null);

  const prevAdmins = process.env['ADMIN_EMAILS'];
  process.env['ADMIN_EMAILS'] = 'main.admin@college.edu';
  try {
    assert.equal(isConfiguredAdminEmail('MAIN.ADMIN@college.edu'), true);
    assert.equal(isConfiguredAdminEmail('student@college.edu'), false);
  } finally {
    if (prevAdmins === undefined) {
      delete process.env['ADMIN_EMAILS'];
    } else {
      process.env['ADMIN_EMAILS'] = prevAdmins;
    }
  }

  const ref = buildReferenceCode(7, 19);
  assert.match(ref, /^EVT7-STU19-[A-Z0-9]{6}$/);
  assert.equal(extractReferenceCode(`Re: Absence [${ref}]`), ref);
  assert.equal(
    buildStudentEmailActionLink('https://campus.edu/', 'ABSENTEE_NOTIFICATION', 7, ref),
    `https://campus.edu/?action=respond&eventId=7&ref=${ref}`,
  );
});

test('AES-256-GCM secret encryption roundtrip and email masking protect SMTP credentials', () => {
  const prevMailKey = process.env['MAIL_ENCRYPTION_KEY'];
  process.env['MAIL_ENCRYPTION_KEY'] = 'unit-test-encryption-key-2026';

  try {
    assert.equal(hasPersistentEncryptionKey(), true);

    const secret = 'abcd efgh ijkl mnop';
    const ciphertext = encryptSecret(secret);
    assert.match(ciphertext, /^v1:/);
    assert.equal(ciphertext.includes(secret), false);
    assert.equal(decryptSecret(ciphertext), secret);
    assert.throws(() => decryptSecret('invalid-payload'));

    assert.equal(
      maskEmailAddress('dean.attendance@college.edu'),
      'de*************@college.edu',
    );
    assert.equal(maskEmailAddress('a@b.com'), '***@b.com');
  } finally {
    if (prevMailKey === undefined) {
      delete process.env['MAIL_ENCRYPTION_KEY'];
    } else {
      process.env['MAIL_ENCRYPTION_KEY'] = prevMailKey;
    }
  }
});

test('Cookie parser decodes session tokens safely', () => {
  const parsed = parseCookies('theme=light; cp_session=cp.abc%2E123%3D; other=val=2');
  assert.equal(parsed['theme'], 'light');
  assert.equal(parsed['cp_session'], 'cp.abc.123=');
  assert.equal(parsed['other'], 'val=2');
});

test('Multi-day lifecycle, registration window, and multi-session attendance state resolve accurately', () => {
  const now = new Date('2026-12-18T10:00:00Z');

  assert.equal(
    getEventLifecycleState({
      eventStartAt: '2026-12-19T09:00:00Z',
      eventEndAt: '2026-12-20T18:00:00Z',
      attendanceOpenAt: '2026-12-19T09:00:00Z',
      attendanceCloseAt: '2026-12-19T11:00:00Z',
      now,
    }),
    'UPCOMING',
  );
  assert.equal(
    getEventLifecycleState({
      eventStartAt: '2026-12-17T09:00:00Z',
      eventEndAt: '2026-12-19T18:00:00Z',
      attendanceOpenAt: '2026-12-17T09:00:00Z',
      attendanceCloseAt: '2026-12-17T11:00:00Z',
      now,
    }),
    'ONGOING',
  );
  assert.equal(
    getEventLifecycleState({
      eventStartAt: '2026-12-15T09:00:00Z',
      eventEndAt: '2026-12-17T18:00:00Z',
      attendanceOpenAt: '2026-12-15T09:00:00Z',
      attendanceCloseAt: '2026-12-15T11:00:00Z',
      now,
    }),
    'COMPLETED',
  );

  assert.equal(
    getRegistrationWindowState({
      registrationOpenAt: '2026-12-19T09:00:00Z',
      registrationDeadline: '2026-12-20T09:00:00Z',
      attendanceCloseAt: '2026-12-20T18:00:00Z',
      now,
    }),
    'NOT_OPEN_YET',
  );
  assert.equal(
    getRegistrationWindowState({
      registrationOpenAt: '2026-12-17T09:00:00Z',
      registrationDeadline: '2026-12-20T09:00:00Z',
      attendanceCloseAt: '2026-12-20T18:00:00Z',
      now,
    }),
    'OPEN',
  );
  assert.equal(
    getRegistrationWindowState({
      registrationOpenAt: '2026-12-16T09:00:00Z',
      registrationDeadline: '2026-12-17T18:00:00Z',
      attendanceCloseAt: '2026-12-20T18:00:00Z',
      now,
    }),
    'CLOSED',
  );

  assert.equal(
    resolveMultiSessionWindowState(
      [
        { opensAt: '2026-12-17T09:00:00Z', closesAt: '2026-12-17T11:00:00Z' },
        { opensAt: '2026-12-18T09:30:00Z', closesAt: '2026-12-18T11:00:00Z' },
      ],
      {
        attendanceOpenAt: '2026-12-17T09:00:00Z',
        attendanceCloseAt: '2026-12-17T11:00:00Z',
        now,
      },
    ),
    'OPEN',
  );

  assert.equal(
    resolveMultiSessionWindowState(
      [
        { opensAt: '2026-12-17T09:00:00Z', closesAt: '2026-12-17T11:00:00Z' },
        { opensAt: '2026-12-18T15:00:00Z', closesAt: '2026-12-18T17:00:00Z' },
      ],
      {
        attendanceOpenAt: '2026-12-17T09:00:00Z',
        attendanceCloseAt: '2026-12-17T11:00:00Z',
        now,
      },
    ),
    'UPCOMING',
  );
});

test('Certificate layout clamping, custom question parsing, and PNG->PDF generation work cleanly', async () => {
  const clamped = normalizeCertificateLayout({
    xPct: -10,
    yPct: 120,
    widthPct: 200,
    fontSize: 999,
    colorHex: 'invalid',
    align: 'center',
  });
  assert.ok(clamped.xPct >= 0 && clamped.yPct <= 92);
  assert.ok(clamped.widthPct <= 100 && clamped.fontSize <= 120);
  assert.equal(clamped.colorHex, '#0F172A');

  // Verify 0..1000 Gemini spatial units normalize accurately rather than clamping to corner (90, 92)
  const scaled = normalizeCertificateLayout({
    xPct: 318,
    yPct: 426,
    widthPct: 371,
    heightPct: 71,
    detectedBy: 'gemini',
  });
  assert.equal(scaled.xPct, 31.8);
  assert.equal(scaled.yPct, 42.6);
  assert.equal(scaled.widthPct, 37.1);
  assert.equal(scaled.heightPct, 7.1);

  const geminiBox = certificateLayoutFromGeminiBox({
    ymin: 426,
    xmin: 318,
    ymax: 497,
    xmax: 689,
    colorHex: '#182245',
    align: 'center',
  });
  assert.equal(geminiBox.yPct, 42.6);
  assert.ok(geminiBox.xPct >= 20 && geminiBox.xPct <= 26);
  assert.ok(geminiBox.widthPct >= 50 && geminiBox.widthPct <= 60);
  assert.equal(geminiBox.colorHex, '#182245');
  assert.equal(geminiBox.detectedBy, 'gemini');

  const parsedLayout = safeParseCertificateLayout('{"xPct":20,"yPct":45,"align":"left"}');
  assert.equal(parsedLayout.xPct, 20);
  assert.equal(parsedLayout.yPct, 45);
  assert.equal(parsedLayout.align, 'left');

  const customQ = safeParseCustomQuestions(
    JSON.stringify([{ id: 'team', label: 'Team Name', type: 'text', required: true }]),
  );
  assert.equal(customQ.length, 1);
  assert.equal(customQ[0].id, 'team');

  const fbQ = safeParseFeedbackQuestions(
    JSON.stringify([{ id: 'mentors', label: 'Mentor Support', type: 'text', required: false }]),
  );
  assert.equal(fbQ.length, 1);
  assert.equal(fbQ[0].id, 'mentors');

  // Minimal valid 1x1 PNG (68 bytes)
  const pngDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const parsedImg = parseCertificateTemplateDataUrl(pngDataUrl);
  assert.equal(parsedImg.mime, 'image/png');
  assert.ok(parsedImg.buffer.length >= 32);

  const certNum = buildCertificateNumber(12, 34);
  assert.match(certNum, /^CP-E12-S34-[A-F0-9]{6}$/);

  const pdfBuffer = await generateCertificatePdfBuffer({
    templateDataUrl: pngDataUrl,
    recipientName: 'José\u2019s – Hack\u200B',
    certificateNumber: certNum,
    layout: parsedLayout,
  });
  assert.equal(pdfBuffer.subarray(0, 5).toString('utf8'), '%PDF-');
  assert.ok(pdfBuffer.length > 500);

  assert.equal(sanitizeCertificateText('  José\u2019s – Hack\u200B  '), "Jose's - Hack");

  const dlToken = signCertificateDownloadToken({
    eventId: 12,
    eligibleStudentId: 34,
    email: 'AARAV@college.edu',
    certificateNumber: certNum,
  });
  const dlClaims = verifyCertificateDownloadToken(dlToken);
  assert.ok(dlClaims);
  assert.equal(dlClaims.eventId, 12);
  assert.equal(dlClaims.eligibleStudentId, 34);
  assert.equal(dlClaims.email, 'aarav@college.edu');
  assert.equal(verifyCertificateDownloadToken(`${dlToken}tampered`), null);
  assert.equal(verifyCertificateDownloadToken('invalid-token'), null);

  assert.throws(() => parseCertificateTemplateDataUrl('data:image/png;base64,not-a-png'));
});

test('Enhanced hackathon Excel export includes custom responses, Registrations & Payments, and Feedback tabs', async () => {
  const buf = await generateEventAttendanceWorkbook(
    {
      title: 'HackCampus 2026',
      eventType: 'Hackathon',
      eventDate: '2026-12-18',
      startTime: '09:00',
      endTime: '18:00',
      locationName: 'Main Auditorium',
      latitude: 13.0108,
      longitude: 80.2354,
      radiusMeters: 80,
      customQuestions: [{ id: 'team', label: 'Team Name', type: 'text', required: true }],
      feedbackEntries: [
        {
          studentName: 'Aarav Nair',
          studentEmail: 'aarav@college.edu',
          overallRating: 5,
          comments: 'Well organized hackathon',
          submittedAt: new Date('2026-12-18T19:00:00Z'),
        },
      ],
      registrations: [
        {
          studentName: 'Aarav Nair',
          email: 'aarav@college.edu',
          status: 'REGISTERED',
          paymentStatus: 'PAID',
          paymentTransactionId: 'UTR123456',
          submittedAt: new Date('2026-12-18T08:00:00Z'),
        },
      ],
    },
    [
      {
        studentName: 'Aarav Nair',
        email: 'aarav@college.edu',
        registerNumber: 'CS22B1001',
        department: 'CSE',
        status: 'PRESENT',
        markedAt: new Date('2026-12-18T09:15:00Z'),
        studentLatitude: 13.01,
        studentLongitude: 80.23,
        distanceMeters: 12,
        locationVerified: true,
        verificationNote: null,
        roundsSummary: '2 / 2',
        paymentStatus: 'PAID',
        paymentReference: 'UTR123456',
        customResponses: { team: 'ByteForce' },
      },
    ],
    {
      totalEligible: 1,
      presentCount: 1,
      absentCount: 0,
      pendingCount: 0,
      attendancePercentage: 100,
    },
  );

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  assert.ok(wb.getWorksheet('Attendance Report'));
  const paySheet = wb.getWorksheet('Registrations & Payments');
  assert.ok(paySheet);
  assert.equal(paySheet.getCell('E2').value, 'UTR123456');
  const fbSheet = wb.getWorksheet('Feedback');
  assert.ok(fbSheet);
  assert.equal(fbSheet.getCell('C2').value, 5);
  assert.equal(fbSheet.getCell('D2').value, 'Well organized hackathon');
});
