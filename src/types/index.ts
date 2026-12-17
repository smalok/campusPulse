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

export type StudentSignupPolicy = 'open' | 'uploaded_only';
export type CustomFieldType = 'text' | 'textarea' | 'number' | 'url' | 'select';
export type PaymentVerificationStatus =
  | 'NOT_REQUIRED'
  | 'LINK_OPENED'
  | 'PENDING_VERIFICATION'
  | 'PAID'
  | 'REJECTED';
export type RegistrationApplicationStatus =
  | 'PAYMENT_REQUIRED'
  | 'PENDING_PAYMENT_VERIFICATION'
  | 'REGISTERED'
  | 'REJECTED';

export interface CustomRegistrationField {
  id: string;
  label: string;
  type: CustomFieldType;
  required: boolean;
  placeholder?: string;
  options?: string[];
}

export interface FeedbackQuestionField {
  id: string;
  label: string;
  type: 'rating' | 'text';
  required: boolean;
}

export interface CertificateNameLayout {
  xPct: number; // Left edge X percentage (0..100)
  yPct: number; // Top edge Y percentage from top edge (0..100)
  widthPct: number; // Box width percentage (5..100)
  heightPct: number; // Box height percentage (3..50)
  fontSize: number; // Reference px at 1000px certificate width
  colorHex: string;
  align: 'center' | 'left' | 'right';
  detectedBy?: 'gemini' | 'manual';
}

export interface AttendanceSessionItem {
  id: number;
  eventId: number;
  label: string;
  opensAt: string;
  closesAt: string;
  isRaisedLive: boolean;
  windowState: AttendanceWindowState;
  presentCount?: number;
  createdAt: string;
}

export interface EventSummaryItem {
  id: number;
  title: string;
  description: string;
  eventType: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  eventStartAt: string | null;
  eventEndAt: string | null;
  attendanceOpenAt: string;
  attendanceCloseAt: string;
  locationName: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  registrationMode: 'upload' | 'open' | 'both';
  registrationOpenAt: string | null;
  registrationDeadline: string | null;
  customQuestions: CustomRegistrationField[];
  paymentRequired: boolean;
  paymentAmount: string | null;
  paymentLinkUrl: string | null;
  paymentWebhookConfigured?: boolean;
  feedbackEnabled: boolean;
  feedbackQuestions: FeedbackQuestionField[];
  hasCertificateTemplate: boolean;
  certificateNameLayout?: CertificateNameLayout | null;
  reminderEnabled: boolean;
  reminderScheduleType: '1_day' | '1_hour' | 'custom' | null;
  reminderSendAt: string | null;
  reminderSentAt: string | null;
  windowState: AttendanceWindowState;
  eventLifecycleState?: 'UPCOMING' | 'ONGOING' | 'COMPLETED';
  sessionCount?: number;
  totalEligible: number;
  presentCount: number;
  absentCount: number;
  pendingCount: number;
  attendancePercentage: number;
  responseCount: number;
  pendingResponseReviewCount: number;
  pendingPaymentCount?: number;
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
  customResponses?: Record<string, string>;
  paymentStatus?: string;
  paymentReference?: string | null;
  registeredAt: string;
}

export interface EventRegistrationItem {
  id: number;
  eventId: number;
  userId: number | null;
  studentName: string;
  email: string;
  registerNumber: string | null;
  department: string | null;
  year: string | null;
  section: string | null;
  customResponses: Record<string, string>;
  paymentStatus: PaymentVerificationStatus;
  paymentTransactionId: string | null;
  paymentNote: string | null;
  paymentLinkOpenedAt: string | null;
  paymentSubmittedAt: string | null;
  verifiedAt: string | null;
  adminRemarks: string | null;
  status: RegistrationApplicationStatus;
  createdAt: string;
  updatedAt: string;
}

