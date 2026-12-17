CREATE TABLE "app_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"student_signup_policy" text DEFAULT 'open' NOT NULL,
	"updated_by_user_id" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attendance_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"label" text DEFAULT 'Session 1' NOT NULL,
	"opens_at" timestamp with time zone NOT NULL,
	"closes_at" timestamp with time zone NOT NULL,
	"is_raised_live" boolean DEFAULT false NOT NULL,
	"created_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_certificates" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"eligible_student_id" integer NOT NULL,
	"user_id" integer,
	"recipient_name" text NOT NULL,
	"recipient_email" text NOT NULL,
	"certificate_number" text NOT NULL,
	"issued_by_user_id" integer,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"emailed_at" timestamp with time zone,
	"delivery_mode" text DEFAULT 'PORTAL_ONLY' NOT NULL,
	"email_error" text,
	CONSTRAINT "event_certificates_certificate_number_unique" UNIQUE("certificate_number")
);
--> statement-breakpoint
CREATE TABLE "event_feedback" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"eligible_student_id" integer NOT NULL,
	"user_id" integer,
	"student_email" text NOT NULL,
	"student_name" text NOT NULL,
	"overall_rating" integer NOT NULL,
	"comments" text DEFAULT '' NOT NULL,
	"answers_json" text DEFAULT '{}' NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_registrations" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"user_id" integer,
	"student_name" text NOT NULL,
	"email" text NOT NULL,
	"register_number" text,
	"department" text,
	"year" text,
	"section" text,
	"custom_responses_json" text DEFAULT '{}' NOT NULL,
	"payment_status" text DEFAULT 'NOT_REQUIRED' NOT NULL,
	"payment_transaction_id" text,
	"payment_note" text,
	"payment_link_opened_at" timestamp with time zone,
	"payment_submitted_at" timestamp with time zone,
	"verified_by_user_id" integer,
	"verified_at" timestamp with time zone,
	"admin_remarks" text,
	"status" text DEFAULT 'REGISTERED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "attendance_records_event_student_idx";--> statement-breakpoint
