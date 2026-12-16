export type UserRole = 'admin' | 'student';
export type AttendanceWindowState = 'UPCOMING' | 'OPEN' | 'CLOSED';
export type EffectiveAttendanceStatus = 'PRESENT' | 'PENDING' | 'ABSENT';
export type AbsenteeResponseStatus =
  | 'AWAITING_RESPONSE'
  | 'RESPONSE_RECEIVED'
  | 'REVIEWED'
  | 'RESOLVED';

export interface AuthUser {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: UserRole;
  isMainAdmin: boolean;
  isActive: boolean;
  mustChangePassword: boolean;
  registerNumber: string | null;
  department: string | null;
  year: string | null;
  section: string | null;
  emailVerified: boolean;
}

export interface AdminAccountItem {
  id: number;
  email: string;
  name: string;
  isMainAdmin: boolean;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
}

export interface MailSettingsPublic {
  source: 'DB' | 'ENV' | 'NONE';
  configured: boolean;
  enabled: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUserMasked: string;
  smtpFrom: string;
  hasPasswordSaved: boolean;
  encryptionKeyConfigured: boolean;
  updatedAt: string | null;
}

export interface EventSummaryItem {
  id: number;
  title: string;
  description: string;
  eventType: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  attendanceOpenAt: string;
  attendanceCloseAt: string;
  locationName: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  registrationMode: 'upload' | 'open' | 'both';
  registrationDeadline: string | null;
  reminderEnabled: boolean;
  reminderScheduleType: '1_day' | '1_hour' | 'custom' | null;
  reminderSendAt: string | null;
  reminderSentAt: string | null;
  windowState: AttendanceWindowState;
  totalEligible: number;
  presentCount: number;
  absentCount: number;
  pendingCount: number;
  attendancePercentage: number;
  responseCount: number;
  pendingResponseReviewCount: number;
}

export interface AdminDashboardData {
  summary: {
    totalEvents: number;
    totalEligible: number;
    totalPresent: number;
    totalAbsent: number;
    totalPending: number;
    attendancePercentage: number;
    openEventsCount: number;
    pendingResponsesCount: number;
  };
  events: EventSummaryItem[];
  recentAudit: AuditLogItem[];
}

export interface EligibleStudentItem {
  id: number;
  eventId: number;
  userId: number | null;
  studentName: string;
  email: string;
  registerNumber: string | null;
  department: string | null;
  year: string | null;
  section: string | null;
  source: string;
  registeredAt: string;
}

export interface PresentStudentRow {
  eligibleStudentId: number;
  studentName: string;
  email: string;
  registerNumber: string | null;
  department: string | null;
  year: string | null;
  section: string | null;
  source: string;
  status: 'PRESENT';
  markedAt: string;
  studentLatitude: number | null;
  studentLongitude: number | null;
  distanceMeters: number | null;
  accuracyMeters: number | null;
  locationVerified: boolean;
  verificationNote: string | null;
  spoofRiskFlag: string;
}

export interface AbsenteeResponseItem {
  id: number;
  eventId: number;
  eligibleStudentId: number;
  userId: number | null;
  studentEmail: string;
  studentName: string;
  referenceCode: string;
  responseContent: string;
  status: AbsenteeResponseStatus;
  adminRemarks: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface AbsentStudentRow {
  eligibleStudentId: number;
  studentName: string;
  email: string;
  registerNumber: string | null;
  department: string | null;
  year: string | null;
  section: string | null;
  source: string;
  status: 'ABSENT' | 'PENDING';
  notifiedCount: number;
  response: AbsenteeResponseItem | null;
}

export interface AttendanceAttemptItem {
  id: number;
  eventId: number;
  email: string;
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  distanceMeters: number | null;
  outcome: string;
  reason: string;
  ipAddress: string | null;
  createdAt: string;
}

export interface EmailLogItem {
  id: number;
  eventId: number;
  eligibleStudentId: number | null;
  recipientName: string;
  recipientEmail: string;
  emailType: 'REMINDER' | 'ABSENTEE_NOTIFICATION';
  subject: string;
  body: string;
  status: 'QUEUED' | 'SENT' | 'FAILED';
  deliveryMode: 'SMTP' | 'INTERNAL_OUTBOX';
  errorMessage: string | null;
  batchId: string | null;
  retryCount: number;
  sentAt: string | null;
  createdAt: string;
}

export interface AuditLogItem {
  id: number;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string | null;
  details: string | null;
  createdAt: string;
}

export interface AttendanceModificationItem {
  id: number;
  eventId: number;
  eligibleStudentId: number;
  attendanceRecordId: number | null;
  actorEmail: string;
  previousStatus: string;
  newStatus: string;
  changeSource: string;
  reason: string;
  createdAt: string;
}

export interface EventDetailData {
  event: EventSummaryItem;
  windowState: AttendanceWindowState;
  stats: {
    totalEligible: number;
    presentCount: number;
    absentCount: number;
    pendingCount: number;
    attendancePercentage: number;
  };
  presentStudents: PresentStudentRow[];
  absentStudents: AbsentStudentRow[];
  eligibleStudents: EligibleStudentItem[];
  recentAttempts: AttendanceAttemptItem[];
  attendanceModifications: AttendanceModificationItem[];
  emailLogs: EmailLogItem[];
  absenteeResponses: AbsenteeResponseItem[];
}

export interface StudentEligibleEvent {
  id: number;
  title: string;
  description: string;
  eventType: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  attendanceOpenAt: string;
  attendanceCloseAt: string;
  locationName: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  windowState: AttendanceWindowState;
  eligibleStudentId: number;
  enrollmentSource: string;
  attendanceStatus: EffectiveAttendanceStatus;
  attendanceRecord: {
    id: number;
    markedAt: string;
    studentLatitude: number | null;
    studentLongitude: number | null;
    distanceMeters: number | null;
    locationVerified: boolean;
    verificationNote: string | null;
  } | null;
  absenteeResponse: AbsenteeResponseItem | null;
}

export interface StudentDiscoverableEvent {
  id: number;
  title: string;
  description: string;
  eventType: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  attendanceOpenAt: string;
  attendanceCloseAt: string;
  locationName: string;
  radiusMeters: number;
  registrationMode: 'open' | 'both';
  registrationDeadline: string | null;
  windowState: AttendanceWindowState;
  registrationOpen: boolean;
  deadlinePassed: boolean;
}

export interface StudentPortalData {
  eligibleEvents: StudentEligibleEvent[];
  discoverableEvents: StudentDiscoverableEvent[];
  myEmails: EmailLogItem[];
}
