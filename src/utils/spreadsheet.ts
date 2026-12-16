export interface RawSpreadsheetRow {
  [key: string]: unknown;
}

export interface MappedStudentRow {
  rowNumber: number;
  studentName: string;
  email: string;
  registerNumber: string;
  department: string;
  year: string;
  section: string;
  status: 'valid' | 'invalid' | 'duplicate_in_file' | 'already_enrolled';
  errors: string[];
}

export interface SpreadsheetPreviewSummary {
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateInFileCount: number;
  alreadyEnrolledCount: number;
  detectedColumns: Record<string, string | null>;
  rows: MappedStudentRow[];
}

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(email.trim().toLowerCase());
}

function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const HEADER_ALIASES: Record<
  'studentName' | 'email' | 'registerNumber' | 'department' | 'year' | 'section',
  string[]
> = {
  studentName: [
    'studentname',
    'name',
    'fullname',
    'student',
    'participantname',
    'participant',
    'candidatename',
  ],
  email: ['email', 'emailaddress', 'studentemail', 'mail', 'mailid', 'mailaddress', 'emailid', 'collegeemail'],
  registerNumber: [
    'registernumber',
    'registrationnumber',
    'regno',
    'regnumber',
    'reg',
    'rollno',
    'rollnumber',
    'studentid',
    'usn',
    'idnumber',
    'enrollmentno',
    'enrollmentnumber',
  ],
  department: ['department', 'dept', 'deptname', 'branch', 'program', 'course', 'stream'],
  year: ['year', 'studyyear', 'academicyear', 'semester', 'sem', 'batch'],
  section: ['section', 'sec', 'classsection', 'division', 'div', 'group'],
};

export function detectColumnMapping(headers: string[]): Record<string, string | null> {
  const mapping: Record<string, string | null> = {
    studentName: null,
    email: null,
    registerNumber: null,
    department: null,
    year: null,
    section: null,
  };

  for (const field of Object.keys(HEADER_ALIASES) as Array<keyof typeof HEADER_ALIASES>) {
    const aliases = HEADER_ALIASES[field];
    const matched = headers.find((h) => aliases.includes(normalizeHeader(h)));
    if (matched) {
      mapping[field] = matched;
    }
  }

  return mapping;
}

function cellToString(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'object' && 'text' in (val as Record<string, unknown>)) {
    return String((val as { text: unknown }).text ?? '').trim();
  }
  return String(val).trim();
}

export function parseAndValidateStudentRows(
  rawRows: RawSpreadsheetRow[],
  existingEmails: Iterable<string> = [],
): SpreadsheetPreviewSummary {
  const existingSet = new Set(Array.from(existingEmails, (e) => e.trim().toLowerCase()));
  const headers = Array.from(new Set(rawRows.flatMap((r) => Object.keys(r))));
  const detectedColumns = detectColumnMapping(headers);

  const seenInFile = new Set<string>();
  const rows: MappedStudentRow[] = [];

  let validCount = 0;
  let invalidCount = 0;
  let duplicateInFileCount = 0;
  let alreadyEnrolledCount = 0;

  rawRows.forEach((raw, idx) => {
    const studentName = detectedColumns.studentName
      ? cellToString(raw[detectedColumns.studentName])
      : '';
    const email = (
      detectedColumns.email ? cellToString(raw[detectedColumns.email]) : ''
    ).toLowerCase();
    const registerNumber = detectedColumns.registerNumber
      ? cellToString(raw[detectedColumns.registerNumber])
      : '';
    const department = detectedColumns.department
      ? cellToString(raw[detectedColumns.department])
      : '';
    const year = detectedColumns.year ? cellToString(raw[detectedColumns.year]) : '';
    const section = detectedColumns.section ? cellToString(raw[detectedColumns.section]) : '';

    // Skip completely blank trailing lines
    if (!studentName && !email && !registerNumber && !department) {
      return;
    }

    const errors: string[] = [];
    if (!studentName) {
      errors.push('Missing student name');
    }
    if (!email) {
      errors.push('Missing email address');
    } else if (!isValidEmail(email)) {
      errors.push('Invalid email format');
    }

    let status: MappedStudentRow['status'] = 'valid';
    if (errors.length > 0) {
      status = 'invalid';
      invalidCount++;
    } else if (seenInFile.has(email)) {
      status = 'duplicate_in_file';
      errors.push('Duplicate email in uploaded sheet');
      duplicateInFileCount++;
    } else if (existingSet.has(email)) {
      status = 'already_enrolled';
      errors.push('Student already eligible for this event');
      alreadyEnrolledCount++;
    } else {
      seenInFile.add(email);
      validCount++;
    }

    rows.push({
      rowNumber: idx + 2, // 1-indexed spreadsheet row assuming header row 1
      studentName,
      email,
      registerNumber,
      department,
      year,
      section,
      status,
      errors,
    });
  });

  return {
    totalRows: rows.length,
    validCount,
    invalidCount,
    duplicateInFileCount,
    alreadyEnrolledCount,
    detectedColumns,
    rows,
  };
}

/**
 * Safely converts a public Google Sheets URL to a CSV export URL.
 * Enforces strict host allowlist (`docs.google.com`) and spreadsheet ID pattern
 * to prevent SSRF attacks.
 */
export function buildSafeGoogleSheetsCsvUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== 'docs.google.com') {
    return null;
  }

  const match = parsed.pathname.match(/^\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,120})/);
  if (!match) {
    return null;
  }

  const spreadsheetId = match[1];
  const gidParam = parsed.searchParams.get('gid');
  const gidHashMatch = parsed.hash.match(/gid=(\d+)/);
  const gid = gidParam && /^\d+$/.test(gidParam) ? gidParam : gidHashMatch ? gidHashMatch[1] : null;

  return gid
    ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv&gid=${gid}`
    : `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv`;
}
