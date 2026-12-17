import Papa from 'papaparse';
import type { RawSpreadsheetRow } from '../utils/spreadsheet.ts';
import type { EffectiveAttendanceStatus, EventAttendanceStats } from '../utils/attendance.ts';
import type { CustomRegistrationField } from '../types/index.ts';

export async function parseSpreadsheetBuffer(
  buffer: Buffer,
  filename: string,
): Promise<RawSpreadsheetRow[]> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv')) {
    const csvText = buffer.toString('utf8');
    const parsed = Papa.parse<RawSpreadsheetRow>(csvText, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim(),
    });
    if (parsed.errors.length > 0 && parsed.data.length === 0) {
      throw new Error(`CSV parsing failed: ${parsed.errors[0].message}`);
    }
    return parsed.data;
  }

  if (lower.endsWith('.xlsx')) {
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const worksheet = workbook.worksheets[0];
    if (!worksheet) {
      throw new Error('The uploaded Excel workbook contains no worksheets.');
    }

    const headers: string[] = [];
    const headerRow = worksheet.getRow(1);
    headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      headers[colNumber] = String(cell.text || cell.value || '').trim();
    });

    const rows: RawSpreadsheetRow[] = [];
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return;
      const record: RawSpreadsheetRow = {};
      let hasValue = false;
      headers.forEach((header, colNumber) => {
        if (!header) return;
        const cell = row.getCell(colNumber);
        const val = cell.text !== undefined && cell.text !== '' ? cell.text : cell.value;
        if (val !== null && val !== undefined && String(val).trim() !== '') {
          hasValue = true;
        }
        record[header] = val;
      });
      if (hasValue) {
        rows.push(record);
      }
    });

    return rows;
  }

  throw new Error('Unsupported file format. Please upload an .xlsx or .csv file.');
}

export interface EventExcelExportRow {
  studentName: string;
  email: string;
  registerNumber: string | null;
  department: string | null;
  status: EffectiveAttendanceStatus;
  markedAt: Date | string | null;
  studentLatitude: number | null;
  studentLongitude: number | null;
  distanceMeters: number | null;
  locationVerified: boolean;
  verificationNote: string | null;
  roundsSummary?: string;
  paymentStatus?: string;
  paymentReference?: string | null;
  customResponses?: Record<string, string>;
}

export interface EventExcelExportMeta {
  title: string;
  eventType: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  locationName: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  customQuestions?: CustomRegistrationField[];
  feedbackEntries?: Array<{
    studentName: string;
    studentEmail: string;
    overallRating: number;
    comments: string;
    submittedAt: Date | string;
  }>;
  registrations?: Array<{
    studentName: string;
    email: string;
    paymentStatus: string;
    paymentTransactionId: string | null;
    status: string;
    submittedAt: Date | string | null;
  }>;
}

/**
 * Generates an event-isolated, formatted .xlsx attendance report containing
 * a summary block and every eligible student (PRESENT / ABSENT / PENDING).
 */