ALTER TABLE "attendance_records" ADD COLUMN "session_id" integer;--> statement-breakpoint
ALTER TABLE "event_eligible_students" ADD COLUMN "custom_responses_json" text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "event_eligible_students" ADD COLUMN "payment_status" text DEFAULT 'NOT_REQUIRED' NOT NULL;--> statement-breakpoint
ALTER TABLE "event_eligible_students" ADD COLUMN "payment_reference" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "event_start_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "event_end_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "registration_open_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "custom_questions_json" text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "payment_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "payment_amount" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "payment_link_url" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "payment_webhook_secret" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "feedback_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "feedback_questions_json" text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "certificate_template_data_url" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "certificate_template_mime" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "certificate_name_layout_json" text;--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_certificates" ADD CONSTRAINT "event_certificates_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_certificates" ADD CONSTRAINT "event_certificates_eligible_student_id_event_eligible_students_id_fk" FOREIGN KEY ("eligible_student_id") REFERENCES "public"."event_eligible_students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_certificates" ADD CONSTRAINT "event_certificates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_certificates" ADD CONSTRAINT "event_certificates_issued_by_user_id_users_id_fk" FOREIGN KEY ("issued_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_feedback" ADD CONSTRAINT "event_feedback_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_feedback" ADD CONSTRAINT "event_feedback_eligible_student_id_event_eligible_students_id_fk" FOREIGN KEY ("eligible_student_id") REFERENCES "public"."event_eligible_students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_feedback" ADD CONSTRAINT "event_feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_registrations" ADD CONSTRAINT "event_registrations_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_registrations" ADD CONSTRAINT "event_registrations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_registrations" ADD CONSTRAINT "event_registrations_verified_by_user_id_users_id_fk" FOREIGN KEY ("verified_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_sessions_event_idx" ON "attendance_sessions" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_certificates_event_student_idx" ON "event_certificates" USING btree ("event_id","eligible_student_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_feedback_event_student_idx" ON "event_feedback" USING btree ("event_id","eligible_student_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_registrations_event_email_idx" ON "event_registrations" USING btree ("event_id","email");--> statement-breakpoint
ALTER TABLE "attendance_records" ADD CONSTRAINT "attendance_records_session_id_attendance_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."attendance_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_records_session_student_idx" ON "attendance_records" USING btree ("event_id","session_id","eligible_student_id");--> statement-breakpoint
UPDATE "events" SET "event_start_at" = COALESCE("event_start_at", "attendance_open_at"), "event_end_at" = COALESCE("event_end_at", "attendance_close_at");--> statement-breakpoint
INSERT INTO "attendance_sessions" ("event_id", "label", "opens_at", "closes_at", "is_raised_live", "created_by_user_id")
SELECT e."id", 'Session 1', e."attendance_open_at", e."attendance_close_at", false, e."created_by_user_id"
FROM "events" e
WHERE NOT EXISTS (SELECT 1 FROM "attendance_sessions" s WHERE s."event_id" = e."id");--> statement-breakpoint
UPDATE "attendance_records" ar
SET "session_id" = (
  SELECT s."id" FROM "attendance_sessions" s
  WHERE s."event_id" = ar."event_id"
  ORDER BY s."id" ASC
  LIMIT 1
)
WHERE ar."session_id" IS NULL;--> statement-breakpoint
INSERT INTO "app_settings" ("student_signup_policy")
SELECT 'open'
WHERE NOT EXISTS (SELECT 1 FROM "app_settings");--> statement-breakpoint
ALTER TABLE "public"."app_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."attendance_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."event_registrations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."event_feedback" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."event_certificates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY app_settings_admin_all ON public.app_settings FOR ALL USING (public.campuspulse_is_admin()) WITH CHECK (public.campuspulse_is_admin());--> statement-breakpoint
CREATE POLICY app_settings_read_all ON public.app_settings FOR SELECT USING (true);--> statement-breakpoint
CREATE POLICY attendance_sessions_admin_all ON public.attendance_sessions FOR ALL USING (public.campuspulse_is_admin()) WITH CHECK (public.campuspulse_is_admin());--> statement-breakpoint
CREATE POLICY attendance_sessions_auth_select ON public.attendance_sessions FOR SELECT USING (public.campuspulse_current_email() IS NOT NULL);--> statement-breakpoint
CREATE POLICY event_registrations_admin_all ON public.event_registrations FOR ALL USING (public.campuspulse_is_admin()) WITH CHECK (public.campuspulse_is_admin());--> statement-breakpoint
CREATE POLICY event_registrations_student_select ON public.event_registrations FOR SELECT USING (LOWER(email) = public.campuspulse_current_email());--> statement-breakpoint
CREATE POLICY event_registrations_student_insert ON public.event_registrations FOR INSERT WITH CHECK (LOWER(email) = public.campuspulse_current_email());--> statement-breakpoint
CREATE POLICY event_registrations_student_update ON public.event_registrations FOR UPDATE USING (LOWER(email) = public.campuspulse_current_email()) WITH CHECK (LOWER(email) = public.campuspulse_current_email());--> statement-breakpoint
CREATE POLICY event_feedback_admin_all ON public.event_feedback FOR ALL USING (public.campuspulse_is_admin()) WITH CHECK (public.campuspulse_is_admin());--> statement-breakpoint
CREATE POLICY event_feedback_student_select ON public.event_feedback FOR SELECT USING (LOWER(student_email) = public.campuspulse_current_email());--> statement-breakpoint
CREATE POLICY event_feedback_student_insert ON public.event_feedback FOR INSERT WITH CHECK (LOWER(student_email) = public.campuspulse_current_email());--> statement-breakpoint
CREATE POLICY event_certificates_admin_all ON public.event_certificates FOR ALL USING (public.campuspulse_is_admin()) WITH CHECK (public.campuspulse_is_admin());--> statement-breakpoint
CREATE POLICY event_certificates_student_select ON public.event_certificates FOR SELECT USING (LOWER(recipient_email) = public.campuspulse_current_email());