export interface EventFeedbackItem {
  id: number;
  eventId: number;
  eligibleStudentId: number;
  studentEmail: string;
  studentName: string;
  overallRating: number;
  comments: string;
  answers: Record<string, string>;
  submittedAt: string;
}

export interface EventCertificateItem {
  id: number;
  eventId: number;
  eligibleStudentId: number;
  recipientName: string;
  recipientEmail: string;
  certificateNumber: string;
  issuedAt: string;
  emailedAt: string | null;
  deliveryMode: string;
  emailError: string | null;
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
  emailType: 'REMINDER' | 'ABSENTEE_NOTIFICATION' | 'CERTIFICATE';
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
  event: EventSummaryItem & {
    certificateTemplateDataUrl?: string | null;
    certificateTemplateMime?: string | null;
    certificateNameLayout?: CertificateNameLayout | null;
  };
  windowState: AttendanceWindowState;
  eventLifecycleState: 'UPCOMING' | 'ONGOING' | 'COMPLETED';
  stats: {
    totalEligible: number;
    presentCount: number;
    absentCount: number;
    pendingCount: number;
    attendancePercentage: number;
  };
  sessions: AttendanceSessionItem[];
  presentStudents: Array<
    PresentStudentRow & {
      attendedSessionCount?: number;
      totalSessionCount?: number;
      sessionIds?: number[];
    }
  >;
  absentStudents: AbsentStudentRow[];
  eligibleStudents: EligibleStudentItem[];
  registrations: EventRegistrationItem[];
  feedbackEntries: EventFeedbackItem[];
  feedbackSummary: {
    count: number;
    averageRating: number;
  };
  certificates: EventCertificateItem[];
  recentAttempts: AttendanceAttemptItem[];
  attendanceModifications: AttendanceModificationItem[];
  emailLogs: EmailLogItem[];
  absenteeResponses: AbsenteeResponseItem[];
}

export interface StudentAttendanceSessionStatus extends AttendanceSessionItem {
  attended: boolean;
  markedAt: string | null;
  distanceMeters: number | null;
}

export interface StudentEligibleEvent {
  id: number;
  title: string;
  description: string;
  eventType: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  eventStartAt: string | null;
  eventEndAt: string | null;
  attendanceOpenAt: string;
  attendanceCloseAt: string;
  locationName: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  windowState: AttendanceWindowState;
  eventLifecycleState: 'UPCOMING' | 'ONGOING' | 'COMPLETED';
  eligibleStudentId: number;
  enrollmentSource: string;
  customResponses?: Record<string, string>;
  paymentStatus?: string;
  paymentReference?: string | null;
  attendanceStatus: EffectiveAttendanceStatus;
  sessions: StudentAttendanceSessionStatus[];
  attendedSessionsCount: number;
  totalSessionsCount: number;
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
  feedbackEnabled: boolean;
  feedbackQuestions: FeedbackQuestionField[];
  submittedFeedback: EventFeedbackItem | null;
  certificateIssued: EventCertificateItem | null;
  hasCertificateTemplate: boolean;
}

export interface StudentDiscoverableEvent {
  id: number;
  title: string;
  description: string;
  eventType: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  eventStartAt: string | null;
  eventEndAt: string | null;
  attendanceOpenAt: string;
  attendanceCloseAt: string;
  locationName: string;
  radiusMeters: number;
  registrationMode: 'open' | 'both';
  registrationOpenAt: string | null;
  registrationDeadline: string | null;
  customQuestions: CustomRegistrationField[];
  paymentRequired: boolean;
  paymentAmount: string | null;
  paymentLinkUrl: string | null;
  myRegistration: EventRegistrationItem | null;
  windowState: AttendanceWindowState;
  registrationOpen: boolean;
  registrationNotOpenYet: boolean;
  deadlinePassed: boolean;
}

export interface StudentPortalData {
  eligibleEvents: StudentEligibleEvent[];
  discoverableEvents: StudentDiscoverableEvent[];
  myEmails: EmailLogItem[];
}