export async function generateEventAttendanceWorkbook(
  event: EventExcelExportMeta,
  rows: EventExcelExportRow[],
  stats: EventAttendanceStats,
): Promise<Buffer> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'CampusPulse Smart Attendance System';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Attendance Report', {
    views: [{ state: 'frozen', ySplit: 10 }],
  });

  // Title banner
  sheet.mergeCells('A1:M1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = `ATTENDANCE REPORT — ${event.title}`;
  titleCell.font = { name: 'Calibri', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sheet.getRow(1).height = 30;

  // Event & summary metadata block (Rows 3–8)
  const summaryRows: Array<[string, string | number, string, string | number]> = [
    ['Event Type', event.eventType, 'Total Eligible Students', stats.totalEligible],
    ['Event Date', event.eventDate, 'Present Count', stats.presentCount],
    ['Schedule', `${event.startTime} – ${event.endTime}`, 'Absent Count', stats.absentCount],
    [
      'Event Location',
      `${event.locationName} (${event.latitude.toFixed(5)}, ${event.longitude.toFixed(5)})`,
      'Pending Count',
      stats.pendingCount,
    ],
    [
      'Permitted Radius',
      `${event.radiusMeters} meters`,
      'Attendance Percentage',
      `${stats.attendancePercentage.toFixed(1)}%`,
    ],
    ['Generated At', new Date().toLocaleString('en-IN'), 'Report Scope', 'Single Event Only'],
  ];

  summaryRows.forEach((pair, index) => {
    const r = sheet.getRow(3 + index);
    r.getCell(1).value = pair[0];
    r.getCell(1).font = { bold: true, color: { argb: 'FF334155' } };
    r.getCell(2).value = pair[1];
    sheet.mergeCells(3 + index, 2, 3 + index, 5);

    r.getCell(7).value = pair[2];
    r.getCell(7).font = { bold: true, color: { argb: 'FF334155' } };
    r.getCell(8).value = pair[3];
    r.getCell(8).font = { bold: true, color: { argb: 'FF0F172A' } };
    r.height = 20;
  });

  const customFields = event.customQuestions ?? [];
  const hasRounds = rows.some((r) => Boolean(r.roundsSummary));
  const hasPayments = Boolean(event.registrations && event.registrations.length > 0);

  // Table header on row 10
  const headers = [
    'Student Name',
    'Email Address',
    'Register Number',
    'Department',
    'Event Name',
    'Event Date',
    'Attendance Status',
    'Attendance Marked Date',
    'Attendance Marked Time',
    'Student Latitude',
    'Student Longitude',
    'Distance from Event Location (m)',
    'Location Verification Status',
    ...(hasRounds ? ['Attendance Rounds'] : []),
    ...(hasPayments ? ['Payment Status', 'Transaction ID / Ref'] : []),
    ...customFields.map((q) => q.label),
  ];

  const headerRow = sheet.getRow(10);
  headerRow.values = headers;
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
    };
  });

  // Data rows starting at row 11
  rows.forEach((student, idx) => {
    const markedDateObj = student.markedAt ? new Date(student.markedAt) : null;
    const isValidMarkedDate = markedDateObj !== null && !Number.isNaN(markedDateObj.getTime());
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const markedDateStr =
      student.status === 'PRESENT' && isValidMarkedDate
        ? `${markedDateObj.getFullYear()}-${pad2(markedDateObj.getMonth() + 1)}-${pad2(markedDateObj.getDate())}`
        : '—';
    const markedTimeStr =
      student.status === 'PRESENT' && isValidMarkedDate
        ? `${pad2(markedDateObj.getHours())}:${pad2(markedDateObj.getMinutes())}:${pad2(markedDateObj.getSeconds())}`
        : '—';

    const verificationLabel =
      student.status === 'PRESENT'
        ? student.locationVerified
          ? 'Verified Within Geofence'
          : 'Unverified'
        : student.status === 'ABSENT'
          ? 'Not Marked (Absent)'
          : 'Awaiting Check-in';

    const excelRow = sheet.getRow(11 + idx);
    excelRow.values = [
      student.studentName,
      student.email,
      student.registerNumber || '—',
      student.department || '—',
      event.title,
      event.eventDate,
      student.status,
      markedDateStr,
      markedTimeStr,
      student.status === 'PRESENT' && student.studentLatitude != null
        ? Number(student.studentLatitude.toFixed(6))
        : '—',
      student.status === 'PRESENT' && student.studentLongitude != null
        ? Number(student.studentLongitude.toFixed(6))
        : '—',
      student.status === 'PRESENT' && student.distanceMeters != null
        ? Number(student.distanceMeters.toFixed(1))
        : '—',
      verificationLabel,
      ...(hasRounds ? [student.roundsSummary || '—'] : []),
      ...(hasPayments ? [student.paymentStatus || '—', student.paymentReference || '—'] : []),
      ...customFields.map((q) => student.customResponses?.[q.id] || '—'),
    ];
    excelRow.height = 22;

    const statusCell = excelRow.getCell(7);
    if (student.status === 'PRESENT') {
      statusCell.font = { bold: true, color: { argb: 'FF15803D' } };
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
    } else if (student.status === 'ABSENT') {
      statusCell.font = { bold: true, color: { argb: 'FFB91C1C' } };
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
    } else {
      statusCell.font = { bold: true, color: { argb: 'FFB45309' } };
      statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
    }

    excelRow.eachCell((cell) => {
      cell.border = {
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
      if (!cell.alignment) {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }
    });
  });

  // Auto-filter on the attendance data table
  sheet.autoFilter = {
    from: { row: 10, column: 1 },
    to: { row: Math.max(10, 10 + rows.length), column: headers.length },
  };

  // Explicit readable column widths
  const widths = [
    24,
    30,
    16,
    18,
    32,
    14,
    18,
    22,
    22,
    16,
    16,
    26,
    28,
    ...(hasRounds ? [20] : []),
    ...(hasPayments ? [20, 24] : []),
    ...customFields.map(() => 24),
  ];
  widths.forEach((w, i) => {
    sheet.getColumn(i + 1).width = w;
  });

  if (event.feedbackEntries && event.feedbackEntries.length > 0) {
    const fbSheet = workbook.addWorksheet('Feedback');
    fbSheet.addRow(['Student Name', 'Email', 'Rating (1-5)', 'Comments', 'Submitted At']).font = {
      bold: true,
    };
    event.feedbackEntries.forEach((fb) => {
      fbSheet.addRow([
        fb.studentName,
        fb.studentEmail,
        fb.overallRating,
        fb.comments,
        new Date(fb.submittedAt).toLocaleString(),
      ]);
    });
    fbSheet.columns = [
      { width: 24 },
      { width: 30 },
      { width: 14 },
      { width: 48 },
      { width: 24 },
    ];
  }

  if (event.registrations && event.registrations.length > 0) {
    const paySheet = workbook.addWorksheet('Registrations & Payments');
    paySheet.addRow([
      'Student Name',
      'Email',
      'Registration Status',
      'Payment Status',
      'Transaction ID',
      'Submitted At',
    ]).font = { bold: true };
    event.registrations.forEach((reg) => {
      paySheet.addRow([
        reg.studentName,
        reg.email,
        reg.status,
        reg.paymentStatus,
        reg.paymentTransactionId || '—',
        reg.submittedAt ? new Date(reg.submittedAt).toLocaleString() : '—',
      ]);
    });
    paySheet.columns = [
      { width: 24 },
      { width: 30 },
      { width: 24 },
      { width: 22 },
      { width: 24 },
      { width: 24 },
    ];
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
