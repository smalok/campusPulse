import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  role: text('role').notNull().default('student'), // 'admin' | 'student'
  isMainAdmin: boolean('is_main_admin').notNull().default(false),
  mainAdminDemoted: boolean('main_admin_demoted').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  createdByAdminId: integer('created_by_admin_id'),
  passwordHash: text('password_hash'),
  registerNumber: text('register_number'),
  department: text('department'),
  year: text('year'),
  section: text('section'),
  emailVerified: boolean('email_verified').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const appSettings = pgTable('app_settings', {
  id: serial('id').primaryKey(),
  studentSignupPolicy: text('student_signup_policy').notNull().default('open'), // 'open' | 'uploaded_only'
  updatedByUserId: integer('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const events = pgTable('events', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  eventType: text('event_type').notNull(), // 'Lab' | 'Workshop' | 'Seminar' | 'Hackathon' | 'Technical Event' | 'Other'
  eventDate: text('event_date').notNull(), // YYYY-MM-DD (opening date)
  startTime: text('start_time').notNull(), // HH:mm
  endTime: text('end_time').notNull(), // HH:mm
  eventStartAt: timestamp('event_start_at', { withTimezone: true }),
  eventEndAt: timestamp('event_end_at', { withTimezone: true }),
  attendanceOpenAt: timestamp('attendance_open_at', { withTimezone: true }).notNull(),
  attendanceCloseAt: timestamp('attendance_close_at', { withTimezone: true }).notNull(),
  locationName: text('location_name').notNull(),
  latitude: doublePrecision('latitude').notNull(),
  longitude: doublePrecision('longitude').notNull(),
  radiusMeters: integer('radius_meters').notNull().default(50),
  registrationMode: text('registration_mode').notNull().default('upload'), // 'upload' | 'open' | 'both'
  registrationOpenAt: timestamp('registration_open_at', { withTimezone: true }),
  registrationDeadline: timestamp('registration_deadline', { withTimezone: true }),
  customQuestionsJson: text('custom_questions_json').notNull().default('[]'),
  paymentRequired: boolean('payment_required').notNull().default(false),
  paymentAmount: text('payment_amount'),
  paymentLinkUrl: text('payment_link_url'),
  paymentWebhookSecret: text('payment_webhook_secret'),
  feedbackEnabled: boolean('feedback_enabled').notNull().default(true),
  feedbackQuestionsJson: text('feedback_questions_json').notNull().default('[]'),
  certificateTemplateDataUrl: text('certificate_template_data_url'),
  certificateTemplateMime: text('certificate_template_mime'),
  certificateNameLayoutJson: text('certificate_name_layout_json'),
  reminderEnabled: boolean('reminder_enabled').notNull().default(false),
  reminderScheduleType: text('reminder_schedule_type').default('1_hour'), // '1_day' | '1_hour' | 'custom'
  reminderSendAt: timestamp('reminder_send_at', { withTimezone: true }),
  reminderSentAt: timestamp('reminder_sent_at', { withTimezone: true }),
  createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const attendanceSessions = pgTable(
  'attendance_sessions',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    label: text('label').notNull().default('Session 1'),
    opensAt: timestamp('opens_at', { withTimezone: true }).notNull(),
    closesAt: timestamp('closes_at', { withTimezone: true }).notNull(),
    isRaisedLive: boolean('is_raised_live').notNull().default(false),
    createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('attendance_sessions_event_idx').on(table.eventId)],
);

export const eventEligibleStudents = pgTable(
  'event_eligible_students',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    studentName: text('student_name').notNull(),
    email: text('email').notNull(),
    registerNumber: text('register_number'),
    department: text('department'),
    year: text('year'),
    section: text('section'),
    source: text('source').notNull().default('manual'), // 'import' | 'manual' | 'self_registration'
    customResponsesJson: text('custom_responses_json').notNull().default('{}'),
    paymentStatus: text('payment_status').notNull().default('NOT_REQUIRED'), // 'NOT_REQUIRED' | 'PAID' | 'WAIVED'
    paymentReference: text('payment_reference'),
    registeredAt: timestamp('registered_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('event_eligible_students_event_email_idx').on(table.eventId, table.email)],
);

export const eventRegistrations = pgTable(
  'event_registrations',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    studentName: text('student_name').notNull(),
    email: text('email').notNull(),
    registerNumber: text('register_number'),
    department: text('department'),
    year: text('year'),
    section: text('section'),
    customResponsesJson: text('custom_responses_json').notNull().default('{}'),
    paymentStatus: text('payment_status').notNull().default('NOT_REQUIRED'), // 'NOT_REQUIRED' | 'LINK_OPENED' | 'PENDING_VERIFICATION' | 'PAID' | 'REJECTED'
    paymentTransactionId: text('payment_transaction_id'),
    paymentNote: text('payment_note'),
    paymentLinkOpenedAt: timestamp('payment_link_opened_at', { withTimezone: true }),
    paymentSubmittedAt: timestamp('payment_submitted_at', { withTimezone: true }),
    verifiedByUserId: integer('verified_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    adminRemarks: text('admin_remarks'),
    status: text('status').notNull().default('REGISTERED'), // 'PAYMENT_REQUIRED' | 'PENDING_PAYMENT_VERIFICATION' | 'REGISTERED' | 'REJECTED'
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('event_registrations_event_email_idx').on(table.eventId, table.email)],
);

export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    sessionId: integer('session_id').references(() => attendanceSessions.id, {
      onDelete: 'cascade',
    }),
    eligibleStudentId: integer('eligible_student_id')
      .references(() => eventEligibleStudents.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('PRESENT'), // 'PRESENT' | 'ABSENT'
    markedAt: timestamp('marked_at', { withTimezone: true }).notNull().defaultNow(),
    studentLatitude: doublePrecision('student_latitude'),
    studentLongitude: doublePrecision('student_longitude'),
    accuracyMeters: doublePrecision('accuracy_meters'),
    distanceMeters: doublePrecision('distance_meters'),
    locationVerified: boolean('location_verified').notNull().default(false),
    verificationNote: text('verification_note'),
    spoofRiskFlag: text('spoof_risk_flag').notNull().default('LOW'), // 'LOW' | 'MEDIUM' | 'HIGH'
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
  },
  (table) => [
    uniqueIndex('attendance_records_session_student_idx').on(
      table.eventId,
      table.sessionId,
      table.eligibleStudentId,
    ),
  ],
);

export const attendanceAttempts = pgTable(
  'attendance_attempts',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    email: text('email').notNull(),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    accuracyMeters: doublePrecision('accuracy_meters'),
    distanceMeters: doublePrecision('distance_meters'),
    outcome: text('outcome').notNull(),
    reason: text('reason').notNull(),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('attendance_attempts_event_email_idx').on(table.eventId, table.email)],
);

export const attendanceModifications = pgTable(
  'attendance_modifications',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    eligibleStudentId: integer('eligible_student_id')
      .references(() => eventEligibleStudents.id, { onDelete: 'cascade' })
      .notNull(),
    attendanceRecordId: integer('attendance_record_id').references(() => attendanceRecords.id, {
      onDelete: 'set null',
    }),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorEmail: text('actor_email').notNull(),
    previousStatus: text('previous_status').notNull(), // 'PENDING' | 'ABSENT' | 'PRESENT'
    newStatus: text('new_status').notNull(), // 'PRESENT' | 'ABSENT'
    changeSource: text('change_source').notNull(), // 'STUDENT_GEOFENCE_CHECKIN' | 'ADMIN_MANUAL_OVERRIDE'
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('attendance_modifications_event_idx').on(table.eventId)],
);

