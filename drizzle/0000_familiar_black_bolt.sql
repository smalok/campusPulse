CREATE TABLE "absentee_responses" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"eligible_student_id" integer NOT NULL,
	"user_id" integer,
	"student_email" text NOT NULL,
	"student_name" text NOT NULL,
	"reference_code" text NOT NULL,
	"response_content" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'AWAITING_RESPONSE' NOT NULL,
	"admin_remarks" text,
	"submitted_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	"reviewed_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absentee_responses_reference_code_unique" UNIQUE("reference_code")
);
--> statement-breakpoint
CREATE TABLE "attendance_attempts" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"user_id" integer,
	"email" text NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"accuracy_meters" double precision,
	"distance_meters" double precision,
	"outcome" text NOT NULL,
	"reason" text NOT NULL,
	"ip_address" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attendance_modifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"eligible_student_id" integer NOT NULL,
	"attendance_record_id" integer,
	"actor_user_id" integer,
	"actor_email" text NOT NULL,
	"previous_status" text NOT NULL,
	"new_status" text NOT NULL,
	"change_source" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attendance_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"eligible_student_id" integer NOT NULL,
	"user_id" integer,
	"status" text DEFAULT 'PRESENT' NOT NULL,
	"marked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"student_latitude" double precision,
	"student_longitude" double precision,
	"accuracy_meters" double precision,
	"distance_meters" double precision,
	"location_verified" boolean DEFAULT false NOT NULL,
	"verification_note" text,
	"spoof_risk_flag" text DEFAULT 'LOW' NOT NULL,
	"ip_address" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"actor_user_id" integer,
	"actor_email" text NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"details" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"eligible_student_id" integer,
	"recipient_name" text NOT NULL,
	"recipient_email" text NOT NULL,
	"email_type" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"delivery_mode" text DEFAULT 'INTERNAL_OUTBOX' NOT NULL,
	"error_message" text,
	"batch_id" text,
	"dedupe_key" text NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	"created_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_eligible_students" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"user_id" integer,
	"student_name" text NOT NULL,
	"email" text NOT NULL,
	"register_number" text,
	"department" text,
	"year" text,
	"section" text,
	"source" text DEFAULT 'manual' NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"event_type" text NOT NULL,
	"event_date" text NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"attendance_open_at" timestamp with time zone NOT NULL,
	"attendance_close_at" timestamp with time zone NOT NULL,
	"location_name" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"radius_meters" integer DEFAULT 50 NOT NULL,
	"registration_mode" text DEFAULT 'upload' NOT NULL,
	"registration_deadline" timestamp with time zone,
	"reminder_enabled" boolean DEFAULT false NOT NULL,
	"reminder_schedule_type" text DEFAULT '1_hour',
	"reminder_send_at" timestamp with time zone,
	"reminder_sent_at" timestamp with time zone,
	"created_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"role" text DEFAULT 'student' NOT NULL,
	"password_hash" text,
	"register_number" text,
	"department" text,
	"year" text,
	"section" text,
	"email_verified" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_uid_unique" UNIQUE("uid"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "absentee_responses" ADD CONSTRAINT "absentee_responses_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absentee_responses" ADD CONSTRAINT "absentee_responses_eligible_student_id_event_eligible_students_id_fk" FOREIGN KEY ("eligible_student_id") REFERENCES "public"."event_eligible_students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absentee_responses" ADD CONSTRAINT "absentee_responses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absentee_responses" ADD CONSTRAINT "absentee_responses_reviewed_by_user_id_users_id_fk" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_attempts" ADD CONSTRAINT "attendance_attempts_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_attempts" ADD CONSTRAINT "attendance_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_modifications" ADD CONSTRAINT "attendance_modifications_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_modifications" ADD CONSTRAINT "attendance_modifications_eligible_student_id_event_eligible_students_id_fk" FOREIGN KEY ("eligible_student_id") REFERENCES "public"."event_eligible_students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_modifications" ADD CONSTRAINT "attendance_modifications_attendance_record_id_attendance_records_id_fk" FOREIGN KEY ("attendance_record_id") REFERENCES "public"."attendance_records"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_modifications" ADD CONSTRAINT "attendance_modifications_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_eligible_student_id_event_eligible_students_id_fk" FOREIGN KEY ("eligible_student_id") REFERENCES "public"."event_eligible_students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_logs" ADD CONSTRAINT "email_logs_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_logs" ADD CONSTRAINT "email_logs_eligible_student_id_event_eligible_students_id_fk" FOREIGN KEY ("eligible_student_id") REFERENCES "public"."event_eligible_students"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_logs" ADD CONSTRAINT "email_logs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_eligible_students" ADD CONSTRAINT "event_eligible_students_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_eligible_students" ADD CONSTRAINT "event_eligible_students_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "absentee_responses_event_student_idx" ON "absentee_responses" USING btree ("event_id","eligible_student_id");--> statement-breakpoint
CREATE INDEX "attendance_attempts_event_email_idx" ON "attendance_attempts" USING btree ("event_id","email");--> statement-breakpoint
CREATE INDEX "attendance_modifications_event_idx" ON "attendance_modifications" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_records_event_student_idx" ON "attendance_records" USING btree ("event_id","eligible_student_id");--> statement-breakpoint
CREATE INDEX "email_logs_event_idx" ON "email_logs" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "email_logs_dedupe_status_idx" ON "email_logs" USING btree ("dedupe_key","status");--> statement-breakpoint
CREATE UNIQUE INDEX "event_eligible_students_event_email_idx" ON "event_eligible_students" USING btree ("event_id","email");