export const emailLogs = pgTable(
  'email_logs',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    eligibleStudentId: integer('eligible_student_id').references(() => eventEligibleStudents.id, {
      onDelete: 'set null',
    }),
    recipientName: text('recipient_name').notNull(),
    recipientEmail: text('recipient_email').notNull(),
    emailType: text('email_type').notNull(), // 'REMINDER' | 'ABSENTEE_NOTIFICATION'
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    status: text('status').notNull().default('QUEUED'), // 'QUEUED' | 'SENT' | 'FAILED'
    deliveryMode: text('delivery_mode').notNull().default('INTERNAL_OUTBOX'), // 'SMTP' | 'INTERNAL_OUTBOX'
    errorMessage: text('error_message'),
    batchId: text('batch_id'),
    dedupeKey: text('dedupe_key').notNull(),
    retryCount: integer('retry_count').notNull().default(0),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('email_logs_event_idx').on(table.eventId),
    index('email_logs_dedupe_status_idx').on(table.dedupeKey, table.status),
  ],
);

export const absenteeResponses = pgTable(
  'absentee_responses',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    eligibleStudentId: integer('eligible_student_id')
      .references(() => eventEligibleStudents.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    studentEmail: text('student_email').notNull(),
    studentName: text('student_name').notNull(),
    referenceCode: text('reference_code').notNull().unique(),
    responseContent: text('response_content').notNull().default(''),
    status: text('status').notNull().default('AWAITING_RESPONSE'), // 'AWAITING_RESPONSE' | 'RESPONSE_RECEIVED' | 'REVIEWED' | 'RESOLVED'
    adminRemarks: text('admin_remarks'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('absentee_responses_event_student_idx').on(table.eventId, table.eligibleStudentId),
  ],
);

export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  actorEmail: text('actor_email').notNull(),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id'),
  details: text('details'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const mailSettings = pgTable('mail_settings', {
  id: serial('id').primaryKey(),
  smtpHost: text('smtp_host').notNull().default('smtp.gmail.com'),
  smtpPort: integer('smtp_port').notNull().default(587),
  smtpUser: text('smtp_user').notNull(),
  smtpPassEncrypted: text('smtp_pass_encrypted').notNull(),
  smtpFrom: text('smtp_from'),
  enabled: boolean('enabled').notNull().default(true),
  updatedByUserId: integer('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const eventFeedback = pgTable(
  'event_feedback',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    eligibleStudentId: integer('eligible_student_id')
      .references(() => eventEligibleStudents.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    studentEmail: text('student_email').notNull(),
    studentName: text('student_name').notNull(),
    overallRating: integer('overall_rating').notNull(),
    comments: text('comments').notNull().default(''),
    answersJson: text('answers_json').notNull().default('{}'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('event_feedback_event_student_idx').on(table.eventId, table.eligibleStudentId),
  ],
);

export const eventCertificates = pgTable(
  'event_certificates',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => events.id, { onDelete: 'cascade' })
      .notNull(),
    eligibleStudentId: integer('eligible_student_id')
      .references(() => eventEligibleStudents.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    recipientName: text('recipient_name').notNull(),
    recipientEmail: text('recipient_email').notNull(),
    certificateNumber: text('certificate_number').notNull().unique(),
    issuedByUserId: integer('issued_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    emailedAt: timestamp('emailed_at', { withTimezone: true }),
    deliveryMode: text('delivery_mode').notNull().default('PORTAL_ONLY'), // 'SMTP' | 'INTERNAL_OUTBOX' | 'PORTAL_ONLY'
    emailError: text('email_error'),
  },
  (table) => [
    uniqueIndex('event_certificates_event_student_idx').on(table.eventId, table.eligibleStudentId),
  ],
);

export const eventsRelations = relations(events, ({ one, many }) => ({
  creator: one(users, {
    fields: [events.createdByUserId],
    references: [users.id],
  }),
  attendanceSessions: many(attendanceSessions),
  eligibleStudents: many(eventEligibleStudents),
  registrations: many(eventRegistrations),
  attendanceRecords: many(attendanceRecords),
  emailLogs: many(emailLogs),
  absenteeResponses: many(absenteeResponses),
  feedbackEntries: many(eventFeedback),
  certificates: many(eventCertificates),
}));

export const eventEligibleStudentsRelations = relations(eventEligibleStudents, ({ one, many }) => ({
  event: one(events, {
    fields: [eventEligibleStudents.eventId],
    references: [events.id],
  }),
  user: one(users, {
    fields: [eventEligibleStudents.userId],
    references: [users.id],
  }),
  attendanceRecords: many(attendanceRecords),
  absenteeResponses: many(absenteeResponses),
}));

export const attendanceSessionsRelations = relations(attendanceSessions, ({ one, many }) => ({
  event: one(events, {
    fields: [attendanceSessions.eventId],
    references: [events.id],
  }),
  records: many(attendanceRecords),
}));

export const attendanceRecordsRelations = relations(attendanceRecords, ({ one }) => ({
  event: one(events, {
    fields: [attendanceRecords.eventId],
    references: [events.id],
  }),
  session: one(attendanceSessions, {
    fields: [attendanceRecords.sessionId],
    references: [attendanceSessions.id],
  }),
  eligibleStudent: one(eventEligibleStudents, {
    fields: [attendanceRecords.eligibleStudentId],
    references: [eventEligibleStudents.id],
  }),
}));

export const eventFeedbackRelations = relations(eventFeedback, ({ one }) => ({
  event: one(events, {
    fields: [eventFeedback.eventId],
    references: [events.id],
  }),
  eligibleStudent: one(eventEligibleStudents, {
    fields: [eventFeedback.eligibleStudentId],
    references: [eventEligibleStudents.id],
  }),
}));

export const eventCertificatesRelations = relations(eventCertificates, ({ one }) => ({
  event: one(events, {
    fields: [eventCertificates.eventId],
    references: [events.id],
  }),
  eligibleStudent: one(eventEligibleStudents, {
    fields: [eventCertificates.eligibleStudentId],
    references: [eventEligibleStudents.id],
  }),
}));
